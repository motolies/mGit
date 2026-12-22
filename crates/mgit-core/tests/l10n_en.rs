//! 화면 문구 영어 (다국어 L4): 프로세스 전역 언어를 영어로 두면 코어가 만드는 문구(일괄 작업 라벨·건너뜀
//! 사유·요약, 오류, 충돌 편집기 열 제목, stash 메시지)가 영어다.
//!
//! 통합 테스트는 파일마다 별도 프로세스라 전역 언어를 바꿔도 다른 테스트와 겹치지 않는다. 이 파일의 테스트는
//! 모두 영어로만 두고 한국어로 되돌리지 않는다 (같은 바이너리의 테스트가 병렬로 돌아도 언어가 같다)
#![allow(clippy::unwrap_used)]

mod common;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use common::{collector, core, wait_finished, wait_for};
use mgit_core::{
    AmendTarget, BatchOp, CheckoutTarget, CoreError, CoreEvent, FsLocation, FsOperationKind,
    FsOperationRequest, FsOperations, FsSource, FsTrash, GitError, gitignore_templates,
};
use mgit_l10n::Lang;
use mgit_testkit::{Scenario, TestRepo, build};

/// 이 바이너리의 전역 언어를 영어로 둔다. 테스트마다 맨 앞에서 부른다 (여러 번 불러도 같다)
fn english() {
    mgit_l10n::set(Lang::En);
}

/// 경로에 빈 저장소를 만든다 (`TestRepo::at` 은 init 하지 않는다)
fn init_at(path: &Path) -> TestRepo {
    std::fs::create_dir_all(path).unwrap();
    let mut r = TestRepo::at(path);
    r.git_ok(["init", "-q", "-b", "main"]);
    r
}

