//! 툴팁이 뜨기까지의 시간. 화면의 툴팁은 HTML `title` 이라 대기 시간을 macOS(AppKit)가 정한다 — 기본 1.5초는 아이콘만 남은
//! 버튼의 이름을 확인하기에 길다.

/// 마우스를 올린 뒤 툴팁이 뜨기까지 (밀리초)
#[cfg(target_os = "macos")]
const DELAY_MS: isize = 500;

/// AppKit 이 툴팁 대기 시간을 읽는 환경설정 키 (밀리초)
#[cfg(target_os = "macos")]
const KEY: &str = "NSInitialToolTipDelay";

/// 이 앱의 툴팁 대기 시간을 정한다. AppKit 이 값을 읽기 전에, 창을 만들기 전에 부른다. 값은 이 앱의 환경설정에만 남는다
#[cfg(target_os = "macos")]
pub fn apply() {
    use objc2_foundation::{NSString, NSUserDefaults};

    NSUserDefaults::standardUserDefaults().setInteger_forKey(DELAY_MS, &NSString::from_str(KEY));
}

/// 툴팁 대기 시간은 macOS 에서만 바꾼다
#[cfg(not(target_os = "macos"))]
pub fn apply() {}
