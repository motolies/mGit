//! 인앱 업데이터: 새 버전을 확인해 받고, 고정한 인증서로 서명된 번들인지 검증해 설치된 번들을 바꾼다(`mgit-update`).
//! 실행 중인 앱은 그대로 두고 재시작은 사용자가 고른다. 공식 릴리스 빌드에서만 켜진다

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use mgit_l10n::{pick, tr};
use mgit_model::redact_text;
use mgit_update::{Options, Signer, UpdateError, Updater, can_replace};
use semver::Version;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::app_events::{AppEvent, AppEvents};
use crate::commands_cli::app_bundle;
use crate::commands_update::{auto_check_allowed, update_info};
use crate::runtime_profile::{RuntimeKind, RuntimeProfile};

/// 앱을 켠 뒤 첫 자동 확인까지의 시간
const FIRST_CHECK_DELAY: Duration = Duration::from_secs(20);
/// 자동 확인 간격
const CHECK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
/// 새 버전 정보를 읽는 요청의 시간 제한
const CHECK_TIMEOUT: Duration = Duration::from_secs(2 * 60);
/// 업데이트 파일을 받는 요청의 시간 제한
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);
/// 업데이트 파일의 크기 상한
const MAX_ARCHIVE_BYTES: u64 = 300 * 1024 * 1024;
/// 최신 릴리스의 안내 파일. `scripts/release.mjs` 가 만들고 게시한다
const RELEASE_ENDPOINT: &str =
    "https://github.com/motolies/mGit/releases/latest/download/latest.json";
/// 안내 파일에서 이 빌드가 읽을 항목
const TARGET: &str = if cfg!(target_arch = "aarch64") {
    "darwin-aarch64"
} else {
    "darwin-x86_64"
};
/// 릴리스에 서명하는 인증서의 공개 정보. 릴리스 스크립트가 같은 파일로 서명 키를 확인한다
const SIGNING_IDENTITY: &str = include_str!("../../../../packaging/signing-identity.json");
/// 리허설에서 쓸 업데이트 주소. 배포 프로필은 이 변수를 읽지 않는다
const REHEARSAL_ENDPOINT: &str = "MGIT_UPDATER_ENDPOINT";

/// 업데이트 상태 (TS 쪽 `type` 태그와 1:1)
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UpdateStatus {
    /// 이 실행은 스스로 업데이트하지 않는다 (공식 빌드가 아니거나 앱 번들 밖에서 실행)
    Disabled,
    /// 확인 전이거나 최신이다
    Idle,
    Checking,
    Downloading {
        version: String,
    },
    /// 번들을 바꿨다. 다시 시작하면 `version` 이 된다. `notes` 는 변경 안내이고 없으면 비어 있다
    Ready {
        version: String,
        notes: String,
    },
    /// 새 버전이 있지만 설치 폴더에 쓸 수 없어 사용자가 직접 설치해야 한다
    Blocked {
        version: String,
    },
    /// 확인이나 설치에 실패했다. `message` 는 화면 언어의 안내
    Failed {
        message: String,
    },
}

/// 화면에 넘기는 업데이트 정보
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    /// 지금 실행 중인 버전
    pub current_version: String,
    pub status: UpdateStatus,
    /// 자동 확인 설정
    pub auto_check: bool,
}

impl UpdateStatus {
    /// 확인을 끝낸 뒤에도 상태 바에 남는 상태인지
    fn is_shown(&self) -> bool {
        matches!(self, Self::Ready { .. } | Self::Blocked { .. })
    }

    /// 다음 상태. 이미 보이는 안내는 새 확인의 진행이나 실패로 지우지 않고, 바꿔 둔 번들은 되돌아가지 않으므로 재시작
    /// 대기는 더 새 버전을 설치했을 때만 바뀐다
    fn advance(&self, next: Self) -> Self {
        let keep = match (self, &next) {
            (Self::Ready { .. }, Self::Ready { .. }) => false,
            (Self::Ready { .. }, _) => true,
            (
                Self::Blocked { .. },
                Self::Checking | Self::Downloading { .. } | Self::Failed { .. },
            ) => true,
            _ => false,
        };
        if keep { self.clone() } else { next }
    }

