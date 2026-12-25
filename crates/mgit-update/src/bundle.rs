//! 받은 묶음을 풀어 검증하고 설치된 번들과 바꾼다. 검증을 모두 통과하기 전에는 설치된 번들을 건드리지 않는다

use std::ffi::OsStr;
use std::fs::{self, File};
use std::io;
use std::path::Path;

use semver::Version;
use sha2::{Digest, Sha256};
use tempfile::TempDir;

use crate::manifest::is_newer;
use crate::{CommandRunner, Options, Signer, UpdateError};

const TAR: &str = "/usr/bin/tar";
const CODESIGN: &str = "/usr/bin/codesign";
const PLUTIL: &str = "/usr/bin/plutil";
const TOUCH: &str = "/usr/bin/touch";

/// 임시 파일·폴더 이름의 앞부분. 점으로 시작해 Finder 에 보이지 않는다
const TEMP_PREFIX: &str = ".app-update-";

/// 관리자 권한 없이 번들을 바꿀 수 있는지. 번들이 놓인 폴더에 임시 파일을 만들어 보고, 번들도 같은 사용자의 것인지
/// 본다 (남의 폴더는 부모에 쓸 수 있어도 옮길 수 없다)
pub fn can_replace(bundle: &Path) -> bool {
    let Some(dir) = bundle.parent() else {
        return false;
    };
    tempfile::Builder::new()
        .prefix(TEMP_PREFIX)
        .tempfile_in(dir)
        .is_ok_and(|probe| is_movable(probe.as_file(), bundle))
}

/// 방금 만든 파일과 번들의 소유자가 같고 번들에 쓸 수 있는지
#[cfg(unix)]
fn is_movable(probe: &File, bundle: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (probe.metadata(), bundle.metadata()) {
        (Ok(probe), Ok(bundle)) => probe.uid() == bundle.uid() && bundle.mode() & 0o200 != 0,
        _ => false,
    }
}

/// `.app` 번들은 macOS 에만 있다
#[cfg(not(unix))]
fn is_movable(_probe: &File, _bundle: &Path) -> bool {
    false
}

/// 본인만 들어갈 수 있는 임시 폴더를 만든다. 버려지면 내용까지 지운다
pub(crate) fn private_dir(parent: &Path) -> io::Result<TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(TEMP_PREFIX);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    builder.tempdir_in(parent)
}

/// 묶음을 설치된 번들과 같은 폴더의 임시 폴더에 풀어 검증하고 바꾼다. 같은 볼륨이라 이름만 바꿔 옮길 수 있다
pub(crate) fn install(
    options: &Options,
    runner: &dyn CommandRunner,
    archive: &Path,
    expected: &Version,
) -> Result<(), UpdateError> {
    let installed = &options.bundle;
    let (Some(dir), Some(name)) = (installed.parent(), installed.file_name()) else {
        return Err(UpdateError::NotWritable(installed.clone()));
    };
    let work = private_dir(dir)?;
    let unpacked = work.path().join("new");
    fs::create_dir(&unpacked)?;
    unpack(runner, archive, &unpacked, name)?;

    let fresh = unpacked.join(name);
    let identifier =
        plist_value(runner, installed, "CFBundleIdentifier")?.map_err(UpdateError::Installed)?;
    verify_signature(runner, &fresh, &identifier, &options.signer, work.path())?;
    verify_version(runner, &fresh, expected, &options.current_version)?;

    let backup = work.path().join("old.app");
    if let Err(error) = swap(installed, &fresh, &backup, |from, to| fs::rename(from, to)) {
        if matches!(error, UpdateError::NotRestored { .. }) {
            // 옛 번들이 이 폴더에만 있으므로 지우지 않는다
            let _ = work.keep();
        }
        return Err(error);
    }
    // Finder·Dock 이 새 정보를 읽게 한다. 이미 바꿨으므로 실패해도 설치는 성공이다
    match runner.run(TOUCH, &[installed.as_os_str()]) {
        Ok(output) if output.success() => {}
        Ok(output) => tracing::warn!(error = %output.failure(), "번들의 시각을 고치지 못했습니다"),
        Err(error) => tracing::warn!(%error, "번들의 시각을 고치지 못했습니다"),
    }
    Ok(())
}

