//! 작업 창은 메인 웹뷰가 그리는 빈 문서다. 세션과 커맨드 권한은 메인에만 둔다.
use std::collections::HashSet;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Emitter, LogicalPosition, Manager, WebviewWindow, Window, WindowEvent};

use crate::error::IpcError;
use crate::find_window::MAIN;

/// 다음 팝업 한 번에만 적용할 이름과 마지막으로 사용한 작업 창.
#[derive(Default)]
pub struct WorkWindows {
    pending: Mutex<Option<String>>,
    active: Mutex<String>,
    measuring: Mutex<HashSet<String>>,
}

/// 메인과 찾기 창 등 다른 라벨을 작업 창으로 등록하지 않는다.
fn valid(id: &str) -> bool {
    id.strip_prefix("work-")
        .is_some_and(|s| uuid::Uuid::parse_str(s).is_ok_and(|uuid| uuid.to_string() == s))
}

/// 요청한 창을 찾을 수 없거나 준비가 잘못된 경우 프런트는 원래 탭을 유지한다.
fn error(reason: impl std::fmt::Display) -> IpcError {
    IpcError::Internal {
        message: reason.to_string(),
    }
}

/// 다음 빈 문서를 작업 창으로 예약한다. 빈 문자열은 취소다.
#[tauri::command]
#[specta::specta]
pub fn work_window_prepare(app: AppHandle, id: String) -> Result<(), IpcError> {
    if !id.is_empty() && (!valid(&id) || app.get_webview_window(&id).is_some()) {
        return Err(error("Invalid or duplicate workspace window"));
    }
    let state = app.state::<WorkWindows>();
    let mut pending = state.pending.lock().map_err(error)?;
    if !id.is_empty() && pending.is_some() {
        return Err(error("Another window is opening"));
    }
    *pending = (!id.is_empty()).then_some(id);
    Ok(())
}

/// 메인 팝업 요청이 소비하는 작업 창 이름. 예약이 없으면 찾기 창이다.
pub fn take(app: &AppHandle) -> Option<String> {
    app.state::<WorkWindows>().pending.lock().ok()?.take()
}

/// 작업 창만 제어할 수 있다.
fn window(app: &AppHandle, id: &str) -> Result<WebviewWindow, IpcError> {
    app.get_webview_window(id)
        .filter(|_| id == MAIN || valid(id))
        .ok_or_else(|| error(tauri::Error::WindowNotFound))
}

/// WKWebView의 화면 좌표와 바깥 크기는 비어 있을 수 있어 네이티브 창에서 구한다.
#[derive(Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkWindowBounds {
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// 창 안의 CSS 좌표를 다른 화면 배율의 창과 비교할 수 있도록 화면 논리 좌표로 바꾼다.
fn bounds(target: &Window) -> tauri::Result<WorkWindowBounds> {
    let scale = target.scale_factor()?;
    let origin = target.outer_position()?.to_logical::<f64>(scale);
    let size = target.outer_size()?.to_logical::<f64>(scale);
    Ok(WorkWindowBounds {
        id: target.label().to_owned(),
        x: origin.x,
        y: origin.y,
        width: size.width,
        height: size.height,
    })
}

/// 처음 창을 연 직후 사용할 바깥 영역.
#[tauri::command]
#[specta::specta]
pub fn work_window_bounds(app: AppHandle, id: String) -> Result<WorkWindowBounds, IpcError> {
    let target = window(&app, &id)?;
    bounds(&target.as_ref().window()).map_err(error)
}

/// 복원 시에는 창 상태 플러그인이 정한 자리를 유지하고 드롭 시에만 좌표를 지정한다.
#[tauri::command]
#[specta::specta]
pub fn work_window_show(
    app: AppHandle,
    id: String,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), IpcError> {
    let target = window(&app, &id)?;
    if let (Some(x), Some(y)) = (x, y) {
        target
            .set_position(LogicalPosition::new(x, y))
            .map_err(error)?;
    }
    target.show().map_err(error)?;
    target.set_focus().map_err(error)
}

/// 작업 창을 앞으로 가져온다.
#[tauri::command]
#[specta::specta]
pub fn work_window_focus(app: AppHandle, id: String) -> Result<(), IpcError> {
    let target = window(&app, &id)?;
    target.unminimize().map_err(error)?;
    target.show().map_err(error)?;
    target.set_focus().map_err(error)
}

