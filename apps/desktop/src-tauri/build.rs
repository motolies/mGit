/// Tauri 빌드 환경을 기록해 최적화된 개발 바이너리도 배포 저장소를 사용하지 않게 한다. 인앱 업데이터는 공식 릴리스
/// 빌드(`scripts/release.mjs`)가 표시를 줄 때만 켜진다.
fn main() {
    println!("cargo:rerun-if-env-changed=MGIT_RUNTIME_MODE");
    let mode = std::env::var("MGIT_RUNTIME_MODE").unwrap_or_default();
    assert!(
        matches!(mode.as_str(), "" | "development" | "test"),
        "잘못된 MGIT_RUNTIME_MODE"
    );
    println!("cargo:rustc-env=MGIT_BUILD_RUNTIME_MODE={mode}");
    println!("cargo:rerun-if-env-changed=MGIT_BUILD_UPDATER");
    let updater = std::env::var("MGIT_BUILD_UPDATER").unwrap_or_default();
    assert!(
        matches!(updater.as_str(), "" | "1"),
        "잘못된 MGIT_BUILD_UPDATER"
    );
    println!("cargo:rustc-env=MGIT_BUILD_UPDATER={updater}");
    tauri_build::build()
}
