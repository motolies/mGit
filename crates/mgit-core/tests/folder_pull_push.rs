//! 일괄 push 의 거부 판정과 합치고 다시 push (`BatchOp::PullPush`) — 로컬 bare 원격으로 왕복한다
#![allow(clippy::unwrap_used)]
// unix 전용 테스트만 쓰는 import·도우미는 다른 OS 빌드에서 쓰이지 않는다
#![cfg_attr(not(unix), allow(unused_imports, unused_variables, dead_code))]

mod common;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use common::{collector, core_watching, isolated_core, wait_for, wait_quiet};
use mgit_core::{
    BatchOp, BatchResult, CommandLogRecord, Core, CoreError, CoreEvent, FolderSettings,
    IntegrationOutcome, NewUpstream, PullPushMode, PullPushTarget, PushRejected, RepoResult,
    SessionId,
};
use mgit_testkit::TestRepo;
use tempfile::TempDir;
use tokio::sync::mpsc::UnboundedReceiver;

const MODES: [PullPushMode; 2] = [PullPushMode::Merge, PullPushMode::Rebase];
const SHARED: &str = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";

/// 저장소 하나와 그 원격(bare), 같은 원격을 보는 다른 clone
struct Cloned {
    repo: TestRepo,
    remote: PathBuf,
    other: TestRepo,
}

/// 폴더 안에 원격이 있는 저장소를 만든다. main 이 `origin/main` 을 추적하고 `shared.txt` 가 올라가 있다
fn cloned(root: &Path, name: &str) -> Cloned {
    let path = root.join(name);
    std::fs::create_dir_all(&path).unwrap();
    let mut repo = TestRepo::at(&path);
    repo.git_ok(["init", "-q", "-b", "main"]);
    repo.write_file("shared.txt", SHARED);
    repo.commit("base");
    let remote = repo.add_bare_remote();
    repo.git_ok(["push", "-q", "-u", "origin", "main"]);
    let other = clone_of(&remote);
    Cloned {
        repo,
        remote,
        other,
    }
}

/// bare 원격의 main 을 checkout 한 다른 clone
fn clone_of(remote: &Path) -> TestRepo {
    let mut other = TestRepo::init();
    other.git_ok(["remote", "add", "origin", &remote.to_string_lossy()]);
    other.git_ok(["fetch", "-q", "origin"]);
    other.git_ok(["checkout", "-q", "-b", "main", "--track", "origin/main"]);
    other
}

/// 다른 clone 이 `shared.txt` 첫 줄을 바꿔 원격에 올린다
fn advance_remote(c: &mut Cloned) {
    c.other
        .write_file("shared.txt", &SHARED.replacen('1', "remote", 1));
    c.other.commit("remote change");
    c.other.git_ok(["push", "-q", "origin", "main"]);
}

/// 원격과 갈라진 저장소 (ahead 1 / behind 1, 추적 ref 는 아직 모른다). `conflicting` 이면 같은 줄을 바꾼 커밋이다
fn diverged(root: &Path, name: &str, conflicting: bool) -> Cloned {
    let mut c = cloned(root, name);
    advance_remote(&mut c);
    if conflicting {
        c.repo
            .write_file("shared.txt", &SHARED.replacen('1', "local", 1));
    }
    c.repo.commit("local change");
    c
}

/// 정규화한 임시 폴더 (macOS 의 `/var` → `/private/var`)
fn folder() -> (TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    (dir, root)
}

/// 폴더를 연다
async fn open(core: &Core, root: &Path) -> (SessionId, UnboundedReceiver<CoreEvent>) {
    let (sink, rx) = collector();
    (core.open_folder(root, sink).await.unwrap().session, rx)
}

/// 일괄 push (빈 목록 = 전부)
async fn push(core: &Core, fid: SessionId, repos: &[PathBuf]) -> BatchResult {
    core.folder_batch(fid, BatchOp::Push { new_upstream: None }, repos)
        .await
        .unwrap()
}

/// 합치고 다시 push
async fn pull_push(
    core: &Core,
    fid: SessionId,
    mode: PullPushMode,
    targets: Vec<PullPushTarget>,
) -> BatchResult {
    core.folder_batch(fid, BatchOp::PullPush { mode, targets }, &[])
        .await
        .unwrap()
}

/// 이름으로 찾은 저장소 결과
fn row<'a>(r: &'a BatchResult, name: &str) -> &'a RepoResult {
    r.results.iter().find(|x| x.name == name).unwrap()
}

/// main → origin/main 인 대상 (거부 결과에서 확인창이 만드는 것)
fn target(root: &Path, name: &str) -> PullPushTarget {
    PullPushTarget {
        path: root.join(name).to_string_lossy().into_owned(),
        branch: "main".into(),
        upstream: "refs/remotes/origin/main".into(),
    }
}

/// 현재 커밋
fn head(repo: &mut TestRepo) -> String {
    repo.git_ok(["rev-parse", "HEAD"]).trim().to_string()
}

/// 원격의 branch 커밋 (받은 쪽에 직접 묻는다)
fn remote_head(remote: &Path, branch: &str) -> String {
    let mut bare = TestRepo::at(remote);
    bare.git_ok(["rev-parse", &format!("refs/heads/{branch}")])
        .trim()
        .to_string()
}

/// 바뀌면 안 되는 것: HEAD·작업 트리 상태·스태시·추적 ref
fn untouched(repo: &mut TestRepo) -> [String; 4] {
    [
        repo.git_ok(["rev-parse", "HEAD"]),
        repo.git_ok(["status", "--porcelain=v1"]),
        repo.git_ok(["stash", "list"]),
        repo.git_ok(["for-each-ref", "refs/remotes"]),
    ]
}

/// `refs/mgit/backup/` 아래의 ref 와 커밋
fn backups(repo: &mut TestRepo) -> Vec<(String, String)> {
    repo.git_ok([
        "for-each-ref",
        "--format=%(refname) %(objectname)",
        "refs/mgit/backup/",
    ])
    .lines()
    .filter_map(|l| l.split_once(' '))
    .map(|(a, b)| (a.to_string(), b.to_string()))
    .collect()
}

/// 그 작업 트리에서 돈 명령 중 첫 인자가 `sub` 인 것 (시간순)
fn commands(core: &Core, cwd: &Path, sub: &str) -> Vec<CommandLogRecord> {
    let mut log = core.command_log_recent(usize::MAX);
    log.reverse();
    log.into_iter()
        .filter(|r| r.cwd == cwd && r.args.first().is_some_and(|a| a == sub))
        .collect()
}

