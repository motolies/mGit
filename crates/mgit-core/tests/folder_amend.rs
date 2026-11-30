//! 여러 저장소의 마지막 커밋 합치기(amend): 승인된 커밋만, 게시되지 않은 것만, 백업을 남기고 고친다.
//! 건너뛰거나 실패한 저장소는 HEAD·index 가 그대로이고 백업이 남지 않는다 (백업 뒤에 거부되는 hook·빈 커밋만 백업이 남는다)
#![allow(clippy::unwrap_used)]
// unix 전용 테스트만 쓰는 import·도우미는 다른 OS 빌드에서 쓰이지 않는다
#![cfg_attr(not(unix), allow(unused_imports, dead_code))]

mod common;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use common::{collector, core, core_on};
use mgit_core::{
    AmendBlock, AmendPreview, AmendTarget, BatchResult, Core, CoreEvent, RepoCommitMessage,
    RepoResult, SessionId,
};
use mgit_git::{RunnerConfig, TokioGitRunner};
use mgit_model::{
    BoxFuture, GitError, GitOutput, GitRequest, GitRunner, GitStream, GitVersion, OutputSink,
};
use mgit_testkit::TestRepo;

// ───────────── 도우미 ─────────────

/// 커밋 둘이 있는 저장소를 만든다
fn repo_at(path: &Path) -> TestRepo {
    std::fs::create_dir_all(path).unwrap();
    let mut r = TestRepo::at(path);
    r.git_ok(["init", "-q", "-b", "main"]);
    r.commit("first");
    r.commit("second\n\n본문 줄");
    r
}

/// 새 파일 하나를 stage 한다
fn stage(repo: &mut TestRepo, name: &str) {
    repo.write_file(name, name);
    repo.stage(&[name]);
}

/// 이름의 저장소들이 든 폴더. 저장소마다 파일 하나가 stage 돼 있다
struct Fixture {
    _dir: tempfile::TempDir,
    root: PathBuf,
    repos: Vec<TestRepo>,
}

impl Fixture {
    /// 저장소들을 만든다
    fn new(names: &[&str]) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let repos = names
            .iter()
            .map(|name| {
                let mut r = repo_at(&root.join(name));
                stage(&mut r, "staged.txt");
                r
            })
            .collect();
        Fixture {
            _dir: dir,
            root,
            repos,
        }
    }

    /// 이름의 저장소 경로
    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }

    /// 폴더를 연다
    async fn open(&self, core: &Core) -> SessionId {
        let (sink, _rx) = collector();
        core.open_folder(&self.root, sink).await.unwrap().session
    }
}

/// HEAD 가 가리키는 것·커밋·index·백업의 지금 모양 (바뀌지 않았는지 견준다)
#[derive(Debug, PartialEq, Eq)]
struct Snapshot {
    head: String,
    log: String,
    index: String,
    backups: Vec<String>,
}

/// 지금 모양을 읽는다
fn snapshot(repo: &mut TestRepo) -> Snapshot {
    let text = |repo: &mut TestRepo, args: &[&str]| {
        String::from_utf8_lossy(&repo.git(args).stdout)
            .trim()
            .to_string()
    };
    Snapshot {
        head: text(repo, &["symbolic-ref", "-q", "HEAD"]),
        log: text(repo, &["log", "--format=%H %P", "-n", "20"]),
        index: text(repo, &["ls-files", "-s"]),
        backups: backups(repo),
    }
}

/// 백업 ref 의 `이름 커밋` 목록
fn backups(repo: &mut TestRepo) -> Vec<String> {
    repo.git_ok([
        "for-each-ref",
        "--format=%(refname) %(objectname)",
        "refs/mgit/backup",
    ])
    .lines()
    .map(str::to_string)
    .collect()
}

/// 커밋의 값 (`format` 은 `git log` 형식)
fn field(repo: &mut TestRepo, format: &str) -> String {
    repo.git_ok(["log", "-1", &format!("--format={format}")])
        .trim_end()
        .to_string()
}

/// HEAD 까지의 커밋 수
fn count(repo: &mut TestRepo) -> String {
    repo.git_ok(["rev-list", "--count", "HEAD"])
        .trim()
        .to_string()
}

/// 미리보기 행을 그대로 승인한다 (합칠 수 있는 행만)
fn approve(rows: &[AmendPreview]) -> Vec<AmendTarget> {
    rows.iter()
        .filter(|r| r.blocked.is_none())
        .map(|r| AmendTarget {
            path: r.path.clone(),
            branch: r.branch.clone().unwrap(),
            head: r.head.clone().unwrap(),
        })
        .collect()
}

/// 지금 HEAD 로 만든 대상 (미리보기를 거치지 않고 실행 쪽 검사만 본다)
fn target(repo: &mut TestRepo, branch: &str) -> AmendTarget {
    AmendTarget {
        path: repo.path().display().to_string(),
        branch: branch.into(),
        head: repo.head().to_hex(),
    }
}

/// 공통 메시지만으로 합친다
async fn amend(
    core: &Core,
    folder: SessionId,
    repos: &[PathBuf],
    message: &str,
    targets: &[AmendTarget],
) -> BatchResult {
    core.folder_commit_with(folder, repos, message, &[], false, Some(targets))
        .await
        .unwrap()
}