    /// 찾은 버전을 받아야 하는지. 이미 바꿔 둔 버전보다 새것일 때만 다시 받는다
    fn needs_install(&self, found: &str) -> bool {
        let Self::Ready { version, .. } = self else {
            return true;
        };
        match (Version::parse(found), Version::parse(version)) {
            (Ok(found), Ok(ready)) => found > ready,
            _ => found != version,
        }
    }
}

/// 업데이트 주소를 정하는 방법
#[derive(Debug, Clone, PartialEq, Eq)]
enum Source {
    /// 업데이트하지 않는다
    Disabled,
    /// 최신 릴리스의 고정 주소
    Release,
    /// 리허설: 개발·테스트 프로필의 공식 빌드에 환경 변수로 준 주소
    Rehearsal(String),
}

/// 고정한 인증서 정보에서 업데이터가 쓰는 부분
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SigningIdentity {
    schema_version: u32,
    sha1: String,
    sha256: String,
}

/// 믿을 서명 인증서를 읽는다. 형식이 틀리면 없다
fn pinned_signer(json: &str) -> Option<Signer> {
    let pin: SigningIdentity = serde_json::from_str(json).ok()?;
    (pin.schema_version == 1)
        .then(|| Signer::new(&pin.sha1, &pin.sha256))
        .flatten()
}

/// 공식 릴리스 빌드인지 (`build.rs` 가 넣은 표시)
fn official_build() -> bool {
    is_official(env!("MGIT_BUILD_UPDATER"))
}

/// 빌드 표시 값의 뜻
fn is_official(flag: &str) -> bool {
    flag == "1"
}

/// 업데이터를 켤지 정한다. 배포 프로필에서는 `endpoint` 를 부르지 않아 환경 변수로 주소를 바꿔치기할 수 없다
fn select_source(
    official: bool,
    kind: &RuntimeKind,
    endpoint: impl FnOnce() -> Option<String>,
) -> Source {
    if !official {
        return Source::Disabled;
    }
    if *kind == RuntimeKind::Production {
        return Source::Release;
    }
    endpoint()
        .filter(|url| !url.is_empty())
        .map_or(Source::Disabled, Source::Rehearsal)
}

/// 앱 하나의 업데이트 상태
pub struct AppUpdater {
    source: Source,
    /// 바꿀 `.app` 번들과 믿을 서명 인증서. 꺼져 있으면 없다
    target: Option<(PathBuf, Signer)>,
    status: Mutex<UpdateStatus>,
    /// 확인·설치는 한 번에 하나만 한다 (자동 확인과 수동 확인이 겹칠 수 있다)
    running: tokio::sync::Mutex<()>,
}

impl AppUpdater {
    /// 빌드 표시·실행 프로필·실행 위치로 상태를 만든다
    pub fn detect(profile: &RuntimeProfile) -> Self {
        let source = select_source(official_build(), &profile.info.kind, || {
            std::env::var(REHEARSAL_ENDPOINT).ok()
        });
        let exe = std::env::current_exe().ok();
        let bundle = exe.as_deref().and_then(app_bundle);
        Self::new(source, bundle, pinned_signer(SIGNING_IDENTITY))
    }

    /// 번들 밖에서 실행 중이거나 믿을 인증서를 읽을 수 없으면 끈다
    fn new(source: Source, bundle: Option<&Path>, signer: Option<Signer>) -> Self {
        let target = bundle.map(Path::to_path_buf).zip(signer);
        let source = if target.is_some() {
            source
        } else {
            Source::Disabled
        };
        let status = if source == Source::Disabled {
            UpdateStatus::Disabled
        } else {
            UpdateStatus::Idle
        };
        Self {
            source,
            target,
            status: Mutex::new(status),
            running: tokio::sync::Mutex::default(),
        }
    }

    /// 이 실행이 스스로 업데이트하는지
    fn enabled(&self) -> bool {
        self.source != Source::Disabled
    }

