//! 멀티 저장소 일괄 작업 (MR-05~09·11). 폴더 세션의 하위 저장소에 같은 명령을 돌린다.
//! 저장소 탭을 열지 않고 git 을 직접 부르며, pull·checkout 은 더티·진행 중 작업이면 건너뛴다

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use mgit_git::bulk_reads;
use mgit_git::cmd::{
    Discovered, discover, in_progress_op, list_unmerged, rev_resolves, scanned_repo_status,
    staged_conflict_markers,
};
use mgit_l10n::{pick, tr};
use mgit_model::{
    BranchHeader, CancelToken, EnvProfile, FoundRepo, GitError, GitHint, GitOutput, GitRequest,
    GitRunner, StatusEntry, StatusSummary, classify_stderr,
};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use tokio::task::JoinSet;

use crate::branch_delete::{self, BranchDeleteTarget, BranchDeletionResult};
use crate::branch_update::{self, BranchUpdate, NotUpdatable};
use crate::core::{Core, CoreInner};
use crate::error::CoreError;
use crate::events::{CoreEvent, EventSink, SessionId};
use crate::folder::{FolderSession, canonical_paths, remote_names, repo_name};
use crate::folder_amend::{self, AmendPlan, AmendTarget};
use crate::messages;
use crate::refname::check_ref_name;
use crate::safety::{backup_ref_args, new_backup_name};

/// 변경 보기의 동시 저장소 수
const READ_CONCURRENCY: usize = 8;

/// 일괄 pull 방식 (MR-11)
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum BatchPullMode {
    #[default]
    FfOnly,
    Rebase,
    Merge,
}

/// 폴더별 설정 (MR-11). 설정 키 `folder:<경로>`
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct FolderSettings {
    /// 일괄 작업에서 뺄 저장소 이름
    pub exclude: Vec<String>,
    pub pull_mode: BatchPullMode,
    /// 동시 실행 수 (1~16)
    pub concurrency: u32,
    /// 대시보드 자동 갱신 간격 (초, 0 이면 끔)
    pub auto_refresh_secs: u32,
    /// 일괄 워크트리를 만들 기본 폴더
    pub worktree_root: Option<PathBuf>,
}

impl Default for FolderSettings {
    /// 기본값
    fn default() -> Self {
        FolderSettings {
            exclude: Vec::new(),
            pull_mode: BatchPullMode::FfOnly,
            concurrency: 4,
            auto_refresh_secs: 60,
            worktree_root: None,
        }
    }
}

impl FolderSettings {
    /// 일괄 작업·자동 fetch 에서 뺄 저장소인지 (이름으로 맞춘다)
    pub(crate) fn excludes(&self, name: &str) -> bool {
        self.exclude.iter().any(|x| x == name)
    }

    /// 동시 실행 수 (1~16 으로 자른다)
    pub(crate) fn parallelism(&self) -> usize {
        self.concurrency.clamp(1, 16) as usize
    }
}

/// 일괄 작업 종류 (MR-05·06·07)
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BatchOp {
    Merge {
        reference: String,
        mode: crate::BatchMergeMode,
        targets: Vec<crate::IntegrationTarget>,
    },
    Rebase {
        reference: String,
        targets: Vec<crate::IntegrationTarget>,
    },
    DeleteRemoteBranch {
        targets: Vec<BranchDeleteTarget>,
        delete_local: bool,
    },
    DeleteLocalBranches {
        targets: Vec<BranchDeleteTarget>,
    },
    /// 선택한 저장소의 로컬 브랜치를 미병합 커밋을 보호하며 삭제한다.
    /// 병합되지 않아 지우지 않은 저장소는 결과의 `RepoResult::not_merged` 에 그때의 커밋을 남긴다
    DeleteBranch {
        name: String,
    },
    /// `DeleteBranch` 가 미병합으로 남긴 저장소에서, 사용자가 확인한 커밋 그대로인 브랜치만 백업 ref 를 만든 뒤
    /// `git branch -D` 로 강제 삭제한다. 확인 뒤 브랜치가 움직였으면 지우지 않고 실패로 남긴다
    ForceDeleteBranch {
        name: String,
        targets: Vec<BranchTip>,
    },
    Fetch {
        prune: bool,
    },
    Pull,
    /// 업스트림이 있는 저장소는 그 업스트림으로 `git push` 한다 (보낼 commit 이 없으면 건너뛴다).
    /// 업스트림이 없는 branch 는 `new_upstream` 이 있을 때만 새 업스트림을 정해 게시하고, 없으면 예전처럼 건너뛴다
    Push {
        #[serde(default)]
        new_upstream: Option<NewUpstream>,
    },
    CreateBranch {
        name: String,
        checkout: bool,
        /// 시작점 ref. 없으면 저장소마다 자기 HEAD 에서 만든다. 이 ref 가 없는 저장소는 건너뛴다.
        /// 시작점이 원격 브랜치여도 새 브랜치는 그것을 추적하지 않는다 (`--no-track`)
        #[serde(default)]
        start_point: Option<String>,
    },
    Checkout {
        name: String,
    },
    /// 원격 브랜치 `<remote>/<branch>` 를 로컬 추적 브랜치로 checkout 한다 (분리 HEAD 로 두지 않는다).
    /// 같은 이름의 로컬 브랜치가 업스트림이 없거나 다른 곳을 추적하는 저장소, 원격 추적 ref 가 없는 저장소,
    /// 진행 중 작업·커밋하지 않은 변경이 있는 저장소, 그 로컬 브랜치가 다른 워크트리에서 checkout 된 저장소는
    /// 네트워크를 쓰기 전에 건너뛴다. 나머지는 그 원격 브랜치 ref 하나만 fetch(`+refs/heads/<b>:refs/remotes/<r>/<b>`)
    /// 한 뒤 전환한다. fetch 가 실패하면 전환하지 않고 실패로 남긴다.
    /// - 로컬 브랜치가 없으면 갓 받은 원격 추적 ref 에서 추적 브랜치를 만든다
    /// - 로컬 브랜치가 그 원격을 추적하고 뒤처졌으면 fast-forward 한 뒤 전환한다 (이미 그 브랜치면 `merge --ff-only`)
    /// - 이미 최신이면 전환만 한다. 갈라졌거나 로컬이 앞서면 옮기지 않고 전환하며 사유를 `RepoResult::note` 로 남긴다
    ///
    /// (단일 저장소의 `CheckoutTarget::RemoteBranch` 와 같은 규칙)
    CheckoutRemote {
        remote: String,
        branch: String,
    },
    /// `<dest_root>/<저장소 이름>` 에 워크트리. `create_branch` 면 `-b`
    Worktree {
        branch: String,
        dest_root: PathBuf,
        create_branch: bool,
    },
    /// 로컬 branch `name` 을 업스트림으로 fast-forward 한다 (BR-09). checkout 하지 않은 branch 도 갱신한다.
    /// branch·업스트림이 없는 저장소, 다른 워크트리에서 checkout 된 저장소는 건너뛰고, 이 작업 트리의 branch 면
    /// pull 과 같이 진행 중 작업·커밋하지 않은 변경이 있을 때 건너뛴다. 갈라졌거나 로컬이 앞서면 옮기지 않는다
    UpdateBranch {
        name: String,
    },
    /// 로컬 branch `from` 의 이름을 `to` 로 바꾼다 (BR-04 의 폴더 일괄, 단일 저장소 `rename_branch` 와 같은
    /// `git branch -m`). `from` 이 없는 저장소, `to` 가 이미 있는 저장소는 건너뛴다. 현재 branch 와 다른 워크트리에서
    /// checkout 된 branch 도 바꾸며, git 이 그 워크트리들의 HEAD 를 새 이름으로 함께 옮긴다
    RenameBranch {
        from: String,
        to: String,
    },
    /// 변경이 있는 저장소마다 `git stash push` 한다 (일괄 stash 저장). 메시지 끝에 묶음 표시 `[mgit-batch:<batch>]` 를 붙여
    /// 꺼낼 때 찾는다 (`folder_stash.rs`). 변경은 일괄 pull·checkout 이 "커밋하지 않은 변경" 으로 보는 것과 같고, 미추적
    /// 파일은 `include_untracked` 일 때만 넣는다. 변경이 없거나 진행 중 작업·충돌이 있는 저장소는 건너뛴다
    StashPush {
        batch: String,
        #[serde(default)]
        message: Option<String>,
        include_untracked: bool,
    },
    /// 묶음 `batch` 의 stash 항목을 저장소마다 찾아(맨 위가 아니어도 된다) apply 하고 성공하면 지운다 (일괄 stash 꺼내기).
    /// 충돌이 나면 git 의 pop 처럼 항목을 남기고 실패로 알린다. 그 묶음의 항목이 없는 저장소는 건너뛴다
    StashPop {
        batch: String,
    },
    /// 저장소마다 그 작업 트리에서 git 명령 하나를 실행한다 (MR-14 일괄 명령, `folder_command.rs`). `args` 는 `git` 뒤의
    /// 인자 배열이고 셸을 거치지 않는다. 종료 코드가 0 이 아니면 실패다
    RunCommand {
        args: Vec<String>,
    },
    /// 일괄 push 가 거부된 저장소를 고른 방식으로 업스트림과 합친 뒤 다시 push 한다 (`folder_pull_push.rs`). `targets` 는
    /// 거부 결과(`RepoResult::push_rejected`)에서 사용자가 고른 저장소다. 충돌 없이 합쳐졌을 때만 push 한다
    PullPush {
        mode: crate::PullPushMode,
        targets: Vec<crate::PullPushTarget>,
    },
}

impl BatchOp {
    /// 진행 표시용 라벨
    pub fn label(&self) -> String {
        match self {
            BatchOp::Merge { reference, .. } => {
                tr!("일괄 병합: {reference}", "Batch merge: {reference}")
            }
            BatchOp::Rebase { reference, .. } => {
                tr!("일괄 리베이스: {reference}", "Batch rebase: {reference}")
            }
            BatchOp::DeleteRemoteBranch { .. } => {
                pick("원격 브랜치 일괄 삭제", "Delete remote branches").into()
            }
            BatchOp::DeleteLocalBranches { .. } => {
                pick("로컬 브랜치 강제 삭제", "Force delete local branches").into()
            }
            BatchOp::DeleteBranch { name } => tr!(
                "로컬 브랜치 일괄 삭제: {name}",
                "Delete local branch: {name}"
            ),
            BatchOp::ForceDeleteBranch { name, .. } => tr!(
                "로컬 브랜치 강제 삭제: {name}",
                "Force delete local branch: {name}"
            ),
            BatchOp::Fetch { .. } => pick("원격 정보 일괄 가져오기", "Batch fetch").into(),
            BatchOp::Pull => pick("원격 변경 일괄 가져오기", "Batch pull").into(),
            BatchOp::Push { .. } => pick("일괄 푸시", "Batch push").into(),
            BatchOp::CreateBranch {
                name,
                start_point: Some(start),
                ..
            } => tr!(
                "브랜치 일괄 생성: {name} (기준: {})",
                "Batch create branch: {name} (from {})",
                short_ref(start)
            ),
            BatchOp::CreateBranch { name, .. } => {
                tr!("브랜치 일괄 생성: {name}", "Batch create branch: {name}")
            }
            BatchOp::Checkout { name } => tr!("브랜치 일괄 전환: {name}", "Batch checkout: {name}"),
            BatchOp::CheckoutRemote { remote, branch } => {
                tr!(
                    "브랜치 일괄 전환: {remote}/{branch}",
                    "Batch checkout: {remote}/{branch}"
                )
            }
            BatchOp::Worktree { branch, .. } => {
                tr!("워크트리 일괄 생성: {branch}", "Batch worktree: {branch}")
            }
            BatchOp::UpdateBranch { name } => {
                tr!("일괄 업데이트: {name}", "Batch update: {name}")
            }
            BatchOp::RenameBranch { from, to } => {
                tr!(
                    "브랜치 이름 일괄 변경: {from} → {to}",
                    "Batch rename: {from} → {to}"
                )
            }
            BatchOp::StashPush { message, .. } => {
                crate::folder_stash::push_label(message.as_deref())
            }
            BatchOp::StashPop { batch } => crate::folder_stash::pop_label(batch),
            BatchOp::RunCommand { args } => crate::folder_command::label(args),
            BatchOp::PullPush { mode, .. } => crate::folder_pull_push::label(*mode),
        }
    }

