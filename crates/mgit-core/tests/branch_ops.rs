//! 브랜치·태그 작업 (BR-02~06)
#![allow(clippy::unwrap_used)]

mod common;

use common::{collector, core, push_from_clone, wait_finished};
use mgit_core::{
    BranchUpdate, CheckoutTarget, CoreError, CoreEvent, GitHint, RefKind, RemoteCheckoutUpdate,
    is_not_fully_merged,
};
use mgit_testkit::{Scenario, TestRepo, build};

/// `origin` 원격 브랜치 `name` 으로의 checkout 대상 (로컬 이름은 같은 이름)
fn origin(name: &str) -> CheckoutTarget {
    CheckoutTarget::RemoteBranch {
        remote: "origin".into(),
        name: name.into(),
        local: None,
    }
}

/// 지금 HEAD 커밋과 현재 브랜치 이름
fn head_of(repo: &mut TestRepo) -> (String, String) {
    (
        repo.git_ok(["rev-parse", "HEAD"]).trim().to_string(),
        repo.git_ok(["branch", "--show-current"]).trim().to_string(),
    )
}

#[tokio::test]
async fn create_checkout_rename_delete_branch() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(2));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    core.create_branch(opened.session, "feature", None, false)
        .await
        .unwrap();
    let st = core.repo_state(opened.session).unwrap();
    assert!(st.refs.labels.iter().any(|l| l.short_name == "feature"));
    assert_eq!(st.refs.head.branch(), Some("refs/heads/main"));

    core.checkout(
        opened.session,
        CheckoutTarget::Branch("feature".into()),
        false,
    )
    .await
    .unwrap();
    assert_eq!(
        core.repo_state(opened.session).unwrap().refs.head.branch(),
        Some("refs/heads/feature")
    );
    assert_eq!(
        repo.git_ok(["symbolic-ref", "--short", "HEAD"]).trim(),
        "feature"
    );

    core.rename_branch(opened.session, "feature", "renamed")
        .await
        .unwrap();
    assert_eq!(
        core.repo_state(opened.session).unwrap().refs.head.branch(),
        Some("refs/heads/renamed")
    );

    // 커밋을 하나 얹은 뒤 main 으로 돌아가 지우면 병합되지 않아 거부된다
    repo.write_file("x.txt", "x");
    repo.commit("on renamed");
    core.checkout(opened.session, CheckoutTarget::Branch("main".into()), false)
        .await
        .unwrap();
    let err = core
        .delete_branch(opened.session, "renamed", false)
        .await
        .unwrap_err();
    assert!(is_not_fully_merged(&err), "{err:?}");
    core.delete_branch(opened.session, "renamed", true)
        .await
        .unwrap();
    assert!(
        !core
            .repo_state(opened.session)
            .unwrap()
            .refs
            .labels
            .iter()
            .any(|l| l.short_name == "renamed")
    );

    // 새 브랜치를 만들며 전환 + detached 체크아웃
    core.checkout(
        opened.session,
        CheckoutTarget::NewBranch {
            name: "topic".into(),
            start: Some("main".into()),
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(
        repo.git_ok(["symbolic-ref", "--short", "HEAD"]).trim(),
        "topic"
    );
    let head = repo.head();
    core.checkout(opened.session, CheckoutTarget::Commit(head), false)
        .await
        .unwrap();
    assert!(matches!(
        core.repo_state(opened.session).unwrap().refs.head,
        mgit_core::HeadState::Detached { .. }
    ));

    assert!(matches!(
        core.create_branch(opened.session, "-bad", None, false)
            .await,
        Err(CoreError::Invalid(_))
    ));
}

#[tokio::test]
async fn dirty_checkout_fails_with_hint_and_stash_policy_carries_changes() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.prepare_conflict();
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    repo.write_file("conflict.txt", "local edit\n");
    core.refresh(opened.session).await.unwrap();
    let err = core
        .checkout(
            opened.session,
            CheckoutTarget::Branch("other".into()),
            false,
        )
        .await
        .unwrap_err();
    assert!(
        matches!(err.hint(), Some(GitHint::DirtyWorkTree { .. })),
        "{err:?}"
    );

    // stash 후 전환: 전환은 되고 변경은 stash pop 으로 돌아오려다 충돌한다 (같은 파일)
    let res = core
        .checkout(opened.session, CheckoutTarget::Branch("other".into()), true)
        .await;
    assert_eq!(
        core.repo_state(opened.session).unwrap().refs.head.branch(),
        Some("refs/heads/other")
    );
    assert!(res.is_err(), "같은 파일을 고쳤으므로 pop 에서 충돌한다");
    assert!(
        core.repo_state(opened.session)
            .unwrap()
            .status
            .summary()
            .conflicted
            >= 1
    );
}

