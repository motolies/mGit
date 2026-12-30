//! 읽기 전용 대용량 파일 뷰어 (1 MiB 를 넘는 텍스트). 파일 전체를 메모리에 올리지 않는다 — 연 파일을 핸들이 들고,
//! 줄 색인(256줄마다 시작 오프셋 하나)을 백그라운드에서 만들며, 화면이 요청한 줄 구간만 `read_at` 으로 읽어 디코드한다.
//! 경로 확인은 파일 보기와 같은 단계(`parse` → `resolve` → `open_no_follow` → `same_file`)를 쓴다.
//!
//! - `mmap` 은 쓰지 않는다: 밖에서 파일을 잘라내면 SIGBUS 로 앱이 죽는다
//! - 줄은 `\n` 바이트로 나눈다. 지원하는 인코딩(UTF-8 과 ASCII 호환 다바이트)은 후행 바이트가 0x0A 가 될 수 없다.
//!   UTF-16 은 지원하지 않는다 (`UnsupportedEncoding`)
//! - 줄 수는 `\n` 의 수이고, 마지막 바이트가 `\n` 이 아니면 하나를 더한다 (끝 개행 뒤의 빈 줄은 세지 않는다)
//! - 핸들은 프로세스 전역 표에 있고 `LARGE_OPEN_MAX` 개를 넘으면 가장 오래된 것을 닫는다. 닫힌 핸들의 조회는 `Closed`
//!   로 답하고 화면이 다시 연다
//! - 색인·조회·찾기는 열 때의 크기까지만 읽는다 (계속 자라는 로그를 끝없이 쫓지 않는다). 그사이 파일이 줄었으면 읽힌
//!   만큼만 다룬다
//! - 찾기는 한 줄의 앞 `FIND_LINE_MAX_BYTES`(1 MiB)까지만 본다. 그 뒤의 일치는 개수에도 들지 않고, 그 자리에서 줄이 끝난
//!   것으로 보므로 `$` 와 단어 경계가 거기서 맞을 수 있다

use std::collections::BTreeMap;
use std::fs::File;
use std::io;
use std::ops::Range;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use memchr::{memchr, memchr_iter, memrchr};
use mgit_model::CancelToken;
use serde::Serialize;

use super::edit::stamp;
use super::encoding::{detect_prefix, is_utf16, sniff_bom};
use super::matching::utf16_len;
use super::{
    FsEncoding, FsEntryKind, FsState, NotOpened, Resolved, SearchPattern, TextSpan, open_target,
    parse, resolve, run_blocking,
};
use crate::conflict::has_nul_in_probe;
use crate::core::Core;
use crate::error::CoreError;
use crate::events::SessionId;

/// 한 줄에서 보내는 최대 바이트 (글자 경계에서 자른다). 넘는 부분은 `rest_bytes` 로 크기만 알린다
pub const LARGE_LINE_MAX_BYTES: usize = 16 * 1024;
/// 줄 조회 한 번의 최대 줄 수. 넘는 요청은 이 값으로 줄인다
pub const LARGE_LINES_MAX: u32 = 500;
/// 찾기가 모으는 일치 수 상한. 넘으면 멈추고 `truncated`
pub const LARGE_HIT_LIMIT: u32 = 100_000;
/// 동시에 열어 두는 핸들 수 상한
pub const LARGE_OPEN_MAX: usize = 32;
/// 줄 색인의 기록 간격 (줄)
pub const LARGE_INDEX_STRIDE: u32 = 256;

/// 열 때 인코딩을 정하려고 읽는 앞부분. 이만큼은 열면서 색인도 해 두어 첫 화면이 백그라운드를 기다리지 않는다
const PROBE_BYTES: usize = 1024 * 1024;
/// 색인이 한 번에 읽는 크기
const INDEX_BLOCK: usize = 8 * 1024 * 1024;
/// 줄 조회가 처음 읽는 크기. 이어 읽을수록 `BLOCK_MAX` 까지 두 배씩 키운다
const LINES_BLOCK: usize = 64 * 1024;
/// 줄 조회·찾기가 한 번에 읽는 최대 크기 (취소를 확인하는 간격이기도 하다)
const BLOCK_MAX: usize = 1024 * 1024;
/// 찾기가 한 줄에서 보는 최대 바이트
const FIND_LINE_MAX_BYTES: usize = 1024 * 1024;
/// 일치를 묶어 보내는 줄 수
const HIT_BATCH: usize = 500;
/// 진행·일치 묶음을 보내는 최소 간격
const REPORT_INTERVAL: Duration = Duration::from_millis(100);
/// UTF-8 BOM 의 바이트 수
const BOM_BYTES: u64 = 3;

