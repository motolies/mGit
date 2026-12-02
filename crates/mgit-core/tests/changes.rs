//! 스테이징·부분 스테이징·discard 백업·커밋 (CHG-02~06, DIFF-01·02)
#![allow(clippy::unwrap_used)]
// unix 전용 테스트만 쓰는 import·도우미는 다른 OS 빌드에서 쓰이지 않는다
#![cfg_attr(not(unix), allow(unused_imports, unused_variables, dead_code))]

mod common;

use std::path::PathBuf;
use std::time::Duration;

use common::{collector, core, wait_finished, wait_for};
use mgit_core::{
    CommitSpec, CoreError, CoreEvent, DiffChange, DiffOptions, LineKind, LineSelection,
};
use mgit_testkit::{Scenario, TestRepo, build};

#[tokio::test]
async fn stage_unstage_round_trip() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    repo.write_file("a.txt", "a");
    repo.write_file("b.txt", "b");
    repo.write_file("f1.txt", "edited");
    repo.remove_file("f1.txt");
    core.refresh(opened.session).await.unwrap();
    let st = core.repo_state(opened.session).unwrap();
    assert_eq!(st.status.summary().untracked, 2);
    assert_eq!(st.status.summary().unstaged, 1); // 삭제

    core.stage(opened.session, &["a.txt".into(), "f1.txt".into()])
        .await
        .unwrap();
    let st = core.repo_state(opened.session).unwrap();
    let s = st.status.summary();
    assert_eq!((s.staged, s.untracked, s.unstaged), (2, 1, 0));

    core.unstage(opened.session, &["a.txt".into()])
        .await
        .unwrap();
    let s = core.repo_state(opened.session).unwrap().status.summary();
    assert_eq!((s.staged, s.untracked), (1, 2));

    core.stage_all(opened.session).await.unwrap();
    assert_eq!(
        core.repo_state(opened.session)
            .unwrap()
            .status
            .summary()
            .staged,
        3
    );
    core.unstage_all(opened.session).await.unwrap();
    let s = core.repo_state(opened.session).unwrap().status.summary();
    assert_eq!((s.staged, s.untracked, s.unstaged), (0, 2, 1));
}

#[tokio::test]
async fn unstage_works_in_unborn_repo() {
    let core = core().await;
    let mut repo = build(Scenario::Empty);
    repo.write_file("x.txt", "x");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    core.stage(opened.session, &["x.txt".into()]).await.unwrap();
    assert_eq!(
        core.repo_state(opened.session)
            .unwrap()
            .status
            .summary()
            .staged,
        1
    );
    core.unstage(opened.session, &["x.txt".into()])
        .await
        .unwrap();
    let s = core.repo_state(opened.session).unwrap().status.summary();
    assert_eq!((s.staged, s.untracked), (0, 1));
}

#[tokio::test]
async fn work_tree_diff_for_modified_untracked_staged_and_binary() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    repo.write_file("f1.txt", "commit 1\nmore\n");
    repo.write_file("new.txt", "hello\n한글\n");
    std::fs::write(repo.path().join("bin.dat"), [0u8, 1, 2, 3, 0, 255]).unwrap();
    core.refresh(opened.session).await.unwrap();

    let d = core
        .work_tree_diff(opened.session, "f1.txt", false, false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(d.change, DiffChange::Modified);
    assert_eq!(d.path(), "f1.txt");
    assert_eq!(d.hunks.len(), 1);
    let adds: Vec<&str> = d.hunks[0]
        .lines
        .iter()
        .filter(|l| l.kind == LineKind::Add)
        .map(|l| l.text.as_str())
        .collect();
    // 원본은 끝 줄바꿈이 없어 첫 줄도 바뀐 것으로 나온다
    assert!(adds.contains(&"more"), "{adds:?}");
    assert!(d.hunks[0].lines.iter().any(|l| l.kind == LineKind::Del));
    assert!(!d.truncated);

    let u = core
        .work_tree_diff(opened.session, "new.txt", false, false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(u.change, DiffChange::Added);
    assert_eq!(u.old_path, None);
    assert_eq!(u.new_path.as_deref(), Some("new.txt"));
    assert_eq!(u.hunks[0].lines.len(), 2);
    assert_eq!(u.hunks[0].lines[1].text, "한글");

    let b = core
        .work_tree_diff(opened.session, "bin.dat", false, false)
        .await
        .unwrap()
        .unwrap();
    let info = b.binary.unwrap();
    assert_eq!(info.new_size, Some(6));
    assert!(b.hunks.is_empty());

    core.stage(opened.session, &["f1.txt".into()])
        .await
        .unwrap();
    let s = core
        .work_tree_diff(opened.session, "f1.txt", true, false)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(s.hunks.len(), 1);
    assert!(
        core.work_tree_diff(opened.session, "f1.txt", false, false)
            .await
            .unwrap()
            .is_none(),
        "stage 뒤 작업 트리 diff 는 없다"
    );
}

#[tokio::test]
async fn partial_staging_round_trip() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("p.txt", "l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n");
    repo.stage(&["p.txt"]);
    repo.commit_staged("base");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    // 두 군데를 고친다 (서로 멀어 hunk 2개)
    repo.write_file("p.txt", "L1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nL10\n");
    core.refresh(opened.session).await.unwrap();
    let d = core
        .work_tree_diff(opened.session, "p.txt", false, true)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(d.hunks.len(), 2);

    // 첫 hunk 만 stage
    core.stage_lines(
        opened.session,
        "p.txt",
        &[LineSelection {
            hunk: 0,
            lines: vec![],
        }],
        false,
        DiffOptions::default(),
    )
    .await
    .unwrap();
    let staged = repo.git_ok(["diff", "--cached", "--", "p.txt"]);
    assert!(
        staged.contains("+L1\n") && !staged.contains("+L10\n"),
        "{staged}"
    );
    let unstaged = repo.git_ok(["diff", "--", "p.txt"]);
    assert!(
        !unstaged.contains("+L1\n") && unstaged.contains("+L10\n"),
        "{unstaged}"
    );

    // 두 번째 hunk 의 줄만 골라 stage (hunk 1 의 Del·Add 줄 인덱스)
    let d2 = core
        .work_tree_diff(opened.session, "p.txt", false, true)
        .await
        .unwrap()
        .unwrap();
    let change_lines: Vec<u32> = d2.hunks[0]
        .lines
        .iter()
        .enumerate()
        .filter(|(_, l)| l.kind != LineKind::Context)
        .map(|(i, _)| i as u32)
        .collect();
    core.stage_lines(
        opened.session,
        "p.txt",
        &[LineSelection {
            hunk: 0,
            lines: change_lines,
        }],
        false,
        DiffOptions::default(),
    )
    .await
    .unwrap();
    assert!(repo.git_ok(["diff", "--", "p.txt"]).is_empty());
    assert!(
        repo.git_ok(["diff", "--cached", "--", "p.txt"])
            .contains("+L10\n")
    );

    // 첫 hunk 를 unstage → 작업 트리는 그대로, index 에서만 빠진다
    core.stage_lines(
        opened.session,
        "p.txt",
        &[LineSelection {
            hunk: 0,
            lines: vec![],
        }],
        true,
        DiffOptions::default(),
    )
    .await
    .unwrap();
    let staged = repo.git_ok(["diff", "--cached", "--", "p.txt"]);
    assert!(
        !staged.contains("+L1\n") && staged.contains("+L10\n"),
        "{staged}"
    );
    assert_eq!(repo.read_file("p.txt").lines().next(), Some("L1"));
}

#[tokio::test]
async fn partial_stage_of_new_file_and_no_newline() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    repo.write_file("n.txt", "a\nb\nc"); // 끝 줄바꿈 없음
    core.refresh(opened.session).await.unwrap();
    let d = core
        .work_tree_diff(opened.session, "n.txt", false, true)
        .await
        .unwrap()
        .unwrap();
    assert!(d.hunks[0].lines.last().unwrap().no_newline);
    core.stage_lines(
        opened.session,
        "n.txt",
        &[LineSelection {
            hunk: 0,
            lines: vec![],
        }],
        false,
        DiffOptions::default(),
    )
    .await
    .unwrap();
    assert_eq!(
        core.repo_state(opened.session)
            .unwrap()
            .status
            .summary()
            .staged,
        1
    );
    assert_eq!(repo.git_ok(["show", ":n.txt"]), "a\nb\nc");
}

/// `base` 를 커밋한 저장소를 연다. 끝 줄바꿈을 그대로 둔다
async fn repo_with_text(core: &mgit_core::Core, base: &str) -> (TestRepo, mgit_core::SessionId) {
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("f.txt", base);
    repo.stage(&["f.txt"]);
    repo.commit_staged("base");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    (repo, opened.session)
}

/// 고른 줄 번호만 담은 선택 (hunk 0)
fn picked(lines: &[u32]) -> Vec<LineSelection> {
    vec![LineSelection {
        hunk: 0,
        lines: lines.to_vec(),
    }]
}

/// 리뷰 재현: 끝 줄바꿈 없는 `a\nb` 뒤에 `c` 를 더하고 `+c` 만 stage 하면 index 는 `a\nb\nc` 여야 한다
/// (`b` 와 `c` 가 한 줄로 붙으면 안 된다)
#[tokio::test]
async fn partial_stage_after_a_last_line_without_newline_keeps_lines_apart() {
    let core = core().await;
    let (mut repo, session) = repo_with_text(&core, "a\nb").await;
    repo.write_file("f.txt", "a\nb\nc");
    core.refresh(session).await.unwrap();
    let d = core
        .work_tree_diff(session, "f.txt", false, true)
        .await
        .unwrap()
        .unwrap();
    let shape: Vec<(LineKind, &str, bool)> = d.hunks[0]
        .lines
        .iter()
        .map(|l| (l.kind, l.text.as_str(), l.no_newline))
        .collect();
    assert_eq!(
        shape,
        [
            (LineKind::Context, "a", false),
            (LineKind::Del, "b", true),
            (LineKind::Add, "b", false),
            (LineKind::Add, "c", true),
        ]
    );
    core.stage_lines(
        session,
        "f.txt",
        &picked(&[3]),
        false,
        DiffOptions::default(),
    )
    .await
    .unwrap();
    assert_eq!(repo.git_ok(["show", ":f.txt"]), "a\nb\nc");
    assert_eq!(repo.read_file("f.txt"), "a\nb\nc");
}