/// 이름의 결과 행
fn row<'a>(result: &'a BatchResult, name: &str) -> &'a RepoResult {
    result.results.iter().find(|r| r.name == name).unwrap()
}

/// 저장소 하나의 미리보기
async fn preview_of(core: &Core, folder: SessionId, path: PathBuf) -> AmendPreview {
    let mut rows = core.folder_amend_preview(folder, &[path]).await.unwrap();
    assert_eq!(rows.len(), 1, "{rows:?}");
    rows.remove(0)
}

/// `for-each-ref --contains`(게시 확인)를 가로채는 러너. 실패시키거나, 확인 직전에 저장소를 바꾼다
struct Intercept {
    inner: TokioGitRunner,
    /// 참이면 게시 확인이 git 오류로 실패한다
    fail: Mutex<bool>,
    /// 게시 확인을 돌리기 전에 부를 것 (한 번)
    before: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl GitRunner for Intercept {
    fn version(&self) -> &GitVersion {
        self.inner.version()
    }

    fn run<'a>(&'a self, req: GitRequest) -> BoxFuture<'a, Result<GitOutput, GitError>> {
        let contains = req
            .args
            .iter()
            .any(|a| a.to_string_lossy().starts_with("--contains="));
        if contains {
            if let Some(act) = self.before.lock().unwrap().take() {
                act();
            }
            if *self.fail.lock().unwrap() {
                let args = req.display_args();
                return Box::pin(async move {
                    Err(GitError::Exit {
                        status: Some(128),
                        stderr: "fatal: bad object".into(),
                        args,
                    })
                });
            }
        }
        self.inner.run(req)
    }

    fn run_observed<'a>(
        &'a self,
        req: GitRequest,
        sink: Arc<dyn OutputSink>,
    ) -> BoxFuture<'a, Result<GitOutput, GitError>> {
        self.inner.run_observed(req, sink)
    }

    fn stream<'a>(
        &'a self,
        req: GitRequest,
    ) -> BoxFuture<'a, Result<Box<dyn GitStream>, GitError>> {
        self.inner.stream(req)
    }
}

/// 게시 확인을 가로채는 코어
async fn intercepted() -> (Core, Arc<Intercept>) {
    let runner = Arc::new(Intercept {
        inner: TokioGitRunner::new(RunnerConfig::default()).await.unwrap(),
        fail: Mutex::new(false),
        before: Mutex::new(None),
    });
    let core = core_on(Arc::clone(&runner) as Arc<dyn GitRunner>);
    (core, runner)
}

// ───────────── 합치기 ─────────────

/// 메시지 없이 합치면 저장소마다 커밋 수·부모·메시지·작성자가 그대로이고 트리만 바뀐다. 이전 HEAD 를 가리키는 백업이
/// reflog 와 함께 남고, 대상마다 ref 가 바뀌었다고 알린다
#[tokio::test]
async fn keeps_message_parents_and_author_and_leaves_a_backup() {
    let core = core().await;
    let mut f = Fixture::new(&["a", "b"]);
    let (sink, mut rx) = collector();
    let folder = core.open_folder(&f.root, sink).await.unwrap().session;
    let rows = core
        .folder_amend_preview(folder, &[f.path("b"), f.path("a")])
        .await
        .unwrap();
    assert_eq!(
        rows.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(),
        ["a", "b"]
    );
    for (row, repo) in rows.iter().zip(&mut f.repos) {
        assert_eq!(row.branch.as_deref(), Some("main"));
        assert_eq!(row.head, Some(repo.head().to_hex()));
        assert_eq!(row.subject.as_deref(), Some("second"));
        assert_eq!(row.message.as_deref(), Some("second\n\n본문 줄"));
        assert_eq!((row.blocked, row.detail.as_deref()), (None, None));
    }
    let before: Vec<_> = f
        .repos
        .iter_mut()
        .map(|r| {
            (
                r.head().to_hex(),
                count(r),
                field(r, "%P"),
                field(r, "%an %ae %at"),
                r.git_ok(["write-tree"]),
            )
        })
        .collect();

    while rx.try_recv().is_ok() {}
    let result = amend(
        &core,
        folder,
        &[f.path("a"), f.path("b")],
        " \n ",
        &approve(&rows),
    )
    .await;
    assert_eq!(result.label, "일괄 커밋 합치기");
    assert_eq!(
        (result.succeeded, result.skipped, result.failed),
        (2, 0, 0),
        "{result:?}"
    );
    for (repo, (head, commits, parents, author, tree)) in f.repos.iter_mut().zip(before) {
        assert_ne!(repo.head().to_hex(), head);
        assert_eq!(count(repo), commits);
        assert_eq!(field(repo, "%P"), parents);
        assert_eq!(field(repo, "%an %ae %at"), author);
        assert_eq!(field(repo, "%B"), "second\n\n본문 줄");
        // stage 돼 있던 것이 그대로 커밋의 트리가 됐고 index 는 깨끗하다
        assert_eq!(field(repo, "%T"), tree.trim());
        assert_eq!(repo.git_ok(["diff", "--cached", "--name-only"]), "");
        let list = backups(repo);
        assert_eq!(list.len(), 1, "{list:?}");
        let (name, oid) = list[0].split_once(' ').unwrap();
        assert!(name.starts_with("refs/mgit/backup/main/"), "{name}");
        assert_eq!(oid, head);
        assert!(
            repo.git_ok(["reflog", "show", "--format=%gs", name])
                .contains("mgit backup: amend")
        );
    }
    let mut changed = Vec::new();
    while let Ok(e) = rx.try_recv() {
        if let CoreEvent::FolderChanged { repo, refs, .. } = e {
            changed.push((repo, refs));
        }
    }
    assert!(changed.contains(&(Some(f.path("a")), true)), "{changed:?}");
    assert!(changed.contains(&(Some(f.path("b")), true)), "{changed:?}");
}

