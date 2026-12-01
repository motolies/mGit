//! 일괄 push 가 거부된 저장소 (폴더 탭의 병합·리베이스 후 push).
//!
//! 거부 판정(`rejected_push`)은 일괄 push 와 여기의 push 가 함께 쓴다. `BatchOp::PullPush` 는 사용자가 고른 거부 저장소를
//! 저장소 하나의 쓰기 잠금 안에서 검사 → (리베이스면) 백업 → pull → push 한다. 결과 판별은 저장소 탭의 pull(`Core::pull`)과
//! 같은 규칙이고, 충돌 없이 합쳐졌을 때만 push 한다. 강제 push 는 하지 않는다

use std::path::Path;
use std::sync::Arc;

use mgit_git::cmd::{BranchPush, Discovered, branch_push, in_progress_op, scanned_repo_status};
use mgit_l10n::pick;
use mgit_model::{CancelToken, GitHint, GitRunner, WorkTreeStatus, classify_stderr};
use serde::{Deserialize, Serialize};

use crate::core::{Core, CoreInner};
use crate::error::CoreError;
use crate::events::SessionId;
use crate::folder_batch::{
    RepoResult, ok_or_message, reason, run_git_env_cancel, run_git_output, strs,
};
use crate::folder_integration::{IntegrationOutcome, backup_before_rebase};
use crate::refname::check_ref_name;

/// 거부된 저장소를 합치는 방식
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum PullPushMode {
    Merge,
    Rebase,
}

/// 확인창이 승인한 저장소: 보인 branch 와 업스트림(전체 이름). 실행할 때 다르면 건너뛴다
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PullPushTarget {
    pub path: String,
    pub branch: String,
    pub upstream: String,
}

/// 원격에 새 커밋이 있어 거부된 push 의 저장소 상태 (확인창의 한 줄)
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PushRejected {
    /// 현재 branch (짧은 이름)
    pub branch: String,
    /// 그 업스트림 (전체 이름, `refs/remotes/origin/main`)
    pub upstream: String,
    /// 여기서 합칠 수 없는 사유. 없으면 합칠 수 있다
    pub blocked: Option<String>,
    /// 업스트림에 없는 로컬 병합 커밋 수. 리베이스하면 사라진다
    pub merge_commits: u32,
    /// 커밋하지 않은 변경이 있다 (합치는 동안 `--autostash` 로 보관한다)
    pub uncommitted: bool,
}

/// 업스트림이 원격 브랜치가 아니다
fn not_remote_upstream() -> &'static str {
    pick(
        "업스트림이 원격 브랜치가 아닙니다. 저장소 탭에서 직접 합치세요.",
        "The upstream is not a remote branch. Integrate it in the repository tab.",
    )
}

/// push 가 업스트림이 아닌 곳으로 간다 (pull 은 업스트림만 당기므로 합쳐도 거부가 풀리지 않는다)
fn push_elsewhere() -> &'static str {
    pick(
        "푸시 대상이 업스트림과 다릅니다. 저장소 탭에서 직접 합치세요.",
        "The push target differs from the upstream. Integrate it in the repository tab.",
    )
}

/// 진행 표시용 라벨
pub(crate) fn label(mode: PullPushMode) -> String {
    match mode {
        PullPushMode::Merge => pick("일괄 병합 후 푸시", "Batch merge and push"),
        PullPushMode::Rebase => pick("일괄 리베이스 후 푸시", "Batch rebase and push"),
    }
    .into()
}

/// 대상 검증: 비지 않았고, 저장소가 겹치지 않으며, branch 는 옵션으로 오해될 수 없고 업스트림은 원격 추적 ref 의 전체 이름이다
pub(crate) fn validate(targets: &[PullPushTarget]) -> Result<(), CoreError> {
    if targets.is_empty() {
        return Err(CoreError::Invalid(
            "No confirmed integration targets".into(),
        ));
    }
    let mut seen = std::collections::HashSet::new();
    for target in targets {
        if !seen.insert(&target.path) {
            return Err(CoreError::Invalid("Duplicate integration target".into()));
        }
        check_ref_name(&target.branch)?;
        check_ref_name(&target.upstream)?;
        if !target.upstream.starts_with("refs/remotes/") {
            return Err(CoreError::Invalid(not_remote_upstream().into()));
        }
    }
    Ok(())
}