/// 부분 적용 경로
#[derive(Clone, Copy, Debug)]
enum PartialPath {
    /// HEAD → 작업 트리 diff 를 index 에 정방향으로
    Stage,
    /// HEAD → index diff 를 index 에 역방향으로
    Unstage,
    /// index → 작업 트리 diff 를 작업 트리에 역방향으로
    Discard,
}

/// HEAD `a\nb`(끝 줄바꿈 없음)를 `a\nB\nc`(끝 줄바꿈 없음)로 바꾼 diff 는 ` a`, `-b`(표시), `+B`, `+c`(표시) 다.
/// 줄 고르기마다 실제 `git apply` 결과가 줄 단위 의미(고른 변경만 반영, 끝 줄바꿈 없음은 그 쪽 마지막 줄만)와 같은지 본다
async fn check_no_newline_selections(path: PartialPath, cases: &[(&[u32], &str)]) {
    let core = core().await;
    // 틀린 경우를 모두 모아 한 번에 보여 준다
    let mut wrong = Vec::new();
    for &(lines, expect) in cases {
        let (mut repo, session) = repo_with_text(&core, "a\nb").await;
        repo.write_file("f.txt", "a\nB\nc");
        if matches!(path, PartialPath::Unstage) {
            repo.stage(&["f.txt"]);
        }
        core.refresh(session).await.unwrap();
        let staged = matches!(path, PartialPath::Unstage);
        let d = core
            .work_tree_diff(session, "f.txt", staged, true)
            .await
            .unwrap()
            .unwrap();
        let marks: Vec<bool> = d.hunks[0].lines.iter().map(|l| l.no_newline).collect();
        assert_eq!(marks, [false, true, false, true], "{path:?}");
        let selection = picked(lines);
        let opts = DiffOptions::default();
        let applied = match path {
            PartialPath::Stage | PartialPath::Unstage => {
                let unstage = matches!(path, PartialPath::Unstage);
                core.stage_lines(session, "f.txt", &selection, unstage, opts)
                    .await
                    .map(|()| repo.git_ok(["show", ":f.txt"]))
            }
            PartialPath::Discard => core
                .discard_lines(session, "f.txt", &selection, opts)
                .await
                .map(|_| repo.read_file("f.txt")),
        };
        let got = applied.unwrap_or_else(|e| format!("오류: {e}"));
        if got != expect {
            wrong.push(format!("{lines:?}: {got:?} (기대 {expect:?})"));
        }
    }
    assert!(wrong.is_empty(), "{path:?}\n{}", wrong.join("\n"));
}

/// stage: 고르지 않은 `-b` 는 남고, 그 뒤에 고른 `+` 줄이 오면 `b` 에 줄바꿈이 붙는다
#[tokio::test]
async fn partial_stage_selections_around_a_last_line_without_newline() {
    check_no_newline_selections(
        PartialPath::Stage,
        &[
            (&[3], "a\nb\nc"),
            (&[2], "a\nb\nB\n"),
            (&[2, 3], "a\nb\nB\nc"),
            (&[1], "a\n"),
            (&[1, 2], "a\nB\n"),
            (&[1, 3], "a\nc"),
            (&[1, 2, 3], "a\nB\nc"),
        ],
    )
    .await;
}

/// unstage: 고른 `-b` 를 되살릴 때 그 뒤에 남는 줄이 있으면 `b` 에 줄바꿈이 붙는다
#[tokio::test]
async fn partial_unstage_selections_around_a_last_line_without_newline() {
    check_no_newline_selections(PartialPath::Unstage, REVERSE_NO_NEWLINE_CASES).await;
}

/// discard 도 unstage 와 같은 역방향 규칙을 따른다
#[tokio::test]
async fn partial_discard_selections_around_a_last_line_without_newline() {
    check_no_newline_selections(PartialPath::Discard, REVERSE_NO_NEWLINE_CASES).await;
}

/// 역방향(unstage·discard) 줄 고르기와 `a\nB\nc` 에 적용한 결과
const REVERSE_NO_NEWLINE_CASES: &[(&[u32], &str)] = &[
    (&[1], "a\nb\nB\nc"),
    (&[2], "a\nc"),
    (&[3], "a\nB\n"),
    (&[1, 2], "a\nb\nc"),
    (&[1, 3], "a\nb\nB\n"),
    (&[2, 3], "a\n"),
    (&[1, 2, 3], "a\nb"),
];

#[tokio::test]
async fn discard_backs_up_and_restores() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    repo.write_file("f1.txt", "precious edit\n");
    repo.write_file("junk.txt", "untracked junk\n");
    core.refresh(opened.session).await.unwrap();
    let ids = core
        .discard(opened.session, &["f1.txt".into(), "junk.txt".into()])
        .await
        .unwrap();
    assert_eq!(ids.len(), 2);
    assert_eq!(repo.read_file("f1.txt"), "commit 1");
    assert!(!repo.path().join("junk.txt").exists());
    assert!(
        !core
            .repo_state(opened.session)
            .unwrap()
            .status
            .summary()
            .has_changes()
    );

    let backups = core.backups(opened.session, 10).unwrap();
    assert_eq!(backups.len(), 2);
    let junk = backups.iter().find(|b| b.rel_path == "junk.txt").unwrap();
    assert_eq!(
        std::fs::read_to_string(&junk.blob_path).unwrap(),
        "untracked junk\n"
    );
    core.restore_backup(opened.session, junk.id).await.unwrap();
    assert_eq!(repo.read_file("junk.txt"), "untracked junk\n");
    assert_eq!(
        core.repo_state(opened.session)
            .unwrap()
            .status
            .summary()
            .untracked,
        1
    );

    assert!(matches!(
        core.discard(opened.session, &["../escape".into()]).await,
        Err(CoreError::Invalid(_))
    ));
}

#[tokio::test]
async fn discard_lines_reverts_only_selected_hunk() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("p.txt", "l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\n");
    repo.stage(&["p.txt"]);
    repo.commit_staged("base");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    repo.write_file("p.txt", "L1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nL10\n");
    core.refresh(opened.session).await.unwrap();
    let id = core
        .discard_lines(
            opened.session,
            "p.txt",
            &[LineSelection {
                hunk: 0,
                lines: vec![],
            }],
            DiffOptions::default(),
        )
        .await
        .unwrap();
    assert!(id.is_some());
    assert_eq!(
        repo.read_file("p.txt"),
        "l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nL10\n"
    );
}