/// 메시지 순서: 저장소별 → 공통 → 기존. 공백뿐인 저장소별 메시지는 없는 것이다
#[tokio::test]
async fn message_comes_from_repo_then_common_then_old_commit() {
    let core = core().await;
    let mut f = Fixture::new(&["a", "b"]);
    let folder = f.open(&core).await;
    let own = |name: &str, message: &str| RepoCommitMessage {
        path: f.path(name),
        message: message.into(),
    };
    let per_repo = [own("a", "a 전용\n\n본문"), own("b", " \n")];
    let targets = vec![
        target(&mut f.repos[0], "main"),
        target(&mut f.repos[1], "main"),
    ];
    let result = core
        .folder_commit_with(folder, &[], "공통 제목", &per_repo, false, Some(&targets))
        .await
        .unwrap();
    assert_eq!(result.succeeded, 2, "{result:?}");
    assert_eq!(field(&mut f.repos[0], "%B"), "a 전용\n\n본문");
    assert_eq!(field(&mut f.repos[1], "%B"), "공통 제목");
    assert_eq!(count(&mut f.repos[0]), "2");

    // 공통이 비면 자기 메시지가 있는 저장소만 바뀌고 나머지는 기존 메시지다
    stage(&mut f.repos[0], "again.txt");
    stage(&mut f.repos[1], "again.txt");
    let targets = vec![
        target(&mut f.repos[0], "main"),
        target(&mut f.repos[1], "main"),
    ];
    let per_repo = [RepoCommitMessage {
        path: f.path("b"),
        message: "b 전용".into(),
    }];
    let result = core
        .folder_commit_with(folder, &[], "", &per_repo, false, Some(&targets))
        .await
        .unwrap();
    assert_eq!(result.succeeded, 2, "{result:?}");
    assert_eq!(field(&mut f.repos[0], "%B"), "a 전용\n\n본문");
    assert_eq!(field(&mut f.repos[1], "%B"), "b 전용");
}

/// 편집기를 띄우지 않는다 (기존 메시지 유지·메시지 지정 모두). `#` 으로 시작하는 줄도 그대로 남는다
#[cfg(unix)]
#[tokio::test]
async fn never_opens_an_editor() {
    let core = core().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    let marker = f.root.join("editor-ran");
    let repo = &mut f.repos[0];
    let editor = format!("touch '{}' #", marker.display());
    repo.git_ok(["config", "core.editor", &editor]);
    repo.git_ok(["config", "commit.verbose", "true"]);
    repo.git_ok([
        "commit",
        "-q",
        "--amend",
        "-m",
        "#12 제목",
        "--cleanup=verbatim",
    ]);
    stage(repo, "one.txt");
    let targets = [target(repo, "main")];
    let r = amend(&core, folder, &[], "", &targets).await;
    assert_eq!(r.succeeded, 1, "{r:?}");
    assert_eq!(field(repo, "%B"), "#12 제목");
    stage(repo, "two.txt");
    let targets = [target(repo, "main")];
    let r = amend(&core, folder, &[], "#13 새 제목", &targets).await;
    assert_eq!(r.succeeded, 1, "{r:?}");
    assert_eq!(field(repo, "%B"), "#13 새 제목");
    assert!(!marker.exists());
}

/// 병합 커밋을 합쳐도 부모 둘이 남는다
#[tokio::test]
async fn merge_commit_keeps_both_parents() {
    let core = core().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    let repo = &mut f.repos[0];
    repo.git_ok(["commit", "-q", "-m", "third"]);
    repo.git_ok(["checkout", "-q", "-b", "topic", "HEAD~1"]);
    repo.commit("topic");
    repo.git_ok(["checkout", "-q", "main"]);
    repo.merge(&["topic"], "merge topic");
    let parents = field(repo, "%P");
    assert_eq!(parents.split(' ').count(), 2);
    stage(repo, "extra.txt");
    let targets = approve(&[preview_of(&core, folder, f.root.join("a")).await]);
    let r = amend(&core, folder, &[], "", &targets).await;
    assert_eq!(r.succeeded, 1, "{r:?}");
    let repo = &mut f.repos[0];
    assert_eq!(field(repo, "%P"), parents);
    assert_eq!(field(repo, "%s"), "merge topic");
}

