//! 브랜치·태그 작업 (BR-02~06). 모두 쓰기 큐를 지난다

use mgit_l10n::{pick, tr};
use mgit_model::{EnvProfile, GitHint, GitRequest, Oid, RefKind};

use crate::branch_update::{self, BranchUpdate, NotUpdatable};
use crate::core::Core;
use crate::error::CoreError;
use crate::events::SessionId;
use crate::messages;
use crate::write::WriteSpec;

/// checkout 대상
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CheckoutTarget {
    /// 로컬 브랜치
    Branch(String),
    /// 원격 브랜치: 추적 브랜치를 만들며 체크아웃. 로컬 이름은 `local` 이 없으면 `name`.
    /// 그 로컬 브랜치가 이미 `remote/name` 을 추적하면 그 브랜치로 전환하고, 다른 곳을 추적하거나
    /// 업스트림이 없으면 `CoreError::LocalBranchTracksOther` 로 거부한다(네트워크를 쓰지 않는다). `local` 이 없고
    /// 다른 이름의 로컬 브랜치가 `remote/name` 을 추적하면 그 브랜치로 전환한다.
    /// 전환하기 전에 그 원격 브랜치 ref 하나만 fetch 한다(실패하면 아무것도 바꾸지 않는다). 새로 만드는 브랜치는 갓
    /// 받은 ref 에서 시작하고, 기존 로컬은 뒤처졌으면 fast-forward 한 뒤 전환한다(이미 그 브랜치면 `merge --ff-only`).
    /// 갈라졌거나 로컬이 앞서면 옮기지 않고 전환한다. 결과는 `RemoteCheckoutUpdate` 로 돌려준다
    RemoteBranch {
        remote: String,
        name: String,
        local: Option<String>,
    },
    /// 커밋 (detached)
    Commit(Oid),
    /// 새 브랜치를 만들며 체크아웃. `start` 가 없으면 HEAD
    NewBranch { name: String, start: Option<String> },
}

/// ref 이름이 옵션으로 오해될 수 없는지
fn check_name(name: &str) -> Result<(), CoreError> {
    if name.is_empty() || name.starts_with('-') || name.contains('\0') {
        return Err(CoreError::Invalid(messages::bad_name(name)));
    }
    Ok(())
}

/// 원격 checkout 이 이미 있던 로컬 브랜치로 전환한 결과 (`CheckoutTarget::RemoteBranch`). 새로 만든 브랜치에는 없다
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteCheckoutUpdate {
    /// 전환한 로컬 브랜치
    pub branch: String,
    /// 갓 받은 원격과 비교한 결과. `Updated` 면 fast-forward 했고, `Ahead`·`Diverged` 면 옮기지 않고 전환했다
    pub update: BranchUpdate,
}

/// 로컬 브랜치로 전환하는 쓰기 명세
fn switch_spec(branch: &str) -> WriteSpec {
    WriteSpec::new(["switch", "--end-of-options", branch])
}

impl Core {
    /// 체크아웃한다 (BR-02). `stash_first` 면 로컬 변경을 stash 하고 전환한 뒤 다시 적용한다 (BR-03).
    /// 실패 시 `CommandFailed.hint` 로 더티 작업 트리·다른 워크트리 체크아웃을 구분할 수 있다.
    /// 원격 브랜치는 먼저 그 ref 하나만 fetch 하고, 이미 있던 로컬로 전환했으면 그 업데이트 결과를 `Some` 으로 돌려준다
    pub async fn checkout(
        &self,
        session: SessionId,
        target: CheckoutTarget,
        stash_first: bool,
    ) -> Result<Option<RemoteCheckoutUpdate>, CoreError> {
        let mut args: Vec<String> = vec!["switch".into()];
        match &target {
            CheckoutTarget::Branch(name) => {
                check_name(name)?;
                args.push("--end-of-options".into());
                args.push(name.clone());
            }
            CheckoutTarget::RemoteBranch {
                remote,
                name,
                local,
            } => {
                let (steps, update) = self
                    .remote_checkout_steps(session, remote, name, local.as_deref())
                    .await?;
                self.run_checkout_steps(session, steps, stash_first).await?;
                return Ok(update);
            }
            CheckoutTarget::Commit(oid) => {
                args.push("--detach".into());
                args.push("--end-of-options".into());
                args.push(oid.to_hex());
            }
            CheckoutTarget::NewBranch { name, start } => {
                check_name(name)?;
                args.push("-c".into());
                args.push(name.clone());
                if let Some(start) = start {
                    check_name(start)?;
                    args.push("--end-of-options".into());
                    args.push(start.clone());
                }
            }
        }
        self.run_checkout_steps(session, vec![WriteSpec::new(args)], stash_first)
            .await?;
        Ok(None)
    }