#[tokio::test]
async fn commit_amend_hooks_and_markers() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    repo.write_file("c.txt", "c");
    core.stage(opened.session, &["c.txt".into()]).await.unwrap();
    let head = core
        .commit(
            opened.session,
            CommitSpec {
                sign: None,
                message: "요약\n\n본문 줄".into(),
                ..CommitSpec::default()
            },
            None,
        )
        .await
        .unwrap();
    assert_eq!(repo.head(), head);
    assert_eq!(repo.git_ok(["log", "-1", "--format=%s"]).trim(), "요약");
    assert_eq!(
        core.last_commit_message(opened.session).await.unwrap(),
        "요약\n\n본문 줄"
    );

    let amended = core
        .commit(
            opened.session,
            CommitSpec {
                sign: None,
                message: "고친 요약".into(),
                amend: true,
                ..CommitSpec::default()
            },
            None,
        )
        .await
        .unwrap();
    assert_ne!(amended, head);
    assert_eq!(repo.git_ok(["rev-list", "--count", "HEAD"]).trim(), "2");
    assert_eq!(
        repo.git_ok(["log", "-1", "--format=%s"]).trim(),
        "고친 요약"
    );

    // 실패하는 pre-commit hook: 출력이 스트리밍되고 커밋은 거부된다
    repo.install_hook(
        "pre-commit",
        "#!/bin/sh\necho 'hook says 안녕' >&2\necho stdout-line\nexit 1\n",
    );
    repo.write_file("d.txt", "d");
    core.stage(opened.session, &["d.txt".into()]).await.unwrap();
    let op = core
        .begin_operation(opened.session, "commit", "commit")
        .unwrap();
    let op_id = op.id;
    let err = core
        .commit(
            opened.session,
            CommitSpec {
                sign: None,
                message: "hook test".into(),
                ..CommitSpec::default()
            },
            Some(op),
        )
        .await
        .unwrap_err();
    assert!(
        matches!(
            err,
            CoreError::CommandFailed {
                status: Some(1),
                ..
            }
        ),
        "{err:?}"
    );
    let events = wait_for(
        &mut rx,
        Duration::from_secs(10),
        |e| matches!(e, CoreEvent::OperationFinished { op_id: id, ok: false, .. } if *id == op_id),
    )
    .await;
    let outputs: Vec<(bool, String)> = events
        .iter()
        .filter_map(|e| match e {
            CoreEvent::OperationOutput {
                op_id: id,
                stderr,
                text,
                ..
            } if *id == op_id => Some((*stderr, text.clone())),
            _ => None,
        })
        .collect();
    assert!(
        outputs.contains(&(true, "hook says 안녕".to_string())),
        "{outputs:?}"
    );
    // git 은 hook 의 stdout 을 stderr 로 돌린다
    assert!(
        outputs.contains(&(true, "stdout-line".to_string())),
        "{outputs:?}"
    );

    // --no-verify 로 건너뛴다
    core.commit(
        opened.session,
        CommitSpec {
            sign: None,
            message: "skip hook".into(),
            no_verify: true,
            ..CommitSpec::default()
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(repo.git_ok(["rev-list", "--count", "HEAD"]).trim(), "3");

    // 충돌 마커가 남은 파일은 커밋을 막는다
    repo.write_file(
        "m.txt",
        "<<<<<<< HEAD\nours\n=======\ntheirs\n>>>>>>> other\n",
    );
    core.stage(opened.session, &["m.txt".into()]).await.unwrap();
    let markers = core.verify_staged(opened.session).await.unwrap();
    assert_eq!(markers.len(), 2, "`=======` 은 세지 않는다");
    assert_eq!(markers[0].path, "m.txt");
    let err = core
        .commit(
            opened.session,
            CommitSpec {
                sign: None,
                message: "bad".into(),
                no_verify: true,
                ..CommitSpec::default()
            },
            None,
        )
        .await
        .unwrap_err();
    assert!(
        matches!(err, CoreError::ConflictMarkers { ref files } if files == &["m.txt".to_string()]),
        "{err:?}"
    );
}

/// 0..30 줄 번호 파일
fn numbered() -> Vec<String> {
    (0..30).map(|i| format!("line{i}")).collect()
}

/// 줄 목록을 파일 내용으로
fn joined(lines: &[String]) -> String {
    let mut text = lines.join("\n");
    text.push('\n');
    text
}

/// 같은 블록이 `n` 번 반복되는 파일
fn blocks(n: usize) -> Vec<String> {
    (0..n)
        .flat_map(|_| ["block", "  alpha", "  beta", "  gamma", "end", ""])
        .map(str::to_string)
        .collect()
}

/// `lines` 를 커밋한 저장소를 연다
async fn repo_with(core: &mgit_core::Core, lines: &[String]) -> (TestRepo, mgit_core::SessionId) {
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("f.txt", &joined(lines));
    repo.stage(&["f.txt"]);
    repo.commit_staged("base");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    (repo, opened.session)
}

/// hunk 하나 전체를 고른다
fn whole(hunk: u32) -> Vec<LineSelection> {
    vec![LineSelection {
        hunk,
        lines: vec![],
    }]
}

/// 공백 무시 화면의 hunk 번호는 기본 diff 와 다르다. 화면과 같은 옵션으로 패치를 만들어야 한다
#[tokio::test]
async fn stage_lines_uses_the_options_of_the_view() {
    let core = core().await;
    let mut lines = numbered();
    let (mut repo, session) = repo_with(&core, &lines).await;
    lines[2] = "  line2".into();
    lines[20] = "line20-CHANGED".into();
    repo.write_file("f.txt", &joined(&lines));
    core.refresh(session).await.unwrap();
    let opts = DiffOptions {
        ignore_whitespace: true,
        context: 3,
    };
    let shown = core
        .work_tree_diff_opts(session, "f.txt", false, true, opts)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(shown.hunks.len(), 1, "화면에는 내용 변경만 보인다");
    core.stage_lines(session, "f.txt", &whole(0), false, opts)
        .await
        .unwrap();
    let staged = repo.git_ok(["diff", "--cached", "--", "f.txt"]);
    assert!(staged.contains("+line20-CHANGED"), "{staged}");
    assert!(!staged.contains("+  line2"), "{staged}");
}

#[tokio::test]
async fn discard_lines_uses_the_options_of_the_view() {
    let core = core().await;
    let mut lines = numbered();
    let (mut repo, session) = repo_with(&core, &lines).await;
    lines[2] = "  line2".into();
    lines[20] = "line20-CHANGED".into();
    repo.write_file("f.txt", &joined(&lines));
    core.refresh(session).await.unwrap();
    let opts = DiffOptions {
        ignore_whitespace: true,
        context: 3,
    };
    core.discard_lines(session, "f.txt", &whole(0), opts)
        .await
        .unwrap();
    lines[20] = "line20".into();
    assert_eq!(
        repo.read_file("f.txt"),
        joined(&lines),
        "화면의 변경만 버린다"
    );
}

/// 공백 무시 화면의 문맥 줄은 대상과 공백이 달라도 정방향 적용이 되어야 한다
#[tokio::test]
async fn stage_lines_with_ignored_whitespace_in_context_lines() {
    let core = core().await;
    let mut lines = numbered();
    let (mut repo, session) = repo_with(&core, &lines).await;
    lines[19] = "  line19".into();
    lines[20] = "line20-CHANGED".into();
    repo.write_file("f.txt", &joined(&lines));
    core.refresh(session).await.unwrap();
    let opts = DiffOptions {
        ignore_whitespace: true,
        context: 3,
    };
    core.stage_lines(session, "f.txt", &whole(0), false, opts)
        .await
        .unwrap();
    let staged = repo.git_ok(["diff", "--cached", "--", "f.txt"]);
    assert!(staged.contains("+line20-CHANGED"), "{staged}");
    assert!(
        !staged.contains("+  line19"),
        "공백 변경은 남는다: {staged}"
    );
}

/// 공백 무시 화면(`-w`, 문맥 3)
const WS: DiffOptions = DiffOptions {
    ignore_whitespace: true,
    context: 3,
};

/// 공백 무시 화면의 diff 하나: 옛 쪽 → 대상 쪽과 화면 줄 모양 (종류, 내용, 끝 줄바꿈 없음 표시).
/// `-w` 는 `b` 와 `b\n` 을 같은 줄로 보아 문맥 줄로 내고, 문맥 줄은 새 쪽에서 나오므로 표시도 새 쪽 기준이다
struct WsDiff {
    old: &'static str,
    new: &'static str,
    shape: &'static [(LineKind, &'static str, bool)],
}

/// 부록 A·B 의 공백 무시 diff (가~마, 바, 사, 표시 둘)
mod ws {
    use super::WsDiff;
    use mgit_core::LineKind::{Add, Context as Ctx, Del};

    pub const GA: WsDiff = WsDiff {
        old: "a\nb",
        new: "a\nb\nc",
        shape: &[(Ctx, "a", false), (Ctx, "b", false), (Add, "c", true)],
    };
    pub const NA: WsDiff = WsDiff {
        old: "x\na\nb",
        new: "X\na\nb\n",
        shape: &[
            (Del, "x", false),
            (Add, "X", false),
            (Ctx, "a", false),
            (Ctx, "b", false),
        ],
    };
    pub const DA: WsDiff = WsDiff {
        old: "x\na\nb\n",
        new: "X\na\nb",
        shape: &[
            (Del, "x", false),
            (Add, "X", false),
            (Ctx, "a", false),
            (Ctx, "b", true),
        ],
    };
    pub const RA: WsDiff = WsDiff {
        old: "a\nb\nc\n",
        new: "a\nb",
        shape: &[(Ctx, "a", false), (Ctx, "b", true), (Del, "c", false)],
    };
    pub const MA: WsDiff = WsDiff {
        old: "a\nb",
        new: "a\nb\nc\n",
        shape: &[(Ctx, "a", false), (Ctx, "b", false), (Add, "c", false)],
    };
    pub const BA: WsDiff = WsDiff {
        old: "x\na\nb",
        new: "X\na\nb\nc",
        shape: &[
            (Del, "x", false),
            (Add, "X", false),
            (Ctx, "a", false),
            (Ctx, "b", false),
            (Add, "c", true),
        ],
    };
    pub const SA: WsDiff = WsDiff {
        old: "x\na\nb\nc\n",
        new: "X\na\nb",
        shape: &[
            (Del, "x", false),
            (Add, "X", false),
            (Ctx, "a", false),
            (Ctx, "b", true),
            (Del, "c", false),
        ],
    };
    pub const TWO: WsDiff = WsDiff {
        old: "a\nb\nc",
        new: "a\nb",
        shape: &[(Ctx, "a", false), (Ctx, "b", true), (Del, "c", true)],
    };
}

/// 공백 무시 사례 하나: diff, (stage 일 때만) index 와 다른 HEAD, (고른 줄 — 비면 hunk 전체, 기대 결과)
struct WsCase {
    diff: &'static WsDiff,
    head: Option<&'static str>,
    picks: &'static [(&'static [u32], &'static str)],
}

/// HEAD 가 옛 쪽과 같은 사례
const fn ws_case(
    diff: &'static WsDiff,
    picks: &'static [(&'static [u32], &'static str)],
) -> WsCase {
    WsCase {
        diff,
        head: None,
        picks,
    }
}

/// 공백 무시 화면(문맥 3)의 사례들을 `path` 로 적용해 본다 (`check_ws_cases_with`)
async fn check_ws_cases(path: PartialPath, cases: &[WsCase]) {
    check_ws_cases_with(path, WS, cases).await;
}

/// 화면 옵션 `opts` 의 사례들을 `path` 로 적용해 본다. stage 는 index(옛)→작업 트리(대상) 를 index 에, unstage 는
/// HEAD(옛)→index(대상) 를 index 에, discard 는 index(옛)→작업 트리(대상) 를 작업 트리에 적용한다. 첫 단언은 화면
/// diff 의 줄 모양이고(추론한 모양이 다르면 거기서 드러난다), 적용 결과는 틀린 것을 모두 모아 한 번에 보여 준다
async fn check_ws_cases_with(path: PartialPath, opts: DiffOptions, cases: &[WsCase]) {
    let core = core().await;
    let mut wrong = Vec::new();
    for case in cases {
        let d = case.diff;
        for &(lines, expect) in case.picks {
            let base = match path {
                PartialPath::Stage => case.head.unwrap_or(d.old),
                _ => d.old,
            };
            let (mut repo, session) = repo_with_text(&core, base).await;
            match path {
                PartialPath::Stage => {
                    if case.head.is_some() {
                        repo.write_file("f.txt", d.old);
                        repo.stage(&["f.txt"]);
                    }
                    repo.write_file("f.txt", d.new);
                }
                PartialPath::Unstage => {
                    repo.write_file("f.txt", d.new);
                    repo.stage(&["f.txt"]);
                }
                PartialPath::Discard => repo.write_file("f.txt", d.new),
            }
            core.refresh(session).await.unwrap();
            let staged = matches!(path, PartialPath::Unstage);
            let diff = core
                .work_tree_diff_opts(session, "f.txt", staged, true, opts)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(diff.hunks.len(), 1, "{path:?} {:?} → {:?}", d.old, d.new);
            let shape: Vec<(LineKind, &str, bool)> = diff.hunks[0]
                .lines
                .iter()
                .map(|l| (l.kind, l.text.as_str(), l.no_newline))
                .collect();
            assert_eq!(shape, d.shape, "{path:?} {:?} → {:?}", d.old, d.new);
            let selection = picked(lines);
            let applied = match path {
                PartialPath::Stage | PartialPath::Unstage => core
                    .stage_lines(session, "f.txt", &selection, staged, opts)
                    .await
                    .map(|()| repo.git_ok(["show", ":f.txt"])),
                PartialPath::Discard => core
                    .discard_lines(session, "f.txt", &selection, opts)
                    .await
                    .map(|_| repo.read_file("f.txt")),
            };
            let got = applied.unwrap_or_else(|e| format!("오류: {e}"));
            if got != expect {
                wrong.push(format!(
                    "{:?} → {:?} {lines:?}: {got:?} (기대 {expect:?})",
                    d.old, d.new
                ));
            }
        }
    }
    assert!(wrong.is_empty(), "{path:?}\n{}", wrong.join("\n"));
}