#[tokio::test]
async fn stash_policy_without_conflict_restores_changes() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(2));
    repo.branch("side");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    repo.write_file("f1.txt", "edited\n");
    core.refresh(opened.session).await.unwrap();
    core.checkout(opened.session, CheckoutTarget::Branch("side".into()), true)
        .await
        .unwrap();
    assert_eq!(repo.read_file("f1.txt"), "edited\n");
    let st = core.repo_state(opened.session).unwrap();
    assert_eq!(st.refs.head.branch(), Some("refs/heads/side"));
    assert_eq!(st.status.summary().unstaged, 1);
    assert!(st.refs.stashes.is_empty(), "pop 된 stash 는 사라진다");
}

#[tokio::test]
async fn remote_branch_checkout_creates_tracking_branch_and_upstream_toggle() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.add_bare_remote();
    repo.git_ok(["push", "-q", "origin", "main:feature"]);
    repo.git_ok(["fetch", "-q", "origin"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    core.checkout(
        opened.session,
        CheckoutTarget::RemoteBranch {
            remote: "origin".into(),
            name: "feature".into(),
            local: None,
        },
        false,
    )
    .await
    .unwrap();
    let st = core.repo_state(opened.session).unwrap();
    let feature = st
        .refs
        .labels
        .iter()
        .find(|l| l.short_name == "feature")
        .unwrap();
    assert_eq!(
        feature.upstream.as_deref(),
        Some("refs/remotes/origin/feature")
    );
    assert_eq!((feature.ahead, feature.behind), (Some(0), Some(0)));
    assert!(feature.is_current);

    core.set_upstream(opened.session, "feature", None)
        .await
        .unwrap();
    let st = core.repo_state(opened.session).unwrap();
    assert!(
        st.refs
            .labels
            .iter()
            .find(|l| l.short_name == "feature")
            .unwrap()
            .upstream
            .is_none()
    );
    core.set_upstream(opened.session, "feature", Some("origin/feature"))
        .await
        .unwrap();
    let st = core.repo_state(opened.session).unwrap();
    assert!(
        st.refs
            .labels
            .iter()
            .find(|l| l.short_name == "feature")
            .unwrap()
            .upstream
            .is_some()
    );

    // 이미 같은 원격을 추적하는 로컬이 있으면 그 브랜치로 전환만 한다
    core.checkout(opened.session, CheckoutTarget::Branch("main".into()), false)
        .await
        .unwrap();
    core.checkout(
        opened.session,
        CheckoutTarget::RemoteBranch {
            remote: "origin".into(),
            name: "feature".into(),
            local: None,
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(
        repo.git_ok(["symbolic-ref", "--short", "HEAD"]).trim(),
        "feature"
    );

    core.delete_remote_branch(opened.session, "origin", "feature")
        .await
        .unwrap();
    assert!(
        !core
            .repo_state(opened.session)
            .unwrap()
            .refs
            .labels
            .iter()
            .any(|l| l.short_name == "origin/feature")
    );
}

/// 원격이 둘이고 둘 다 같은 이름의 브랜치를 가질 때: 로컬이 다른 원격을 추적하면 묻고,
/// 다른 로컬 이름을 주면 그 이름의 추적 브랜치를 만든다 (BR-02)
#[tokio::test]
async fn remote_branch_checkout_with_same_name_on_other_remote() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.add_bare_remote();
    repo.add_bare_remote_named("fork");
    // fork/main 은 첫 커밋, origin/main 은 그 뒤 커밋. 로컬 main 은 origin/main 을 추적한다
    repo.git_ok(["push", "-q", "fork", "main"]);
    repo.write_file("later.txt", "later");
    repo.commit("later");
    repo.git_ok(["push", "-q", "-u", "origin", "main"]);
    repo.git_ok(["fetch", "-q", "--all"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    let head_before = repo.head();
    let fork_main = repo.git_ok(["rev-parse", "fork/main"]);
    assert_ne!(
        fork_main.trim(),
        head_before.to_hex(),
        "두 원격의 main 은 달라야 한다"
    );

    // (a) 로컬 main 이 origin/main 을 추적하므로 fork/main 체크아웃은 git 을 돌리지 않고 거부한다
    let target = CheckoutTarget::RemoteBranch {
        remote: "fork".into(),
        name: "main".into(),
        local: None,
    };
    let err = core
        .checkout(opened.session, target.clone(), false)
        .await
        .unwrap_err();
    match err {
        CoreError::LocalBranchTracksOther {
            local,
            remote,
            name,
            upstream,
        } => {
            assert_eq!(
                (local.as_str(), remote.as_str(), name.as_str()),
                ("main", "fork", "main")
            );
            assert_eq!(upstream.as_deref(), Some("refs/remotes/origin/main"));
        }
        other => panic!("예상 밖 오류: {other:?}"),
    }
    assert_eq!(repo.head(), head_before, "HEAD 는 움직이지 않는다");
    assert_eq!(
        repo.git_ok(["symbolic-ref", "--short", "HEAD"]).trim(),
        "main"
    );

    // (b) 다른 로컬 이름을 주면 그 이름으로 추적 브랜치를 만들며 전환한다
    core.checkout(
        opened.session,
        CheckoutTarget::RemoteBranch {
            remote: "fork".into(),
            name: "main".into(),
            local: Some("fork-main".into()),
        },
        false,
    )
    .await
    .unwrap();
    let st = core.repo_state(opened.session).unwrap();
    assert_eq!(st.refs.head.branch(), Some("refs/heads/fork-main"));
    let label = st
        .refs
        .labels
        .iter()
        .find(|l| l.full_name == "refs/heads/fork-main")
        .unwrap();
    assert_eq!(label.upstream.as_deref(), Some("refs/remotes/fork/main"));
    assert_eq!(repo.head().to_hex(), fork_main.trim());

    // (c) 추적이 맞는 로컬이 이미 있으면 전환만 한다
    core.checkout(opened.session, CheckoutTarget::Branch("main".into()), false)
        .await
        .unwrap();
    core.checkout(
        opened.session,
        CheckoutTarget::RemoteBranch {
            remote: "fork".into(),
            name: "main".into(),
            local: Some("fork-main".into()),
        },
        false,
    )
    .await
    .unwrap();
    assert_eq!(
        repo.git_ok(["symbolic-ref", "--short", "HEAD"]).trim(),
        "fork-main"
    );

    // (d) 같은 이름의 로컬에 업스트림이 없어도, 이미 추적하는 다른 로컬이 있으면 그리로 간다
    core.checkout(opened.session, CheckoutTarget::Branch("main".into()), false)
        .await
        .unwrap();
    core.set_upstream(opened.session, "main", None)
        .await
        .unwrap();
    core.checkout(opened.session, target.clone(), false)
        .await
        .unwrap();
    assert_eq!(
        repo.git_ok(["symbolic-ref", "--short", "HEAD"]).trim(),
        "fork-main"
    );

    // (e) 추적하는 로컬이 없으면 업스트림 없는 로컬은 어느 원격 것인지 알 수 없으므로 거부한다
    core.checkout(opened.session, CheckoutTarget::Branch("main".into()), false)
        .await
        .unwrap();
    core.delete_branch(opened.session, "fork-main", true)
        .await
        .unwrap();
    let err = core
        .checkout(opened.session, target, false)
        .await
        .unwrap_err();
    assert!(
        matches!(
            err,
            CoreError::LocalBranchTracksOther { upstream: None, .. }
        ),
        "{err:?}"
    );
}

/// 주석 태그 메시지의 `#` 로 시작하는 줄이 지워지지 않는다 (`git tag` 의 기본 정리는 편집기가 없어도 주석 줄을 지운다)
#[tokio::test]
async fn annotated_tag_keeps_hash_lines() {
    let mut repo = build(Scenario::Linear(1));
    let core = common::isolated_core(&repo).await;
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let message = "#1 release\n\n# 변경\nnotes";
    core.create_tag(opened.session, "v1", None, Some(message), false)
        .await
        .unwrap();
    assert_eq!(
        repo.git_ok(["for-each-ref", "--format=%(contents)", "refs/tags/v1"])
            .trim_end(),
        message
    );
}

#[tokio::test]
async fn tags_lightweight_and_annotated() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(2));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    core.create_tag(opened.session, "light", None, None, false)
        .await
        .unwrap();
    core.create_tag(
        opened.session,
        "v1",
        Some("HEAD~1"),
        Some("릴리스 1\n\n본문"),
        false,
    )
    .await
    .unwrap();
    let st = core.repo_state(opened.session).unwrap();
    let light = st
        .refs
        .labels
        .iter()
        .find(|l| l.short_name == "light")
        .unwrap();
    assert_eq!(light.kind, RefKind::Tag { annotated: false });
    assert_eq!(light.target, repo.head());
    let v1 = st
        .refs
        .labels
        .iter()
        .find(|l| l.short_name == "v1")
        .unwrap();
    assert_eq!(v1.kind, RefKind::Tag { annotated: true });
    assert_ne!(v1.target, repo.head());
    assert!(repo.git_ok(["tag", "-l", "-n1", "v1"]).contains("릴리스 1"));

    core.delete_local_tags(opened.session, &["light".to_string()])
        .await
        .unwrap();
    assert!(
        !core
            .repo_state(opened.session)
            .unwrap()
            .refs
            .labels
            .iter()
            .any(|l| l.short_name == "light")
    );
}

/// 낡은 추적 브랜치를 지워도 원격의 같은 이름 태그는 건드리지 않는다
#[tokio::test]
async fn delete_remote_branch_never_touches_same_named_tag() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let remote = repo.add_bare_remote();
    let remote_str = remote.to_string_lossy().into_owned();
    repo.git_ok(["push", "-q", "origin", "main"]);
    repo.tag("v1", false);
    repo.git_ok(["push", "-q", "origin", "refs/tags/v1"]);
    let head = repo.head().to_hex();
    // 브랜치는 원격에서 이미 지워졌고 추적 ref 만 남았다
    repo.git_ok(["update-ref", "refs/remotes/origin/v1", &head]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    // 없는 브랜치를 전체 이름으로 지우면 git 은 경고만 낸다. 지켜야 할 것은 태그다
    let _ = core
        .delete_remote_branch(opened.session, "origin", "v1")
        .await;

    assert!(
        repo.git_ok(["ls-remote", "--tags", &remote_str])
            .contains("refs/tags/v1")
    );
}

/// 치울 변경이 없으면 예전 stash 를 꺼내지 않는다
#[tokio::test]
async fn stash_first_without_changes_keeps_older_stash() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.branch("b2");
    repo.write_file("f1.txt", "wip\n");
    repo.stash_push("오래된 작업", false);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    core.checkout(opened.session, CheckoutTarget::Branch("b2".into()), true)
        .await
        .unwrap();

    assert_eq!(
        repo.git_ok(["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
        "b2"
    );
    assert_eq!(repo.git_ok(["stash", "list"]).lines().count(), 1);
    assert!(repo.git_ok(["status", "--porcelain"]).is_empty());
}

/// 이미 그 원격 브랜치를 추적하는 다른 이름의 로컬 브랜치가 있으면 그리로 전환한다
#[tokio::test]
async fn remote_checkout_switches_to_local_branch_already_tracking_it() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.add_bare_remote();
    repo.git_ok(["push", "-q", "origin", "main:feature"]);
    repo.git_ok(["fetch", "-q", "origin"]);
    repo.git_ok(["branch", "--track", "wip", "origin/feature"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    core.checkout(
        opened.session,
        CheckoutTarget::RemoteBranch {
            remote: "origin".into(),
            name: "feature".into(),
            local: None,
        },
        false,
    )
    .await
    .unwrap();

    assert_eq!(
        repo.git_ok(["rev-parse", "--abbrev-ref", "HEAD"]).trim(),
        "wip"
    );
    assert!(
        !repo
            .git(["rev-parse", "--verify", "refs/heads/feature"])
            .status
            .success(),
        "같은 원격을 추적하는 브랜치를 또 만들지 않는다"
    );
}

/// `origin/feature` 라는 로컬 브랜치가 있어도 원격 브랜치를 전체 ref 로 가리켜 모호하지 않다
#[tokio::test]
async fn remote_checkout_is_not_ambiguous_with_local_branch_of_same_short_name() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(2));
    repo.add_bare_remote();
    let remote_tip = repo.head();
    repo.git_ok(["push", "-q", "origin", "main:feature"]);
    repo.git_ok(["fetch", "-q", "origin"]);
    repo.git_ok(["branch", "origin/feature", "HEAD~1"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    core.checkout(
        opened.session,
        CheckoutTarget::RemoteBranch {
            remote: "origin".into(),
            name: "feature".into(),
            local: None,
        },
        false,
    )
    .await
    .unwrap();

    assert_eq!(repo.head(), remote_tip);
    let st = core.repo_state(opened.session).unwrap();
    let feature = st
        .refs
        .labels
        .iter()
        .find(|l| l.full_name == "refs/heads/feature")
        .unwrap();
    assert_eq!(
        feature.upstream.as_deref(),
        Some("refs/remotes/origin/feature")
    );
}

/// 단일 저장소 원격 checkout 도 그 원격 브랜치 ref 하나만 받은 뒤 전환한다 (BR-02, 진행 표시 `fetch`).
/// (a) 로컬 없음: 갓 받은 커밋에서 추적 브랜치를 만든다 (결과 None)
/// (b) 뒤처진 로컬(현재 아님): `branch -f` 로 옮기고(Undo `update <b>`) 전환한다
/// (c) 갈라짐: 옮기지 않고 전환한다
/// (d) 현재 브랜치가 뒤처짐: `merge --ff-only` 로 작업 트리까지 갱신한다. 다시 하면 이미 최신
/// (e) 원격에서 지워짐: fetch 가 실패하고 아무것도 바꾸지 않는다
/// 같은 이름의 로컬이 다른 원격을 추적하면 네트워크를 쓰기 전에 거부한다 (닿지 않는 원격이어도 fetch 오류가 아니다)
#[tokio::test]
async fn remote_checkout_fetches_then_fast_forwards() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let remote = repo.add_bare_remote();
    let url = remote.to_string_lossy().into_owned();
    repo.git_ok(["push", "-q", "-u", "origin", "main"]);
    for b in ["fresh", "behind", "diverged", "cur", "gone"] {
        repo.git_ok(["push", "-q", "origin", &format!("main:{b}")]);
    }
    let old = repo.head().to_hex();
    repo.git_ok(["branch", "-q", "--track", "behind", "origin/behind"]);
    repo.git_ok(["branch", "-q", "--track", "diverged", "origin/diverged"]);
    let diverged_local = repo
        .commit_on_ref("refs/heads/diverged", "local diverged")
        .to_hex();
    repo.git_ok(["branch", "-q", "--track", "cur", "origin/cur"]);
    // 원격만 앞서게 한다: 이 저장소의 추적 ref 는 받기 전까지 old 에 머문다
    let fresh_tip = push_from_clone(&remote, "fresh", &[("fresh.txt", "f")]);
    let behind_tip = push_from_clone(&remote, "behind", &[("b1.txt", "1"), ("b2.txt", "2")]);
    let diverged_tip = push_from_clone(&remote, "diverged", &[("d1.txt", "1"), ("d2.txt", "2")]);
    let cur_tip = push_from_clone(&remote, "cur", &[("cur.txt", "c")]);
    repo.git_ok(["push", "-q", &url, "--delete", "gone"]);
    // 닿지 않는 원격 fork: 판정에서 거부되면 받으러 가지 않는다
    repo.git_ok(["remote", "add", "fork", "/nonexistent/mgit-fork.git"]);
    repo.git_ok(["update-ref", "refs/remotes/fork/behind", &old]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    let id = opened.session;

    // (a) 갓 받은 커밋에서 추적 브랜치를 만든다. 받는 동안 진행 표시(fetch)가 열리고 닫힌다
    let res = core.checkout(id, origin("fresh"), false).await.unwrap();
    assert_eq!(res, None);
    assert_eq!(head_of(&mut repo), (fresh_tip.clone(), "fresh".into()));
    let mut fetch_op = None;
    let mut finished = false;
    while let Ok(e) = rx.try_recv() {
        match e {
            CoreEvent::OperationStarted {
                op_id, kind, label, ..
            } if kind == "fetch" => fetch_op = Some((op_id, label)),
            CoreEvent::OperationFinished { op_id, ok, .. }
                if fetch_op.as_ref().map(|(id, _)| *id) == Some(op_id) =>
            {
                finished = ok;
            }
            _ => {}
        }
    }
    assert_eq!(
        fetch_op.map(|(_, label)| label).as_deref(),
        Some("fetch origin fresh")
    );
    assert!(finished, "진행 표시가 성공으로 닫힌다");

    // (b) 뒤처진 로컬: fast-forward 한 뒤 전환, Undo 에 update behind
    let res = core.checkout(id, origin("behind"), false).await.unwrap();
    assert_eq!(
        res,
        Some(RemoteCheckoutUpdate {
            branch: "behind".into(),
            update: BranchUpdate::Updated {
                from: old.clone(),
                to: behind_tip.clone(),
                commits: 2
            }
        })
    );
    assert_eq!(head_of(&mut repo), (behind_tip.clone(), "behind".into()));
    assert!(repo.path().join("b2.txt").exists());
    let (entries, _) = core.undo_entries(id).unwrap();
    assert!(
        entries.iter().any(|e| e.label == "update behind"),
        "{entries:?}"
    );

    // (c) 갈라짐: 옮기지 않고 전환한다. 비교에 쓴 추적 ref 는 받았다
    let res = core.checkout(id, origin("diverged"), false).await.unwrap();
    assert_eq!(
        res.map(|r| r.update),
        Some(BranchUpdate::Diverged {
            ahead: 1,
            behind: 2
        })
    );
    assert_eq!(
        head_of(&mut repo),
        (diverged_local.clone(), "diverged".into())
    );
    assert_eq!(
        repo.git_ok(["rev-parse", "origin/diverged"]).trim(),
        diverged_tip
    );

    // (d) 현재 브랜치가 뒤처짐: merge --ff-only. 다시 하면 이미 최신
    core.checkout(id, CheckoutTarget::Branch("cur".into()), false)
        .await
        .unwrap();
    let res = core.checkout(id, origin("cur"), false).await.unwrap();
    assert_eq!(
        res.map(|r| r.update),
        Some(BranchUpdate::Updated {
            from: old.clone(),
            to: cur_tip.clone(),
            commits: 1
        })
    );
    assert_eq!(head_of(&mut repo), (cur_tip.clone(), "cur".into()));
    assert!(repo.path().join("cur.txt").exists());
    assert!(repo.git_ok(["status", "--porcelain"]).trim().is_empty());
    let res = core.checkout(id, origin("cur"), false).await.unwrap();
    assert_eq!(res.map(|r| r.update), Some(BranchUpdate::UpToDate));

    // (e) 원격에서 지워진 브랜치: fetch 실패, HEAD·브랜치 그대로
    let before = head_of(&mut repo);
    assert!(core.checkout(id, origin("gone"), false).await.is_err());
    assert_eq!(head_of(&mut repo), before);
    assert!(
        !repo
            .git(["rev-parse", "--verify", "refs/heads/gone"])
            .status
            .success()
    );

    // 판정 거부는 받기 전: 닿지 않는 fork 를 받으려 했다면 fetch 오류였다
    let err = core
        .checkout(
            id,
            CheckoutTarget::RemoteBranch {
                remote: "fork".into(),
                name: "behind".into(),
                local: None,
            },
            false,
        )
        .await
        .unwrap_err();
    assert!(
        matches!(err, CoreError::LocalBranchTracksOther { .. }),
        "{err:?}"
    );
    assert_eq!(head_of(&mut repo), before);
}

/// 이미 그 브랜치이고 뒤처졌는데 커밋하지 않은 변경 때문에 fast-forward 가 거부되면 `DirtyWorkTree` 힌트로 간다
/// (대화상자의 "stash 후 전환" 흐름). stash 후 다시 하면 stash → `merge --ff-only` → pop 으로 받으며 변경을 지킨다
#[tokio::test]
async fn remote_checkout_current_branch_dirty_gives_hint_and_stash_first_updates() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let remote = repo.add_bare_remote();
    repo.write_file("shared.txt", "a\nb\nc\nd\ne\n");
    repo.stage(&["shared.txt"]);
    repo.commit_staged("shared");
    repo.git_ok(["push", "-q", "-u", "origin", "main"]);
    let old = repo.head().to_hex();
    let tip = push_from_clone(&remote, "main", &[("shared.txt", "A\nb\nc\nd\ne\n")]);
    repo.write_file("shared.txt", "a\nb\nc\nd\nE\n");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    let id = opened.session;

    let err = core.checkout(id, origin("main"), false).await.unwrap_err();
    match err.hint() {
        Some(GitHint::DirtyWorkTree { files }) => assert_eq!(files, &["shared.txt"]),
        other => panic!("예상 밖 힌트: {other:?} / {err:?}"),
    }
    assert_eq!(head_of(&mut repo), (old.clone(), "main".into()));
    assert_eq!(repo.read_file("shared.txt"), "a\nb\nc\nd\nE\n");

    let res = core.checkout(id, origin("main"), true).await.unwrap();
    assert_eq!(
        res,
        Some(RemoteCheckoutUpdate {
            branch: "main".into(),
            update: BranchUpdate::Updated {
                from: old,
                to: tip.clone(),
                commits: 1
            }
        })
    );
    assert_eq!(head_of(&mut repo), (tip, "main".into()));
    assert_eq!(repo.read_file("shared.txt"), "A\nb\nc\nd\nE\n");
    assert!(repo.git_ok(["stash", "list"]).trim().is_empty());
}
