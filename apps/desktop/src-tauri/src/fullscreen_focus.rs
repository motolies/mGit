//! macOS 전체 화면에서 나온 뒤 키 입력을 웹뷰로 되돌린다. 나올 때 tao 는 창의 모양을 되돌리며 자기 뷰를 첫 응답자로 삼는데, 그 뷰는
//! wry 가 웹뷰로 바꿔 끼워 창에 없으므로 창 자신이 첫 응답자가 된다. 그대로면 화면을 클릭하기 전까지 키가 웹뷰에 오지 않고, 다시
//! 전체 화면에 들어가 Esc 를 누르면 창으로 돌아간다(`fullscreen-escape.ts` 의 막이는 웹뷰에 온 키만 막는다).

use std::collections::BTreeSet;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{Manager, Webview, Window, WindowEvent};

/// tao 가 창의 모양을 되돌리는 것을 기다리는 시간 (메인 큐에 먼저 걸려 있으므로 잠깐이면 된다)
const SETTLE: Duration = Duration::from_millis(100);

/// 전체 화면 상태는 작업 창마다 따로 기억한다.
static FULLSCREEN: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// 전체 화면에서 나온 창만 잠시 뒤 웹뷰에 포커스를 준다. 닫힌 창은 기록에서 지운다.
pub fn event(window: &Window, event: &WindowEvent) {
    if !matches!(event, WindowEvent::Resized(_) | WindowEvent::Destroyed) {
        return;
    }
    let id = window.label();
    let now = matches!(event, WindowEvent::Resized(_)) && window.is_fullscreen().unwrap_or(false);
    let before = {
        let Ok(mut windows) = FULLSCREEN.lock() else {
            return;
        };
        if now {
            !windows.insert(id.to_owned())
        } else {
            windows.remove(id)
        }
    };
    if !left(before, now) || matches!(event, WindowEvent::Destroyed) {
        return;
    }
    let id = id.to_owned();
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SETTLE).await;
        if let Some(target) = app.get_webview_window(&id) {
            let webview: &Webview = target.as_ref();
            if let Err(error) = webview.set_focus() {
                tracing::warn!(%error, "전체 화면에서 나온 뒤 포커스를 되돌리지 못했습니다");
            }
        }
    });
}

/// 전체 화면에서 나왔는지
fn left(before: bool, now: bool) -> bool {
    before && !now
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 나올 때만 되돌린다. 들어갈 때와 창 크기만 바꿀 때는 건드리지 않는다
    #[test]
    fn only_leaving_fullscreen_returns_the_focus() {
        assert!(left(true, false));
        assert!(!left(false, true));
        assert!(!left(false, false));
        assert!(!left(true, true));
    }
}
