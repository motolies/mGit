//! 파일에서 찾기와 작업용 OS 창. 메인 웹뷰의 `window.open('about:blank')` 요청을 받아 **같은 웹뷰 설정을 나눠 쓰는** 창을 연다 —
//! 화면은 메인의 JS 가 그 창의 문서에 그리므로(React 포털) 편집 문서와 초안이 하나다. 새 창을 여는 길은 이것뿐이라
//! `about:blank` 하나만 받고, 열린 창 안에서 다른 주소로 가는 것도 막는다. 찾기 창만 활성 작업 창 위에 둔다(`stack`).

#[cfg(target_os = "macos")]
mod stack;

use std::time::Duration;

use tauri::utils::config::{BackgroundThrottlingPolicy, WindowConfig};
use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// 메인 창의 라벨
pub const MAIN: &str = "main";
/// 찾기 창의 라벨. 권한(capability)이 없어 이 창의 이름으로는 커맨드를 부를 수 없다
pub const FIND: &str = "find";
/// 찾기 창이 사라졌음을 메인에 알리는 이벤트
const CLOSED: &str = "mgit-find-window-closed";
/// 찾기 창이 포커스를 잃었음을 메인에 알리는 이벤트
const BLURRED: &str = "mgit-find-window-blurred";
/// 포커스를 잃은 뒤 정말 떠났는지 다시 보기까지 기다리는 시간 (스치는 변화에 닫지 않게)
const BLUR_SETTLE: Duration = Duration::from_millis(60);
/// 찾기 창의 기본·최소 크기
const SIZE: (f64, f64) = (960.0, 640.0);
const MIN_SIZE: (f64, f64) = (640.0, 420.0);

/// 설정(`tauri.conf.json`)의 메인 창을 만든다. 새 창 요청은 빌더에서만 받을 수 있어 자동 생성(`create`)을 끄고 여기서 만든다
pub fn create_main(app: &AppHandle) -> tauri::Result<()> {
    let config = main_config(&app.config().app.windows).ok_or(tauri::Error::WindowNotFound)?;
    let handle = app.clone();
    // 메인을 숨겨도 다른 작업 창을 그리는 JS의 실행을 유지한다.
    WebviewWindowBuilder::from_config(app, config)?
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .on_new_window(move |url, features| open(&handle, &url, features))
        .build()?;
    Ok(())
}

/// 메인 창의 설정
fn main_config(windows: &[WindowConfig]) -> Option<&WindowConfig> {
    windows.iter().find(|window| window.label == MAIN)
}

/// 새 창으로 열 수 있는 주소인지 (빈 문서만)
fn allowed(url: &Url) -> bool {
    url.as_str() == "about:blank"
}

/// 예약한 작업 창이나 찾기 창을 연다. 주소와 라벨 중복을 먼저 확인한다.
fn open(app: &AppHandle, url: &Url, features: NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    let id = crate::work_window::take(app).unwrap_or_else(|| FIND.to_owned());
    if !allowed(url) || app.get_webview_window(&id).is_some() {
        return NewWindowResponse::Deny;
    }
    match build(app, features, &id) {
        Ok(window) => NewWindowResponse::Create { window },
        Err(error) => {
            tracing::warn!(%error, %id, "새 창을 열지 못했습니다");
            NewWindowResponse::Deny
        }
    }
}

/// 창을 숨겨 만든 뒤 준비되면 보인다. 쓰던 자리와 크기가 있으면 창 상태 플러그인이 라벨로 되살린다.
fn build(app: &AppHandle, features: NewWindowFeatures, id: &str) -> tauri::Result<WebviewWindow> {
    let main = crate::work_window::active(app).ok_or(tauri::Error::WindowNotFound)?;
    let blank = Url::parse("about:blank").map_err(|_| tauri::Error::WindowNotFound)?;
    let handle = app.clone();
    let config = main_config(&app.config().app.windows).ok_or(tauri::Error::WindowNotFound)?;
    let (size, min_size) = if id == FIND {
        (SIZE, MIN_SIZE)
    } else {
        (
            (config.width, config.height),
            (
                config.min_width.unwrap_or(960.0),
                config.min_height.unwrap_or(600.0),
            ),
        )
    };
    let mut builder = WebviewWindowBuilder::new(app, id, WebviewUrl::External(blank))
        .window_features(features)
        .title("")
        .inner_size(size.0, size.1)
        .min_inner_size(min_size.0, min_size.1)
        .visible(false)
        .on_navigation(allowed)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        });
    if id == FIND
        && let Ok((x, y)) = centered(&main)
    {
        builder = builder.position(x, y);
    }
    let window = builder.build()?;
    if id != FIND {
        return Ok(window);
    }
    #[cfg(target_os = "macos")]
    stack::prepare(&window);
    window.on_window_event(move |event| match event {
        tauri::WindowEvent::Destroyed => {
            let _ = handle.emit_to(MAIN, CLOSED, ());
        }
        tauri::WindowEvent::Focused(false) => report_blur(handle.clone()),
        _ => {}
    });
    Ok(window)
}