/// 열기 결과. 정상 사용 중에 만나는 파일 상태는 오류가 아니라 결과다 (파일 보기와 같다)
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LargeFileOpen {
    /// 열었다. 색인은 백그라운드에서 이어지고 진행은 열 때 준 콜백으로 온다
    Opened {
        handle: u32,
        size: u64,
        encoding: FsEncoding,
        /// BOM 이 없어 후보 차례로 추정한 인코딩인지 (사용자가 골랐으면 거짓)
        guessed: bool,
        /// UTF-8 BOM 이 있는지 (첫 줄 글자에는 넣지 않는다)
        bom: bool,
        /// 열 때의 파일 표지 (`fs_file_stamps` 와 같은 값). 화면이 주기 검사로 견준다
        stamp: String,
    },
    /// 앞 8,000 바이트에 NUL
    Binary {
        size: u64,
    },
    /// UTF-16 (BOM 이 있거나 사용자가 고름) 이거나 어느 후보로도 앞부분을 읽지 못했다
    UnsupportedEncoding {
        size: u64,
    },
    /// 디렉터리·링크·특수 파일
    Unsupported {
        kind: FsEntryKind,
    },
    Missing,
    Denied,
}

/// 색인 진행. 끝나면 `done` 이 참인 것을 한 번 보낸다
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LargeIndexProgress {
    /// 지금까지 센 줄 수 (`u32::MAX` 에서 멈춘다 — 그 뒤의 줄은 보이지 않는다)
    pub lines: u32,
    /// 지금까지 읽은 바이트
    pub bytes: u64,
    /// 지금까지 본 가장 긴 줄의 바이트 수 (줄 끝 제외). 가로 스크롤 폭의 어림
    pub max_line_bytes: u64,
    pub done: bool,
}

/// 줄 하나
#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LargeLine {
    /// 줄 끝(`\n`·`\r\n`)을 뗀 글자. 읽을 수 없는 바이트는 U+FFFD
    pub text: String,
    /// `LARGE_LINE_MAX_BYTES` 에서 잘려 보내지 않은 바이트 수 (자르지 않았으면 0, `u32::MAX` 에서 멈춘다)
    pub rest_bytes: u32,
}

/// 줄 조회 결과
#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LargeLines {
    /// `start`(0부터)에서 이어지는 줄. 색인이 아직 거기까지 가지 않았거나 파일 끝이면 요청보다 적거나 비어 있다
    Lines { start: u32, lines: Vec<LargeLine> },
    /// 핸들이 닫혔다 (상한으로 밀려났거나 이미 닫음). 화면이 다시 연다
    Closed,
}

/// 일치가 있는 줄 하나
#[derive(Clone, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LargeHit {
    /// 줄 번호 (0부터)
    pub line: u32,
    /// 보내는 줄 글자(`LargeLine::text`) 안의 일치 위치 (UTF-16 단위)
    pub spans: Vec<TextSpan>,
    /// 잘린 뒤쪽(`rest_bytes`)에 있어 위치를 싣지 않은 일치 수
    pub hidden: u32,
}

/// 찾기 결과
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum LargeFindResult {
    /// 끝까지 찾았거나 상한에서 멈췄다. `total` 은 일치 수 (`spans` 와 `hidden` 의 합)
    Done {
        total: u32,
        truncated: bool,
    },
    Cancelled,
    Closed,
}

impl Core {
    /// 큰 텍스트 파일을 연다. 경로 확인·바이너리 판별·인코딩 결정까지 하고 돌아오며, 줄 색인은 백그라운드에서 만들어
    /// `on_progress` 로 알린다 (묶어서, 끝에 `done`). `encoding` 을 주면 그 인코딩으로만 읽는다
    pub async fn fs_large_open(
        &self,
        session: SessionId,
        path: &str,
        encoding: Option<FsEncoding>,
        on_progress: impl Fn(LargeIndexProgress) + Send + Sync + 'static,
    ) -> Result<LargeFileOpen, CoreError> {
        let (root, path) = self.fs_space(session)?.locate(path)?.into_under(path)?;
        let ready = match run_blocking(move || open_at(&root, &path, encoding)).await? {
            Ok(ready) => ready,
            Err(other) => return Ok(other),
        };
        let file = Arc::new(ready.file);
        let handle = table().insert(Arc::clone(&file));
        let opened = LargeFileOpen::Opened {
            handle,
            size: file.size,
            encoding: file.encoding,
            guessed: ready.guessed,
            bom: file.text_start > 0,
            stamp: ready.stamp,
        };
        // 끝을 기다리지 않는다. 핸들이 닫히면 스스로 멈춘다
        tokio::task::spawn_blocking(move || run_index(&file, ready.indexer, &on_progress));
        Ok(opened)
    }

    /// `start`(0부터)에서 `count` 줄을 읽는다. 한 번에 `LARGE_LINES_MAX` 줄까지
    pub async fn fs_large_lines(
        &self,
        handle: u32,
        start: u32,
        count: u32,
    ) -> Result<LargeLines, CoreError> {
        let Some(file) = table().get(handle) else {
            return Ok(LargeLines::Closed);
        };
        run_blocking(move || {
            let lines = read_lines(&file, start, count.min(LARGE_LINES_MAX))?;
            Ok(if file.is_closed() {
                LargeLines::Closed
            } else {
                LargeLines::Lines { start, lines }
            })
        })
        .await
    }

