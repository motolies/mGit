//! 코드 글꼴 선택: 설치된 고정폭 글꼴 목록과 고른 글꼴의 파일 내용.
//!
//! 화면은 글꼴 이름만 보낸다. 읽는 파일은 OS 가 그 이름의 고정폭 글꼴로 답한 것뿐이라 다른 경로를 읽게 할 수 없다.

use std::fs::File;

use mgit_l10n::pick;
use specta::datatype::DataType;
use tauri::ipc::{InvokeResponseBody, IpcResponse};

use crate::error::IpcError;
use crate::font_face_file::{MAX_FACE_BYTES, read_face};
use crate::native_fonts::{self, CodeFontStyle};

/// 글꼴 파일 내용. JSON 숫자 배열이 아니라 raw 응답(`ArrayBuffer`)으로 보낸다. Serialize 를 derive 하면 tauri 의 일괄
/// `IpcResponse` 구현과 겹치므로 하지 않는다
#[derive(Debug)]
pub struct FontBytes(Vec<u8>);

impl IpcResponse for FontBytes {
    /// 바이트를 그대로 응답 본문으로 쓴다
    fn body(self) -> tauri::Result<InvokeResponseBody> {
        Ok(InvokeResponseBody::Raw(self.0))
    }
}

impl specta::Type for FontBytes {
    /// TS 에서는 `ArrayBuffer` 다
    fn definition(_: &mut specta::Types) -> DataType {
        DataType::Reference(specta_typescript::define("ArrayBuffer"))
    }
}

/// 글꼴 조회·파일 읽기를 블로킹 스레드에서 돌린다
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, IpcError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| IpcError::Internal {
            message: e.to_string(),
        })
}

/// 패밀리에서 모양 하나의 파일 내용을 읽는다. 그 모양이 없으면 빈 내용이다
fn face_bytes(family: &str, style: CodeFontStyle) -> Result<Vec<u8>, IpcError> {
    let failed = |message: String| IpcError::Internal { message };
    let faces = native_fonts::faces(family);
    if faces.is_empty() {
        return Err(failed(format!(
            "{}: {family}",
            pick(
                "설치된 고정폭 글꼴이 아닙니다",
                "Not an installed monospaced font"
            )
        )));
    }
    let Some(face) = native_fonts::pick(&faces, style) else {
        return Ok(Vec::new());
    };
    File::open(&face.path)
        .map_err(Into::into)
        .and_then(|mut file| read_face(&mut file, &face.postscript, MAX_FACE_BYTES))
        .map_err(|error| {
            failed(format!(
                "{}: {family} ({error})",
                pick("글꼴을 읽지 못했습니다", "Could not read the font")
            ))
        })
}

/// 설치된 고정폭 글꼴 패밀리 (이름순). 지원하지 않는 OS 에서는 비어 있다
#[tauri::command]
#[specta::specta]
pub async fn code_fonts_list() -> Result<Vec<String>, IpcError> {
    blocking(native_fonts::monospaced_families).await
}

/// 설치된 고정폭 글꼴의 얼굴 하나를 단일 글꼴 파일 내용으로 읽는다. `family` 는 `codeFontsList` 가 준 이름이어야 한다.
/// 그 모양이 없는 글꼴이면 빈 내용을 돌려준다 (보통 모양은 늘 있다)
#[tauri::command]
#[specta::specta]
pub async fn code_font_face(family: String, style: CodeFontStyle) -> Result<FontBytes, IpcError> {
    blocking(move || face_bytes(&family, style))
        .await?
        .map(FontBytes)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn unknown_family_is_an_error() {
        for family in ["없는 글꼴", "", "../Menlo.ttc"] {
            assert!(face_bytes(family, CodeFontStyle::Regular).is_err());
        }
    }

    #[test]
    fn bytes_are_sent_raw() {
        let body = FontBytes(vec![0, 1, 0, 0]).body().unwrap();
        assert!(matches!(body, InvokeResponseBody::Raw(bytes) if bytes == [0, 1, 0, 0]));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_an_installed_collection_face() {
        let bytes = face_bytes("Menlo", CodeFontStyle::Bold).unwrap();
        assert!(bytes.len() > 10_000 && !bytes.starts_with(b"ttcf"));
    }
}