    /// 사용자 입력 검증 (브랜치 이름·시작점·경로)
    fn validate(&self) -> Result<(), CoreError> {
        match self {
            BatchOp::Merge {
                reference, targets, ..
            }
            | BatchOp::Rebase { reference, targets } => {
                if targets.is_empty() {
                    return Err(CoreError::Invalid(
                        "No confirmed integration targets".into(),
                    ));
                }
                crate::folder_integration::validate(reference, targets)
            }
            BatchOp::DeleteRemoteBranch { targets, .. }
            | BatchOp::DeleteLocalBranches { targets } => {
                if targets.is_empty() {
                    return Err(CoreError::Invalid("No deletion targets".into()));
                }
                for target in targets {
                    check_ref_name(&target.remote)?;
                    check_ref_name(&target.name)?;
                }
                Ok(())
            }
            BatchOp::CreateBranch {
                name, start_point, ..
            } => {
                check_ref_name(name)?;
                start_point.as_deref().map_or(Ok(()), check_ref_name)
            }
            BatchOp::Checkout { name }
            | BatchOp::UpdateBranch { name }
            | BatchOp::DeleteBranch { name } => check_ref_name(name),
            BatchOp::ForceDeleteBranch { name, targets } => {
                check_ref_name(name)?;
                validate_tips(targets)
            }
            BatchOp::RenameBranch { from, to } => {
                check_ref_name(from)?;
                check_ref_name(to)?;
                if from == to {
                    return Err(CoreError::Invalid(
                        pick(
                            "새 이름이 현재 이름과 같습니다",
                            "The new name is the same as the current name",
                        )
                        .into(),
                    ));
                }
                Ok(())
            }
            BatchOp::CheckoutRemote { remote, branch } => {
                check_ref_name(remote)?;
                check_ref_name(branch)
            }
            BatchOp::Push {
                new_upstream: Some(plan),
            } => plan
                .remotes
                .iter()
                .try_for_each(|choice| check_ref_name(&choice.remote)),
            BatchOp::StashPush { batch, .. } | BatchOp::StashPop { batch } => {
                crate::folder_stash::validate_batch_id(batch)
            }
            BatchOp::RunCommand { args } => crate::folder_command::validate(args),
            BatchOp::PullPush { targets, .. } => crate::folder_pull_push::validate(targets),
            BatchOp::Worktree {
                branch, dest_root, ..
            } => {
                check_ref_name(branch)?;
                if dest_root.as_os_str().is_empty() {
                    return Err(CoreError::Invalid(
                        pick("워크트리 폴더를 지정하세요.", "Choose a worktree folder").into(),
                    ));
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }
}

/// 강제 삭제를 확인한 저장소와 그때 브랜치가 가리키던 커밋 (`BatchOp::ForceDeleteBranch`)
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BranchTip {
    pub path: String,
    pub oid: String,
}

/// 강제 삭제 대상 검증: 비어 있지 않고, 저장소가 겹치지 않으며, 커밋이 전체 길이의 16진수 해시다
fn validate_tips(targets: &[BranchTip]) -> Result<(), CoreError> {
    if targets.is_empty() {
        return Err(CoreError::Invalid("No deletion targets".into()));
    }
    let mut seen = std::collections::HashSet::new();
    for target in targets {
        if !seen.insert(&target.path) {
            return Err(CoreError::Invalid("Duplicate deletion target".into()));
        }
        let hex = target.oid.bytes().all(|b| b.is_ascii_hexdigit());
        if !matches!(target.oid.len(), 40 | 64) || !hex {
            return Err(CoreError::Invalid(format!(
                "Invalid commit id: {}",
                target.oid
            )));
        }
    }
    Ok(())
}

/// ref 전체 이름을 화면용 짧은 이름으로 (`refs/remotes/origin/x` → `origin/x`)
fn short_ref(name: &str) -> &str {
    name.strip_prefix("refs/heads/")
        .or_else(|| name.strip_prefix("refs/remotes/"))
        .unwrap_or(name)
}

/// 일괄 push 가 업스트림이 없는 branch 를 게시하는 규칙 (`BatchOp::Push`). 저장소마다 원격을 하나 골라
/// `push -u <원격> refs/heads/<b>:refs/heads/<b>` 로 같은 이름의 원격 branch 를 만들고 업스트림으로 지정한다
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NewUpstream {
    /// 사용자가 저장소별로 고른 원격 (`origin` 이 없는 저장소의 예외 선택). 고르지 않은 저장소는 `upstream_remote` 규칙을 따른다
    #[serde(default)]
    pub remotes: Vec<PushRemote>,
    #[serde(default)]
    pub replacements: Vec<UpstreamChange>,
}

/// 일괄 푸시 창에서 승인한 기존 업스트림 변경
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq, specta::Type)]
pub struct UpstreamChange {
    pub path: String,
    pub branch: String,
    pub upstream: String,
    pub remote: String,
}

impl UpstreamChange {
    /// 승인한 로컬 브랜치, 이전 추적 대상과 게시 원격을 저장소 쓰기 잠금 안에서 다시 확인한다.
    async fn still_matches(
        &self,
        runner: &dyn GitRunner,
        tree: &Path,
        branch: &BranchHeader,
    ) -> bool {
        if branch.head.as_ref() != Some(&self.branch) || branch.ahead == 0 {
            return false;
        }
        let Ok(Some(push)) = mgit_git::cmd::branch_push(runner, tree, &self.branch).await else {
            return false;
        };
        if push
            .upstream
            .as_deref()
            .and_then(|s| s.strip_prefix("refs/remotes/"))
            != Some(self.upstream.as_str())
        {
            return false;
        }
        crate::folder::republish_remote(runner, tree, &self.branch, &push)
            .await
            .as_ref()
            == Some(&self.remote)
    }
}

/// 저장소 하나에 새 업스트림으로 쓸 원격
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PushRemote {
    pub path: PathBuf,
    pub remote: String,
}

/// 일괄 커밋에서 공통 메시지 대신 쓸 저장소 하나의 메시지 (`folder_commit_each`). 비었거나 공백뿐이면 공통 메시지를 쓴다
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RepoCommitMessage {
    pub path: PathBuf,
    pub message: String,
}

/// 커밋 메시지가 빈 요청의 거부 사유
fn no_commit_message() -> CoreError {
    CoreError::Invalid(pick("커밋 메시지를 입력하세요.", "Enter a commit message").into())
}

/// 일괄 커밋이 저장소 하나에 돌리는 명령. 메시지가 있으면 stdin(`-F -`)으로 넘긴다. amend 에서 메시지가 없으면 기존 메시지를
/// 유지한다(`--no-edit`) — 두 길 모두 편집기를 띄우지 않는다. 서명·hook 은 git 설정대로다
fn commit_request(work_tree: &Path, message: Option<&str>, amend: bool) -> GitRequest {
    let mut args = vec!["commit", "-q"];
    if amend {
        args.push("--amend");
    }
    match message {
        Some(message) => {
            args.extend(["-F", "-"]);
            GitRequest::new(work_tree, args)
                .with_env(EnvProfile::Write)
                .with_stdin(message.as_bytes().to_vec())
        }
        None => {
            args.push("--no-edit");
            GitRequest::new(work_tree, args).with_env(EnvProfile::Write)
        }
    }
}

/// 저장소별 메시지를 정규화한 경로 → 메시지로 모은다. 비었거나 공백뿐인 메시지는 빼서 공통 메시지를 쓰게 한다
fn own_commit_messages(per_repo: &[RepoCommitMessage]) -> HashMap<PathBuf, &str> {
    per_repo
        .iter()
        .filter(|m| !m.message.trim().is_empty())
        .map(|m| {
            let path = m.path.canonicalize().unwrap_or_else(|_| m.path.clone());
            (path, m.message.as_str())
        })
        .collect()
}

/// 업스트림이 없는 branch 를 게시할 원격을 정한 결과 (`upstream_remote`)
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum UpstreamRemote {
    /// 고르지 않았고 `origin` 이 있어 그것을 쓴다
    Auto(String),
    /// 사용자가 고른 원격
    Selected(String),
    /// `origin` 이 없어 사용자가 골라야 하는데 고르지 않았다
    NeedsChoice,
    /// 고른 원격이 저장소에 없다 (확인창을 연 뒤 지워졌다)
    Missing(String),
    /// 원격이 하나도 없다
    NoRemotes,
}

/// 새 업스트림의 원격 고르기 (사용자 결정 "origin 자동 + 예외만 선택"). 고른 것이 있으면 그것(목록에 있을 때만),
/// 없으면 `origin`. `origin` 이 없으면 원격이 하나뿐이어도 고르게 한다 — 확인창이 그 하나를 미리 골라 보이므로
/// 사용자가 본 원격으로만 보낸다
pub(crate) fn upstream_remote(remotes: &[String], chosen: Option<&str>) -> UpstreamRemote {
    if remotes.is_empty() {
        return UpstreamRemote::NoRemotes;
    }
    match chosen {
        Some(name) if remotes.iter().any(|r| r == name) => UpstreamRemote::Selected(name.into()),
        Some(name) => UpstreamRemote::Missing(name.into()),
        None if remotes.iter().any(|r| r == "origin") => UpstreamRemote::Auto("origin".into()),
        None => UpstreamRemote::NeedsChoice,
    }
}

/// 여러 작업이 함께 쓰는 건너뜀 사유 (지금 언어). branch 업데이트(`branch_update.rs`)도 같은 문구를 쓴다
pub(crate) mod reason {
    use mgit_l10n::{pick, tr};

    /// 진행 중인 작업(merge·rebase 등)이나 해결하지 않은 충돌이 있다
    pub(crate) fn in_progress() -> &'static str {
        pick("진행 중인 작업이 있습니다", "Operation in progress")
    }