/// 첫 커밋(부모 없음)도 합칠 수 있다
#[tokio::test]
async fn root_commit_can_be_amended() {
    let core = core().await;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    let path = root.join("a");
    std::fs::create_dir_all(&path).unwrap();
    let mut repo = TestRepo::at(&path);
    repo.git_ok(["init", "-q", "-b", "main"]);
    repo.commit("only");
    stage(&mut repo, "more.txt");
    let (sink, _rx) = collector();
    let folder = core.open_folder(&root, sink).await.unwrap().session;
    let targets = approve(&[preview_of(&core, folder, path).await]);
    let r = amend(&core, folder, &[], "", &targets).await;
    assert_eq!(r.succeeded, 1, "{r:?}");
    assert_eq!(
        (count(&mut repo), field(&mut repo, "%P")),
        ("1".into(), String::new())
    );
}

/// 그룹 세션에서도 같다
#[tokio::test]
async fn works_in_a_group_session() {
    let core = core().await;
    let mut f = Fixture::new(&["a", "team/b"]);
    let paths = [f.path("a"), f.path("team/b")];
    let created = core.group_create("작업", &paths).unwrap();
    let (sink, _rx) = collector();
    let group = core
        .open_group(&created.group.id, sink)
        .await
        .unwrap()
        .session;
    let rows = core
        .folder_amend_preview(group, &[f.path("a"), f.path("team/b")])
        .await
        .unwrap();
    let r = amend(&core, group, &[], "", &approve(&rows)).await;
    assert_eq!(r.succeeded, 2, "{r:?}");
    for repo in &mut f.repos {
        assert_eq!(count(repo), "2");
        assert_eq!(backups(repo).len(), 1);
    }
}

/// common_dir 를 나눠 쓰는 워크트리 둘: 저마다 자기 branch 만 고치고 서로의 HEAD·index 는 그대로다
#[tokio::test]
async fn linked_worktrees_amend_only_their_own_branch() {
    let core = core().await;
    let mut f = Fixture::new(&["a"]);
    f.repos[0].git_ok(["worktree", "add", "-q", "-b", "side", "../w"]);
    let mut side = TestRepo::at(&f.path("w"));
    stage(&mut side, "side.txt");
    let folder = f.open(&core).await;
    let main_before = snapshot(&mut f.repos[0]);
    let targets = approve(&[preview_of(&core, folder, f.path("w")).await]);
    assert_eq!(targets[0].branch, "side");
    let r = amend(&core, folder, &[], "", &targets).await;
    assert_eq!((r.succeeded, r.results.len()), (1, 1), "{r:?}");
    let main_after = snapshot(&mut f.repos[0]);
    assert_eq!(
        (&main_after.head, &main_after.log, &main_after.index),
        (&main_before.head, &main_before.log, &main_before.index)
    );
    // 백업은 공유하는 저장소에 그 branch 이름으로 남는다
    assert!(
        main_after.backups[0].starts_with("refs/mgit/backup/side/"),
        "{:?}",
        main_after.backups
    );

    // 둘을 함께 합쳐도 저마다 자기 것이다
    stage(&mut side, "side2.txt");
    let rows = core
        .folder_amend_preview(folder, &[f.path("a"), f.path("w")])
        .await
        .unwrap();
    let r = amend(&core, folder, &[], "", &approve(&rows)).await;
    assert_eq!(r.succeeded, 2, "{r:?}");
    assert_eq!(field(&mut f.repos[0], "%s"), "second");
    assert!(
        f.repos[0]
            .git_ok(["ls-tree", "--name-only", "main"])
            .contains("staged.txt")
    );
    assert!(
        !f.repos[0]
            .git_ok(["ls-tree", "--name-only", "main"])
            .contains("side")
    );
}

// ───────────── 새 커밋을 만들지 않는다 ─────────────