    /// 지금 상태
    pub fn status(&self) -> UpdateStatus {
        self.status
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// 다시 시작하면 새 버전이 되는지
    pub fn is_ready(&self) -> bool {
        matches!(self.status(), UpdateStatus::Ready { .. })
    }

    /// 상태를 옮기고 옮긴 뒤의 상태를 돌려준다
    fn advance(&self, next: UpdateStatus) -> UpdateStatus {
        let mut status = self.status.lock().unwrap_or_else(PoisonError::into_inner);
        *status = status.advance(next);
        status.clone()
    }

    /// 이 앱을 바꿀 업데이터. 꺼져 있으면 없다. http 주소는 리허설에서만 받는다
    fn updater(&self, current_version: Version) -> Option<Updater> {
        let (bundle, signer) = self.target.clone()?;
        let (manifest_url, allow_http) = match &self.source {
            Source::Disabled => return None,
            Source::Release => (RELEASE_ENDPOINT.to_string(), false),
            Source::Rehearsal(endpoint) => (endpoint.clone(), true),
        };
        Some(Updater::new(Options {
            manifest_url,
            target: TARGET.into(),
            current_version,
            bundle,
            signer,
            user_agent: "mGit".into(),
            allow_http,
            check_timeout: CHECK_TIMEOUT,
            download_timeout: DOWNLOAD_TIMEOUT,
            max_archive_bytes: MAX_ARCHIVE_BYTES,
        }))
    }

    /// 확인하고, 새 버전이면 받아서 번들을 바꾼다. 다음 상태를 돌려주며 실패는 화면 언어의 안내로 돌려준다
    async fn run(&self, app: &AppHandle) -> Result<UpdateStatus, String> {
        let (Some(updater), Some((bundle, _))) = (
            self.updater(app.package_info().version.clone()),
            &self.target,
        ) else {
            return Ok(UpdateStatus::Disabled);
        };
        let found = updater.check().await.map_err(|error| {
            tracing::warn!(error = %redact_text(&error.to_string()), "새 버전을 확인하지 못했습니다");
            pick(
                "새 버전 정보를 읽지 못했습니다. 인터넷 연결을 확인하고 다시 시도하세요.",
                "Could not read the update information. Check your internet connection and try again.",
            )
            .to_string()
        })?;
        let Some(release) = found else {
            return Ok(UpdateStatus::Idle);
        };
        let version = release.version.to_string();
        let current = self.status();
        if !current.needs_install(&version) {
            return Ok(current);
        }
        // 쓸 수 없는 폴더면 받기 전에 알린다
        if !can_replace(bundle) {
            tracing::info!(%version, "설치 폴더에 쓸 수 없어 업데이트를 설치하지 않습니다");
            return Ok(UpdateStatus::Blocked { version });
        }
        self.advance(UpdateStatus::Downloading {
            version: version.clone(),
        });
        updater.install(&release).await.map_err(|error| {
            tracing::warn!(error = %redact_text(&error.to_string()), %version, "업데이트를 설치하지 못했습니다");
            install_failure(&version, &error)
        })?;
        Ok(UpdateStatus::Ready {
            version,
            notes: release.notes,
        })
    }
}

/// 설치 실패 안내. 옛 앱을 제자리로 되돌리지 못한 드문 경우에는 옮겨 둔 위치를 알린다
fn install_failure(version: &str, error: &UpdateError) -> String {
    if let UpdateError::NotRestored { kept, .. } = error {
        return tr!(
            "{version} 설치가 중간에 멈춰 쓰던 앱을 {} 에 옮겨 두었습니다. 새 버전을 직접 설치하세요.",
            "Installing {version} stopped midway and the previous app was kept at {}. Install the new version manually.",
            kept.display()
        );
    }
    tr!(
        "{version} 을 받거나 설치하지 못했습니다. 잠시 뒤 다시 시도하세요.",
        "Could not download or install {version}. Try again later."
    )
}

/// 확인·설치를 한 번 한다. 이미 돌고 있으면 끝난 뒤에 이어서 하고, 보이는 상태가 바뀌면 화면에 알린다
pub async fn check_and_install(app: &AppHandle) {
    let updater = app.state::<AppUpdater>();
    if !updater.enabled() {
        return;
    }
    let _running = updater.running.lock().await;
    let before = updater.status();
    updater.advance(UpdateStatus::Checking);
    let next = updater
        .run(app)
        .await
        .unwrap_or_else(|message| UpdateStatus::Failed { message });
    let after = updater.advance(next);
    if before != after && (before.is_shown() || after.is_shown()) {
        app.state::<Arc<AppEvents>>().emit(AppEvent::UpdateChanged {
            info: update_info(app),
        });
    }
}

/// 자동 확인 루프를 시작한다. 설정은 매번 읽으므로 끄고 켜는 데 다시 시작할 필요가 없다
pub fn spawn_auto_check(app: AppHandle) {
    if !app.state::<AppUpdater>().enabled() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK_DELAY).await;
        loop {
            if auto_check_allowed(&app) {
                check_and_install(&app).await;
            }
            tokio::time::sleep(CHECK_INTERVAL).await;
        }
    });
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// 재시작 대기 상태
    fn ready(version: &str) -> UpdateStatus {
        UpdateStatus::Ready {
            version: version.into(),
            notes: String::new(),
        }
    }

    /// 직접 설치 필요 상태
    fn blocked(version: &str) -> UpdateStatus {
        UpdateStatus::Blocked {
            version: version.into(),
        }
    }

    /// 실패 상태
    fn failed() -> UpdateStatus {
        UpdateStatus::Failed {
            message: "x".into(),
        }
    }

    /// 받는 중 상태
    fn downloading(version: &str) -> UpdateStatus {
        UpdateStatus::Downloading {
            version: version.into(),
        }
    }

    /// 공식 빌드의 배포 프로필만 켜지고, 리허설 주소는 공식 빌드의 개발·테스트 프로필에서만 쓴다
    #[test]
    fn enabled_only_for_official_production_or_explicit_rehearsal() {
        let url = || Some("http://127.0.0.1/latest.json".to_string());
        let rehearsal = Source::Rehearsal("http://127.0.0.1/latest.json".into());
        assert!(is_official("1"));
        assert!(!is_official(""));
        for kind in [RuntimeKind::Development, RuntimeKind::Test] {
            assert_eq!(select_source(true, &kind, url), rehearsal);
            assert_eq!(select_source(true, &kind, || None), Source::Disabled);
            assert_eq!(
                select_source(true, &kind, || Some(String::new())),
                Source::Disabled
            );
            assert_eq!(select_source(false, &kind, url), Source::Disabled);
        }
        assert_eq!(
            select_source(false, &RuntimeKind::Production, url),
            Source::Disabled
        );
    }

    /// 배포 프로필은 주소 환경 변수를 읽지도 않는다 (주소 바꿔치기 방지)
    #[test]
    fn production_never_reads_the_rehearsal_endpoint() {
        for official in [true, false] {
            let source = select_source(official, &RuntimeKind::Production, || {
                panic!("배포 프로필이 {REHEARSAL_ENDPOINT} 를 읽었다")
            });
            assert!(!matches!(source, Source::Rehearsal(_)));
        }
        assert_eq!(
            select_source(true, &RuntimeKind::Production, || None),
            Source::Release
        );
    }

    /// 번들 밖에서 실행하면 공식 빌드라도 끈다
    #[test]
    fn disabled_outside_an_app_bundle() {
        let inside = app_bundle(Path::new(
            "/Applications/mGit.app/Contents/MacOS/mgit-desktop",
        ));
        assert_eq!(inside, Some(Path::new("/Applications/mGit.app")));
        let signer = || pinned_signer(SIGNING_IDENTITY);
        let on = AppUpdater::new(Source::Release, inside, signer());
        assert!(on.enabled());
        assert_eq!(on.status(), UpdateStatus::Idle);

        for exe in [
            "/r/target/release/mgit-desktop",
            "/x/mGit/Contents/MacOS/mgit",
        ] {
            let bundle = app_bundle(Path::new(exe));
            assert_eq!(bundle, None, "{exe}");
            let off = AppUpdater::new(Source::Release, bundle, signer());
            assert!(!off.enabled());
            assert_eq!(off.status(), UpdateStatus::Disabled);
        }
        assert_eq!(
            AppUpdater::new(Source::Disabled, inside, signer()).status(),
            UpdateStatus::Disabled
        );
        // 믿을 인증서를 읽을 수 없으면 번들 안에서도 끈다
        assert_eq!(
            AppUpdater::new(Source::Release, inside, None).status(),
            UpdateStatus::Disabled
        );
    }

    /// 보이는 안내는 새 확인의 진행·실패로 지워지지 않는다
    #[test]
    fn shown_status_survives_later_checks() {
        for next in [
            UpdateStatus::Checking,
            downloading("2.0.0"),
            failed(),
            UpdateStatus::Idle,
            blocked("2.0.0"),
        ] {
            assert_eq!(ready("1.1.0").advance(next.clone()), ready("1.1.0"));
            assert_eq!(UpdateStatus::Idle.advance(next.clone()), next);
        }
        assert_eq!(ready("1.1.0").advance(ready("1.2.0")), ready("1.2.0"));

        for next in [UpdateStatus::Checking, downloading("1.1.0"), failed()] {
            assert_eq!(blocked("1.1.0").advance(next), blocked("1.1.0"));
        }
        // 폴더에 쓸 수 있게 됐거나, 더 새 버전이 나왔거나, 그 버전이 내려갔으면 바뀐다
        for next in [ready("1.1.0"), blocked("1.2.0"), UpdateStatus::Idle] {
            assert_eq!(blocked("1.1.0").advance(next.clone()), next);
        }
    }

    /// 바꿔 둔 버전과 같거나 낮으면 다시 받지 않고, 더 새 버전만 받는다. 문자열이 아니라 버전으로 비교한다
    #[test]
    fn only_newer_than_the_installed_one_is_downloaded() {
        for (found, want) in [
            ("0.9.0", false),
            ("0.8.0", false),
            ("0.10.0", true),
            ("0.9.1", true),
        ] {
            assert_eq!(ready("0.9.0").needs_install(found), want, "{found}");
        }
        for status in [UpdateStatus::Checking, blocked("0.9.0"), failed()] {
            assert!(status.needs_install("0.9.0"));
        }
    }

    /// 화면에 넘기는 모양: `type` 태그와 camelCase
    #[test]
    fn info_is_serialized_for_the_frontend() {
        let info = UpdateInfo {
            current_version: "1.0.0".into(),
            status: ready("1.1.0"),
            auto_check: true,
        };
        assert_eq!(
            serde_json::to_value(AppEvent::UpdateChanged { info }).unwrap(),
            serde_json::json!({
                "type": "updateChanged",
                "info": {
                    "currentVersion": "1.0.0",
                    "status": { "type": "ready", "version": "1.1.0", "notes": "" },
                    "autoCheck": true
                }
            })
        );
    }

    /// 저장소에 고정한 인증서 정보는 읽히고, 형식이 틀리면 없다
    #[test]
    fn signing_identity_is_read_or_rejected() {
        assert!(pinned_signer(SIGNING_IDENTITY).is_some());
        let pin = |schema: u32, sha1: usize, sha256: usize| {
            serde_json::json!({
                "schemaVersion": schema,
                "commonName": "x",
                "sha1": "A".repeat(sha1),
                "sha256": "B".repeat(sha256),
            })
            .to_string()
        };
        assert_eq!(
            pinned_signer(&pin(1, 40, 64)),
            Signer::new(&"A".repeat(40), &"B".repeat(64))
        );
        for broken in [
            pin(2, 40, 64),
            pin(1, 39, 64),
            pin(1, 40, 40),
            r#"{"schemaVersion":1}"#.into(),
            "not json".into(),
        ] {
            assert_eq!(pinned_signer(&broken), None, "{broken}");
        }
    }
}