/// 공백 무시 화면에서 stage 하면 보이는 변경만 index 에 들어가고, 끝 줄바꿈만 다른 차이는 index 에 그대로 남는다
/// (나·다 는 결과 index 가 작업 트리와 끝 줄바꿈만 다르다). 문맥 줄의 끝 줄바꿈 표시를 index 에 맞춰야 한다
#[tokio::test]
async fn ws_stage_keeps_the_end_of_file_newline_of_the_index() {
    check_ws_cases(
        PartialPath::Stage,
        &[
            ws_case(&ws::GA, &[(&[], "a\nb\nc")]),
            ws_case(&ws::NA, &[(&[], "X\na\nb")]),
            ws_case(&ws::DA, &[(&[], "X\na\nb\n")]),
            ws_case(&ws::RA, &[(&[], "a\nb\n")]),
            ws_case(&ws::MA, &[(&[], "a\nb\nc\n")]),
            ws_case(&ws::TWO, &[(&[], "a\nb\n")]),
        ],
    )
    .await;
}

/// 공백 무시 화면의 줄 고르기(stage): 고른 변경만 들어가고 index 의 끝 줄바꿈은 그대로다
#[tokio::test]
async fn ws_stage_line_selections_keep_the_end_of_file_newline_of_the_index() {
    check_ws_cases(
        PartialPath::Stage,
        &[
            ws_case(
                &ws::BA,
                &[
                    (&[0, 1], "X\na\nb"),
                    (&[4], "x\na\nb\nc"),
                    (&[0], "a\nb"),
                    (&[1], "x\nX\na\nb"),
                    (&[], "X\na\nb\nc"),
                ],
            ),
            ws_case(
                &ws::SA,
                &[
                    (&[0, 1], "X\na\nb\nc\n"),
                    (&[4], "x\na\nb\n"),
                    (&[], "X\na\nb\n"),
                ],
            ),
        ],
    )
    .await;
}

/// 문맥 줄 표시는 HEAD 가 아니라 패치를 적용할 index 에 맞춘다 (HEAD `a\nb\n`, index `a\nb`)
#[tokio::test]
async fn ws_stage_aligns_markers_with_the_index_not_head() {
    check_ws_cases(
        PartialPath::Stage,
        &[WsCase {
            diff: &ws::MA,
            head: Some("a\nb\n"),
            picks: &[(&[], "a\nb\nc\n")],
        }],
    )
    .await;
}

/// unstage 는 문맥 줄이 적용 대상(index) 쪽에서 나와 표시가 이미 맞는다 (회귀 고정, 라' 는 역방향 문맥 쪼개기)
#[tokio::test]
async fn ws_unstage_keeps_the_end_of_file_newline_of_the_index() {
    check_ws_cases(PartialPath::Unstage, WS_REVERSE_CASES).await;
}

/// discard 도 문맥 줄이 적용 대상(작업 트리) 쪽에서 나와 표시가 이미 맞는다 (회귀 고정)
#[tokio::test]
async fn ws_discard_keeps_the_end_of_file_newline_of_the_work_tree() {
    check_ws_cases(PartialPath::Discard, WS_REVERSE_CASES).await;
}

/// 역방향(unstage·discard) 공백 무시 사례와 대상에 적용한 결과
const WS_REVERSE_CASES: &[WsCase] = &[
    ws_case(&ws::GA, &[(&[], "a\nb\n")]),
    ws_case(&ws::NA, &[(&[], "x\na\nb\n")]),
    ws_case(&ws::DA, &[(&[], "x\na\nb")]),
    ws_case(&ws::RA, &[(&[], "a\nb\nc\n")]),
    ws_case(&ws::MA, &[(&[], "a\nb\n")]),
    ws_case(
        &ws::BA,
        &[
            (&[0, 1], "x\na\nb\nc"),
            (&[4], "X\na\nb\n"),
            (&[], "x\na\nb\n"),
        ],
    ),
    ws_case(
        &ws::SA,
        &[
            (&[0, 1], "x\na\nb"),
            (&[4], "X\na\nb\nc\n"),
            (&[], "x\na\nb\nc\n"),
        ],
    ),
    ws_case(&ws::TWO, &[(&[], "a\nb\nc")]),
];

/// 공백 무시 + 문맥 0줄 화면
const WS0: DiffOptions = DiffOptions {
    ignore_whitespace: true,
    context: 0,
};

/// 문맥 0줄 화면에서 대상의 줄바꿈 없는 마지막 줄 바로 뒤에 넣기만 하는 hunk (`-w` 라 `b` 와 `b\n` 은 같은 줄이다)
mod ws0 {
    use super::WsDiff;
    use mgit_core::LineKind::{Add, Del};

    /// stage 대상(index, 옛 쪽) `a\nb` 뒤에 `c` 하나
    pub const ADD: WsDiff = WsDiff {
        old: "a\nb",
        new: "a\nb\nc",
        shape: &[(Add, "c", true)],
    };
    /// stage 대상 `a\nb` 뒤에 `c`·`d` 둘
    pub const ADD2: WsDiff = WsDiff {
        old: "a\nb",
        new: "a\nb\nc\nd",
        shape: &[(Add, "c", false), (Add, "d", true)],
    };
    /// unstage·줄 되돌리기 대상(새 쪽) `a\nb` 에 되살릴 `c` 하나
    pub const DEL: WsDiff = WsDiff {
        old: "a\nb\nc\n",
        new: "a\nb",
        shape: &[(Del, "c", false)],
    };
    /// unstage·줄 되돌리기 대상 `a\nb` 에 되살릴 `c`·`d` 둘
    pub const DEL2: WsDiff = WsDiff {
        old: "a\nb\nc\nd\n",
        new: "a\nb",
        shape: &[(Del, "c", false), (Del, "d", false)],
    };
}

/// 공백 무시 + 문맥 0줄 stage: index 의 줄바꿈 없는 마지막 줄 뒤에 넣는 줄이 그 줄에 붙지 않는다. 하나만 고르면 고른
/// 줄만 들어간다 (고르지 않은 줄 앞의 줄은 작업 트리처럼 줄바꿈을 갖는다)
#[tokio::test]
async fn ws_zero_context_stage_does_not_join_lines_after_an_open_end() {
    check_ws_cases_with(
        PartialPath::Stage,
        WS0,
        &[
            ws_case(&ws0::ADD, &[(&[], "a\nb\nc")]),
            ws_case(
                &ws0::ADD2,
                &[(&[0], "a\nb\nc\n"), (&[1], "a\nb\nd"), (&[], "a\nb\nc\nd")],
            ),
        ],
    )
    .await;
}

/// 공백 무시 + 문맥 0줄 unstage: 되살린 줄이 index 의 줄바꿈 없는 마지막 줄에 붙지 않는다
#[tokio::test]
async fn ws_zero_context_unstage_does_not_join_lines_after_an_open_end() {
    check_ws_cases_with(PartialPath::Unstage, WS0, WS0_REVERSE_CASES).await;
}

/// 공백 무시 + 문맥 0줄 줄 되돌리기: 되살린 줄이 작업 트리의 줄바꿈 없는 마지막 줄에 붙지 않는다
#[tokio::test]
async fn ws_zero_context_discard_does_not_join_lines_after_an_open_end() {
    check_ws_cases_with(PartialPath::Discard, WS0, WS0_REVERSE_CASES).await;
}

/// 문맥 0줄 화면에서 앞에 다른 hunk 가 있어도 기준 줄은 끝 hunk 에만 붙고, 줄 선택 번호도 그 hunk 만 밀린다
#[tokio::test]
async fn ws_zero_context_anchor_touches_only_the_end_hunk() {
    let core = core().await;
    let sel = |list: &[(u32, &[u32])]| -> Vec<LineSelection> {
        list.iter()
            .map(|&(hunk, lines)| LineSelection {
                hunk,
                lines: lines.to_vec(),
            })
            .collect()
    };
    // (unstage, 옛 쪽, 대상 쪽, 고른 줄, 기대 index). hunk 0 은 `-x` `+X`, hunk 1 은 끝에 넣거나 되살리는 `c`
    let cases = [
        (
            false,
            "x\na\nb",
            "X\na\nb\nc",
            sel(&[(1, &[0])]),
            "x\na\nb\nc",
        ),
        (
            false,
            "x\na\nb",
            "X\na\nb\nc",
            sel(&[(0, &[0, 1]), (1, &[0])]),
            "X\na\nb\nc",
        ),
        (
            true,
            "x\na\nb\nc\n",
            "X\na\nb",
            sel(&[(1, &[0])]),
            "X\na\nb\nc\n",
        ),
        (
            true,
            "x\na\nb\nc\n",
            "X\na\nb",
            sel(&[(0, &[0, 1]), (1, &[0])]),
            "x\na\nb\nc\n",
        ),
    ];
    for (unstage, old, new, selection, expect) in cases {
        let (mut repo, s) = repo_with_text(&core, old).await;
        repo.write_file("f.txt", new);
        if unstage {
            repo.stage(&["f.txt"]);
        }
        core.refresh(s).await.unwrap();
        let d = core
            .work_tree_diff_opts(s, "f.txt", unstage, true, WS0)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(d.hunks.len(), 2, "{unstage} {selection:?}");
        core.stage_lines(s, "f.txt", &selection, unstage, WS0)
            .await
            .unwrap();
        assert_eq!(
            repo.git_ok(["show", ":f.txt"]),
            expect,
            "{unstage} {selection:?}"
        );
    }
}

