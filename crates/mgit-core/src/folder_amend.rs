//! 여러 저장소의 마지막 커밋 합치기(amend): 읽기 전용 미리보기와 쓰기 잠금 안의 재확인·백업을 분리한다.
//!
//! 폴더 탭에는 undo 가 없으므로 이력을 고쳐 쓰기 전에 세 가지를 지킨다:
//! - 사용자가 본 커밋만 고친다. 미리보기의 branch·HEAD 를 받아 잠금 안에서 git 으로 다시 읽고 다르면 건너뛴다
//! - 원격 브랜치에 포함된 커밋은 고치지 않는다. 미리보기의 판정을 믿지 않고 잠금 안에서 다시 확인하며, 확인하지 못하면
//!   (조회 실패·시간 초과) 건너뛴다
//! - 백업 ref 를 만들지 못하면 고치지 않는다
//!
//! 커밋 명령 자체와 그 밖의 검사(충돌·진행 중 작업·stage·충돌 마커)는 일괄 커밋(`folder_batch.rs`)의 것을 함께 쓴다.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use mgit_git::bulk_reads;
use mgit_git::cmd::{commit_meta, containing_branches, discover, head_state};
use mgit_l10n::tr;
use mgit_model::{GitRunner, HeadState, Oid, redact_text};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use crate::core::{Core, CoreInner};
use crate::error::CoreError;
use crate::events::SessionId;
use crate::folder::repo_name;
use crate::folder_batch::{RepoResult, reason, run_git};
use crate::inspect::CONTAINING_TIMEOUT;
use crate::refname::check_ref_name;
use crate::safety::{backup_ref_args, new_backup_name};

/// 미리보기의 동시 저장소 수
const READ_CONCURRENCY: usize = 8;

/// 화면이 보인 커밋: 이 branch 의 HEAD 가 이 커밋일 때만 합친다
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AmendTarget {
    pub path: String,
    /// 짧은 branch 이름
    pub branch: String,
    /// HEAD 커밋 (전체 해시)
    pub head: String,
}

/// 합칠 수 없는 사유. 화면이 지금 언어로 옮긴다
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum AmendBlock {
    /// 아직 커밋이 없다
    Unborn,
    /// 분리된 HEAD 다 (백업에 쓸 branch 이름이 없다)
    Detached,
    /// 원격 브랜치에 포함된 커밋이다
    Published,
    /// 원격 게시 여부를 확인하지 못했다 (조회 실패·시간 초과)
    PublishUnknown,
    /// 저장소 상태를 읽지 못했다
    ReadFailed,
}

/// 저장소 하나의 합칠 커밋 미리보기. 합칠 수 없는 저장소도 사유와 함께 행으로 남는다
#[derive(Clone, Debug, Serialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AmendPreview {
    pub path: String,
    pub name: String,
    /// 짧은 branch 이름. 분리된 HEAD·읽기 실패면 없다
    pub branch: Option<String>,
    /// HEAD 커밋 (전체 해시). 커밋이 없거나 읽지 못했으면 없다
    pub head: Option<String>,
    /// 커밋 메시지의 첫 줄
    pub subject: Option<String>,
    /// 커밋 메시지 전체
    pub message: Option<String>,
    /// 합칠 수 없는 사유. 합칠 수 있으면 없다
    pub blocked: Option<AmendBlock>,
    /// 읽기 실패·게시 확인 실패의 오류 글자
    pub detail: Option<String>,
}

impl AmendPreview {
    /// 아직 읽은 것이 없는 행
    fn new(path: &Path) -> Self {
        AmendPreview {
            path: path.display().to_string(),
            name: repo_name(path),
            branch: None,
            head: None,
            subject: None,
            message: None,
            blocked: None,
            detail: None,
        }
    }

    /// 사유(와 오류 글자)를 적어 막는다
    fn block(mut self, why: AmendBlock, detail: Option<String>) -> Self {
        self.blocked = Some(why);
        self.detail = detail.map(|d| redact_text(&d));
        self
    }
}