    /// 원격 브랜치 checkout 의 단계를 정한다. 판정(어느 로컬로 갈지·`LocalBranchTracksOther`)은 네트워크를 쓰기 전에 하고,
    /// 그 원격 브랜치 ref 하나만 fetch 한 뒤(진행 표시 `fetch`) 단계를 고른다.
    /// - 로컬이 없으면: 갓 받은 원격 추적 ref 에서 추적 브랜치를 만드는 `switch --track -c`
    /// - 기존 로컬이 뒤처졌고 현재 브랜치가 아니면: 여기서 `branch -f` 로 옮기고(Undo `update <b>`) 단계는 `switch`
    /// - 기존 로컬이 뒤처졌고 현재 브랜치면: 단계는 `merge --ff-only` (stash 구간 안에서 돈다)
    /// - 이미 최신·갈라짐·로컬이 앞섬: 현재 브랜치가 아니면 `switch`, 현재 브랜치면 단계 없음
    ///
    /// 기존 로컬이 다른 워크트리에서 checkout 중이면 받지 않고 `switch` 만 둔다 — git 의 거부가 지금처럼
    /// `BranchCheckedOutElsewhere` 힌트로 간다
    async fn remote_checkout_steps(
        &self,
        session: SessionId,
        remote: &str,
        name: &str,
        local: Option<&str>,
    ) -> Result<(Vec<WriteSpec>, Option<RemoteCheckoutUpdate>), CoreError> {
        check_name(remote)?;
        check_name(name)?;
        let local_name = local.unwrap_or(name);
        check_name(local_name)?;
        let wanted = format!("refs/remotes/{remote}/{name}");
        let s = self.inner().get(session)?;
        let (existing, tracking) = {
            let st = s.state();
            let labels = &st.refs.labels;
            let existing = labels
                .iter()
                .find(|l| l.full_name == format!("refs/heads/{local_name}"))
                .map(|l| l.upstream.clone());
            // 로컬 이름을 정하지 않았으면 이미 이 원격 브랜치를 추적하는 브랜치로 간다
            let tracking = local
                .is_none()
                .then(|| {
                    labels.iter().find(|l| {
                        matches!(l.kind, RefKind::LocalBranch)
                            && l.upstream.as_deref() == Some(wanted.as_str())
                    })
                })
                .flatten()
                .map(|l| l.short_name.clone());
            (existing, tracking)
        };
        // 전환할 기존 로컬 (None 이면 새로 만든다)
        let switch_to = match (existing, tracking) {
            (Some(upstream), _) if upstream.as_deref() == Some(wanted.as_str()) => {
                Some(local_name.to_string())
            }
            (_, Some(other)) => Some(other),
            (None, None) => None,
            // 같은 이름의 로컬이 다른 원격을 추적하거나 업스트림이 없다. 어느 것을
            // 원하는지 알 수 없으므로 git 을 실행하지 않고 호출자에게 묻는다
            (Some(upstream), None) => {
                return Err(CoreError::LocalBranchTracksOther {
                    local: local_name.to_string(),
                    remote: remote.to_string(),
                    name: name.to_string(),
                    upstream,
                });
            }
        };
        let runner = self.inner().runner();
        let target = match &switch_to {
            Some(branch) => match branch_update::inspect(runner, &s.info.work_tree, branch).await {
                Ok(target) => Some(target),
                Err(NotUpdatable::OtherWorktree(_)) => {
                    return Ok((vec![switch_spec(branch)], None));
                }
                Err(why) => return Err(CoreError::Invalid(why.message())),
            },
            None => None,
        };
        // 그 원격 브랜치 ref 하나만 받는다. 실패하면(원격에서 지워짐·인증 등) 아무것도 바꾸지 않고 돌려준다
        let op = self.begin_operation(session, "fetch", &format!("fetch {remote} {name}"))?;
        let fetch =
            branch_update::fetch_ref_args(remote, &format!("refs/heads/{name}"), &wanted, true);
        self.run_write_tracking_tags(
            session,
            WriteSpec::new(fetch).network().with_op(op).progress(),
        )
        .await?;
        let Some(target) = target else {
            // 전체 ref 로 가리켜 `origin/x` 라는 로컬 브랜치가 있어도 모호하지 않게 한다
            let create = WriteSpec::new([
                "switch",
                "--track",
                "-c",
                local_name,
                "--end-of-options",
                &wanted,
            ]);
            return Ok((vec![create], None));
        };
        let update = branch_update::compare(runner, &s.info.work_tree, &target)
            .await
            .map_err(CoreError::Invalid)?;
        let mut steps = Vec::new();
        if !target.current {
            steps.push(switch_spec(&target.name));
        }
        if let BranchUpdate::Updated { from, to, .. } = &update {
            if !target.current {
                // checkout 하지 않은 브랜치는 작업 트리와 무관하게 먼저 옮긴다 (branch 업데이트와 같은 Undo 항목)
                if !self
                    .fast_forward_branch(session, &target.name, false, from, to)
                    .await?
                {
                    // 비교와 이동 사이에 다른 곳에서 브랜치가 움직였다 (쓰기 잠금 밖의 외부 git)
                    let branch = &target.name;
                    return Err(CoreError::Invalid(tr!(
                        "확인 이후 {branch}이(가) 변경되어 업데이트하지 않았습니다. 다시 시도하세요.",
                        "{branch} changed in the meantime, so it was not updated. Try again"
                    )));
                }
            } else {
                steps.push(
                    WriteSpec::new(branch_update::ff_args(&target.name, true, to))
                        .label(branch_update::update_label(&target.name)),
                );
            }
        }
        Ok((
            steps,
            Some(RemoteCheckoutUpdate {
                branch: target.name,
                update,
            }),
        ))
    }