/// 찾기 창이 정말 떠났으면 메인에 알린다. 화면의 타이머는 메인이 가려지면(바탕화면 보기 등) 웹뷰가 늦추므로 여기서 기다린다
fn report_blur(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(BLUR_SETTLE).await;
        let left = app
            .get_webview_window(FIND)
            .is_some_and(|find| !find.is_focused().unwrap_or(true));
        if left {
            let _ = app.emit_to(MAIN, BLURRED, ());
        }
    });
}

/// 메인이나 찾기 창의 포커스, 또는 메인이 보이는지가 바뀌었다: 찾기 창을 다시 메인 위에 둔다
pub fn restack(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    stack::schedule(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

/// 메인 창 가운데에 놓을 자리
fn centered(main: &WebviewWindow) -> tauri::Result<(f64, f64)> {
    let scale = main.scale_factor()?;
    let at = main.outer_position()?.to_logical::<f64>(scale);
    let size = main.outer_size()?.to_logical::<f64>(scale);
    Ok((
        at.x + (size.width - SIZE.0) / 2.0,
        at.y + (size.height - SIZE.1) / 2.0,
    ))
}

/// 찾기 창을 닫는다
pub fn close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(FIND) {
        let _ = window.destroy();
    }
}

/// 찾기 창을 보이고 앞으로 가져온다
#[tauri::command]
#[specta::specta]
pub fn find_window_show(app: AppHandle) {
    if let Some(window) = app.get_webview_window(FIND) {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 찾기 창을 닫는다. 사라지면 `mgit-find-window-closed` 로 알린다. 창이 없으면 false
#[tauri::command]
#[specta::specta]
pub fn find_window_close(app: AppHandle) -> bool {
    let open = app.get_webview_window(FIND).is_some();
    close(&app);
    open
}

/// 메인이 보이는지가 바뀌었다 (찾기 창을 쓰는 중에 메인을 최소화하면 포커스는 바뀌지 않는다)
#[tauri::command]
#[specta::specta]
pub fn find_window_restack(app: AppHandle) {
    restack(&app);
}

/// 메인 창을 앞으로 가져온다 (찾기 창에서 연 파일·명령을 메인에서 이어 쓰게)
#[tauri::command]
#[specta::specta]
pub fn main_window_focus(app: AppHandle) {
    if let Some(window) = crate::work_window::active(&app) {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// 빈 문서만 새 창으로 연다: 외부 주소·앱 주소·파일·조각이 붙은 주소는 거부한다
    #[test]
    fn only_a_blank_document_may_open() {
        assert!(allowed(&Url::parse("about:blank").unwrap()));
        for url in [
            "https://example.com",
            "tauri://localhost",
            "http://localhost:1420",
            "file:///etc/passwd",
            "about:srcdoc",
            "about:blank#x",
            "about:blank?x",
            "data:text/html,x",
            "javascript:alert(1)",
        ] {
            assert!(!allowed(&Url::parse(url).unwrap()), "{url}");
        }
    }

    /// 메인 창은 설정에 하나 있고 자동으로 만들지 않는다
    #[test]
    fn main_window_is_created_by_code() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows: Vec<WindowConfig> =
            serde_json::from_value(config["app"]["windows"].clone()).unwrap();
        assert_eq!(windows.len(), 1);
        assert!(!main_config(&windows).unwrap().create);
    }
}
