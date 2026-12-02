//! merge·rebase·cherry-pick·revert·reset 과 진행 중 작업 제어 (MRG-01~05), commit-graph (AD-03)
#![allow(clippy::unwrap_used)]

mod common;

use common::{collector, core, wait_finished};
use mgit_core::{CheckoutTarget, CoreError, InProgressOp, MergeMode, OpOutcome, ResetMode};
use mgit_testkit::{Scenario, build};

#[tokio::test]
async fn merge_modes_without_conflict() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.checkout_new("topic");
    repo.commit("topic 1");
    repo.checkout("main");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    // ff-only: main 이 topic 으로 전진
    assert_eq!(
        core.merge(opened.session, "topic", MergeMode::FfOnly)
            .await
            .unwrap(),
        OpOutcome::Clean
    );
    assert_eq!(
        repo.git_ok(["rev-parse", "main"]),
        repo.git_ok(["rev-parse", "topic"])
    );

    // no-ff: 머지 커밋이 생긴다
    repo.checkout("topic");
    repo.commit("topic 2");
    repo.checkout("main");
    core.refresh(opened.session).await.unwrap();
    core.merge(opened.session, "topic", MergeMode::NoFf)
        .await
        .unwrap();
    assert_eq!(
        repo.git_ok(["rev-list", "--parents", "-1", "HEAD"])
            .split_whitespace()
            .count(),
        3
    );

    assert_eq!(
        repo.git_ok(["log", "-1", "--format=%s"]).trim(),
        "Merge branch 'topic' into main"
    );

    // squash: 커밋 없이 stage 만
    repo.checkout("topic");
    repo.commit("topic 3");
    repo.checkout("main");
    core.refresh(opened.session).await.unwrap();
    core.merge(opened.session, "topic", MergeMode::Squash)
        .await
        .unwrap();
    let st = core.repo_state(opened.session).unwrap();
    assert!(st.status.summary().staged >= 1);
    assert!(st.op.is_none());
}

#[tokio::test]
async fn merge_conflict_then_resolve_and_continue_or_abort() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.prepare_conflict();
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    assert_eq!(
        core.merge(opened.session, "other", MergeMode::Default)
            .await
            .unwrap(),
        OpOutcome::Conflicts
    );
    let st = core.repo_state(opened.session).unwrap();
    assert!(matches!(st.op, Some(InProgressOp::Merge { .. })));
    assert_eq!(st.status.summary().conflicted, 1);

    // 충돌 파일이 남은 채로 continue 는 거부
    assert!(matches!(
        core.op_continue(opened.session, false).await,
        Err(CoreError::Invalid(_))
    ));
    // 마커가 남은 채로 stage 하면 continue 는 ConflictMarkers
    core.stage(opened.session, &["conflict.txt".into()])
        .await
        .unwrap();
    assert!(matches!(
        core.op_continue(opened.session, false).await,
        Err(CoreError::ConflictMarkers { .. })
    ));
    assert!(
        std::fs::read_to_string(repo.path().join(".git/MERGE_MSG"))
            .unwrap()
            .starts_with("Merge branch 'other' into main")
    );
    // 충돌 해결 중 사용자가 바꾼 메시지는 continue에서 덮어쓰지 않는다.
    std::fs::write(
        repo.path().join(".git/MERGE_MSG"),
        "Merge reviewed change into main\n",
    )
    .unwrap();
    // 해결 후 continue
    repo.write_file("conflict.txt", "line1\nRESOLVED\nline3\n");
    core.stage(opened.session, &["conflict.txt".into()])
        .await
        .unwrap();
    assert_eq!(
        core.op_continue(opened.session, false).await.unwrap(),
        OpOutcome::Clean
    );
    let st = core.repo_state(opened.session).unwrap();
    assert!(st.op.is_none());
    assert_eq!(
        repo.git_ok(["rev-list", "--parents", "-1", "HEAD"])
            .split_whitespace()
            .count(),
        3
    );

    assert_eq!(
        repo.git_ok(["log", "-1", "--format=%s"]).trim(),
        "Merge reviewed change into main"
    );

    // abort 경로
    repo.git_ok(["reset", "-q", "--hard", "HEAD~1"]);
    core.refresh(opened.session).await.unwrap();
    assert_eq!(
        core.merge(opened.session, "other", MergeMode::Default)
            .await
            .unwrap(),
        OpOutcome::Conflicts
    );
    core.op_abort(opened.session).await.unwrap();
    let st = core.repo_state(opened.session).unwrap();
    assert!(st.op.is_none());
    assert!(!st.status.summary().has_changes());
}