/// 목록에 없는 저장소는 stage 된 것이 있어도 커밋하지 않고 사유와 함께 건너뛴다. 빈 목록은 아무것도 커밋하지 않는다.
/// `repos` 가 비면 "전부"가 아니라 목록의 저장소만이다
#[tokio::test]
async fn never_commits_repositories_outside_the_list() {
    let core = core().await;
    let mut f = Fixture::new(&["a", "b", "c"]);
    let folder = f.open(&core).await;
    let before: Vec<_> = f.repos.iter_mut().map(snapshot).collect();
    let why = "합칠 커밋을 확인하지 않은 저장소입니다";

    // 빈 목록 + 빈 대상, 빈 목록 + 대상 둘: 메시지가 있어도 아무것도 커밋하지 않는다
    let r = amend(&core, folder, &[], "새 메시지", &[]).await;
    assert_eq!(r.results, Vec::<RepoResult>::new());
    let r = amend(&core, folder, &[f.path("a"), f.path("b")], "새 메시지", &[]).await;
    assert_eq!(
        (r.succeeded, r.skipped, r.results.len()),
        (0, 2, 2),
        "{r:?}"
    );
    assert!(r.results.iter().all(|x| x.skipped.as_deref() == Some(why)));
    assert_eq!(f.repos.iter_mut().map(snapshot).collect::<Vec<_>>(), before);

    // 목록은 a 하나, 대상은 a·b: b 는 사유와 함께 건너뛰고 c 는 결과에도 없다
    let only_a = [target(&mut f.repos[0], "main")];
    let r = amend(
        &core,
        folder,
        &[f.path("a"), f.path("b")],
        "새 메시지",
        &only_a,
    )
    .await;
    assert_eq!(
        (r.succeeded, r.skipped, r.results.len()),
        (1, 1, 2),
        "{r:?}"
    );
    assert_eq!(row(&r, "b").skipped.as_deref(), Some(why));
    assert_eq!(field(&mut f.repos[0], "%s"), "새 메시지");
    assert_eq!(snapshot(&mut f.repos[1]), before[1]);
    assert_eq!(snapshot(&mut f.repos[2]), before[2]);

    // `repos` 가 비면 목록(b)만 본다. a·c 는 결과에도 없다
    let a_now = snapshot(&mut f.repos[0]);
    let only_b = [target(&mut f.repos[1], "main")];
    let r = amend(&core, folder, &[], "", &only_b).await;
    assert_eq!(
        r.results
            .iter()
            .map(|x| x.name.as_str())
            .collect::<Vec<_>>(),
        ["b"]
    );
    assert_eq!(r.succeeded, 1);
    assert_eq!(snapshot(&mut f.repos[0]), a_now);
    assert_eq!(snapshot(&mut f.repos[2]), before[2]);

    // 대상(c)에 없는 저장소는 목록에 있어도 고치지 않는다 ("이 저장소만")
    let b_now = snapshot(&mut f.repos[1]);
    stage(&mut f.repos[1], "more.txt");
    let b_staged = snapshot(&mut f.repos[1]);
    let both = [
        target(&mut f.repos[1], "main"),
        target(&mut f.repos[2], "main"),
    ];
    let r = amend(&core, folder, &[f.path("c")], "", &both).await;
    assert_eq!((r.succeeded, r.results.len()), (1, 1), "{r:?}");
    assert_eq!(snapshot(&mut f.repos[1]), b_staged);
    assert_eq!(b_now.log, b_staged.log);
}

/// amend 가 없으면 전과 같다: 새 커밋을 만들고, 빈 메시지는 거부한다
#[tokio::test]
async fn without_amend_it_still_creates_new_commits() {
    let core = core().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    assert!(
        core.folder_commit_with(folder, &[], " ", &[], false, None)
            .await
            .is_err()
    );
    let r = core
        .folder_commit_with(folder, &[], "새 커밋", &[], false, None)
        .await
        .unwrap();
    assert_eq!((r.label.as_str(), r.succeeded), ("일괄 커밋", 1));
    assert_eq!(count(&mut f.repos[0]), "3");
    assert!(backups(&mut f.repos[0]).is_empty());
}

/// 잘못된 요청(모두 stage 와 함께, 옵션 꼴 branch, 같은 저장소 두 번)은 아무것도 하지 않고 거부한다
#[tokio::test]
async fn refuses_malformed_requests_before_git() {
    let core = core().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    f.repos[0].write_file("loose.txt", "l");
    let before = snapshot(&mut f.repos[0]);
    let good = target(&mut f.repos[0], "main");
    let refused = core
        .folder_commit_with(
            folder,
            &[],
            "m",
            &[],
            true,
            Some(std::slice::from_ref(&good)),
        )
        .await;
    assert!(refused.is_err(), "{refused:?}");
    for bad in [
        vec![AmendTarget {
            branch: "--all".into(),
            ..good.clone()
        }],
        vec![AmendTarget {
            head: "HEAD".into(),
            ..good.clone()
        }],
        vec![good.clone(), good.clone()],
    ] {
        let refused = core
            .folder_commit_with(folder, &[], "m", &[], false, Some(&bad))
            .await;
        assert!(refused.is_err(), "{bad:?}");
    }
    assert_eq!(snapshot(&mut f.repos[0]), before);
}

// ───────────── 건너뛰기 ─────────────

/// 하나를 합쳐 보고 건너뛴 사유와 "아무것도 바뀌지 않았음"을 확인한다
async fn assert_skipped(
    core: &Core,
    folder: SessionId,
    repo: &mut TestRepo,
    target: AmendTarget,
    why: &str,
) {
    let before = snapshot(repo);
    let r = amend(core, folder, &[], "새 메시지", &[target]).await;
    assert_eq!((r.succeeded, r.skipped, r.failed), (0, 1, 0), "{r:?}");
    assert_eq!(r.results[0].skipped.as_deref(), Some(why));
    assert_eq!(snapshot(repo), before);
}

/// 커밋이 없는 저장소
#[tokio::test]
async fn skips_unborn_head() {
    let core = core().await;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    std::fs::create_dir_all(root.join("a")).unwrap();
    let mut repo = TestRepo::at(&root.join("a"));
    repo.git_ok(["init", "-q", "-b", "main"]);
    stage(&mut repo, "first.txt");
    let (sink, _rx) = collector();
    let folder = core.open_folder(&root, sink).await.unwrap().session;
    let row = preview_of(&core, folder, root.join("a")).await;
    assert_eq!(row.blocked, Some(AmendBlock::Unborn));
    assert_eq!((row.branch.as_deref(), row.head), (Some("main"), None));
    let fake = AmendTarget {
        path: root.join("a").display().to_string(),
        branch: "main".into(),
        head: "a".repeat(40),
    };
    assert_skipped(&core, folder, &mut repo, fake, "합칠 커밋이 없습니다").await;
}

