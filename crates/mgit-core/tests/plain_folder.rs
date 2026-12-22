//! 저장소가 하나도 없는 일반 폴더의 폴더 세션 계약과 저장소 최상위 판별 (일반 폴더 열기)
#![allow(clippy::unwrap_used)]

mod common;

use std::path::Path;
use std::sync::Arc;

use common::{collector, core, core_watching, isolated_core};
use mgit_core::{
    Core, CoreError, CoreEvent, FsEditableFile, FsFile, FsLocation, FsOperationKind,
    FsOperationRequest, FsOperations, FsSaveResult, FsTrash, SearchFilter, SearchPattern,
    SessionId, WorkspaceSearchQuery,
};
use mgit_model::CancelToken;
use mgit_testkit::{Scenario, TestRepo, build};

/// 휴지통을 쓰지 않는 파일 작업용
struct NoTrash;

impl FsTrash for NoTrash {
    /// 부르면 안 된다
    fn trash(&self, _path: &Path) -> Result<(), String> {
        Err("휴지통을 쓰지 않는다".into())
    }
}

/// `.gitignore` 와 하위 폴더가 있는, 저장소가 아닌 폴더를 만든다
fn plain_dir() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("docs")).unwrap();
    std::fs::write(dir.path().join("note.txt"), "첫 줄\nneedle here\n").unwrap();
    std::fs::write(dir.path().join("docs/guide.md"), "# needle\n").unwrap();
    std::fs::write(dir.path().join(".gitignore"), "ignored.txt\n").unwrap();
    std::fs::write(dir.path().join("ignored.txt"), "needle\n").unwrap();
    dir
}

/// 폴더를 열고 세션 id 를 돌려준다. 저장소는 없어야 한다
async fn open_plain(core: &Core, path: &Path) -> SessionId {
    let opened = core.open_folder(path, collector().0).await.unwrap();
    assert!(opened.repos.is_empty(), "{:?}", opened.repos);
    assert!(opened.group.is_none());
    assert_eq!(opened.path, path.canonicalize().unwrap());
    opened.session
}

/// 내용 검색에 걸린 파일 경로 (정렬)
async fn hits(core: &Core, session: SessionId, text: &str) -> Vec<String> {
    let query = WorkspaceSearchQuery {
        pattern: SearchPattern {
            text: text.into(),
            ..Default::default()
        },
        filter: SearchFilter {
            recursive: true,
            ..Default::default()
        },
        drafts: Vec::new(),
    };
    let found = core
        .workspace_search(session, query, CancelToken::default())
        .await
        .unwrap();
    assert!(found.problem.is_none(), "{:?}", found.problem);
    assert!(found.hits.iter().all(|h| h.repo.is_none()));
    let mut paths: Vec<_> = found.hits.into_iter().map(|h| h.path).collect();
    paths.sort();
    paths
}