/// 커밋의 원격 게시 여부
#[derive(Clone, Debug, PartialEq, Eq)]
enum Publication {
    /// 어느 원격 브랜치에도 없다
    Local,
    /// 원격 브랜치에 포함돼 있다
    Published,
    /// 확인하지 못했다 (오류 글자, 시간 초과면 빈 글자)
    Unknown(String),
}

/// 원격 게시 여부를 확인한다. 네트워크는 부르지 않으며 지금 `refs/remotes` 의 도달성만 본다 (`write.rs` 의 메시지 수정과
/// 같은 기준). 조회 실패·시간 초과는 "모름"이고, 부르는 쪽은 모르는 커밋을 고치지 않는다
async fn publication(
    runner: &dyn GitRunner,
    work_tree: &Path,
    overrides: &[(String, String)],
    oid: &Oid,
    limit: Duration,
) -> Publication {
    match containing_branches(runner, work_tree, overrides, oid, limit).await {
        Ok(Some(found)) if found.branches.iter().any(|b| b.remote) => Publication::Published,
        Ok(Some(_)) => Publication::Local,
        Ok(None) => Publication::Unknown(String::new()),
        Err(e) => Publication::Unknown(e.to_string()),
    }
}

/// 지금 git 이 보는 HEAD (세션 캐시를 쓰지 않는다)
#[derive(Clone, Debug, PartialEq, Eq)]
enum HeadNow {
    /// 로컬 branch 의 커밋. branch 는 짧은 이름이다
    Branch { branch: String, oid: Oid },
    /// 커밋을 직접 가리키거나 `refs/heads/` 밖의 ref 를 가리킨다
    Detached { oid: Oid },
    /// 커밋이 없다
    Unborn { branch: Option<String> },
}

/// HEAD 를 읽는다
async fn head_now(runner: &dyn GitRunner, work_tree: &Path) -> Result<HeadNow, CoreError> {
    let short = |full: &str| full.strip_prefix("refs/heads/").map(str::to_string);
    Ok(match head_state(runner, work_tree).await? {
        HeadState::Attached { branch, oid } => match short(&branch) {
            Some(branch) => HeadNow::Branch { branch, oid },
            None => HeadNow::Detached { oid },
        },
        HeadState::Detached { oid } => HeadNow::Detached { oid },
        HeadState::Unborn { branch } => HeadNow::Unborn {
            branch: short(&branch),
        },
    })
}

/// 저장소 하나의 미리보기. 오류는 부르는 쪽이 `ReadFailed` 행으로 바꾼다
async fn inspect(inner: &CoreInner, path: &Path) -> Result<AmendPreview, CoreError> {
    let runner = inner.runner();
    let d = discover(runner, path).await?;
    let mut row = AmendPreview::new(path);
    let (oid, detached) = match head_now(runner, &d.work_tree).await? {
        HeadNow::Unborn { branch } => {
            row.branch = branch;
            return Ok(row.block(AmendBlock::Unborn, None));
        }
        HeadNow::Detached { oid } => (oid, true),
        HeadNow::Branch { branch, oid } => {
            row.branch = Some(branch);
            (oid, false)
        }
    };
    let meta = commit_meta(runner, &d.work_tree, &oid).await?;
    row.head = Some(oid.to_hex());
    row.subject = Some(meta.message.lines().next().unwrap_or_default().to_string());
    row.message = Some(meta.message);
    if detached {
        return Ok(row.block(AmendBlock::Detached, None));
    }
    let overrides = &inner.cfg.git_config_overrides;
    Ok(
        match publication(runner, &d.work_tree, overrides, &oid, CONTAINING_TIMEOUT).await {
            Publication::Local => row,
            Publication::Published => row.block(AmendBlock::Published, None),
            Publication::Unknown(detail) => row.block(
                AmendBlock::PublishUnknown,
                (!detail.is_empty()).then_some(detail),
            ),
        },
    )
}

