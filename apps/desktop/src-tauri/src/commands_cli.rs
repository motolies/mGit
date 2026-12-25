//! 터미널 명령 `mgit` 의 설치 (REPO-01). 명령 파일은 앱 번들 안에 있고(`Contents/Resources/bin/mgit`), 설치는 PATH 의
//! 폴더에 그 파일을 가리키는 심볼릭 링크를 두는 것이다. 관리자 권한을 요구하거나 남의 파일을 덮어쓰지 않는다

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use mgit_l10n::tr;
use serde::Serialize;
use tauri::State;

use crate::error::IpcError;
use crate::runtime_profile::{RuntimeKind, RuntimeProfile};
use crate::state::AppState;

/// 명령 이름
const COMMAND: &str = "mgit";
/// 번들 안 명령 파일의 위치 (`.app` 기준)
const BUNDLED: &str = "Contents/Resources/bin/mgit";
/// 직접 설치하는 명령이 쓰는 폴더. macOS 의 기본 PATH(`/etc/paths`)에 있다
const MANUAL_DIR: &str = "/usr/local/bin";

/// 터미널 명령의 설치 상태
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum CliToolState {
    /// 설치할 수 없는 실행 (개발 실행, 번들 밖, 디스크 이미지·임시 위치에서 켠 앱)
    Unavailable,
    /// 설치하지 않았거나 다른 위치의 mGit 을 가리킨다
    Missing,
    /// PATH 의 `mgit` 이 이 앱을 가리킨다
    Installed,
    /// PATH 에 다른 프로그램의 `mgit` 이 있다. 건드리지 않는다
    Conflict,
    /// 쓸 수 있는 폴더가 없어 사용자가 직접 명령을 실행해야 한다
    Manual,
}

/// 터미널 명령의 상태. `path` 는 설치한 링크나 막는 파일, `command` 는 직접 실행할 명령이다
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CliTool {
    pub state: CliToolState,
    pub path: Option<String>,
    pub command: Option<String>,
}

impl CliTool {
    /// 경로만 있는 상태
    fn at(state: CliToolState, path: Option<&Path>) -> Self {
        Self {
            state,
            path: path.map(|p| p.display().to_string()),
            command: None,
        }
    }
}

/// PATH 에서 찾은 `mgit`
#[derive(Debug, PartialEq, Eq)]
enum Found {
    /// 이 앱의 명령을 가리킨다
    Ours(PathBuf),
    /// 다른 위치의 mGit 앱(옮겼거나 지운 앱 포함)을 가리키는 링크. 설치하면 바꾼다
    Stale(PathBuf),
    /// 다른 프로그램
    Foreign(PathBuf),
}

/// 설치 대상 앱과 후보 폴더
struct Installer {
    /// 번들 안의 명령 파일
    launcher: PathBuf,
    /// 셸이 찾는 차례의 PATH 폴더
    path_dirs: Vec<PathBuf>,
    /// 링크를 둘 폴더 후보 (앞이 먼저)
    candidates: Vec<PathBuf>,
}

impl Installer {
    /// PATH 차례로 첫 `mgit` 을 찾는다. 깨진 링크도 설치를 막거나 바꿀 대상이므로 링크 자체를 본다
    fn find(&self) -> Option<Found> {
        self.path_dirs.iter().find_map(|dir| {
            let path = dir.join(COMMAND);
            let meta = path.symlink_metadata().ok()?;
            if same_file(&path, &self.launcher) {
                return Some(Found::Ours(path));
            }
            let stale = meta.file_type().is_symlink()
                && std::fs::read_link(&path).is_ok_and(|target| is_bundled_command(&target));
            Some(if stale {
                Found::Stale(path)
            } else {
                Found::Foreign(path)
            })
        })
    }

    /// 지금 상태
    fn status(&self) -> CliTool {
        match self.find() {
            Some(Found::Ours(path)) => CliTool::at(CliToolState::Installed, Some(&path)),
            Some(Found::Foreign(path)) => CliTool::at(CliToolState::Conflict, Some(&path)),
            Some(Found::Stale(_)) | None => CliTool::at(CliToolState::Missing, None),
        }
    }