    /// 사용자가 확인한 뒤 branch 나 커밋이 바뀌었다 (일괄 병합·리베이스·amend)
    pub(crate) fn changed_since_preview() -> &'static str {
        pick(
            "확인 이후 브랜치 또는 커밋이 변경되었습니다. 다시 확인하세요.",
            "Branch or commit changed after confirmation. Preview again.",
        )
    }

    /// 명령은 성공했지만 결과 상태를 읽지 못했다 (일괄 병합·합치고 다시 push)
    pub(crate) fn result_unread(error: &str) -> String {
        tr!(
            "명령은 완료되었으나 결과 상태를 확인하지 못했습니다: {error}",
            "Command completed but the resulting status could not be read: {error}"
        )
    }

    /// amend 대상으로 확인하지 않은 저장소다 (새 커밋도 만들지 않는다)
    pub(super) fn amend_not_confirmed() -> &'static str {
        pick(
            "합칠 커밋을 확인하지 않은 저장소입니다",
            "The commit to amend was not confirmed",
        )
    }

    /// amend 할 커밋이 없다
    pub(crate) fn amend_unborn() -> &'static str {
        pick("합칠 커밋이 없습니다", "No commit to amend")
    }

    /// 분리된 HEAD 라 백업에 쓸 branch 이름이 없다 (amend)
    pub(crate) fn amend_detached() -> &'static str {
        pick(
            "분리된 HEAD 상태에서는 커밋을 합칠 수 없습니다",
            "Cannot amend on a detached HEAD",
        )
    }

    /// 원격 브랜치에 포함된 커밋이다 (amend)
    pub(crate) fn amend_published() -> &'static str {
        pick(
            "원격 브랜치에 포함된 커밋은 합칠 수 없습니다",
            "Cannot amend a commit contained in a remote branch",
        )
    }

    /// 원격 게시 여부를 확인하지 못했다 (amend)
    pub(crate) fn amend_publish_unknown() -> &'static str {
        pick(
            "원격 게시 여부를 확인하지 못해 커밋을 합치지 않았습니다",
            "Not amended because the remote publication status could not be checked",
        )
    }

    /// 커밋하지 않은 변경이 있다
    pub(crate) fn dirty() -> &'static str {
        pick("커밋하지 않은 변경이 있습니다", "Uncommitted changes")
    }

    /// 업스트림이 없다
    pub(crate) fn no_upstream() -> &'static str {
        pick("업스트림이 없습니다", "No upstream")
    }

    /// 이미 그 브랜치에 있다
    pub(super) fn already_on_branch() -> &'static str {
        pick("이미 해당 브랜치입니다", "Already on that branch")
    }

    /// 그 이름의 로컬 branch 가 없다 (branch 업데이트·이름 바꾸기)
    pub(crate) fn no_branch() -> &'static str {
        pick("해당 브랜치가 없습니다", "No such branch")
    }

    /// 보낼 commit 이 없다 (push)
    pub(super) fn nothing_to_push() -> &'static str {
        pick("푸시할 커밋이 없습니다", "No commits to push")
    }

    /// 분리된 HEAD 라 보낼 branch 가 없다 (push 의 새 업스트림)
    pub(super) fn detached() -> &'static str {
        pick(
            "분리된 HEAD 상태에서는 푸시할 수 없습니다",
            "Cannot push from a detached HEAD",
        )
    }

    /// 취소해 실행 중이던 명령을 멈췄다 (fetch·push·일괄 명령). 원격에 일부 반영됐을 수 있다
    pub(crate) fn interrupted() -> &'static str {
        pick(
            "실행 중에 취소했습니다 (반영 여부를 확인하세요)",
            "Canceled while running (check whether it took effect)",
        )
    }

    /// `origin` 이 없어 새 업스트림의 원격을 골라야 하는데 고르지 않았다
    pub(super) fn remote_not_chosen() -> &'static str {
        pick(
            "origin 이 없어 보낼 원격을 골라야 합니다",
            "No origin remote. Choose a remote to push to",
        )
    }
}

/// 일괄 작업이 옮긴 branch (pull·branch 업데이트). `from == to`(`commits` 0)면 이미 최신이었다
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RefMove {
    /// 짧은 branch 이름
    pub branch: String,
    /// 전 commit
    pub from: String,
    /// 뒤 commit
    pub to: String,
    /// `from..to` 의 commit 수 (받은 commit)
    pub commits: u32,
}

/// 저장소 하나의 결과
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RepoResult {
    pub path: PathBuf,
    pub name: String,
    /// 성공 또는 건너뜀
    pub ok: bool,
    /// 건너뛴 이유 (있으면 실행하지 않았다)
    pub skipped: Option<String>,
    /// 출력 또는 오류 메시지
    pub message: String,
    /// 옮긴 branch (pull·branch 업데이트가 성공했을 때만)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved: Option<RefMove>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_deletion: Option<BranchDeletionResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub integration: Option<crate::IntegrationOutcome>,
    /// 일괄 push 가 새로 지정한 업스트림 (`<원격>/<branch>`). 업스트림이 없던 branch 를 게시해 성공했을 때만
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_set: Option<String>,
    /// 사용자가 일괄 작업을 취소해 이 저장소를 끝내지 못했다 (시작 전 취소, 또는 실행 중 멈춤). 건너뜀·실패와 따로 센다
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cancelled: bool,
    /// 커밋하지 않은 변경이 있어 건너뛰었다 (pull·checkout·branch 업데이트). 결과 알림이 "stash 후 다시 실행" 을 안내한다
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub skipped_dirty: bool,
    /// 일괄 명령(`BatchOp::RunCommand`)의 종료 코드·소요 시간·출력. 명령을 실행했을 때만
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<crate::folder_command::CommandOutput>,
    /// 원격에 새 커밋이 있어 push 가 거부됐다 (일괄 push·`BatchOp::PullPush`). 서버 거부·인증 실패 같은 다른 실패에는 없다
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub push_rejected: Option<crate::PushRejected>,
    /// 성공했지만 알릴 사유 (원격 checkout 이 갈라짐·로컬이 앞섬으로 업데이트하지 않고 전환했을 때)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// 병합되지 않아 지우지 않은 로컬 브랜치의 그때 커밋 (`BatchOp::DeleteBranch`). 강제 삭제 확인에 쓴다
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub not_merged: Option<String>,
}

impl RepoResult {
    /// 아직 결과가 없는 저장소 한 줄 (실패로 시작한다)
    pub(crate) fn new(path: PathBuf) -> Self {
        RepoResult {
            name: repo_name(&path),
            path,
            ok: false,
            skipped: None,
            message: String::new(),
            moved: None,
            branch_deletion: None,
            integration: None,
            upstream_set: None,
            cancelled: false,
            skipped_dirty: false,
            command: None,
            push_rejected: None,
            note: None,
            not_merged: None,
        }
    }

    /// 건너뛰기 (성공으로 센다)
    pub(crate) fn skip(&mut self, why: &str) {
        self.skipped = Some(why.into());
        self.ok = true;
    }

    /// 커밋하지 않은 변경 때문에 건너뛴다 (`skipped_dirty` 를 함께 켠다)
    pub(crate) fn skip_dirty(&mut self) {
        self.skip(reason::dirty());
        self.skipped_dirty = true;
    }

    /// 시작하기 전에 취소됐다 (건너뜀·실패와 따로 센다)
    pub(crate) fn cancel(&mut self) {
        self.skip(messages::cancelled());
        self.cancelled = true;
    }
}

/// 일괄 작업 결과
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BatchResult {
    pub label: String,
    pub results: Vec<RepoResult>,
    pub succeeded: u32,
    /// 건너뛴 저장소 (취소된 것은 빼고 `cancelled` 로 센다)
    pub skipped: u32,
    pub failed: u32,
    /// 취소돼 끝내지 못한 저장소 (`RepoResult::cancelled`)
    #[serde(default)]
    pub cancelled: u32,
}

impl BatchResult {
    /// 저장소별 결과로 수를 세어 결과를 만든다: 취소 → 건너뜀 → 실패 → 나머지는 성공
    pub(crate) fn tally(label: String, results: Vec<RepoResult>) -> Self {
        let cancelled = results.iter().filter(|r| r.cancelled).count() as u32;
        let skipped = results
            .iter()
            .filter(|r| r.skipped.is_some() && !r.cancelled)
            .count() as u32;
        let failed = results.iter().filter(|r| !r.ok).count() as u32;
        let succeeded = results.len() as u32 - skipped - failed - cancelled;
        BatchResult {
            label,
            results,
            succeeded,
            skipped,
            failed,
            cancelled,
        }
    }
}

/// 저장소 하나의 변경 (MR-08)
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RepoChanges {
    pub path: PathBuf,
    pub name: String,
    pub branch: Option<String>,
    pub entries: Vec<StatusEntry>,
    pub summary: StatusSummary,
}

/// 일괄 작업이 끝난 저장소마다 `FolderChanged` 를 보낸다. 감시가 없거나 놓쳐도 프런트가
/// 대상 저장소만 다시 읽는다 (PF-02)
fn notify_changed(folder: &FolderSession, results: &[RepoResult]) {
    for r in results {
        folder.sink.emit(CoreEvent::FolderChanged {
            session: folder.id,
            refs: true,
            repo: Some(r.path.clone()),
        });
    }
}

/// 전체 이름으로 준 ref 들의 업스트림을 읽는다 (ref 전체 이름 → 업스트림 전체 이름).
/// 없는 ref 는 결과에 없다. `for-each-ref` 의 패턴은 하위 ref 도 맞추므로 이름이 정확히 같은 것만 남긴다
async fn ref_upstreams(
    runner: &dyn GitRunner,
    work_tree: &Path,
    names: &[&str],
) -> Result<HashMap<String, Option<String>>, String> {
    let mut args = vec!["for-each-ref", "--format=%(refname)%00%(upstream)"];
    args.extend(names);
    let req = GitRequest::new(work_tree, args).with_env(EnvProfile::ReadInteractive);
    let out = runner.run(req).await.map_err(|e| e.to_string())?;
    if !out.exit.success() {
        return Err(mgit_model::redact_text(out.exit.stderr.trim()));
    }
    Ok(out
        .stdout_lossy()
        .lines()
        .filter_map(|line| {
            let (name, upstream) = line.split_once('\0')?;
            names.contains(&name).then(|| {
                (
                    name.to_string(),
                    (!upstream.is_empty()).then(|| upstream.to_string()),
                )
            })
        })
        .collect())
}

/// 로컬 브랜치 `name` 이 가리키는 커밋 (없으면 None). for-each-ref 패턴은 `name/하위` 도 맞추므로 이름이 정확히 같은
/// 줄만 받는다
async fn branch_tip(
    runner: &dyn GitRunner,
    work_tree: &Path,
    name: &str,
) -> Result<Option<String>, String> {
    let reference = format!("refs/heads/{name}");
    let req = GitRequest::new(
        work_tree,
        [
            "for-each-ref",
            "--format=%(refname)%00%(objectname)",
            reference.as_str(),
        ],
    )
    .with_env(EnvProfile::ReadInteractive);
    let out = runner.run(req).await.map_err(|e| e.to_string())?;
    if !out.exit.success() {
        return Err(mgit_model::redact_text(out.exit.stderr.trim()));
    }
    Ok(out.stdout_lossy().lines().find_map(|line| {
        let (found, oid) = line.split_once('\0')?;
        (found == reference).then(|| oid.to_string())
    }))
}

