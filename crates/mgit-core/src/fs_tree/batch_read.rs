//! 여러 파일을 이어서 읽을 때(내용 검색)의 읽기. 파일마다 루트부터 다시 확인하는 대신 디렉터리를 한 번 확인해 연 핸들을
//! 잠시 두고, 그 핸들 기준으로 파일을 연다. 결과와 거부 규칙은 `read_file_at` 과 같다:
//!
//! - 디렉터리는 `resolve`(FS-04·05)로 확인하고, 연 핸들이 확인한 그 디렉터리인지 대조한다(FS-06). 그 뒤 경로가 링크로
//!   바뀌어도 핸들은 확인한 디렉터리만 가리키므로 루트 밖을 읽지 않는다
//! - 파일은 링크를 따라가지 않고 막히지 않게 열고, 열기 전에 본 파일과 같은지(장치·inode) 대조한다(FS-06)
//! - `.git` 은 이름(`RelPath`)과 실체(디렉터리의 `.git` 과 같은 장치·inode)로 막는다 — 파일 시스템이 `.git` 으로 취급하는
//!   다른 철자도 실체가 같다(FS-05)
//!
//! unix 가 아니면 핸들 기준으로 열 수 없어 파일마다 `read_file_at` 을 쓴다.

use std::path::Path;

use super::{FsFile, read_file_at};
use crate::CoreError;

/// 파일을 이어서 읽는다. 스레드마다 하나씩 둔다
#[derive(Default)]
pub(super) struct BatchReader {
    #[cfg(unix)]
    dirs: Vec<unix::Dir>,
}

impl BatchReader {
    /// 루트 기준 상대 경로의 파일을 읽는다 (`read_file_at` 과 같은 결과)
    #[cfg(unix)]
    pub(super) fn read(&mut self, root: &Path, path: &str) -> Result<FsFile, CoreError> {
        let rel = super::parse(path)?;
        let Some((name, parents)) = rel.components().split_last() else {
            return read_file_at(root, path);
        };
        match self.dir(root, parents, path)? {
            unix::DirState::Open(dir) => dir.read(name, path),
            unix::DirState::Missing => Ok(FsFile::Missing),
            unix::DirState::Denied => Ok(FsFile::Denied),
        }
    }

    /// 루트 기준 상대 경로의 파일을 읽는다
    #[cfg(not(unix))]
    pub(super) fn read(&mut self, root: &Path, path: &str) -> Result<FsFile, CoreError> {
        read_file_at(root, path)
    }

    /// 확인한 디렉터리. 최근에 쓴 것 몇 개만 열어 둔다 (열 수 있는 파일 수 한도가 작은 환경 — macOS GUI 앱은 256)
    #[cfg(unix)]
    fn dir(
        &mut self,
        root: &Path,
        parents: &[String],
        request: &str,
    ) -> Result<&unix::DirState, CoreError> {
        let known = self.dirs.iter().position(|dir| dir.is(root, parents));
        let recent = match known {
            Some(at) => self.dirs.remove(at),
            None => unix::Dir::open(root, parents, request)?,
        };
        self.dirs.insert(0, recent);
        self.dirs.truncate(unix::OPEN_DIRS);
        Ok(&self.dirs[0].state)
    }
}

#[cfg(unix)]
mod unix {
    use std::fs::File;
    use std::path::{Path, PathBuf};

    use rustix::fs::{AtFlags, FileType, Mode, OFlags, Stat, fstat, openat, statat};
    use rustix::io::Errno;

    use super::super::{
        CHANGED_REASON, DOT_GIT_REASON, FsEntryKind, FsFile, FsState, MIDDLE_LINK_REASON, Resolved,
        classify, fs_state, read_limited, rejected, resolve, same_file,
    };
    use crate::CoreError;

    /// 스레드마다 열어 두는 디렉터리 수
    pub(super) const OPEN_DIRS: usize = 4;

    /// 루트와 그 기준 디렉터리 하나
    pub(super) struct Dir {
        root: PathBuf,
        rel: Vec<String>,
        pub(super) state: DirState,
    }

    /// 확인한 디렉터리의 상태
    pub(super) enum DirState {
        Open(OpenDir),
        Missing,
        Denied,
    }

    /// 확인해 연 디렉터리
    pub(super) struct OpenDir {
        handle: File,
        /// 그 안의 `.git` (있으면). 다른 철자로 열어도 이것이면 거부한다
        dot_git: Option<Stat>,
    }

