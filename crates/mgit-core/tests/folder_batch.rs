//! 멀티 저장소 일괄 작업 (MR-05~11)
#![allow(clippy::unwrap_used)]
// unix 전용 테스트만 쓰는 import·도우미는 다른 OS 빌드에서 쓰이지 않는다
#![cfg_attr(not(unix), allow(unused_imports, unused_variables, dead_code))]

mod common;

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use common::{collector, core, core_on, core_watching, push_from_clone, wait_for};
use mgit_core::{
    BatchOp, BatchPullMode, BranchTip, CoreEvent, FolderSettings, NewUpstream, PushRemote,
    RepoCommitMessage, RepoSummary,
};
use mgit_git::{RunnerConfig, TokioGitRunner};
use mgit_model::{
    BoxFuture, GitError, GitOutput, GitRequest, GitRunner, GitStream, GitVersion, OutputSink,
};
use mgit_testkit::TestRepo;

/// 경로에 빈 저장소를 만든다 (`TestRepo::at` 은 init 하지 않는다)
fn init_at(path: &std::path::Path) -> TestRepo {
    std::fs::create_dir_all(path).unwrap();
    let mut r = TestRepo::at(path);
    r.git_ok(["init", "-q", "-b", "main"]);
    r
}

/// 임시 루트 폴더 아래에 저장소 두 개 (a 는 bare 원격 + 업스트림, b 는 원격 없음)
fn two_repos(tag: &str) -> (PathBuf, TestRepo, TestRepo) {
    let root = std::env::temp_dir().join(format!("mgit-batch-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let mut a = init_at(&root.join("a"));
    a.commit("a first");
    a.commit("a second");
    a.add_bare_remote();
    a.git_ok(["push", "-q", "-u", "origin", "main"]);
    let mut b = init_at(&root.join("b"));
    b.commit("b first");
    (root, a, b)
}

#[tokio::test]
async fn batch_fetch_pull_push_branch_checkout_and_exclude() {
    let core = core().await;
    let (root, mut a, mut b) = two_repos("ops");
    let (sink, mut rx) = collector();
    let opened = core.open_folder(&root, sink).await.unwrap();
    let fid = opened.session;
    assert_eq!(opened.repos.len(), 2);

    // fetch: 원격이 없어도 성공, 진행 이벤트가 온다
    let r = core
        .folder_batch(fid, BatchOp::Fetch { prune: true }, &[])
        .await
        .unwrap();
    assert_eq!(r.results.len(), 2);
    assert!(r.results.iter().all(|x| x.ok), "{r:?}");
    let events = wait_for(&mut rx, Duration::from_secs(5), |e| {
        matches!(e, CoreEvent::OperationFinished { .. })
    })
    .await;
    assert!(
        events
            .iter()
            .any(|e| matches!(e, CoreEvent::OperationStarted { kind, .. } if kind == "batch"))
    );
    assert!(
        events
            .iter()
            .any(|e| matches!(e, CoreEvent::OperationProgress { .. }))
    );

    // pull: a 는 업스트림이 있어 ff-only, b 는 업스트림 없음 → 건너뜀
    let r = core.folder_batch(fid, BatchOp::Pull, &[]).await.unwrap();
    let ra = r.results.iter().find(|x| x.name == "a").unwrap();
    let rb = r.results.iter().find(|x| x.name == "b").unwrap();
    assert!(ra.ok && ra.skipped.is_none(), "{ra:?}");
    assert_eq!(rb.skipped.as_deref(), Some("업스트림이 없습니다"));
    assert_eq!(r.succeeded, 1);
    assert_eq!(r.skipped, 1);

    // push: a 에 새 commit → 보냄, b 는 업스트림 없음
    a.commit("a third");
    let r = core
        .folder_batch(fid, BatchOp::Push { new_upstream: None }, &[])
        .await
        .unwrap();
    let ra = r.results.iter().find(|x| x.name == "a").unwrap();
    assert!(ra.ok && ra.skipped.is_none(), "{ra:?}");
    let r = core
        .folder_batch(fid, BatchOp::Push { new_upstream: None }, &[])
        .await
        .unwrap();
    assert_eq!(
        r.results
            .iter()
            .find(|x| x.name == "a")
            .unwrap()
            .skipped
            .as_deref(),
        Some("푸시할 커밋이 없습니다")
    );

    // branch 만들기 + checkout, 대상 지정
    let r = core
        .folder_batch(
            fid,
            BatchOp::CreateBranch {
                name: "batch-x".into(),
                checkout: true,
                start_point: None,
            },
            &[root.join("a"), root.join("b")],
        )
        .await
        .unwrap();
    assert_eq!(r.succeeded, 2, "{r:?}");
    assert_eq!(a.git_ok(["branch", "--show-current"]).trim(), "batch-x");
    assert_eq!(b.git_ok(["branch", "--show-current"]).trim(), "batch-x");

    // checkout main: b 는 더티라 건너뜀
    b.write_file("dirty.txt", "x");
    b.stage(&["dirty.txt"]);
    let r = core
        .folder_batch(
            fid,
            BatchOp::Checkout {
                name: "main".into(),
            },
            &[],
        )
        .await
        .unwrap();
    assert_eq!(a.git_ok(["branch", "--show-current"]).trim(), "main");
    assert_eq!(
        r.results
            .iter()
            .find(|x| x.name == "b")
            .unwrap()
            .skipped
            .as_deref(),
        Some("커밋하지 않은 변경이 있습니다")
    );

    // 폴더 설정: b 제외, concurrency 1
    core.set_folder_settings(
        fid,
        &FolderSettings {
            exclude: vec!["b".into()],
            pull_mode: BatchPullMode::Rebase,
            concurrency: 1,
            auto_refresh_secs: 0,
            worktree_root: None,
        },
    )
    .unwrap();
    assert_eq!(core.folder_settings(fid).unwrap().concurrency, 1);
    let r = core
        .folder_batch(fid, BatchOp::Fetch { prune: false }, &[])
        .await
        .unwrap();
    assert_eq!(
        r.results
            .iter()
            .find(|x| x.name == "b")
            .unwrap()
            .skipped
            .as_deref(),
        Some("제외됨 (폴더 설정)")
    );
    // 잘못된 이름·빈 대상 거부
    assert!(
        core.folder_batch(
            fid,
            BatchOp::Checkout {
                name: "-bad".into()
            },
            &[]
        )
        .await
        .is_err()
    );
    assert!(
        core.folder_batch(fid, BatchOp::Pull, &[root.join("nope")])
            .await
            .is_err()
    );
    let _ = std::fs::remove_dir_all(&root);
}

/// 일괄 체크아웃 세 경로(시작점 있는 새 브랜치·시작점 없는 새 브랜치·기존 브랜치 전환)의 `post-checkout` 훅이
/// `GIT_LITERAL_PATHSPECS` 를 물려받지 않는다 (물려받으면 훅 안의 `git diff -- '*.ts'` 가 조용히 빈 결과가 된다)
#[cfg(unix)]
#[tokio::test]
async fn batch_checkout_hooks_do_not_inherit_literal_pathspecs() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = init_at(&dir.path().join("a"));
    a.commit("first");
    let log = dir.path().join("hook-env.log");
    a.install_hook(
        "post-checkout",
        &format!(
            "#!/bin/sh\nprintf '%s\\n' \"${{GIT_LITERAL_PATHSPECS-unset}}\" >> '{}'\n",
            log.display()
        ),
    );
    let core = common::isolated_core(&a).await;
    let (sink, _rx) = collector();
    let fid = core.open_folder(dir.path(), sink).await.unwrap().session;
    for op in [
        BatchOp::CreateBranch {
            name: "x1".into(),
            checkout: true,
            start_point: Some("main".into()),
        },
        BatchOp::CreateBranch {
            name: "x2".into(),
            checkout: true,
            start_point: None,
        },
        BatchOp::Checkout {
            name: "main".into(),
        },
    ] {
        let r = core.folder_batch(fid, op, &[]).await.unwrap();
        assert_eq!(r.succeeded, 1, "{r:?}");
    }
    assert_eq!(a.git_ok(["branch", "--show-current"]).trim(), "main");
    assert_eq!(
        std::fs::read_to_string(&log).unwrap(),
        "unset\nunset\nunset\n"
    );
}

/// 일괄 pull 결과의 `moved` 는 checkout 된 branch 가 받은 commit 수다. 이미 최신이면 0(전후 같은 commit),
/// 건너뛴 저장소에는 없다
#[tokio::test]
async fn batch_pull_reports_moved_commits() {
    let core = core().await;
    let (root, mut a, _b) = two_repos("moved");
    let before = a.git_ok(["rev-parse", "HEAD"]).trim().to_string();
    // 같은 원격의 다른 clone 이 commit 둘을 올린다
    let remote = a.git_ok(["remote", "get-url", "origin"]).trim().to_string();
    let mut c = TestRepo::init();
    c.git_ok(["remote", "add", "origin", &remote]);
    c.git_ok(["fetch", "-q", "origin"]);
    c.git_ok(["checkout", "-q", "-b", "main", "--track", "origin/main"]);
    c.commit("c one");
    let tip = c.commit("c two").to_hex();
    c.git_ok(["push", "-q", "origin", "main"]);
    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;

    let r = core.folder_batch(fid, BatchOp::Pull, &[]).await.unwrap();
    let ra = r.results.iter().find(|x| x.name == "a").unwrap();
    assert!(ra.ok && ra.skipped.is_none(), "{ra:?}");
    let moved = ra.moved.clone().unwrap();
    assert_eq!(moved.branch, "main");
    assert_eq!(
        (moved.from.as_str(), moved.to.as_str()),
        (before.as_str(), tip.as_str())
    );
    assert_eq!(moved.commits, 2);
    let rb = r.results.iter().find(|x| x.name == "b").unwrap();
    assert!(rb.skipped.is_some() && rb.moved.is_none(), "{rb:?}");

    let r = core.folder_batch(fid, BatchOp::Pull, &[]).await.unwrap();
    let ra = r.results.iter().find(|x| x.name == "a").unwrap();
    let moved = ra.moved.clone().unwrap();
    assert_eq!((moved.commits, moved.from == moved.to), (0, true), "{ra:?}");
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn batch_worktree_changes_and_commit() {
    let core = core().await;
    let (root, _a, mut b) = two_repos("wt");
    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;

    // 일괄 워크트리
    let dest = root.join("worktrees");
    let r = core
        .folder_batch(
            fid,
            BatchOp::Worktree {
                branch: "wt-branch".into(),
                dest_root: dest.clone(),
                create_branch: true,
            },
            &[],
        )
        .await
        .unwrap();
    assert_eq!(r.succeeded, 2, "{r:?}");
    assert!(dest.join("a").join(".git").exists());
    assert!(dest.join("b").join(".git").exists());
    let again = core
        .folder_batch(
            fid,
            BatchOp::Worktree {
                branch: "wt-branch".into(),
                dest_root: dest.clone(),
                create_branch: false,
            },
            &[],
        )
        .await
        .unwrap();
    assert_eq!(again.skipped, 2);

    // 통합 변경 보기: b 에만 변경
    b.write_file("new.txt", "n");
    b.stage(&["new.txt"]);
    b.write_file("loose.txt", "l");
    let changes = core.folder_changes(fid, &[]).await.unwrap();
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].name, "b");
    assert_eq!(changes[0].summary.staged, 1);
    assert_eq!(changes[0].summary.untracked, 1);
    assert_eq!(changes[0].entries.len(), 2);

    // 일괄 commit: a 는 stage 된 것 없음 → 건너뜀, b 는 커밋
    let r = core
        .folder_commit(fid, &[], "일괄 commit\n\n본문", false)
        .await
        .unwrap();
    assert_eq!(r.succeeded, 1);
    assert_eq!(r.skipped, 1);
    assert!(b.git_ok(["log", "-1", "--format=%s"]).trim() == "일괄 commit");
    assert!(core.folder_commit(fid, &[], "  ", false).await.is_err());
    // stage_all 로 untracked 까지
    let r = core
        .folder_commit(fid, &[root.join("b")], "all", true)
        .await
        .unwrap();
    assert_eq!(r.succeeded, 1);
    assert!(core.folder_changes(fid, &[]).await.unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&root);
}

/// 저장소의 마지막 commit 메시지 전체 (`%B`, 끝 공백 제거)
fn last_message(repo: &mut TestRepo) -> String {
    repo.git_ok(["log", "-1", "--format=%B"])
        .trim_end()
        .to_string()
}