/// 저장소 하나의 로컬 브랜치 삭제 (`DeleteBranch`·`ForceDeleteBranch`). 진행 중 작업이 있거나 브랜치가 없으면 건너뛴다.
/// - 안전 삭제(`expected` 없음): `git branch -d`. 병합되지 않아 거부되면 그때 커밋을 `not_merged` 에 남긴다
/// - 강제 삭제(`expected` 있음): 커밋이 확인 때와 같을 때만 백업 ref 를 만들고 `git branch -D`. 백업을 못 만들면 지우지 않는다
///
/// 두 경우 모두 git 의 현재·다른 워크트리 checkout 보호는 그대로다
async fn delete_branch_one(
    inner: &CoreInner,
    work_tree: &Path,
    name: &str,
    expected: Option<&str>,
    in_op: bool,
    cancel: CancelToken,
    mut r: RepoResult,
) -> RepoResult {
    if in_op {
        r.skip(reason::in_progress());
        return r;
    }
    let tip = match branch_tip(inner.runner(), work_tree, name).await {
        Ok(Some(tip)) => tip,
        Ok(None) => {
            r.skip(reason::no_branch());
            return r;
        }
        Err(error) => {
            r.message = error;
            return r;
        }
    };
    let Some(expected) = expected else {
        let (ok, message) = run_git_env_cancel(
            inner,
            work_tree,
            &strs(&["branch", "-d", "--", name]),
            false,
            &[],
            Some(cancel),
        )
        .await;
        if !ok && classify_stderr(&message) == Some(GitHint::NotFullyMerged) {
            r.not_merged = Some(tip);
        }
        r.ok = ok;
        r.message = message;
        return r;
    };
    if !tip.eq_ignore_ascii_case(expected) {
        r.message = reason::changed_since_preview().into();
        return r;
    }
    // 지우는 커밋은 다른 곳에서 닿지 않을 수 있으므로 백업 ref 를 먼저 남긴다 (SF-04, 앱의 백업 묶음에 보인다)
    let (backup, _) = new_backup_name(name);
    let (ok, message) = run_git_env_cancel(
        inner,
        work_tree,
        &backup_ref_args(&backup, &tip, "branch delete"),
        false,
        &[],
        Some(cancel.clone()),
    )
    .await;
    if !ok {
        r.message = tr!(
            "백업을 만들지 못해 지우지 않았습니다: {message}",
            "Not deleted because the backup could not be created: {message}"
        );
        return r;
    }
    let (ok, message) = run_git_env_cancel(
        inner,
        work_tree,
        &strs(&["branch", "-D", "--", name]),
        false,
        &[],
        Some(cancel),
    )
    .await;
    if !ok {
        // 지우지 못했으면(다른 워크트리에서 사용 중 등) 브랜치가 그대로이므로 방금 만든 백업을 거둔다
        let _ = run_git(
            inner,
            work_tree,
            &strs(&["update-ref", "-d", &backup, &tip]),
            false,
        )
        .await;
    }
    r.ok = ok;
    r.message = message;
    r
}

/// 폴더 설정 키. `key` 는 세션 키(`FolderSession::key`)다 (그룹을 지울 때도 이 키로 지운다)
pub(crate) fn settings_key(key: &str) -> String {
    format!("folder:{key}")
}

/// git 하나를 돌리고 (성공, 메시지) 로
pub(crate) async fn run_git(
    inner: &CoreInner,
    work_tree: &Path,
    args: &[String],
    network: bool,
) -> (bool, String) {
    run_git_env(inner, work_tree, args, network, &[]).await
}

/// `run_git` 에 환경 변수를 더해 돈다 (자동 fetch 의 묻지 않는 인증 `MGIT_HELPER_SILENT`). 네트워크 명령이면 인증 태그를
/// 붙이고 끝나면 인증 결과를 알린다. 실패 메시지는 URL 토큰을 가린다
pub(crate) async fn run_git_env(
    inner: &CoreInner,
    work_tree: &Path,
    args: &[String],
    network: bool,
    env: &[(&str, &str)],
) -> (bool, String) {
    run_git_env_cancel(inner, work_tree, args, network, env, None).await
}

/// 취소 가능한 삭제 명령도 같은 인증·출력 처리 경로를 사용한다.
pub(crate) async fn run_git_env_cancel(
    inner: &CoreInner,
    work_tree: &Path,
    args: &[String],
    network: bool,
    env: &[(&str, &str)],
    cancel: Option<CancelToken>,
) -> (bool, String) {
    ok_or_message(&run_git_output(inner, work_tree, args, network, env, cancel).await)
}

/// git 결과를 (성공, 메시지) 로: 성공이면 stdout, 실패면 URL 토큰을 가린 stderr
pub(crate) fn ok_or_message(result: &Result<GitOutput, GitError>) -> (bool, String) {
    match result {
        Ok(out) if out.exit.success() => (true, out.stdout_lossy().trim().to_string()),
        Ok(out) => (false, mgit_model::redact_text(out.exit.stderr.trim())),
        Err(e) => (false, mgit_model::redact_text(&e.to_string())),
    }
}

/// `run_git_env_cancel` 과 같은 명령을 돌리고 출력을 그대로 돌려준다 (stdout·stderr 를 함께 봐야 하는 작업)
pub(crate) async fn run_git_output(
    inner: &CoreInner,
    work_tree: &Path,
    args: &[String],
    network: bool,
    env: &[(&str, &str)],
    cancel: Option<CancelToken>,
) -> Result<GitOutput, GitError> {
    let mut req = GitRequest::new(work_tree, args.iter().cloned()).with_env(if network {
        EnvProfile::Network
    } else {
        EnvProfile::Write
    });
    if let Some(cancel) = cancel {
        req = req.with_cancel(cancel);
    }
    let auth_tag = network.then(|| inner.auth_tag());
    if let Some(tag) = &auth_tag {
        req = req.with_env_var(mgit_helper::ENV_TAG, tag);
    }
    for (k, v) in env {
        req = req.with_env_var(k, v);
    }
    let result = inner.runner().run(req).await;
    if let Some(tag) = &auth_tag {
        let stderr = match &result {
            Ok(out) if !out.exit.success() => out.exit.stderr.as_str(),
            _ => "",
        };
        inner.report_auth(tag, stderr).await;
    }
    result
}

/// 문자열 슬라이스 → Vec<String>
pub(crate) fn strs(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| (*s).to_string()).collect()
}