/// 저장소가 없어도 세션이 열리고 나열·읽기·새 파일·저장·내용 검색·파일 이름 목록이 모두 동작한다
#[tokio::test]
async fn folder_without_repos_lists_reads_writes_and_searches() {
    let dir = plain_dir();
    let core = Arc::new(core().await);
    let session = open_plain(&core, dir.path()).await;

    // 나열
    let names = |listing: mgit_core::FsListing| -> Vec<String> {
        let mgit_core::FsListing::Listed { entries, .. } = listing else {
            panic!("나열돼야 한다: {listing:?}");
        };
        entries.into_iter().map(|e| e.name).collect()
    };
    let top = names(core.fs_list_dir(session, "", None).await.unwrap());
    for name in ["docs", "note.txt", ".gitignore", "ignored.txt"] {
        assert!(top.contains(&name.to_owned()), "{name}: {top:?}");
    }
    assert_eq!(
        names(core.fs_list_dir(session, "docs", None).await.unwrap()),
        ["guide.md"]
    );

    // 읽기
    let read = core.fs_read_file(session, "docs/guide.md").await.unwrap();
    assert!(
        matches!(&read, FsFile::Text { text, .. } if text == "# needle\n"),
        "{read:?}"
    );

    // 새 파일
    let journal = tempfile::tempdir().unwrap();
    let ops = FsOperations::new(journal.path().join("journal"), Arc::new(NoTrash));
    let plan = ops
        .prepare(
            &core,
            FsOperationRequest {
                kind: FsOperationKind::CreateFile,
                sources: vec![],
                destination: Some(FsLocation {
                    session: session.0,
                    path: "docs/new.txt".into(),
                }),
            },
        )
        .await
        .unwrap();
    ops.execute(Arc::clone(&core), &plan.id, vec![])
        .await
        .unwrap();
    assert!(dir.path().join("docs/new.txt").is_file());

    // 저장
    let FsEditableFile::Text { revision, .. } = core
        .fs_read_editable_file(session, "docs/new.txt")
        .await
        .unwrap()
    else {
        panic!("편집 가능한 텍스트여야 한다");
    };
    let saved = core
        .fs_save_file(session, "docs/new.txt", &revision, "fresh needle\n")
        .await
        .unwrap();
    assert!(matches!(saved, FsSaveResult::Saved { .. }), "{saved:?}");
    assert_eq!(
        std::fs::read_to_string(dir.path().join("docs/new.txt")).unwrap(),
        "fresh needle\n"
    );

    // 내용 찾기와 파일 이름 찾기의 후보: 저장소가 아니어도 `.gitignore` 를 따른다
    assert_eq!(
        hits(&core, session, "needle").await,
        ["docs/guide.md", "docs/new.txt", "note.txt"]
    );
    let listed = core
        .workspace_files(session, CancelToken::default())
        .await
        .unwrap();
    assert!(listed.repos.is_empty(), "{:?}", listed.repos);
    for file in ["docs/guide.md", "docs/new.txt", "note.txt"] {
        assert!(
            listed.files.contains(&file.to_owned()),
            "{:?}",
            listed.files
        );
    }
    assert!(!listed.files.contains(&"ignored.txt".to_owned()));
}

/// 저장소가 없을 때 요약·재스캔·자동 fetch 재설정·닫기가 오류 없이 빈 결과다
#[tokio::test]
async fn folder_without_repos_has_quiet_git_reads() {
    let dir = plain_dir();
    let core = core_watching().await;
    let session = open_plain(&core, dir.path()).await;
    assert!(
        core.folder_summaries(session, &[])
            .await
            .unwrap()
            .is_empty()
    );
    assert!(core.folder_rescan(session).await.unwrap().is_empty());
    assert!(
        core.folder_rescan_changed(session)
            .await
            .unwrap()
            .is_empty()
    );
    core.close_folder(session).unwrap();
}

/// 자동 fetch 가 돌아도 저장소가 없으면 결과·콘솔 이벤트를 보내지 않는다
#[tokio::test]
async fn auto_fetch_without_repos_emits_nothing() {
    let dir = plain_dir();
    let core = core().await;
    core.set_auto_fetch_interval(Some(std::time::Duration::from_millis(20)));
    let (sink, mut rx) = collector();
    let opened = core.open_folder(dir.path(), sink).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let mut events: Vec<CoreEvent> = Vec::new();
    while let Ok(event) = rx.try_recv() {
        events.push(event);
    }
    assert!(events.is_empty(), "{events:?}");
    core.close_folder(opened.session).unwrap();
}

/// 저장소 최상위만 참이다: 일반 폴더·저장소의 하위 폴더·빈 `.git`·없는 경로는 거짓이고, 워크트리는 참이다
#[tokio::test]
async fn probe_tells_only_work_tree_tops_apart() {
    let core = core().await;
    let probe = async |path: &Path| core.probe_repo_root(path).await.unwrap();

    let dir = plain_dir();
    let plain = probe(dir.path()).await;
    assert!(!plain.repository && plain.gitignore, "{plain:?}");
    let docs = probe(&dir.path().join("docs")).await;
    assert!(!docs.repository && !docs.gitignore, "{docs:?}");
    assert!(!probe(&dir.path().join("missing")).await.repository);

    let mut repo = build(Scenario::Linear(1));
    let top = probe(repo.path()).await;
    assert!(top.repository && !top.gitignore, "{top:?}");
    let sub = repo.path().join("sub");
    std::fs::create_dir(&sub).unwrap();
    assert!(!probe(&sub).await.repository, "하위 폴더는 최상위가 아니다");
    // 이름만 있는 `.git` 은 상위 저장소가 잡히므로 경로 비교가 막는다
    std::fs::create_dir(sub.join(".git")).unwrap();
    assert!(!probe(&sub).await.repository, "빈 .git 은 저장소가 아니다");

    let wt = tempfile::tempdir().unwrap();
    let wt = repo.add_worktree(&wt.path().join("wt").to_string_lossy(), Some("wt-x"));
    assert!(probe(&wt).await.repository, "워크트리도 최상위다");
}