#[tokio::test]
async fn rebase_conflict_skip_and_autostash() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.prepare_conflict();
    repo.checkout("other");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    assert_eq!(
        core.rebase(opened.session, "main", false).await.unwrap(),
        OpOutcome::Conflicts
    );
    match core.repo_state(opened.session).unwrap().op {
        Some(InProgressOp::Rebase { step, total, .. }) => assert_eq!((step, total), (1, 1)),
        other => panic!("{other:?}"),
    }
    assert_eq!(
        core.op_skip(opened.session).await.unwrap(),
        OpOutcome::Clean
    );
    let st = core.repo_state(opened.session).unwrap();
    assert!(st.op.is_none());
    assert_eq!(st.refs.head.branch(), Some("refs/heads/other"));
    // 건너뛰었으니 other 는 main 과 같은 커밋
    assert_eq!(
        repo.git_ok(["rev-parse", "other"]),
        repo.git_ok(["rev-parse", "main"])
    );

    // autostash: 더티 상태에서 rebase 해도 변경이 보존된다
    repo.git_ok(["reset", "-q", "--hard", "HEAD~1"]);
    repo.write_file("extra.txt", "keep me\n");
    repo.stage(&["extra.txt"]);
    repo.commit_staged("extra");
    repo.write_file("extra.txt", "dirty\n");
    core.refresh(opened.session).await.unwrap();
    assert_eq!(
        core.rebase(opened.session, "main", true).await.unwrap(),
        OpOutcome::Clean
    );
    assert_eq!(repo.read_file("extra.txt"), "dirty\n");
    assert!(core.repo_state(opened.session).unwrap().op.is_none());
}

#[tokio::test]
async fn cherry_pick_revert_and_reset() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.checkout_new("src");
    repo.write_file("pick.txt", "picked\n");
    repo.stage(&["pick.txt"]);
    let picked = repo.commit_staged("to pick");
    repo.checkout("main");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    assert_eq!(
        core.cherry_pick(opened.session, &[picked]).await.unwrap(),
        OpOutcome::Clean
    );
    assert_eq!(repo.read_file("pick.txt"), "picked\n");
    let after_pick = repo.head();
    assert_eq!(repo.git_ok(["log", "-1", "--format=%s"]).trim(), "to pick");

    assert_eq!(
        core.revert(opened.session, &[after_pick]).await.unwrap(),
        OpOutcome::Clean
    );
    assert!(!repo.path().join("pick.txt").exists());
    assert!(
        repo.git_ok(["log", "-1", "--format=%s"])
            .starts_with("Revert")
    );

    let before = repo.head();
    repo.write_file("f1.txt", "soft\n");
    core.refresh(opened.session).await.unwrap();
    core.reset(opened.session, "HEAD~1", ResetMode::Soft)
        .await
        .unwrap();
    let st = core.repo_state(opened.session).unwrap();
    assert_eq!(st.refs.head.oid(), Some(after_pick));
    assert!(
        st.status.summary().staged >= 1,
        "soft 는 변경을 stage 에 남긴다"
    );

    core.reset(opened.session, &before.to_hex(), ResetMode::Mixed)
        .await
        .unwrap();
    let st = core.repo_state(opened.session).unwrap();
    assert_eq!(st.refs.head.oid(), Some(before));
    assert_eq!(st.status.summary().staged, 0);
    assert_eq!(st.status.summary().unstaged, 1);

    core.reset(opened.session, "HEAD", ResetMode::Hard)
        .await
        .unwrap();
    assert!(
        !core
            .repo_state(opened.session)
            .unwrap()
            .status
            .summary()
            .has_changes()
    );
    assert_eq!(repo.read_file("f1.txt"), "commit 1");

    assert!(matches!(
        core.cherry_pick(opened.session, &[]).await,
        Err(CoreError::Invalid(_))
    ));
    assert!(matches!(
        core.op_abort(opened.session).await,
        Err(CoreError::Invalid(_))
    ));
}

