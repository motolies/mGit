//! 읽기 전용 대용량 파일 뷰어 커맨드. 얇은 래퍼다 — 경로 확인·색인·읽기·찾기는 코어(`fs_tree/large.rs`)가 한다.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};

use mgit_core::{
    LargeFileOpen, LargeFindResult, LargeHit, LargeIndexProgress, LargeLines, SearchPattern,
    SessionId,
};
use mgit_model::CancelToken;
use serde::Serialize;
use tauri::State;
use tauri::ipc::Channel;

use crate::commands_fs::{FsEncodingDto, FsEntryKindDto};
use crate::error::IpcError;
use crate::state::AppState;

/// 진행 중 찾기 하나: 등록 차례와 취소 토큰
type Find = (u64, CancelToken);
/// 진행 중 찾기 (핸들, 요청 식별자)
static FINDS: OnceLock<Mutex<HashMap<(u32, String), Find>>> = OnceLock::new();
/// 찾기 등록 차례. 끝난 찾기가 뒤에 들어온 찾기의 토큰을 지우지 않게 견준다
static NEXT_FIND: AtomicU64 = AtomicU64::new(0);

/// 진행 중 찾기 표. 잠금이 독으로 남아도 계속 쓴다
fn finds() -> MutexGuard<'static, HashMap<(u32, String), Find>> {
    FINDS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// 열기 결과 (wire)
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LargeFileOpenDto {
    #[serde(rename_all = "camelCase")]
    Opened {
        handle: u32,
        #[specta(type = specta_typescript::Number)]
        size: u64,
        encoding: FsEncodingDto,
        guessed: bool,
        bom: bool,
        stamp: String,
    },
    Binary {
        #[specta(type = specta_typescript::Number)]
        size: u64,
    },
    UnsupportedEncoding {
        #[specta(type = specta_typescript::Number)]
        size: u64,
    },
    #[serde(rename_all = "camelCase")]
    Unsupported {
        file_kind: FsEntryKindDto,
    },
    Missing,
    Denied,
}

impl From<LargeFileOpen> for LargeFileOpenDto {
    /// 코어 → wire
    fn from(open: LargeFileOpen) -> Self {
        match open {
            LargeFileOpen::Opened {
                handle,
                size,
                encoding,
                guessed,
                bom,
                stamp,
            } => Self::Opened {
                handle,
                size,
                encoding: encoding.into(),
                guessed,
                bom,
                stamp,
            },
            LargeFileOpen::Binary { size } => Self::Binary { size },
            LargeFileOpen::UnsupportedEncoding { size } => Self::UnsupportedEncoding { size },
            LargeFileOpen::Unsupported { kind } => Self::Unsupported {
                file_kind: kind.into(),
            },
            LargeFileOpen::Missing => Self::Missing,
            LargeFileOpen::Denied => Self::Denied,
        }
    }
}

/// 색인 진행 (wire). 끝나면 `done` 이 참인 것을 한 번 보낸다
#[derive(Debug, Clone, Copy, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LargeIndexProgressDto {
    /// 지금까지 센 줄 수
    pub lines: u32,
    /// 지금까지 읽은 바이트
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
    /// 지금까지 본 가장 긴 줄의 바이트 수 (줄 끝 제외). 가로 스크롤 폭의 어림
    #[specta(type = specta_typescript::Number)]
    pub max_line_bytes: u64,
    pub done: bool,
}

impl From<LargeIndexProgress> for LargeIndexProgressDto {
    /// 코어 → wire
    fn from(progress: LargeIndexProgress) -> Self {
        Self {
            lines: progress.lines,
            bytes: progress.bytes,
            max_line_bytes: progress.max_line_bytes,
            done: progress.done,
        }
    }
}

/// 큰 텍스트 파일을 연다. 색인 진행은 `on_event` 로 온다
#[tauri::command]
#[specta::specta]
pub async fn fs_large_open(
    state: State<'_, AppState>,
    session: u32,
    path: String,
    encoding: Option<FsEncodingDto>,
    on_event: Channel<LargeIndexProgressDto>,
) -> Result<LargeFileOpenDto, IpcError> {
    Ok(state
        .core()?
        .core
        .fs_large_open(
            SessionId(session),
            &path,
            encoding.map(Into::into),
            move |progress| {
                let _ = on_event.send(progress.into());
            },
        )
        .await?
        .into())
}

/// 줄 구간을 읽는다
#[tauri::command]
#[specta::specta]
pub async fn fs_large_lines(
    state: State<'_, AppState>,
    handle: u32,
    start: u32,
    count: u32,
) -> Result<LargeLines, IpcError> {
    Ok(state
        .core()?
        .core
        .fs_large_lines(handle, start, count)
        .await?)
}

/// 파일 전체에서 찾는다. 일치 묶음은 `on_event` 로 온다. 같은 요청 식별자의 앞 찾기는 취소한다
#[tauri::command]
#[specta::specta]
pub async fn fs_large_find(
    state: State<'_, AppState>,
    handle: u32,
    request: String,
    pattern: SearchPattern,
    on_event: Channel<Vec<LargeHit>>,
) -> Result<LargeFindResult, IpcError> {
    let core = state.core()?;
    let key = (handle, request);
    let token = CancelToken::new();
    let seq = NEXT_FIND.fetch_add(1, Ordering::Relaxed);
    if let Some((_, old)) = finds().insert(key.clone(), (seq, token.clone())) {
        old.cancel();
    }
    let result = core
        .core
        .fs_large_find(handle, pattern, token, move |hits| {
            let _ = on_event.send(hits);
        })
        .await;
    // 그사이 같은 식별자로 새 찾기가 들어왔으면 그 토큰은 지우지 않는다
    let mut table = finds();
    if table.get(&key).is_some_and(|(now, _)| *now == seq) {
        table.remove(&key);
    }
    Ok(result?)
}

/// 진행 중 찾기를 취소한다
#[tauri::command]
#[specta::specta]
pub fn fs_large_find_cancel(handle: u32, request: String) {
    if let Some((_, token)) = finds().remove(&(handle, request)) {
        token.cancel();
    }
}

/// 핸들을 닫는다. 그 핸들의 찾기도 취소한다
#[tauri::command]
#[specta::specta]
pub fn fs_large_close(state: State<'_, AppState>, handle: u32) -> Result<(), IpcError> {
    finds().retain(|(owner, _), (_, token)| {
        if *owner == handle {
            token.cancel();
        }
        *owner != handle
    });
    state.core()?.core.fs_large_close(handle);
    Ok(())
}