impl Core {
    /// 저장소마다 합칠 마지막 커밋과 합칠 수 없는 사유를 읽는다 (읽기 전용, 쓰기 잠금을 쥐지 않는다). 한 저장소를 읽지
    /// 못해도 그 저장소만 `ReadFailed` 다. 빈 목록은 "전부"가 아니라 아무것도 읽지 않는다. 이 폴더의 저장소가 아닌 경로는
    /// 거부한다
    pub async fn folder_amend_preview(
        &self,
        session: SessionId,
        repos: &[PathBuf],
    ) -> Result<Vec<AmendPreview>, CoreError> {
        let inner = self.inner_arc();
        let folder = inner.folders_get(session)?;
        if repos.is_empty() {
            return Ok(Vec::new());
        }
        let sem = Arc::new(Semaphore::new(READ_CONCURRENCY));
        let mut set = JoinSet::new();
        for path in folder.select(repos)?.into_iter().map(|r| r.found.path) {
            let inner = Arc::clone(&inner);
            let sem = Arc::clone(&sem);
            set.spawn(bulk_reads(async move {
                let _permit = sem.acquire().await;
                inspect(&inner, &path).await.unwrap_or_else(|e| {
                    AmendPreview::new(&path).block(AmendBlock::ReadFailed, Some(e.to_string()))
                })
            }));
        }
        let mut rows = Vec::new();
        while let Some(done) = set.join_next().await {
            if let Ok(row) = done {
                rows.push(row);
            }
        }
        rows.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(rows)
    }
}

/// 합치기가 승인된 저장소들 (정규화한 경로 → 화면이 보인 커밋)
pub(crate) struct AmendPlan(HashMap<PathBuf, AmendTarget>);

impl AmendPlan {
    /// 요청을 검사해 계획으로 만든다: branch 이름·해시 꼴이 바르고 같은 저장소가 두 번 없어야 한다
    pub(crate) fn new(targets: &[AmendTarget]) -> Result<Self, CoreError> {
        let mut plan = HashMap::new();
        for target in targets {
            check_ref_name(&target.branch)?;
            Oid::from_hex(target.head.as_bytes()).map_err(|e| CoreError::Invalid(e.to_string()))?;
            let given = PathBuf::from(&target.path);
            let path = given.canonicalize().unwrap_or(given);
            if plan.insert(path, target.clone()).is_some() {
                return Err(CoreError::Invalid("Duplicate amend target".into()));
            }
        }
        Ok(AmendPlan(plan))
    }

    /// 그 저장소의 승인된 커밋
    pub(crate) fn get(&self, path: &Path) -> Option<&AmendTarget> {
        self.0.get(path)
    }
}

/// HEAD 가 화면이 보인 그대로인지 확인한다. 다르면 사유를 적고 `None`, 같으면 그 커밋
async fn confirm_head(
    inner: &CoreInner,
    work_tree: &Path,
    target: &AmendTarget,
    result: &mut RepoResult,
) -> Option<Oid> {
    match head_now(inner.runner(), work_tree).await {
        Ok(HeadNow::Branch { branch, oid })
            if branch == target.branch && oid.to_hex() == target.head =>
        {
            return Some(oid);
        }
        Ok(HeadNow::Branch { .. }) => result.skip(reason::changed_since_preview()),
        Ok(HeadNow::Detached { .. }) => result.skip(reason::amend_detached()),
        Ok(HeadNow::Unborn { .. }) => result.skip(reason::amend_unborn()),
        Err(e) => result.message = redact_text(&e.to_string()),
    }
    None
}