#[tokio::test]
async fn commit_graph_write_creates_file() {
    let core = core().await;
    let repo = build(Scenario::Linear(3));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    assert!(!opened.info.commit_graph.present);
    core.commit_graph_write(opened.session).await.unwrap();
    assert!(mgit_git::cmd::detect_commit_graph(&opened.info.common_dir).present);
}

#[tokio::test]
async fn checkout_branch_used_by_other_worktree_gives_hint() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.add_worktree("wt", Some("side"));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    let err = core
        .checkout(opened.session, CheckoutTarget::Branch("side".into()), false)
        .await
        .unwrap_err();
    match err.hint() {
        Some(mgit_core::GitHint::BranchCheckedOutElsewhere { path }) => {
            assert!(path.ends_with("wt"), "{path}");
        }
        other => panic!("{other:?}: {err}"),
    }
}

/// `main` 의 `conflict.txt` 와 부딪히는 `topic` 커밋(메시지 `message`)을 만들고 `topic` 을 체크아웃해 둔다.
/// `main` 에도 충돌하는 커밋이 하나 있어 `topic` 을 `main` 위로 옮기면 충돌한다
fn topic_conflicting_with_main(message: &str) -> mgit_testkit::TestRepo {
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("conflict.txt", "line1\nline2\nline3\n");
    repo.stage(&["conflict.txt"]);
    repo.commit_staged("base");
    repo.checkout_new("topic");
    repo.write_file("conflict.txt", "line1\nTOPIC\nline3\n");
    repo.stage(&["conflict.txt"]);
    repo.commit_staged(message);
    repo.checkout("main");
    repo.write_file("conflict.txt", "line1\nMAIN\nline3\n");
    repo.stage(&["conflict.txt"]);
    repo.commit_staged("main change");
    repo.checkout("topic");
    // 준비한 커밋이 `#` 줄을 그대로 가졌는지 (아래 검사의 전제)
    assert_eq!(
        repo.git_ok(["log", "-1", "--format=%B"]).trim_end(),
        message
    );
    repo
}

/// 앱에서 시작한 rebase 가 충돌로 멈춘 뒤 계속하면, `#` 로 시작하는 메시지 줄이 지워지지 않는다
#[tokio::test]
async fn app_rebase_continue_keeps_hash_lines() {
    let mut repo = topic_conflicting_with_main("#200 topic change\n\nbody line");
    let core = common::isolated_core(&repo).await;
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    assert_eq!(
        core.rebase(opened.session, "main", false).await.unwrap(),
        OpOutcome::Conflicts
    );
    repo.write_file("conflict.txt", "line1\nRESOLVED\nline3\n");
    core.stage(opened.session, &["conflict.txt".into()])
        .await
        .unwrap();
    assert_eq!(
        core.op_continue(opened.session, false).await.unwrap(),
        OpOutcome::Clean
    );
    assert!(core.repo_state(opened.session).unwrap().op.is_none());
    assert_eq!(
        repo.git_ok(["log", "-1", "--format=%B"]).trim_end(),
        "#200 topic change\n\nbody line"
    );
}

/// 마지막 커밋 메시지에 git 이 남긴 힌트(충돌 목록·앱 주석 문자열)가 없는지 확인하고 메시지를 돌려준다
fn last_message_without_hints(repo: &mut mgit_testkit::TestRepo) -> String {
    let message = repo.git_ok(["log", "-1", "--format=%B"]);
    assert!(!message.contains("Conflicts"), "{message:?}");
    assert!(!message.contains("conflict.txt"), "{message:?}");
    assert!(
        !message.contains(mgit_model::APP_COMMENT_STRING),
        "{message:?}"
    );
    message.trim_end().to_string()
}

/// 앱에서 시작한 cherry-pick 이 충돌로 멈춘 뒤 계속해도 `#` 줄이 남는다 (`--continue` 는 `--cleanup=strip` 으로 커밋한다)
#[tokio::test]
async fn app_cherry_pick_continue_keeps_hash_lines() {
    let mut repo = topic_conflicting_with_main("#200 topic change\n\nbody line");
    let picked = repo.head();
    repo.checkout("main");
    let core = common::isolated_core(&repo).await;
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    assert_eq!(
        core.cherry_pick(opened.session, &[picked]).await.unwrap(),
        OpOutcome::Conflicts
    );
    repo.write_file("conflict.txt", "line1\nRESOLVED\nline3\n");
    core.stage(opened.session, &["conflict.txt".into()])
        .await
        .unwrap();
    assert_eq!(
        core.op_continue(opened.session, false).await.unwrap(),
        OpOutcome::Clean
    );
    assert!(core.repo_state(opened.session).unwrap().op.is_none());
    assert_eq!(
        last_message_without_hints(&mut repo),
        "#200 topic change\n\nbody line"
    );
}