/// bare 원격에 hook 을 둔다
#[cfg(unix)]
fn remote_hook(remote: &Path, name: &str, body: &str) {
    use std::os::unix::fs::PermissionsExt;
    let path = remote.join("hooks").join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, body).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// 파일이 생길 때까지 기다린다
async fn wait_file(path: &Path) {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while !path.exists() {
        assert!(
            tokio::time::Instant::now() < deadline,
            "{} 이(가) 생기지 않았다",
            path.display()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// 시작된 일괄 작업의 번호
async fn started_op(rx: &mut UnboundedReceiver<CoreEvent>) -> u64 {
    let events = wait_for(rx, Duration::from_secs(10), |e| {
        matches!(e, CoreEvent::OperationStarted { .. })
    })
    .await;
    events
        .iter()
        .find_map(|e| match e {
            CoreEvent::OperationStarted { op_id, .. } => Some(*op_id),
            _ => None,
        })
        .unwrap()
}

// ── 거부 판정 ────────────────────────────────────────────────────────────────

/// 원격에 새 커밋이 있어 거부된 저장소만 표시된다. 보낸 저장소는 성공이고, 표시에는 확인창에 쓸 branch·업스트림·
/// 로컬 병합 커밋 수·커밋하지 않은 변경 여부가 있다. git 원문은 메시지에 남는다
#[tokio::test]
async fn push_marks_only_repositories_behind_the_remote() {
    let (_dir, root) = folder();
    let mut sent = cloned(&root, "sent");
    sent.repo.commit("local");
    // 추적 ref 가 원격을 모르는 저장소(fetch first)와 아는 저장소(non-fast-forward)
    let mut stale = diverged(&root, "stale", false);
    stale.repo.write_file("new.txt", "untracked\n");
    let mut fetched = diverged(&root, "fetched", false);
    fetched.repo.git_ok(["fetch", "-q", "origin"]);
    fetched.repo.checkout_new("topic");
    fetched.repo.commit("topic");
    fetched.repo.checkout("main");
    fetched.repo.merge(&["topic"], "merge topic");
    fetched.repo.write_file("shared.txt", "mine\n");

    let core = isolated_core(&sent.repo).await;
    let (fid, _rx) = open(&core, &root).await;
    let r = push(&core, fid, &[]).await;

    assert_eq!((r.succeeded, r.skipped, r.failed), (1, 0, 2), "{r:?}");
    let ok = row(&r, "sent");
    assert!(ok.ok && ok.push_rejected.is_none(), "{ok:?}");
    let sent_head = head(&mut sent.repo);
    assert_eq!(remote_head(&sent.remote, "main"), sent_head);

    let expected = PushRejected {
        branch: "main".into(),
        upstream: "refs/remotes/origin/main".into(),
        blocked: None,
        merge_commits: 0,
        uncommitted: false,
    };
    let first = row(&r, "stale");
    assert_eq!(first.push_rejected.as_ref(), Some(&expected), "{first:?}");
    assert!(
        !first.ok && first.message.contains("(fetch first)"),
        "{first:?}"
    );
    let second = row(&r, "fetched");
    assert!(
        !second.ok && second.message.contains("(non-fast-forward)"),
        "{second:?}"
    );
    assert_eq!(
        second.push_rejected.as_ref(),
        Some(&PushRejected {
            merge_commits: 1,
            uncommitted: true,
            ..expected
        }),
        "{second:?}"
    );
}

/// 서버 거부(hook)·로컬 hook 실패·인증 실패·원격 없음은 `push_rejected` 로 표시하지 않는다 (선택지가 없다). hook 이 `fetch first` 같은
/// 말을 해도 같다
#[cfg(unix)]
#[tokio::test]
async fn other_push_failures_are_not_marked_as_rejected() {
    let (_dir, root) = folder();
    let scripts = tempfile::tempdir().unwrap();
    let mut server = cloned(&root, "server");
    remote_hook(
        &server.remote,
        "pre-receive",
        "#!/bin/sh\necho ' ! [rejected] main -> main (fetch first)'\necho 'please fetch first (non-fast-forward)'\nexit 1\n",
    );
    server.repo.commit("local");
    let mut hook = cloned(&root, "hook");
    hook.repo.install_hook("pre-push", "#!/bin/sh\nexit 1\n");
    hook.repo.commit("local");
    let mut lost = cloned(&root, "lost");
    lost.repo.commit("local");
    lost.repo
        .git_ok(["remote", "set-url", "origin", "/nonexistent/mgit.git"]);
    let mut auth = cloned(&root, "auth");
    auth.repo.commit("local");
    let ssh = scripts.path().join("ssh.sh");
    std::fs::write(
        &ssh,
        "#!/bin/sh\necho 'git@example.invalid: Permission denied (publickey).' >&2\nexit 255\n",
    )
    .unwrap();
    std::fs::set_permissions(&ssh, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    auth.repo
        .git_ok(["config", "core.sshCommand", &ssh.to_string_lossy()]);
    auth.repo.git_ok([
        "remote",
        "set-url",
        "origin",
        "ssh://git@example.invalid/x.git",
    ]);

    let core = isolated_core(&server.repo).await;
    let (fid, _rx) = open(&core, &root).await;
    let r = push(&core, fid, &[]).await;

    assert_eq!(r.failed, 4, "{r:?}");
    for name in ["server", "hook", "lost", "auth"] {
        let x = row(&r, name);
        assert!(!x.ok && x.push_rejected.is_none(), "{name}: {x:?}");
    }
    // 시험이 노린 실패인지 (준비가 잘못돼 다른 실패가 난 것이 아닌지)
    assert!(row(&r, "server").message.contains("[remote rejected]"));
    assert!(row(&r, "hook").message.contains("failed to push some refs"));
    assert!(row(&r, "auth").message.contains("Permission denied"));
}

/// 업스트림을 새로 지정하며 게시하다 거부된 push(원격에 같은 이름의 다른 branch)는 표시하지 않는다: 합칠 업스트림이 없다
#[tokio::test]
async fn rejected_publish_is_a_plain_failure() {
    let (_dir, root) = folder();
    let mut a = diverged(&root, "a", false);
    a.repo.git_ok(["branch", "-q", "--unset-upstream"]);
    let core = isolated_core(&a.repo).await;
    let (fid, _rx) = open(&core, &root).await;

    let r = core
        .folder_batch(
            fid,
            BatchOp::Push {
                new_upstream: Some(NewUpstream::default()),
            },
            &[],
        )
        .await
        .unwrap();

    let x = row(&r, "a");
    assert!(!x.ok && x.message.contains("[rejected]"), "{x:?}");
    assert!(x.push_rejected.is_none(), "{x:?}");
}

/// 거부됐지만 여기서 합칠 수 없는 저장소는 사유가 붙는다: 진행 중 작업, push 대상이 업스트림과 다름, 업스트림이 원격
/// 브랜치가 아님, 거부된 것이 현재 branch 가 아님
#[tokio::test]
async fn rejected_repositories_that_cannot_be_integrated_here_carry_a_reason() {
    let (_dir, root) = folder();
    // 진행 중인 병합
    let mut merging = diverged(&root, "merging", false);
    merging
        .repo
        .git_ok(["checkout", "-q", "-b", "side", "HEAD~1"]);
    merging
        .repo
        .write_file("shared.txt", &SHARED.replacen('9', "side", 1));
    merging.repo.commit("side");
    merging.repo.checkout("main");
    merging
        .repo
        .write_file("shared.txt", &SHARED.replacen('9', "main", 1));
    merging.repo.commit("main");
    assert!(!merging.repo.git(["merge", "side"]).status.success());
    // 다른 원격으로 보내는 저장소 (그 원격이 앞서 있다)
    let mut fork = cloned(&root, "fork");
    let fork_remote = fork.repo.add_bare_remote_named("fork");
    fork.repo.git_ok(["push", "-q", "fork", "main"]);
    let mut fork_other = clone_of(&fork_remote);
    fork_other.commit("fork change");
    fork_other.git_ok(["push", "-q", "origin", "main"]);
    fork.repo.git_ok(["config", "push.default", "current"]);
    fork.repo.git_ok(["config", "remote.pushDefault", "fork"]);
    fork.repo.commit("local");
    // 로컬 branch 를 추적하는 저장소
    let mut local = cloned(&root, "local");
    local.repo.git_ok(["checkout", "-q", "-b", "topic"]);
    local.repo.commit("topic");
    local.repo.checkout("main");
    local.repo.commit("main");
    local.repo.checkout("topic");
    local
        .repo
        .git_ok(["branch", "-q", "--set-upstream-to=main", "topic"]);
    local.repo.git_ok(["config", "push.default", "upstream"]);
    // 여러 branch 를 보내는 설정에서 현재 branch 는 올라가고 다른 branch 만 거부됐다
    let mut matching = cloned(&root, "matching");
    matching.repo.git_ok(["push", "-q", "origin", "main:dev"]);
    matching.other.git_ok(["fetch", "-q", "origin"]);
    matching
        .other
        .git_ok(["checkout", "-q", "-b", "dev", "--track", "origin/dev"]);
    matching.other.commit("remote dev");
    matching.other.git_ok(["push", "-q", "origin", "dev"]);
    matching.repo.git_ok(["branch", "-q", "dev"]);
    matching.repo.checkout("dev");
    matching.repo.commit("local dev");
    matching.repo.checkout("main");
    matching.repo.commit("local main");
    matching.repo.git_ok(["config", "push.default", "matching"]);

    let core = isolated_core(&merging.repo).await;
    let (fid, _rx) = open(&core, &root).await;
    let r = push(&core, fid, &[]).await;

    assert_eq!(r.failed, 4, "{r:?}");
    let blocked = |name: &str| {
        let x = row(&r, name);
        x.push_rejected
            .clone()
            .unwrap_or_else(|| panic!("{name}: {x:?}"))
            .blocked
    };
    assert_eq!(
        blocked("merging").as_deref(),
        Some("진행 중인 작업이 있습니다")
    );
    let elsewhere = "푸시 대상이 업스트림과 다릅니다. 저장소 탭에서 직접 합치세요.";
    assert_eq!(blocked("fork").as_deref(), Some(elsewhere));
    assert_eq!(blocked("matching").as_deref(), Some(elsewhere));
    assert_eq!(
        blocked("local").as_deref(),
        Some("업스트림이 원격 브랜치가 아닙니다. 저장소 탭에서 직접 합치세요.")
    );
    let main = head(&mut matching.repo);
    assert_eq!(remote_head(&matching.remote, "main"), main);
}

/// 거부된 ref 는 이름이 정확히 같을 때만 현재 branch 의 업스트림으로 본다. 업스트림 이름의 끝이 거부된 이름과 같은
/// 저장소(`origin/feature/main` 과 `main`, `origin/x/dev` 와 `dev`)에서 다른 branch 만 거부되면 합칠 수 없다. 원격 이름이나
/// branch 이름에 `/` 가 있어도, 로컬과 업스트림의 이름이 달라도 자기 것이 거부되면 합칠 수 있다
#[tokio::test]
async fn rejected_ref_must_be_exactly_the_upstream_branch() {
    /// 다른 clone 이 `branch` 를 앞세운다
    fn advance(other: &mut TestRepo, branch: &str) {
        other.git_ok(["fetch", "-q", "origin"]);
        other.git_ok(["checkout", "-q", "-B", branch, &format!("origin/{branch}")]);
        other.write_file("shared.txt", &SHARED.replacen('1', "remote", 1));
        other.stage(&["shared.txt"]);
        other.commit_staged("remote change");
        other.git_ok(["push", "-q", "origin", branch]);
    }
    let (_dir, root) = folder();
    // 현재 branch 는 올라가고 이름이 그 끝과 같은 `main` 만 거부된다
    let mut suffix = cloned(&root, "suffix");
    suffix.repo.checkout_new("feature/main");
    suffix
        .repo
        .git_ok(["push", "-q", "-u", "origin", "feature/main"]);
    suffix.repo.checkout("main");
    suffix.repo.commit("local main");
    suffix.repo.checkout("feature/main");
    suffix.repo.commit("local feature");
    advance(&mut suffix.other, "main");
    suffix.repo.git_ok(["config", "push.default", "matching"]);
    // 자기 것(`feature/main`)이 거부된다
    let mut own = cloned(&root, "own");
    own.repo.checkout_new("feature/main");
    own.repo
        .git_ok(["push", "-q", "-u", "origin", "feature/main"]);
    own.repo.commit("local feature");
    advance(&mut own.other, "feature/main");
    // 이름이 다른 업스트림(`topic` → `origin/x/dev`)이 거부된다
    let mut renamed = cloned(&root, "renamed");
    renamed.repo.git_ok(["push", "-q", "origin", "main:x/dev"]);
    renamed.repo.git_ok(["fetch", "-q", "origin"]);
    renamed
        .repo
        .git_ok(["checkout", "-q", "-b", "topic", "--track", "origin/x/dev"]);
    renamed.repo.git_ok(["config", "push.default", "upstream"]);
    renamed.repo.commit("local topic");
    advance(&mut renamed.other, "x/dev");
    // 원격 이름에 `/` 가 있다
    let mut slashed = cloned(&root, "slashed");
    slashed
        .repo
        .git_ok(["remote", "rename", "origin", "team/fork"]);
    slashed.repo.commit("local");
    advance(&mut slashed.other, "main");

    let core = isolated_core(&suffix.repo).await;
    let (fid, _rx) = open(&core, &root).await;
    let r = push(&core, fid, &[]).await;

    assert_eq!(r.failed, 4, "{r:?}");
    let state = |name: &str| {
        let x = row(&r, name);
        let p = x
            .push_rejected
            .clone()
            .unwrap_or_else(|| panic!("{name}: {x:?}"));
        (p.upstream, p.blocked)
    };
    let sent = head(&mut suffix.repo);
    assert_eq!(remote_head(&suffix.remote, "feature/main"), sent);
    assert_eq!(
        state("suffix"),
        (
            "refs/remotes/origin/feature/main".into(),
            Some("푸시 대상이 업스트림과 다릅니다. 저장소 탭에서 직접 합치세요.".into())
        )
    );
    for (name, upstream) in [
        ("own", "refs/remotes/origin/feature/main"),
        ("renamed", "refs/remotes/origin/x/dev"),
        ("slashed", "refs/remotes/team/fork/main"),
    ] {
        assert_eq!(state(name), (upstream.into(), None), "{name}");
    }
}

// ── 합치고 다시 push ─────────────────────────────────────────────────────────

/// 병합·리베이스 어느 쪽이든 충돌 없이 끝나면 push 까지 된다. 커밋하지 않은 변경은 되돌아오고, 리베이스만 원래 HEAD 를
/// 백업한다. 고르지 않은 저장소(이미 보낸 것)에서는 pull 도 push 도 다시 돌지 않는다
#[tokio::test]
async fn integrates_and_pushes_only_the_chosen_repositories() {
    for mode in MODES {
        let (_dir, root) = folder();
        let mut sent = cloned(&root, "sent");
        sent.repo.commit("local");
        let mut a = diverged(&root, "a", false);
        a.repo.write_file("f2.txt", "uncommitted\n");
        let before = head(&mut a.repo);
        let core = isolated_core(&a.repo).await;
        let (fid, mut rx) = open(&core, &root).await;
        let r = push(&core, fid, &[]).await;
        assert_eq!((r.succeeded, r.failed), (1, 1), "{r:?}");
        let sent_remote = remote_head(&sent.remote, "main");
        while rx.try_recv().is_ok() {}

        let r = pull_push(&core, fid, mode, vec![target(&root, "a")]).await;

        assert_eq!(r.results.len(), 1, "{mode:?}: {r:?}");
        let x = row(&r, "a");
        assert!(x.ok && x.skipped.is_none(), "{mode:?}: {x:?}");
        assert_eq!(x.integration, Some(IntegrationOutcome::Clean), "{mode:?}");
        assert!(x.push_rejected.is_none(), "{mode:?}");
        let after = head(&mut a.repo);
        assert_ne!(after, before, "{mode:?}");
        assert_eq!(remote_head(&a.remote, "main"), after, "{mode:?}");
        let parents = a.repo.git_ok(["rev-list", "--parents", "-1", "HEAD"]);
        let expected = if mode == PullPushMode::Merge { 3 } else { 2 };
        assert_eq!(parents.split_whitespace().count(), expected, "{mode:?}");
        assert_eq!(a.repo.read_file("f2.txt"), "uncommitted\n", "{mode:?}");
        assert!(a.repo.read_file("shared.txt").starts_with("remote\n"));
        assert_eq!(a.repo.git_ok(["stash", "list"]), "", "{mode:?}");
        let kept = backups(&mut a.repo);
        if mode == PullPushMode::Merge {
            assert!(kept.is_empty(), "{kept:?}");
        } else {
            assert_eq!(kept.len(), 1, "{kept:?}");
            assert!(kept[0].0.starts_with("refs/mgit/backup/main/"), "{kept:?}");
            assert_eq!(kept[0].1, before);
        }
        // 이미 보낸 저장소는 push 한 번뿐이다
        assert_eq!(
            commands(&core, &root.join("sent"), "push").len(),
            1,
            "{mode:?}"
        );
        assert!(commands(&core, &root.join("sent"), "pull").is_empty());
        assert_eq!(remote_head(&sent.remote, "main"), sent_remote);
        assert!(commands(&core, &root.join("a"), "push").iter().all(|c| {
            !c.args
                .iter()
                .any(|a| a.contains("force") || a.starts_with('+'))
        }));
        // 일괄 pull 과 같은 알림: 대상 저장소만 바뀌었다고 알린다
        let events = wait_for(&mut rx, Duration::from_secs(5), |e| {
            matches!(e, CoreEvent::FolderChanged { .. })
        })
        .await;
        assert!(events.iter().any(|e| matches!(
            e,
            CoreEvent::FolderChanged { refs: true, repo: Some(p), .. } if *p == root.join("a")
        )));
    }
}

/// 다시 쓸 커밋이 없는 리베이스는 백업하지 않는다 (그사이 다른 곳에서 올려 뒤처지기만 했다)
#[tokio::test]
async fn rebase_without_local_commits_makes_no_backup() {
    let (_dir, root) = folder();
    let mut a = cloned(&root, "a");
    advance_remote(&mut a);
    let core = isolated_core(&a.repo).await;
    let (fid, _rx) = open(&core, &root).await;

    let r = pull_push(&core, fid, PullPushMode::Rebase, vec![target(&root, "a")]).await;

    assert!(row(&r, "a").ok, "{r:?}");
    assert!(backups(&mut a.repo).is_empty());
    let after = head(&mut a.repo);
    assert_eq!(remote_head(&a.remote, "main"), after);
}

/// 합치다 충돌한 저장소는 push 하지 않고 진행 중 작업으로 멈춘다. 다른 저장소는 계속해 push 까지 된다
#[tokio::test]
async fn conflict_stops_that_repository_without_pushing() {
    for mode in MODES {
        let (_dir, root) = folder();
        let mut bad = diverged(&root, "bad", true);
        let mut good = diverged(&root, "good", false);
        let before = head(&mut bad.repo);
        let remote_before = remote_head(&bad.remote, "main");
        let core = isolated_core(&bad.repo).await;
        let (fid, _rx) = open(&core, &root).await;

        let r = pull_push(
            &core,
            fid,
            mode,
            vec![target(&root, "bad"), target(&root, "good")],
        )
        .await;

        assert_eq!((r.succeeded, r.failed), (1, 1), "{mode:?}: {r:?}");
        let x = row(&r, "bad");
        assert!(!x.ok, "{x:?}");
        assert_eq!(x.integration, Some(IntegrationOutcome::Conflicts));
        assert_eq!(x.message, "푸시하지 않았습니다.", "{mode:?}");
        assert_eq!(remote_head(&bad.remote, "main"), remote_before, "{mode:?}");
        assert!(commands(&core, &root.join("bad"), "push").is_empty());
        let state = bad.repo.path().join(".git").join(match mode {
            PullPushMode::Merge => "MERGE_HEAD",
            PullPushMode::Rebase => "rebase-merge",
        });
        assert!(state.exists(), "{mode:?}");
        if mode == PullPushMode::Rebase {
            assert_eq!(backups(&mut bad.repo)[0].1, before);
        }
        assert!(row(&r, "good").ok, "{r:?}");
        let good_head = head(&mut good.repo);
        assert_eq!(remote_head(&good.remote, "main"), good_head, "{mode:?}");
    }
}

/// 되돌리다 충돌하면 git 은 0 으로 끝난다. 성공으로 보지 않고 push 하지 않으며 원본은 스태시에 있다
#[tokio::test]
async fn restore_conflict_is_not_pushed_and_keeps_the_stash() {
    for mode in MODES {
        let (_dir, root) = folder();
        let mut a = diverged(&root, "a", false);
        let mine = SHARED.replacen('1', "mine", 1);
        a.repo.write_file("shared.txt", &mine);
        let remote_before = remote_head(&a.remote, "main");
        let core = isolated_core(&a.repo).await;
        let (fid, _rx) = open(&core, &root).await;

        let r = pull_push(&core, fid, mode, vec![target(&root, "a")]).await;

        // git pull 자체는 0 으로 끝났다 (종료 코드만 보면 push 로 이어진다)
        let pulls = commands(&core, &root.join("a"), "pull");
        assert_eq!(pulls.len(), 1);
        assert_eq!(pulls[0].status, Some(0), "{mode:?}");
        let x = row(&r, "a");
        assert_eq!((r.succeeded, r.failed), (0, 1), "{mode:?}: {r:?}");
        assert_eq!(
            x.integration,
            Some(IntegrationOutcome::RestoreConflicts),
            "{mode:?}: {x:?}"
        );
        assert_eq!(
            x.message, "푸시하지 않았습니다. 보관한 변경의 원본은 스태시에 있습니다.",
            "{mode:?}"
        );
        assert_eq!(remote_head(&a.remote, "main"), remote_before, "{mode:?}");
        assert!(commands(&core, &root.join("a"), "push").is_empty());
        assert!(a.repo.git_ok(["stash", "list"]).contains("autostash"));
        assert_eq!(a.repo.git_ok(["show", "stash@{0}:shared.txt"]), mine);
    }
}

/// 합치지 못한 실패(미추적 파일 덮어쓰기)는 충돌이 아니라 실패이고, 아무것도 바뀌지 않으며 push 하지 않는다
#[tokio::test]
async fn refused_pull_is_a_plain_failure() {
    for mode in MODES {
        let (_dir, root) = folder();
        let mut a = cloned(&root, "a");
        a.other.write_file("new.txt", "remote\n");
        a.other.commit("new file");
        a.other.git_ok(["push", "-q", "origin", "main"]);
        a.repo.commit("local change");
        a.repo.write_file("f2.txt", "uncommitted\n");
        a.repo.write_file("new.txt", "mine\n");
        a.repo.git_ok(["fetch", "-q", "origin"]);
        let before = untouched(&mut a.repo);
        let core = isolated_core(&a.repo).await;
        let (fid, _rx) = open(&core, &root).await;

        let r = pull_push(&core, fid, mode, vec![target(&root, "a")]).await;

        let x = row(&r, "a");
        assert!(!x.ok && x.integration.is_none(), "{mode:?}: {x:?}");
        assert!(x.message.contains("new.txt"), "{mode:?}: {x:?}");
        assert_eq!(untouched(&mut a.repo), before, "{mode:?}");
        assert!(commands(&core, &root.join("a"), "push").is_empty());
    }
}

/// 합친 뒤 push 가 또 거부되면(그사이 원격이 다시 앞섬) 합쳐졌음과 거부가 함께 남아 다시 물을 수 있다
#[cfg(unix)]
#[tokio::test]
async fn rejected_again_after_integrating_is_marked_again() {
    let (_dir, root) = folder();
    let mut a = diverged(&root, "a", false);
    // 합친 직후 다른 clone 이 원격을 또 앞세운다
    let other = a.other.path().to_path_buf();
    a.other.write_file("second.txt", "second\n");
    a.other.stage(&["second.txt"]);
    a.other.commit_staged("second remote change");
    a.repo.install_hook(
        "post-merge",
        &format!(
            "#!/bin/sh\nunset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE\ngit -C '{}' push -q origin main\n",
            other.display()
        ),
    );
    let core = isolated_core(&a.repo).await;
    let (fid, _rx) = open(&core, &root).await;

    let r = pull_push(&core, fid, PullPushMode::Merge, vec![target(&root, "a")]).await;

    let x = row(&r, "a");
    assert_eq!((r.succeeded, r.failed), (0, 1), "{r:?}");
    assert_eq!(x.integration, Some(IntegrationOutcome::Clean), "{x:?}");
    let again = x.push_rejected.clone().unwrap();
    assert_eq!(
        (again.branch.as_str(), again.upstream.as_str()),
        ("main", "refs/remotes/origin/main")
    );
    assert_eq!(again.blocked, None);
    assert_eq!(again.merge_commits, 1, "방금 만든 병합 커밋");
    // 로컬은 합쳐져 있고 강제로 덮지 않았다
    let parents = a.repo.git_ok(["rev-list", "--parents", "-1", "HEAD"]);
    assert_eq!(parents.split_whitespace().count(), 3);
    let others = head(&mut a.other);
    assert_eq!(remote_head(&a.remote, "main"), others);

    // 다시 합치면 끝난다
    a.repo.install_hook("post-merge", "#!/bin/sh\nexit 0\n");
    let r = pull_push(&core, fid, PullPushMode::Merge, vec![target(&root, "a")]).await;
    assert!(row(&r, "a").ok, "{r:?}");
    let after = head(&mut a.repo);
    assert_eq!(remote_head(&a.remote, "main"), after);
}

/// 합친 뒤 서버가 push 를 거부하면 실패이되 합쳐졌음이 남는다. `push_rejected` 는 없다
#[cfg(unix)]
#[tokio::test]
async fn server_refusal_after_integrating_keeps_the_integration() {
    for mode in MODES {
        let (_dir, root) = folder();
        let mut a = diverged(&root, "a", false);
        remote_hook(&a.remote, "pre-receive", "#!/bin/sh\necho no\nexit 1\n");
        let remote_before = remote_head(&a.remote, "main");
        let core = isolated_core(&a.repo).await;
        let (fid, _rx) = open(&core, &root).await;

        let r = pull_push(&core, fid, mode, vec![target(&root, "a")]).await;

        let x = row(&r, "a");
        assert_eq!((r.succeeded, r.failed), (0, 1), "{mode:?}: {r:?}");
        assert_eq!(x.integration, Some(IntegrationOutcome::Clean), "{x:?}");
        assert!(x.push_rejected.is_none(), "{x:?}");
        assert!(x.message.contains("[remote rejected]"), "{x:?}");
        assert_eq!(remote_head(&a.remote, "main"), remote_before);
        let behind = a.repo.git_ok(["rev-list", "--count", "HEAD..origin/main"]);
        assert_eq!(behind.trim(), "0", "{mode:?}: 로컬은 합쳐졌다");
    }
}

/// 합치는 동안 밖에서 branch 를 바꿨으면 push 하지 않는다 (push 는 그때의 현재 branch 를 보낸다)
#[cfg(unix)]
#[tokio::test]
async fn branch_changed_while_integrating_is_not_pushed() {
    let (_dir, root) = folder();
    let mut a = diverged(&root, "a", false);
    a.repo
        .install_hook("post-merge", "#!/bin/sh\ngit checkout -q -b sneaky\n");
    let remote_before = remote_head(&a.remote, "main");
    let core = isolated_core(&a.repo).await;
    let (fid, _rx) = open(&core, &root).await;

    let r = pull_push(&core, fid, PullPushMode::Merge, vec![target(&root, "a")]).await;

    let branch = a.repo.git_ok(["branch", "--show-current"]);
    assert_eq!(branch.trim(), "sneaky", "시험이 노린 상태인지");
    let x = row(&r, "a");
    assert!(!x.ok, "{x:?}");
    assert_eq!(x.integration, Some(IntegrationOutcome::Clean), "{x:?}");
    assert_eq!(
        x.message,
        "합치는 동안 브랜치가 바뀌어 푸시하지 않았습니다."
    );
    assert_eq!(remote_head(&a.remote, "main"), remote_before);
    assert!(commands(&core, &root.join("a"), "push").is_empty());
}

/// 백업을 만들지 못하면 리베이스하지 않는다
#[tokio::test]
async fn rebase_stops_when_the_backup_fails() {
    let (_dir, root) = folder();
    let mut a = diverged(&root, "a", false);
    // 백업 이름(`refs/mgit/backup/main/…`)의 앞부분이 ref 라 만들 수 없다
    a.repo
        .git_ok(["update-ref", "refs/mgit/backup/main", "HEAD"]);
    let before = untouched(&mut a.repo);
    let core = isolated_core(&a.repo).await;
    let (fid, _rx) = open(&core, &root).await;

    let r = pull_push(&core, fid, PullPushMode::Rebase, vec![target(&root, "a")]).await;

    let x = row(&r, "a");
    assert!(!x.ok && x.integration.is_none(), "{x:?}");
    assert!(
        x.message.starts_with("리베이스 백업을 만들지 못했습니다"),
        "{x:?}"
    );
    assert_eq!(untouched(&mut a.repo), before);
    assert!(commands(&core, &root.join("a"), "pull").is_empty());
}

// ── 건너뛰기·거부 ────────────────────────────────────────────────────────────

/// 건너뛸 저장소 하나: 이름, 확인 뒤의 변화, 사유
type SkipCase = (&'static str, fn(&mut Cloned), &'static str);

/// 확인한 뒤 달라졌거나 합칠 수 없는 저장소에는 pull 도 push 도 하지 않는다
#[tokio::test]
async fn skips_changed_or_unsuitable_repositories_without_pulling() {
    let changed = "확인 이후 브랜치 또는 커밋이 변경되었습니다. 다시 확인하세요.";
    let cases: [SkipCase; 8] = [
        ("branch", |c| c.repo.checkout_new("topic"), changed),
        (
            "upstream",
            |c| {
                c.repo
                    .git_ok(["push", "-q", "origin", "HEAD~1:refs/heads/dev"]);
                c.repo
                    .git_ok(["branch", "-q", "--set-upstream-to=origin/dev", "main"]);
            },
            changed,
        ),
        (
            // 업스트림은 같지만 다른 branch 다
            "branch-same-upstream",
            |c| {
                c.repo
                    .git_ok(["checkout", "-q", "-b", "topic", "--track", "origin/main"]);
                c.repo.git_ok(["config", "push.default", "upstream"]);
            },
            changed,
        ),
        (
            "detached",
            |c| {
                c.repo.git_ok(["checkout", "-q", "--detach"]);
            },
            changed,
        ),
        (
            "push-target",
            |c| {
                c.repo.add_bare_remote_named("fork");
                c.repo.git_ok(["push", "-q", "fork", "main"]);
                c.repo.git_ok(["config", "push.default", "current"]);
                c.repo.git_ok(["config", "remote.pushDefault", "fork"]);
            },
            "푸시 대상이 업스트림과 다릅니다. 저장소 탭에서 직접 합치세요.",
        ),
        (
            "push-nothing",
            |c| {
                c.repo.git_ok(["config", "push.default", "nothing"]);
            },
            "푸시 대상이 업스트림과 다릅니다. 저장소 탭에서 직접 합치세요.",
        ),
        (
            "in-progress",
            |c| {
                // 충돌을 해결했지만 병합은 끝나지 않은 상태 (진행 중 작업만 있다)
                c.repo.git_ok(["checkout", "-q", "-b", "side", "HEAD~1"]);
                c.repo.commit("side");
                c.repo.checkout("main");
                c.repo
                    .git_ok(["merge", "--no-ff", "--no-commit", "-q", "side"]);
            },
            "진행 중인 작업이 있습니다",
        ),
        (
            // 리베이스 중에는 HEAD 가 분리되어 있다 ("바뀌었다" 가 아니라 진행 중이라고 알린다)
            "rebasing",
            |c| {
                c.repo.git_ok(["checkout", "-q", "-b", "side", "HEAD~1"]);
                c.repo.write_file("f2.txt", "side\n");
                c.repo.stage(&["f2.txt"]);
                c.repo.commit_staged("side");
                c.repo.checkout("main");
                assert!(!c.repo.git(["rebase", "side"]).status.success());
            },
            "진행 중인 작업이 있습니다",
        ),
    ];
    for mode in MODES {
        for (name, setup, why) in cases {
            let (_dir, root) = folder();
            let mut a = diverged(&root, "a", false);
            setup(&mut a);
            let before = untouched(&mut a.repo);
            let core = isolated_core(&a.repo).await;
            let (fid, _rx) = open(&core, &root).await;

            let r = pull_push(&core, fid, mode, vec![target(&root, "a")]).await;

            let x = row(&r, "a");
            assert_eq!(x.skipped.as_deref(), Some(why), "{name} {mode:?}: {x:?}");
            assert_eq!((r.skipped, r.failed), (1, 0), "{name} {mode:?}");
            assert_eq!(untouched(&mut a.repo), before, "{name} {mode:?}");
            assert!(commands(&core, &root.join("a"), "pull").is_empty());
            assert!(commands(&core, &root.join("a"), "push").is_empty());
            assert!(backups(&mut a.repo).is_empty(), "{name} {mode:?}");
        }
    }
}

/// 제외한 저장소는 건너뛰고, 빈 대상·중복·원격 브랜치가 아닌 업스트림·폴더 밖 경로·선택과 다른 대상은 실행 전에 거부한다
#[tokio::test]
async fn validates_targets_and_respects_exclusion() {
    let (_dir, root) = folder();
    let mut a = diverged(&root, "a", false);
    let _b = cloned(&root, "b");
    let core = isolated_core(&a.repo).await;
    let (fid, _rx) = open(&core, &root).await;
    let before = untouched(&mut a.repo);
    let run = |targets: Vec<PullPushTarget>, repos: Vec<PathBuf>| {
        let core = &core;
        async move {
            core.folder_batch(
                fid,
                BatchOp::PullPush {
                    mode: PullPushMode::Merge,
                    targets,
                },
                &repos,
            )
            .await
        }
    };
    let ok = || target(&root, "a");
    let bad = [
        ("빈 대상", vec![], vec![]),
        ("중복", vec![ok(), ok()], vec![]),
        (
            "로컬 업스트림",
            vec![PullPushTarget {
                upstream: "refs/heads/main".into(),
                ..ok()
            }],
            vec![],
        ),
        (
            "짧은 업스트림",
            vec![PullPushTarget {
                upstream: "origin/main".into(),
                ..ok()
            }],
            vec![],
        ),
        (
            "옵션 같은 branch",
            vec![PullPushTarget {
                branch: "--force".into(),
                ..ok()
            }],
            vec![],
        ),
        (
            "폴더 밖",
            vec![PullPushTarget {
                path: std::env::temp_dir().to_string_lossy().into_owned(),
                ..ok()
            }],
            vec![],
        ),
        ("선택과 다름", vec![ok()], vec![root.join("b")]),
    ];
    for (name, targets, repos) in bad {
        let err = run(targets, repos).await;
        assert!(matches!(err, Err(CoreError::Invalid(_))), "{name}: {err:?}");
    }
    assert_eq!(untouched(&mut a.repo), before);

    core.set_folder_settings(
        fid,
        &FolderSettings {
            exclude: vec!["a".into()],
            ..FolderSettings::default()
        },
    )
    .unwrap();
    let r = run(vec![ok()], vec![root.join("a")]).await.unwrap();
    assert_eq!(
        row(&r, "a").skipped.as_deref(),
        Some("제외됨 (폴더 설정)"),
        "{r:?}"
    );
    assert_eq!(untouched(&mut a.repo), before);
}

/// 작업 이름은 방식을 밝힌다
#[tokio::test]
async fn label_names_the_method() {
    let (_dir, root) = folder();
    let a = diverged(&root, "a", false);
    let core = isolated_core(&a.repo).await;
    let (fid, _rx) = open(&core, &root).await;
    let t = || {
        vec![PullPushTarget {
            branch: "gone".into(),
            ..target(&root, "a")
        }]
    };
    let merge = pull_push(&core, fid, PullPushMode::Merge, t()).await;
    let rebase = pull_push(&core, fid, PullPushMode::Rebase, t()).await;
    assert_eq!(merge.label, "일괄 병합 후 푸시");
    assert_eq!(rebase.label, "일괄 리베이스 후 푸시");
}

// ── 취소 ─────────────────────────────────────────────────────────────────────

/// 합치는 동안 취소하면 합치기는 끝까지 두고 push 는 하지 않는다 ("합쳤지만 푸시하지 않음"). 시작하지 않은 저장소는
/// 아무것도 바뀌지 않는다
#[cfg(unix)]
#[tokio::test]
async fn cancel_while_integrating_keeps_the_merge_and_skips_the_push() {
    let (_dir, root) = folder();
    let mut a = diverged(&root, "a", false);
    let mut b = diverged(&root, "b", false);
    let marker = root.join("merge.started");
    for c in [&mut a, &mut b] {
        c.repo.install_hook(
            "post-merge",
            &format!("#!/bin/sh\ntouch '{}'\nsleep 1\n", marker.display()),
        );
    }
    let befores = [head(&mut a.repo), head(&mut b.repo)];
    let remotes = [
        remote_head(&a.remote, "main"),
        remote_head(&b.remote, "main"),
    ];
    let core = isolated_core(&a.repo).await;
    let (fid, mut rx) = open(&core, &root).await;
    core.set_folder_settings(
        fid,
        &FolderSettings {
            concurrency: 1,
            ..FolderSettings::default()
        },
    )
    .unwrap();

    let (r, ()) = tokio::join!(
        pull_push(
            &core,
            fid,
            PullPushMode::Merge,
            vec![target(&root, "a"), target(&root, "b")],
        ),
        async {
            let op = started_op(&mut rx).await;
            wait_file(&marker).await;
            assert!(core.cancel_operation(op));
        }
    );

    assert_eq!(
        (r.succeeded, r.skipped, r.failed, r.cancelled),
        (0, 0, 0, 2),
        "{r:?}"
    );
    // 어느 저장소가 먼저 돌았는지는 정해져 있지 않다
    let merged: Vec<&RepoResult> = r
        .results
        .iter()
        .filter(|x| x.integration == Some(IntegrationOutcome::Clean))
        .collect();
    assert_eq!(merged.len(), 1, "{r:?}");
    assert_eq!(
        merged[0].skipped.as_deref(),
        Some("취소해 푸시하지 않았습니다. 원격 변경은 로컬에 합쳐졌습니다.")
    );
    let waiting = r
        .results
        .iter()
        .find(|x| x.integration.is_none())
        .unwrap()
        .clone();
    assert_eq!(waiting.skipped.as_deref(), Some("취소됨"));
    let merged_name = merged[0].name.clone();
    for (c, (before, remote)) in [("a", &mut a), ("b", &mut b)]
        .into_iter()
        .zip(befores.iter().zip(&remotes))
    {
        let (name, c) = c;
        assert_eq!(&remote_head(&c.remote, "main"), remote, "{name}");
        assert_eq!(&head(&mut c.repo) != before, name == merged_name, "{name}");
        assert!(commands(&core, &root.join(name), "push").is_empty());
    }
}

/// push 하는 동안 취소하면 push 를 끊고(오래 걸리는 hook 을 기다리지 않는다) 합쳐졌음과 확인이 필요함을 알린다
#[cfg(unix)]
#[tokio::test]
async fn cancel_while_pushing_stops_the_push_but_keeps_the_merge() {
    let (_dir, root) = folder();
    let mut a = diverged(&root, "a", false);
    let marker = root.join("push.started");
    a.repo.install_hook(
        "pre-push",
        &format!("#!/bin/sh\ntouch '{}'\nsleep 30\n", marker.display()),
    );
    let before = head(&mut a.repo);
    let remote = remote_head(&a.remote, "main");
    let core = isolated_core(&a.repo).await;
    let (fid, mut rx) = open(&core, &root).await;
    let started = std::time::Instant::now();

    let (r, ()) = tokio::join!(
        pull_push(&core, fid, PullPushMode::Merge, vec![target(&root, "a")]),
        async {
            let op = started_op(&mut rx).await;
            wait_file(&marker).await;
            assert!(core.cancel_operation(op));
        }
    );

    assert!(
        started.elapsed() < Duration::from_secs(20),
        "hook(30초)을 기다리지 않아야 한다"
    );
    let x = row(&r, "a");
    assert_eq!(
        (r.succeeded, r.skipped, r.failed, r.cancelled),
        (0, 0, 0, 1),
        "{r:?}"
    );
    assert_eq!(x.integration, Some(IntegrationOutcome::Clean), "{x:?}");
    assert_eq!(
        x.skipped.as_deref(),
        Some(
            "푸시하는 중에 취소했습니다 (반영 여부를 확인하세요). 원격 변경은 로컬에 합쳐졌습니다."
        )
    );
    assert_ne!(head(&mut a.repo), before);
    assert_eq!(remote_head(&a.remote, "main"), remote);
}

// ── 잠금·열린 세션 ───────────────────────────────────────────────────────────

/// 합치기와 push 사이에 쓰기 잠금이 끊기지 않는다: 합치는 동안 들어온 세션의 쓰기는 push 가 끝난 뒤에 돈다
#[cfg(unix)]
#[tokio::test]
async fn session_write_waits_until_the_push_is_done() {
    let (_dir, root) = folder();
    let mut a = diverged(&root, "a", false);
    let marker = root.join("merge.started");
    a.repo.install_hook(
        "post-merge",
        &format!("#!/bin/sh\ntouch '{}'\nsleep 1\n", marker.display()),
    );
    a.repo
        .install_hook("pre-push", "#!/bin/sh\nsleep 1\nexit 0\n");
    let path = root.join("a");
    let core = Arc::new(isolated_core(&a.repo).await);
    let (fid, _rx) = open(&core, &root).await;
    let (sink, _srx) = collector();
    let session = core
        .folder_open_repo_session(fid, &path, sink)
        .await
        .unwrap()
        .session;
    let batch = {
        let core = Arc::clone(&core);
        let targets = vec![target(&root, "a")];
        tokio::spawn(async move { pull_push(&core, fid, PullPushMode::Merge, targets).await })
    };
    wait_file(&marker).await;
    a.repo.write_file("x.txt", "x\n");
    tokio::time::timeout(
        Duration::from_secs(20),
        core.stage(session, &["x.txt".into()]),
    )
    .await
    .expect("교착 없이 끝나야 한다")
    .unwrap();
    let r = batch.await.unwrap();
    assert!(row(&r, "a").ok, "{r:?}");

    let pulled = commands(&core, &path, "pull").pop().unwrap();
    let pushed = commands(&core, &path, "push").pop().unwrap();
    let added = commands(&core, &path, "add").pop().unwrap();
    let pull_end = pulled.started_at + i64::from(pulled.elapsed_ms);
    let push_end = pushed.started_at + i64::from(pushed.elapsed_ms);
    assert!(pushed.started_at >= pull_end);
    assert!(
        added.started_at >= push_end,
        "세션 쓰기가 합치기와 push 사이에 끼었다: push 끝 {push_end}, add {}",
        added.started_at
    );
}

/// 이미 열린 저장소 탭은 일괄 pull 과 같은 길(파일 감시)로 새 상태를 본다: 합치고 push 한 뒤 앞섬·뒤처짐이 0 이다
#[tokio::test]
async fn open_session_sees_the_result() {
    let (_dir, root) = folder();
    let mut a = diverged(&root, "a", false);
    for (key, value) in [
        ("user.name", "mGit Test"),
        ("user.email", "test@mgit.invalid"),
        ("commit.gpgsign", "false"),
    ] {
        a.repo.git_ok(["config", key, value]);
    }
    let core = core_watching().await;
    let (sink, mut rx) = collector();
    let session = core.open_repo(&root.join("a"), sink).await.unwrap().session;
    wait_quiet(&mut rx, Duration::from_secs(1), Duration::from_secs(20)).await;
    let (fid, _frx) = open(&core, &root).await;
    let summary = core.repo_state(session).unwrap().status.summary();
    assert_eq!((summary.ahead, summary.behind), (1, 0));

    let r = pull_push(&core, fid, PullPushMode::Merge, vec![target(&root, "a")]).await;

    assert!(row(&r, "a").ok, "{r:?}");
    let after = head(&mut a.repo);
    // 감시가 여러 번에 나눠 알릴 수 있어, 상태가 새 커밋·동기 상태가 될 때까지 기다린다
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    loop {
        let st = core.repo_state(session).unwrap();
        let summary = st.status.summary();
        let at = st.status.branch.oid.map(|o| o.to_hex());
        if at.as_deref() == Some(after.as_str()) && (summary.ahead, summary.behind) == (0, 0) {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "열린 탭이 갱신되지 않았다: {at:?} {summary:?}"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}