    /// 파일 전체에서 찾는다 (한 줄 안의 일치만). 일치는 줄 차례로 묶어 `on_hits` 로 보내고, `LARGE_HIT_LIMIT` 에서 멈춘다.
    /// 색인과 따로 처음부터 훑으므로 색인이 끝나지 않아도 된다
    pub async fn fs_large_find(
        &self,
        handle: u32,
        pattern: SearchPattern,
        cancel: CancelToken,
        on_hits: impl Fn(Vec<LargeHit>) + Send + Sync + 'static,
    ) -> Result<LargeFindResult, CoreError> {
        let Some(file) = table().get(handle) else {
            return Ok(LargeFindResult::Closed);
        };
        if pattern.text.is_empty() {
            return Ok(LargeFindResult::Done {
                total: 0,
                truncated: false,
            });
        }
        let matcher = Matcher::new(&pattern, file.encoding)?;
        run_blocking(move || find(&file, &matcher, &cancel, &on_hits)).await
    }

    /// 핸들을 닫는다. 진행 중인 색인은 멈춘다. 없는 핸들이면 아무 일도 없다
    pub fn fs_large_close(&self, handle: u32) {
        table().close(handle);
    }
}

/// 연 파일 하나. 조회·색인·찾기가 `Arc` 로 나눠 들어, 도는 중에 닫혀도 안전하다
struct LargeFile {
    file: File,
    /// 열 때의 크기. 이 뒤는 읽지 않는다
    size: u64,
    encoding: FsEncoding,
    /// 첫 줄 글자가 시작하는 곳 (UTF-8 BOM 이 있으면 그 뒤)
    text_start: u64,
    index: Mutex<LineIndex>,
    closed: AtomicBool,
}

impl LargeFile {
    /// `offset` 부터 `len` 바이트까지 읽어 `buf` 뒤에 붙이고 읽은 수를 돌려준다. 열 때의 크기를 넘지 않고, 파일이 줄었으면
    /// 적게 읽힌다 (0 이면 끝)
    fn read_block(&self, offset: u64, len: usize, buf: &mut Vec<u8>) -> io::Result<usize> {
        let len = (len as u64).min(self.size.saturating_sub(offset));
        buf.reserve(usize::try_from(len).unwrap_or(0));
        let source = ReadAt {
            file: &self.file,
            offset,
        };
        io::Read::read_to_end(&mut io::Read::take(source, len), buf)
    }

    /// 닫혔는지 (이미 돌던 작업이 멈출 때를 안다)
    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Relaxed)
    }

    /// 색인 잠금. 값만 옮기는 짧은 구간에서만 든다
    fn index(&self) -> MutexGuard<'_, LineIndex> {
        self.index.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// 파일의 읽기 위치를 건드리지 않고 이어 읽는다 (여러 조회가 핸들 하나를 함께 쓴다)
struct ReadAt<'a> {
    file: &'a File,
    offset: u64,
}

impl io::Read for ReadAt<'_> {
    /// 지금 위치에서 읽고 그만큼 나아간다
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let read = read_at(self.file, buf, self.offset)?;
        self.offset += read as u64;
        Ok(read)
    }
}

/// 위치를 지정해 읽는다 (pread)
#[cfg(unix)]
fn read_at(file: &File, buf: &mut [u8], offset: u64) -> io::Result<usize> {
    std::os::unix::fs::FileExt::read_at(file, buf, offset)
}

/// 위치를 지정해 읽는다. 파일 위치가 함께 움직이지만 이 모듈은 늘 위치를 지정해 읽으므로 상관없다 (미검증)
#[cfg(windows)]
fn read_at(file: &File, buf: &mut [u8], offset: u64) -> io::Result<usize> {
    std::os::windows::fs::FileExt::seek_read(file, buf, offset)
}

/// 열린 핸들 표
#[derive(Default)]
struct Table {
    last: u32,
    /// 번호가 늘기만 하므로 맨 앞이 가장 오래된 것이다
    open: BTreeMap<u32, Arc<LargeFile>>,
}

impl Table {
    /// 새 번호로 넣는다. 상한을 넘으면 가장 오래된 것을 닫는다
    fn insert(&mut self, file: Arc<LargeFile>) -> u32 {
        while self.open.len() >= LARGE_OPEN_MAX {
            let Some(oldest) = self.open.keys().next().copied() else {
                break;
            };
            self.close(oldest);
        }
        self.last = self.last.wrapping_add(1);
        self.open.insert(self.last, file);
        self.last
    }

    /// 열린 핸들
    fn get(&self, handle: u32) -> Option<Arc<LargeFile>> {
        self.open.get(&handle).cloned()
    }

    /// 표에서 빼고, 돌고 있는 색인·조회·찾기에 멈추라고 알린다
    fn close(&mut self, handle: u32) {
        if let Some(file) = self.open.remove(&handle) {
            file.closed.store(true, Ordering::Relaxed);
        }
    }
}

/// 프로세스 전역 핸들 표
fn table() -> MutexGuard<'static, Table> {
    static TABLE: OnceLock<Mutex<Table>> = OnceLock::new();
    TABLE
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

/// 연 직후의 파일과 앞부분까지 만든 색인
struct Ready {
    file: LargeFile,
    indexer: Indexer,
    guessed: bool,
    stamp: String,
}