    /// checkout 단계들을 차례로 돈다. `stash_first` 면 stash push → 단계들 → stash pop 순서이고, 단계가 실패해도 pop 은
    /// 시도한다(실패 시 변경은 stash 에 남는다). 치울 변경이 없으면 stash 없이 돈다. 단계가 없으면 아무것도 하지 않는다
    async fn run_checkout_steps(
        &self,
        session: SessionId,
        steps: Vec<WriteSpec>,
        stash_first: bool,
    ) -> Result<(), CoreError> {
        if steps.is_empty() {
            return Ok(());
        }
        let stashed = if stash_first {
            let before = self.stash_top(session).await?;
            self.run_write(
                session,
                WriteSpec::new([
                    "stash",
                    "push",
                    "-u",
                    "-m",
                    pick("mGit: 브랜치 전환", "mGit: switch branch"),
                ])
                .skip_refresh(),
            )
            .await?;
            // 치울 변경이 없으면 stash 가 만들어지지 않는다. 이때 pop 하면 예전 stash 를 꺼내게 된다
            self.stash_top(session).await? != before
        } else {
            false
        };
        if !stashed {
            for step in steps {
                self.run_write(session, step).await?;
            }
            return Ok(());
        }
        let mut stepped = Ok(());
        for step in steps {
            if let Err(e) = self.run_write(session, step.skip_refresh()).await {
                stepped = Err(e);
                break;
            }
        }
        // 단계 성공 여부와 관계없이 stash 를 되돌린다 (실패 시 변경은 stash 에 남는다)
        let popped = self
            .run_write(session, WriteSpec::new(["stash", "pop"]))
            .await;
        stepped?;
        popped?;
        Ok(())
    }

    /// 지금 맨 위 stash 의 oid. 없으면 `None`
    async fn stash_top(&self, session: SessionId) -> Result<Option<String>, CoreError> {
        let s = self.inner().get(session)?;
        let req = GitRequest::new(
            &s.info.work_tree,
            ["rev-parse", "-q", "--verify", "refs/stash"],
        )
        .with_env(EnvProfile::ReadInteractive);
        let out = self.inner().runner().run(req).await?;
        Ok(out
            .exit
            .success()
            .then(|| out.stdout_lossy().trim().to_string()))
    }

    /// 브랜치를 만든다. `checkout` 이면 바로 전환한다
    pub async fn create_branch(
        &self,
        session: SessionId,
        name: &str,
        start: Option<&str>,
        checkout: bool,
    ) -> Result<(), CoreError> {
        check_name(name)?;
        if checkout {
            self.checkout(
                session,
                CheckoutTarget::NewBranch {
                    name: name.to_string(),
                    start: start.map(str::to_string),
                },
                false,
            )
            .await?;
            return Ok(());
        }
        let mut args: Vec<String> = vec!["branch".into(), "--end-of-options".into(), name.into()];
        if let Some(start) = start {
            check_name(start)?;
            args.push(start.into());
        }
        self.run_write(session, WriteSpec::new(args)).await?;
        Ok(())
    }