/// 앱에서 시작한 revert·merge 를 충돌 뒤 계속하면 git 의 충돌 힌트가 메시지에 남지 않는다
#[tokio::test]
async fn app_revert_and_merge_continue_drop_conflict_hints() {
    // revert: 되돌릴 커밋 뒤에 같은 줄을 또 고쳐 충돌한다
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("conflict.txt", "line1\nline2\nline3\n");
    repo.stage(&["conflict.txt"]);
    repo.commit_staged("base");
    repo.write_file("conflict.txt", "line1\nFIRST\nline3\n");
    repo.stage(&["conflict.txt"]);
    let reverted = repo.commit_staged("first edit");
    repo.write_file("conflict.txt", "line1\nSECOND\nline3\n");
    repo.stage(&["conflict.txt"]);
    repo.commit_staged("second edit");
    let core = common::isolated_core(&repo).await;
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    assert_eq!(
        core.revert(opened.session, &[reverted]).await.unwrap(),
        OpOutcome::Conflicts
    );
    repo.write_file("conflict.txt", "line1\nRESOLVED\nline3\n");
    core.stage(opened.session, &["conflict.txt".into()])
        .await
        .unwrap();
    assert_eq!(
        core.op_continue(opened.session, false).await.unwrap(),
        OpOutcome::Clean
    );
    let message = last_message_without_hints(&mut repo);
    assert!(message.starts_with("Revert \"first edit\""), "{message:?}");

    // merge
    let mut repo = build(Scenario::Linear(1));
    repo.prepare_conflict();
    let core = common::isolated_core(&repo).await;
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    assert_eq!(
        core.merge(opened.session, "other", MergeMode::Default)
            .await
            .unwrap(),
        OpOutcome::Conflicts
    );
    repo.write_file("conflict.txt", "line1\nRESOLVED\nline3\n");
    core.stage(opened.session, &["conflict.txt".into()])
        .await
        .unwrap();
    assert_eq!(
        core.op_continue(opened.session, false).await.unwrap(),
        OpOutcome::Clean
    );
    assert_eq!(
        last_message_without_hints(&mut repo),
        "Merge branch 'other' into main"
    );
}

/// 앱 밖(터미널)에서 시작한 merge·rebase·cherry-pick 을 앱에서 계속하면 지금과 같다: 저장소의 주석 문자 `#` 로
/// 쓴 힌트가 지워지고 작업이 끝난다 (주입을 켜면 그 힌트가 메시지에 남는다)
#[tokio::test]
async fn externally_started_operations_continue_as_before() {
    for kind in ["merge", "rebase", "cherry-pick"] {
        let mut repo = build(Scenario::Linear(1));
        repo.prepare_conflict();
        match kind {
            "merge" => repo.begin_merge_conflict(),
            "rebase" => repo.begin_rebase_conflict(),
            _ => repo.begin_cherry_pick_conflict(),
        }
        let core = common::isolated_core(&repo).await;
        let (sink, mut rx) = collector();
        let opened = core.open_repo(repo.path(), sink).await.unwrap();
        wait_finished(&mut rx, opened.session).await;
        repo.write_file("conflict.txt", "line1\nRESOLVED\nline3\n");
        core.stage(opened.session, &["conflict.txt".into()])
            .await
            .unwrap();
        assert_eq!(
            core.op_continue(opened.session, false).await.unwrap(),
            OpOutcome::Clean,
            "{kind}"
        );
        assert!(
            core.repo_state(opened.session).unwrap().op.is_none(),
            "{kind}"
        );
        let expected = match kind {
            "merge" => "Merge branch 'other'",
            _ => "other change",
        };
        assert_eq!(last_message_without_hints(&mut repo), expected, "{kind}");
    }

    // 터미널에서 시작한 rebase 는 `#` 로 시작하는 메시지 줄이 지금처럼 지워진다 (알려진 한계, 계획의 후속 항목)
    let mut repo = topic_conflicting_with_main("#200 topic change\n\nbody line");
    assert!(
        !repo.git(["rebase", "main"]).status.success(),
        "충돌이 나야 한다"
    );
    let core = common::isolated_core(&repo).await;
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    repo.write_file("conflict.txt", "line1\nRESOLVED\nline3\n");
    core.stage(opened.session, &["conflict.txt".into()])
        .await
        .unwrap();
    assert_eq!(
        core.op_continue(opened.session, false).await.unwrap(),
        OpOutcome::Clean
    );
    assert_eq!(last_message_without_hints(&mut repo), "body line");
}