/// 열기 본체 (블로킹): 경로 확인 → 열기 → 앞부분으로 바이너리·인코딩 판별 → 앞부분 색인. 열지 못한 상태는 안쪽 `Err` 다
fn open_at(
    root: &Path,
    request: &str,
    choice: Option<FsEncoding>,
) -> Result<Result<Ready, LargeFileOpen>, CoreError> {
    let rel = parse(request)?;
    let target = match resolve(root, rel.components(), request)? {
        Resolved::Found(target) => target,
        Resolved::Missing => return Ok(Err(LargeFileOpen::Missing)),
        Resolved::Denied => return Ok(Err(LargeFileOpen::Denied)),
    };
    let (file, size) = match open_target(&target, request)? {
        Ok(opened) => opened,
        Err(NotOpened::Kind(kind)) => return Ok(Err(LargeFileOpen::Unsupported { kind })),
        Err(NotOpened::State(FsState::Missing)) => return Ok(Err(LargeFileOpen::Missing)),
        Err(NotOpened::State(FsState::Denied)) => return Ok(Err(LargeFileOpen::Denied)),
    };
    let mut file = LargeFile {
        file,
        size,
        encoding: FsEncoding::Utf8,
        text_start: 0,
        index: Mutex::default(),
        closed: AtomicBool::new(false),
    };
    let mut head = Vec::new();
    file.read_block(0, PROBE_BYTES, &mut head)?;
    // 고른 인코딩이 BOM 보다 먼저다 (편집 조회와 같다). UTF-16 은 글자의 반이 NUL 이라 바이너리보다 먼저 가른다
    if choice.or_else(|| sniff_bom(&head)).is_some_and(is_utf16) {
        return Ok(Err(LargeFileOpen::UnsupportedEncoding { size }));
    }
    if has_nul_in_probe(&head) {
        return Ok(Err(LargeFileOpen::Binary { size }));
    }
    let found = match choice {
        Some(encoding) => Some((encoding, false)),
        None => detect_prefix(&head, size > head.len() as u64),
    };
    let Some((encoding, guessed)) = found else {
        return Ok(Err(LargeFileOpen::UnsupportedEncoding { size }));
    };
    file.encoding = encoding;
    if encoding == FsEncoding::Utf8 && sniff_bom(&head) == Some(FsEncoding::Utf8) {
        file.text_start = BOM_BYTES;
    }
    let mut indexer = Indexer::new(file.text_start);
    indexer.feed(&head);
    indexer.publish(&file, false);
    Ok(Ok(Ready {
        file,
        indexer,
        guessed,
        stamp: stamp(&target),
    }))
}

/// 조회와 나누는 줄 색인
#[derive(Default)]
struct LineIndex {
    /// `LARGE_INDEX_STRIDE` 줄마다의 줄 시작 오프셋 (`marks[k]` = `k * LARGE_INDEX_STRIDE` 번째 줄)
    marks: Vec<u64>,
    /// 조회할 수 있는 줄 수
    lines: u32,
}

/// 색인을 만드는 쪽의 상태. 앞에서부터 차례로 바이트를 먹이고, 잠금은 `publish` 에서만 잡는다
struct Indexer {
    /// 지금까지 먹은 바이트
    bytes: u64,
    line_start: u64,
    lines: u32,
    max_line_bytes: u64,
    /// 마지막으로 먹은 바이트 (구간을 넘는 `\r\n` 과 끝 개행 판단)
    last: u8,
    /// 아직 공개하지 않은 기록점
    fresh: Vec<u64>,
}

impl Indexer {
    /// 첫 줄이 `text_start` 에서 시작하는 색인
    fn new(text_start: u64) -> Self {
        Self {
            bytes: 0,
            line_start: text_start,
            lines: 0,
            max_line_bytes: 0,
            last: 0,
            fresh: vec![text_start],
        }
    }

    /// 다음 구간의 줄 끝을 센다. 줄 수가 가득 차면 나머지는 버린다
    fn feed(&mut self, block: &[u8]) {
        for at in memchr_iter(b'\n', block) {
            if self.is_full() {
                break;
            }
            let end = self.bytes + at as u64;
            let before = if at > 0 { block[at - 1] } else { self.last };
            let ending = u64::from(end > self.line_start && before == b'\r');
            self.max_line_bytes = self.max_line_bytes.max(end - self.line_start - ending);
            self.line_start = end + 1;
            self.lines += 1;
            if self.lines.is_multiple_of(LARGE_INDEX_STRIDE) {
                self.fresh.push(self.line_start);
            }
        }
        self.bytes += block.len() as u64;
        self.last = block.last().copied().unwrap_or(self.last);
    }

    /// 파일 끝: 마지막 바이트가 `\n` 이 아니면 줄 하나를 더한다
    fn finish(&mut self) {
        if self.bytes > 0 && self.last != b'\n' && !self.is_full() {
            self.max_line_bytes = self
                .max_line_bytes
                .max(self.bytes.saturating_sub(self.line_start));
            self.lines += 1;
        }
    }

    /// 줄 번호로 셀 수 있는 만큼 다 셌는지
    fn is_full(&self) -> bool {
        self.lines == u32::MAX
    }

    /// 지금까지 센 것을 조회에 공개하고 진행을 돌려준다
    fn publish(&mut self, file: &LargeFile, done: bool) -> LargeIndexProgress {
        let mut index = file.index();
        index.marks.append(&mut self.fresh);
        index.lines = self.lines;
        LargeIndexProgress {
            lines: self.lines,
            bytes: self.bytes,
            max_line_bytes: self.max_line_bytes,
            done,
        }
    }
}