/// 역방향(unstage·줄 되돌리기) 문맥 0줄 사례와 대상에 적용한 결과
const WS0_REVERSE_CASES: &[WsCase] = &[
    ws_case(&ws0::DEL, &[(&[], "a\nb\nc\n")]),
    ws_case(
        &ws0::DEL2,
        &[
            (&[0], "a\nb\nc\n"),
            (&[1], "a\nb\nd\n"),
            (&[], "a\nb\nc\nd\n"),
        ],
    ),
];

/// 문맥 0줄 화면: 추가·삭제·수정 hunk 모두 제자리에 적용된다
#[tokio::test]
async fn zero_context_hunks_apply_in_place() {
    let core = core().await;
    let base = numbered();
    let (mut repo, session) = repo_with(&core, &base).await;
    let mut lines = base.clone();
    lines[5] = "line5-CHANGED".into();
    lines.insert(15, "inserted".into());
    lines.remove(26); // line25
    repo.write_file("f.txt", &joined(&lines));
    core.refresh(session).await.unwrap();
    let opts = DiffOptions {
        ignore_whitespace: false,
        context: 0,
    };
    let shown = core
        .work_tree_diff_opts(session, "f.txt", false, true, opts)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(shown.hunks.len(), 3);

    // 삽입 hunk 만 stage
    core.stage_lines(session, "f.txt", &whole(1), false, opts)
        .await
        .unwrap();
    let mut index = base.clone();
    index.insert(15, "inserted".into());
    assert_eq!(repo.git_ok(["show", ":f.txt"]), joined(&index));

    // 삭제 hunk 를 버리면 그 줄이 제자리로 돌아온다 (남은 hunk: 수정, 삭제)
    core.discard_lines(session, "f.txt", &whole(1), opts)
        .await
        .unwrap();
    let mut expect = lines.clone();
    expect.insert(26, "line25".into());
    assert_eq!(repo.read_file("f.txt"), joined(&expect));

    // 삽입을 다시 unstage
    core.stage_lines(session, "f.txt", &whole(0), true, opts)
        .await
        .unwrap();
    assert_eq!(repo.git_ok(["show", ":f.txt"]), joined(&base));
}

/// 넓은 문맥 화면의 줄 번호는 그 화면의 hunk 기준이다
#[tokio::test]
async fn wide_context_line_selection_uses_view_line_numbers() {
    let core = core().await;
    let mut lines = numbered();
    let (mut repo, session) = repo_with(&core, &lines).await;
    lines[3] = "line3-CHANGED".into();
    lines[12] = "line12-CHANGED".into();
    repo.write_file("f.txt", &joined(&lines));
    core.refresh(session).await.unwrap();
    let opts = DiffOptions {
        ignore_whitespace: false,
        context: 20,
    };
    let shown = core
        .work_tree_diff_opts(session, "f.txt", false, true, opts)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(shown.hunks.len(), 1);
    let picked: Vec<u32> = shown.hunks[0]
        .lines
        .iter()
        .enumerate()
        .filter(|(_, l)| l.text.contains("line12"))
        .map(|(i, _)| i as u32)
        .collect();
    core.stage_lines(
        session,
        "f.txt",
        &[LineSelection {
            hunk: 0,
            lines: picked,
        }],
        false,
        opts,
    )
    .await
    .unwrap();
    let staged = repo.git_ok(["diff", "--cached", "--", "f.txt"]);
    assert!(staged.contains("+line12-CHANGED"), "{staged}");
    assert!(!staged.contains("+line3-CHANGED"), "{staged}");
}

/// 반복되는 블록에서 고르지 않은 앞 hunk 가 있어도 고른 블록에 stage 된다
#[tokio::test]
async fn partial_stage_lands_on_the_selected_block_of_a_repeating_file() {
    let core = core().await;
    let base = blocks(8);
    let (mut repo, session) = repo_with(&core, &base).await;
    let mut lines = base.clone();
    lines[4 * 6 + 2] = "  BETA-CHANGED".into();
    let mut top: Vec<String> = (0..6).map(|i| format!("n{i}")).collect();
    top.extend(lines);
    repo.write_file("f.txt", &joined(&top));
    core.refresh(session).await.unwrap();
    core.stage_lines(session, "f.txt", &whole(1), false, DiffOptions::default())
        .await
        .unwrap();
    let mut expect = base.clone();
    expect[4 * 6 + 2] = "  BETA-CHANGED".into();
    assert_eq!(repo.git_ok(["show", ":f.txt"]), joined(&expect));
}

/// 같은 수정이 두 블록에 있고 앞에 고르지 않은 hunk 가 있어도 고른 블록만 되돌린다
#[tokio::test]
async fn partial_discard_reverts_the_selected_block_of_a_repeating_file() {
    let core = core().await;
    let base = blocks(8);
    let (mut repo, session) = repo_with(&core, &base).await;
    let mut lines = base.clone();
    lines[2 * 6 + 2] = "  BETA-CHANGED".into();
    lines[4 * 6 + 2] = "  BETA-CHANGED".into();
    let mut top: Vec<String> = (0..12).map(|i| format!("n{i}")).collect();
    top.extend(lines);
    repo.write_file("f.txt", &joined(&top));
    core.refresh(session).await.unwrap();
    core.discard_lines(session, "f.txt", &whole(2), DiffOptions::default())
        .await
        .unwrap();
    let mut expect = top.clone();
    expect[12 + 4 * 6 + 2] = "  beta".into();
    assert_eq!(repo.read_file("f.txt"), joined(&expect));
}

/// unstage(-R --cached) 도 같은 위치 규칙을 따른다
#[tokio::test]
async fn partial_unstage_reverts_the_selected_block_of_a_repeating_file() {
    let core = core().await;
    let base = blocks(8);
    let (mut repo, session) = repo_with(&core, &base).await;
    let mut lines = base.clone();
    lines[2 * 6 + 2] = "  BETA-CHANGED".into();
    lines[4 * 6 + 2] = "  BETA-CHANGED".into();
    let mut top: Vec<String> = (0..12).map(|i| format!("n{i}")).collect();
    top.extend(lines);
    repo.write_file("f.txt", &joined(&top));
    repo.stage(&["f.txt"]);
    core.refresh(session).await.unwrap();
    core.stage_lines(session, "f.txt", &whole(2), true, DiffOptions::default())
        .await
        .unwrap();
    let mut expect = top.clone();
    expect[12 + 4 * 6 + 2] = "  beta".into();
    assert_eq!(repo.git_ok(["show", ":f.txt"]), joined(&expect));
}

/// 경로는 글롭이 아니다: `[id]` 폴더를 되돌려도 `i` 폴더는 그대로다 (백업 없는 손실 방지)
#[tokio::test]
async fn paths_are_literal_for_discard_and_stage() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("app/[id]/page.tsx", "o\n");
    repo.write_file("app/i/page.tsx", "o\n");
    repo.git_ok(["add", "-A"]);
    repo.commit_staged("pages");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    repo.write_file("app/[id]/page.tsx", "mine\n");
    repo.write_file("app/i/page.tsx", "PRECIOUS\n");
    core.refresh(opened.session).await.unwrap();
    core.discard(opened.session, &["app/[id]/page.tsx".into()])
        .await
        .unwrap();
    assert_eq!(repo.read_file("app/i/page.tsx"), "PRECIOUS\n");
    assert_eq!(repo.read_file("app/[id]/page.tsx"), "o\n");

    repo.write_file("app/[id]/page.tsx", "again\n");
    core.refresh(opened.session).await.unwrap();
    core.stage(opened.session, &["app/[id]/page.tsx".into()])
        .await
        .unwrap();
    assert_eq!(
        repo.git_ok(["diff", "--cached", "--name-only"]).trim(),
        "app/[id]/page.tsx"
    );

    // `:` 로 시작하는 파일도 경로 그대로다
    repo.write_file(":memory:", "m\n");
    core.refresh(opened.session).await.unwrap();
    core.stage(opened.session, &[":memory:".into()])
        .await
        .unwrap();
    core.unstage(opened.session, &[":memory:".into()])
        .await
        .unwrap();
    core.stage_all(opened.session).await.unwrap();
    core.unstage_all(opened.session).await.unwrap();
    assert!(
        repo.git_ok(["diff", "--cached", "--name-only"]).is_empty(),
        "stage_all·unstage_all 의 `.` 은 리터럴에서도 전체다"
    );
}

/// 글롭 문자가 든 경로와, 그 경로를 글롭으로 읽으면 함께 걸리는 형제 경로 (`[id]` 가 `i` 에 맞는다)
const BRACKET: &str = "app/[id]/x";
const SIBLING: &str = "app/i/x";

/// 두 경로를 `o\n` 으로 커밋하고 `post-checkout` 기록 훅을 단 저장소를, 사용자 전역 설정과 끊긴 코어로 연다.
/// 기록 파일 경로를 함께 돌려준다
#[cfg(unix)]
async fn bracket_repo() -> (TestRepo, mgit_core::Core, mgit_core::SessionId, PathBuf) {
    let mut repo = build(Scenario::Linear(1));
    repo.write_file(BRACKET, "o\n");
    repo.write_file(SIBLING, "o\n");
    repo.git_ok(["add", "-A"]);
    repo.commit_staged("pages");
    let log = common::record_hook_env(&mut repo, "post-checkout");
    let core = common::isolated_core(&repo).await;
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    (repo, core, opened.session, log)
}

/// index 에 stage 된 경로 (git 순서)
fn staged_names(repo: &mut TestRepo) -> Vec<String> {
    repo.git_ok(["diff", "--cached", "--name-only"])
        .lines()
        .map(str::to_string)
        .collect()
}