/// 합치기 직전의 확인과 백업: branch·HEAD 재확인 → 원격 게시 확인 → (확인하는 사이 밖에서 바뀌지 않았는지) HEAD 한 번 더 →
/// 백업 ref. 모두 되면 참이고 부르는 쪽이 이어서 `commit --amend` 를 돌린다. 거짓이면 `result` 에 건너뛴 사유나 실패가 있고
/// HEAD·index 는 그대로다. 부르는 쪽이 그 저장소의 쓰기 잠금을 쥐고, 다른 쓰기를 사이에 끼우지 않는다
pub(crate) async fn prepare(
    inner: &CoreInner,
    work_tree: &Path,
    target: &AmendTarget,
    result: &mut RepoResult,
) -> bool {
    let Some(oid) = confirm_head(inner, work_tree, target, result).await else {
        return false;
    };
    let overrides = &inner.cfg.git_config_overrides;
    match publication(
        inner.runner(),
        work_tree,
        overrides,
        &oid,
        CONTAINING_TIMEOUT,
    )
    .await
    {
        Publication::Local => {}
        Publication::Published => {
            result.skip(reason::amend_published());
            return false;
        }
        Publication::Unknown(detail) => {
            result.skip(reason::amend_publish_unknown());
            result.message = redact_text(&detail);
            return false;
        }
    }
    // 게시 확인은 오래 걸릴 수 있다 (최대 `CONTAINING_TIMEOUT`). 그사이 터미널 등에서 옮겨졌으면 백업도 만들지 않는다
    if confirm_head(inner, work_tree, target, result)
        .await
        .is_none()
    {
        return false;
    }
    let (name, _) = new_backup_name(&target.branch);
    let args = backup_ref_args(&name, &target.head, "amend");
    let (ok, message) = run_git(inner, work_tree, &args, false).await;
    if !ok {
        result.message = tr!(
            "백업을 만들지 못해 커밋을 합치지 않았습니다: {message}",
            "Not amended because the backup could not be created: {message}"
        );
    }
    ok
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use mgit_model::{
        BoxFuture, GitError, GitOutput, GitRequest, GitStream, GitVersion, OutputSink,
    };

    /// 취소될 때까지 끝나지 않는 러너 (느린 저장소의 게시 확인)
    struct Stuck;

    impl GitRunner for Stuck {
        fn version(&self) -> &GitVersion {
            unimplemented!("쓰지 않는다")
        }

        fn run<'a>(&'a self, req: GitRequest) -> BoxFuture<'a, Result<GitOutput, GitError>> {
            Box::pin(async move {
                req.cancel.unwrap().cancelled().await;
                Err(GitError::Cancelled)
            })
        }

        fn run_observed<'a>(
            &'a self,
            req: GitRequest,
            _sink: Arc<dyn OutputSink>,
        ) -> BoxFuture<'a, Result<GitOutput, GitError>> {
            self.run(req)
        }

        fn stream<'a>(
            &'a self,
            _req: GitRequest,
        ) -> BoxFuture<'a, Result<Box<dyn GitStream>, GitError>> {
            unimplemented!("쓰지 않는다")
        }
    }

    /// 대상 하나
    fn target(path: &str, branch: &str, head: &str) -> AmendTarget {
        AmendTarget {
            path: path.into(),
            branch: branch.into(),
            head: head.into(),
        }
    }

    /// 시간 안에 확인하지 못하면 "게시 안 됨"이 아니라 "모름"이다
    #[tokio::test]
    async fn publication_timeout_is_unknown() {
        let oid = Oid::from_hex("a".repeat(40).as_bytes()).unwrap();
        let got = publication(
            &Stuck,
            Path::new("/r"),
            &[],
            &oid,
            Duration::from_millis(20),
        )
        .await;
        assert_eq!(got, Publication::Unknown(String::new()));
    }

    /// 옵션으로 읽힐 branch, 해시가 아닌 head, 같은 저장소 두 번은 git 을 돌리기 전에 거부한다
    #[test]
    fn plan_rejects_malformed_targets() {
        let head = "a".repeat(40);
        assert!(AmendPlan::new(&[]).is_ok());
        assert!(AmendPlan::new(&[target("/r/a", "main", &head)]).is_ok());
        for bad in [
            vec![target("/r/a", "-x", &head)],
            vec![target("/r/a", "", &head)],
            vec![target("/r/a", "main", "HEAD")],
            vec![target("/r/a", "main", &head[..7])],
            vec![target("/r/a", "main", &head), target("/r/a", "dev", &head)],
        ] {
            assert!(
                matches!(AmendPlan::new(&bad), Err(CoreError::Invalid(_))),
                "{bad:?}"
            );
        }
    }
}