/// 폴더 세션의 루트가 저장소가 되면 다시 열지 않아도 참으로 바뀐다. 닫힌 세션은 오류다
#[tokio::test]
async fn folder_probe_follows_git_init_in_the_root() {
    let dir = plain_dir();
    let core = core().await;
    let session = open_plain(&core, dir.path()).await;
    assert!(!core.folder_probe_root(session).await.unwrap().repository);

    TestRepo::at(dir.path()).git_ok(["init", "-q", "-b", "main"]);
    let after = core.folder_probe_root(session).await.unwrap();
    assert!(after.repository && after.gitignore, "{after:?}");
    // 루트 자신은 하위 저장소 목록에 들지 않는다
    assert!(core.folder_rescan(session).await.unwrap().is_empty());

    core.close_folder(session).unwrap();
    assert!(matches!(
        core.folder_probe_root(session).await,
        Err(CoreError::SessionNotFound(_))
    ));
}

/// 가상 그룹은 루트가 없어 멤버가 저장소여도 거짓이다
#[tokio::test]
async fn folder_probe_is_false_for_a_group() {
    let repo = build(Scenario::Linear(1));
    let core = isolated_core(&repo).await;
    let made = core
        .group_create("묶음", &[repo.path().to_path_buf()])
        .unwrap();
    let opened = core
        .open_group(&made.group.id, collector().0)
        .await
        .unwrap();
    assert!(!opened.repos.is_empty());
    let probe = core.folder_probe_root(opened.session).await.unwrap();
    assert!(!probe.repository && !probe.gitignore, "{probe:?}");
}

/// `.gitignore` 가 있는데 템플릿을 고르면 초기화 전에 거부하고, 내용도 그대로다. 대상이 없는 링크도 마찬가지다
#[tokio::test]
async fn init_refuses_a_template_over_an_existing_gitignore() {
    let dir = plain_dir();
    let core = core().await;
    let result = core.init_repo(dir.path(), "main", Some("rust")).await;
    assert!(matches!(result, Err(CoreError::Invalid(_))), "{result:?}");
    assert!(!dir.path().join(".git").exists());
    assert_eq!(
        std::fs::read_to_string(dir.path().join(".gitignore")).unwrap(),
        "ignored.txt\n"
    );

    #[cfg(unix)]
    {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("elsewhere");
        std::os::unix::fs::symlink(&target, dir.path().join(".gitignore")).unwrap();
        let result = core.init_repo(dir.path(), "main", Some("rust")).await;
        assert!(matches!(result, Err(CoreError::Invalid(_))), "{result:?}");
        assert!(!target.exists() && !dir.path().join(".git").exists());
    }
}

/// 모르는 템플릿이면 `.git` 도 폴더도 만들지 않는다
#[tokio::test]
async fn init_checks_the_template_before_creating_anything() {
    let dir = tempfile::tempdir().unwrap();
    let core = core().await;
    let fresh = dir.path().join("fresh");
    for path in [dir.path(), fresh.as_path()] {
        let result = core.init_repo(path, "main", Some("nope")).await;
        assert!(matches!(result, Err(CoreError::Invalid(_))), "{result:?}");
        assert!(!path.join(".git").exists());
    }
    assert!(!fresh.exists());
}

/// 템플릿 없이 만들면 이미 있던 파일이 모두 그대로다
#[tokio::test]
async fn init_without_a_template_keeps_existing_files() {
    let dir = plain_dir();
    let core = core().await;
    let files = ["note.txt", "docs/guide.md", ".gitignore", "ignored.txt"];
    let read = || files.map(|f| std::fs::read(dir.path().join(f)).unwrap());
    let before = read();
    let created = core.init_repo(dir.path(), "trunk", None).await.unwrap();
    assert_eq!(read(), before);
    assert!(core.probe_repo_root(&created).await.unwrap().repository);
    assert_eq!(
        TestRepo::at(&created)
            .git_ok(["symbolic-ref", "--short", "HEAD"])
            .trim(),
        "trunk"
    );
}
