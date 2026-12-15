//! 찾기 창을 메인 창 위에 둔다 (macOS). 자식 창으로 만들면 메인을 움직일 때 함께 움직이고 끌 때 버벅이므로, 따로 움직이는 창으로
//! 두고 순서만 맞춘다: 앱을 쓰는 동안은 보통 창보다 높이 두어 메인을 눌러도 뒤로 가지 않고, 다른 앱으로 가면 높이를 낮춰 메인 바로
//! 위에 둔다(다른 앱을 가리지 않게). 메인을 최소화하면 감추고 되돌리면 다시 보인다.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use objc2::MainThreadMarker;
use objc2::rc::Retained;
use objc2_app_kit::{
    NSApplication, NSWindow, NSWindowCollectionBehavior, NSWindowLevel, NSWindowOrderingMode,
};
use tauri::{AppHandle, Manager, WebviewWindow};

use super::FIND;

/// 보통 창의 높이 (`NSNormalWindowLevel`)
const NORMAL: NSWindowLevel = 0;
/// 보통 창 위에 뜨는 높이 (`NSFloatingWindowLevel`)
const FLOATING: NSWindowLevel = 3;
/// 포커스 이벤트 뒤에 다시 보는 때. 앱의 활성 상태와 최소화는 이벤트보다 늦게 바뀐다
const CHECKS: [Duration; 3] = [
    Duration::ZERO,
    Duration::from_millis(120),
    Duration::from_millis(700),
];

/// 메인을 최소화해서 감춘 것인지 (아직 보이지 않은 새 창을 보이지 않게)
static HIDDEN_WITH_MAIN: AtomicBool = AtomicBool::new(false);

/// 찾기 창을 둘 곳
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Place {
    /// 감춘다 (메인을 최소화했다)
    Hidden,
    /// 보통 창보다 높이
    Floating,
    /// 메인 바로 위
    AboveMain,
}

/// 앱이 활성인지와 메인이 최소화됐는지로 둘 곳을 정한다
fn place(active: bool, minimized: bool) -> Place {
    match (minimized, active) {
        (true, _) => Place::Hidden,
        (false, true) => Place::Floating,
        (false, false) => Place::AboveMain,
    }
}

/// 새 찾기 창: 메인이 전체 화면이어도 같은 화면에 뜨게 하고, 쓰는 화면으로 따라오게 한다
pub(super) fn prepare(window: &WebviewWindow) {
    HIDDEN_WITH_MAIN.store(false, Ordering::Relaxed);
    let Some(find) = native(window) else {
        return;
    };
    find.setCollectionBehavior(
        NSWindowCollectionBehavior::MoveToActiveSpace
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
    find.setLevel(FLOATING);
}

/// 포커스가 바뀐 뒤 몇 번 순서를 맞춘다
pub(super) fn schedule(app: &AppHandle) {
    if app.get_webview_window(FIND).is_none() {
        return;
    }
    for wait in CHECKS {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(wait).await;
            let target = app.clone();
            let _ = app.run_on_main_thread(move || restack(&target));
        });
    }
}

/// 지금 상태에 맞게 둔다 (메인 스레드)
fn restack(app: &AppHandle) {
    let windows = (
        crate::work_window::active(app),
        app.get_webview_window(FIND),
    );
    let (Some(main), Some(find)) = windows else {
        return;
    };
    let Some(marker) = MainThreadMarker::new() else {
        return;
    };
    let (Some(main), Some(find)) = (native(&main), native(&find)) else {
        return;
    };
    let active = NSApplication::sharedApplication(marker).isActive();
    match place(active, main.isMiniaturized()) {
        Place::Hidden => {
            if find.isVisible() {
                HIDDEN_WITH_MAIN.store(true, Ordering::Relaxed);
                find.orderOut(None);
            }
        }
        shown => {
            let returning = HIDDEN_WITH_MAIN.swap(false, Ordering::Relaxed);
            if !find.isVisible() && !returning {
                return;
            }
            let level = match shown {
                Place::Floating => FLOATING,
                _ => NORMAL,
            };
            let lowered = find.level() != level;
            if lowered {
                find.setLevel(level);
            }
            // 높이를 낮추면 보통 창의 맨 앞으로 오므로 메인 바로 위로 옮긴다
            if returning || (lowered && shown == Place::AboveMain) {
                find.orderWindow_relativeTo(NSWindowOrderingMode::Above, main.windowNumber());
            }
        }
    }
}

/// 창의 `NSWindow`. 주소만 견주어 앱이 아는 창에서 찾는다 (메인 스레드가 아니면 None)
fn native(window: &WebviewWindow) -> Option<Retained<NSWindow>> {
    let marker = MainThreadMarker::new()?;
    let address = window.ns_window().ok()?.cast_const();
    NSApplication::sharedApplication(marker)
        .windows()
        .iter()
        .find(|known| Retained::as_ptr(known).cast() == address)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 앱을 쓰는 동안은 높이, 다른 앱으로 가면 메인 바로 위, 메인을 최소화하면 감춘다
    #[test]
    fn place_follows_the_app_and_the_main_window() {
        assert_eq!(place(true, false), Place::Floating);
        assert_eq!(place(false, false), Place::AboveMain);
        assert_eq!(place(true, true), Place::Hidden);
        assert_eq!(place(false, true), Place::Hidden);
    }
}