/// 묶음을 풀고, 최상위에 `name` 폴더 하나만 있는지 본다. 링크는 풀린 폴더 밖을 가리킬 수 있어 받지 않는다
fn unpack(
    runner: &dyn CommandRunner,
    archive: &Path,
    dest: &Path,
    name: &OsStr,
) -> Result<(), UpdateError> {
    let output = runner.run(
        TAR,
        &[
            "-xzf".as_ref(),
            archive.as_os_str(),
            "-C".as_ref(),
            dest.as_os_str(),
        ],
    )?;
    if !output.success() {
        return Err(UpdateError::Unpack(output.failure()));
    }
    let entries = fs::read_dir(dest)?.collect::<io::Result<Vec<_>>>()?;
    match entries.as_slice() {
        [entry] if entry.file_name() == name && entry.file_type()?.is_dir() => Ok(()),
        _ => Err(UpdateError::Unpack(
            "최상위에 설치된 번들과 같은 이름의 앱 하나만 있어야 합니다".into(),
        )),
    }
}

/// 번들의 서명이 온전하고 식별자와 서명 인증서가 고정한 것과 같은지 확인한다. 요구사항 언어는 SHA-1 만 받으므로
/// 인증서를 꺼내 SHA-256 도 비교한다
fn verify_signature(
    runner: &dyn CommandRunner,
    bundle: &Path,
    identifier: &str,
    signer: &Signer,
    scratch: &Path,
) -> Result<(), UpdateError> {
    // 식별자는 요구사항 문장에 그대로 들어가므로 따옴표 등이 섞이면 쓰지 않는다
    if identifier.is_empty()
        || !identifier
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
    {
        return Err(UpdateError::Installed("식별자 형식이 틀렸습니다".into()));
    }
    let requirement = format!(
        "-R=identifier \"{identifier}\" and certificate leaf = H\"{}\"",
        signer.sha1
    );
    let output = runner.run(
        CODESIGN,
        &[
            "--verify".as_ref(),
            "--deep".as_ref(),
            "--strict".as_ref(),
            requirement.as_ref(),
            bundle.as_os_str(),
        ],
    )?;
    if !output.success() {
        return Err(UpdateError::Signature(output.failure()));
    }

    let mut extract = OsStr::new("--extract-certificates=").to_os_string();
    extract.push(scratch.join("certificate-"));
    let output = runner.run(
        CODESIGN,
        &["--display".as_ref(), &extract, bundle.as_os_str()],
    )?;
    if !output.success() {
        return Err(UpdateError::Signature(output.failure()));
    }
    let leaf = fs::read(scratch.join("certificate-0"))
        .map_err(|error| UpdateError::Signature(format!("서명 인증서를 읽지 못함: {error}")))?;
    if !format!("{:x}", Sha256::digest(leaf)).eq_ignore_ascii_case(&signer.sha256) {
        return Err(UpdateError::Signature(
            "서명 인증서의 SHA-256 이 다릅니다".into(),
        ));
    }
    Ok(())
}

/// 번들의 버전이 안내와 같고 지금 버전보다 높은지 확인한다 (옛 묶음을 새 버전으로 속이는 것을 막는다)
fn verify_version(
    runner: &dyn CommandRunner,
    bundle: &Path,
    expected: &Version,
    current: &Version,
) -> Result<(), UpdateError> {
    let found =
        plist_value(runner, bundle, "CFBundleShortVersionString")?.map_err(UpdateError::Unpack)?;
    if Version::parse(&found).is_ok_and(|found| found == *expected && is_newer(&found, current)) {
        return Ok(());
    }
    Err(UpdateError::Version {
        expected: expected.to_string(),
        found,
        current: current.to_string(),
    })
}

/// 번들 `Info.plist` 의 문자열 값. 안쪽 오류는 값을 읽지 못한 이유다
fn plist_value(
    runner: &dyn CommandRunner,
    bundle: &Path,
    key: &str,
) -> io::Result<Result<String, String>> {
    let plist = bundle.join("Contents/Info.plist");
    let output = runner.run(
        PLUTIL,
        &[
            "-extract".as_ref(),
            key.as_ref(),
            "raw".as_ref(),
            "-o".as_ref(),
            "-".as_ref(),
            plist.as_os_str(),
        ],
    )?;
    Ok(if output.success() {
        Ok(output.stdout.trim().to_string())
    } else {
        Err(format!("{key}: {}", output.failure()))
    })
}

/// 설치된 번들을 `backup` 으로 옮기고 새 번들을 그 자리에 놓는다. 놓지 못하면 옛 번들을 되돌린다
fn swap(
    installed: &Path,
    fresh: &Path,
    backup: &Path,
    rename: impl Fn(&Path, &Path) -> io::Result<()>,
) -> Result<(), UpdateError> {
    rename(installed, backup).map_err(UpdateError::Replace)?;
    let Err(error) = rename(fresh, installed) else {
        return Ok(());
    };
    match rename(backup, installed) {
        Ok(()) => Err(UpdateError::Replace(error)),
        Err(source) => Err(UpdateError::NotRestored {
            kept: backup.to_path_buf(),
            source,
        }),
    }
}

