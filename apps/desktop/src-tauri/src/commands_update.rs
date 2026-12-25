//! 인앱 업데이트 커맨드: 상태, 수동 확인, 자동 확인 설정, 다시 시작

use std::sync::Arc;

use mgit_l10n::pick;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::app_events::{AppEvent, AppEvents};
use crate::error::IpcError;
use crate::find_window::MAIN;
use crate::runtime_profile::RuntimeProfile;
use crate::state::AppState;
use crate::updater::{self, AppUpdater, UpdateInfo};

/// 업데이트 자동 확인 설정 키. 값은 `{"enabled": bool}`
const AUTO_CHECK_KEY: &str = "updateAutoCheck";

/// 저장하는 업데이트 자동 확인 설정
#[derive(Debug, Serialize, Deserialize)]
struct AutoCheckSetting {
    enabled: bool,
}

/// 저장된 자동 확인 설정. 값이 없거나 읽지 못하면 기본값이다
fn saved_auto_check(store: &dyn mgit_model::Store, default: bool) -> bool {
    store
        .setting_get(AUTO_CHECK_KEY)
        .ok()
        .flatten()
        .and_then(|json| serde_json::from_str::<AutoCheckSetting>(&json).ok())
        .map_or(default, |setting| setting.enabled)
}

/// 자동 확인 설정. 설정 저장소를 열지 못했으면 오류다
fn auto_check(state: &AppState, profile: &RuntimeProfile) -> Result<bool, IpcError> {
    Ok(saved_auto_check(
        state.core()?.core.store().as_ref(),
        profile.update_auto_check_default(),
    ))
}

/// 지금 자동으로 확인해도 되는지. 설정을 읽을 수 없으면 사용자가 꺼 두었을 수 있으므로 확인하지 않는다
pub(crate) fn auto_check_allowed(app: &AppHandle) -> bool {
    auto_check(&app.state::<AppState>(), &app.state::<RuntimeProfile>()).unwrap_or(false)
}

/// 화면에 넘길 업데이트 정보
pub(crate) fn update_info(app: &AppHandle) -> UpdateInfo {
    UpdateInfo {
        current_version: app.package_info().version.to_string(),
        status: app.state::<AppUpdater>().status(),
        auto_check: auto_check_allowed(app),
    }
}

/// 업데이트 상태. 네트워크를 쓰지 않는다
#[tauri::command]
#[specta::specta]
pub async fn update_status(app: AppHandle) -> Result<UpdateInfo, IpcError> {
    Ok(update_info(&app))
}

/// 지금 확인하고 새 버전이면 받아서 준비해 둔 뒤 결과를 돌려준다. 실패도 상태(`failed`)로 돌려준다
#[tauri::command]
#[specta::specta]
pub async fn update_check(app: AppHandle) -> Result<UpdateInfo, IpcError> {
    updater::check_and_stage(&app).await;
    Ok(update_info(&app))
}

/// 업데이트 자동 확인 설정 읽기. 첫 실행의 기본값은 실행 환경을 따른다
#[tauri::command]
#[specta::specta]
pub async fn update_auto_get(
    state: State<'_, AppState>,
    profile: State<'_, RuntimeProfile>,
) -> Result<bool, IpcError> {
    auto_check(&state, &profile)
}

/// 업데이트 자동 확인 설정 저장. 다음 확인 시각부터 따른다
#[tauri::command]
#[specta::specta]
pub async fn update_auto_set(state: State<'_, AppState>, enabled: bool) -> Result<(), IpcError> {
    let internal = |message: String| IpcError::Internal { message };
    let json = serde_json::to_string(&AutoCheckSetting { enabled })
        .map_err(|e| internal(e.to_string()))?;
    state
        .core()?
        .core
        .store()
        .setting_set(AUTO_CHECK_KEY, &json)
        .map_err(|e| internal(e.to_string()))
}

/// 재시작을 요청한다. 메인 창이 종료와 같은 저장 확인을 마친 뒤 `update_restart` 를 부른다
#[tauri::command]
#[specta::specta]
pub async fn update_restart_request(app: AppHandle) -> Result<(), IpcError> {
    ensure_ready(&app)?;
    if let Some(window) = app.get_webview_window(MAIN) {
        window
            .emit("mgit-restart-requested", ())
            .map_err(|e| IpcError::Internal {
                message: e.to_string(),
            })?;
    }
    Ok(())
}

/// 준비해 둔 새 버전을 적용하고 앱을 다시 시작한다. 재시작은 종료 가로채기를 거치지 않으므로 저장 확인을 마친 화면만
/// 부른다. 성공하면 돌아오지 않고, 적용하지 못하면 다시 시작하지 않고 오류를 돌려준다
#[tauri::command]
#[specta::specta]
pub async fn update_restart(app: AppHandle) -> Result<(), IpcError> {
    ensure_ready(&app)?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || updater::apply_for_restart(&handle))
        .await
        .map_err(|e| IpcError::Internal {
            message: e.to_string(),
        })?
        .map_err(|message| {
            // 준비한 것이 없어졌으므로 다시 시작 단추를 거두게 한다
            app.state::<Arc<AppEvents>>().emit(AppEvent::UpdateChanged {
                info: update_info(&app),
            });
            IpcError::Internal { message }
        })?;
    app.restart()
}

/// 준비해 둔 새 버전이 있을 때만 다시 시작한다
fn ensure_ready(app: &AppHandle) -> Result<(), IpcError> {
    if app.state::<AppUpdater>().is_ready() {
        return Ok(());
    }
    Err(IpcError::Internal {
        message: pick(
            "다시 시작해서 적용할 업데이트가 없습니다",
            "There is no update to apply by restarting",
        )
        .into(),
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use mgit_model::Store as _;

    use super::*;

    /// 저장된 값이 없거나 깨졌으면 기본값, 있으면 저장된 값이다
    #[test]
    fn saved_auto_check_defaults_and_reads_back() {
        let store = mgit_model::MemoryStore::new();
        for default in [true, false] {
            assert_eq!(saved_auto_check(&store, default), default);
        }
        for (raw, want) in [
            (r#"{"enabled":false}"#, false),
            (r#"{"enabled":true}"#, true),
            (r#"{"on":false}"#, true),
            ("not json", true),
        ] {
            store.setting_set(AUTO_CHECK_KEY, raw).unwrap();
            assert_eq!(saved_auto_check(&store, true), want, "{raw}");
        }
        store
            .setting_set(AUTO_CHECK_KEY, r#"{"enabled":true}"#)
            .unwrap();
        assert!(saved_auto_check(&store, false));
    }
}