/// 분리된 HEAD
#[tokio::test]
async fn skips_detached_head() {
    let core = core().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    let before = target(&mut f.repos[0], "main");
    f.repos[0].git_ok(["checkout", "-q", "--detach"]);
    let row = preview_of(&core, folder, f.path("a")).await;
    assert_eq!(row.blocked, Some(AmendBlock::Detached));
    assert_eq!(row.branch, None);
    assert_eq!(row.subject.as_deref(), Some("second"));
    assert_skipped(
        &core,
        folder,
        &mut f.repos[0],
        before,
        "분리된 HEAD 상태에서는 커밋을 합칠 수 없습니다",
    )
    .await;
}

/// 원격 브랜치에 포함된 커밋. 업스트림이 아닌 다른 원격 브랜치여도, 미리보기 뒤에 올라갔어도 막는다
#[tokio::test]
async fn skips_published_commit() {
    let core = core().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    let row = preview_of(&core, folder, f.path("a")).await;
    assert_eq!(row.blocked, None);
    let approved = approve(&[row]).remove(0);
    // 미리보기 뒤에 push 됐다 (원격 추적 브랜치가 HEAD 를 가리킨다)
    f.repos[0].git_ok(["update-ref", "refs/remotes/fork/other", "HEAD"]);
    let why = "원격 브랜치에 포함된 커밋은 합칠 수 없습니다";
    assert_skipped(&core, folder, &mut f.repos[0], approved, why).await;
    let row = preview_of(&core, folder, f.path("a")).await;
    assert_eq!(row.blocked, Some(AmendBlock::Published));
    assert_eq!(row.subject.as_deref(), Some("second"));
    // 원격 브랜치가 부모만 담고 있으면(아직 안 보낸 커밋) 합칠 수 있다
    f.repos[0].git_ok(["update-ref", "refs/remotes/fork/other", "HEAD~1"]);
    let row = preview_of(&core, folder, f.path("a")).await;
    assert_eq!(row.blocked, None);
}

/// 게시 여부를 확인하지 못하면 막는다 (미리보기에서도, 실행 때도). 실행은 미리보기의 "게시 안 됨" 을 믿지 않는다
#[tokio::test]
async fn skips_when_publication_cannot_be_checked() {
    let (core, runner) = intercepted().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    let approved = approve(&[preview_of(&core, folder, f.path("a")).await]).remove(0);
    *runner.fail.lock().unwrap() = true;
    assert_skipped(
        &core,
        folder,
        &mut f.repos[0],
        approved,
        "원격 게시 여부를 확인하지 못해 커밋을 합치지 않았습니다",
    )
    .await;
    let row = preview_of(&core, folder, f.path("a")).await;
    assert_eq!(row.blocked, Some(AmendBlock::PublishUnknown));
    assert!(row.detail.unwrap().contains("bad object"));
}

/// 미리보기 뒤 HEAD 가 바뀌었거나 다른 branch 로 옮겼으면 건너뛴다
#[tokio::test]
async fn skips_when_head_or_branch_changed_after_preview() {
    let core = core().await;
    let mut f = Fixture::new(&["a", "b"]);
    let folder = f.open(&core).await;
    let rows = core
        .folder_amend_preview(folder, &[f.path("a"), f.path("b")])
        .await
        .unwrap();
    let approved = approve(&rows);
    let why = "확인 이후 브랜치 또는 커밋이 변경되었습니다. 다시 확인하세요.";
    // a: 터미널에서 커밋했다 / b: 같은 커밋의 다른 branch 로 옮겼다
    f.repos[0].git_ok(["commit", "-q", "-m", "outside"]);
    stage(&mut f.repos[0], "later.txt");
    f.repos[1].git_ok(["checkout", "-q", "-b", "other"]);
    assert_skipped(&core, folder, &mut f.repos[0], approved[0].clone(), why).await;
    assert_skipped(&core, folder, &mut f.repos[1], approved[1].clone(), why).await;
}

/// 게시 확인이 도는 사이 밖에서 커밋하면 그 커밋을 고치지 않고 백업도 만들지 않는다
#[tokio::test]
async fn rechecks_head_after_the_publication_check() {
    let (core, runner) = intercepted().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    let approved = target(&mut f.repos[0], "main");
    let path = f.path("a");
    *runner.before.lock().unwrap() = Some(Box::new(move || {
        let mut outside = TestRepo::at(&path);
        outside.write_file("outside.txt", "o");
        outside.git_ok(["commit", "-q", "--allow-empty", "-m", "outside"]);
    }));
    let r = amend(&core, folder, &[], "새 메시지", &[approved]).await;
    assert_eq!((r.succeeded, r.skipped), (0, 1), "{r:?}");
    assert_eq!(
        r.results[0].skipped.as_deref(),
        Some("확인 이후 브랜치 또는 커밋이 변경되었습니다. 다시 확인하세요.")
    );
    assert_eq!(field(&mut f.repos[0], "%s"), "outside");
    assert!(backups(&mut f.repos[0]).is_empty());
}