    /// 링크를 둔다. 옛 링크가 있으면 그 자리를 바꾸고(PATH 에서 먼저 잡히므로), 없으면 후보 폴더에 차례로 시도한다.
    /// 쓸 수 있는 폴더가 없으면 직접 실행할 명령을 돌려준다
    fn install(&self) -> Result<CliTool, IpcError> {
        let targets: Vec<PathBuf> = match self.find() {
            Some(Found::Ours(_) | Found::Foreign(_)) => return Ok(self.status()),
            Some(Found::Stale(path)) => vec![path],
            None => self
                .candidates
                .iter()
                .filter(|dir| self.path_dirs.contains(dir) && dir.is_dir())
                .map(|dir| dir.join(COMMAND))
                .collect(),
        };
        let manual_link = match targets.as_slice() {
            // 옛 링크를 바꾸지 못했으면 그 링크를 바꿔야 한다. 다른 폴더에 두면 옛 링크가 먼저 잡힌다
            [stale] if stale.symlink_metadata().is_ok() => stale.clone(),
            _ => Path::new(MANUAL_DIR).join(COMMAND),
        };
        for link in &targets {
            match self.link_to(link) {
                Ok(()) => return Ok(self.status()),
                Err(e)
                    if matches!(
                        e.kind(),
                        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem
                    ) => {}
                Err(e) => {
                    return Err(IpcError::Internal {
                        message: tr!(
                            "{} 에 링크를 만들지 못했습니다: {e}",
                            "Could not create the link {}: {e}",
                            link.display()
                        ),
                    });
                }
            }
        }
        Ok(CliTool {
            state: CliToolState::Manual,
            path: Some(manual_link.display().to_string()),
            command: Some(manual_command(&self.launcher, &manual_link)),
        })
    }

    /// 임시 이름으로 링크를 만들어 제자리로 옮긴다. 도중에 멈춰도 옛 링크가 사라진 채로 남지 않는다
    fn link_to(&self, link: &Path) -> std::io::Result<()> {
        let temp = link.with_file_name(format!(".{COMMAND}-{}", uuid::Uuid::new_v4().simple()));
        symlink(&self.launcher, &temp)?;
        std::fs::rename(&temp, link).inspect_err(|_| {
            let _ = std::fs::remove_file(&temp);
        })
    }
}

/// 심볼릭 링크를 만든다
#[cfg(unix)]
fn symlink(target: &Path, link: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, link)
}

/// 터미널 명령은 macOS 앱 번들에만 있다
#[cfg(not(unix))]
fn symlink(_target: &Path, _link: &Path) -> std::io::Result<()> {
    Err(ErrorKind::Unsupported.into())
}

/// 두 경로가 같은 파일을 가리키는지 (없는 파일이면 아니다)
fn same_file(a: &Path, b: &Path) -> bool {
    matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a == b)
}

/// 어떤 `.app` 번들 안의 `mgit` 명령 경로인지
fn is_bundled_command(target: &Path) -> bool {
    let depth = Path::new(BUNDLED).components().count();
    target.ends_with(BUNDLED)
        && target
            .ancestors()
            .nth(depth)
            .and_then(Path::extension)
            .is_some_and(|ext| ext == "app")
}

/// 셸에 그대로 붙여 넣을 수 있게 작은따옴표로 감싼다
fn shell_quote(path: &Path) -> String {
    format!("'{}'", path.display().to_string().replace('\'', r"'\''"))
}

/// 관리자 권한으로 직접 실행할 설치 명령
fn manual_command(launcher: &Path, link: &Path) -> String {
    let dir = link.parent().unwrap_or(Path::new(MANUAL_DIR));
    format!(
        "sudo mkdir -p {} && sudo ln -sfn {} {}",
        shell_quote(dir),
        shell_quote(launcher),
        shell_quote(link)
    )
}