#[cfg(all(test, unix))]
#[allow(clippy::unwrap_used)]
mod tests {
    use std::cell::Cell;
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    /// 번들이 놓인 폴더와 번들에 모두 쓸 수 있을 때만 바꾸고, 확인하느라 만든 파일을 남기지 않는다
    #[test]
    fn replaceable_only_when_folder_and_bundle_are_writable() {
        let root = tempfile::tempdir().unwrap();
        let bundle = root.path().join("Sample.app");
        fs::create_dir(&bundle).unwrap();
        let mode = |path: &Path, mode: u32| {
            fs::set_permissions(path, PermissionsExt::from_mode(mode)).unwrap();
        };
        let count = || fs::read_dir(root.path()).unwrap().count();
        assert!(can_replace(&bundle));
        assert_eq!(count(), 1);

        mode(&bundle, 0o555);
        assert!(!can_replace(&bundle));
        assert_eq!(count(), 1);
        mode(&bundle, 0o755);

        mode(root.path(), 0o555);
        assert!(!can_replace(&bundle));
        mode(root.path(), 0o755);

        assert!(!can_replace(&root.path().join("missing/Sample.app")));
    }

    /// 임시 폴더는 본인만 들어갈 수 있다
    #[test]
    fn temporary_folder_is_private() {
        let root = tempfile::tempdir().unwrap();
        let dir = private_dir(root.path()).unwrap();
        let mode = dir.path().metadata().unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
    }

    /// 새 번들을 놓지 못하면 옛 번들을 되돌리고, 되돌리지도 못하면 남은 위치를 알린다
    #[test]
    fn failed_swap_restores_or_reports_the_previous_bundle() {
        let root = tempfile::tempdir().unwrap();
        let path = |name: &str| root.path().join(name);
        fs::create_dir(path("Sample.app")).unwrap();
        fs::write(path("Sample.app/old"), "").unwrap();
        // 몇 번째 이름 바꾸기부터 실패할지
        let attempt = |fail_from: u32, fail_until: u32| {
            let calls = Cell::new(0);
            swap(
                &path("Sample.app"),
                &path("missing.app"),
                &path("old.app"),
                |from, to| {
                    calls.set(calls.get() + 1);
                    if (fail_from..=fail_until).contains(&calls.get()) {
                        return Err(io::Error::other("fail"));
                    }
                    fs::rename(from, to)
                },
            )
        };
        for (from, until) in [(1, 1), (2, 2)] {
            assert!(matches!(attempt(from, until), Err(UpdateError::Replace(_))));
            assert!(path("Sample.app/old").exists());
            assert!(!path("old.app").exists());
        }
        let Err(UpdateError::NotRestored { kept, .. }) = attempt(2, 3) else {
            panic!("되돌리기 실패를 알리지 않았다");
        };
        assert_eq!(kept, path("old.app"));
        assert!(kept.join("old").exists());
        assert!(!path("Sample.app").exists());
    }

    /// 실제 `codesign`: Apple 이 서명한 앱은 식별자가 맞아도 고정한 인증서가 아니라서 거부한다
    #[cfg(target_os = "macos")]
    #[test]
    fn real_codesign_rejects_an_app_signed_by_someone_else() {
        let scratch = tempfile::tempdir().unwrap();
        let app = Path::new("/System/Applications/Calculator.app");
        let runner = crate::SystemRunner;
        let identifier = plist_value(&runner, app, "CFBundleIdentifier")
            .unwrap()
            .unwrap();
        assert_eq!(identifier, "com.apple.calculator");
        let signer = Signer::new(&"A".repeat(40), &"B".repeat(64)).unwrap();
        let result = verify_signature(&runner, app, &identifier, &signer, scratch.path());
        let Err(UpdateError::Signature(message)) = result else {
            panic!("거부하지 않았다: {result:?}");
        };
        // 1 은 서명이 깨졌거나 요구사항 문법이 틀린 경우다. 3 이어야 요구사항을 실제로 견준 것이다
        assert!(message.starts_with("종료 코드 3:"), "{message}");
    }

    /// 요구사항 문장에 끼어들 수 있는 식별자는 명령에 넘기지 않는다
    #[test]
    fn identifier_cannot_alter_the_requirement() {
        let signer = Signer::new(&"A".repeat(40), &"B".repeat(64)).unwrap();
        for identifier in ["", "a\" or identifier \"b", "a b"] {
            let result = verify_signature(
                &crate::SystemRunner,
                Path::new("/nonexistent"),
                identifier,
                &signer,
                Path::new("/nonexistent"),
            );
            assert!(matches!(result, Err(UpdateError::Installed(_))));
        }
    }
}