/// discard(`restore --worktree`)는 글롭 문자가 든 경로만 되돌리고(형제의 수정은 그대로),
/// `post-checkout` 훅에 `GIT_LITERAL_PATHSPECS` 를 물려주지 않는다
#[cfg(unix)]
#[tokio::test]
async fn discard_keeps_glob_paths_literal_and_hook_env_clean() {
    let (mut repo, core, s, log) = bracket_repo().await;
    repo.write_file(BRACKET, "mine\n");
    repo.write_file(SIBLING, "PRECIOUS\n");
    core.refresh(s).await.unwrap();
    core.discard(s, &[BRACKET.into()]).await.unwrap();
    assert_eq!(repo.read_file(BRACKET), "o\n");
    assert_eq!(
        repo.read_file(SIBLING),
        "PRECIOUS\n",
        "형제의 수정은 그대로"
    );
    assert_eq!(common::hook_env_lines(&log), ["unset"]);
}

/// unstage(`restore --staged -- 경로`)는 글롭 문자가 든 경로만 풀고(형제는 stage 유지), 훅 환경을 물려주지 않는다
#[cfg(unix)]
#[tokio::test]
async fn unstage_keeps_glob_paths_literal_and_hook_env_clean() {
    let (mut repo, core, s, log) = bracket_repo().await;
    repo.write_file(BRACKET, "b\n");
    repo.write_file(SIBLING, "s\n");
    repo.git_ok(["add", "-A"]);
    core.refresh(s).await.unwrap();
    core.unstage(s, &[BRACKET.into()]).await.unwrap();
    assert_eq!(staged_names(&mut repo), [SIBLING], "형제는 stage 그대로");
    assert_eq!(repo.read_file(BRACKET), "b\n");
    assert_eq!(common::hook_env_lines(&log), ["unset"]);
}

/// unstage_all(`restore --staged -- .`)은 전부 풀고 훅 환경을 물려주지 않는다
#[cfg(unix)]
#[tokio::test]
async fn unstage_all_releases_everything_and_hook_env_clean() {
    let (mut repo, core, s, log) = bracket_repo().await;
    repo.write_file(BRACKET, "b\n");
    repo.write_file(SIBLING, "s\n");
    repo.write_file("top.txt", "t\n");
    repo.git_ok(["add", "-A"]);
    core.refresh(s).await.unwrap();
    core.unstage_all(s).await.unwrap();
    assert!(staged_names(&mut repo).is_empty(), "전부 풀린다");
    assert_eq!(common::hook_env_lines(&log), ["unset"]);
}

/// rollback(`restore --source=HEAD --staged --worktree`, stdin)은 글롭 문자가 든 경로만 HEAD 로 되돌리고(형제의
/// stage 된 내용·작업 트리 수정은 그대로), 훅 환경을 물려주지 않는다
#[cfg(unix)]
#[tokio::test]
async fn rollback_keeps_glob_paths_literal_and_hook_env_clean() {
    let (mut repo, core, s, log) = bracket_repo().await;
    repo.write_file(BRACKET, "staged\n");
    repo.write_file(SIBLING, "s-staged\n");
    repo.git_ok(["add", "-A"]);
    repo.write_file(BRACKET, "wt\n");
    repo.write_file(SIBLING, "s-wt\n");
    core.refresh(s).await.unwrap();
    core.rollback(s, &[BRACKET.into()], &[]).await.unwrap();
    assert_eq!(repo.read_file(BRACKET), "o\n");
    assert_eq!(repo.git_ok(["show", &format!(":{BRACKET}")]), "o\n");
    assert_eq!(
        repo.git_ok(["show", &format!(":{SIBLING}")]),
        "s-staged\n",
        "형제의 index 그대로"
    );
    assert_eq!(repo.read_file(SIBLING), "s-wt\n", "형제의 작업 트리 그대로");
    assert_eq!(common::hook_env_lines(&log), ["unset"]);
}

/// rollback 의 index 만 빼는 길(`restore --source=HEAD --staged`, stdin): 남기기로 한 새 파일 둘 중 글롭 문자가 든
/// 쪽만 index 에서 빠지고(형제는 stage 유지, 두 파일 모두 디스크에 남음), 훅 환경을 물려주지 않는다
#[cfg(unix)]
#[tokio::test]
async fn rollback_unstage_only_keeps_glob_paths_literal_and_hook_env_clean() {
    const NEW_BRACKET: &str = "app/[id]/n";
    const NEW_SIBLING: &str = "app/i/n";
    let (mut repo, core, s, log) = bracket_repo().await;
    repo.write_file(NEW_BRACKET, "n\n");
    repo.write_file(NEW_SIBLING, "n\n");
    repo.git_ok(["add", "-A"]);
    core.refresh(s).await.unwrap();
    let ids = core.rollback(s, &[NEW_BRACKET.into()], &[]).await.unwrap();
    assert!(ids.is_empty(), "디스크를 건드리지 않는다: {ids:?}");
    assert_eq!(repo.read_file(NEW_BRACKET), "n\n");
    assert_eq!(repo.read_file(NEW_SIBLING), "n\n");
    assert_eq!(
        staged_names(&mut repo),
        [NEW_SIBLING],
        "형제는 stage 그대로"
    );
    assert_eq!(common::hook_env_lines(&log), ["unset"]);
}

/// 백업할 수 없는 폴더는 지우지 않고, 함께 고른 파일도 건드리지 않는다
#[tokio::test]
async fn discard_refuses_untracked_directory_it_cannot_back_up() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("nested/s.txt", "s");
    let mut nested = TestRepo::at(&repo.path().join("nested"));
    nested.git_ok(["init", "-q", "-b", "main"]);
    nested.commit("nested work");
    repo.write_file("u.txt", "u");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    assert!(
        core.repo_state(opened.session)
            .unwrap()
            .status
            .entries
            .iter()
            .any(|e| e.path == "nested/" && e.is_untracked())
    );

    let err = core
        .discard(opened.session, &["u.txt".into(), "nested/".into()])
        .await
        .unwrap_err();
    assert!(
        matches!(&err, CoreError::Invalid(m) if m.contains("nested/")),
        "{err:?}"
    );
    assert!(repo.path().join("nested/.git").exists());
    assert_eq!(repo.read_file("u.txt"), "u", "함께 고른 파일도 그대로");
}

/// 끊긴 심볼릭 링크도 되돌리기로 지워진다 (조용히 남지 않는다)
#[cfg(unix)]
#[tokio::test]
async fn discard_removes_untracked_symlinks_without_following_them() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("dir/keep.txt", "keep");
    repo.git_ok(["add", "-A"]);
    repo.commit_staged("dir");
    std::os::unix::fs::symlink("dir", repo.path().join("link-to-dir")).unwrap();
    std::os::unix::fs::symlink("missing", repo.path().join("dangling")).unwrap();
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    core.discard(opened.session, &["link-to-dir".into(), "dangling".into()])
        .await
        .unwrap();
    assert!(repo.path().join("link-to-dir").symlink_metadata().is_err());
    assert!(repo.path().join("dangling").symlink_metadata().is_err());
    assert_eq!(repo.read_file("dir/keep.txt"), "keep");
}

/// 세션의 변경 유무
fn has_changes(core: &mgit_core::Core, session: mgit_core::SessionId) -> bool {
    core.repo_state(session)
        .unwrap()
        .status
        .summary()
        .has_changes()
}

/// Rollback: stage 된 새 파일(A, 뒤에 더 고친 AM 포함)은 index·디스크에서 모두 사라지고 백업에서 복원된다.
/// `restore --source=HEAD --staged --worktree` 의 no-overlay 동작을 실측한다
#[tokio::test]
async fn rollback_removes_staged_new_file_and_backs_it_up() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file(".DS_Store", "finder\n");
    repo.stage(&[".DS_Store"]);
    repo.write_file(".DS_Store", "finder junk\n");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let ids = core
        .rollback(opened.session, &[".DS_Store".into()], &[".DS_Store".into()])
        .await
        .unwrap();
    assert_eq!(ids.len(), 1);
    assert!(
        !repo.path().join(".DS_Store").exists(),
        "디스크에서 사라진다"
    );
    assert_eq!(
        repo.git_ok(["ls-files", "--", ".DS_Store"]),
        "",
        "index 에서도"
    );
    assert!(!has_changes(&core, opened.session));

    let backups = core.backups(opened.session, 10).unwrap();
    let b = backups.iter().find(|b| b.rel_path == ".DS_Store").unwrap();
    assert_eq!(b.reason, "rollback");
    core.restore_backup(opened.session, b.id).await.unwrap();
    assert_eq!(repo.read_file(".DS_Store"), "finder junk\n");
    assert_eq!(
        core.repo_state(opened.session)
            .unwrap()
            .status
            .summary()
            .untracked,
        1,
        "복원하면 untracked 로 돌아온다"
    );
}