/// 거부(`! [rejected] … (fetch first)`·`(non-fast-forward)`)된 원격 쪽 ref 이름들. 힌트 분류(`classify_stderr`)만 보지
/// 않는다 — 분류는 `failed to push some refs` 만 있어도(pre-push hook 실패 등) non-fast-forward 로 보고, 서버 hook 이 한 말에도
/// 걸린다. 서버 거부는 `[remote rejected]`, 서버 hook 의 출력은 `remote:` 로 시작해 이 줄과 구분된다
fn rejected_refs(stderr: &str) -> Vec<&str> {
    if classify_stderr(stderr) != Some(GitHint::NonFastForward) {
        return Vec::new();
    }
    stderr
        .lines()
        .filter_map(|line| {
            let rest = line.trim().strip_prefix("! [rejected]")?;
            let refs = rest
                .strip_suffix("(fetch first)")
                .or_else(|| rest.strip_suffix("(non-fast-forward)"))?;
            Some(refs.split_once(" -> ")?.1.trim())
        })
        .collect()
}

/// 저장소를 여기서 합칠 수 있는지 볼 때 읽는 상태
struct Inspected {
    status: WorkTreeStatus,
    /// 진행 중인 작업이나 해결하지 않은 충돌이 있다
    busy: bool,
    /// 현재 branch 의 업스트림과 확인된 push 대상 (전체 이름). 분리 HEAD 면 둘 다 없다
    refs: BranchPush,
}

impl Inspected {
    /// 여기서 합칠 수 없는 사유: 진행 중 작업 → 업스트림이 원격 브랜치가 아님 → push 대상이 업스트림과 다름
    fn blocked(&self) -> Option<&'static str> {
        if self.busy {
            return Some(reason::in_progress());
        }
        match &self.refs.upstream {
            Some(upstream) if upstream.starts_with("refs/remotes/") => {
                (self.refs.target.as_ref() != Some(upstream)).then(push_elsewhere)
            }
            _ => Some(not_remote_upstream()),
        }
    }
}

/// 거부 직후와 합치기 직전이 같은 방식으로 저장소의 상태를 읽는다
async fn inspect(runner: &dyn GitRunner, d: &Discovered) -> Result<Inspected, String> {
    let status = scanned_repo_status(runner, &d.work_tree)
        .await
        .map_err(|e| e.to_string())?;
    let in_op = in_progress_op(runner, &d.git_dir, &d.common_dir, &d.work_tree)
        .await
        .map_err(|e| e.to_string())?
        .is_some();
    let refs = match &status.branch.head {
        Some(branch) => branch_push(runner, &d.work_tree, branch)
            .await
            .map_err(|e| e.to_string())?
            .unwrap_or_default(),
        None => BranchPush::default(),
    };
    Ok(Inspected {
        busy: in_op || status.summary().conflicted > 0,
        status,
        refs,
    })
}

/// `base` 에 없는 로컬 병합 커밋 수. 읽지 못하면(업스트림 없음·사라짐 등) None
async fn merges_since(runner: &dyn GitRunner, work_tree: &Path, base: &str) -> Option<u32> {
    let range = format!("{base}..HEAD");
    crate::folder_batch::read_out(
        runner,
        work_tree,
        &["rev-list", "--count", "--merges", &range, "--"],
    )
    .await?
    .parse()
    .ok()
}

/// 원격에 새 커밋이 있어 거부된 push 면 확인창에 쓸 저장소 상태. 다른 실패(서버 거부·인증·hook 등)이거나 상태를 읽지
/// 못하면 없다. 여러 ref 를 보내는 설정(`push.default=matching` 등)에서 거부된 것이 현재 branch 의 업스트림이 아니면 합칠 수
/// 없다고 본다
pub(crate) async fn rejected_push(
    runner: &dyn GitRunner,
    d: &Discovered,
    stderr: &str,
) -> Option<PushRejected> {
    let refs = rejected_refs(stderr);
    if refs.is_empty() {
        return None;
    }
    let now = inspect(runner, d).await.ok()?;
    let branch = now.status.branch.head.clone()?;
    let upstream = now.refs.upstream.clone()?;
    // git 은 거부된 ref 를 `refs/heads/` 를 뗀 이름으로 적는다. 업스트림 추적 ref 의 끝으로 견주면 `origin/feature/main` 이
    // 업스트림일 때 `main` 의 거부를 자기 것으로 보게 되므로 원격 쪽 이름으로 정확히 견준다
    let mine = refs
        .iter()
        .any(|name| now.refs.upstream_ref.as_deref() == Some(&format!("refs/heads/{name}")));
    let summary = now.status.summary();
    Some(PushRejected {
        blocked: now
            .blocked()
            .or_else(|| (!mine).then(push_elsewhere))
            .map(Into::into),
        merge_commits: merges_since(runner, &d.work_tree, &upstream)
            .await
            .unwrap_or(0),
        uncommitted: summary.staged + summary.unstaged > 0,
        branch,
        upstream,
    })
}