/// 색인 본체 (블로킹): 앞부분 뒤를 끝까지 읽는다. 핸들이 닫히면 알리지 않고 멈춘다. 읽기 오류는 거기까지를 끝으로 본다
fn run_index(file: &LargeFile, mut indexer: Indexer, on_progress: &impl Fn(LargeIndexProgress)) {
    let mut block = Vec::new();
    if indexer.bytes < file.size {
        on_progress(indexer.publish(file, false));
    }
    let mut reported = Instant::now();
    while !indexer.is_full() {
        if file.is_closed() {
            return;
        }
        block.clear();
        match file.read_block(indexer.bytes, INDEX_BLOCK, &mut block) {
            Ok(0) => break,
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(%error, "대용량 파일 색인을 읽기 오류로 멈춥니다");
                break;
            }
        }
        indexer.feed(&block);
        let progress = indexer.publish(file, false);
        if reported.elapsed() >= REPORT_INTERVAL {
            on_progress(progress);
            reported = Instant::now();
        }
    }
    indexer.finish();
    let progress = indexer.publish(file, true);
    if !file.is_closed() {
        on_progress(progress);
    }
}

/// 줄 하나의 원문
struct RawLine {
    /// `LineReader::buf` 안의 줄 앞부분 (`cap` 바이트까지, 줄 끝 제외)
    head: Range<usize>,
    /// 줄 전체의 바이트 수 (줄 끝 제외)
    len: u64,
}

/// 줄을 차례로 읽는다. 긴 줄은 앞 `cap` 바이트만 남기고 나머지는 세기만 하므로 메모리는 `cap` 과 읽기 단위로 정해진다
struct LineReader<'a, S: Fn() -> bool> {
    file: &'a LargeFile,
    /// 다음에 읽을 곳
    offset: u64,
    buf: Vec<u8>,
    /// `buf` 에서 아직 쓰지 않은 첫 바이트 (늘 줄의 시작이다)
    start: usize,
    cap: usize,
    block: usize,
    /// 멈춰야 하는지 (읽을 때마다 묻는다). 참이면 줄이 더 없는 것처럼 끝낸다
    stop: S,
    stopped: bool,
    /// 읽은 횟수
    reads: u64,
}

impl<'a, S: Fn() -> bool> LineReader<'a, S> {
    /// 줄 시작 `offset` 에서 읽는다
    fn new(file: &'a LargeFile, offset: u64, cap: usize, block: usize, stop: S) -> Self {
        Self {
            file,
            offset,
            buf: Vec::new(),
            start: 0,
            cap,
            block,
            stop,
            stopped: false,
            reads: 0,
        }
    }

    /// 다음 구간을 `into` 뒤에 붙인다. 파일 끝이거나 멈췄으면 0
    fn read(&mut self, into: &mut Vec<u8>) -> io::Result<usize> {
        if (self.stop)() {
            self.stopped = true;
            return Ok(0);
        }
        let read = self.file.read_block(self.offset, self.block, into)?;
        self.offset += read as u64;
        self.reads += 1;
        self.block = (self.block * 2).min(BLOCK_MAX);
        Ok(read)
    }

    /// 다 쓴 앞부분을 버리고 이어 읽는다
    fn fill(&mut self) -> io::Result<usize> {
        let mut buf = std::mem::take(&mut self.buf);
        buf.drain(..self.start);
        self.start = 0;
        let read = self.read(&mut buf);
        self.buf = buf;
        read
    }

    /// 다음 줄. 파일 끝이거나 멈췄으면 None
    fn next_line(&mut self) -> io::Result<Option<RawLine>> {
        let mut scanned = 0;
        loop {
            let pending = &self.buf[self.start..];
            if let Some(at) = memchr(b'\n', &pending[scanned..]) {
                let end = scanned + at;
                let body = pending[..end]
                    .strip_suffix(b"\r")
                    .unwrap_or(&pending[..end]);
                let line = RawLine {
                    head: self.start..self.start + body.len().min(self.cap),
                    len: body.len() as u64,
                };
                self.start += end + 1;
                return Ok(Some(line));
            }
            scanned = pending.len();
            if scanned > self.cap {
                return self.long_line();
            }
            if self.fill()? == 0 {
                if self.stopped || scanned == 0 {
                    return Ok(None);
                }
                let line = RawLine {
                    head: 0..scanned,
                    len: scanned as u64,
                };
                self.start = scanned;
                return Ok(Some(line));
            }
        }
    }

    /// `cap` 을 넘었는데 끝이 보이지 않는 줄: 앞부분만 남기고 줄 끝까지 구간으로 읽으며 길이를 센다
    fn long_line(&mut self) -> io::Result<Option<RawLine>> {
        let head = self.start..self.start + self.cap;
        let mut len = (self.buf.len() - self.start) as u64;
        let mut last = self.buf.last().copied();
        self.buf.truncate(head.end);
        self.start = head.end;
        let mut block = Vec::new();
        loop {
            block.clear();
            if self.read(&mut block)? == 0 {
                break;
            }
            let Some(at) = memchr(b'\n', &block) else {
                len += block.len() as u64;
                last = block.last().copied();
                continue;
            };
            len += at as u64;
            if at > 0 {
                last = Some(block[at - 1]);
            }
            len -= u64::from(last == Some(b'\r'));
            // 줄 끝 뒤는 다음 줄이다
            self.buf.extend_from_slice(&block[at + 1..]);
            break;
        }
        Ok((!self.stopped).then_some(RawLine { head, len }))
    }