/// 저장소 하나에 작업을 적용한다. 실패해도 결과 한 줄로 남긴다.
/// 판별 직후부터 git 쓰기가 끝날 때까지 그 저장소의 쓰기 잠금(`write_lock_for(common_dir)`)을 쥔다 — 같은
/// 저장소에 열린 세션(탭·가벼운 세션)의 쓰기 큐와 같은 잠금이라 일괄 pull 과 세션의 commit 이 겹치지 않고,
/// 더티·진행 중 검사가 실행 시점까지 유효하다. 태스크 하나가 쥐는 쓰기 잠금은 하나뿐이고(중첩 없음),
/// 세션이 없는 저장소에서는 아무도 기다리지 않는 잠금이라 동작이 전과 같다. 잠금을 기다리는 동안에도 취소를 본다
async fn run_batch_one(
    inner: Arc<CoreInner>,
    found: FoundRepo,
    op: Arc<BatchOp>,
    settings: Arc<FolderSettings>,
    cancel: CancelToken,
) -> RepoResult {
    let mut r = RepoResult::new(found.path.clone());
    let name = r.name.clone();
    if settings.excludes(&name) {
        r.skip(pick("제외됨 (폴더 설정)", "Excluded (folder settings)"));
        return r;
    }
    let runner = inner.runner();
    let d = match discover(runner, &found.path).await {
        Ok(d) => d,
        Err(e) => {
            r.message = e.to_string();
            return r;
        }
    };
    let lock = inner.write_lock_for(&d.common_dir);
    let _queued = tokio::select! {
        guard = lock.lock() => guard,
        () = cancel.cancelled() => {
            r.cancel();
            return r;
        }
    };
    if cancel.is_cancelled() {
        r.cancel();
        return r;
    }
    // 일괄 명령: 상태 검사 없이 그 작업 트리에서 그대로 실행한다 (쓰기 잠금은 위에서 쥐었다)
    if let BatchOp::RunCommand { args } = &*op {
        return crate::folder_command::execute(&inner, &d.work_tree, args, cancel, r).await;
    }
    if let BatchOp::DeleteRemoteBranch { targets, .. } | BatchOp::DeleteLocalBranches { targets } =
        &*op
    {
        let Some(target) = targets.iter().find(|target| target.path == found.path) else {
            r.skip("No confirmed deletion target");
            return r;
        };
        let delete_local = matches!(
            &*op,
            BatchOp::DeleteRemoteBranch {
                delete_local: true,
                ..
            }
        );
        let force = matches!(&*op, BatchOp::DeleteLocalBranches { .. });
        let result = branch_delete::execute(&inner, target, delete_local, force, &cancel).await;
        r.ok = result.ok();
        r.message = result.message();
        r.branch_deletion = Some(result);
        return r;
    }
    // 확인창이 승인한 저장소에만 하는 작업은 스캔한 경로가 그대로 작업 트리의 루트일 때만 돈다
    if matches!(
        &*op,
        BatchOp::Merge { .. }
            | BatchOp::Rebase { .. }
            | BatchOp::PullPush { .. }
            | BatchOp::ForceDeleteBranch { .. }
    ) && d.work_tree != found.path
    {
        r.skip(pick(
            "스캔 이후 저장소 경로가 변경되었습니다. 다시 확인하세요.",
            "Repository location changed since scanning. Preview again.",
        ));
        return r;
    }
    if let BatchOp::PullPush { mode, targets } = &*op {
        let Some(target) = targets.iter().find(|t| Path::new(&t.path) == found.path) else {
            r.skip("No confirmed integration target");
            return r;
        };
        return crate::folder_pull_push::execute(&inner, &d, target, *mode, cancel, r).await;
    }
    if let BatchOp::Merge {
        reference, targets, ..
    }
    | BatchOp::Rebase { reference, targets } = &*op
    {
        let Some(target) = targets.iter().find(|t| Path::new(&t.path) == found.path) else {
            r.skip("No confirmed integration target");
            return r;
        };
        let mode = if let BatchOp::Merge { mode, .. } = &*op {
            Some(*mode)
        } else {
            None
        };
        return crate::folder_integration::execute(
            &inner,
            &d.work_tree,
            reference,
            target,
            mode,
            &settings,
            cancel,
            r,
        )
        .await;
    }
    let status = match scanned_repo_status(runner, &d.work_tree).await {
        Ok(s) => s,
        Err(e) => {
            r.message = e.to_string();
            return r;
        }
    };
    let sum = status.summary();
    let dirty = sum.staged + sum.unstaged + sum.conflicted > 0;
    let in_op = in_progress_op(runner, &d.git_dir, &d.common_dir, &d.work_tree)
        .await
        .ok()
        .flatten()
        .is_some();
    // push 가 업스트림이 없던 branch 에 새로 지정할 업스트림 (`<원격>/<branch>`). 성공하면 결과에 남긴다
    let mut published: Option<String> = None;
    let (args, network): (Vec<String>, bool) = match &*op {
        BatchOp::Merge { .. } | BatchOp::Rebase { .. } => unreachable!("integration handled above"),
        BatchOp::DeleteRemoteBranch { .. } | BatchOp::DeleteLocalBranches { .. } => {
            unreachable!("deletion handled above")
        }
        BatchOp::RunCommand { .. } => unreachable!("command handled above"),
        BatchOp::PullPush { .. } => unreachable!("pull and push handled above"),
        BatchOp::DeleteBranch { name } => {
            // Git 자체의 미병합·현재 및 연결 워크트리 보호를 유지하며 강제 삭제하지 않는다.
            return delete_branch_one(&inner, &d.work_tree, name, None, in_op, cancel, r).await;
        }
        BatchOp::ForceDeleteBranch { name, targets } => {
            let Some(target) = targets.iter().find(|t| Path::new(&t.path) == found.path) else {
                r.skip("No confirmed deletion target");
                return r;
            };
            return delete_branch_one(
                &inner,
                &d.work_tree,
                name,
                Some(&target.oid),
                in_op,
                cancel,
                r,
            )
            .await;
        }
        BatchOp::Fetch { prune } => {
            let mut a = strs(&["fetch", "--all"]);
            if *prune {
                a.push("--prune".into());
            }
            (a, true)
        }
        BatchOp::Pull => {
            if in_op {
                r.skip(reason::in_progress());
                return r;
            }
            if dirty {
                r.skip_dirty();
                return r;
            }
            if status.branch.upstream.is_none() {
                r.skip(reason::no_upstream());
                return r;
            }
            let mode = match settings.pull_mode {
                BatchPullMode::FfOnly => "--ff-only",
                BatchPullMode::Rebase => "--rebase",
                BatchPullMode::Merge => "--no-rebase",
            };
            (strs(&["pull", mode]), true)
        }
        BatchOp::Push { new_upstream } => {
            let change = new_upstream.as_ref().and_then(|plan| {
                plan.replacements
                    .iter()
                    .find(|c| Path::new(&c.path) == found.path)
            });
            if let Some(change) = change {
                // 승인한 브랜치와 설정이 그대로일 때만 게시한다. 일반 push 로 대체하지 않는다.
                if !change
                    .still_matches(runner, &d.work_tree, &status.branch)
                    .await
                {
                    r.skip(pick(
                        "브랜치 또는 푸시 설정이 바뀌었습니다. 다시 확인하세요.",
                        "Branch or push settings changed. Review again.",
                    ));
                    return r;
                }
                let (args, upstream) = publish_to(&change.branch, change.remote.clone());
                published = Some(upstream);
                (args, true)
            } else if status.branch.upstream.is_some() {
                if status.branch.ahead == 0 {
                    r.skip(reason::nothing_to_push());
                    return r;
                }
                (strs(&["push"]), true)
            } else {
                // 업스트림이 없는 branch: 규칙을 받았을 때만 새 업스트림으로 게시한다 (ahead 를 셀 수 없어 보낼 commit 은 보지 않는다)
                let Some(plan) = new_upstream else {
                    r.skip(reason::no_upstream());
                    return r;
                };
                match publish_args(runner, &d.work_tree, &found.path, &status.branch, plan).await {
                    Ok((args, upstream)) => {
                        published = Some(upstream);
                        (args, true)
                    }
                    Err(NotRun::Skip(why)) => {
                        r.skip(&why);
                        return r;
                    }
                    Err(NotRun::Failed(e)) => {
                        r.message = e;
                        return r;
                    }
                }
            }
        }
        BatchOp::CreateBranch {
            name,
            checkout,
            start_point,
        } => {
            if *checkout && in_op {
                r.skip(reason::in_progress());
                return r;
            }
            if let Some(start) = start_point
                && !rev_resolves(runner, &d.work_tree, start).await
            {
                r.skip(&tr!(
                    "시작점을 찾을 수 없습니다: {}",
                    "Start point not found: {}",
                    short_ref(start)
                ));
                return r;
            }
            // 시작점이 원격 브랜치면 git 은 기본으로 새 브랜치가 그것을 추적하게 한다
            // (`branch.autoSetupMerge`). 그러면 push 가 이름이 다른 그 원격 브랜치를 갱신하게 되므로
            // 추적을 걸지 않는다. 시작점은 이름 뒤에 두고, checkout 은 `--` 로 경로와 헷갈리지 않게 한다
            let a = match (start_point, *checkout) {
                (Some(start), true) => {
                    strs(&["checkout", "-q", "--no-track", "-b", name, start, "--"])
                }
                (Some(start), false) => strs(&["branch", "--no-track", "--", name, start]),
                (None, true) => strs(&["checkout", "-q", "-b", name]),
                (None, false) => strs(&["branch", "--", name]),
            };
            (a, false)
        }
        BatchOp::Checkout { name } => {
            if in_op {
                r.skip(reason::in_progress());
                return r;
            }
            if dirty {
                r.skip_dirty();
                return r;
            }
            if status.branch.head.as_deref() == Some(name.as_str()) {
                r.skip(reason::already_on_branch());
                return r;
            }
            (strs(&["checkout", "-q", name, "--"]), false)
        }
        // 명령 하나로 끝나지 않는다 (판정 → 원격 브랜치 fetch → 비교 → 이동·전환): 따로 돈다
        BatchOp::CheckoutRemote { remote, branch } => {
            return checkout_remote_one(&inner, &d, remote, branch, dirty, in_op, cancel, r).await;
        }
        BatchOp::Worktree {
            branch,
            dest_root,
            create_branch,
        } => {
            let dest = dest_root.join(&name);
            if dest.exists() {
                r.skip(pick("경로가 이미 존재합니다", "Path already exists"));
                return r;
            }
            let dest_s = dest.to_string_lossy().into_owned();
            let a = if *create_branch {
                vec![
                    "worktree".to_string(),
                    "add".into(),
                    "-b".into(),
                    branch.clone(),
                    dest_s,
                ]
            } else {
                vec!["worktree".to_string(), "add".into(), dest_s, branch.clone()]
            };
            (a, false)
        }
        // 명령 하나로 끝나지 않는다 (fetch → 비교 → 이동): 따로 돈다
        BatchOp::UpdateBranch { name: branch } => {
            return update_branch_one(&inner, &d, branch, dirty, in_op, r).await;
        }
        BatchOp::RenameBranch { from, to } => {
            match rename_args(runner, &d.work_tree, from, to).await {
                Ok(args) => (args, false),
                Err(NotRun::Skip(why)) => {
                    r.skip(&why);
                    return r;
                }
                Err(NotRun::Failed(e)) => {
                    r.message = e;
                    return r;
                }
            }
        }
        // stash 는 명령 여럿(전후 확인·apply·drop)으로 돈다: `folder_stash.rs`. 로컬 작업이라 취소로 끊지 않는다
        BatchOp::StashPush {
            batch,
            message,
            include_untracked,
        } => {
            let save = crate::folder_stash::StashSave {
                batch,
                message: message.as_deref(),
                include_untracked: *include_untracked,
            };
            return crate::folder_stash::push_one(&inner, &d, &status, in_op, &save, r).await;
        }
        BatchOp::StashPop { batch } => {
            return crate::folder_stash::pop_one(&inner, &d, &status, in_op, batch, r).await;
        }
    };
    // fetch·pull 은 수동 fetch 경로다: 로컬 tag 집합이 바뀌면 열린 탭의 원격 tag 캐시를 오래됨으로 (TG-08 ④)
    let fetches = matches!(&*op, BatchOp::Fetch { .. } | BatchOp::Pull);
    let tags_before = if fetches {
        inner.tag_marks_at(&d.common_dir, &d.work_tree).await
    } else {
        None
    };
    // pull 은 전후 HEAD 로 무엇을 받았는지 센다 (이미 최신이면 0)
    let head_before = match &*op {
        BatchOp::Pull => head_oid(runner, &d.work_tree).await,
        _ => None,
    };
    // 네트워크에서 멈출 수 있는 fetch·push 는 취소하면 실행 중인 명령도 멈춘다 (저장소 탭의 취소와 같이 SIGTERM → 유예 →
    // SIGKILL, git 은 SIGTERM 에 잠금 파일을 지운다). 작업 트리를 바꾸는 pull·checkout 등은 중간에 끊지 않고 끝까지 둔다
    let interruptible = matches!(&*op, BatchOp::Fetch { .. } | BatchOp::Push { .. });
    let (ok, msg) = run_git_env_cancel(
        &inner,
        &d.work_tree,
        &args,
        network,
        &[],
        interruptible.then(|| cancel.clone()),
    )
    .await;
    if tags_before.is_some() {
        let tags_after = inner.tag_marks_at(&d.common_dir, &d.work_tree).await;
        inner.stale_if_tags_changed(&d.common_dir, tags_before, tags_after);
    }
    if !ok && interruptible && cancel.is_cancelled() {
        // 취소로 멈춘 명령: 원격에 일부가 반영됐을 수 있어 실패와 구분해 알린다
        r.skip(reason::interrupted());
        r.cancelled = true;
        r.message = msg;
        return r;
    }
    if ok
        && let (Some(from), Some(branch)) = (head_before, status.branch.head.clone())
        && let Some(to) = head_oid(runner, &d.work_tree).await
    {
        let commits = if from == to {
            0
        } else {
            commit_count(runner, &d.work_tree, &from, &to).await
        };
        r.moved = Some(RefMove {
            branch,
            from,
            to,
            commits,
        });
    }
    // 업스트림으로 보낸 push 가 거부됐으면 병합·리베이스를 물을 수 있게 상태를 남긴다 (새 업스트림 게시는 합칠 곳이 없다)
    if !ok && published.is_none() && matches!(&*op, BatchOp::Push { .. }) {
        r.push_rejected = crate::folder_pull_push::rejected_push(runner, &d, &msg).await;
    }
    if ok {
        r.upstream_set = published;
    }
    // 일괄 fetch(`--all`) 성공은 사용자 fetch 로 적어 둔다 — 자동 fetch 가 곧바로 다시 받지 않게 (M5)
    if ok && matches!(&*op, BatchOp::Fetch { .. }) {
        inner.note_fetched(&d.common_dir);
    }
    r.ok = ok;
    r.message = msg;
    r
}

/// 저장소 하나에서 git 쓰기를 하지 않는 이유 (이름 바꾸기·새 업스트림 게시): 건너뜀(사유) 또는 읽기 실패(메시지)
enum NotRun {
    Skip(String),
    Failed(String),
}