/// 저장소 하나를 합치고 다시 push 한다. 호출자가 그 저장소의 쓰기 잠금을 쥐고 있으며 여기서는 잠그지 않는다. pull 은 작업
/// 트리를 바꾸므로 취소해도 끝까지 두고, push 는 일괄 push 와 같이 취소하면 멈춘다
pub(crate) async fn execute(
    inner: &Arc<CoreInner>,
    d: &Discovered,
    target: &PullPushTarget,
    mode: PullPushMode,
    cancel: CancelToken,
    mut r: RepoResult,
) -> RepoResult {
    let before = match inspect(inner.runner(), d).await {
        Ok(before) => before,
        Err(e) => {
            r.message = e;
            return r;
        }
    };
    if let Some(why) = skip_reason(&before, target) {
        r.skip(why);
        return r;
    }
    if mode == PullPushMode::Rebase
        && let Err(message) = backup(inner, d, target, &before).await
    {
        r.message = message;
        return r;
    }
    if cancel.is_cancelled() {
        r.cancel();
        return r;
    }
    if integrate(inner, d, target, mode, &mut r).await {
        push(inner, d, &cancel, &mut r).await;
    }
    r
}

/// 합치지 않고 건너뛸 사유: 진행 중 작업 → 확인 뒤 branch·업스트림이 바뀜 → 여기서 합칠 수 없음
fn skip_reason(now: &Inspected, target: &PullPushTarget) -> Option<&'static str> {
    if now.busy {
        return Some(reason::in_progress());
    }
    if now.status.branch.head.as_ref() != Some(&target.branch)
        || now.refs.upstream.as_ref() != Some(&target.upstream)
    {
        return Some(reason::changed_since_preview());
    }
    now.blocked()
}

/// 다시 쓸 내 커밋이 있는 리베이스 전에 HEAD 를 백업한다 (SF-04). 업스트림 ref 가 없어 앞섬을 셀 수 없으면 있다고 본다
async fn backup(
    inner: &Arc<CoreInner>,
    d: &Discovered,
    target: &PullPushTarget,
    before: &Inspected,
) -> Result<(), String> {
    let branch = &before.status.branch;
    let Some(head) = branch.oid else {
        return Ok(());
    };
    if branch.ahead == 0 && !branch.upstream_gone {
        return Ok(());
    }
    backup_before_rebase(inner, &d.work_tree, &target.branch, &head.to_hex(), None).await
}

/// 업스트림과 합친다. 충돌 없이 끝나고 branch 가 그대로면 true(push 할 차례), 아니면 결과를 채우고 false.
/// git 은 보관한 변경을 되돌리다 충돌이 나도 0 으로 끝나므로 종료 코드가 아니라 다시 읽은 상태로 가른다 (`Core::pull`)
async fn integrate(
    inner: &Arc<CoreInner>,
    d: &Discovered,
    target: &PullPushTarget,
    mode: PullPushMode,
    r: &mut RepoResult,
) -> bool {
    let args = strs(&[
        "pull",
        "--no-edit",
        match mode {
            PullPushMode::Merge => "--no-rebase",
            PullPushMode::Rebase => "--rebase",
        },
        "--autostash",
    ]);
    // 일괄 pull 과 같은 수동 fetch 경로다: 로컬 tag 집합이 바뀌면 열린 탭의 원격 tag 캐시를 오래됨으로 (TG-08 ④)
    let tags_before = inner.tag_marks_at(&d.common_dir, &d.work_tree).await;
    let pulled = run_git_output(inner, &d.work_tree, &args, true, &[], None).await;
    if tags_before.is_some() {
        let tags_after = inner.tag_marks_at(&d.common_dir, &d.work_tree).await;
        inner.stale_if_tags_changed(&d.common_dir, tags_before, tags_after);
    }
    let (ok, message) = ok_or_message(&pulled);
    let after = match inspect(inner.runner(), d).await {
        Ok(after) => after,
        Err(e) => {
            r.message = if ok {
                reason::result_unread(&e)
            } else {
                message
            };
            return false;
        }
    };
    if !ok {
        // 시작 전에 충돌·진행 중 작업이 없었으므로 지금 있는 것은 이 pull 의 것이다. 충돌 안내는 stdout 에만 나오기도 한다
        let stdout = pulled.map(|out| out.stdout_lossy()).unwrap_or_default();
        let hint = classify_stderr(&message).or_else(|| classify_stderr(&stdout));
        if hint == Some(GitHint::Conflicts) && after.busy {
            r.integration = Some(IntegrationOutcome::Conflicts);
            r.message = pick("푸시하지 않았습니다.", "Not pushed.").into();
        } else if message.is_empty() {
            r.message = mgit_model::redact_text(stdout.trim());
        } else {
            r.message = message;
        }
        return false;
    }
    if after.status.summary().conflicted > 0 {
        r.integration = Some(IntegrationOutcome::RestoreConflicts);
        r.message = pick(
            "푸시하지 않았습니다. 보관한 변경의 원본은 스태시에 있습니다.",
            "Not pushed. Your original changes are in the stash.",
        )
        .into();
        return false;
    }
    r.integration = Some(IntegrationOutcome::Clean);
    if after.status.branch.head.as_ref() != Some(&target.branch) {
        // push 는 그때의 현재 branch 를 보낸다. 도는 동안 밖에서 branch 를 바꿨으면 엉뚱한 branch 를 보내지 않는다
        r.message = pick(
            "합치는 동안 브랜치가 바뀌어 푸시하지 않았습니다.",
            "Not pushed because the branch changed while integrating.",
        )
        .into();
        return false;
    }
    true
}