    /// 읽어 둔 온전한 줄들 가운데 일치가 없는 앞줄을 건너뛰고 그 수를 돌려준다. 일치가 줄 끝을 넘을 수 없는 정규식에만 쓴다
    fn skip_unmatched(&mut self, regex: &regex::bytes::Regex) -> usize {
        let pending = &self.buf[self.start..];
        let Some(last) = memrchr(b'\n', pending) else {
            return 0;
        };
        let whole = &pending[..=last];
        let skip = match regex.find(whole) {
            Some(found) => memrchr(b'\n', &whole[..found.start()]).map_or(0, |at| at + 1),
            None => whole.len(),
        };
        self.start += skip;
        memchr_iter(b'\n', &whole[..skip]).count()
    }
}

/// 줄 조회 본체 (블로킹): 가까운 기록점에서 앞줄을 건너뛰고 색인된 데까지 읽는다
fn read_lines(file: &LargeFile, start: u32, count: u32) -> io::Result<Vec<LargeLine>> {
    let (mark, end) = {
        let index = file.index();
        let end = start.saturating_add(count).min(index.lines);
        match index.marks.get((start / LARGE_INDEX_STRIDE) as usize) {
            Some(&mark) if start < end => (mark, end),
            _ => return Ok(Vec::new()),
        }
    };
    // 한 바이트 더 받아야 잘렸는지 안다
    let cap = LARGE_LINE_MAX_BYTES + 1;
    let mut reader = LineReader::new(file, mark, cap, LINES_BLOCK, || file.is_closed());
    for _ in 0..start % LARGE_INDEX_STRIDE {
        if reader.next_line()?.is_none() {
            return Ok(Vec::new());
        }
    }
    let mut lines = Vec::with_capacity((end - start) as usize);
    for _ in start..end {
        let Some(line) = reader.next_line()? else {
            break;
        };
        let head = &reader.buf[line.head];
        let cut = file.encoding.cut_at_char(head, LARGE_LINE_MAX_BYTES);
        lines.push(LargeLine {
            text: file.encoding.decode_line(&head[..cut]).into_owned(),
            rest_bytes: u32::try_from(line.len - cut as u64).unwrap_or(u32::MAX),
        });
    }
    // BOM 만 있는 파일도 빈 줄 하나로 센다
    if lines.is_empty() && start == 0 && file.text_start > 0 && file.size == file.text_start {
        lines.push(LargeLine {
            text: String::new(),
            rest_bytes: 0,
        });
    }
    Ok(lines)
}

/// 인코딩에 맞춘 찾기 방법
enum Matcher {
    /// UTF-8: 디코드하지 않고 바이트에서 찾는다
    Utf8 {
        regex: regex::bytes::Regex,
        /// 일치가 줄 끝을 넘을 수 없어 여러 줄을 한 번에 훑어도 되는지. 정규식은 `^`·`$`·`\s` 의 뜻이 달라져 안 된다
        across_lines: bool,
    },
    /// 그 밖의 인코딩: 줄을 디코드해 찾는다
    Decoded {
        regex: regex::Regex,
        encoding: FsEncoding,
    },
}

impl Matcher {
    /// 잘못된 정규식이면 거부한다
    fn new(pattern: &SearchPattern, encoding: FsEncoding) -> Result<Self, CoreError> {
        Ok(if encoding == FsEncoding::Utf8 {
            Self::Utf8 {
                regex: pattern.build_bytes()?,
                across_lines: !pattern.regex && !pattern.text.contains(['\r', '\n']),
            }
        } else {
            Self::Decoded {
                regex: pattern.build()?,
                encoding,
            }
        })
    }

    /// 줄 하나에서 앞에서부터 `room` 개까지 찾아 (위치, 잘린 뒤쪽의 일치 수)를 돌려준다
    fn matches(&self, line: &[u8], room: usize) -> (Vec<TextSpan>, u32) {
        match self {
            Self::Utf8 { regex, .. } => {
                let encoding = FsEncoding::Utf8;
                let shown = encoding.cut_at_char(line, LARGE_LINE_MAX_BYTES);
                let found = regex.find_iter(line).map(|m| m.range());
                collect_spans(found, room, shown, |range| {
                    utf16_len(&encoding.decode_line(&line[range]))
                })
            }
            Self::Decoded { regex, encoding } => {
                let text = encoding.decode_line(line);
                let shown = if line.len() > LARGE_LINE_MAX_BYTES {
                    let cut = encoding.cut_at_char(line, LARGE_LINE_MAX_BYTES);
                    encoding.decode_line(&line[..cut]).len()
                } else {
                    text.len()
                };
                let found = regex.find_iter(&text).map(|m| m.range());
                collect_spans(found, room, shown, |range| utf16_len(&text[range]))
            }
        }
    }
}