/// 업스트림이 없는 branch 를 게시하는 push 인자와 새 업스트림 이름(`<원격>/<branch>`). 원격은 `upstream_remote` 로
/// 고르고, refspec 은 단일 저장소 push 와 같이 `refs/heads/<b>:refs/heads/<b>`(같은 이름)다. 분리 HEAD, commit 이 없는
/// branch, 보낼 원격이 정해지지 않은 저장소는 건너뛴다. 강제 push 는 하지 않는다
async fn publish_args(
    runner: &dyn GitRunner,
    work_tree: &Path,
    path: &Path,
    branch: &BranchHeader,
    plan: &NewUpstream,
) -> Result<(Vec<String>, String), NotRun> {
    let Some(name) = branch.head.as_deref() else {
        return Err(NotRun::Skip(reason::detached().into()));
    };
    if branch.oid.is_none() {
        return Err(NotRun::Skip(reason::nothing_to_push().into()));
    }
    let remotes = remote_names(runner, work_tree)
        .await
        .map_err(|e| NotRun::Failed(mgit_model::redact_text(&e.to_string())))?;
    let chosen = plan
        .remotes
        .iter()
        .find(|choice| choice.path == path)
        .map(|choice| choice.remote.as_str());
    let remote = match upstream_remote(&remotes, chosen) {
        UpstreamRemote::Auto(remote) | UpstreamRemote::Selected(remote) => remote,
        UpstreamRemote::NeedsChoice => {
            return Err(NotRun::Skip(reason::remote_not_chosen().into()));
        }
        UpstreamRemote::Missing(remote) => {
            return Err(NotRun::Skip(messages::unknown_remote(&remote)));
        }
        UpstreamRemote::NoRemotes => return Err(NotRun::Skip(messages::no_remotes().into())),
    };
    Ok(publish_to(name, remote))
}

/// 로컬과 같은 이름의 원격 브랜치에만 게시하고 추적을 설정한다.
fn publish_to(name: &str, remote: String) -> (Vec<String>, String) {
    let upstream = format!("{remote}/{name}");
    let args = vec![
        "push".into(),
        "-u".into(),
        "--end-of-options".into(),
        remote,
        format!("refs/heads/{name}:refs/heads/{name}"),
    ];
    (args, upstream)
}

/// 일괄 이름 바꾸기 한 저장소의 git 인자 (단일 저장소 `rename_branch` 와 같다). `from` 이 없거나 `to` 가 이미 있으면
/// 건너뛴다 — 둘 다 전체 ref 이름으로 정확히 찾는다 (`for-each-ref` 패턴이 하위 ref 를 맞춰도 헷갈리지 않게)
async fn rename_args(
    runner: &dyn GitRunner,
    work_tree: &Path,
    from: &str,
    to: &str,
) -> Result<Vec<String>, NotRun> {
    let old = format!("refs/heads/{from}");
    let new = format!("refs/heads/{to}");
    let found = ref_upstreams(runner, work_tree, &[old.as_str(), new.as_str()])
        .await
        .map_err(NotRun::Failed)?;
    if !found.contains_key(&old) {
        return Err(NotRun::Skip(reason::no_branch().into()));
    }
    if found.contains_key(&new) {
        return Err(NotRun::Skip(tr!(
            "이미 사용 중인 이름입니다: {to}",
            "New name already exists: {to}"
        )));
    }
    Ok(strs(&["branch", "-m", "--end-of-options", from, to]))
}

/// 읽기 git 하나의 stdout (앞뒤 공백 제거). 실패하면 None
pub(crate) async fn read_out(
    runner: &dyn GitRunner,
    work_tree: &Path,
    args: &[&str],
) -> Option<String> {
    let req = GitRequest::new(work_tree, args.iter().map(|a| (*a).to_string()))
        .with_env(EnvProfile::ReadInteractive);
    let out = runner.run(req).await.ok()?;
    out.exit
        .success()
        .then(|| out.stdout_lossy().trim().to_string())
}

/// 지금 HEAD 가 가리키는 commit (없으면 None)
async fn head_oid(runner: &dyn GitRunner, work_tree: &Path) -> Option<String> {
    read_out(
        runner,
        work_tree,
        &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    )
    .await
}

/// `from..to` 의 commit 수 (읽지 못하면 0)
async fn commit_count(runner: &dyn GitRunner, work_tree: &Path, from: &str, to: &str) -> u32 {
    read_out(
        runner,
        work_tree,
        &["rev-list", "--count", &format!("{from}..{to}"), "--"],
    )
    .await
    .and_then(|n| n.parse().ok())
    .unwrap_or(0)
}

/// 일괄 branch 업데이트 (BR-09) 한 저장소. 호출자가 그 저장소의 쓰기 잠금을 쥐고 있다.
/// 대상 판정 → (이 작업 트리의 branch 면 진행 중·더티 검사) → 업스트림 ref 만 fetch(원격 tag 캐시 처리는 일괄 fetch 와
/// 같다) → 비교 → fast-forward 일 때만 옮긴다. 이미 최신이면 `moved.commits` 0, 갈라짐·로컬이 앞섬은 건너뜀
async fn update_branch_one(
    inner: &Arc<CoreInner>,
    d: &Discovered,
    branch: &str,
    dirty: bool,
    in_op: bool,
    mut r: RepoResult,
) -> RepoResult {
    let runner = inner.runner();
    let target = match branch_update::inspect(runner, &d.work_tree, branch).await {
        Ok(target) => target,
        Err(NotUpdatable::Failed(e)) => {
            r.message = e;
            return r;
        }
        Err(why) => {
            r.skip(&why.message());
            return r;
        }
    };
    if target.current && in_op {
        r.skip(reason::in_progress());
        return r;
    }
    if target.current && dirty {
        r.skip_dirty();
        return r;
    }
    if let Some(args) = branch_update::fetch_args(&target, false) {
        let tags_before = inner.tag_marks_at(&d.common_dir, &d.work_tree).await;
        let (ok, msg) = run_git(inner, &d.work_tree, &args, true).await;
        if tags_before.is_some() {
            let tags_after = inner.tag_marks_at(&d.common_dir, &d.work_tree).await;
            inner.stale_if_tags_changed(&d.common_dir, tags_before, tags_after);
        }
        if !ok {
            r.message = msg;
            return r;
        }
    }
    match branch_update::compare(runner, &d.work_tree, &target).await {
        Err(e) => r.message = e,
        Ok(BranchUpdate::Updated { from, to, commits }) => {
            let args = branch_update::ff_args(branch, target.current, &to);
            let (ok, msg) = run_git(inner, &d.work_tree, &args, false).await;
            r.ok = ok;
            r.message = msg;
            if ok {
                r.moved = Some(RefMove {
                    branch: branch.to_string(),
                    from,
                    to,
                    commits,
                });
            }
        }
        Ok(BranchUpdate::UpToDate) => {
            r.ok = true;
            r.moved = Some(RefMove {
                branch: branch.to_string(),
                from: target.oid.clone(),
                to: target.oid,
                commits: 0,
            });
        }
        Ok(BranchUpdate::Ahead { commits }) => r.skip(&branch_update::ahead_reason(commits)),
        Ok(BranchUpdate::Diverged { ahead, behind }) => {
            r.skip(&branch_update::diverged_reason(ahead, behind));
        }
    }
    r
}

/// 원격 브랜치 일괄 checkout (`BatchOp::CheckoutRemote`) 한 저장소. 호출자가 그 저장소의 쓰기 잠금을 쥐고 있다.
/// 1. 네트워크를 쓰기 전에 건너뛸 저장소를 가른다: 진행 중 작업, 커밋하지 않은 변경, 원격 추적 ref 없음, 같은 이름의
///    로컬이 업스트림이 없거나 다른 곳을 추적함, 그 로컬이 다른 워크트리에서 checkout 됨
/// 2. 그 원격 브랜치 ref 하나만 fetch 한다 (취소하면 명령도 멈춘다, 원격 tag 캐시 처리는 일괄 fetch 와 같다).
///    실패하면 전환하지 않는다
/// 3. 로컬이 없으면 갓 받은 원격 추적 ref 에서 추적 브랜치를 만든다. 있으면 비교해 뒤처졌을 때만 fast-forward 하고
///    전환한다 (`moved`). 이미 최신이면 `moved.commits` 0, 갈라짐·로컬이 앞섬은 옮기지 않고 전환하며 사유를 `note` 로
#[allow(clippy::too_many_arguments)]
async fn checkout_remote_one(
    inner: &Arc<CoreInner>,
    d: &Discovered,
    remote: &str,
    branch: &str,
    dirty: bool,
    in_op: bool,
    cancel: CancelToken,
    mut r: RepoResult,
) -> RepoResult {
    let runner = inner.runner();
    if in_op {
        r.skip(reason::in_progress());
        return r;
    }
    if dirty {
        r.skip_dirty();
        return r;
    }
    let tracking = format!("refs/remotes/{remote}/{branch}");
    let local = format!("refs/heads/{branch}");
    let upstreams =
        match ref_upstreams(runner, &d.work_tree, &[local.as_str(), tracking.as_str()]).await {
            Ok(map) => map,
            Err(e) => {
                r.message = e;
                return r;
            }
        };
    if !upstreams.contains_key(&tracking) {
        r.skip(&tr!(
            "원격 브랜치가 없습니다: {remote}/{branch}",
            "Remote branch not found: {remote}/{branch}"
        ));
        return r;
    }
    // 전환할 로컬 브랜치 (None 이면 새로 만든다)
    let target = match upstreams.get(&local) {
        // 같은 이름의 로컬이 정확히 그 원격 브랜치를 추적한다: 업데이트 판정에 쓸 위치를 읽는다
        Some(Some(upstream)) if upstream == &tracking => {
            match branch_update::inspect(runner, &d.work_tree, branch).await {
                Ok(target) => Some(target),
                Err(NotUpdatable::Failed(e)) => {
                    r.message = e;
                    return r;
                }
                // 다른 워크트리에서 checkout 중이면 git 도 전환을 거부한다: 받기 전에 그 사유로 건너뛴다
                Err(why) => {
                    r.skip(&why.message());
                    return r;
                }
            }
        }
        // 같은 이름의 로컬이 다른 곳을 추적하거나 업스트림이 없다. 그 로컬로 전환하면 고른 원격
        // 브랜치와 무관한 커밋에 서게 되므로 건드리지 않는다 (단일 저장소의
        // `LocalBranchTracksOther` 와 같은 상황. 일괄에서는 묻지 않고 건너뛴다)
        Some(Some(upstream)) => {
            r.skip(&tr!(
                "로컬 브랜치 {branch}은(는) {}을(를) 추적 중입니다",
                "Local {branch} tracks {}",
                short_ref(upstream)
            ));
            return r;
        }
        Some(None) => {
            r.skip(&tr!(
                "로컬 브랜치 {branch}은(는) {remote}/{branch}을(를) 추적하지 않습니다",
                "Local {branch} does not track {remote}/{branch}"
            ));
            return r;
        }
        None => None,
    };
    // 그 원격 브랜치 ref 하나만 받는다 (원격 쪽 이름도 `refs/heads/<b>`). 원격에서 지워졌으면 git 이 실패하고 전환하지
    // 않는다
    let fetch = branch_update::fetch_ref_args(remote, &local, &tracking, false);
    let tags_before = inner.tag_marks_at(&d.common_dir, &d.work_tree).await;
    let (ok, msg) =
        run_git_env_cancel(inner, &d.work_tree, &fetch, true, &[], Some(cancel.clone())).await;
    if tags_before.is_some() {
        let tags_after = inner.tag_marks_at(&d.common_dir, &d.work_tree).await;
        inner.stale_if_tags_changed(&d.common_dir, tags_before, tags_after);
    }
    if !ok {
        if cancel.is_cancelled() {
            // 취소로 멈춘 fetch: 실패와 구분해 알린다 (전환하지 않았다)
            r.skip(reason::interrupted());
            r.cancelled = true;
        }
        r.message = msg;
        return r;
    }
    let Some(target) = target else {
        // 로컬이 없다: 갓 받은 원격 추적 ref 에서 추적 브랜치를 만든다. 전체 ref 로 가리켜 `origin/x` 라는 로컬
        // 브랜치가 있어도 모호하지 않게 한다
        let create = strs(&[
            "switch",
            "-q",
            "--track",
            "-c",
            branch,
            "--end-of-options",
            &tracking,
        ]);
        (r.ok, r.message) = run_git(inner, &d.work_tree, &create, false).await;
        return r;
    };
    let compared = match branch_update::compare(runner, &d.work_tree, &target).await {
        Ok(compared) => compared,
        Err(e) => {
            r.message = e;
            return r;
        }
    };
    // 뒤처졌으면 먼저 옮긴다: 현재 브랜치면 `merge --ff-only`(작업 트리도 갱신), 아니면 `branch -f`. 옮긴 뒤 전환이
    // 실패해도 앞으로만 옮긴 것이라 그대로 두고 실패로 알린다
    if let BranchUpdate::Updated { to, .. } = &compared {
        let (ok, msg) = run_git(
            inner,
            &d.work_tree,
            &branch_update::ff_args(branch, target.current, to),
            false,
        )
        .await;
        r.message = msg;
        if !ok {
            return r;
        }
    }
    if !target.current {
        let switch = strs(&["switch", "-q", "--end-of-options", branch]);
        let (ok, msg) = run_git(inner, &d.work_tree, &switch, false).await;
        if !ok {
            r.message = msg;
            return r;
        }
    }
    r.ok = true;
    match compared {
        BranchUpdate::Updated { from, to, commits } => {
            r.moved = Some(RefMove {
                branch: branch.to_string(),
                from,
                to,
                commits,
            });
        }
        BranchUpdate::UpToDate => {
            r.moved = Some(RefMove {
                branch: branch.to_string(),
                from: target.oid.clone(),
                to: target.oid,
                commits: 0,
            });
        }
        BranchUpdate::Ahead { commits } => r.note = Some(branch_update::ahead_reason(commits)),
        BranchUpdate::Diverged { ahead, behind } => {
            r.note = Some(branch_update::diverged_reason(ahead, behind));
        }
    }
    r
}