    /// 브랜치 이름을 바꾼다 (BR-04)
    pub async fn rename_branch(
        &self,
        session: SessionId,
        old: &str,
        new: &str,
    ) -> Result<(), CoreError> {
        check_name(old)?;
        check_name(new)?;
        self.run_write(
            session,
            WriteSpec::new(["branch", "-m", "--end-of-options", old, new]),
        )
        .await?;
        Ok(())
    }

    /// 로컬 브랜치를 지운다. 병합되지 않은 브랜치는 `force` 가 아니면 `NotFullyMerged` 힌트로 거부된다 (BR-04)
    pub async fn delete_branch(
        &self,
        session: SessionId,
        name: &str,
        force: bool,
    ) -> Result<(), CoreError> {
        check_name(name)?;
        let flag = if force { "-D" } else { "-d" };
        // SF-04: 지우기 전 백업 ref
        let _ = self.backup_ref(session, name, "branch delete").await;
        self.run_write(
            session,
            WriteSpec::new(["branch", flag, "--end-of-options", name])
                .label(format!("branch {flag} {name}")),
        )
        .await?;
        Ok(())
    }

    /// 원격 브랜치를 지운다 (`git push <remote> --delete <name>`)
    pub async fn delete_remote_branch(
        &self,
        session: SessionId,
        remote: &str,
        name: &str,
    ) -> Result<(), CoreError> {
        check_name(remote)?;
        check_name(name)?;
        self.run_write(
            session,
            WriteSpec::new([
                "push",
                "--delete",
                "--end-of-options",
                remote,
                // 짧은 이름이면 원격의 같은 이름 태그가 지워질 수 있다
                &format!("refs/heads/{name}"),
            ])
            .network(),
        )
        .await?;
        Ok(())
    }

    /// 업스트림을 지정(`Some`)하거나 해제(`None`)한다 (BR-05)
    pub async fn set_upstream(
        &self,
        session: SessionId,
        branch: &str,
        upstream: Option<&str>,
    ) -> Result<(), CoreError> {
        check_name(branch)?;
        let args: Vec<String> = match upstream {
            Some(up) => {
                check_name(up)?;
                vec![
                    "branch".into(),
                    format!("--set-upstream-to={up}"),
                    "--end-of-options".into(),
                    branch.into(),
                ]
            }
            None => vec![
                "branch".into(),
                "--unset-upstream".into(),
                "--end-of-options".into(),
                branch.into(),
            ],
        };
        self.run_write(session, WriteSpec::new(args)).await?;
        Ok(())
    }

    /// 태그를 만든다. `message` 가 있으면 annotated (BR-06)
    pub async fn create_tag(
        &self,
        session: SessionId,
        name: &str,
        target: Option<&str>,
        message: Option<&str>,
        sign: bool,
    ) -> Result<(), CoreError> {
        check_name(name)?;
        let mut args: Vec<String> = vec!["tag".into()];
        let mut spec_stdin = None;
        // 서명 태그(-s)는 메시지가 필요하다. 없으면 이름을 쓴다 (CHG-08)
        let msg = message.or(if sign { Some(name) } else { None });
        if let Some(msg) = msg {
            args.push(if sign { "-s".into() } else { "-a".into() });
            // `git tag` 의 기본 정리(`strip`)는 편집기가 없어도 `#` 로 시작하는 줄을 지운다. 받은 메시지 그대로 남긴다
            args.push("--cleanup=whitespace".into());
            args.push("-F".into());
            args.push("-".into());
            spec_stdin = Some(msg.as_bytes().to_vec());
        }
        args.push("--end-of-options".into());
        args.push(name.into());
        if let Some(target) = target {
            check_name(target)?;
            args.push(target.into());
        }
        let mut spec = WriteSpec::new(args);
        if let Some(stdin) = spec_stdin {
            spec = spec.with_stdin(stdin);
        }
        self.run_write(session, spec).await?;
        Ok(())
    }
}

/// 삭제 거부가 "병합되지 않음" 때문인지
pub fn is_not_fully_merged(err: &CoreError) -> bool {
    matches!(err.hint(), Some(GitHint::NotFullyMerged))
}