/// 승인된 작업 창 닫기. 메인은 JS 호스트이므로 앱이 종료될 때까지 남겨 둔다.
#[tauri::command]
#[specta::specta]
pub fn work_window_close(app: AppHandle, id: String) -> Result<(), IpcError> {
    let target = window(&app, &id)?;
    if id == MAIN {
        target.hide().map_err(error)
    } else {
        target.destroy().map_err(error)
    }
}

/// 찾기 창과 외부 열기 요청은 마지막 작업 창을 따라간다.
pub fn active(app: &AppHandle) -> Option<WebviewWindow> {
    let id = app.state::<WorkWindows>().active.lock().ok()?.clone();
    app.get_webview_window(&id)
        .or_else(|| app.get_webview_window(MAIN))
}

/// 12ms 동안 들어온 이동·크기 변경을 모아 마지막 좌표를 한 번만 읽는다.
/// 예약 중 사라진 창은 무시하고, 다음 움직임을 놓치지 않도록 조회 전에 예약을 푼다.
fn schedule_bounds(window: &Window) {
    let app = window.app_handle().clone();
    let label = window.label();
    {
        let state = app.state::<WorkWindows>();
        let Ok(mut pending) = state.measuring.lock() else {
            return;
        };
        if pending.contains(label) {
            return;
        }
        pending.insert(label.to_owned());
    }
    let id = label.to_owned();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(12)).await;
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Ok(mut pending) = handle.state::<WorkWindows>().measuring.lock() {
                pending.remove(&id);
            }
            if let Some(target) = handle.get_webview_window(&id)
                && let Ok(rect) = bounds(&target.as_ref().window())
            {
                let _ = handle.emit_to(MAIN, "mgit-work-bounds", rect);
            }
        });
    });
}

/// 팝업에는 권한을 주지 않고 수명과 파일 드롭을 메인 웹뷰로 보낸다.
pub fn event(window: &Window, event: &WindowEvent) {
    let id = window.label();
    let app = window.app_handle();
    if id != MAIN && !valid(id) {
        return;
    }
    #[cfg(target_os = "macos")]
    crate::fullscreen_focus::event(window, event);
    match event {
        WindowEvent::Moved(_)
        | WindowEvent::Resized(_)
        | WindowEvent::ScaleFactorChanged { .. } => schedule_bounds(window),
        WindowEvent::Focused(true) => {
            if let Ok(mut active) = app.state::<WorkWindows>().active.lock() {
                id.clone_into(&mut active);
            }
            let _ = app.emit_to(MAIN, "mgit-work-focused", id);
        }
        WindowEvent::Destroyed if id == MAIN => {
            for (label, other) in app.webview_windows() {
                if valid(&label) {
                    let _ = other.destroy();
                }
            }
        }
        WindowEvent::CloseRequested { api, .. } if id != MAIN => {
            api.prevent_close();
            let _ = app.emit_to(MAIN, "mgit-work-close-requested", id);
        }
        WindowEvent::Destroyed => {
            let _ = app.emit_to(MAIN, "mgit-work-closed", id);
        }
        WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) => {
            if let Some(files) =
                window.try_state::<crate::commands_fs_operations::FileOperationsState>()
            {
                files.register_drop(paths);
            }
            if id != MAIN {
                let point = position.to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
                let paths: Vec<_> = paths.iter().filter_map(|path| path.to_str()).collect();
                let _ = app.emit_to(
                    MAIN,
                    "mgit-work-drop",
                    serde_json::json!({
                        "id": id, "paths": paths, "x": point.x, "y": point.y,
                    }),
                );
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 권한이 있는 창이나 다른 팝업 라벨은 등록할 수 없다.
    #[test]
    fn only_canonical_workspace_labels_are_accepted() {
        let uuid = uuid::Uuid::new_v4();
        assert!(valid(&format!("work-{uuid}")));
        for id in [
            "",
            MAIN,
            "find",
            "work-",
            "work-../main",
            &format!("work-{}", uuid.simple()),
        ] {
            assert!(!valid(id));
        }
    }
}