/// 저장소에 `core.commentChar` 가 `;`·`auto` 로 있어도 앱 주석 문자열이 이겨 `#` 줄이 남고 힌트는 지워진다
#[tokio::test]
async fn repo_comment_char_does_not_change_app_rebase_continue() {
    for value in [";", "auto"] {
        let mut repo = topic_conflicting_with_main("#200 topic change\n\n; body line");
        repo.git_ok(["config", "core.commentChar", value]);
        let core = common::isolated_core(&repo).await;
        let (sink, mut rx) = collector();
        let opened = core.open_repo(repo.path(), sink).await.unwrap();
        wait_finished(&mut rx, opened.session).await;
        assert_eq!(
            core.rebase(opened.session, "main", false).await.unwrap(),
            OpOutcome::Conflicts,
            "{value}"
        );
        repo.write_file("conflict.txt", "line1\nRESOLVED\nline3\n");
        core.stage(opened.session, &["conflict.txt".into()])
            .await
            .unwrap();
        assert_eq!(
            core.op_continue(opened.session, false).await.unwrap(),
            OpOutcome::Clean,
            "{value}"
        );
        assert_eq!(
            last_message_without_hints(&mut repo),
            "#200 topic change\n\n; body line",
            "{value}"
        );
    }
}

/// 원격 추적 이름은 전체 ref와 짧은 ref 모두 해시 대신 메시지에 남긴다.
#[tokio::test]
async fn remote_merge_messages_keep_branch_names_and_strategy() {
    for strategy in [false, true] {
        let core = core().await;
        let mut repo = build(Scenario::Linear(1));
        repo.checkout_new("feature/PD-2638-outbound-issue-status");
        repo.commit("feature");
        repo.git_ok([
            "update-ref",
            "refs/remotes/origin/feature/PD-2638-outbound-issue-status",
            "HEAD",
        ]);
        repo.checkout("main");
        repo.checkout_new("staging");
        let (sink, mut rx) = collector();
        let opened = core.open_repo(repo.path(), sink).await.unwrap();
        wait_finished(&mut rx, opened.session).await;
        if strategy {
            core.merge_with(
                opened.session,
                "origin/feature/PD-2638-outbound-issue-status",
                MergeMode::NoFf,
                &[],
            )
            .await
            .unwrap();
        } else {
            core.merge(
                opened.session,
                "refs/remotes/origin/feature/PD-2638-outbound-issue-status",
                MergeMode::NoFf,
            )
            .await
            .unwrap();
        }
        assert_eq!(
            repo.git_ok(["log", "-1", "--format=%s"]).trim(),
            "Merge remote-tracking branch 'origin/feature/PD-2638-outbound-issue-status' into staging"
        );
    }
}

/// bisect 중단(`bisect reset`)은 원래 branch 로 돌아가는 checkout 의 `post-checkout` 훅에 `GIT_LITERAL_PATHSPECS` 를
/// 물려주지 않는다 (물려받으면 훅 안의 `git diff -- '*.ts'` 가 조용히 빈 결과가 된다)
#[cfg(unix)]
#[tokio::test]
async fn bisect_reset_hook_does_not_inherit_literal_pathspecs() {
    let mut repo = build(Scenario::Linear(3));
    repo.git_ok(["bisect", "start", "HEAD", "HEAD~2"]);
    let log = common::record_hook_env(&mut repo, "post-checkout");
    let core = common::isolated_core(&repo).await;
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    assert_eq!(
        core.repo_state(opened.session).unwrap().op,
        Some(InProgressOp::Bisect)
    );

    core.op_abort(opened.session).await.unwrap();
    assert_eq!(repo.git_ok(["branch", "--show-current"]).trim(), "main");
    assert_eq!(common::hook_env_lines(&log), ["unset"]);
}