/// 합친 branch 를 일괄 push 와 같은 `git push` 로 보낸다. 실패·취소해도 합쳐졌음(`integration`)은 남는다
async fn push(inner: &Arc<CoreInner>, d: &Discovered, cancel: &CancelToken, r: &mut RepoResult) {
    if cancel.is_cancelled() {
        r.skip(pick(
            "취소해 푸시하지 않았습니다. 원격 변경은 로컬에 합쳐졌습니다.",
            "Canceled before pushing. The remote changes were integrated locally.",
        ));
        r.cancelled = true;
        return;
    }
    let (ok, message) = run_git_env_cancel(
        inner,
        &d.work_tree,
        &strs(&["push"]),
        true,
        &[],
        Some(cancel.clone()),
    )
    .await;
    if !ok && cancel.is_cancelled() {
        r.skip(pick(
            "푸시하는 중에 취소했습니다 (반영 여부를 확인하세요). 원격 변경은 로컬에 합쳐졌습니다.",
            "Canceled while pushing (check whether it took effect). The remote changes were integrated locally.",
        ));
        r.cancelled = true;
        r.message = message;
        return;
    }
    if !ok {
        r.push_rejected = rejected_push(inner.runner(), d, &message).await;
    }
    r.ok = ok;
    r.message = message;
}

impl Core {
    /// 현재 branch 의 업스트림에 없는 로컬 병합 커밋 수 (갈라진 이력 대화상자의 리베이스 경고). 업스트림이 없거나 분리
    /// HEAD 면 0
    pub async fn local_merge_commits(&self, session: SessionId) -> Result<u32, CoreError> {
        let inner = self.inner_arc();
        let s = inner.get(session)?;
        Ok(
            merges_since(inner.runner(), &s.info.work_tree, "@{upstream}")
                .await
                .unwrap_or(0),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::rejected_refs;

    /// push 실패 출력의 공통 꼬리
    const TAIL: &str = "error: failed to push some refs to 'https://h/r.git'\n";

    #[test]
    fn rejected_refs_reads_only_client_side_rejections() {
        for reason in ["fetch first", "non-fast-forward"] {
            let text =
                format!("To https://h/r.git\n ! [rejected]        main -> main ({reason})\n{TAIL}");
            assert_eq!(rejected_refs(&text), ["main"]);
        }
        // 이름이 다른 업스트림·여러 ref: 원격 쪽 이름만, 거부된 것만
        let text = format!(
            "To /r.git\n   1..2  main -> main\n ! [rejected]        topic -> feature/정산 (fetch first)\n ! [rejected]        v1 -> v1 (already exists)\n{TAIL}"
        );
        assert_eq!(rejected_refs(&text), ["feature/정산"]);
    }

    #[test]
    fn rejected_refs_ignores_other_failures() {
        for text in [
            // pre-push hook 실패: 분류의 마지막 대비책(NFF)에만 걸린다
            TAIL.to_string(),
            // 서버 거부. hook 이 `[rejected]` 처럼 말하거나 사유가 non-fast-forward 여도 서버의 것이다
            format!(
                "remote: ! [rejected] main -> main (fetch first)\n ! [remote rejected] main -> main (pre-receive hook declined)\n{TAIL}"
            ),
            format!(" ! [remote rejected] main -> main (non-fast-forward)\n{TAIL}"),
            // lease·tag 충돌
            format!(" ! [rejected] main -> main (stale info)\n{TAIL}"),
            format!(" ! [rejected] v1 -> v1 (already exists)\n{TAIL}"),
            "fatal: Authentication failed for 'https://h/r.git/'\n".to_string(),
            String::new(),
        ] {
            assert!(rejected_refs(&text).is_empty(), "{text}");
        }
    }
}