/// 일치 범위를 UTF-16 위치로 바꾼다. 보내는 글자(`shown` 바이트)를 조금이라도 벗어나는 일치는 개수만 센다. 빈 일치는 뺀다.
/// `units` 는 범위의 UTF-16 길이이고, 앞 일치의 끝부터 이어 재므로 일치가 많아도 줄을 한 번만 훑는다
fn collect_spans(
    found: impl Iterator<Item = Range<usize>>,
    room: usize,
    shown: usize,
    units: impl Fn(Range<usize>) -> u32,
) -> (Vec<TextSpan>, u32) {
    let (mut spans, mut hidden) = (Vec::new(), 0);
    let (mut measured, mut at) = (0, 0);
    for range in found.filter(|range| !range.is_empty()).take(room) {
        if range.end > shown {
            hidden += 1;
            continue;
        }
        let start = at + units(measured..range.start);
        at = start + units(range.clone());
        measured = range.end;
        spans.push(TextSpan { start, end: at });
    }
    (spans, hidden)
}

/// 찾기 본체 (블로킹): 처음부터 줄을 세며 훑는다. 멈춘 까닭(취소·닫힘)은 끝에서 가른다
fn find(
    file: &LargeFile,
    matcher: &Matcher,
    cancel: &CancelToken,
    on_hits: &impl Fn(Vec<LargeHit>),
) -> Result<LargeFindResult, CoreError> {
    let stop = || cancel.is_cancelled() || file.is_closed();
    let cap = FIND_LINE_MAX_BYTES;
    let mut reader = LineReader::new(file, file.text_start, cap, BLOCK_MAX, stop);
    let mut batch: Vec<LargeHit> = Vec::new();
    let (mut reported, mut reads) = (Instant::now(), 0);
    let (mut line, mut total) = (0u32, 0u32);
    while total < LARGE_HIT_LIMIT {
        if let Matcher::Utf8 {
            regex,
            across_lines: true,
        } = matcher
        {
            line = line
                .saturating_add(u32::try_from(reader.skip_unmatched(regex)).unwrap_or(u32::MAX));
        }
        let Some(raw) = reader.next_line()? else {
            break;
        };
        // 보이지 않는 줄이다 (색인도 여기서 멈춘다)
        if line == u32::MAX {
            break;
        }
        let room = (LARGE_HIT_LIMIT - total) as usize;
        let (spans, hidden) = matcher.matches(&reader.buf[raw.head], room);
        let count = spans.len() as u32 + hidden;
        if count > 0 {
            total += count;
            batch.push(LargeHit {
                line,
                spans,
                hidden,
            });
        }
        line += 1;
        // 시계는 새 구간을 읽었을 때만 본다
        let due = reads != reader.reads && reported.elapsed() >= REPORT_INTERVAL;
        reads = reader.reads;
        if !batch.is_empty() && (due || batch.len() >= HIT_BATCH) {
            on_hits(std::mem::take(&mut batch));
            reported = Instant::now();
        }
    }
    if cancel.is_cancelled() {
        return Ok(LargeFindResult::Cancelled);
    }
    if file.is_closed() {
        return Ok(LargeFindResult::Closed);
    }
    if !batch.is_empty() {
        on_hits(batch);
    }
    Ok(LargeFindResult::Done {
        total,
        truncated: total >= LARGE_HIT_LIMIT,
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// 내용이 든 임시 파일을 연 상태 (색인은 비어 있다)
    fn opened(body: &[u8]) -> LargeFile {
        let mut file = tempfile::tempfile().unwrap();
        io::Write::write_all(&mut file, body).unwrap();
        LargeFile {
            file,
            size: body.len() as u64,
            encoding: FsEncoding::Utf8,
            text_start: 0,
            index: Mutex::default(),
            closed: AtomicBool::new(false),
        }
    }

    /// `block` 바이트씩 나눠 먹인 색인의 (줄 수, 가장 긴 줄, 기록점)
    fn indexed(body: &[u8], block: usize) -> (u32, u64, Vec<u64>) {
        let mut indexer = Indexer::new(0);
        for part in body.chunks(block) {
            indexer.feed(part);
        }
        indexer.finish();
        (indexer.lines, indexer.max_line_bytes, indexer.fresh)
    }

    /// 줄 끝이 구간 경계에 걸려도 결과가 같다 (`\r` 과 `\n` 이 갈린 경우 포함)
    #[test]
    fn index_does_not_depend_on_block_boundaries() {
        for (body, lines, longest) in [
            ("", 0, 0),
            ("\n", 1, 0),
            ("a", 1, 1),
            ("a\nbcd", 2, 3),
            ("a\nbcd\n", 2, 3),
            ("abc\r\n\r\nx\r\n", 3, 3),
            ("a\r\nlast\r", 2, 5),
        ] {
            for block in 1..=body.len().max(1) {
                let (got, max, marks) = indexed(body.as_bytes(), block);
                assert_eq!((got, max), (lines, longest), "{body:?} {block}");
                assert_eq!(marks, [0]);
            }
        }
    }

    /// 256줄마다 줄 시작을 기록한다
    #[test]
    fn index_marks_every_stride() {
        let stride = LARGE_INDEX_STRIDE as usize;
        assert_eq!(indexed("ab\n".repeat(stride - 1).as_bytes(), 7).2, [0]);
        assert_eq!(
            indexed("ab\n".repeat(stride * 2 + 1).as_bytes(), 7).2,
            [0, 3 * stride as u64, 6 * stride as u64]
        );
    }

    /// 색인이 진행 중이어도 공개한 줄까지는 답하고, 그 뒤는 빈 목록이다
    #[test]
    fn lines_are_served_while_indexing() {
        let body = "x\n".repeat(1000);
        let file = opened(body.as_bytes());
        assert!(read_lines(&file, 0, 10).unwrap().is_empty());
        let mut indexer = Indexer::new(0);
        indexer.feed(&body.as_bytes()[..600]);
        assert!(!indexer.publish(&file, false).done);
        assert_eq!(read_lines(&file, 290, 50).unwrap().len(), 10);
        assert!(read_lines(&file, 300, 50).unwrap().is_empty());
        run_index(&file, indexer, &|_| {});
        assert_eq!(read_lines(&file, 990, 50).unwrap().len(), 10);
    }

    /// 닫힌 핸들의 색인은 끝을 알리지 않고 멈춘다
    #[test]
    fn index_stops_when_closed() {
        let file = opened(b"a\nb\n");
        file.closed.store(true, Ordering::Relaxed);
        let reports = Mutex::new(Vec::new());
        run_index(&file, Indexer::new(0), &|p| reports.lock().unwrap().push(p));
        assert!(reports.lock().unwrap().iter().all(|p| !p.done));
        assert_eq!(file.index().lines, 0);
    }

    /// 상한을 넘으면 가장 오래 연 것을 닫고, 닫힌 것은 멈추라는 표시를 받는다
    #[test]
    fn table_closes_the_oldest_over_the_limit() {
        let mut table = Table::default();
        let first = Arc::new(opened(b""));
        let oldest = table.insert(Arc::clone(&first));
        let second = table.insert(Arc::new(opened(b"")));
        for _ in 2..LARGE_OPEN_MAX {
            table.insert(Arc::new(opened(b"")));
        }
        assert!(table.get(oldest).is_some() && !first.is_closed());
        let newest = table.insert(Arc::new(opened(b"")));
        assert!(table.get(oldest).is_none() && first.is_closed());
        assert!(table.get(second).is_some() && table.get(newest).is_some());
        assert_eq!(table.open.len(), LARGE_OPEN_MAX);
        table.close(second);
        table.close(second);
        assert!(table.get(second).is_none());
    }

    /// 앞부분만 남기는 긴 줄도 길이와 다음 줄의 시작이 정확하다 (`\r\n` 이 구간 경계에 걸리는 길이 포함)
    #[test]
    fn long_lines_keep_only_the_head() {
        for len in 1..40usize {
            let body = format!("{}\r\nnext\n{}", "a".repeat(len), "b".repeat(len));
            let file = opened(body.as_bytes());
            for block in 1..12 {
                let mut reader = LineReader::new(&file, 0, 8, block, || false);
                let mut got = Vec::new();
                while let Some(line) = reader.next_line().unwrap() {
                    got.push((reader.buf[line.head].to_vec(), line.len));
                }
                let kept = len.min(8);
                assert_eq!(
                    got,
                    [
                        (vec![b'a'; kept], len as u64),
                        (b"next".to_vec(), 4),
                        (vec![b'b'; kept], len as u64),
                    ],
                    "{len} {block}"
                );
            }
        }
    }

    /// 다바이트 글자 중간에서 자르지 않는다. 깨진 바이트가 앞에 있어도 자를 곳을 찾는다
    #[test]
    fn cuts_at_character_boundaries() {
        for (encoding, text) in [
            (FsEncoding::Utf8, "한글a😀끝"),
            (FsEncoding::EucKr, "a한글b끝말"),
            (FsEncoding::ShiftJis, "日本ｱ語a"),
            (FsEncoding::Gb18030, "a中😀文"),
        ] {
            let bytes = encoding.encode(text).unwrap();
            let edges: Vec<usize> = (0..=text.chars().count())
                .map(|n| {
                    let head: String = text.chars().take(n).collect();
                    encoding.encode(&head).unwrap().len()
                })
                .collect();
            for max in 0..=bytes.len() {
                let expected = edges.iter().copied().filter(|&e| e <= max).max().unwrap();
                assert_eq!(encoding.cut_at_char(&bytes, max), expected, "{text} {max}");
            }
        }
        assert_eq!(FsEncoding::Utf8.cut_at_char(b"\xffab\xed\x95\x9c", 4), 3);
    }

    /// 앞부분 판별: 뒤가 더 있을 때만 끝에서 잘린 글자를 허용한다
    #[test]
    fn detects_encoding_from_a_cut_prefix() {
        let utf8 = "가나다".as_bytes();
        assert_eq!(
            detect_prefix(&utf8[..8], true),
            Some((FsEncoding::Utf8, false))
        );
        assert_ne!(
            detect_prefix(&utf8[..8], false),
            Some((FsEncoding::Utf8, false))
        );
        let kr = FsEncoding::EucKr.encode("가나다").unwrap();
        assert_eq!(
            detect_prefix(&kr[..5], true),
            Some((FsEncoding::EucKr, true))
        );
        assert_eq!(detect_prefix(&[0xFF, 0xFF, 0xFF], true), None);
    }
}