/// Rollback: staged M(+ unstaged 가 섞인 MM)은 HEAD 로, staged D 는 다시 생긴다. 백업은 디스크에 있던 파일만
#[tokio::test]
async fn rollback_reverts_staged_modification_and_deletion_to_head() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(2));
    repo.write_file("f1.txt", "staged edit\n");
    repo.stage(&["f1.txt"]);
    repo.write_file("f1.txt", "staged edit\nplus unstaged\n");
    repo.git_ok(["rm", "-q", "--", "f2.txt"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let ids = core
        .rollback(opened.session, &["f1.txt".into(), "f2.txt".into()], &[])
        .await
        .unwrap();
    assert_eq!(ids.len(), 1, "지워진 f2 는 백업할 파일이 없다");
    assert_eq!(repo.read_file("f1.txt"), "commit 1");
    assert_eq!(repo.read_file("f2.txt"), "commit 2");
    assert!(!has_changes(&core, opened.session));
    let backups = core.backups(opened.session, 10).unwrap();
    assert_eq!(
        std::fs::read_to_string(&backups[0].blob_path).unwrap(),
        "staged edit\nplus unstaged\n"
    );
}

/// Rollback: stage 된 rename 은 새 경로를 지우고 원래 경로를 되살린다 (어느 쪽 경로로 골라도)
#[tokio::test]
async fn rollback_reverts_staged_rename() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(2));
    repo.git_ok(["mv", "f1.txt", "renamed.txt"]);
    std::fs::create_dir_all(repo.path().join("moved")).unwrap();
    repo.git_ok(["mv", "f2.txt", "moved/r2.txt"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    let st = core.repo_state(opened.session).unwrap();
    assert!(
        st.status
            .entries
            .iter()
            .any(|e| e.path == "renamed.txt" && e.orig_path.as_deref() == Some("f1.txt")),
        "{:?}",
        st.status.entries
    );

    core.rollback(
        opened.session,
        &["renamed.txt".into(), "f2.txt".into()],
        &[],
    )
    .await
    .unwrap();
    assert!(!repo.path().join("renamed.txt").exists());
    assert!(!repo.path().join("moved/r2.txt").exists());
    assert_eq!(repo.read_file("f1.txt"), "commit 1");
    assert_eq!(repo.read_file("f2.txt"), "commit 2");
    assert!(!has_changes(&core, opened.session));
}

/// Rollback: untracked 파일은 지우고, untracked 폴더는 status(-uall) 항목으로 펼쳐 파일 단위로 지운다.
/// 폴더 자체와 이름이 비슷한 옆 폴더는 그대로다
#[tokio::test]
async fn rollback_deletes_untracked_files_and_expands_folders() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("junk.txt", "j");
    repo.write_file("build/a.o", "a");
    repo.write_file("build/sub/b.o", "b");
    repo.write_file("build2/keep.o", "k");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let ids = core
        .rollback(
            opened.session,
            &["junk.txt".into(), "build/".into()],
            &["junk.txt".into(), "build/".into()],
        )
        .await
        .unwrap();
    assert_eq!(ids.len(), 3);
    assert!(!repo.path().join("junk.txt").exists());
    assert!(!repo.path().join("build/a.o").exists());
    assert!(!repo.path().join("build/sub/b.o").exists());
    assert!(
        repo.path().join("build").is_dir(),
        "폴더 자체는 지우지 않는다"
    );
    assert_eq!(repo.read_file("build2/keep.o"), "k");
    let s = core.repo_state(opened.session).unwrap().status.summary();
    assert_eq!(s.untracked, 1, "build2/keep.o 만 남는다");
}

/// Rollback: 백업할 수 없는 중첩 저장소 폴더가 끼면 함께 고른 파일까지 건드리지 않고 거부한다
#[tokio::test]
async fn rollback_refuses_nested_repo_folder() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("nested/s.txt", "s");
    let mut nested = TestRepo::at(&repo.path().join("nested"));
    nested.git_ok(["init", "-q", "-b", "main"]);
    nested.commit("nested work");
    repo.write_file("u.txt", "u");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let err = core
        .rollback(
            opened.session,
            &["u.txt".into(), "nested".into()],
            &["u.txt".into(), "nested".into()],
        )
        .await
        .unwrap_err();
    assert!(
        matches!(&err, CoreError::Invalid(m) if m.contains("nested/")),
        "{err:?}"
    );
    assert!(repo.path().join("nested/.git").exists());
    assert_eq!(repo.read_file("u.txt"), "u");
    assert!(core.backups(opened.session, 10).unwrap().is_empty());
    for (paths, remove) in [("../escape", None), ("u.txt", Some("../escape"))] {
        let remove: Vec<String> = remove.into_iter().map(String::from).collect();
        assert!(matches!(
            core.rollback(opened.session, &[paths.into()], &remove)
                .await,
            Err(CoreError::Invalid(_))
        ));
    }
    // 지우기로 하지 않은 하위 저장소 폴더는 막지도 건드리지도 않는다
    core.rollback(
        opened.session,
        &["u.txt".into(), "nested".into()],
        &["u.txt".into()],
    )
    .await
    .unwrap();
    assert!(!repo.path().join("u.txt").exists());
    assert!(repo.path().join("nested/.git").exists());
}

/// Rollback: 충돌 항목은 거부하고, merge 진행 중 stage 된 해결 결과도 거부한다.
/// 같은 merge 중이라도 unstaged 만 고친 파일은 되돌리며 merge 상태는 그대로다
#[tokio::test]
async fn rollback_refuses_conflicts_and_staged_entries_during_merge() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.prepare_conflict();
    repo.begin_merge_conflict();
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let err = core
        .rollback(opened.session, &["conflict.txt".into()], &[])
        .await
        .unwrap_err();
    assert!(
        matches!(&err, CoreError::Invalid(m) if m.contains("conflict.txt")),
        "{err:?}"
    );

    repo.write_file("conflict.txt", "resolved\n");
    repo.stage(&["conflict.txt"]);
    let err = core
        .rollback(opened.session, &["conflict.txt".into()], &[])
        .await
        .unwrap_err();
    assert!(
        matches!(&err, CoreError::Invalid(m) if m.contains("conflict.txt")),
        "{err:?}"
    );
    assert_eq!(repo.read_file("conflict.txt"), "resolved\n");

    repo.write_file("f1.txt", "edited during merge\n");
    core.rollback(opened.session, &["f1.txt".into()], &[])
        .await
        .unwrap();
    assert_eq!(repo.read_file("f1.txt"), "commit 1");
    assert_eq!(repo.read_file("conflict.txt"), "resolved\n");
    assert!(
        repo.path().join(".git/MERGE_HEAD").exists(),
        "merge 는 그대로"
    );
}

