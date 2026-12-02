use std::path::{Path, PathBuf};

use mgit_model::{
    CommitGraphStatus, FoundRepo, GitError, GitRequest, GitRunner, ObjectFormat, RepoKind,
};

/// `rev-parse` 로 알아낸 저장소 위치
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Discovered {
    pub work_tree: PathBuf,
    pub git_dir: PathBuf,
    pub common_dir: PathBuf,
    pub object_format: ObjectFormat,
}

/// 경로가 속한 저장소를 판별한다. 저장소 안의 하위 폴더를 줘도 최상위를 찾는다.
/// bare 저장소와 SHA-256 저장소는 `Unsupported`
pub async fn discover(runner: &dyn GitRunner, path: &Path) -> Result<Discovered, GitError> {
    let req = GitRequest::new(
        path,
        [
            "rev-parse",
            "--path-format=absolute",
            "--show-toplevel",
            "--git-dir",
            "--git-common-dir",
            "--show-object-format",
        ],
    );
    let args = req.display_args();
    let out = runner.run(req).await?;
    if !out.exit.success() {
        let stderr = out.exit.stderr.to_ascii_lowercase();
        if stderr.contains("not a git repository") {
            return Err(GitError::NotARepository(path.to_path_buf()));
        }
        if stderr.contains("must be run in a work tree")
            || stderr.contains("this operation must be run in a work tree")
        {
            return Err(GitError::Unsupported(bare_repository()));
        }
        return Err(GitError::Exit {
            status: out.exit.status,
            stderr: out.exit.stderr,
            args,
        });
    }
    let text = out.stdout_lossy();
    let mut lines = text.lines();
    let work_tree = PathBuf::from(lines.next().unwrap_or_default());
    let git_dir = PathBuf::from(lines.next().unwrap_or_default());
    let common_dir = PathBuf::from(lines.next().unwrap_or_default());
    let object_format = match lines.next().unwrap_or_default().trim() {
        "sha1" => ObjectFormat::Sha1,
        "sha256" => return Err(GitError::Unsupported("sha256 object format".into())),
        other => return Err(GitError::Unsupported(format!("object format {other}"))),
    };
    if work_tree.as_os_str().is_empty() {
        return Err(GitError::Unsupported(bare_repository()));
    }
    Ok(Discovered {
        work_tree,
        git_dir,
        common_dir,
        object_format,
    })
}

/// bare 저장소를 지원하지 않는다는 사유 (`GitError::Unsupported` 에 싣는 대상 설명, 지금 언어)
fn bare_repository() -> String {
    mgit_l10n::pick("bare 저장소", "bare repository").into()
}

/// 폴더 바로 아래(깊이 1)의 하위 저장소를 찾는다. `.git` 이 디렉터리든 파일(워크트리·서브모듈)이든
/// 저장소로 본다. 멀티 저장소 폴더 판별(REPO-01)에 쓰며, 정렬된 경로를 돌려준다
pub fn find_child_repos(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut repos: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|child| child.is_dir() && child.join(".git").exists())
        .collect();
    repos.sort();
    repos
}

/// commit-graph 파일이 있는지 (`objects/info/commit-graph` 또는 chain 파일)
pub fn detect_commit_graph(common_dir: &Path) -> CommitGraphStatus {
    let info = common_dir.join("objects").join("info");
    let present = info.join("commit-graph").is_file()
        || info
            .join("commit-graphs")
            .join("commit-graph-chain")
            .is_file();
    CommitGraphStatus { present }
}

/// 저장소가 아니면 스캔이 들어가지 않는 디렉터리 이름 (빌드 산출물·의존성). 그 자체가 저장소면 찾는다
pub const SCAN_SKIP_DIRS: &[&str] = &[
    "node_modules",
    "target",
    "build",
    "dist",
    "out",
    ".gradle",
    ".idea",
    ".vscode",
    ".cache",
    ".venv",
    "venv",
    "__pycache__",
    "vendor",
    "Pods",
    "DerivedData",
];