/// 실행 파일이 든 `.app` 번들 (`<이름>.app/Contents/MacOS/<실행 파일>`). 번들 안이 아니면 없다
pub(crate) fn app_bundle(exe: &Path) -> Option<&Path> {
    let app = exe.ancestors().nth(3)?;
    let in_bundle =
        exe.parent()?.ends_with("Contents/MacOS") && app.extension().is_some_and(|e| e == "app");
    in_bundle.then_some(app)
}

/// 이 실행 파일이 든 번들의 명령 파일. 번들 밖이거나 곧 사라질 위치(디스크 이미지, 격리된 앱의 임시 복사본)면 없다.
/// 그런 위치를 가리키는 링크는 이미지를 꺼내거나 앱을 다시 켜면 깨진다
fn bundled_launcher(exe: &Path) -> Option<PathBuf> {
    let app = app_bundle(exe)?;
    let temporary = app.starts_with("/Volumes")
        || app
            .components()
            .any(|part| part.as_os_str() == "AppTranslocation");
    let launcher = app.join(BUNDLED);
    (!temporary && launcher.is_file()).then_some(launcher)
}

/// 배포 앱의 설치기. 설치할 수 없는 실행이면 없다
fn installer(state: &AppState, profile: &RuntimeProfile) -> Option<Installer> {
    if !cfg!(target_os = "macos") || profile.info.kind != RuntimeKind::Production {
        return None;
    }
    let launcher = bundled_launcher(&std::env::current_exe().ok()?)?;
    let path = state
        .login_path()
        .unwrap_or_else(|| std::env::var("PATH").unwrap_or_default());
    let mut candidates = vec![
        PathBuf::from(MANUAL_DIR),
        PathBuf::from("/opt/homebrew/bin"),
    ];
    if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        candidates.extend([home.join(".local/bin"), home.join("bin")]);
    }
    Some(Installer {
        launcher,
        path_dirs: std::env::split_paths(&path)
            .filter(|dir| dir.is_absolute())
            .collect(),
        candidates,
    })
}

/// 터미널 명령의 설치 상태
#[tauri::command]
#[specta::specta]
pub async fn cli_tool_get(
    state: State<'_, AppState>,
    profile: State<'_, RuntimeProfile>,
) -> Result<CliTool, IpcError> {
    Ok(installer(&state, &profile).map_or_else(
        || CliTool::at(CliToolState::Unavailable, None),
        |installer| installer.status(),
    ))
}

/// 터미널 명령을 설치한다. 이미 설치됐거나 다른 프로그램이 있으면 아무것도 바꾸지 않고 상태만 돌려준다
#[tauri::command]
#[specta::specta]
pub async fn cli_tool_install(
    state: State<'_, AppState>,
    profile: State<'_, RuntimeProfile>,
) -> Result<CliTool, IpcError> {
    installer(&state, &profile).map_or_else(
        || Ok(CliTool::at(CliToolState::Unavailable, None)),
        |installer| installer.install(),
    )
}

#[cfg(all(test, unix))]
#[allow(clippy::unwrap_used)]
mod tests {
    use std::os::unix::fs::{PermissionsExt, symlink};

    use super::*;

    /// 앱 번들과 PATH 폴더 둘을 둔 임시 공간
    struct Fixture {
        root: PathBuf,
    }

