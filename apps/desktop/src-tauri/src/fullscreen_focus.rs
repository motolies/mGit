//! macOS 전체 화면에서 나온 뒤 키 입력을 웹뷰로 되돌린다. 나올 때 tao 는 창의 모양을 되돌리며 자기 뷰를 첫 응답자로 삼는데, 그 뷰는
//! wry 가 웹뷰로 바꿔 끼워 창에 없으므로 창 자신이 첫 응답자가 된다. 그대로면 화면을 클릭하기 전까지 키가 웹뷰에 오지 않고, 다시
//! 전체 화면에 들어가 Esc 를 누르면 창으로 돌아간다(`fullscreen-escape.ts` 의 막이는 웹뷰에 온 키만 막는다).

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{Manager, Webview, Window};

use crate::find_window::MAIN;

/// tao 가 창의 모양을 되돌리는 것을 기다리는 시간 (메인 큐에 먼저 걸려 있으므로 잠깐이면 된다)
const SETTLE: Duration = Duration::from_millis(100);

/// 메인 창이 마지막으로 본 때 전체 화면이었는지
static FULLSCREEN: AtomicBool = AtomicBool::new(false);

/// 메인 창의 크기가 바뀌었다: 전체 화면에서 나온 것이면 잠시 뒤 웹뷰에 포커스를 준다 (창을 앞으로 가져오지는 않는다)
pub fn resized(window: &Window) {
    let now = window.is_fullscreen().unwrap_or(false);
    if !left(FULLSCREEN.swap(now, Ordering::Relaxed), now) {
        return;
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SETTLE).await;
        if let Some(main) = app.get_webview_window(MAIN) {
            let webview: &Webview = main.as_ref();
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