/// 디렉터리가 저장소면 종류를 돌려준다. `.git` 파일의 `gitdir:` 경로로 워크트리·서브모듈을 가른다
pub fn classify_repo_dir(dir: &Path) -> Option<RepoKind> {
    let dot = dir.join(".git");
    if dot.is_dir() {
        return Some(RepoKind::Standalone);
    }
    if !dot.is_file() {
        return None;
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    let target = text
        .trim()
        .strip_prefix("gitdir:")?
        .trim()
        .replace('\\', "/");
    if target.contains("/worktrees/") {
        Some(RepoKind::Worktree)
    } else if target.contains("/modules/") {
        Some(RepoKind::Submodule)
    } else {
        Some(RepoKind::Standalone)
    }
}

/// 저장소 스캔 결과. 읽지 못한 폴더를 함께 알려, 그 아래의 저장소를 없어진 것으로 보지 않게 한다
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RepoScan {
    /// 찾은 저장소 (경로 순)
    pub repos: Vec<FoundRepo>,
    /// 있는데 다 읽지 못한 폴더 (권한·입출력 오류). 루트를 읽지 못하면 이유와 상관없이 루트가 들어간다
    pub unreadable: Vec<PathBuf>,
}

/// 입출력 오류가 "대상이 없다"는 뜻인지. 경로 중간이 폴더가 아닌 것도 없는 것이다
pub fn is_gone(error: &std::io::Error) -> bool {
    use std::io::ErrorKind;
    matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory)
}

/// 저장소가 아닌 폴더일 때 스캔이 내려가지 않는 이름인지 (숨김 이름·`SCAN_SKIP_DIRS`)
fn skips_descent(name: &str) -> bool {
    name.starts_with('.') || SCAN_SKIP_DIRS.contains(&name)
}

/// `root` 아래 `max_depth` 까지 저장소를 찾는다 (REPO-06, MR-01). 폴더마다 저장소인지 먼저 보므로
/// `build`·`vendor`·`.github` 같은 이름이라도 그 자체가 저장소면 어느 깊이에서든 찾는다. 저장소 안으로는
/// 들어가지 않고, 저장소가 아닌 숨김 폴더·`SCAN_SKIP_DIRS` 이름 폴더로도 내려가지 않는다
/// (`node_modules/pkg`·`.terraform/modules/m` 은 찾지 않는다). 경로 순으로 정렬
pub fn scan_repos(root: &Path, max_depth: u32) -> Vec<FoundRepo> {
    scan_repos_report(root, max_depth).repos
}