impl Core {
    /// 폴더 설정 (MR-11)
    pub fn folder_settings(&self, session: SessionId) -> Result<FolderSettings, CoreError> {
        let folder = self.inner_arc().folders_get(session)?;
        Ok(self
            .store()
            .setting_get(&settings_key(&folder.key()))
            .ok()
            .flatten()
            .and_then(|j| serde_json::from_str(&j).ok())
            .unwrap_or_default())
    }

    /// 폴더 설정 저장
    pub fn set_folder_settings(
        &self,
        session: SessionId,
        settings: &FolderSettings,
    ) -> Result<(), CoreError> {
        let folder = self.inner_arc().folders_get(session)?;
        let json = serde_json::to_string(settings)
            .map_err(|e| CoreError::Invalid(messages::settings_serialize_failed(&e)))?;
        self.store()
            .setting_set(&settings_key(&folder.key()), &json)?;
        Ok(())
    }

    /// 일괄 작업 (MR-05·06·07). `repos` 가 비어 있으면 전부. 진행률은 폴더 세션의 Operation 이벤트로
    pub async fn folder_batch(
        &self,
        session: SessionId,
        op: BatchOp,
        repos: &[PathBuf],
    ) -> Result<BatchResult, CoreError> {
        op.validate()?;
        let inner = self.inner_arc();
        let folder = inner.folders_get(session)?;
        let settings = Arc::new(self.folder_settings(session)?);
        // 삭제에서는 빈 선택을 전체 저장소로 확대하지 않고 등록된 경로만 받는다.
        if matches!(&op, BatchOp::DeleteBranch { .. }) {
            if repos.is_empty() {
                return Err(CoreError::Invalid("No deletion targets".into()));
            }
            folder.select(repos)?;
        }
        let all = if let BatchOp::DeleteRemoteBranch { targets, .. }
        | BatchOp::DeleteLocalBranches { targets } = &op
        {
            let paths: Vec<_> = targets.iter().map(|target| target.path.clone()).collect();
            let groups = folder.select_groups(&paths)?;
            if groups
                .iter()
                .any(|group| !paths.contains(&group.found.path))
            {
                return Err(CoreError::Invalid(
                    "Deletion target must use the primary repository path".into(),
                ));
            }
            groups.into_iter().map(|group| group.found).collect()
        } else {
            folder.repos()
        };
        // 승인된 스냅샷 경로는 폴더의 실제 작업 트리여야 하며 다른 저장소로 확장하지 않는다.
        let integration_paths = match &op {
            BatchOp::Merge { targets, .. } | BatchOp::Rebase { targets, .. } => Some(
                targets
                    .iter()
                    .map(|t| PathBuf::from(&t.path))
                    .collect::<Vec<_>>(),
            ),
            BatchOp::PullPush { targets, .. } => {
                Some(targets.iter().map(|t| PathBuf::from(&t.path)).collect())
            }
            BatchOp::ForceDeleteBranch { targets, .. } => {
                Some(targets.iter().map(|t| PathBuf::from(&t.path)).collect())
            }
            _ => None,
        };
        if let Some(paths) = &integration_paths {
            folder.select(paths)?;
            if !repos.is_empty() {
                folder.select(repos)?;
                let confirmed: std::collections::HashSet<_> =
                    canonical_paths(paths).into_iter().collect();
                let selected: std::collections::HashSet<_> =
                    canonical_paths(repos).into_iter().collect();
                if confirmed != selected {
                    return Err(CoreError::Invalid(
                        "Integration targets do not match selected repositories".into(),
                    ));
                }
            }
        }
        // push 의 저장소별 원격 선택은 대상 목록과 같은 기준(정규화한 경로)으로 저장소에 맞춘다
        let op = match op {
            BatchOp::Push {
                new_upstream: Some(mut plan),
            } => {
                let selected = if plan.replacements.is_empty() {
                    vec![]
                } else {
                    canonical_paths(repos)
                };
                let mut seen = std::collections::HashSet::new();
                for change in &mut plan.replacements {
                    check_ref_name(&change.remote)?;
                    check_ref_name(&change.branch)?;
                    let path = PathBuf::from(&change.path);
                    let path = canonical_paths(&[path])
                        .pop()
                        .ok_or_else(|| CoreError::Invalid("Invalid push path".into()))?;
                    if !selected.contains(&path) || !seen.insert(path.clone()) {
                        return Err(CoreError::Invalid(
                            "Invalid upstream replacement selection".into(),
                        ));
                    }
                    change.path = path.display().to_string();
                }
                for choice in &mut plan.remotes {
                    if let Some(path) = canonical_paths(std::slice::from_ref(&choice.path)).pop() {
                        choice.path = path;
                    }
                }
                BatchOp::Push {
                    new_upstream: Some(plan),
                }
            }
            // 강제 삭제 대상도 저장소 목록과 같은 기준(정규화한 경로)으로 맞춰야 저장소마다 확인한 커밋을 찾는다
            BatchOp::ForceDeleteBranch { name, mut targets } => {
                for target in &mut targets {
                    let path = PathBuf::from(&target.path);
                    if let Some(path) = canonical_paths(std::slice::from_ref(&path)).pop() {
                        target.path = path.display().to_string();
                    }
                }
                BatchOp::ForceDeleteBranch { name, targets }
            }
            other => other,
        };
        let wanted = canonical_paths(integration_paths.as_deref().unwrap_or(repos));
        let targets: Vec<FoundRepo> = if wanted.is_empty() {
            all
        } else {
            all.into_iter()
                .filter(|r| wanted.iter().any(|p| p == &r.path))
                .collect()
        };
        if targets.is_empty() {
            return Err(CoreError::Invalid(
                pick("대상 저장소가 없습니다", "No target repositories").into(),
            ));
        }
        let result = self
            .batch_run(
                session,
                Arc::clone(&folder.sink),
                targets,
                op,
                (*settings).clone(),
            )
            .await?;
        notify_changed(&folder, &result.results);
        Ok(result)
    }

    /// 저장소 목록에 작업을 돌린다 (폴더·서브모듈 공용). 진행률은 `sink` 로 Operation 이벤트
    pub(crate) async fn batch_run(
        &self,
        session: SessionId,
        sink: Arc<dyn EventSink>,
        targets: Vec<FoundRepo>,
        op: BatchOp,
        settings: FolderSettings,
    ) -> Result<BatchResult, CoreError> {
        // 두 진입점(폴더·서브모듈)이 모두 여기를 지나므로 인자 검증을 여기서도 한다
        op.validate()?;
        let inner = self.inner_arc();
        let settings = Arc::new(settings);
        // stash 꺼내기는 묶음 id 대신 저장할 때의 메시지로 이름을 짓는다 (대상 저장소의 stash 목록에서 읽는다)
        let label = match &op {
            BatchOp::StashPop { batch } => {
                crate::folder_stash::pop_label_in(inner.runner(), &targets, batch).await
            }
            _ => op.label(),
        };
        let op = Arc::new(op);
        let handle = inner.ops.begin(session);
        let op_id = handle.id;
        sink.emit(CoreEvent::OperationStarted {
            session,
            op_id,
            kind: "batch".into(),
            label: label.clone(),
        });
        let total = targets.len();
        let sem = Arc::new(Semaphore::new(settings.parallelism()));
        let mut set = JoinSet::new();
        for found in targets {
            let inner = Arc::clone(&inner);
            let sem = Arc::clone(&sem);
            let op = Arc::clone(&op);
            let settings = Arc::clone(&settings);
            let cancel = handle.cancel.clone();
            set.spawn(async move {
                let _permit = sem.acquire().await;
                if cancel.is_cancelled() {
                    let mut r = RepoResult::new(found.path);
                    r.cancel();
                    return r;
                }
                run_batch_one(inner, found, op, settings, cancel).await
            });
        }
        let mut results = Vec::with_capacity(total);
        while let Some(joined) = set.join_next().await {
            if let Ok(res) = joined {
                sink.emit(CoreEvent::OperationProgress {
                    session,
                    op_id,
                    phase: res.name.clone(),
                    percent: Some(((results.len() + 1) * 100 / total) as u8),
                    message: if res.ok {
                        String::new()
                    } else {
                        res.message.clone()
                    },
                });
                results.push(res);
            }
        }
        results.sort_by(|a, b| a.path.cmp(&b.path));
        let result = BatchResult::tally(label, results);
        let (succeeded, skipped, failed, cancelled) = (
            result.succeeded,
            result.skipped,
            result.failed,
            result.cancelled,
        );
        let mut message = tr!(
            "성공 {succeeded} · 건너뜀 {skipped} · 실패 {failed}",
            "{succeeded} succeeded · {skipped} skipped · {failed} failed"
        );
        if cancelled > 0 {
            message.push_str(&tr!(" · 취소됨 {cancelled}", " · {cancelled} canceled"));
        }
        sink.emit(CoreEvent::OperationFinished {
            session,
            op_id,
            ok: failed == 0,
            cancelled: handle.cancel.is_cancelled(),
            message,
            lock_left: false,
        });
        inner.ops.end(op_id);
        Ok(result)
    }