/// stage 된 것이 없으면 대상이 아니다: 메시지를 바꿔도 합치지 않는다 (다시 눌러도 두 번 고치지 않는다)
#[tokio::test]
async fn skips_repository_without_staged_changes() {
    let core = core().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    f.repos[0].git_ok(["reset", "-q"]);
    let approved = target(&mut f.repos[0], "main");
    assert_skipped(
        &core,
        folder,
        &mut f.repos[0],
        approved,
        "스테이징된 변경이 없습니다",
    )
    .await;
}

/// 진행 중인 작업(병합·충돌)이 있으면 건너뛴다. 충돌 index 도 그대로다
#[tokio::test]
async fn skips_repository_with_operation_in_progress() {
    let core = core().await;
    let mut f = Fixture::new(&["a", "b"]);
    for repo in &mut f.repos {
        repo.git_ok(["commit", "-q", "-m", "third"]);
    }
    // a: 충돌한 병합, b: 충돌 없이 멈춘 병합 (MERGE_HEAD 만 있다)
    f.repos[0].prepare_conflict();
    f.repos[0].begin_merge_conflict();
    f.repos[1].git_ok(["checkout", "-q", "-b", "topic", "HEAD~1"]);
    f.repos[1].commit("topic");
    f.repos[1].git_ok(["checkout", "-q", "main"]);
    f.repos[1].git_ok(["merge", "-q", "--no-ff", "--no-commit", "topic"]);
    let folder = f.open(&core).await;
    for repo in &mut f.repos {
        let branch = repo
            .git_ok(["symbolic-ref", "--short", "HEAD"])
            .trim()
            .to_string();
        let approved = target(repo, &branch);
        let why = "진행 중인 작업이 있습니다";
        assert_skipped(&core, folder, repo, approved, why).await;
    }
}

// ───────────── 실패 ─────────────

/// 백업을 만들지 못하면 합치지 않고 그 저장소만 실패한다
#[tokio::test]
async fn backup_failure_stops_the_amend() {
    let core = core().await;
    let mut f = Fixture::new(&["a", "b"]);
    let folder = f.open(&core).await;
    // 백업 이름(`refs/mgit/backup/main/…`)의 폴더 자리에 ref 가 있으면 git 이 만들지 못한다
    f.repos[0].git_ok(["update-ref", "refs/mgit/backup/main", "HEAD~1"]);
    let before = snapshot(&mut f.repos[0]);
    let targets = [
        target(&mut f.repos[0], "main"),
        target(&mut f.repos[1], "main"),
    ];
    let r = amend(&core, folder, &[], "새 메시지", &targets).await;
    assert_eq!((r.succeeded, r.skipped, r.failed), (1, 0, 1), "{r:?}");
    let a = row(&r, "a");
    assert!(
        a.message
            .starts_with("백업을 만들지 못해 커밋을 합치지 않았습니다"),
        "{a:?}"
    );
    assert_eq!(snapshot(&mut f.repos[0]), before);
    assert_eq!(field(&mut f.repos[1], "%s"), "새 메시지");
}

/// hook 이 거부하면 그 저장소만 실패하고 나머지는 이어진다. 백업은 이미 만들었으므로 남는다 (30일 정리)
#[cfg(unix)]
#[tokio::test]
async fn hook_rejection_fails_only_that_repository() {
    let core = core().await;
    let mut f = Fixture::new(&["a", "b", "c"]);
    let folder = f.open(&core).await;
    f.repos[1].install_hook("pre-commit", "#!/bin/sh\necho '거부' >&2\nexit 1\n");
    let before = snapshot(&mut f.repos[1]);
    let targets: Vec<_> = f.repos.iter_mut().map(|r| target(r, "main")).collect();
    let r = amend(&core, folder, &[], "", &targets).await;
    assert_eq!((r.succeeded, r.skipped, r.failed), (2, 0, 1), "{r:?}");
    assert!(row(&r, "b").message.contains("거부"), "{r:?}");
    let after = snapshot(&mut f.repos[1]);
    assert_eq!(
        (&after.head, &after.log, &after.index),
        (&before.head, &before.log, &before.index)
    );
    assert_eq!(after.backups.len(), 1);
    assert!(after.backups[0].ends_with(&targets[1].head));
    for i in [0, 2] {
        assert_eq!(count(&mut f.repos[i]), "2");
        assert_ne!(f.repos[i].head().to_hex(), targets[i].head);
    }
}

/// 합치면 빈 커밋이 되는 경우 git 이 거부한다: HEAD·index 는 그대로다
#[tokio::test]
async fn amend_that_would_become_empty_fails() {
    let core = core().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    // 마지막 커밋이 더한 파일을 지우고 stage 한다 → 합치면 부모와 같아진다
    f.repos[0].git_ok(["reset", "-q"]);
    f.repos[0].git_ok(["rm", "-q", "--cached", "f2.txt"]);
    let before = snapshot(&mut f.repos[0]);
    let approved = target(&mut f.repos[0], "main");
    let r = amend(&core, folder, &[], "", &[approved]).await;
    assert_eq!((r.succeeded, r.failed), (0, 1), "{r:?}");
    assert!(!r.results[0].message.is_empty());
    let after = snapshot(&mut f.repos[0]);
    assert_eq!(
        (&after.head, &after.log, &after.index),
        (&before.head, &before.log, &before.index)
    );
    assert_eq!(after.backups.len(), 1);
}