    impl Dir {
        /// 디렉터리를 확인하고(FS-04·05) 링크를 따라가지 않고 열어 확인한 것과 대조한다(FS-06). 링크·바뀐 경로는 거부다
        pub(super) fn open(root: &Path, rel: &[String], request: &str) -> Result<Self, CoreError> {
            Ok(Self {
                root: root.to_path_buf(),
                rel: rel.to_vec(),
                state: DirState::open(root, rel, request)?,
            })
        }

        /// 이 디렉터리인지
        pub(super) fn is(&self, root: &Path, rel: &[String]) -> bool {
            self.rel == rel && self.root.as_os_str() == root.as_os_str()
        }
    }

    impl From<FsState> for DirState {
        /// 분류 → 디렉터리 상태
        fn from(state: FsState) -> Self {
            match state {
                FsState::Missing => DirState::Missing,
                FsState::Denied => DirState::Denied,
            }
        }
    }

    impl DirState {
        /// 확인하고 연다
        fn open(root: &Path, rel: &[String], request: &str) -> Result<Self, CoreError> {
            let target = match resolve(root, rel, request)? {
                Resolved::Found(target) => target,
                Resolved::Missing => return Ok(DirState::Missing),
                Resolved::Denied => return Ok(DirState::Denied),
            };
            if target.meta.file_type().is_symlink() {
                return Err(rejected(request, MIDDLE_LINK_REASON));
            }
            if !target.meta.is_dir() {
                return Ok(DirState::Missing);
            }
            let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
            let handle = match rustix::fs::open(&target.path, flags, Mode::empty()) {
                Ok(fd) => File::from(fd),
                // 확인한 뒤 링크나 다른 것으로 바뀌었다
                Err(Errno::LOOP | Errno::NOTDIR) => return Err(rejected(request, CHANGED_REASON)),
                Err(e) => return fs_state(e.into()).map(Into::into),
            };
            if !same_file(&target.meta, &handle.metadata()?) {
                return Err(rejected(request, CHANGED_REASON));
            }
            let dot_git = statat(&handle, ".git", AtFlags::SYMLINK_NOFOLLOW).ok();
            Ok(DirState::Open(OpenDir { handle, dot_git }))
        }
    }

    impl OpenDir {
        /// 이 디렉터리의 파일 하나를 읽는다 (FS-06~08). 정규 파일만 열고, 연 것이 열기 전에 본 파일이 아니면 거부한다
        pub(super) fn read(&self, name: &str, request: &str) -> Result<FsFile, CoreError> {
            let seen = match statat(&self.handle, name, AtFlags::SYMLINK_NOFOLLOW) {
                Ok(seen) => seen,
                Err(e) => return fs_state(e.into()).map(Into::into),
            };
            if self.dot_git.as_ref().is_some_and(|git| same(git, &seen)) {
                return Err(rejected(request, DOT_GIT_REASON));
            }
            let kind = kind_of(&seen);
            if kind != FsEntryKind::File {
                return Ok(FsFile::Unsupported { kind });
            }
            self.read_seen(name, &seen, request)
        }

        /// 본 파일을 링크를 따라가지 않고 막히지 않게 열어 읽는다. 연 것이 본 파일이 아니면 거부한다 (FS-06)
        fn read_seen(&self, name: &str, seen: &Stat, request: &str) -> Result<FsFile, CoreError> {
            let flags = OFlags::RDONLY
                | OFlags::NOFOLLOW
                | OFlags::NONBLOCK
                | OFlags::NOCTTY
                | OFlags::CLOEXEC;
            let file = match openat(&self.handle, name, flags, Mode::empty()) {
                Ok(fd) => File::from(fd),
                // 본 뒤 링크로 바뀌었다: 대상을 읽지 않는다
                Err(Errno::LOOP) => {
                    return Ok(FsFile::Unsupported {
                        kind: FsEntryKind::Symlink,
                    });
                }
                Err(e) => return fs_state(e.into()).map(Into::into),
            };
            let opened = fstat(&file).map_err(|e| CoreError::Io(e.into()))?;
            let kind = kind_of(&opened);
            if kind != FsEntryKind::File {
                return Ok(FsFile::Unsupported { kind });
            }
            if !same(seen, &opened) {
                return Err(rejected(request, CHANGED_REASON));
            }
            let size = u64::try_from(opened.st_size).unwrap_or(0);
            Ok(match read_limited(&file, size)? {
                Ok(bytes) => classify(bytes, size),
                Err(large) => large,
            })
        }

        /// 시험용: 본 것을 준다 (본 뒤 바뀌는 경합을 꾸민다)
        #[cfg(test)]
        pub(super) fn see(&self, name: &str) -> Stat {
            statat(&self.handle, name, AtFlags::SYMLINK_NOFOLLOW).unwrap_or_else(|e| panic!("{e}"))
        }