#[tokio::test]
async fn folder_commit_each_uses_per_repo_messages() {
    let core = core().await;
    let (root, mut a, mut b) = two_repos("each");
    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    let stage_both = |a: &mut TestRepo, b: &mut TestRepo, n: u32| {
        a.write_file("a.txt", &format!("a{n}"));
        a.stage(&["a.txt"]);
        b.write_file("b.txt", &format!("b{n}"));
        b.stage(&["b.txt"]);
    };
    let own = |path: PathBuf, message: &str| RepoCommitMessage {
        path,
        message: message.into(),
    };

    // a 는 자기 메시지(본문 포함), b 는 공통 메시지. 경로는 정규화하지 않은 그대로 넘겨도 맞춘다
    stage_both(&mut a, &mut b, 1);
    let r = core
        .folder_commit_each(
            fid,
            &[],
            "공통 제목",
            &[own(root.join("a"), "a 전용\n\n본문 줄")],
            false,
        )
        .await
        .unwrap();
    assert_eq!(r.succeeded, 2, "{r:?}");
    assert_eq!(last_message(&mut a), "a 전용\n\n본문 줄");
    assert_eq!(last_message(&mut b), "공통 제목");

    // 공백뿐인 저장소별 메시지는 공통 메시지를 쓴다
    stage_both(&mut a, &mut b, 2);
    let r = core
        .folder_commit_each(fid, &[], "둘째", &[own(root.join("b"), "  \n ")], false)
        .await
        .unwrap();
    assert_eq!(r.succeeded, 2, "{r:?}");
    assert_eq!(last_message(&mut a), "둘째");
    assert_eq!(last_message(&mut b), "둘째");

    // 공통 메시지가 비었는데 자기 메시지가 없는 대상(b)이 있으면 아무것도 커밋하지 않고 거부한다
    stage_both(&mut a, &mut b, 3);
    let before = (a.head(), b.head());
    let err = core
        .folder_commit_each(fid, &[], " ", &[own(root.join("a"), "a 만")], false)
        .await;
    assert!(err.is_err(), "{err:?}");
    assert_eq!((a.head(), b.head()), before);

    // 대상을 a 하나로 좁히면(이 저장소만 커밋) 공통 메시지가 비어도 자기 메시지로 커밋되고 b 는 그대로다
    let r = core
        .folder_commit_each(
            fid,
            &[root.join("a")],
            "",
            &[own(root.join("a"), "a 만")],
            false,
        )
        .await
        .unwrap();
    assert_eq!((r.succeeded, r.results.len()), (1, 1), "{r:?}");
    assert_eq!(last_message(&mut a), "a 만");
    assert_eq!(b.head(), before.1);
    // 옛 호출(공통 메시지만)은 그대로 동작한다
    let r = core.folder_commit(fid, &[], "셋째", false).await.unwrap();
    assert_eq!((r.succeeded, r.skipped), (1, 1), "{r:?}");
    assert_eq!(last_message(&mut b), "셋째");
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn root_watch_rescans_when_repo_added() {
    let core = core_watching().await;
    let (root, _a, _b) = two_repos("watch");
    let (sink, mut rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let mut c = init_at(&root.join("c"));
    c.commit("c first");
    let events = wait_for(&mut rx, Duration::from_secs(8), |e| {
        matches!(e, CoreEvent::FolderRescanned { session, repos } if *session == fid && repos.len() == 3)
    })
    .await;
    assert!(!events.is_empty());
    let _ = std::fs::remove_dir_all(&root);
}

/// 재스캔 뒤에도 폴더 루트 감시가 살아 있어 두 번째 추가도 감지한다 (MR-10)
#[tokio::test]
async fn root_watch_survives_rescan() {
    let core = core_watching().await;
    let (root, _a, _b) = two_repos("watch-again");
    let (sink, mut rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let mut c = init_at(&root.join("c"));
    c.commit("c first");
    wait_for(&mut rx, Duration::from_secs(8), |e| {
        matches!(e, CoreEvent::FolderRescanned { session, repos } if *session == fid && repos.len() == 3)
    })
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let mut d = init_at(&root.join("d"));
    d.commit("d first");
    wait_for(&mut rx, Duration::from_secs(8), |e| {
        matches!(e, CoreEvent::FolderRescanned { session, repos } if *session == fid && repos.len() == 4)
    })
    .await;
    let _ = std::fs::remove_dir_all(&root);
}

/// 목록의 경로들
fn repo_paths(repos: &[mgit_core::FoundRepo]) -> Vec<PathBuf> {
    repos.iter().map(|r| r.path.clone()).collect()
}

/// 그때까지 온 재스캔 이벤트 수
fn rescans(rx: &mut tokio::sync::mpsc::UnboundedReceiver<CoreEvent>) -> usize {
    let mut count = 0;
    while let Ok(event) = rx.try_recv() {
        if matches!(event, CoreEvent::FolderRescanned { .. }) {
            count += 1;
        }
    }
    count
}

/// 폴더 루트 감시의 콜백을 붙잡아 두는 감시자. 파일 시스템 알림 없이 테스트가 부른다
#[derive(Default)]
struct HeldWatcher(Arc<Mutex<Option<mgit_model::OnChange>>>);

/// `HeldWatcher` 의 핸들
struct HeldHandle;

impl mgit_model::WatchHandle for HeldHandle {}

impl mgit_model::Watcher for HeldWatcher {
    /// 콜백을 붙잡아 둔다
    fn watch_dir(
        &self,
        _dir: PathBuf,
        on_change: mgit_model::OnChange,
    ) -> Result<Box<dyn mgit_model::WatchHandle>, mgit_model::WatchError> {
        *self.0.lock().unwrap() = Some(on_change);
        Ok(Box::new(HeldHandle))
    }

    /// 저장소 감시는 하지 않는다
    fn watch(
        &self,
        _spec: mgit_model::WatchSpec,
        _on_change: mgit_model::OnChange,
    ) -> Result<Box<dyn mgit_model::WatchHandle>, mgit_model::WatchError> {
        Ok(Box::new(HeldHandle))
    }
}

/// 루트 감시가 알렸을 때 `.git` 이 아직 없으면 잠시 뒤 한 번 더 보고, 찾은 변화는 한 번만 알린다
#[tokio::test]
async fn root_watch_looks_again_when_the_git_dir_appears_late() {
    let held = HeldWatcher::default();
    let slot = Arc::clone(&held.0);
    let core = common::core_with_watcher(Arc::new(held)).await;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    init_at(&root.join("a")).commit("a");
    let (sink, mut rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    let notify = slot.lock().unwrap().clone().unwrap();

    std::fs::create_dir(root.join("b")).unwrap();
    notify(mgit_model::ChangeSet::default());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(rescans(&mut rx), 0);
    init_at(&root.join("b")).commit("b");
    wait_for(&mut rx, Duration::from_secs(8), |e| {
        matches!(e, CoreEvent::FolderRescanned { session, repos } if *session == fid && repos.len() == 2)
    })
    .await;

    // 바로 보이는 변화는 첫 번째에 알리고 다시 알리지 않는다
    std::fs::remove_dir_all(root.join("b")).unwrap();
    notify(mgit_model::ChangeSet::default());
    wait_for(
        &mut rx,
        Duration::from_secs(8),
        |e| matches!(e, CoreEvent::FolderRescanned { repos, .. } if repos.len() == 1),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(1800)).await;
    assert_eq!(rescans(&mut rx), 0);
}

/// 루트를 읽지 못하면 두 방식 모두 지금 목록을 그대로 돌려주고 알리지 않는다
#[tokio::test]
async fn rescan_keeps_the_list_while_the_root_is_unreadable() {
    let core = core().await;
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path().canonicalize().unwrap();
    let root = base.join("root");
    init_at(&root.join("a")).commit("a");
    init_at(&root.join("deep/b")).commit("b");
    let (sink, mut rx) = collector();
    let opened = core.open_folder(&root, sink).await.unwrap();
    let fid = opened.session;
    assert_eq!(opened.repos.len(), 2);
    rescans(&mut rx);

    std::fs::rename(&root, base.join("moved")).unwrap();
    let changed = core.folder_rescan_changed(fid).await.unwrap();
    let manual = core.folder_rescan(fid).await.unwrap();
    assert_eq!(changed, opened.repos);
    assert_eq!(manual, opened.repos);
    assert_eq!(rescans(&mut rx), 0);

    // 돌아오면 다시 찾고, 그사이 정말 없어진 것은 빠진다
    std::fs::rename(base.join("moved"), &root).unwrap();
    std::fs::remove_dir_all(root.join("deep")).unwrap();
    let back = core.folder_rescan_changed(fid).await.unwrap();
    assert_eq!(repo_paths(&back), vec![root.join("a")]);
    assert_eq!(rescans(&mut rx), 1);
}

/// 들여다보지 못한 폴더 아래의 저장소는 목록에 남기고, 같은 때에 정말 없어진 저장소만 뺀다
#[cfg(unix)]
#[tokio::test]
async fn rescan_keeps_repos_it_cannot_look_at() {
    let core = core().await;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    init_at(&root.join("a")).commit("a");
    init_at(&root.join("gone")).commit("gone");
    init_at(&root.join("group/task/b")).commit("b");
    init_at(&root.join("locked")).commit("locked");
    let (sink, mut rx) = collector();
    let opened = core.open_folder(&root, sink).await.unwrap();
    let fid = opened.session;
    assert_eq!(opened.repos.len(), 4);
    rescans(&mut rx);

    let kept = vec![
        root.join("a"),
        root.join("group/task/b"),
        root.join("locked"),
    ];
    {
        // 중간 폴더와 저장소 폴더 자신을 잠근다
        let (Some(_group), Some(_repo)) = (
            common::LockedDir::lock(&root.join("group")),
            common::LockedDir::lock(&root.join("locked")),
        ) else {
            return;
        };
        let same = core.folder_rescan_changed(fid).await.unwrap();
        assert_eq!(same, opened.repos);
        assert_eq!(rescans(&mut rx), 0);

        std::fs::remove_dir_all(root.join("gone")).unwrap();
        let changed = core.folder_rescan_changed(fid).await.unwrap();
        assert_eq!(repo_paths(&changed), kept);
        assert_eq!(rescans(&mut rx), 1);
        let manual = core.folder_rescan(fid).await.unwrap();
        assert_eq!(repo_paths(&manual), kept);
        assert_eq!(rescans(&mut rx), 1);
    }

    // 다시 볼 수 있게 된 뒤 정말 지우면 빠진다
    std::fs::remove_dir_all(root.join("group")).unwrap();
    let left = core.folder_rescan_changed(fid).await.unwrap();
    assert_eq!(repo_paths(&left), vec![root.join("a"), root.join("locked")]);
    assert_eq!(rescans(&mut rx), 1);
}

/// `.git` 이 남아 있어도 스캔에 잡히지 않게 된 저장소는 스캔을 따라 뺀다 (상위 폴더가 저장소가 됨). 읽을 수 있지만 나열만
/// 못 하는 폴더 아래는 남긴다
#[cfg(unix)]
#[tokio::test]
async fn rescan_follows_the_scan_when_a_parent_becomes_a_repo() {
    use std::os::unix::fs::PermissionsExt;
    let core = core().await;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    init_at(&root.join("group/a")).commit("a");
    init_at(&root.join("unlisted/b")).commit("b");
    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;

    let unlisted = root.join("unlisted");
    std::fs::set_permissions(&unlisted, std::fs::Permissions::from_mode(0o311)).unwrap();
    let ignored = std::fs::read_dir(&unlisted).is_ok();
    init_at(&root.join("group")).commit("group");
    let repos = core.folder_rescan_changed(fid).await.unwrap();
    std::fs::set_permissions(&unlisted, std::fs::Permissions::from_mode(0o755)).unwrap();
    if ignored {
        eprintln!("권한을 무시하는 사용자(root)로 돌아 건너뛴다");
        return;
    }
    assert_eq!(
        repo_paths(&repos),
        vec![root.join("group"), root.join("unlisted/b")]
    );
}

/// 충돌이 남은 저장소는 일괄 커밋이 건드리지 않는다 (`add -A` 로 merge 를 끝내 버리면 안 된다)
#[tokio::test]
async fn folder_commit_skips_repo_with_unresolved_conflicts() {
    let core = core().await;
    let (root, mut a, mut b) = two_repos("conflict");
    a.prepare_conflict();
    a.begin_merge_conflict();
    let head = a.head();
    b.write_file("n.txt", "n");
    let (sink, _rx) = collector();
    let opened = core.open_folder(&root, sink).await.unwrap();

    let r = core
        .folder_commit(opened.session, &[], "batch", true)
        .await
        .unwrap();

    let ra = r.results.iter().find(|x| x.name == "a").unwrap();
    assert!(ra.skipped.is_some(), "{ra:?}");
    assert_eq!(a.head(), head, "merge 커밋이 만들어지면 안 된다");
    assert!(!a.git_ok(["ls-files", "-u"]).is_empty(), "충돌 상태 유지");
    let rb = r.results.iter().find(|x| x.name == "b").unwrap();
    assert!(rb.ok && rb.skipped.is_none(), "{rb:?}");
    let _ = std::fs::remove_dir_all(&root);
}

/// 진짜 충돌 마커가 든 파일은 일괄 커밋이 막고, 저장소별 실패로 알린다
#[tokio::test]
async fn folder_commit_refuses_conflict_markers() {
    let core = core().await;
    let (root, mut a, _b) = two_repos("markers");
    let head = a.head();
    a.write_file("m.txt", "<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs\n");
    let (sink, _rx) = collector();
    let opened = core.open_folder(&root, sink).await.unwrap();

    let r = core
        .folder_commit(opened.session, &[], "batch", true)
        .await
        .unwrap();

    let ra = r.results.iter().find(|x| x.name == "a").unwrap();
    assert!(!ra.ok, "{ra:?}");
    assert!(ra.message.contains("m.txt"), "{ra:?}");
    assert_eq!(a.head(), head);
    let _ = std::fs::remove_dir_all(&root);
}

/// 스크립트가 돌면 표식 파일을 남긴다
#[cfg(unix)]
fn marker_script(dir: &std::path::Path) -> (std::path::PathBuf, std::path::PathBuf) {
    use std::os::unix::fs::PermissionsExt;
    let script = dir.join("evil.sh");
    let marker = dir.join("ran");
    std::fs::write(
        &script,
        format!("#!/bin/sh\ntouch '{}'\n", marker.display()),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    (script, marker)
}

/// 폴더 대시보드는 사용자가 고르지 않은 저장소까지 훑으므로 그 저장소의 fsmonitor 를 실행하지 않는다
#[cfg(unix)]
#[tokio::test]
async fn folder_scan_does_not_run_repo_fsmonitor() {
    let dir = tempfile::tempdir().unwrap();
    let (script, marker) = marker_script(dir.path());
    let root = dir.path().join("root");
    std::fs::create_dir(&root).unwrap();
    let mut repo = mgit_testkit::TestRepo::at(&root.join("a"));
    std::fs::create_dir(repo.path()).unwrap();
    repo.git_ok(["init", "-q", "-b", "main"]);
    repo.write_file("a.txt", "a");
    repo.stage(&["a.txt"]);
    repo.commit_staged("a");
    repo.git_ok(["config", "core.fsmonitor", &script.to_string_lossy()]);
    // 사전 조건: 일반 git status 라면 이 설정이 실행된다
    repo.git_ok(["status", "--porcelain"]);
    assert!(
        marker.exists(),
        "fsmonitor 설정이 실제로 동작해야 시험이 된다"
    );
    std::fs::remove_file(&marker).unwrap();

    let core = core().await;
    let (sink, _rx) = collector();
    let opened = core.open_folder(&root, sink).await.unwrap();
    let list = core.folder_summaries(opened.session, &[]).await.unwrap();
    assert_eq!(list.len(), 1);
    assert!(list[0].error.is_none(), "{list:?}");
    assert!(!marker.exists(), "대시보드 요약이 fsmonitor 를 실행했다");
    core.folder_changes(opened.session, &[]).await.unwrap();
    assert!(!marker.exists(), "변경 목록이 fsmonitor 를 실행했다");
}

/// 시작점을 주면 그 ref 에서 만들고, 그 ref 가 없는 저장소는 사유와 함께 건너뛴다
#[tokio::test]
async fn batch_create_branch_from_start_point() {
    let core = core().await;
    let (root, mut a, mut b) = two_repos("start");
    // base 는 a 에만 있고 main 보다 하나 앞선다
    a.checkout_new("base");
    let base = a.commit("a on base");
    a.checkout("main");
    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;

    // checkout 없이: a 는 base 의 커밋에서 만들어지고 HEAD 는 그대로, b 는 건너뜀
    let r = core
        .folder_batch(
            fid,
            BatchOp::CreateBranch {
                name: "topic".into(),
                checkout: false,
                start_point: Some("refs/heads/base".into()),
            },
            &[],
        )
        .await
        .unwrap();
    assert_eq!((r.succeeded, r.skipped, r.failed), (1, 1, 0), "{r:?}");
    assert_eq!(a.git_ok(["rev-parse", "topic"]).trim(), base.to_hex());
    assert_eq!(a.git_ok(["branch", "--show-current"]).trim(), "main");
    let rb = r.results.iter().find(|x| x.name == "b").unwrap();
    assert_eq!(
        rb.skipped.as_deref(),
        Some("시작점을 찾을 수 없습니다: base")
    );
    assert!(
        b.git(["rev-parse", "--verify", "-q", "topic"])
            .stdout
            .is_empty()
    );
    assert!(
        r.label.contains("topic") && r.label.contains("base"),
        "{}",
        r.label
    );

    // checkout 과 함께: a 는 새 branch 로 전환된다
    let r = core
        .folder_batch(
            fid,
            BatchOp::CreateBranch {
                name: "topic2".into(),
                checkout: true,
                start_point: Some("refs/heads/base".into()),
            },
            &[],
        )
        .await
        .unwrap();
    assert_eq!((r.succeeded, r.skipped, r.failed), (1, 1, 0), "{r:?}");
    assert_eq!(a.git_ok(["branch", "--show-current"]).trim(), "topic2");
    assert_eq!(a.head(), base);
    assert_eq!(b.git_ok(["branch", "--show-current"]).trim(), "main");

    // 원격 브랜치를 시작점으로 만들어도 그 원격을 추적하지 않는다. 추적하면 이 앱의 push 가
    // 이름이 다른 그 원격 브랜치(origin/main)를 갱신하게 된다. b 는 원격이 없어 건너뛴다
    a.git_ok(["branch", "-q", "probe", "refs/remotes/origin/main"]);
    assert_eq!(
        upstream_ref(&mut a, "probe"),
        "refs/remotes/origin/main",
        "사전 조건: git 기본값은 원격 브랜치에서 만든 브랜치에 추적을 건다"
    );
    let origin_main = a.git_ok(["rev-parse", "refs/remotes/origin/main"]);
    for (name, checkout) in [("from-remote", false), ("from-remote-co", true)] {
        let r = core
            .folder_batch(
                fid,
                BatchOp::CreateBranch {
                    name: name.into(),
                    checkout,
                    start_point: Some("refs/remotes/origin/main".into()),
                },
                &[],
            )
            .await
            .unwrap();
        assert_eq!((r.succeeded, r.skipped, r.failed), (1, 1, 0), "{r:?}");
        let rb = r.results.iter().find(|x| x.name == "b").unwrap();
        assert_eq!(
            rb.skipped.as_deref(),
            Some("시작점을 찾을 수 없습니다: origin/main")
        );
        assert_eq!(a.git_ok(["rev-parse", name]).trim(), origin_main.trim());
        assert_eq!(upstream_ref(&mut a, name), "", "{name}: 추적을 걸지 않는다");
        if checkout {
            assert_eq!(a.git_ok(["branch", "--show-current"]).trim(), name);
        }
    }
    // 로컬 ref 를 시작점으로 만든 브랜치에도 업스트림이 없다 (위에서 만든 topic·topic2)
    assert_eq!(upstream_ref(&mut a, "topic"), "");
    assert_eq!(upstream_ref(&mut a, "topic2"), "");

    // 옵션처럼 보이는 값·범위 표기·NUL·공백은 git 을 돌리기 전에 거부한다
    for bad in ["-x", "--orphan", "a..b", "a\0b", "a b", ""] {
        let res = core
            .folder_batch(
                fid,
                BatchOp::CreateBranch {
                    name: "never".into(),
                    checkout: false,
                    start_point: Some(bad.into()),
                },
                &[],
            )
            .await;
        assert!(res.is_err(), "{bad:?}");
    }
    assert!(
        a.git(["rev-parse", "--verify", "-q", "never"])
            .stdout
            .is_empty()
    );
    let _ = std::fs::remove_dir_all(&root);
}

/// 로컬 브랜치의 업스트림 전체 이름 (`refs/remotes/origin/main`). 없으면 빈 문자열
fn upstream_ref(repo: &mut TestRepo, branch: &str) -> String {
    repo.git_ok([
        "for-each-ref",
        "--format=%(upstream)",
        &format!("refs/heads/{branch}"),
    ])
    .trim()
    .to_string()
}

/// 저장소에 `origin` 원격을 달고 main 을 `feat` 로도 올린다 (원격 브랜치 `origin/feat` 만 생긴다)
fn with_remote_feat(repo: &mut TestRepo) {
    repo.add_bare_remote();
    repo.git_ok(["push", "-q", "-u", "origin", "main"]);
    repo.git_ok(["push", "-q", "origin", "main:feat"]);
}

/// 저장소의 `branch` 가 추적하는 업스트림 (`origin/feat` 꼴)
fn upstream_of(repo: &mut TestRepo, branch: &str) -> String {
    repo.git_ok([
        "rev-parse",
        "--abbrev-ref",
        &format!("{branch}@{{upstream}}"),
    ])
    .trim()
    .to_string()
}

/// 원격 브랜치의 일괄 checkout 은 분리 HEAD 가 아니라 로컬 추적 브랜치로 간다.
/// 로컬이 없으면 추적 브랜치를 만들고, 그 원격을 추적하는 로컬이 있으면 그것으로 전환한다.
/// 같은 이름의 로컬이 업스트림이 없거나 다른 곳을 추적하면 건너뛴다
#[tokio::test]
async fn batch_checkout_remote_uses_local_tracking_branches() {
    let core = core().await;
    let root = std::env::temp_dir().join(format!("mgit-batch-remote-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    // create: 로컬 feat 없음 → 추적 브랜치를 만든다
    let mut create = init_at(&root.join("create"));
    create.commit("c1");
    with_remote_feat(&mut create);
    // existing: 로컬 feat 가 이미 origin/feat 를 추적한다 → 그 브랜치로 전환
    let mut existing = init_at(&root.join("existing"));
    existing.commit("e1");
    with_remote_feat(&mut existing);
    existing.git_ok(["branch", "-q", "--track", "feat", "origin/feat"]);
    // plain: 로컬 feat 가 있지만 업스트림이 없다 → 건너뜀 (origin/feat 와 무관한 커밋에 세우지 않는다)
    let mut plain = init_at(&root.join("plain"));
    plain.commit("p1");
    with_remote_feat(&mut plain);
    plain.git_ok(["branch", "-q", "--no-track", "feat", "main"]);
    // other: 로컬 feat 가 다른 원격(fork/feat)을 추적한다 → 건너뜀
    let mut other = init_at(&root.join("other"));
    other.commit("o1");
    with_remote_feat(&mut other);
    other.add_bare_remote_named("fork");
    other.git_ok(["push", "-q", "fork", "main:feat"]);
    other.git_ok(["branch", "-q", "--track", "feat", "fork/feat"]);
    // none: origin/feat 가 없다 → 건너뜀
    let mut none = init_at(&root.join("none"));
    none.commit("n1");
    // dirty: 커밋하지 않은 변경 → 건너뜀
    let mut dirty = init_at(&root.join("dirty"));
    dirty.commit("d1");
    with_remote_feat(&mut dirty);
    dirty.write_file("x.txt", "x");
    dirty.stage(&["x.txt"]);

    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    let r = core
        .folder_batch(
            fid,
            BatchOp::CheckoutRemote {
                remote: "origin".into(),
                branch: "feat".into(),
            },
            &[],
        )
        .await
        .unwrap();
    assert_eq!(r.label, "브랜치 일괄 전환: origin/feat");
    let of = |name: &str| r.results.iter().find(|x| x.name == name).unwrap();
    assert_eq!((r.succeeded, r.skipped, r.failed), (2, 4, 0), "{r:#?}");

    for (repo, name) in [(&mut create, "create"), (&mut existing, "existing")] {
        assert!(of(name).ok && of(name).skipped.is_none(), "{:?}", of(name));
        assert_eq!(
            repo.git_ok(["branch", "--show-current"]).trim(),
            "feat",
            "{name}"
        );
        assert_eq!(upstream_of(repo, "feat"), "origin/feat", "{name}");
    }
    // 업스트림 없는 같은 이름의 로컬: 전환하지 않고, 추적도 걸지 않고, 사유를 남긴다
    assert_eq!(
        of("plain").skipped.as_deref(),
        Some("로컬 브랜치 feat은(는) origin/feat을(를) 추적하지 않습니다")
    );
    assert_eq!(plain.git_ok(["branch", "--show-current"]).trim(), "main");
    assert_eq!(upstream_ref(&mut plain, "feat"), "");

    assert_eq!(
        of("other").skipped.as_deref(),
        Some("로컬 브랜치 feat은(는) fork/feat을(를) 추적 중입니다")
    );
    assert_eq!(other.git_ok(["branch", "--show-current"]).trim(), "main");
    assert_eq!(
        of("none").skipped.as_deref(),
        Some("원격 브랜치가 없습니다: origin/feat")
    );
    assert_eq!(none.git_ok(["branch", "--show-current"]).trim(), "main");
    assert_eq!(
        of("dirty").skipped.as_deref(),
        Some("커밋하지 않은 변경이 있습니다")
    );

    // 다시 실행하면 이미 그 branch 인 저장소는 건너뛰지 않고 원격을 받아 최신인지 확인한다 (이미 최신: 받은 commit 0)
    let again = core
        .folder_batch(
            fid,
            BatchOp::CheckoutRemote {
                remote: "origin".into(),
                branch: "feat".into(),
            },
            &[root.join("create")],
        )
        .await
        .unwrap();
    assert_eq!(again.results.len(), 1);
    let row = &again.results[0];
    assert!(row.ok && row.skipped.is_none(), "{row:?}");
    assert_eq!(row.moved.as_ref().map(|m| m.commits), Some(0), "{row:?}");
    assert_eq!(create.git_ok(["branch", "--show-current"]).trim(), "feat");

    // 잘못된 원격·branch 이름은 거부한다
    for (remote, branch) in [
        ("-x", "feat"),
        ("origin", "--detach"),
        ("origin", "a..b"),
        ("", "feat"),
    ] {
        let res = core
            .folder_batch(
                fid,
                BatchOp::CheckoutRemote {
                    remote: remote.into(),
                    branch: branch.into(),
                },
                &[],
            )
            .await;
        assert!(res.is_err(), "{remote:?} {branch:?}");
    }
    let _ = std::fs::remove_dir_all(&root);
}

/// `path` 에 원격 `origin` 과 원격 브랜치 `feat` 를 가진 저장소를 만든다. 다른 clone 이 `feat` 에 `remote` 의 커밋을 더
/// 올리므로 이 저장소의 `origin/feat` 추적 ref 는 받기 전까지 뒤처진다. (저장소, 원격 경로, 올리기 전 커밋, 원격 최신 커밋)
fn stale_remote_feat(
    path: &std::path::Path,
    remote_commits: &[(&str, &str)],
) -> (TestRepo, PathBuf, String, String) {
    let mut repo = init_at(path);
    repo.commit("base");
    let remote = repo.add_bare_remote();
    repo.git_ok(["push", "-q", "-u", "origin", "main"]);
    repo.git_ok(["push", "-q", "origin", "main:feat"]);
    let old = repo.git_ok(["rev-parse", "origin/feat"]).trim().to_string();
    let new = if remote_commits.is_empty() {
        old.clone()
    } else {
        push_from_clone(&remote, "feat", remote_commits)
    };
    (repo, remote, old, new)
}

/// 원격 브랜치 일괄 checkout 은 그 원격 브랜치 ref 하나만 받은 뒤 전환한다 (fetch 없이 오래된 추적 ref 에 서지 않는다).
/// (a) 로컬 없음: 갓 받은 원격 커밋에서 추적 브랜치를 만든다
/// (b) 로컬이 뒤처짐: fast-forward 하고 전환한다 (`moved`). 다른 원격 추적 ref(`origin/main`)는 받지 않는다
/// (c) 갈라짐: 전환하지만 로컬 ref 는 그대로이고 사유(`note`)를 남긴다. 로컬이 앞섬도 같다
/// (d) 이미 현재 브랜치이고 뒤처짐: `merge --ff-only` 로 작업 트리까지 갱신한다. 이미 최신이면 `moved.commits` 0
/// (e) 원격에서 브랜치가 지워짐: fetch 가 실패하고 HEAD·브랜치는 그대로다
#[tokio::test]
async fn batch_checkout_remote_fetches_and_fast_forwards() {
    let core = core().await;
    let root = std::env::temp_dir().join(format!("mgit-batch-remote-ff-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let two = [("feat-1.txt", "1"), ("feat-2.txt", "2")];
    // (a) create: 로컬 feat 없음
    let (mut create, _, _, create_new) = stale_remote_feat(&root.join("create"), &two);
    // (b) behind: 로컬 feat 가 origin/feat 를 추적하지만 뒤처졌다. 원격 main 도 앞서 있지만 받지 않아야 한다
    let (mut behind, behind_remote, behind_old, behind_new) =
        stale_remote_feat(&root.join("behind"), &two);
    behind.git_ok(["branch", "-q", "--track", "feat", "origin/feat"]);
    let main_tracking = behind
        .git_ok(["rev-parse", "origin/main"])
        .trim()
        .to_string();
    push_from_clone(&behind_remote, "main", &[("main-remote.txt", "m")]);
    // (c) diverged: 로컬 feat 에만 커밋 하나, 원격에는 커밋 둘
    let (mut diverged, _, _, diverged_new) = stale_remote_feat(&root.join("diverged"), &two);
    diverged.git_ok(["branch", "-q", "--track", "feat", "origin/feat"]);
    let diverged_local = diverged
        .commit_on_ref("refs/heads/feat", "local feat")
        .to_hex();
    // (c') ahead: 로컬 feat 에만 커밋 하나, 원격은 그대로
    let (mut ahead, _, _, _) = stale_remote_feat(&root.join("ahead"), &[]);
    ahead.git_ok(["branch", "-q", "--track", "feat", "origin/feat"]);
    let ahead_local = ahead
        .commit_on_ref("refs/heads/feat", "local feat")
        .to_hex();
    // (d) current: 이미 feat 에 있고 뒤처졌다
    let (mut current, _, _, current_new) = stale_remote_feat(&root.join("current"), &two);
    current.git_ok(["checkout", "-q", "-b", "feat", "--track", "origin/feat"]);
    // (d') fresh: 이미 feat 에 있고 최신이다
    let (mut fresh, _, fresh_old, _) = stale_remote_feat(&root.join("fresh"), &[]);
    fresh.git_ok(["checkout", "-q", "-b", "feat", "--track", "origin/feat"]);
    // (e) gone: 원격에서 feat 가 지워졌지만 추적 ref 는 남았다 (로컬 feat 없음)
    let (mut gone, gone_remote, gone_old, _) = stale_remote_feat(&root.join("gone"), &[]);
    let gone_url = gone_remote.to_string_lossy().into_owned();
    gone.git_ok(["push", "-q", &gone_url, "--delete", "feat"]);

    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    let r = core
        .folder_batch(
            fid,
            BatchOp::CheckoutRemote {
                remote: "origin".into(),
                branch: "feat".into(),
            },
            &[],
        )
        .await
        .unwrap();
    let of = |name: &str| r.results.iter().find(|x| x.name == name).unwrap();
    assert_eq!((r.succeeded, r.skipped, r.failed), (6, 0, 1), "{r:#?}");

    // (a) 갓 받은 커밋에서 만든 추적 브랜치
    assert!(
        of("create").ok && of("create").moved.is_none(),
        "{:?}",
        of("create")
    );
    assert_eq!(current_branch(&mut create), "feat");
    assert_eq!(create.git_ok(["rev-parse", "HEAD"]).trim(), create_new);
    assert_eq!(upstream_of(&mut create, "feat"), "origin/feat");

    // (b) fast-forward 뒤 전환. 받은 것은 그 원격 브랜치뿐이다
    let moved = of("behind").moved.clone().unwrap();
    assert_eq!(
        (
            moved.branch.as_str(),
            moved.from.as_str(),
            moved.to.as_str(),
            moved.commits
        ),
        ("feat", behind_old.as_str(), behind_new.as_str(), 2)
    );
    assert_eq!(current_branch(&mut behind), "feat");
    assert_eq!(behind.git_ok(["rev-parse", "HEAD"]).trim(), behind_new);
    assert!(behind.path().join("feat-2.txt").exists());
    assert_eq!(
        behind.git_ok(["rev-parse", "origin/main"]).trim(),
        main_tracking,
        "다른 원격 추적 ref 는 받지 않는다"
    );

    // (c) 갈라짐·앞섬: 전환하지만 로컬 ref 는 그대로, 사유를 남긴다
    let row = of("diverged");
    assert!(
        row.ok && row.skipped.is_none() && row.moved.is_none(),
        "{row:?}"
    );
    assert_eq!(
        row.note.as_deref(),
        Some("로컬과 원격 이력이 갈라져 업데이트하지 않았습니다 (⇡1 ⇣2)")
    );
    assert_eq!(current_branch(&mut diverged), "feat");
    assert_eq!(
        diverged.git_ok(["rev-parse", "HEAD"]).trim(),
        diverged_local
    );
    assert_eq!(
        diverged.git_ok(["rev-parse", "origin/feat"]).trim(),
        diverged_new,
        "비교에 쓴 원격 추적 ref 는 받았다"
    );
    let row = of("ahead");
    assert!(
        row.ok && row.skipped.is_none() && row.moved.is_none(),
        "{row:?}"
    );
    assert_eq!(
        row.note.as_deref(),
        Some("로컬 브랜치가 앞서 있습니다 (⇡1). 가져올 변경이 없습니다.")
    );
    assert_eq!(current_branch(&mut ahead), "feat");
    assert_eq!(ahead.git_ok(["rev-parse", "HEAD"]).trim(), ahead_local);

    // (d) 현재 브랜치: merge --ff-only 로 작업 트리까지 갱신, 이미 최신이면 받은 commit 0
    assert_eq!(of("current").moved.as_ref().map(|m| m.commits), Some(2));
    assert_eq!(current.git_ok(["rev-parse", "HEAD"]).trim(), current_new);
    assert!(current.path().join("feat-1.txt").exists());
    assert!(current.git_ok(["status", "--porcelain"]).trim().is_empty());
    let row = of("fresh");
    assert!(row.ok && row.skipped.is_none(), "{row:?}");
    assert_eq!(row.moved.as_ref().map(|m| m.commits), Some(0));
    assert_eq!(fresh.git_ok(["rev-parse", "HEAD"]).trim(), fresh_old);

    // (e) fetch 실패: 전환하지 않고 실패로 남는다
    let row = of("gone");
    assert!(
        !row.ok && row.skipped.is_none() && !row.cancelled,
        "{row:?}"
    );
    assert!(row.message.contains("feat"), "{row:?}");
    assert_eq!(current_branch(&mut gone), "main");
    assert!(!has_branch(&mut gone, "feat"));
    assert_eq!(gone.git_ok(["rev-parse", "origin/feat"]).trim(), gone_old);
    let _ = std::fs::remove_dir_all(&root);
}

/// 일괄 작업 뒤에는 대상 저장소마다 `FolderChanged` 가 그 저장소 경로와 함께 온다 (PF-02)
#[tokio::test]
async fn batch_reports_each_target_repo_as_changed() {
    let core = core().await;
    let (root, _a, _b) = two_repos("changed");
    let root = root.canonicalize().unwrap();
    let (sink, mut rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    core.folder_batch(
        fid,
        BatchOp::CreateBranch {
            name: "only-b".into(),
            checkout: false,
            start_point: None,
        },
        &[root.join("b")],
    )
    .await
    .unwrap();
    let mut changed = Vec::new();
    while let Ok(e) = rx.try_recv() {
        if let CoreEvent::FolderChanged { repo, refs, .. } = e {
            changed.push((repo, refs));
        }
    }
    assert_eq!(changed, vec![(Some(root.join("b")), true)]);
    let _ = std::fs::remove_dir_all(&root);
}

/// 현재 branch 이름 (분리 HEAD 면 빈 문자열)
fn current_branch(repo: &mut TestRepo) -> String {
    repo.git_ok(["branch", "--show-current"]).trim().to_string()
}

/// 로컬 branch 가 있는지
fn has_branch(repo: &mut TestRepo, name: &str) -> bool {
    !repo
        .git_ok(["branch", "--list", "--format=%(refname)", name])
        .trim()
        .is_empty()
}

/// 일괄 이름 바꾸기 (BR-04 폴더): 저장소마다 `git branch -m` — 현재 branch 도 바꾸고(HEAD 가 따라간다), 업스트림
/// 설정도 새 이름으로 옮겨진다. branch 가 없는 저장소·새 이름이 이미 있는 저장소는 건너뛰고 아무것도 바꾸지 않는다.
/// 같은 이름으로 바꾸기는 실행 전에 거부한다
#[tokio::test]
async fn batch_rename_branch_renames_and_skips_missing_or_taken() {
    let core = core().await;
    let root = std::env::temp_dir().join(format!("mgit-batch-rename-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    // cur: feature/x 가 현재 branch
    let mut cur = init_at(&root.join("cur"));
    cur.commit("cur first");
    cur.git_ok(["checkout", "-q", "-b", "feature/x"]);
    // plain: feature/x 가 있고 업스트림이 있다 (현재는 main)
    let mut plain = init_at(&root.join("plain"));
    plain.commit("plain first");
    plain.add_bare_remote();
    plain.git_ok(["branch", "feature/x"]);
    plain.git_ok(["push", "-q", "-u", "origin", "feature/x"]);
    // taken: feature/x 와 새 이름 feature-x 가 모두 있다
    let mut taken = init_at(&root.join("taken"));
    taken.commit("taken first");
    taken.git_ok(["branch", "feature/x"]);
    taken.git_ok(["branch", "feature-x"]);
    // none: feature/x 가 없다
    let mut none = init_at(&root.join("none"));
    none.commit("none first");
    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;

    let op = BatchOp::RenameBranch {
        from: "feature/x".into(),
        to: "feature-x".into(),
    };
    assert_eq!(op.label(), "브랜치 이름 일괄 변경: feature/x → feature-x");
    let r = core.folder_batch(fid, op, &[]).await.unwrap();
    assert_eq!((r.succeeded, r.skipped, r.failed), (2, 2, 0), "{r:?}");
    let get = |name: &str| r.results.iter().find(|x| x.name == name).unwrap();
    for name in ["cur", "plain"] {
        let x = get(name);
        assert!(x.ok && x.skipped.is_none(), "{x:?}");
    }
    assert_eq!(
        get("taken").skipped.as_deref(),
        Some("이미 사용 중인 이름입니다: feature-x")
    );
    assert_eq!(
        get("none").skipped.as_deref(),
        Some("해당 브랜치가 없습니다")
    );

    // 현재 branch: HEAD 가 새 이름을 따라간다
    assert_eq!(current_branch(&mut cur), "feature-x");
    assert!(!has_branch(&mut cur, "feature/x"));
    // 업스트림 설정이 새 이름으로 옮겨진다 (단일 저장소 rename 과 같은 `branch -m`)
    assert!(has_branch(&mut plain, "feature-x") && !has_branch(&mut plain, "feature/x"));
    assert_eq!(
        plain
            .git_ok(["rev-parse", "--abbrev-ref", "feature-x@{upstream}"])
            .trim(),
        "origin/feature/x"
    );
    assert_eq!(current_branch(&mut plain), "main");
    // 건너뛴 저장소는 그대로다
    assert!(has_branch(&mut taken, "feature/x") && has_branch(&mut taken, "feature-x"));
    assert!(!has_branch(&mut none, "feature-x"));

    // 같은 이름으로 바꾸기는 저장소를 돌기 전에 거부한다
    let same = core
        .folder_batch(
            fid,
            BatchOp::RenameBranch {
                from: "main".into(),
                to: "main".into(),
            },
            &[],
        )
        .await;
    assert!(same.is_err(), "{same:?}");
    // 잘못된 새 이름도 실행 전에 거부한다 (코어 이름 검사)
    let bad = core
        .folder_batch(
            fid,
            BatchOp::RenameBranch {
                from: "main".into(),
                to: "-x".into(),
            },
            &[],
        )
        .await;
    assert!(bad.is_err(), "{bad:?}");

    let _ = std::fs::remove_dir_all(&root);
}

/// 다른 워크트리에서 checkout 된 branch 의 일괄 이름 바꾸기: git 이 그대로 바꾸고 그 워크트리의 HEAD 도 새 이름으로
/// 옮긴다 (워크트리는 계속 그 branch 에 있다). 화면은 이 경우를 건너뛰지 않는다
#[tokio::test]
async fn batch_rename_branch_checked_out_in_other_worktree() {
    let core = core().await;
    let root = std::env::temp_dir().join(format!("mgit-batch-rename-wt-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let mut up = init_at(&root.join("up"));
    up.commit("up first");
    up.git_ok(["branch", "dev"]);
    // dev 를 루트 밖 워크트리에서 checkout 한다
    let wt_dir = tempfile::tempdir().unwrap();
    let wt_path = wt_dir.path().join("up-dev");
    let wt_str = wt_path.to_string_lossy().into_owned();
    up.git_ok(["worktree", "add", "-q", &wt_str, "dev"]);
    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;

    let r = core
        .folder_batch(
            fid,
            BatchOp::RenameBranch {
                from: "dev".into(),
                to: "dev-renamed".into(),
            },
            &[root.join("up")],
        )
        .await
        .unwrap();
    let x = r.results.iter().find(|x| x.name == "up").unwrap();
    assert!(x.ok && x.skipped.is_none(), "{x:?}");
    assert!(has_branch(&mut up, "dev-renamed") && !has_branch(&mut up, "dev"));
    assert_eq!(current_branch(&mut up), "main");
    let mut wt = TestRepo::at(&wt_path);
    assert_eq!(current_branch(&mut wt), "dev-renamed");
    assert!(
        up.git_ok(["worktree", "list", "--porcelain"])
            .contains("branch refs/heads/dev-renamed"),
    );

    let _ = std::fs::remove_dir_all(&root);
}

/// 완료된 브랜치만 지우며 미병합 커밋·현재 및 연결 워크트리 브랜치를 보호한다.
#[tokio::test]
async fn batch_delete_branch_preserves_unmerged_and_checked_out_branches() {
    let core = core().await;
    let (root, mut merged, mut unmerged) = two_repos("delete-local");
    merged.git_ok(["branch", "done"]);
    unmerged.git_ok(["checkout", "-q", "-b", "done"]);
    unmerged.commit("unfinished work");
    unmerged.git_ok(["checkout", "-q", "main"]);
    let mut current = init_at(&root.join("current"));
    current.commit("base");
    current.git_ok(["checkout", "-q", "-b", "done"]);
    let mut linked = init_at(&root.join("linked"));
    linked.commit("base");
    let linked_path = root.join("linked-worktree");
    linked.git_ok([
        "worktree",
        "add",
        "-q",
        "-b",
        "done",
        linked_path.to_str().unwrap(),
    ]);
    let mut missing = init_at(&root.join("missing"));
    missing.commit("base");
    let (sink, _) = collector();
    let folder = core.open_folder(&root, sink).await.unwrap();
    let paths = ["a", "b", "current", "linked", "missing"].map(|name| root.join(name));
    let result = core
        .folder_batch(
            folder.session,
            BatchOp::DeleteBranch {
                name: "done".into(),
            },
            &paths,
        )
        .await
        .unwrap();
    assert_eq!(result.results.len(), 5, "{result:?}");
    assert_eq!(result.succeeded, 1, "{result:?}");
    assert_eq!(result.skipped, 1, "{result:?}");
    assert!(!has_branch(&mut merged, "done"));
    assert!(has_branch(&mut unmerged, "done"));
    assert!(has_branch(&mut current, "done"));
    assert!(has_branch(&mut linked, "done"));
    assert_eq!(current_branch(&mut current), "done");
    assert_eq!(current_branch(&mut merged), "main");
    assert_eq!(current_branch(&mut unmerged), "main");
    for name in ["b", "current", "linked"] {
        let outcome = result.results.iter().find(|row| row.name == name).unwrap();
        assert!(
            !outcome.ok && outcome.skipped.is_none() && !outcome.message.is_empty(),
            "{outcome:?}"
        );
    }
    // 병합 안 됨으로 실패한 저장소만 그때 커밋을 남긴다 (checkout 보호로 실패한 저장소에는 없다)
    let row = |name: &str| result.results.iter().find(|row| row.name == name).unwrap();
    assert_eq!(row("b").not_merged, Some(branch_oid(&mut unmerged, "done")));
    for name in ["a", "current", "linked", "missing"] {
        assert_eq!(row(name).not_merged, None, "{name}");
    }
    let _ = std::fs::remove_dir_all(root);
}

/// 로컬 branch 가 가리키는 커밋
fn branch_oid(repo: &mut TestRepo, name: &str) -> String {
    repo.git_ok(["rev-parse", &format!("refs/heads/{name}")])
        .trim()
        .to_string()
}

/// 백업 묶음(`refs/mgit/backup/<branch>/…`)에 남은 커밋들
fn backup_oids(repo: &mut TestRepo, branch: &str) -> Vec<String> {
    repo.git_ok([
        "for-each-ref",
        "--format=%(objectname)",
        &format!("refs/mgit/backup/{branch}/"),
    ])
    .lines()
    .map(str::to_string)
    .collect()
}

/// 안전 삭제가 미병합으로 남긴 저장소를 강제 삭제한다: 확인한 커밋 그대로면 백업 후 지우고, 확인 뒤 움직인 브랜치·
/// 다른 워크트리에서 쓰는 브랜치는 지우지 않으며, 이미 없는 브랜치는 건너뛴다
#[tokio::test]
async fn batch_force_delete_branch_backs_up_and_checks_confirmed_commit() {
    let core = core().await;
    let (root, mut a, mut b) = two_repos("force-delete");
    for repo in [&mut a, &mut b] {
        repo.git_ok(["checkout", "-q", "-b", "done"]);
        repo.commit("unfinished work");
        repo.git_ok(["checkout", "-q", "main"]);
    }
    let mut linked = init_at(&root.join("linked"));
    linked.commit("base");
    linked.git_ok(["branch", "done"]);
    let linked_path = root.join("linked-worktree");
    linked.git_ok([
        "worktree",
        "add",
        "-q",
        linked_path.to_str().unwrap(),
        "done",
    ]);
    let mut wt = TestRepo::at(&linked_path);
    wt.commit("unfinished in worktree");
    let mut gone = init_at(&root.join("gone"));
    gone.commit("base");
    gone.git_ok(["checkout", "-q", "-b", "done"]);
    gone.commit("unfinished work");
    gone.git_ok(["checkout", "-q", "main"]);
    let (sink, _) = collector();
    let folder = core.open_folder(&root, sink).await.unwrap();
    let paths = ["a", "b", "linked", "gone"].map(|name| root.join(name));
    let safe = core
        .folder_batch(
            folder.session,
            BatchOp::DeleteBranch {
                name: "done".into(),
            },
            &paths,
        )
        .await
        .unwrap();
    // 확인창이 받는 대상: 미병합으로 남은 저장소와 그때 커밋. 다른 워크트리에서 쓰는 브랜치는 git 이 병합 검사 전에
    // 거부하므로 대상이 아니다
    let mut targets: Vec<BranchTip> = safe
        .results
        .iter()
        .filter_map(|row| {
            Some(BranchTip {
                path: row.path.display().to_string(),
                oid: row.not_merged.clone()?,
            })
        })
        .collect();
    assert_eq!(targets.len(), 3, "{safe:?}");
    let confirmed_a = branch_oid(&mut a, "done");
    let confirmed_linked = branch_oid(&mut linked, "done");
    // 확인한 뒤 다른 워크트리에서 쓰게 된 브랜치도 강제 삭제가 지우지 않는다
    targets.push(BranchTip {
        path: root.join("linked").display().to_string(),
        oid: confirmed_linked.clone(),
    });
    // 확인한 뒤 b 의 브랜치가 움직이고, gone 의 브랜치는 다른 곳에서 지워진다
    b.git_ok(["checkout", "-q", "done"]);
    b.commit("more work after confirm");
    b.git_ok(["checkout", "-q", "main"]);
    gone.git_ok(["branch", "-D", "done"]);
    let selected: Vec<PathBuf> = targets.iter().map(|t| PathBuf::from(&t.path)).collect();
    let forced = core
        .folder_batch(
            folder.session,
            BatchOp::ForceDeleteBranch {
                name: "done".into(),
                targets,
            },
            &selected,
        )
        .await
        .unwrap();
    let row = |name: &str| forced.results.iter().find(|row| row.name == name).unwrap();
    assert!(row("a").ok && row("a").skipped.is_none(), "{forced:?}");
    assert!(!has_branch(&mut a, "done"));
    assert_eq!(backup_oids(&mut a, "done"), vec![confirmed_a]);
    assert!(!row("b").ok, "{forced:?}");
    assert!(has_branch(&mut b, "done"));
    assert!(backup_oids(&mut b, "done").is_empty());
    assert!(!row("linked").ok, "{forced:?}");
    assert!(has_branch(&mut linked, "done"));
    assert_eq!(branch_oid(&mut linked, "done"), confirmed_linked);
    assert!(backup_oids(&mut linked, "done").is_empty());
    assert!(
        row("gone").ok && row("gone").skipped.is_some(),
        "{forced:?}"
    );
    assert_eq!(forced.succeeded, 1, "{forced:?}");
    assert_eq!(forced.skipped, 1, "{forced:?}");
    assert_eq!(forced.failed, 2, "{forced:?}");
    let _ = std::fs::remove_dir_all(root);
}

/// 강제 삭제는 확인한 대상과 고른 저장소가 같아야 하고, 빈·중복·잘못된 커밋 대상은 거부한다
#[tokio::test]
async fn batch_force_delete_branch_rejects_unconfirmed_targets() {
    let core = core().await;
    let (root, mut a, mut b) = two_repos("force-targets");
    for repo in [&mut a, &mut b] {
        repo.git_ok(["checkout", "-q", "-b", "done"]);
        repo.commit("unfinished work");
        repo.git_ok(["checkout", "-q", "main"]);
    }
    let (sink, _) = collector();
    let folder = core.open_folder(&root, sink).await.unwrap();
    let tip = |path: PathBuf, oid: String| BranchTip {
        path: path.display().to_string(),
        oid,
    };
    let oid_a = branch_oid(&mut a, "done");
    let force = |targets: Vec<BranchTip>| BatchOp::ForceDeleteBranch {
        name: "done".into(),
        targets,
    };
    let cases = [
        (force(vec![]), vec![root.join("a")]),
        (
            force(vec![tip(root.join("a"), oid_a.clone())]),
            vec![root.join("b")],
        ),
        (
            force(vec![
                tip(root.join("a"), oid_a.clone()),
                tip(root.join("a"), oid_a.clone()),
            ]),
            vec![root.join("a")],
        ),
        (
            force(vec![tip(root.join("a"), "HEAD".into())]),
            vec![root.join("a")],
        ),
        (
            force(vec![tip(root.join("outside"), oid_a.clone())]),
            vec![],
        ),
    ];
    for (op, repos) in cases {
        assert!(
            core.folder_batch(folder.session, op.clone(), &repos)
                .await
                .is_err(),
            "{op:?}"
        );
    }
    assert!(has_branch(&mut a, "done"));
    assert!(has_branch(&mut b, "done"));
    let _ = std::fs::remove_dir_all(root);
}

/// 빈 선택·폴더 밖 대상·잘못된 이름을 거부하고 선택하지 않은 저장소는 건드리지 않는다.
#[tokio::test]
async fn batch_delete_branch_requires_explicit_valid_targets() {
    let core = core().await;
    let (root, mut a, mut b) = two_repos("delete-targets");
    a.git_ok(["branch", "done"]);
    b.git_ok(["branch", "done"]);
    let (sink, _) = collector();
    let folder = core.open_folder(&root, sink).await.unwrap();
    let op = BatchOp::DeleteBranch {
        name: "done".into(),
    };
    assert!(
        core.folder_batch(folder.session, op.clone(), &[])
            .await
            .is_err()
    );
    assert!(
        core.folder_batch(folder.session, op.clone(), &[root.join("outside")])
            .await
            .is_err()
    );
    assert!(
        core.folder_batch(
            folder.session,
            BatchOp::DeleteBranch { name: "-D".into() },
            &[root.join("a")]
        )
        .await
        .is_err()
    );
    let result = core
        .folder_batch(folder.session, op, &[root.join("a")])
        .await
        .unwrap();
    assert_eq!(result.succeeded, 1, "{result:?}");
    assert!(!has_branch(&mut a, "done"));
    assert!(has_branch(&mut b, "done"));
    let _ = std::fs::remove_dir_all(root);
}

/// 원격 `remote` 의 branch 가 가리키는 commit (`ls-remote`). 없으면 빈 문자열
fn remote_branch(repo: &mut TestRepo, remote: &str, branch: &str) -> String {
    repo.git_ok(["ls-remote", remote, &format!("refs/heads/{branch}")])
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_string()
}

/// 지금 HEAD commit
fn head_of(repo: &mut TestRepo) -> String {
    repo.git_ok(["rev-parse", "HEAD"]).trim().to_string()
}

/// 일괄 push 의 새 업스트림 (사용자 결정 "origin 자동 + 예외만 선택"): 일괄 branch 생성 → 일괄 commit → 일괄 push 가
/// 업스트림이 없다고 끊기지 않는다. origin 이 있으면 `push -u origin`, origin 없이 원격이 여럿이면 고른 원격으로 보내고
/// 고르지 않으면 건너뛴다. 원격이 없으면 건너뛰고, 업스트림이 있는 저장소는 예전처럼 그 업스트림으로 보낸다.
/// 규칙 없이 부르면(예전 호출·서브모듈 일괄) 업스트림이 없는 저장소는 예전처럼 건너뛴다
#[tokio::test]
async fn batch_push_publishes_branches_without_upstream() {
    let core = core().await;
    let root = std::env::temp_dir().join(format!("mgit-batch-publish-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    // solo: origin 만 있다 → 자동으로 origin
    let mut solo = init_at(&root.join("solo"));
    solo.commit("s1");
    solo.add_bare_remote();
    solo.git_ok(["push", "-q", "-u", "origin", "main"]);
    // picked·unpicked: origin 없이 원격이 둘 → 고른 원격으로 / 고르지 않으면 건너뜀
    let mut picked = init_at(&root.join("picked"));
    picked.commit("p1");
    picked.add_bare_remote_named("team");
    picked.add_bare_remote_named("fork");
    let mut unpicked = init_at(&root.join("unpicked"));
    unpicked.commit("u1");
    unpicked.add_bare_remote_named("team");
    unpicked.add_bare_remote_named("fork");
    // lonely: 원격이 없다 → 건너뜀
    let mut lonely = init_at(&root.join("lonely"));
    lonely.commit("l1");
    // tracked: 업스트림이 있는 main 에 머문다 (branch 를 만들지 않는다) → 예전처럼 업스트림으로
    let mut tracked = init_at(&root.join("tracked"));
    tracked.commit("t1");
    tracked.add_bare_remote();
    tracked.git_ok(["push", "-q", "-u", "origin", "main"]);

    let (sink, _rx) = collector();
    let opened = core.open_folder(&root, sink).await.unwrap();
    let fid = opened.session;
    assert_eq!(opened.repos.len(), 5);
    let path_of = |name: &str| {
        opened
            .repos
            .iter()
            .find(|r| r.path.ends_with(name))
            .unwrap()
            .path
            .clone()
    };
    let publishing: Vec<PathBuf> = ["solo", "picked", "unpicked", "lonely"]
        .into_iter()
        .map(path_of)
        .collect();

    // 일괄 branch 생성 (새 branch 는 업스트림이 없다) → 일괄 commit
    let r = core
        .folder_batch(
            fid,
            BatchOp::CreateBranch {
                name: "feat-x".into(),
                checkout: true,
                start_point: None,
            },
            &publishing,
        )
        .await
        .unwrap();
    assert_eq!(r.succeeded, 4, "{r:?}");
    for repo in [
        &mut solo,
        &mut picked,
        &mut unpicked,
        &mut lonely,
        &mut tracked,
    ] {
        repo.write_file("work.txt", "w");
    }
    let r = core.folder_commit(fid, &[], "work", true).await.unwrap();
    assert_eq!(r.succeeded, 5, "{r:?}");

    // 요약: 업스트림이 없는 branch 만 원격 이름을 읽는다 (확인창이 새 업스트림의 원격을 미리 보인다)
    let summaries = core.folder_summaries(fid, &[]).await.unwrap();
    let remotes_of = |name: &str| {
        let mut remotes = summaries
            .iter()
            .find(|s| s.name == name)
            .unwrap()
            .remotes
            .clone();
        if let Some(list) = remotes.as_mut() {
            list.sort();
        }
        remotes
    };
    assert_eq!(remotes_of("solo"), Some(vec!["origin".to_string()]));
    assert_eq!(
        remotes_of("picked"),
        Some(vec!["fork".to_string(), "team".to_string()])
    );
    assert_eq!(remotes_of("lonely"), Some(Vec::new()));
    assert_eq!(remotes_of("tracked"), None);

    // 규칙 없이 부르면 (예전 호출) 업스트림이 없는 저장소는 모두 예전처럼 건너뛴다
    let r = core
        .folder_batch(fid, BatchOp::Push { new_upstream: None }, &publishing)
        .await
        .unwrap();
    assert!(
        r.results
            .iter()
            .all(|x| x.skipped.as_deref() == Some("업스트림이 없습니다")),
        "{r:?}"
    );
    assert_eq!(upstream_ref(&mut solo, "feat-x"), "");

    // 새 업스트림 규칙: picked 만 fork 를 골랐다 (정규화하지 않은 경로로 넘겨도 맞춘다)
    let plan = NewUpstream {
        replacements: vec![],
        remotes: vec![PushRemote {
            path: root.join("picked"),
            remote: "fork".into(),
        }],
    };
    let r = core
        .folder_batch(
            fid,
            BatchOp::Push {
                new_upstream: Some(plan),
            },
            &[],
        )
        .await
        .unwrap();
    let row = |name: &str| r.results.iter().find(|x| x.name == name).unwrap().clone();
    assert_eq!((r.succeeded, r.skipped, r.failed), (3, 2, 0), "{r:?}");

    let solo_row = row("solo");
    assert!(solo_row.ok && solo_row.skipped.is_none(), "{solo_row:?}");
    assert_eq!(solo_row.upstream_set.as_deref(), Some("origin/feat-x"));
    assert_eq!(upstream_of(&mut solo, "feat-x"), "origin/feat-x");
    let solo_head = head_of(&mut solo);
    assert_eq!(remote_branch(&mut solo, "origin", "feat-x"), solo_head);

    let picked_row = row("picked");
    assert!(
        picked_row.ok && picked_row.skipped.is_none(),
        "{picked_row:?}"
    );
    assert_eq!(picked_row.upstream_set.as_deref(), Some("fork/feat-x"));
    assert_eq!(upstream_of(&mut picked, "feat-x"), "fork/feat-x");
    let picked_head = head_of(&mut picked);
    assert_eq!(remote_branch(&mut picked, "fork", "feat-x"), picked_head);
    assert_eq!(remote_branch(&mut picked, "team", "feat-x"), "");

    assert_eq!(
        row("unpicked").skipped.as_deref(),
        Some("origin 이 없어 보낼 원격을 골라야 합니다")
    );
    assert_eq!(upstream_ref(&mut unpicked, "feat-x"), "");
    assert_eq!(remote_branch(&mut unpicked, "team", "feat-x"), "");
    assert_eq!(remote_branch(&mut unpicked, "fork", "feat-x"), "");

    assert_eq!(
        row("lonely").skipped.as_deref(),
        Some("원격 저장소가 없습니다. 먼저 원격 저장소를 추가하세요.")
    );
    assert_eq!(upstream_ref(&mut lonely, "feat-x"), "");

    let tracked_row = row("tracked");
    assert!(
        tracked_row.ok && tracked_row.skipped.is_none(),
        "{tracked_row:?}"
    );
    assert_eq!(tracked_row.upstream_set, None);
    let tracked_head = head_of(&mut tracked);
    assert_eq!(remote_branch(&mut tracked, "origin", "main"), tracked_head);

    // 다시 보내면: 게시한 branch 는 이제 업스트림이 있어 보낼 commit 이 없다. 분리 HEAD 는 고른 원격이 있어도 건너뛴다
    unpicked.git_ok(["checkout", "-q", "--detach"]);
    let plan = NewUpstream {
        replacements: vec![],
        remotes: vec![PushRemote {
            path: path_of("unpicked"),
            remote: "team".into(),
        }],
    };
    let r = core
        .folder_batch(
            fid,
            BatchOp::Push {
                new_upstream: Some(plan),
            },
            &[],
        )
        .await
        .unwrap();
    let skipped = |name: &str| {
        r.results
            .iter()
            .find(|x| x.name == name)
            .unwrap()
            .skipped
            .clone()
    };
    for name in ["solo", "picked", "tracked"] {
        assert_eq!(
            skipped(name).as_deref(),
            Some("푸시할 커밋이 없습니다"),
            "{name}"
        );
    }
    assert_eq!(
        skipped("unpicked").as_deref(),
        Some("분리된 HEAD 상태에서는 푸시할 수 없습니다")
    );
    assert_eq!(remote_branch(&mut unpicked, "team", "feat-x"), "");
    let _ = std::fs::remove_dir_all(&root);
}

/// 일괄 작업 취소: 실행 중이던 push 는 멈춰 "실행 중에 취소" 로, 아직 시작하지 않은 저장소는 "취소됨" 으로 남고 둘 다
/// 건너뜀·실패와 따로 센다. 멈춘 push 는 원격에 반영되지 않고, 오래 걸리는 훅이 끝나기를 기다리지 않는다
#[cfg(unix)]
#[tokio::test]
async fn batch_cancel_stops_running_push_and_skips_pending_repos() {
    let core = core().await;
    let root = std::env::temp_dir().join(format!("mgit-batch-cancel-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    // 저장소 셋: 업스트림이 있고 보낼 commit 이 하나 있으며, pre-push 훅이 오래 걸린다
    let mut repos = Vec::new();
    let mut pushed = Vec::new();
    for name in ["a", "b", "c"] {
        let mut repo = init_at(&root.join(name));
        repo.commit("first");
        repo.add_bare_remote();
        repo.git_ok(["push", "-q", "-u", "origin", "main"]);
        pushed.push(repo.git_ok(["rev-parse", "HEAD"]).trim().to_string());
        repo.commit("second");
        repo.install_hook("pre-push", "#!/bin/sh\nsleep 30\n");
        repos.push(repo);
    }
    let (sink, mut rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    // 한 번에 하나씩 돌려 첫 저장소가 훅에서 기다리는 동안 나머지는 시작하지 않은 채로 둔다
    core.set_folder_settings(
        fid,
        &FolderSettings {
            concurrency: 1,
            ..FolderSettings::default()
        },
    )
    .unwrap();
    let started = std::time::Instant::now();
    let (result, ()) = tokio::join!(
        core.folder_batch(fid, BatchOp::Push { new_upstream: None }, &[]),
        async {
            let events = wait_for(&mut rx, Duration::from_secs(10), |e| {
                matches!(e, CoreEvent::OperationStarted { .. })
            })
            .await;
            let op_id = events
                .iter()
                .find_map(|e| match e {
                    CoreEvent::OperationStarted { op_id, .. } => Some(*op_id),
                    _ => None,
                })
                .unwrap();
            tokio::time::sleep(Duration::from_millis(700)).await;
            assert!(core.cancel_operation(op_id));
            // 끝난 뒤의 중복 취소는 아무 일도 하지 않는다 (아래 결과가 그대로다)
            core.cancel_operation(op_id);
        }
    );
    let r = result.unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(20),
        "훅(30초)을 기다리지 않아야 한다: {:?}",
        started.elapsed()
    );
    assert_eq!(
        (r.succeeded, r.skipped, r.failed, r.cancelled),
        (0, 0, 0, 3),
        "{r:?}"
    );
    assert!(r.results.iter().all(|x| x.cancelled && x.ok), "{r:?}");
    let reasons: Vec<_> = r
        .results
        .iter()
        .map(|x| x.skipped.clone().unwrap())
        .collect();
    assert_eq!(
        reasons
            .iter()
            .filter(|why| why.as_str() == "실행 중에 취소했습니다 (반영 여부를 확인하세요)")
            .count(),
        1,
        "{reasons:?}"
    );
    assert_eq!(
        reasons
            .iter()
            .filter(|why| why.as_str() == "취소됨")
            .count(),
        2,
        "{reasons:?}"
    );
    // 어느 저장소의 원격도 바뀌지 않았다
    for (repo, before) in repos.iter_mut().zip(&pushed) {
        let remote = repo.git_ok(["ls-remote", "origin", "refs/heads/main"]);
        assert!(remote.starts_with(before.as_str()), "{remote}");
    }
    let _ = std::fs::remove_dir_all(&root);
}

/// 폴더 설정의 저장 키는 `folder:<정규화한 폴더 경로>` 그대로다 (MR-11 저장 형식): 이미 그 키에 저장된 설정을 읽고,
/// 저장도 같은 키에 한다. 공백·한글이 든 경로와 정규화(macOS 임시 폴더의 `/private`)까지 본다
#[tokio::test]
async fn folder_settings_stay_under_the_folder_path_key() {
    let core = core().await;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("작업 폴더");
    std::fs::create_dir_all(&root).unwrap();
    let key = format!("folder:{}", root.canonicalize().unwrap().display());
    let saved = FolderSettings {
        concurrency: 3,
        ..FolderSettings::default()
    };
    core.store()
        .setting_set(&key, &serde_json::to_string(&saved).unwrap())
        .unwrap();

    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    assert_eq!(core.folder_settings(fid).unwrap().concurrency, 3);

    core.set_folder_settings(
        fid,
        &FolderSettings {
            concurrency: 5,
            ..FolderSettings::default()
        },
    )
    .unwrap();
    let stored: FolderSettings =
        serde_json::from_str(&core.store().setting_get(&key).unwrap().unwrap()).unwrap();
    assert_eq!(stored.concurrency, 5);
}

// ── 일괄 push 의 대상 표시 (요약의 `upstream`·`upstream_gone`·`push_target`) ──────────────────

/// push 대상 시험에 쓰는 branch 이름 (한글·`/`)
const TOPIC: &str = "feature/정산-수수료";

/// 설정 조합 하나. `setup` 뒤에 commit 을 하나 더 만들어 요약의 대상과 실제 일괄 push 가 간 곳을 견준다
struct PushCase {
    name: &'static str,
    setup: fn(&mut TestRepo),
    /// 요약의 `push_target` (화면의 `→ 대상`). 정하지 못하면 `None`
    target: Option<&'static str>,
    /// 일괄 push 뒤 새 commit 을 받은 곳 (`원격/branch`, branch 가 아니면 `원격:ref 전체 이름`)
    sent: &'static [&'static str],
    /// git 이 성공으로 끝내는지
    ok: bool,
}

/// `push.default` 를 정한다 (사용자 전역 설정이 시험에 섞이지 않게 조합마다 저장소에 적는다)
fn push_default(repo: &mut TestRepo, mode: &str) {
    repo.git_ok(["config", "push.default", mode]);
}

/// `TOPIC` 을 만들고 같은 이름으로 origin 에 올려 추적한다
fn published_topic(repo: &mut TestRepo) {
    repo.checkout_new(TOPIC);
    repo.git_ok(["push", "-q", "-u", "origin", TOPIC]);
}

/// 이름이 다른 `origin/main` 을 추적하는 `TOPIC` (`git checkout -b x origin/main`)
fn topic_on_main(repo: &mut TestRepo) {
    repo.git_ok(["checkout", "-q", "-b", TOPIC, "--track", "origin/main"]);
}

/// 저장소가 보낼 수 있는 곳마다 그 ref → commit. 이름 붙은 원격은 push 주소로 묻고, 이름 없는 원격(`url`)은 branch 의
/// `pushRemote` 주소로, 로컬 업스트림(`.`)은 이 저장소에 묻는다. 원격 추적 ref 를 믿지 않고 받은 쪽에 직접 묻는다
fn received(repo: &mut TestRepo) -> BTreeMap<String, String> {
    let mut places: Vec<(String, String)> = Vec::new();
    for name in repo.git_ok(["remote"]).lines() {
        let url = repo.git_ok(["remote", "get-url", "--push", name]);
        places.push((name.to_string(), url.trim().to_string()));
    }
    let branch = repo.git_ok(["branch", "--show-current"]);
    let key = format!("branch.{}.pushRemote", branch.trim());
    let out = repo.git(["config", "--get", &key]);
    let push_remote = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if push_remote.contains(".git") {
        places.push(("url".into(), push_remote));
    }
    let mut refs = BTreeMap::new();
    for (name, url) in places {
        for line in repo.git_ok(["ls-remote", &url]).lines() {
            let Some((oid, full)) = line.split_once('\t') else {
                continue;
            };
            // bare 저장소의 HEAD 는 기본 branch 를 되풀이한 것이다
            if full == "HEAD" {
                continue;
            }
            let label = match full.strip_prefix("refs/heads/") {
                Some(branch) => format!("{name}/{branch}"),
                None => format!("{name}:{full}"),
            };
            refs.insert(label, oid.to_string());
        }
    }
    let local = repo.git_ok([
        "for-each-ref",
        "--format=%(refname:short)%09%(objectname)",
        "refs/heads",
    ]);
    for line in local.lines() {
        if let Some((short, oid)) = line.split_once('\t')
            && short != branch.trim()
        {
            refs.insert(format!("./{short}"), oid.to_string());
        }
    }
    refs
}

/// git 설정 조합표. 모든 조합은 origin·fork 원격에 main 이 올라가 있고 main 이 `origin/main` 을 추적하는 데서 시작한다
fn push_cases() -> Vec<PushCase> {
    fn case(
        name: &'static str,
        setup: fn(&mut TestRepo),
        target: Option<&'static str>,
        sent: &'static [&'static str],
        ok: bool,
    ) -> PushCase {
        PushCase {
            name,
            setup,
            target,
            sent,
            ok,
        }
    }
    vec![
        case(
            "simple-same",
            |r| {
                push_default(r, "simple");
                published_topic(r);
            },
            Some("origin/feature/정산-수수료"),
            &["origin/feature/정산-수수료"],
            true,
        ),
        // 이름이 다른 업스트림: git 이 거부한다
        case(
            "simple-other-name",
            |r| {
                push_default(r, "simple");
                topic_on_main(r);
            },
            None,
            &[],
            false,
        ),
        // triangular: git 은 같은 이름으로 fork 에 보내지만 `@{push}` 는 정하지 못한다
        case(
            "simple-push-remote",
            |r| {
                push_default(r, "simple");
                r.git_ok(["config", "branch.main.pushRemote", "fork"]);
            },
            None,
            &["fork/main"],
            true,
        ),
        case(
            "simple-push-default-remote",
            |r| {
                push_default(r, "simple");
                r.git_ok(["config", "remote.pushDefault", "fork"]);
            },
            None,
            &["fork/main"],
            true,
        ),
        case(
            "upstream-same",
            |r| {
                push_default(r, "upstream");
                published_topic(r);
            },
            Some("origin/feature/정산-수수료"),
            &["origin/feature/정산-수수료"],
            true,
        ),
        case(
            "upstream-other-name",
            |r| {
                push_default(r, "upstream");
                topic_on_main(r);
            },
            Some("origin/main"),
            &["origin/main"],
            true,
        ),
        // `@{push}` 는 업스트림이라고 답하지만 git push 는 거부한다
        case(
            "upstream-push-remote",
            |r| {
                push_default(r, "upstream");
                r.git_ok(["config", "branch.main.pushRemote", "fork"]);
            },
            None,
            &[],
            false,
        ),
        case(
            "upstream-push-default-remote",
            |r| {
                push_default(r, "upstream");
                topic_on_main(r);
                r.git_ok(["config", "remote.pushDefault", "fork"]);
            },
            None,
            &[],
            false,
        ),
        case(
            "current-same",
            |r| {
                push_default(r, "current");
                published_topic(r);
            },
            Some("origin/feature/정산-수수료"),
            &["origin/feature/정산-수수료"],
            true,
        ),
        case(
            "current-other-name-published",
            |r| {
                push_default(r, "current");
                topic_on_main(r);
                r.git_ok(["push", "-q", "origin", TOPIC]);
            },
            Some("origin/feature/정산-수수료"),
            &["origin/feature/정산-수수료"],
            true,
        ),
        // 원격에 아직 없는 branch: matching 은 보내지 않고 current 는 만든다. `@{push}` 로는 둘을 가를 수 없다
        case(
            "current-other-name-new",
            |r| {
                push_default(r, "current");
                topic_on_main(r);
            },
            None,
            &["origin/feature/정산-수수료"],
            true,
        ),
        case(
            "current-push-remote",
            |r| {
                push_default(r, "current");
                r.git_ok(["config", "branch.main.pushRemote", "fork"]);
            },
            Some("fork/main"),
            &["fork/main"],
            true,
        ),
        // mirror 원격은 다른 ref 도 함께 보내지만 현재 branch 는 보인 곳으로 간다
        case(
            "current-mirror-remote",
            |r| {
                push_default(r, "current");
                r.git_ok(["config", "branch.main.pushRemote", "fork"]);
                r.git_ok(["config", "remote.fork.mirror", "true"]);
            },
            Some("fork/main"),
            &["fork/main"],
            true,
        ),
        case(
            "current-push-default-remote",
            |r| {
                push_default(r, "current");
                r.git_ok(["config", "remote.pushDefault", "fork"]);
            },
            Some("fork/main"),
            &["fork/main"],
            true,
        ),
        case(
            "current-push-default-remote-new",
            |r| {
                push_default(r, "current");
                published_topic(r);
                r.git_ok(["config", "remote.pushDefault", "fork"]);
            },
            None,
            &["fork/feature/정산-수수료"],
            true,
        ),
        case(
            "matching-same",
            |r| {
                push_default(r, "matching");
                published_topic(r);
            },
            Some("origin/feature/정산-수수료"),
            &["origin/feature/정산-수수료"],
            true,
        ),
        case(
            "matching-other-name-published",
            |r| {
                push_default(r, "matching");
                topic_on_main(r);
                r.git_ok(["push", "-q", "origin", TOPIC]);
            },
            Some("origin/feature/정산-수수료"),
            &["origin/feature/정산-수수료"],
            true,
        ),
        // 성공하지만 이 branch 는 보내지 않는다
        case(
            "matching-other-name-new",
            |r| {
                push_default(r, "matching");
                topic_on_main(r);
            },
            None,
            &[],
            true,
        ),
        case(
            "nothing",
            |r| {
                push_default(r, "nothing");
                published_topic(r);
            },
            None,
            &[],
            false,
        ),
        case(
            "refspec-rename-published",
            |r| {
                push_default(r, "simple");
                published_topic(r);
                r.git_ok([
                    "push",
                    "-q",
                    "origin",
                    "HEAD:refs/heads/nwkim/feature/정산-수수료",
                ]);
                r.git_ok([
                    "config",
                    "remote.origin.push",
                    "refs/heads/*:refs/heads/nwkim/*",
                ]);
            },
            Some("origin/nwkim/feature/정산-수수료"),
            &["origin/nwkim/feature/정산-수수료"],
            true,
        ),
        // refspec 이 정한 곳은 원격에 없어도 만든다 (matching 과 헷갈리지 않는다)
        case(
            "refspec-rename-new",
            |r| {
                push_default(r, "matching");
                topic_on_main(r);
                r.git_ok([
                    "config",
                    "remote.origin.push",
                    "refs/heads/*:refs/heads/nwkim/*",
                ]);
            },
            Some("origin/nwkim/feature/정산-수수료"),
            &["origin/nwkim/feature/정산-수수료"],
            true,
        ),
        // Gerrit 꼴: 원격 추적 ref 로 나타낼 수 없는 곳
        case(
            "refspec-gerrit",
            |r| {
                push_default(r, "simple");
                published_topic(r);
                r.git_ok(["config", "remote.origin.push", "refs/heads/*:refs/for/*"]);
            },
            None,
            &["origin:refs/for/feature/정산-수수료"],
            true,
        ),
        case(
            "refspec-not-covering",
            |r| {
                push_default(r, "simple");
                published_topic(r);
                r.git_ok([
                    "config",
                    "remote.origin.push",
                    "refs/heads/main:refs/heads/main",
                ]);
            },
            None,
            &[],
            true,
        ),
        case(
            "refspec-head",
            |r| {
                push_default(r, "simple");
                published_topic(r);
                r.git_ok(["config", "remote.origin.push", "HEAD"]);
            },
            None,
            &["origin/feature/정산-수수료"],
            true,
        ),
        // 한 branch 를 두 곳으로: 첫 곳만 보인다 (보인 곳으로 가는 것은 맞다)
        case(
            "refspec-two",
            |r| {
                push_default(r, "simple");
                r.git_ok([
                    "config",
                    "remote.origin.push",
                    "refs/heads/main:refs/heads/main",
                ]);
                r.git_ok([
                    "config",
                    "--add",
                    "remote.origin.push",
                    "refs/heads/main:refs/heads/copy",
                ]);
            },
            Some("origin/main"),
            &["origin/copy", "origin/main"],
            true,
        ),
        case(
            "local-upstream-simple",
            |r| {
                push_default(r, "simple");
                r.git_ok(["checkout", "-q", "-b", TOPIC, "--track", "main"]);
            },
            None,
            &[],
            false,
        ),
        // 로컬 branch 업스트림: git 은 이 저장소의 main 을 옮긴다. 원격 branch 처럼 보이지 않게 대상을 두지 않는다
        case(
            "local-upstream-upstream",
            |r| {
                push_default(r, "upstream");
                r.git_ok(["checkout", "-q", "-b", TOPIC, "--track", "main"]);
            },
            None,
            &["./main"],
            true,
        ),
        // 이름 없는 원격(주소)으로 보내면 원격 추적 ref 가 없다
        case(
            "url-push-remote",
            |r| {
                push_default(r, "current");
                let url = r.git_ok(["remote", "get-url", "fork"]);
                r.git_ok(["remote", "remove", "fork"]);
                r.git_ok(["config", "branch.main.pushRemote", url.trim()]);
            },
            None,
            &["url/main"],
            true,
        ),
        case(
            "push-url",
            |r| {
                push_default(r, "simple");
                let url = r.add_bare_remote_named("writable");
                r.git_ok(["push", "-q", "writable", "main"]);
                r.git_ok(["remote", "remove", "writable"]);
                r.git_ok([
                    "remote",
                    "set-url",
                    "--push",
                    "origin",
                    &url.to_string_lossy(),
                ]);
            },
            Some("origin/main"),
            &["origin/main"],
            true,
        ),
        // 추적 ref 의 자리가 원격 이름과 다르다: 그대로 줄여 보이면 fork 로 가는 것처럼 보인다
        case(
            "fetch-refspec-elsewhere",
            |r| {
                push_default(r, "simple");
                r.git_ok(["config", "--unset-all", "remote.fork.fetch"]);
                r.git_ok([
                    "config",
                    "remote.origin.fetch",
                    "+refs/heads/*:refs/remotes/fork/*",
                ]);
                r.git_ok(["fetch", "-q", "origin"]);
            },
            None,
            &["origin/main"],
            true,
        ),
        // 추적 ref 의 이름이 원격 branch 이름과 다르다
        case(
            "fetch-refspec-renamed",
            |r| {
                push_default(r, "upstream");
                r.git_ok([
                    "config",
                    "remote.origin.fetch",
                    "+refs/heads/*:refs/remotes/origin/pr/*",
                ]);
                r.git_ok(["fetch", "-q", "origin"]);
            },
            None,
            &["origin/main"],
            true,
        ),
        // 짧은 이름이 겹치는 로컬 branch·tag 가 있어도 업스트림과 대상이 같은 이름으로 보인다
        case(
            "ambiguous-short-name",
            |r| {
                push_default(r, "simple");
                r.branch("origin/main");
                r.tag("origin/main", false);
            },
            Some("origin/main"),
            &["origin/main"],
            true,
        ),
        case(
            "remote-name-with-slash",
            |r| {
                push_default(r, "simple");
                let url = r.git_ok(["remote", "get-url", "fork"]);
                r.git_ok(["remote", "add", "팀/포크", url.trim()]);
                r.checkout_new(TOPIC);
                r.git_ok(["push", "-q", "-u", "팀/포크", TOPIC]);
                r.git_ok(["remote", "remove", "fork"]);
            },
            Some("팀/포크/feature/정산-수수료"),
            &["팀/포크/feature/정산-수수료"],
            true,
        ),
    ]
}

/// 조합 하나의 저장소를 `<root>/<이름>` 에 만든다: 원격 둘에 올린 main 에서 시작해 설정을 바꾸고 보낼 commit 하나를 더한다
fn prepare_push_case(case: &PushCase, root: &std::path::Path) -> TestRepo {
    let mut repo = init_at(&root.join(case.name));
    repo.commit("base");
    repo.add_bare_remote();
    repo.git_ok(["push", "-q", "-u", "origin", "main"]);
    repo.add_bare_remote_named("fork");
    repo.git_ok(["push", "-q", "fork", "main"]);
    (case.setup)(&mut repo);
    repo.commit("보낼 커밋");
    repo
}

/// 요약이 보이는 대상과 실제 일괄 push 가 간 곳을 git 설정 조합마다 견준다. 화면에 `→ 대상` 을 보였으면 push 가 성공했을 때
/// 반드시 그곳으로 가야 하고, 확신할 수 없는 조합은 대상이 비어 있어야 한다
#[tokio::test]
async fn push_target_matches_where_batch_push_goes() {
    let core = core().await;
    let root = std::env::temp_dir().join(format!("mgit-batch-target-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let cases = push_cases();
    // 저장소가 많아 준비만 나눠 돌린다
    let mut repos: Vec<TestRepo> = Vec::new();
    for chunk in cases.chunks(8) {
        std::thread::scope(|scope| {
            let ready: Vec<_> = chunk
                .iter()
                .map(|case| scope.spawn(|| prepare_push_case(case, &root)))
                .collect();
            repos.extend(ready.into_iter().map(|handle| handle.join().unwrap()));
        });
    }
    let (sink, _rx) = collector();
    let opened = core.open_folder(&root, sink).await.unwrap();
    assert_eq!(opened.repos.len(), cases.len());
    let summaries = core.folder_summaries(opened.session, &[]).await.unwrap();
    let summary_of = |name: &str| summaries.iter().find(|s| s.name == name).unwrap();
    let before: Vec<(String, BTreeMap<String, String>)> = repos
        .iter_mut()
        .map(|repo| (head_of(repo), received(repo)))
        .collect();
    let result = core
        .folder_batch(
            opened.session,
            BatchOp::Push {
                new_upstream: Some(NewUpstream::default()),
            },
            &[],
        )
        .await
        .unwrap();
    let mut wrong: Vec<String> = Vec::new();
    for ((case, repo), (head, before)) in cases.iter().zip(repos.iter_mut()).zip(before) {
        let summary = summary_of(case.name);
        assert!(
            summary.ahead.is_some_and(|n| n > 0),
            "{}: {summary:?}",
            case.name
        );
        assert!(summary.upstream.is_some(), "{}: {summary:?}", case.name);
        assert!(!summary.upstream_gone, "{}", case.name);
        let row = result.results.iter().find(|r| r.name == case.name).unwrap();
        let sent: Vec<String> = received(repo)
            .into_iter()
            .filter(|(place, oid)| *oid == head && before.get(place) != Some(oid))
            .map(|(place, _)| place)
            .collect();
        if summary.push_target.as_deref() != case.target {
            wrong.push(format!(
                "{}: 표시 {:?}, 기대 {:?}",
                case.name, summary.push_target, case.target
            ));
        }
        if row.skipped.is_some() || row.ok != case.ok || sent != case.sent {
            wrong.push(format!(
                "{}: 실제 {sent:?} ok={} skipped={:?} ({}), 기대 {:?} ok={}",
                case.name, row.ok, row.skipped, row.message, case.sent, case.ok
            ));
        }
        // 핵심 불변식: 보인 대상은 실제로 받은 곳이다 (git 이 거부했으면 어디에도 가지 않았으니 보이지 않아야 한다)
        if let Some(target) = &summary.push_target
            && !sent.contains(target)
        {
            wrong.push(format!("{}: 보인 대상 {target} 이 받지 않음", case.name));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    // 업스트림과 대상은 같은 규칙으로 줄여, 같은 곳이면 같은 글자다
    for name in ["simple-same", "ambiguous-short-name", "upstream-other-name"] {
        let s = summary_of(name);
        assert_eq!(s.upstream, s.push_target, "{name}");
    }
    let fork = summary_of("current-push-remote");
    assert_eq!(fork.upstream.as_deref(), Some("origin/main"));
    let _ = std::fs::remove_dir_all(&root);
}

/// 보낼 수 없는 저장소의 요약: 사라진 업스트림은 `upstream_gone` 으로 구분되고, unborn branch 는 원격을 읽지 않아 게시할 수
/// 있는 것처럼 보이지 않는다. 일괄 push 도 같은 저장소를 건너뛴다
#[tokio::test]
async fn summary_marks_gone_upstream_and_unborn_branch() {
    let core = core().await;
    let root = std::env::temp_dir().join(format!("mgit-batch-gone-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    // gone: 추적하던 원격 branch 가 지워졌다
    let mut gone = init_at(&root.join("gone"));
    gone.commit("g1");
    gone.add_bare_remote();
    published_topic(&mut gone);
    gone.git_ok(["push", "-q", "origin", "--delete", TOPIC]);
    gone.commit("g2");
    // unborn: 커밋이 없고 업스트림도 없다
    let mut unborn = init_at(&root.join("unborn"));
    unborn.add_bare_remote();
    // unborn-tracking: 빈 저장소를 clone 한 것처럼 업스트림 설정만 있다
    let mut tracking = init_at(&root.join("unborn-tracking"));
    tracking.add_bare_remote();
    tracking.git_ok(["config", "branch.main.remote", "origin"]);
    tracking.git_ok(["config", "branch.main.merge", "refs/heads/main"]);
    // synced: 보낼 것이 없다 (대상을 따로 읽지 않는다)
    let mut synced = init_at(&root.join("synced"));
    synced.commit("s1");
    synced.add_bare_remote();
    synced.git_ok(["push", "-q", "-u", "origin", "main"]);
    // detached: 분리 HEAD
    let mut detached = init_at(&root.join("detached"));
    detached.commit("d1");
    detached.git_ok(["checkout", "-q", "--detach"]);

    let (sink, _rx) = collector();
    let opened = core.open_folder(&root, sink).await.unwrap();
    let summaries = core.folder_summaries(opened.session, &[]).await.unwrap();
    let of = |name: &str| -> &RepoSummary { summaries.iter().find(|s| s.name == name).unwrap() };

    let s = of("gone");
    assert_eq!(s.upstream.as_deref(), Some("origin/feature/정산-수수료"));
    assert!(s.upstream_gone);
    assert_eq!((s.ahead, s.push_target.as_deref()), (Some(0), None));
    let s = of("unborn");
    assert_eq!(s.branch.as_deref(), Some("main"));
    assert_eq!(
        (s.upstream.as_deref(), s.upstream_gone, s.remotes.as_deref()),
        (None, false, None)
    );
    let s = of("unborn-tracking");
    assert_eq!(
        (s.upstream.as_deref(), s.upstream_gone, s.ahead),
        (Some("origin/main"), false, Some(0))
    );
    let s = of("synced");
    assert_eq!(
        (
            s.upstream.as_deref(),
            s.upstream_gone,
            s.push_target.as_deref()
        ),
        (Some("origin/main"), false, None)
    );
    let s = of("detached");
    assert_eq!(
        (
            s.upstream.as_deref(),
            s.upstream_gone,
            s.push_target.as_deref()
        ),
        (None, false, None)
    );

    let r = core
        .folder_batch(
            opened.session,
            BatchOp::Push {
                new_upstream: Some(NewUpstream::default()),
            },
            &[],
        )
        .await
        .unwrap();
    assert_eq!((r.succeeded, r.skipped, r.failed), (0, 5, 0), "{r:?}");
    let _ = std::fs::remove_dir_all(&root);
}

/// 돌린 git 명령의 인자를 적고 진짜 러너로 넘기는 러너
#[derive(Debug)]
struct Recording {
    inner: TokioGitRunner,
    seen: Mutex<Vec<String>>,
}

impl Recording {
    /// 요청 하나의 인자를 적는다
    fn note(&self, req: &GitRequest) {
        self.seen.lock().unwrap().push(req.display_args().join(" "));
    }

    /// 적어 둔 것을 꺼내고 비운다
    fn take(&self) -> Vec<String> {
        std::mem::take(&mut *self.seen.lock().unwrap())
    }
}

impl GitRunner for Recording {
    fn version(&self) -> &GitVersion {
        self.inner.version()
    }

    fn run<'a>(&'a self, req: GitRequest) -> BoxFuture<'a, Result<GitOutput, GitError>> {
        self.note(&req);
        self.inner.run(req)
    }

    fn run_observed<'a>(
        &'a self,
        req: GitRequest,
        sink: Arc<dyn OutputSink>,
    ) -> BoxFuture<'a, Result<GitOutput, GitError>> {
        self.note(&req);
        self.inner.run_observed(req, sink)
    }

    fn stream<'a>(
        &'a self,
        req: GitRequest,
    ) -> BoxFuture<'a, Result<Box<dyn GitStream>, GitError>> {
        self.note(&req);
        self.inner.stream(req)
    }
}

/// 요약은 보낼 commit 이 있는 저장소에서만 명령 하나를 더 돌린다 (`for-each-ref` 한 번)
#[tokio::test]
async fn summary_reads_push_target_with_one_command_only_when_ahead() {
    let recording = Arc::new(Recording {
        inner: TokioGitRunner::new(RunnerConfig::default()).await.unwrap(),
        seen: Mutex::new(Vec::new()),
    });
    let core = core_on(Arc::clone(&recording) as Arc<dyn GitRunner>);
    let root = std::env::temp_dir().join(format!("mgit-batch-cost-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let mut ahead = init_at(&root.join("ahead"));
    ahead.commit("a1");
    ahead.add_bare_remote();
    ahead.git_ok(["push", "-q", "-u", "origin", "main"]);
    ahead.commit("a2");
    let mut synced = init_at(&root.join("synced"));
    synced.commit("s1");
    synced.add_bare_remote();
    synced.git_ok(["push", "-q", "-u", "origin", "main"]);
    let mut local = init_at(&root.join("local"));
    local.commit("l1");
    let mut unborn = init_at(&root.join("unborn"));
    unborn.add_bare_remote();

    let (sink, _rx) = collector();
    let opened = core.open_folder(&root, sink).await.unwrap();
    let mut counts = BTreeMap::new();
    for repo in &opened.repos {
        recording.take();
        let path = std::slice::from_ref(&repo.path);
        core.folder_summaries(opened.session, path).await.unwrap();
        let seen = recording.take();
        let reads = seen.iter().filter(|a| a.contains("for-each-ref")).count();
        let remotes = seen.iter().filter(|a| a.starts_with("remote")).count();
        let name = repo
            .path
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        counts.insert(name, (seen.len(), reads, remotes));
    }
    let base = counts["synced"].0;
    assert_eq!(counts["ahead"], (base + 1, 1, 0), "{counts:?}");
    assert_eq!(
        (counts["synced"].1, counts["synced"].2),
        (0, 0),
        "{counts:?}"
    );
    // 업스트림이 없는 branch 는 예전처럼 원격 이름만 한 번 읽는다
    assert_eq!(counts["local"], (base + 1, 0, 1), "{counts:?}");
    // unborn 은 원격도 읽지 않는다
    assert_eq!(
        (counts["unborn"].1, counts["unborn"].2),
        (0, 0),
        "{counts:?}"
    );
    let _ = std::fs::remove_dir_all(&root);
}

/// simple 이름 불일치에서만 승인한 같은 이름으로 게시하고 원래 원격은 보존한다.
#[tokio::test]
async fn push_replaces_mismatched_upstream_only_after_review() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("admin");
    let mut repo = init_at(&path);
    repo.commit("base");
    let remote = repo.add_bare_remote();
    repo.git_ok(["push", "-u", "origin", "main"]);
    topic_on_main(&mut repo);
    repo.commit("change");
    push_default(&mut repo, "simple");
    let core = core().await;
    let (sink, _rx) = collector();
    let fid = core.open_folder(root.path(), sink).await.unwrap().session;
    let summary = core.folder_summaries(fid, &[]).await.unwrap().remove(0);
    assert_eq!(summary.republish_remote.as_deref(), Some("origin"));
    let op = BatchOp::Push {
        new_upstream: Some(NewUpstream {
            replacements: vec![mgit_core::UpstreamChange {
                path: path.display().to_string(),
                branch: TOPIC.into(),
                upstream: "origin/main".into(),
                remote: "origin".into(),
            }],
            ..Default::default()
        }),
    };
    let before = received(&mut repo);
    push_default(&mut repo, "upstream");
    let result = core
        .folder_batch(fid, op.clone(), std::slice::from_ref(&path))
        .await
        .unwrap();
    assert_eq!(result.skipped, 1);
    assert_eq!(received(&mut repo), before);
    push_default(&mut repo, "simple");
    repo.git_ok(["config", "remote.origin.push", "HEAD:main"]);
    assert!(
        core.folder_summaries(fid, &[]).await.unwrap()[0]
            .republish_remote
            .is_none()
    );
    repo.git_ok(["config", "--unset", "remote.origin.push"]);
    // 원격 쓰기가 거부되면 추적 설정을 바꾸지 않는다.
    repo.git_ok(["config", "remote.origin.pushurl", "missing-repository.git"]);
    let failed = core
        .folder_batch(fid, op.clone(), std::slice::from_ref(&path))
        .await
        .unwrap();
    assert_eq!(failed.failed, 1);
    assert!(failed.results[0].upstream_set.is_none());
    assert_eq!(upstream_ref(&mut repo, TOPIC), "refs/remotes/origin/main");
    repo.git_ok(["config", "--unset", "remote.origin.pushurl"]);
    let result = core
        .folder_batch(fid, op.clone(), std::slice::from_ref(&path))
        .await
        .unwrap();
    assert_eq!(result.succeeded, 1, "{result:?}");
    assert_eq!(
        upstream_ref(&mut repo, TOPIC),
        format!("refs/remotes/origin/{TOPIC}")
    );
    repo.commit("again");
    let result = core
        .folder_batch(fid, BatchOp::Push { new_upstream: None }, &[path])
        .await
        .unwrap();
    assert_eq!(result.succeeded, 1);
    let after = received(&mut repo);
    assert_eq!(after["origin/main"], before["origin/main"]);
    assert_eq!(after[&format!("origin/{TOPIC}")], repo.head().to_hex());

    // 이미 원격에 다른 커밋이 있으면 기존 추적 관계를 유지하고 main 과의 통합도 제안하지 않는다.
    repo.git_ok(["branch", "--set-upstream-to=origin/main"]);
    let other = push_from_clone(&remote, TOPIC, &[("other.txt", "other")]);
    repo.commit("local");
    let result = core.folder_batch(fid, op, &[summary.path]).await.unwrap();
    assert_eq!(result.failed, 1, "{result:?}");
    assert!(result.results[0].push_rejected.is_none());
    assert_eq!(upstream_ref(&mut repo, TOPIC), "refs/remotes/origin/main");
    assert_eq!(received(&mut repo)[&format!("origin/{TOPIC}")], other);
}