/// 여러 사정이 섞여도 되는 저장소만 합쳐지고 저마다 사유가 남는다
#[tokio::test]
async fn mixed_batch_amends_what_it_can() {
    let core = core().await;
    let mut f = Fixture::new(&["moved", "none", "ok1", "ok2", "pushed"]);
    let folder = f.open(&core).await;
    let targets: Vec<_> = f.repos.iter_mut().map(|r| target(r, "main")).collect();
    f.repos[0].git_ok(["commit", "-q", "-m", "outside"]);
    stage(&mut f.repos[0], "more.txt");
    f.repos[1].git_ok(["reset", "-q"]);
    f.repos[4].git_ok(["update-ref", "refs/remotes/origin/main", "HEAD"]);
    let before: Vec<_> = f.repos.iter_mut().map(snapshot).collect();
    let r = amend(&core, folder, &[], "고침", &targets).await;
    assert_eq!((r.succeeded, r.skipped, r.failed), (2, 3, 0), "{r:?}");
    for (i, name) in ["moved", "none", "ok1", "ok2", "pushed"].iter().enumerate() {
        let skipped = row(&r, name).skipped.is_some();
        assert_eq!(skipped, !name.starts_with("ok"), "{name}");
        if skipped {
            assert_eq!(snapshot(&mut f.repos[i]), before[i], "{name}");
        } else {
            assert_eq!(field(&mut f.repos[i], "%s"), "고침");
            assert_eq!(count(&mut f.repos[i]), "2");
        }
    }
    // 다시 누르면 성공한 저장소는 stage 된 것이 없어 두 번 고치지 않는다
    let again: Vec<_> = f.repos.iter_mut().map(|r| target(r, "main")).collect();
    let ok1 = snapshot(&mut f.repos[2]);
    let r = amend(&core, folder, &[f.path("ok1")], "또 고침", &again).await;
    assert_eq!((r.succeeded, r.skipped), (0, 1), "{r:?}");
    assert_eq!(snapshot(&mut f.repos[2]), ok1);
}

/// 잠금 안의 차례: HEAD 확인 → 게시 확인 → HEAD 확인 → 백업 → amend. 사이에 다른 쓰기가 없다
#[tokio::test]
async fn confirms_then_backs_up_then_amends_in_order() {
    let core = core().await;
    let mut f = Fixture::new(&["a"]);
    let folder = f.open(&core).await;
    let approved = target(&mut f.repos[0], "main");
    let before = core.command_log_recent(usize::MAX).len();
    let r = amend(&core, folder, &[], "", &[approved]).await;
    assert_eq!(r.succeeded, 1, "{r:?}");
    let seen: Vec<String> = common::ran_since(&core, before)
        .into_iter()
        .filter(|s| ["symbolic-ref", "for-each-ref", "update-ref", "commit"].contains(&s.as_str()))
        .collect();
    assert_eq!(
        seen,
        [
            "symbolic-ref",
            "for-each-ref",
            "symbolic-ref",
            "update-ref",
            "commit"
        ]
    );
}

// ───────────── 미리보기 ─────────────

/// 한 저장소를 읽지 못해도 나머지는 그대로 온다. 빈 목록은 아무것도 읽지 않고, 폴더 밖 저장소는 거부한다.
/// 읽기만 하므로 저장소는 그대로다
#[tokio::test]
async fn preview_is_per_repository_and_read_only() {
    let core = core().await;
    let mut f = Fixture::new(&["a", "b"]);
    let folder = f.open(&core).await;
    let before: Vec<_> = f.repos.iter_mut().map(snapshot).collect();
    assert_eq!(core.folder_amend_preview(folder, &[]).await.unwrap(), []);
    assert!(
        core.folder_amend_preview(folder, &[f.root.join("nope")])
            .await
            .is_err()
    );
    let seen = core.command_log_recent(usize::MAX).len();
    let rows = core
        .folder_amend_preview(folder, &[f.path("a"), f.path("b")])
        .await
        .unwrap();
    assert!(rows.iter().all(|r| r.blocked.is_none()), "{rows:?}");
    let ran = common::ran_since(&core, seen);
    assert!(
        ran.iter().all(|c| {
            [
                "rev-parse",
                "symbolic-ref",
                "log",
                "for-each-ref",
                "merge-base",
            ]
            .contains(&c.as_str())
        }),
        "{ran:?}"
    );
    assert_eq!(f.repos.iter_mut().map(snapshot).collect::<Vec<_>>(), before);

    // b 가 열어 둔 뒤 저장소가 아니게 됐다
    std::fs::rename(f.path("b").join(".git"), f.root.join("gone")).unwrap();
    let rows = core
        .folder_amend_preview(folder, &[f.path("a"), f.path("b")])
        .await
        .unwrap();
    assert_eq!(rows[0].blocked, None);
    assert_eq!(rows[1].blocked, Some(AmendBlock::ReadFailed));
    assert!(rows[1].detail.is_some(), "{rows:?}");
    assert_eq!((&rows[1].name[..], &rows[1].head), ("b", &None));
}