    impl Fixture {
        /// 임시 공간을 만든다
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("mgit-cli-{}", uuid::Uuid::new_v4()));
            for dir in ["first", "second"] {
                std::fs::create_dir_all(root.join(dir)).unwrap();
            }
            let fixture = Self {
                root: root.canonicalize().unwrap(),
            };
            fixture.app("mGit.app");
            fixture
        }

        /// 명령이 든 앱 번들을 만들고 명령 경로를 돌려준다
        fn app(&self, name: &str) -> PathBuf {
            let launcher = self.root.join(name).join(BUNDLED);
            std::fs::create_dir_all(launcher.parent().unwrap()).unwrap();
            std::fs::write(&launcher, "#!/bin/sh\n").unwrap();
            launcher
        }

        /// PATH 폴더 안의 `mgit` 경로
        fn link(&self, dir: &str) -> PathBuf {
            self.root.join(dir).join(COMMAND)
        }

        /// 두 폴더가 모두 PATH 에 있고 첫 폴더를 먼저 쓰는 설치기
        fn installer(&self) -> Installer {
            let dirs = vec![self.root.join("first"), self.root.join("second")];
            Installer {
                launcher: self.root.join("mGit.app").join(BUNDLED),
                path_dirs: dirs.clone(),
                candidates: dirs,
            }
        }

        /// 폴더의 쓰기 권한을 바꾼다
        fn writable(&self, dir: &str, on: bool) {
            let mode = if on { 0o755 } else { 0o555 };
            std::fs::set_permissions(self.root.join(dir), PermissionsExt::from_mode(mode)).unwrap();
        }

        /// 폴더에 남은 항목 이름 (임시 링크가 남지 않는지 본다)
        fn names(&self, dir: &str) -> Vec<String> {
            std::fs::read_dir(self.root.join(dir))
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect()
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            for dir in ["first", "second"] {
                self.writable(dir, true);
            }
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    /// 첫 후보에 링크를 두고, 다시 설치해도 그대로다
    #[test]
    fn installs_a_link_into_the_first_candidate() {
        let f = Fixture::new();
        let installer = f.installer();
        assert_eq!(installer.status().state, CliToolState::Missing);
        let done = installer.install().unwrap();
        assert_eq!(
            done,
            CliTool::at(CliToolState::Installed, Some(&f.link("first")))
        );
        assert_eq!(
            std::fs::read_link(f.link("first")).unwrap(),
            installer.launcher
        );
        assert_eq!(installer.install().unwrap(), done);
        assert_eq!(installer.status(), done);
        assert_eq!(f.names("first"), [COMMAND]);
        assert!(f.names("second").is_empty());
    }

    /// 쓸 수 없거나 PATH 에 없거나 없는 폴더는 건너뛴다
    #[test]
    fn skips_directories_it_cannot_use() {
        let f = Fixture::new();
        f.writable("first", false);
        let installer = f.installer();
        assert_eq!(
            installer.install().unwrap(),
            CliTool::at(CliToolState::Installed, Some(&f.link("second")))
        );
        assert!(f.names("first").is_empty());

        let f = Fixture::new();
        let mut installer = f.installer();
        installer.path_dirs = vec![f.root.join("missing"), f.root.join("second")];
        installer.candidates.insert(0, f.root.join("missing"));
        assert_eq!(
            installer.install().unwrap(),
            CliTool::at(CliToolState::Installed, Some(&f.link("second")))
        );
    }

    /// 쓸 수 있는 폴더가 없으면 직접 실행할 명령을 돌려주고 아무것도 만들지 않는다
    #[test]
    fn falls_back_to_a_manual_command() {
        let f = Fixture::new();
        f.writable("first", false);
        f.writable("second", false);
        let installer = f.installer();
        let manual = installer.install().unwrap();
        assert_eq!(manual.state, CliToolState::Manual);
        assert_eq!(manual.path.as_deref(), Some("/usr/local/bin/mgit"));
        assert_eq!(
            manual.command.unwrap(),
            format!(
                "sudo mkdir -p '/usr/local/bin' && sudo ln -sfn '{}' '/usr/local/bin/mgit'",
                installer.launcher.display()
            )
        );
        assert_eq!(installer.status().state, CliToolState::Missing);
    }

    /// 다른 프로그램의 `mgit` 은 파일이든 링크든 덮어쓰지 않는다. 뒤 폴더에 우리 링크가 있어도 앞의 것이 실행된다
    #[test]
    fn never_replaces_another_program() {
        let f = Fixture::new();
        std::fs::write(f.link("first"), "other").unwrap();
        symlink(f.installer().launcher, f.link("second")).unwrap();
        let expected = CliTool::at(CliToolState::Conflict, Some(&f.link("first")));
        assert_eq!(f.installer().status(), expected);
        assert_eq!(f.installer().install().unwrap(), expected);
        assert_eq!(std::fs::read_to_string(f.link("first")).unwrap(), "other");

        let f = Fixture::new();
        symlink("/nonexistent/other", f.link("first")).unwrap();
        assert_eq!(
            f.installer().install().unwrap().state,
            CliToolState::Conflict
        );
        assert_eq!(
            std::fs::read_link(f.link("first")).unwrap(),
            Path::new("/nonexistent/other")
        );
    }

    /// 옮겼거나 지운 mGit 앱을 가리키는 링크는 그 자리에서 이 앱으로 바꾼다
    #[test]
    fn replaces_a_link_to_another_mgit_app() {
        let f = Fixture::new();
        let old = f.app("Old/mGit.app");
        for target in [old, f.root.join("Gone/mGit.app").join(BUNDLED)] {
            let _ = std::fs::remove_file(f.link("second"));
            symlink(&target, f.link("second")).unwrap();
            assert_eq!(f.installer().status().state, CliToolState::Missing);
            assert_eq!(
                f.installer().install().unwrap(),
                CliTool::at(CliToolState::Installed, Some(&f.link("second")))
            );
            assert_eq!(f.names("second"), [COMMAND]);
            assert!(f.names("first").is_empty());
        }
    }

    /// 옛 링크를 바꿀 권한이 없으면 다른 폴더에 두지 않고(옛 링크가 먼저 잡힌다) 그 링크를 바꾸는 명령을 돌려준다
    #[test]
    fn manual_command_targets_an_unwritable_old_link() {
        let f = Fixture::new();
        symlink(f.root.join("Gone/mGit.app").join(BUNDLED), f.link("first")).unwrap();
        f.writable("first", false);
        let manual = f.installer().install().unwrap();
        assert_eq!(manual.state, CliToolState::Manual);
        assert_eq!(manual.path, Some(f.link("first").display().to_string()));
        assert!(
            manual
                .command
                .unwrap()
                .ends_with(&format!("'{}'", f.link("first").display()))
        );
        assert!(f.names("second").is_empty());
    }

    /// 붙여 넣을 명령의 경로는 공백·작은따옴표가 있어도 한 인자다
    #[test]
    fn manual_command_quotes_paths() {
        assert_eq!(
            manual_command(
                Path::new("/Users/o'neil/My Apps/mGit.app/Contents/Resources/bin/mgit"),
                Path::new("/usr/local/bin/mgit")
            ),
            r"sudo mkdir -p '/usr/local/bin' && sudo ln -sfn '/Users/o'\''neil/My Apps/mGit.app/Contents/Resources/bin/mgit' '/usr/local/bin/mgit'"
        );
    }

    /// 번들 안에서 켠 앱만 설치할 수 있고, 곧 사라질 위치는 거절한다
    #[test]
    fn launcher_is_found_only_in_a_permanent_bundle() {
        let f = Fixture::new();
        let exe = f.root.join("mGit.app/Contents/MacOS/mgit-desktop");
        assert_eq!(
            bundled_launcher(&exe),
            Some(f.root.join("mGit.app").join(BUNDLED))
        );
        assert_eq!(bundled_launcher(&f.root.join("target/debug/mgit")), None);
        assert_eq!(
            bundled_launcher(&f.root.join("No.app/Contents/MacOS/mgit-desktop")),
            None
        );
        f.app("AppTranslocation/X/d/mGit.app");
        assert_eq!(
            bundled_launcher(
                &f.root
                    .join("AppTranslocation/X/d/mGit.app/Contents/MacOS/mgit-desktop")
            ),
            None
        );
        assert_eq!(
            bundled_launcher(Path::new(
                "/Volumes/mGit/mGit.app/Contents/MacOS/mgit-desktop"
            )),
            None
        );
    }
}