/// Rollback: HEAD 가 없는(unborn) 저장소에서도 stage 된 새 파일과 untracked 파일을 지운다
#[tokio::test]
async fn rollback_works_in_unborn_repo() {
    let core = core().await;
    let mut repo = build(Scenario::Empty);
    repo.write_file("x.txt", "x");
    repo.write_file("dir/y.txt", "y");
    repo.stage(&["x.txt", "dir/y.txt"]);
    repo.write_file("u.txt", "u");
    repo.write_file("keep.txt", "keep");
    repo.stage(&["keep.txt"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let ids = core
        .rollback(
            opened.session,
            &["x.txt".into(), "dir".into(), "u.txt".into()],
            &["x.txt".into(), "dir".into(), "u.txt".into()],
        )
        .await
        .unwrap();
    assert_eq!(ids.len(), 3);
    for p in ["x.txt", "dir/y.txt", "u.txt"] {
        assert!(!repo.path().join(p).exists(), "{p}");
    }
    assert_eq!(
        repo.git_ok(["ls-files"]),
        "keep.txt\n",
        "고르지 않은 파일은 그대로"
    );
    assert_eq!(repo.read_file("keep.txt"), "keep");
}

/// Rollback: 지우기로 하지 않은 추가(A·AM·intent-to-add) 파일은 index 에서만 빠지고 작업 트리 내용은 그대로다.
/// 디스크를 건드리지 않으니 백업도 없다
#[tokio::test]
async fn rollback_keeps_added_files_that_are_not_marked_for_removal() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("new.txt", "staged\n");
    repo.write_file("dir/more.txt", "staged\n");
    repo.stage(&["new.txt", "dir/more.txt"]);
    repo.write_file("dir/more.txt", "staged\nedited\n");
    repo.write_file("intent.txt", "intent\n");
    repo.git_ok(["add", "-N", "--", "intent.txt"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let ids = core
        .rollback(
            opened.session,
            &["new.txt".into(), "dir".into(), "intent.txt".into()],
            &[],
        )
        .await
        .unwrap();
    assert!(ids.is_empty(), "지운 것이 없으니 백업도 없다: {ids:?}");
    assert_eq!(repo.read_file("new.txt"), "staged\n");
    assert_eq!(repo.read_file("dir/more.txt"), "staged\nedited\n");
    assert_eq!(repo.read_file("intent.txt"), "intent\n");
    assert_eq!(repo.git_ok(["diff", "--cached", "--name-only"]), "");
    let s = core.repo_state(opened.session).unwrap().status.summary();
    assert_eq!((s.staged, s.unstaged, s.untracked), (0, 0, 3));
}

/// Rollback: untracked 파일은 지우기로 한 것만 지운다. 화면이 본 뒤 stage 가 풀려 untracked 가 된 파일도 같은 규칙이라
/// 남는다
#[tokio::test]
async fn rollback_leaves_untracked_files_that_are_not_marked_for_removal() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("was-added.txt", "a\n");
    repo.stage(&["was-added.txt"]);
    repo.write_file("build/drop.o", "d");
    repo.write_file("build/keep.o", "k");
    repo.write_file("f1.txt", "edited\n");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    // 되돌리기 화면을 띄운 뒤 다른 곳에서 stage 를 푼 상황
    repo.git_ok(["restore", "--staged", "--", "was-added.txt"]);

    let ids = core
        .rollback(
            opened.session,
            &["was-added.txt".into(), "build".into(), "f1.txt".into()],
            &["build/drop.o".into()],
        )
        .await
        .unwrap();
    assert_eq!(ids.len(), 2, "지운 파일과 덮어쓴 파일만 백업한다");
    assert_eq!(repo.read_file("was-added.txt"), "a\n");
    assert_eq!(repo.read_file("build/keep.o"), "k");
    assert!(!repo.path().join("build/drop.o").exists());
    assert_eq!(repo.read_file("f1.txt"), "commit 1");
}

/// Rollback: 남길 추가 파일·지울 추가 파일·고친 파일을 한 번에 골라도 저마다의 규칙대로 된다
#[tokio::test]
async fn rollback_mixes_kept_and_removed_additions_with_restored_files() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(2));
    repo.write_file("keep.txt", "keep\n");
    repo.write_file("drop.txt", "drop\n");
    repo.write_file("f1.txt", "edited\n");
    repo.stage(&["keep.txt", "drop.txt", "f1.txt"]);
    repo.git_ok(["mv", "f2.txt", "moved.txt"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let ids = core
        .rollback(
            opened.session,
            &[
                "keep.txt".into(),
                "drop.txt".into(),
                "f1.txt".into(),
                "moved.txt".into(),
            ],
            &["drop.txt".into()],
        )
        .await
        .unwrap();
    assert_eq!(ids.len(), 3, "drop·f1·moved");
    assert_eq!(repo.read_file("keep.txt"), "keep\n");
    assert!(!repo.path().join("drop.txt").exists());
    assert!(!repo.path().join("moved.txt").exists());
    assert_eq!(repo.read_file("f1.txt"), "commit 1");
    assert_eq!(repo.read_file("f2.txt"), "commit 2");
    let s = core.repo_state(opened.session).unwrap().status.summary();
    assert_eq!((s.staged, s.unstaged, s.untracked), (0, 0, 1));
}

/// Rollback: 이름을 바꾼 뒤 원래 이름으로 새 파일을 만들어 두었으면, 되살린 파일이 덮는 그 새 파일도 백업한다
#[tokio::test]
async fn rollback_backs_up_a_new_file_at_the_original_name_of_a_rename() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.git_ok(["mv", "f1.txt", "moved.txt"]);
    repo.write_file("f1.txt", "brand new\n");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    core.rollback(opened.session, &["moved.txt".into()], &[])
        .await
        .unwrap();
    assert_eq!(repo.read_file("f1.txt"), "commit 1");
    let backups = core.backups(opened.session, 10).unwrap();
    let saved = backups.iter().find(|b| b.rel_path == "f1.txt").unwrap();
    assert_eq!(
        std::fs::read_to_string(&saved.blob_path).unwrap(),
        "brand new\n"
    );
}

/// Rollback: `git rm --cached` 한 파일(stage 된 삭제 + 같은 경로의 untracked)은 지우기로 해도 HEAD 의 파일로 되살린다.
/// 덮어쓴 작업 트리 내용은 백업에 남는다
#[tokio::test]
async fn rollback_restores_a_file_removed_only_from_the_index() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("f1.txt", "edited\n");
    repo.git_ok(["rm", "-q", "--cached", "--", "f1.txt"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let ids = core
        .rollback(opened.session, &["f1.txt".into()], &["f1.txt".into()])
        .await
        .unwrap();
    assert_eq!(ids.len(), 1, "같은 파일은 한 번만 백업한다");
    assert_eq!(repo.read_file("f1.txt"), "commit 1");
    assert!(!has_changes(&core, opened.session));
    let backups = core.backups(opened.session, 10).unwrap();
    assert_eq!(
        std::fs::read_to_string(&backups[0].blob_path).unwrap(),
        "edited\n"
    );
}

/// Rollback: HEAD 가 없는(unborn) 저장소에서 지우기로 하지 않은 추가 파일은 index 에서만 빠진다
#[tokio::test]
async fn rollback_keeps_files_in_unborn_repo_unless_marked_for_removal() {
    let core = core().await;
    let mut repo = build(Scenario::Empty);
    repo.write_file("keep.txt", "keep");
    repo.write_file("drop.txt", "drop");
    repo.stage(&["keep.txt", "drop.txt"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let ids = core
        .rollback(
            opened.session,
            &["keep.txt".into(), "drop.txt".into()],
            &["drop.txt".into()],
        )
        .await
        .unwrap();
    assert_eq!(ids.len(), 1);
    assert_eq!(repo.read_file("keep.txt"), "keep");
    assert!(!repo.path().join("drop.txt").exists());
    assert_eq!(repo.git_ok(["ls-files"]), "");
}

/// UTF-8 이 아닌 줄은 패치로 되돌릴 수 없으니 줄 단위 작업을 막고, 파일 단위는 바이트를 보존한다
#[tokio::test]
async fn partial_actions_refuse_non_utf8_hunks() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("e.txt", "ascii 1\nascii 2\nascii 3\n");
    repo.stage(&["e.txt"]);
    let base = repo.commit_staged("base");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let raw: &[u8] = b"ascii 1\n\xc7\xd1\xb1\xdb\nascii 2\nascii 3\n";
    std::fs::write(repo.path().join("e.txt"), raw).unwrap();
    core.refresh(opened.session).await.unwrap();
    let diff = core
        .work_tree_diff(opened.session, "e.txt", false, true)
        .await
        .unwrap()
        .unwrap();
    assert!(diff.non_utf8, "프런트가 줄 단위 버튼을 숨길 수 있어야 한다");

    let err = core
        .stage_lines(
            opened.session,
            "e.txt",
            &whole(0),
            false,
            DiffOptions::default(),
        )
        .await
        .unwrap_err();
    assert!(matches!(err, CoreError::Invalid(_)), "{err:?}");
    let err = core
        .discard_lines(opened.session, "e.txt", &whole(0), DiffOptions::default())
        .await
        .unwrap_err();
    assert!(matches!(err, CoreError::Invalid(_)), "{err:?}");
    assert_eq!(std::fs::read(repo.path().join("e.txt")).unwrap(), raw);
    assert_eq!(
        repo.git_bytes(["show", ":e.txt"]),
        repo.git_bytes(["show", &format!("{}:e.txt", base.to_hex())]),
        "index 는 그대로"
    );

    core.stage(opened.session, &["e.txt".into()]).await.unwrap();
    assert_eq!(repo.git_bytes(["show", ":e.txt"]), raw);
}

/// 7자 제목 밑줄은 충돌 마커가 아니다 (README 를 커밋할 수 있어야 한다)
#[tokio::test]
async fn heading_underline_is_not_a_conflict_marker() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    repo.write_file("README.md", "Install\n=======\n\nrun\n");
    core.refresh(opened.session).await.unwrap();
    core.stage(opened.session, &["README.md".into()])
        .await
        .unwrap();
    assert!(core.verify_staged(opened.session).await.unwrap().is_empty());
    core.commit(
        opened.session,
        CommitSpec {
            message: "docs".into(),
            ..CommitSpec::default()
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(repo.git_ok(["log", "-1", "--format=%s"]).trim(), "docs");
}

/// 진짜 마커는 막되, 사용자가 고르면 커밋할 수 있다
#[tokio::test]
async fn conflict_markers_block_commit_unless_explicitly_allowed() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    repo.write_file(
        "fixture.txt",
        "<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs\n",
    );
    core.refresh(opened.session).await.unwrap();
    core.stage(opened.session, &["fixture.txt".into()])
        .await
        .unwrap();
    let err = core
        .commit(
            opened.session,
            CommitSpec {
                message: "fixture".into(),
                ..CommitSpec::default()
            },
            None,
        )
        .await
        .unwrap_err();
    assert!(matches!(err, CoreError::ConflictMarkers { .. }), "{err:?}");
    core.commit(
        opened.session,
        CommitSpec {
            message: "fixture".into(),
            allow_conflict_markers: true,
            ..CommitSpec::default()
        },
        None,
    )
    .await
    .unwrap();
    assert_eq!(repo.git_ok(["log", "-1", "--format=%s"]).trim(), "fixture");
}

/// reword 입력란에 넣을 전체 메시지
#[tokio::test]
async fn commit_message_returns_full_body() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let oid = repo.commit("제목\n\n본문 줄\n둘째 줄\n");
    repo.commit("later");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    assert_eq!(
        core.commit_message(opened.session, &oid).await.unwrap(),
        "제목\n\n본문 줄\n둘째 줄"
    );
}

/// `log.showSignature=true` 여도 메시지에 서명 검증 줄이 섞이지 않는다
#[tokio::test]
async fn last_commit_message_ignores_show_signature() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let key = repo.path().join(".git/test-key");
    let status = std::process::Command::new("ssh-keygen")
        .args(["-q", "-t", "ed25519", "-N", "", "-f"])
        .arg(&key)
        .status()
        .unwrap();
    assert!(status.success());
    let public = std::fs::read_to_string(key.with_extension("pub")).unwrap();
    let allowed = repo.path().join(".git/allowed-signers");
    std::fs::write(&allowed, format!("t@example.invalid {public}")).unwrap();
    repo.git_ok(["config", "gpg.format", "ssh"]);
    repo.git_ok(["config", "user.signingkey", key.to_str().unwrap()]);
    repo.git_ok([
        "config",
        "gpg.ssh.allowedSignersFile",
        allowed.to_str().unwrap(),
    ]);
    repo.write_file("s.txt", "s");
    repo.stage(&["s.txt"]);
    repo.git_ok(["commit", "-q", "-S", "-m", "signed subject"]);
    repo.git_ok(["config", "log.showSignature", "true"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    assert_eq!(
        core.last_commit_message(opened.session).await.unwrap(),
        "signed subject"
    );
}

/// 공백 무시 화면에서도 아직 index 에 없는 새 파일을 부분 stage 할 수 있다
#[tokio::test]
async fn stage_lines_of_untracked_file_with_ignored_whitespace() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    repo.write_file("new.txt", "a\nb\n");
    core.refresh(opened.session).await.unwrap();
    let opts = DiffOptions {
        ignore_whitespace: true,
        context: 3,
    };
    core.stage_lines(opened.session, "new.txt", &whole(0), false, opts)
        .await
        .unwrap();
    assert_eq!(repo.git_ok(["show", ":new.txt"]), "a\nb\n");
}

/// 마커로 거부된 커밋도 진행 표시가 남지 않게 끝 이벤트를 보낸다
#[tokio::test]
async fn refused_commit_finishes_its_operation() {
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    repo.write_file("m.txt", "<<<<<<< ours\n");
    core.refresh(opened.session).await.unwrap();
    core.stage(opened.session, &["m.txt".into()]).await.unwrap();
    let op = core
        .begin_operation(opened.session, "commit", "commit")
        .unwrap();
    let op_id = op.id;

    let err = core
        .commit(
            opened.session,
            CommitSpec {
                message: "x".into(),
                ..CommitSpec::default()
            },
            Some(op),
        )
        .await
        .unwrap_err();

    assert!(matches!(err, CoreError::ConflictMarkers { .. }), "{err:?}");
    wait_for(
        &mut rx,
        Duration::from_secs(5),
        |e| matches!(e, CoreEvent::OperationFinished { op_id: id, ok: false, .. } if *id == op_id),
    )
    .await;
}
