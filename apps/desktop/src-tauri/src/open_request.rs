//! 밖에서 온 열기 요청 (REPO-01): 두 번째 실행의 인자, macOS 열기 이벤트(터미널의 `mgit` 명령·Dock 에 놓기).
//! 어느 쪽이든 `AppEvents` 로 보내 프런트가 탭으로 연다

use std::path::Path;
use std::sync::Arc;

use tauri::{AppHandle, Manager};

use crate::app_events::{AppEvent, AppEvents};
use crate::find_window::MAIN;

/// 인자 중 존재하는 경로만 절대 경로로 (상대 경로는 `cwd` 기준). 플래그는 버린다
pub fn existing_paths<'a>(args: impl Iterator<Item = &'a String>, cwd: &Path) -> Vec<String> {
    args.filter(|a| !a.starts_with('-'))
        .map(|a| {
            let p = Path::new(a);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                cwd.join(p)
            }
        })
        .filter(|p| p.exists())
        .map(|p| p.display().to_string())
        .collect()
}

/// 열기 이벤트의 URL 중 존재하는 로컬 파일·폴더의 경로. `file:` 이 아닌 URL 은 버린다
#[cfg(any(target_os = "macos", test))]
pub fn file_url_paths(urls: &[tauri::Url]) -> Vec<String> {
    urls.iter()
        .filter(|url| url.scheme() == "file")
        .filter_map(|url| url.to_file_path().ok())
        .filter(|p| p.exists())
        .map(|p| p.display().to_string())
        .collect()
}

/// 열기 요청을 프런트에 넘기고 창을 앞으로 가져온다. 앱이 뜨는 중이라 창이나 구독자가 아직 없어도 요청은 허브에
/// 쌓였다가 프런트가 구독할 때 전달된다
pub fn request_open(app: &AppHandle, paths: Vec<String>) {
    if !paths.is_empty() {
        app.state::<Arc<AppEvents>>()
            .emit(AppEvent::OpenRequested { paths });
    }
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// 상대 경로는 실행한 위치 기준이고, 플래그와 없는 경로는 버린다
    #[test]
    fn arguments_become_existing_absolute_paths() {
        let dir = std::env::temp_dir().join(format!("mgit-open-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("repo")).unwrap();
        let args = ["--flag", "repo", "missing", dir.to_str().unwrap()].map(String::from);
        assert_eq!(
            existing_paths(args.iter(), &dir),
            [
                dir.join("repo").display().to_string(),
                dir.display().to_string()
            ]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// 공백·한글·퍼센트가 든 폴더 URL 을 원래 경로로 되돌리고, 파일이 아닌 URL 과 없는 경로는 버린다
    #[test]
    fn file_urls_become_existing_paths() {
        let dir = std::env::temp_dir().join(format!("mgit 열기 100%-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let urls = [
            tauri::Url::from_directory_path(&dir).unwrap(),
            tauri::Url::parse("https://example.invalid/repo").unwrap(),
            tauri::Url::from_file_path(dir.join("missing")).unwrap(),
        ];
        let paths = file_url_paths(&urls);
        assert_eq!(paths.len(), 1, "{paths:?}");
        assert_eq!(
            Path::new(&paths[0]).canonicalize().unwrap(),
            dir.canonicalize().unwrap()
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