    /// 변경이 있는 저장소의 상태 (MR-08). `repos` 가 비어 있으면 전부, 아니면 그 저장소만 읽는다
    /// (PF-02). 변경이 없는 저장소는 결과에 없다. 목록에 없는 경로는 거부한다
    pub async fn folder_changes(
        &self,
        session: SessionId,
        repos: &[PathBuf],
    ) -> Result<Vec<RepoChanges>, CoreError> {
        let inner = self.inner_arc();
        let folder = inner.folders_get(session)?;
        let sem = Arc::new(Semaphore::new(READ_CONCURRENCY));
        let mut set = JoinSet::new();
        for found in folder.select(repos)?.into_iter().map(|r| r.found) {
            let inner = Arc::clone(&inner);
            let sem = Arc::clone(&sem);
            // 묶음 읽기로 센다: 저장소 수만큼 퍼지는 배경 읽기가 사용자가 누른 읽기의 칸까지 차지하지 않게 (반응성 12)
            set.spawn(bulk_reads(async move {
                let _permit = sem.acquire().await;
                let runner = inner.runner();
                let d = discover(runner, &found.path).await.ok()?;
                let status = scanned_repo_status(runner, &d.work_tree).await.ok()?;
                if status.entries.is_empty() {
                    return None;
                }
                Some(RepoChanges {
                    name: repo_name(&found.path),
                    path: found.path,
                    branch: status.branch.head.clone(),
                    summary: status.summary(),
                    entries: status.entries,
                })
            }));
        }
        let mut out = Vec::new();
        while let Some(r) = set.join_next().await {
            if let Ok(Some(c)) = r {
                out.push(c);
            }
        }
        out.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(out)
    }

    /// 같은 메시지로 여러 저장소에 커밋 (MR-08). `stage_all` 이면 `add -A` 먼저.
    /// stage 된 변경이 없는 저장소는 건너뛴다
    pub async fn folder_commit(
        &self,
        session: SessionId,
        repos: &[PathBuf],
        message: &str,
        stage_all: bool,
    ) -> Result<BatchResult, CoreError> {
        self.folder_commit_each(session, repos, message, &[], stage_all)
            .await
    }

    /// 일괄 커밋 (MR-08): `per_repo` 에 메시지가 있는 저장소는 그 메시지로, 나머지는 공통 `message` 로 커밋한다.
    /// 저장소별 메시지가 비었거나 공백뿐이면 공통 메시지를 쓴다. 대상 중 쓸 메시지가 빈 저장소가 하나라도 있으면
    /// 아무것도 하지 않고 거부한다 (일부만 커밋되지 않게). 건너뛰기·검사는 `folder_commit` 과 같다
    pub async fn folder_commit_each(
        &self,
        session: SessionId,
        repos: &[PathBuf],
        message: &str,
        per_repo: &[RepoCommitMessage],
        stage_all: bool,
    ) -> Result<BatchResult, CoreError> {
        self.folder_commit_with(session, repos, message, per_repo, stage_all, None)
            .await
    }

    /// `folder_commit_each` 에 amend 를 더한 것. `amend` 가 없으면 완전히 같다. 있으면 새 커밋을 만들지 않는다:
    /// - 목록의 저장소만, 그 branch 의 HEAD 가 적힌 커밋일 때만 마지막 커밋에 합친다 (재확인·게시 확인·백업은
    ///   `folder_amend::prepare`). 목록에 없는 대상은 건너뛴다. `repos` 가 비면 "전부"가 아니라 목록의 저장소다
    /// - 메시지는 저장소별 → 공통 → 기존 유지 순서다. 비었거나 공백뿐이어도 거부하지 않는다
    /// - 이미 stage 된 것만 합친다. `stage_all` 은 함께 쓸 수 없다 (건너뛸 저장소의 index 를 바꾸지 않게)
    pub async fn folder_commit_with(
        &self,
        session: SessionId,
        repos: &[PathBuf],
        message: &str,
        per_repo: &[RepoCommitMessage],
        stage_all: bool,
        amend: Option<&[AmendTarget]>,
    ) -> Result<BatchResult, CoreError> {
        let plan = amend.map(AmendPlan::new).transpose()?;
        if plan.is_some() && stage_all {
            return Err(CoreError::Invalid(
                pick(
                    "커밋을 합칠 때는 모두 스테이징을 함께 쓸 수 없습니다",
                    "Stage all cannot be combined with amend",
                )
                .into(),
            ));
        }
        let own = own_commit_messages(per_repo);
        if plan.is_none() && message.trim().is_empty() && own.is_empty() {
            return Err(no_commit_message());
        }
        let inner = self.inner_arc();
        let folder = inner.folders_get(session)?;
        let wanted = canonical_paths(repos);
        let targets: Vec<FoundRepo> = folder
            .repos()
            .into_iter()
            .filter(|r| match &plan {
                Some(plan) if wanted.is_empty() => plan.get(&r.path).is_some(),
                _ => wanted.is_empty() || wanted.iter().any(|p| p == &r.path),
            })
            .collect();
        // 저장소에 쓸 메시지: 자기 메시지가 있으면 그것, 없으면 공통 메시지. 둘 다 비었으면 없다 (amend 만 허용)
        let message_of = |path: &Path| {
            own.get(path)
                .copied()
                .or_else(|| (!message.trim().is_empty()).then_some(message))
        };
        if plan.is_none() && targets.iter().any(|r| message_of(&r.path).is_none()) {
            return Err(no_commit_message());
        }
        let mut results = Vec::new();
        for found in targets {
            let commit_message = message_of(&found.path);
            let mut r = RepoResult::new(found.path.clone());
            let amend_target = plan.as_ref().map(|plan| plan.get(&found.path));
            if let Some(None) = amend_target {
                r.skip(reason::amend_not_confirmed());
                results.push(r);
                continue;
            }
            let amend_target = amend_target.flatten();
            let d = match discover(inner.runner(), &found.path).await {
                Ok(d) => d,
                Err(e) => {
                    r.message = e.to_string();
                    results.push(r);
                    continue;
                }
            };
            // 검사부터 commit 까지 그 저장소의 쓰기 잠금을 쥔다 (세션 쓰기 큐와 같은 잠금, 반복마다 풀림)
            let lock = inner.write_lock_for(&d.common_dir);
            let _queued = lock.lock().await;
            // 충돌이 남았거나 작업이 진행 중이면 건드리지 않는다. `add -A` 가 충돌 파일을 해결된 것으로
            // 만들고 commit 이 그 작업을 끝내 버린다
            let unmerged = list_unmerged(inner.runner(), &d.work_tree)
                .await
                .map_or(true, |entries| !entries.is_empty());
            let in_op = in_progress_op(inner.runner(), &d.git_dir, &d.common_dir, &d.work_tree)
                .await
                .ok()
                .flatten()
                .is_some();
            if unmerged || in_op {
                r.ok = true;
                r.skipped = Some(reason::in_progress().into());
                results.push(r);
                continue;
            }
            if stage_all {
                let (ok, msg) = run_git(&inner, &d.work_tree, &strs(&["add", "-A"]), false).await;
                if !ok {
                    r.message = msg;
                    results.push(r);
                    continue;
                }
            }
            // stage 된 변경이 있는지 (`diff --cached --name-only` 출력 유무)
            let req = GitRequest::new(&d.work_tree, ["diff", "--cached", "--name-only"])
                .with_env(EnvProfile::ReadInteractive);
            let staged = match inner.runner().run(req).await {
                Ok(out) => out.exit.success() && !out.stdout_lossy().trim().is_empty(),
                Err(_) => false,
            };
            if !staged {
                r.ok = true;
                r.skipped = Some(pick("스테이징된 변경이 없습니다", "No staged changes").into());
                results.push(r);
                continue;
            }
            // 단일 저장소 커밋과 같은 검사 (CF-24)
            if let Ok(markers) = staged_conflict_markers(inner.runner(), &d.work_tree).await
                && !markers.is_empty()
            {
                let mut files: Vec<String> = markers.into_iter().map(|m| m.path).collect();
                files.dedup();
                r.message = messages::conflict_markers(&files);
                results.push(r);
                continue;
            }
            if let Some(target) = amend_target
                && !folder_amend::prepare(&inner, &d.work_tree, target, &mut r).await
            {
                results.push(r);
                continue;
            }
            let req = commit_request(&d.work_tree, commit_message, amend_target.is_some());
            match inner.runner().run(req).await {
                Ok(out) if out.exit.success() => {
                    r.ok = true;
                    r.message = out.stdout_lossy().trim().to_string();
                }
                Ok(out) => r.message = out.exit.stderr.trim().to_string(),
                Err(e) => r.message = e.to_string(),
            }
            results.push(r);
        }
        notify_changed(&folder, &results);
        let label = if plan.is_some() {
            pick("일괄 커밋 합치기", "Batch amend")
        } else {
            pick("일괄 커밋", "Batch commit")
        };
        Ok(BatchResult::tally(label.into(), results))
    }
}

#[cfg(test)]
mod tests {
    use super::{UpstreamRemote, upstream_remote};

    /// 원격 이름 목록
    fn names(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    #[test]
    fn upstream_remote_picks_origin_automatically() {
        assert_eq!(
            upstream_remote(&names(&["origin"]), None),
            UpstreamRemote::Auto("origin".into())
        );
        // 원격이 여럿이어도 origin 이 있으면 묻지 않는다
        assert_eq!(
            upstream_remote(&names(&["fork", "origin"]), None),
            UpstreamRemote::Auto("origin".into())
        );
    }

    #[test]
    fn upstream_remote_prefers_users_choice() {
        assert_eq!(
            upstream_remote(&names(&["fork", "origin"]), Some("fork")),
            UpstreamRemote::Selected("fork".into())
        );
        assert_eq!(
            upstream_remote(&names(&["team", "fork"]), Some("team")),
            UpstreamRemote::Selected("team".into())
        );
        // 고른 원격이 그사이 사라졌으면 다른 원격으로 바꾸지 않는다
        assert_eq!(
            upstream_remote(&names(&["origin"]), Some("gone")),
            UpstreamRemote::Missing("gone".into())
        );
    }

    #[test]
    fn upstream_remote_needs_choice_without_origin() {
        // origin 이 없으면 하나뿐이어도 확인창이 미리 고른 값을 받아야 보낸다
        assert_eq!(
            upstream_remote(&names(&["upstream"]), None),
            UpstreamRemote::NeedsChoice
        );
        assert_eq!(
            upstream_remote(&names(&["team", "fork"]), None),
            UpstreamRemote::NeedsChoice
        );
    }

    #[test]
    fn upstream_remote_without_remotes() {
        assert_eq!(upstream_remote(&[], None), UpstreamRemote::NoRemotes);
        assert_eq!(
            upstream_remote(&[], Some("origin")),
            UpstreamRemote::NoRemotes
        );
    }
}