/// `scan_repos` 와 같은 스캔인데 다 읽지 못한 폴더도 돌려준다. 훑는 사이 사라진 폴더는 읽지 못한 것이 아니다
/// (루트는 예외 — 루트가 없으면 아래를 판단할 수 없다)
pub fn scan_repos_report(root: &Path, max_depth: u32) -> RepoScan {
    // 최근 목록·세션 경로와 맞추기 위해 정규화한다 (macOS /var → /private/var)
    let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let mut out = RepoScan::default();
    let mut frontier: Vec<(PathBuf, u32)> = vec![(root, 0)];
    while let Some((dir, depth)) = frontier.pop() {
        if depth >= max_depth {
            continue;
        }
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) => {
                if depth == 0 || !is_gone(&e) {
                    out.unreadable.push(dir);
                }
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(e) => {
                    if depth == 0 || !is_gone(&e) {
                        out.unreadable.push(dir.clone());
                    }
                    continue;
                }
            };
            let path = entry.path();
            let ft = match entry.file_type() {
                Ok(ft) => ft,
                Err(e) => {
                    if !is_gone(&e) {
                        out.unreadable.push(path);
                    }
                    continue;
                }
            };
            if !ft.is_dir() || ft.is_symlink() {
                continue;
            }
            match classify_repo_dir(&path) {
                Some(kind) => out.repos.push(FoundRepo { path, kind }),
                None if skips_descent(&entry.file_name().to_string_lossy()) => {}
                None => frontier.push((path, depth + 1)),
            }
        }
    }
    out.repos.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// `root` 기준 상대 경로에 `.git` 폴더만 있는 저장소를 만든다 (스캔은 git 을 돌리지 않는다)
    fn fake_repo(root: &Path, rel: &str) -> PathBuf {
        let path = root.join(rel);
        std::fs::create_dir_all(path.join(".git")).unwrap();
        path
    }

    /// 찾은 경로들
    fn paths(scan: &RepoScan) -> Vec<PathBuf> {
        scan.repos.iter().map(|r| r.path.clone()).collect()
    }

    /// 다 읽었으면 읽지 못한 폴더가 없고, 루트가 없거나 폴더가 아니면 루트를 읽지 못한 것으로 알린다
    #[test]
    fn scan_reports_only_an_unreadable_root() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let a = fake_repo(&root, "a");
        let deep = fake_repo(&root, "_worktrees/task/a");
        let scan = scan_repos_report(&root, 3);
        assert_eq!(paths(&scan), vec![deep, a]);
        assert!(scan.unreadable.is_empty(), "{scan:?}");

        let missing = root.join("missing");
        assert_eq!(scan_repos_report(&missing, 3).unreadable, vec![missing]);
        let file = root.join("file.txt");
        std::fs::write(&file, "x").unwrap();
        assert_eq!(scan_repos_report(&file, 3).unreadable, vec![file]);
    }

    /// 권한이 없어 들여다보지 못한 폴더를 알리고 나머지는 그대로 찾는다. root 로 돌면 건너뛴다
    #[cfg(unix)]
    #[test]
    fn scan_reports_denied_folders_and_keeps_scanning() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let a = fake_repo(&root, "a");
        fake_repo(&root, "locked/b");
        let locked = root.join("locked");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        let scan = scan_repos_report(&root, 3);
        let ignored = std::fs::read_dir(&locked).is_ok();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        if ignored {
            eprintln!("권한을 무시하는 사용자(root)로 돌아 건너뛴다");
            return;
        }
        assert_eq!(paths(&scan), vec![a]);
        assert_eq!(scan.unreadable, vec![locked]);
        assert_eq!(scan_repos(&root, 3).len(), 2, "되돌리면 다시 찾는다");
    }

    /// 저장소인지 먼저 본다: 제외·숨김 이름이라도 그 자체가 저장소면 어느 깊이에서든 찾고,
    /// 저장소가 아닌 그런 폴더로는 내려가지 않는다
    #[test]
    fn scan_finds_repos_named_like_skipped_or_hidden_dirs() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        let mut expected = vec![
            fake_repo(&root, "build"),
            fake_repo(&root, "vendor"),
            fake_repo(&root, "dist"),
            fake_repo(&root, ".github"),
            fake_repo(&root, "team/.github"),
            fake_repo(&root, "team/apps/.config"),
        ];
        expected.sort();
        for below_skipped in [
            "node_modules/pkg",
            "target/x",
            ".terraform/modules/m",
            ".git/modules/x",
        ] {
            fake_repo(&root, below_skipped);
        }
        let scan = scan_repos_report(&root, 3);
        assert_eq!(paths(&scan), expected);
        assert!(scan.unreadable.is_empty(), "{scan:?}");
    }

    /// 깊이 1 스캔은 멀티 저장소 판별(`find_child_repos`)과 같은 저장소를 찾는다
    #[test]
    fn depth_one_scan_matches_child_repos() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().canonicalize().unwrap();
        for rel in [
            "a",
            "build",
            "dist",
            ".github",
            "node_modules/pkg",
            "plain/b",
        ] {
            fake_repo(&root, rel);
        }
        std::fs::create_dir_all(root.join(".cache")).unwrap();
        let children = find_child_repos(&root);
        assert_eq!(children.len(), 4, "{children:?}");
        assert_eq!(paths(&scan_repos_report(&root, 1)), children);
    }
}