/// 임시 루트 폴더 아래에 저장소 두 개: a 는 bare 원격 + 업스트림, b 는 원격 없음
fn two_repos(tag: &str) -> (PathBuf, TestRepo, TestRepo) {
    let root = std::env::temp_dir().join(format!("mgit-l10n-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let mut a = init_at(&root.join("a"));
    a.commit("a first");
    a.add_bare_remote();
    a.git_ok(["push", "-q", "-u", "origin", "main"]);
    let mut b = init_at(&root.join("b"));
    b.commit("b first");
    (root, a, b)
}

/// 일괄 fetch 의 라벨·완료 요약과 일괄 pull 의 건너뜀 사유(업스트림 없음)가 영어다
#[tokio::test]
async fn batch_label_summary_and_skip_reason_are_english() {
    english();
    let core = core().await;
    let (root, mut a, _b) = two_repos("batch");
    let (sink, mut rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;

    let r = core
        .folder_batch(fid, BatchOp::Fetch { prune: false }, &[])
        .await
        .unwrap();
    assert_eq!(r.label, "Batch fetch");
    assert!(r.results.iter().all(|x| x.ok), "{r:?}");
    let events = wait_for(&mut rx, Duration::from_secs(5), |e| {
        matches!(e, CoreEvent::OperationFinished { .. })
    })
    .await;
    let summary = events.iter().find_map(|e| match e {
        CoreEvent::OperationFinished { message, .. } => Some(message.clone()),
        _ => None,
    });
    assert_eq!(
        summary.as_deref(),
        Some("2 succeeded · 0 skipped · 0 failed")
    );

    let r = core.folder_batch(fid, BatchOp::Pull, &[]).await.unwrap();
    assert_eq!(r.label, "Batch pull");
    let rb = r.results.iter().find(|x| x.name == "b").unwrap();
    assert_eq!(rb.skipped.as_deref(), Some("No upstream"));

    // branch 업데이트 (BR-09): 라벨과 건너뜀 사유
    let r = core
        .folder_batch(fid, BatchOp::UpdateBranch { name: "dev".into() }, &[])
        .await
        .unwrap();
    assert_eq!(r.label, "Batch update: dev");
    assert!(
        r.results
            .iter()
            .all(|x| x.skipped.as_deref() == Some("No such branch")),
        "{r:?}"
    );

    // 일괄 이름 바꾸기: 라벨과 건너뜀 사유 (branch 없음 · 새 이름이 이미 있음)
    let r = core
        .folder_batch(
            fid,
            BatchOp::RenameBranch {
                from: "dev".into(),
                to: "main".into(),
            },
            &[],
        )
        .await
        .unwrap();
    assert_eq!(r.label, "Batch rename: dev → main");
    assert!(
        r.results
            .iter()
            .all(|x| x.skipped.as_deref() == Some("No such branch")),
        "{r:?}"
    );
    a.git_ok(["branch", "dev"]);
    let r = core
        .folder_batch(
            fid,
            BatchOp::RenameBranch {
                from: "dev".into(),
                to: "main".into(),
            },
            &[root.join("a")],
        )
        .await
        .unwrap();
    assert_eq!(
        r.results[0].skipped.as_deref(),
        Some("New name already exists: main"),
        "{r:?}"
    );

    // 일괄 stash (G): 라벨과 건너뜀 사유 (변경 없음 · 미추적 파일만 · 그 묶음의 stash 없음)
    a.write_file("new.txt", "untracked\n");
    let r = core
        .folder_batch(
            fid,
            BatchOp::StashPush {
                batch: "e1".into(),
                message: Some("tidy".into()),
                include_untracked: false,
            },
            &[],
        )
        .await
        .unwrap();
    assert_eq!(r.label, "Batch stash: tidy");
    let skipped = |name: &str| {
        r.results
            .iter()
            .find(|x| x.name == name)
            .and_then(|x| x.skipped.clone())
    };
    assert_eq!(
        skipped("a").as_deref(),
        Some("Only untracked files (turn on Include untracked files to stash them)")
    );
    assert_eq!(skipped("b").as_deref(), Some("No changes to stash"));
    let r = core
        .folder_batch(fid, BatchOp::StashPop { batch: "e1".into() }, &[])
        .await
        .unwrap();
    assert_eq!(r.label, "Batch stash pop (e1)");
    assert!(
        r.results
            .iter()
            .all(|x| x.skipped.as_deref() == Some("No stash from this batch")),
        "{r:?}"
    );

    let _ = std::fs::remove_dir_all(&root);
}

/// 입력 검증 오류(`CoreError::Invalid`)와 다른 크레이트가 만든 오류(`GitError`)의 문구가 영어다
#[tokio::test]
async fn errors_are_english() {
    english();
    let core = core().await;
    let repo = build(Scenario::Linear(1));
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let err = core
        .checkout(opened.session, CheckoutTarget::Branch("-x".into()), false)
        .await
        .unwrap_err();
    assert!(matches!(err, CoreError::Invalid(_)), "{err:?}");
    assert_eq!(err.to_string(), "Invalid name: \"-x\"");

    let dir = tempfile::tempdir().unwrap();
    let (sink, _rx) = collector();
    let err = core.open_repo(dir.path(), sink).await.unwrap_err();
    assert!(
        matches!(err, CoreError::Git(GitError::NotARepository(_))),
        "{err:?}"
    );
    assert!(
        err.to_string().starts_with("Not a git repository: "),
        "{err}"
    );
    assert_eq!(CoreError::Cancelled.to_string(), "Canceled");
}

/// rebase 충돌의 편집기 열 제목(SideLabels)이 영어다
#[tokio::test]
async fn rebase_side_labels_are_english() {
    english();
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.prepare_conflict();
    repo.begin_rebase_conflict();
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    let labels = core.side_labels(opened.session).await.unwrap();
    assert!(
        labels.ours.ends_with(" (rebase target, current result)"),
        "{labels:?}"
    );
    assert!(
        labels.theirs.starts_with("other (my commit being applied"),
        "{labels:?}"
    );
}

/// 변경을 치우고 브랜치를 바꿀 때 만드는 stash 메시지가 영어다 (git 에 넘긴 인자를 명령 로그로 본다)
#[tokio::test]
async fn checkout_stash_message_is_english() {
    english();
    let core = core().await;
    let mut repo = build(Scenario::Linear(2));
    repo.git_ok(["branch", "other"]);
    repo.write_file("dirty.txt", "not committed\n");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;

    core.checkout(opened.session, CheckoutTarget::Branch("other".into()), true)
        .await
        .unwrap();
    // 러너가 앞에 붙이는 전역 인자(`-c …`)와 무관하게 `stash push` 명령을 찾는다
    let stash = core
        .command_log_recent(usize::MAX)
        .into_iter()
        .find(|rec| rec.args.iter().any(|a| a == "stash") && rec.args.iter().any(|a| a == "push"))
        .expect("stash push 명령이 로그에 있어야 한다");
    assert_eq!(
        stash.args.last().map(String::as_str),
        Some("mGit: switch branch"),
        "{:?}",
        stash.args
    );
    assert_eq!(
        repo.git_ok(["symbolic-ref", "--short", "HEAD"]).trim(),
        "other"
    );
}

/// 화면에 그대로 쓰이는 데이터(.gitignore 템플릿 표시 이름)가 영어다
#[test]
fn gitignore_template_label_is_english() {
    english();
    let empty = gitignore_templates()
        .into_iter()
        .find(|t| t.id == "empty")
        .unwrap();
    assert_eq!(empty.label, "Empty file");
}

/// 저장소 만들기의 템플릿 거부 문구가 영어다
#[tokio::test]
async fn init_template_refusals_are_english() {
    english();
    let core = core().await;
    let dir = tempfile::tempdir().unwrap();
    let err = core
        .init_repo(dir.path(), "main", Some("nope"))
        .await
        .unwrap_err();
    assert_eq!(err.to_string(), "Unknown template: nope");
    std::fs::write(dir.path().join(".gitignore"), "").unwrap();
    let err = core
        .init_repo(dir.path(), "main", Some("rust"))
        .await
        .unwrap_err();
    assert_eq!(
        err.to_string(),
        "A .gitignore already exists, so a template cannot be used. Create without a template"
    );
}

/// tag push 의 검사 오류와 op 끝 요약이 영어다 (등록되지 않은 원격, 잘못된 tag 이름, 일부 거부)
#[tokio::test]
async fn tag_push_errors_and_summary_are_english() {
    english();
    let core = core().await;
    let mut repo = build(Scenario::Linear(1));
    repo.add_bare_remote();
    repo.git_ok(["push", "-q", "origin", "main"]);
    repo.tag("v1", false);
    repo.git_ok(["push", "-q", "origin", "refs/tags/v1"]);
    repo.commit("moved");
    repo.git_ok(["tag", "-f", "v1"]);
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    let session = opened.session;

    let err = core
        .push_tags(session, "nope", &["v1".into()], None)
        .await
        .unwrap_err();
    assert_eq!(err.to_string(), "No such remote: nope");
    let err = core
        .push_tags(session, "origin", &["v*".into()], None)
        .await
        .unwrap_err();
    assert_eq!(err.to_string(), "Invalid tag name: \"v*\"");

    let err = core
        .delete_local_tags(session, &["nope".into()])
        .await
        .unwrap_err();
    assert_eq!(err.to_string(), "No such tag: nope");

    // 확인한 뒤 원격이 또 바뀐 원격 삭제 (expected_remote 불일치)
    let head = repo.head();
    let stale = core
        .delete_remote_tags(
            session,
            "origin",
            &[mgit_core::TagDeleteItem {
                name: "v1".into(),
                expected_remote: Some(head),
            }],
            None,
        )
        .await
        .unwrap();
    assert_eq!(stale[0].status, mgit_core::TagRefStatus::RejectedStale);
    assert_eq!(
        stale[0].message.as_deref(),
        Some("The remote tag changed after it was checked. Check again")
    );

    let op = core.begin_operation(session, "push", "push tags").unwrap();
    let op_id = op.id;
    let results = core
        .push_tags(session, "origin", &["v1".into()], Some(op))
        .await
        .unwrap();
    assert_eq!(results[0].status, mgit_core::TagRefStatus::RejectedExists);
    let events = wait_for(
        &mut rx,
        Duration::from_secs(5),
        |e| matches!(e, CoreEvent::OperationFinished { op_id: id, .. } if *id == op_id),
    )
    .await;
    let message = events
        .iter()
        .find_map(|e| match e {
            CoreEvent::OperationFinished {
                op_id: id, message, ..
            } if *id == op_id => Some(message.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(message, "Tags not processed: 1 of 1");
}

/// 일괄 amend 의 라벨과 건너뜀·실패 사유가 영어다
#[tokio::test]
async fn amend_label_and_reasons_are_english() {
    english();
    let core = core().await;
    let (root, mut a, mut b) = two_repos("amend");
    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    for repo in [&mut a, &mut b] {
        repo.write_file("x.txt", "x");
        repo.stage(&["x.txt"]);
    }
    let at = |repo: &mut TestRepo, branch: &str| AmendTarget {
        path: repo.path().display().to_string(),
        branch: branch.into(),
        head: repo.head().to_hex(),
    };
    // a 는 원격에 있고, b 는 목록에 없다
    a.git_ok(["push", "-q", "-u", "origin", "main"]);
    let targets = [at(&mut a, "main")];
    let r = core
        .folder_commit_with(
            fid,
            &[root.join("a"), root.join("b")],
            "",
            &[],
            false,
            Some(&targets),
        )
        .await
        .unwrap();
    assert_eq!(r.label, "Batch amend");
    let why = |name: &str| {
        let row = r.results.iter().find(|x| x.name == name).unwrap();
        row.skipped.clone().unwrap_or_default()
    };
    assert_eq!(
        why("a"),
        "Cannot amend a commit contained in a remote branch"
    );
    assert_eq!(why("b"), "The commit to amend was not confirmed");

    // b: 다른 branch 로 확인했음 → 분리된 HEAD → 백업 실패
    let wrong = [at(&mut b, "dev")];
    let here = [at(&mut b, "main")];
    let run = async |targets: &[AmendTarget]| {
        let r = core
            .folder_commit_with(fid, &[], "", &[], false, Some(targets))
            .await
            .unwrap();
        r.results[0].clone()
    };
    assert_eq!(
        run(&wrong).await.skipped.as_deref(),
        Some("Branch or commit changed after confirmation. Preview again.")
    );
    b.git_ok(["checkout", "-q", "--detach"]);
    assert_eq!(
        run(&here).await.skipped.as_deref(),
        Some("Cannot amend on a detached HEAD")
    );
    b.git_ok(["checkout", "-q", "main"]);
    b.git_ok(["update-ref", "refs/mgit/backup/main", "HEAD"]);
    let failed = run(&here).await;
    assert!(
        !failed.ok
            && failed
                .message
                .starts_with("Not amended because the backup could not be created"),
        "{failed:?}"
    );
    let refused = core
        .folder_commit_with(fid, &[], "m", &[], true, Some(&here))
        .await
        .unwrap_err();
    assert!(
        refused
            .to_string()
            .contains("Stage all cannot be combined with amend"),
        "{refused}"
    );
    let _ = std::fs::remove_dir_all(&root);
}

/// 일괄 push 거부의 사유와 합치고 다시 push 의 라벨·결과 문구가 영어다
#[tokio::test]
async fn rejected_push_texts_are_english() {
    english();
    let core = core().await;
    let (root, mut a, _b) = two_repos("rejected");
    // 두 번째 clone 이 원격을 앞세우고, 로컬도 한 커밋 앞선다. 보낼 곳을 다른 원격으로 바꾼다
    let url = a.git_ok(["remote", "get-url", "origin"]).trim().to_string();
    let mut other = TestRepo::init();
    other.git_ok(["remote", "add", "origin", &url]);
    other.git_ok(["fetch", "-q", "origin"]);
    other.git_ok(["checkout", "-q", "-b", "main", "--track", "origin/main"]);
    other.write_file("f1.txt", "remote\n");
    other.stage(&["f1.txt"]);
    other.commit_staged("remote change");
    other.git_ok(["push", "-q", "origin", "main"]);
    a.write_file("f1.txt", "local\n");
    a.stage(&["f1.txt"]);
    a.commit_staged("local change");
    let (sink, _rx) = collector();
    let fid = core.open_folder(&root, sink).await.unwrap().session;
    let path = root.join("a").canonicalize().unwrap();

    a.git_ok(["config", "push.default", "nothing"]);
    let pull_push = |mode| BatchOp::PullPush {
        mode,
        targets: vec![mgit_core::PullPushTarget {
            path: path.to_string_lossy().into_owned(),
            branch: "main".into(),
            upstream: "refs/remotes/origin/main".into(),
        }],
    };
    let r = core
        .folder_batch(fid, pull_push(mgit_core::PullPushMode::Rebase), &[])
        .await
        .unwrap();
    assert_eq!(r.label, "Batch rebase and push");
    assert_eq!(
        r.results[0].skipped.as_deref(),
        Some("The push target differs from the upstream. Integrate it in the repository tab.")
    );

    a.git_ok(["config", "--unset", "push.default"]);
    for (key, value) in [("user.name", "mGit Test"), ("user.email", "t@mgit.invalid")] {
        a.git_ok(["config", key, value]);
    }
    let r = core
        .folder_batch(fid, pull_push(mgit_core::PullPushMode::Merge), &[])
        .await
        .unwrap();
    assert_eq!(r.label, "Batch merge and push");
    assert_eq!(
        r.results[0].integration,
        Some(mgit_core::IntegrationOutcome::Conflicts),
        "{r:?}"
    );
    assert_eq!(r.results[0].message, "Not pushed.");
    let _ = std::fs::remove_dir_all(&root);
}

/// 테스트 휴지통 (이 테스트의 작업은 휴지통을 부르지 않는다)
struct NoTrash;

impl FsTrash for NoTrash {
    /// 부르면 실패한다
    fn trash(&self, _path: &Path) -> Result<(), String> {
        Err("unexpected trash".into())
    }
}

/// 파일 작업(Project 트리)의 입력 검사·계획 항목·실행 오류와 재시작 복구 경고가 영어다. 복구 경고는 앱 시작 때
/// (언어 적용 전) 만들어 두고 화면이 요청할 때 문구가 되므로, 만든 뒤에 정한 언어를 따른다
#[tokio::test]
async fn file_operation_texts_are_english() {
    english();
    let core = Arc::new(core().await);
    let mut repo = build(Scenario::Linear(1));
    repo.write_file("dir/x.txt", "x\n");
    repo.write_file("dir/y.txt", "old\n");
    repo.write_file("y.txt", "y\n");
    let (sink, mut rx) = collector();
    let opened = core.open_repo(repo.path(), sink).await.unwrap();
    wait_finished(&mut rx, opened.session).await;
    let session = opened.session.0;
    let at = |path: &str| FsLocation {
        session,
        path: path.into(),
    };
    let from = |path: &str| FsSource::Session {
        session,
        path: path.into(),
    };
    let request =
        |kind, sources: Vec<FsSource>, destination: Option<FsLocation>| FsOperationRequest {
            kind,
            sources,
            destination,
        };
    let temp = tempfile::tempdir().unwrap();
    let ops = FsOperations::new(temp.path().join("journal"), Arc::new(NoTrash));

    // 계획 전체를 거부하는 입력 검사
    let err = ops.grant(vec![], false).unwrap_err();
    assert_eq!(err.to_string(), "Select 1 to 1,000 files");
    let err = ops
        .prepare(
            &core,
            request(
                FsOperationKind::Rename,
                vec![from("y.txt"), from("dir/x.txt")],
                Some(at("z.txt")),
            ),
        )
        .await
        .unwrap_err();
    assert_eq!(err.to_string(), "Rename one item at a time");

    // 계획 항목의 오류: 폴더를 자기 하위로 복사
    let plan = ops
        .prepare(
            &core,
            request(FsOperationKind::Copy, vec![from("dir")], Some(at("dir"))),
        )
        .await
        .unwrap();
    assert_eq!(
        plan.items[0].error.as_deref(),
        Some("Cannot move or copy a folder into its own subfolder")
    );
    ops.cancel(&plan.id);

    // 실행 오류: 만료된 계획, 충돌을 고르지 않은 실행
    let err = ops.execute(core.clone(), "nope", vec![]).await.unwrap_err();
    assert_eq!(err.to_string(), "The file operation plan has expired");
    let plan = ops
        .prepare(
            &core,
            request(FsOperationKind::Copy, vec![from("y.txt")], Some(at("dir"))),
        )
        .await
        .unwrap();
    let result = ops.execute(core.clone(), &plan.id, vec![]).await.unwrap();
    assert_eq!(
        result.items[0].error.as_deref(),
        Some("An item with the same name exists. Choose overwrite, merge, rename, or skip")
    );

    // 재시작 복구 경고: 앱을 올리기 전 배치의 기록 둘 (목적지와 복구본이 모두 남음 · 경로가 맞지 않음)
    let dir = temp.path().canonicalize().unwrap();
    let journal = dir.join("recovery");
    std::fs::create_dir_all(&journal).unwrap();
    let backup = dir.join(".mgit-fs-backup-1-2-3");
    std::fs::write(&backup, "old").unwrap();
    std::fs::write(dir.join("kept.txt"), "new").unwrap();
    let record = |stage: PathBuf| {
        serde_json::json!({
            "stage": stage,
            "backup": backup,
            "destination": dir.join("kept.txt"),
            "destination_root": null,
            "phase": "completed",
        })
        .to_string()
    };
    std::fs::write(
        journal.join("1.json"),
        record(dir.join(".mgit-fs-stage-1-2-3")),
    )
    .unwrap();
    std::fs::write(journal.join("2.json"), record(dir.join("elsewhere/x"))).unwrap();
    let mut warnings: Vec<String> = FsOperations::new(journal.clone(), Arc::new(NoTrash))
        .recover()
        .iter()
        .map(ToString::to_string)
        .collect();
    warnings.sort();
    assert_eq!(
        warnings,
        [
            format!("Kept the backup: {}", backup.display()),
            format!(
                "The recovery record has invalid paths: {}",
                journal.join("2.json").display()
            ),
        ]
    );
}