        /// 시험용: 본 것으로 읽는다
        #[cfg(test)]
        pub(super) fn read_after(&self, name: &str, seen: &Stat) -> Result<FsFile, CoreError> {
            self.read_seen(name, seen, name)
        }
    }

    /// 같은 파일인지 (장치·inode)
    fn same(a: &Stat, b: &Stat) -> bool {
        a.st_dev == b.st_dev && a.st_ino == b.st_ino
    }

    /// 링크를 따라가지 않는 파일 종류
    fn kind_of(stat: &Stat) -> FsEntryKind {
        match FileType::from_raw_mode(stat.st_mode) {
            FileType::RegularFile => FsEntryKind::File,
            FileType::Directory => FsEntryKind::Dir,
            FileType::Symlink => FsEntryKind::Symlink,
            _ => FsEntryKind::Other,
        }
    }
}

#[cfg(all(test, unix))]
#[allow(clippy::unwrap_used)]
mod tests {
    use std::os::unix::fs::symlink;

    use super::super::FsEntryKind;
    use super::*;

    /// 시험용 루트 `tmp/root` 와 루트 밖 `tmp/outside`
    fn fixture() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let (root, outside) = (dir.path().join("root"), dir.path().join("outside"));
        for (path, body) in [
            ("root/a/b/c.txt", "MARK"),
            ("root/a/d.txt", "MARK"),
            ("root/top.txt", "MARK"),
            ("root/.git/config", "SECRET"),
            ("root/a/.git/HEAD", "SECRET"),
            ("outside/b/c.txt", "SECRET"),
            ("outside/d.txt", "SECRET"),
        ] {
            let file = dir.path().join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, body).unwrap();
        }
        std::fs::write(root.join("bin"), b"a\0b").unwrap();
        std::fs::write(root.join("bad"), b"\xff\xfe\xfd").unwrap();
        std::fs::write(root.join("big"), vec![b'a'; 1024 * 1024 + 1]).unwrap();
        symlink(&outside, root.join("out-dir")).unwrap();
        symlink(outside.join("d.txt"), root.join("out-file")).unwrap();
        symlink("a", root.join("in-dir")).unwrap();
        symlink("nowhere", root.join("broken")).unwrap();
        symlink(".git", root.join("git-link")).unwrap();
        (dir, root, outside)
    }

    /// 파일마다 루트부터 확인하는 읽기와 결과·거부가 같다 (한 번 연 디렉터리를 다시 쓸 때도)
    #[test]
    fn reads_like_read_file_at() {
        let (_dir, root, _) = fixture();
        let requests = [
            "top.txt",
            "a/d.txt",
            "a/b/c.txt",
            "a/b",
            "a",
            "bin",
            "bad",
            "big",
            "nope",
            "a/nope",
            "nope/x",
            "top.txt/x",
            "a/b/c.txt/x/y",
            "out-dir",
            "out-dir/d.txt",
            "out-dir/b/c.txt",
            "in-dir/d.txt",
            "in-dir/b/c.txt",
            "out-file",
            "broken",
            "git-link",
            "git-link/config",
            ".git",
            ".git/config",
            "a/.GIT/HEAD",
            "../outside/d.txt",
            "a/../top.txt",
            "/etc/passwd",
            "",
            "TOP.TXT",
            "A/D.txt",
        ];
        let mut reader = BatchReader::default();
        for _ in 0..2 {
            for request in requests {
                let (one, batch) = (read_file_at(&root, request), reader.read(&root, request));
                match (one, batch) {
                    (Ok(one), Ok(batch)) => assert_eq!(one, batch, "{request}"),
                    (Err(CoreError::Invalid(one)), Err(CoreError::Invalid(batch))) => {
                        assert_eq!(one, batch, "{request}");
                    }
                    (one, batch) => panic!("{request}: {one:?} / {batch:?}"),
                }
            }
        }
    }

    /// 연 디렉터리가 루트 밖을 가리키는 링크로 바뀌어도 확인한 디렉터리만 읽는다. 새로 여는 읽기는 거부한다
    #[test]
    fn swapped_directory_never_leads_outside() {
        let (_dir, root, outside) = fixture();
        let mut reader = BatchReader::default();
        reader.read(&root, "a/b/c.txt").unwrap();
        reader.read(&root, "a/d.txt").unwrap();
        std::fs::rename(root.join("a"), root.join("a-moved")).unwrap();
        symlink(&outside, root.join("a")).unwrap();
        for path in ["a/b/c.txt", "a/d.txt"] {
            let Ok(FsFile::Text { text, .. }) = reader.read(&root, path) else {
                panic!("연 디렉터리의 파일이다");
            };
            assert_eq!(text, "MARK", "{path}");
            assert!(BatchReader::default().read(&root, path).is_err(), "{path}");
        }
    }

    /// 파일이 링크·FIFO 로 바뀌면 대상을 읽지 않고 막히지도 않는다
    #[test]
    fn swapped_file_is_not_followed() {
        let (_dir, root, outside) = fixture();
        let mut reader = BatchReader::default();
        reader.read(&root, "top.txt").unwrap();
        std::fs::remove_file(root.join("top.txt")).unwrap();
        symlink(outside.join("d.txt"), root.join("top.txt")).unwrap();
        let unsupported = |kind| FsFile::Unsupported { kind };
        assert_eq!(
            reader.read(&root, "top.txt").unwrap(),
            unsupported(FsEntryKind::Symlink)
        );
        let made = std::process::Command::new("mkfifo")
            .arg(root.join("pipe"))
            .status();
        assert!(made.unwrap().success());
        assert_eq!(
            reader.read(&root, "pipe").unwrap(),
            unsupported(FsEntryKind::Other)
        );
    }

    /// 본 뒤 열기 전에 같은 이름의 다른 파일·링크·FIFO 로 바뀌면 읽지 않는다
    #[test]
    fn file_changed_between_look_and_open_is_refused() {
        let (_dir, root, outside) = fixture();
        let dir = unix::Dir::open(&root, &[], "top.txt").unwrap();
        let unix::DirState::Open(dir) = &dir.state else {
            panic!("열려야 한다");
        };
        let seen = dir.see("top.txt");
        assert!(matches!(
            dir.read_after("top.txt", &seen),
            Ok(FsFile::Text { .. })
        ));
        std::fs::copy(outside.join("d.txt"), root.join("swap")).unwrap();
        std::fs::rename(root.join("swap"), root.join("top.txt")).unwrap();
        assert!(matches!(
            dir.read_after("top.txt", &seen),
            Err(CoreError::Invalid(_))
        ));
        std::fs::remove_file(root.join("top.txt")).unwrap();
        symlink(outside.join("d.txt"), root.join("top.txt")).unwrap();
        assert_eq!(
            dir.read_after("top.txt", &seen).unwrap(),
            FsFile::Unsupported {
                kind: FsEntryKind::Symlink
            }
        );
        std::fs::remove_file(root.join("top.txt")).unwrap();
        assert_eq!(dir.read_after("top.txt", &seen).unwrap(), FsFile::Missing);
    }

    /// `.git` 은 실체로도 막는다: 파일 시스템이 `.git` 으로 여기는 다른 철자를 같은 실체의 다른 이름(하드 링크)으로 꾸민다
    #[test]
    fn another_name_of_dot_git_is_refused() {
        let (_dir, root, _) = fixture();
        let repo = root.join("worktree");
        std::fs::create_dir(&repo).unwrap();
        std::fs::write(repo.join(".git"), "gitdir: SECRET").unwrap();
        std::fs::hard_link(repo.join(".git"), repo.join("alias")).unwrap();
        let read = BatchReader::default().read(&root, "worktree/alias");
        assert!(matches!(read, Err(CoreError::Invalid(_))), "{read:?}");
    }

    /// 열어 두는 디렉터리 수는 정해진 만큼이고, 여러 루트를 번갈아 읽어도 섞이지 않는다
    #[test]
    fn open_directories_are_bounded_and_kept_per_root() {
        let (_dir, root, outside) = fixture();
        for n in 0..20 {
            std::fs::create_dir(root.join(format!("n{n}"))).unwrap();
            std::fs::write(root.join(format!("n{n}/f")), n.to_string()).unwrap();
        }
        let mut reader = BatchReader::default();
        for n in (0..20).chain(0..20) {
            let Ok(FsFile::Text { text, .. }) = reader.read(&root, &format!("n{n}/f")) else {
                panic!("읽혀야 한다");
            };
            assert_eq!(text, n.to_string());
            assert!(reader.dirs.len() <= unix::OPEN_DIRS);
        }
        for (at, expected) in [(&root, "MARK"), (&outside, "SECRET"), (&root, "MARK")] {
            let path = if at == &root { "a/d.txt" } else { "d.txt" };
            let Ok(FsFile::Text { text, .. }) = reader.read(at, path) else {
                panic!("읽혀야 한다");
            };
            assert_eq!(text, expected);
        }
        reader.read(&root, "a/b/c.txt").unwrap();
        let Ok(FsFile::Text { text, .. }) = reader.read(&outside, "b/c.txt") else {
            panic!("읽혀야 한다");
        };
        assert_eq!(text, "SECRET");
    }
}
