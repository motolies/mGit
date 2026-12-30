//! 읽기 전용 대용량 파일 뷰어 API: 열기·줄 색인·줄 조회·찾기. 작은 파일로도 같은 경로를 탄다 (크기 하한이 없다)
#![allow(clippy::unwrap_used)]

mod common;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use common::{collector, core};
use mgit_core::{
    Core, CoreError, FsEncoding, FsEntryKind, LARGE_HIT_LIMIT, LARGE_INDEX_STRIDE,
    LARGE_LINE_MAX_BYTES, LARGE_LINES_MAX, LargeFileOpen, LargeFindResult, LargeHit,
    LargeIndexProgress, LargeLine, LargeLines, SearchPattern, SessionId, TextSpan,
};
use mgit_model::CancelToken;
use tokio::sync::mpsc;

/// 폴더 세션 하나
struct Folder {
    core: Core,
    session: SessionId,
    path: PathBuf,
    _dir: tempfile::TempDir,
}

/// 연 파일. 사라질 때 닫는다 (핸들 표는 프로세스에 하나라 다른 테스트의 자리를 차지하지 않게)
struct Opened<'a> {
    core: &'a Core,
    handle: u32,
    size: u64,
    encoding: FsEncoding,
    guessed: bool,
    bom: bool,
    stamp: String,
    done: LargeIndexProgress,
}

impl Drop for Opened<'_> {
    fn drop(&mut self) {
        self.core.fs_large_close(self.handle);
    }
}

impl Folder {
    /// 빈 폴더를 연다
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("folder");
        std::fs::create_dir(&path).unwrap();
        let core = core().await;
        let (sink, _rx) = collector();
        let session = core.open_folder(&path, sink).await.unwrap().session;
        Self {
            core,
            session,
            path,
            _dir: dir,
        }
    }

    /// 파일을 쓴다
    fn write(&self, name: &str, body: impl AsRef<[u8]>) {
        std::fs::write(self.path.join(name), body).unwrap();
    }

    /// 진행을 보지 않고 연다
    async fn try_open(
        &self,
        name: &str,
        encoding: Option<FsEncoding>,
    ) -> Result<LargeFileOpen, CoreError> {
        self.core
            .fs_large_open(self.session, name, encoding, |_| {})
            .await
    }

    /// 열고 색인이 끝날 때까지 기다린다. `done` 은 한 번만, 마지막에 온다
    async fn open_as(&self, name: &str, choice: Option<FsEncoding>) -> Opened<'_> {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let result = self
            .core
            .fs_large_open(self.session, name, choice, move |p| {
                let _ = tx.send(p);
            })
            .await
            .unwrap();
        let LargeFileOpen::Opened {
            handle,
            size,
            encoding,
            guessed,
            bom,
            stamp,
        } = result
        else {
            panic!("열지 못했다: {result:?}");
        };
        let mut done = Vec::new();
        while let Some(progress) = rx.recv().await {
            assert!(done.is_empty(), "끝난 뒤의 진행");
            if progress.done {
                done.push(progress);
            }
        }
        Opened {
            core: &self.core,
            handle,
            size,
            encoding,
            guessed,
            bom,
            stamp,
            done: done[0],
        }
    }

    /// 내용을 써서 연다
    async fn open(&self, body: impl AsRef<[u8]>) -> Opened<'_> {
        self.write("big.log", body);
        self.open_as("big.log", None).await
    }
}

impl Opened<'_> {
    /// 줄 조회
    async fn lines(&self, start: u32, count: u32) -> Vec<LargeLine> {
        match self
            .core
            .fs_large_lines(self.handle, start, count)
            .await
            .unwrap()
        {
            LargeLines::Lines { start: at, lines } => {
                assert_eq!(at, start);
                lines
            }
            LargeLines::Closed => panic!("닫혔다"),
        }
    }

    /// 줄 글자만
    async fn texts(&self, start: u32, count: u32) -> Vec<String> {
        self.lines(start, count)
            .await
            .into_iter()
            .map(|l| l.text)
            .collect()
    }

    /// 찾은 줄과 결과
    async fn find(&self, pattern: SearchPattern) -> (Vec<LargeHit>, LargeFindResult) {
        let hits = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&hits);
        let result = self
            .core
            .fs_large_find(self.handle, pattern, CancelToken::new(), move |batch| {
                assert!(!batch.is_empty());
                sink.lock().unwrap().extend(batch);
            })
            .await
            .unwrap();
        let hits = std::mem::take(&mut *hits.lock().unwrap());
        (hits, result)
    }
}

/// 대소문자를 가리지 않는 글자 그대로의 조건
fn literal(text: &str) -> SearchPattern {
    SearchPattern {
        text: text.into(),
        ..SearchPattern::default()
    }
}

/// 정규식 조건
fn regex(text: &str) -> SearchPattern {
    SearchPattern {
        regex: true,
        ..literal(text)
    }
}

/// 일치 줄 하나
fn hit(line: u32, spans: &[(u32, u32)], hidden: u32) -> LargeHit {
    LargeHit {
        line,
        spans: spans
            .iter()
            .map(|&(start, end)| TextSpan { start, end })
            .collect(),
        hidden,
    }
}

/// 끝까지 찾은 결과
fn found(total: u32) -> LargeFindResult {
    LargeFindResult::Done {
        total,
        truncated: false,
    }
}

/// 줄 수: 끝 개행 뒤의 빈 줄은 세지 않고, 가장 긴 줄은 줄 끝을 뺀 바이트다
#[tokio::test(flavor = "multi_thread")]
async fn counts_lines_and_longest_line() {
    let folder = Folder::new().await;
    for (body, texts, longest) in [
        ("", &[][..], 0),
        ("\n", &[""], 0),
        ("a\nbcd", &["a", "bcd"], 3),
        ("a\nbcd\n", &["a", "bcd"], 3),
        ("a\r\n\r\n한글\r\n", &["a", "", "한글"], 6),
        ("\u{feff}ab\nc", &["ab", "c"], 2),
        ("\u{feff}", &[""], 0),
    ] {
        let file = folder.open(body).await;
        assert_eq!(file.size, body.len() as u64);
        assert_eq!(
            file.done,
            LargeIndexProgress {
                lines: texts.len() as u32,
                bytes: body.len() as u64,
                max_line_bytes: longest,
                done: true
            },
            "{body:?}"
        );
        assert_eq!(file.texts(0, 10).await, texts, "{body:?}");
        assert_eq!(file.bom, body.starts_with('\u{feff}'));
        assert!(!file.guessed);
    }
}

/// 기록점 앞뒤·중간·끝 너머를 정확히 읽고, 한 번에 `LARGE_LINES_MAX` 줄까지다. 앞부분 판별 크기(1 MiB)를 넘는 파일이다
#[tokio::test(flavor = "multi_thread")]
async fn reads_any_range() {
    let folder = Folder::new().await;
    let total = 40_000u32;
    let line = |n: u32| format!("line {n:06} {}", "x".repeat((n % 90) as usize));
    let body: String = (0..total).map(|n| line(n) + "\n").collect();
    assert!(body.len() > 1024 * 1024);
    let file = folder.open(&body).await;
    assert_eq!(file.done.lines, total);
    let stride = LARGE_INDEX_STRIDE;
    for start in [0, 1, stride - 1, stride, stride + 1, 20_011, total - 3] {
        let expected: Vec<String> = (start..(start + 5).min(total)).map(line).collect();
        assert_eq!(file.texts(start, 5).await, expected, "{start}");
    }
    assert!(file.lines(total, 5).await.is_empty());
    assert!(file.lines(u32::MAX, u32::MAX).await.is_empty());
    assert!(file.lines(3, 0).await.is_empty());
    assert_eq!(
        file.lines(7, u32::MAX).await.len(),
        LARGE_LINES_MAX as usize
    );
}

/// 긴 줄은 글자 경계에서 자르고 남은 바이트 수를 싣는다. 다음 줄은 온전하다
#[tokio::test(flavor = "multi_thread")]
async fn cuts_long_lines_at_characters() {
    let folder = Folder::new().await;
    let long = "한".repeat(1_000_000);
    let exact = "a".repeat(LARGE_LINE_MAX_BYTES);
    let file = folder
        .open(format!("{long}\r\nnext\n{exact}\r\n{exact}b"))
        .await;
    assert_eq!(file.done.max_line_bytes, 3_000_000);
    let lines = file.lines(0, 10).await;
    let kept = LARGE_LINE_MAX_BYTES / 3;
    assert_eq!(lines[0].text, "한".repeat(kept));
    assert_eq!(lines[0].rest_bytes, 3_000_000 - 3 * kept as u32);
    assert_eq!((lines[1].text.as_str(), lines[1].rest_bytes), ("next", 0));
    assert_eq!((lines[2].text.len(), lines[2].rest_bytes), (exact.len(), 0));
    assert_eq!((lines[3].text.len(), lines[3].rest_bytes), (exact.len(), 1));
}

/// EUC-KR 은 추정하고, 고른 인코딩은 그대로 쓴다. 읽을 수 없는 바이트는 U+FFFD 다
#[tokio::test(flavor = "multi_thread")]
async fn decodes_other_encodings() {
    let folder = Folder::new().await;
    let body = FsEncoding::EucKr.encode("첫 줄\n가나다 abc\n").unwrap();
    let guessed = folder.open(&body).await;
    assert_eq!(
        (guessed.encoding, guessed.guessed),
        (FsEncoding::EucKr, true)
    );
    assert_eq!(guessed.texts(0, 9).await, ["첫 줄", "가나다 abc"]);
    let chosen = folder.open_as("big.log", Some(FsEncoding::EucKr)).await;
    assert!(!chosen.guessed);
    let utf8 = folder.open_as("big.log", Some(FsEncoding::Utf8)).await;
    assert_eq!((utf8.encoding, utf8.guessed), (FsEncoding::Utf8, false));
    assert!(utf8.texts(1, 1).await[0].contains('\u{fffd}'));

    // 판별하는 앞부분(1 MiB)이 글자 중간에서 끊겨도 UTF-8 이다
    let file = folder.open("a".to_string() + &"한".repeat(400_000)).await;
    assert_eq!((file.encoding, file.guessed), (FsEncoding::Utf8, false));
}

/// UTF-16·바이너리·읽을 수 없는 인코딩은 열지 않는다
#[tokio::test(flavor = "multi_thread")]
async fn refuses_unsupported_contents() {
    let folder = Folder::new().await;
    let unsupported = |size| LargeFileOpen::UnsupportedEncoding { size };
    folder.write("utf16.txt", [0xFF, 0xFE, b'a', 0, b'\n', 0]);
    folder.write("binary.bin", b"ab\0cd");
    folder.write("broken.txt", [0xFF, 0xFF, 0xFF]);
    folder.write("plain.txt", "abc");
    for (name, choice, expected) in [
        ("utf16.txt", None, unsupported(6)),
        ("binary.bin", None, LargeFileOpen::Binary { size: 5 }),
        ("broken.txt", None, unsupported(3)),
        ("plain.txt", Some(FsEncoding::Utf16Le), unsupported(3)),
    ] {
        assert_eq!(folder.try_open(name, choice).await.unwrap(), expected);
    }
}

/// 경로 경계는 파일 보기와 같다: 루트 밖·`.git`·중간 링크는 거부, 없음·정규 파일 아님은 결과
#[tokio::test(flavor = "multi_thread")]
async fn keeps_the_path_boundary() {
    let folder = Folder::new().await;
    let outside = folder.path.parent().unwrap().join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("secret.txt"), "SECRET").unwrap();
    std::fs::create_dir(folder.path.join(".git")).unwrap();
    folder.write(".git/config", "x");
    let mut rejected = vec!["../outside/secret.txt", ".git/config", "/etc/hosts", ""];
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(&outside, folder.path.join("link-dir")).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.txt"), folder.path.join("link")).unwrap();
        rejected.push("link-dir/secret.txt");
        assert_eq!(
            folder.try_open("link", None).await.unwrap(),
            LargeFileOpen::Unsupported {
                kind: FsEntryKind::Symlink
            }
        );
    }
    for path in rejected {
        let result = folder.try_open(path, None).await;
        assert!(
            matches!(result, Err(CoreError::Invalid(_))),
            "{path}: {result:?}"
        );
    }
    assert_eq!(
        folder.try_open("none.log", None).await.unwrap(),
        LargeFileOpen::Missing
    );
    std::fs::create_dir(folder.path.join("dir")).unwrap();
    assert_eq!(
        folder.try_open("dir", None).await.unwrap(),
        LargeFileOpen::Unsupported {
            kind: FsEntryKind::Dir
        }
    );
}

/// 표지는 화면이 주기 검사로 견주는 `fs_file_stamps` 와 같고, 파일이 바뀌면 달라진다
#[tokio::test(flavor = "multi_thread")]
async fn stamp_matches_periodic_check() {
    let folder = Folder::new().await;
    let file = folder.open("a\n").await;
    let paths = vec!["big.log".to_string()];
    let now = || folder.core.fs_file_stamps(folder.session, &paths);
    assert_eq!(now().await.unwrap(), [Some(file.stamp.clone())]);
    folder.write("big.log", "a\nb\n");
    assert_ne!(now().await.unwrap(), [Some(file.stamp.clone())]);
}

/// 글자 그대로·대소문자·단어 단위·정규식. 위치는 UTF-16 단위다
#[tokio::test(flavor = "multi_thread")]
async fn finds_with_every_option() {
    let folder = Folder::new().await;
    let file = folder
        .open("\u{feff}Error a.b\r\n한글😀 error errors\n\naxb end\r\nlast error")
        .await;
    let (hits, result) = file.find(literal("error")).await;
    assert_eq!(
        hits,
        [
            hit(0, &[(0, 5)], 0),
            hit(1, &[(5, 10), (11, 16)], 0),
            hit(4, &[(5, 10)], 0)
        ]
    );
    assert_eq!(result, found(4));

    let case = SearchPattern {
        case_sensitive: true,
        ..literal("Error")
    };
    assert_eq!(file.find(case).await.0, [hit(0, &[(0, 5)], 0)]);
    let word = SearchPattern {
        whole_word: true,
        ..literal("error")
    };
    assert_eq!(file.find(word).await.1, found(3));
    assert_eq!(file.find(literal("a.b")).await.0, [hit(0, &[(6, 9)], 0)]);
    assert_eq!(file.find(regex("a.b")).await.1, found(2));
    // 줄 끝의 `\r` 은 줄에 들지 않고, 앵커는 줄마다 맞는다
    assert_eq!(file.find(regex("end$")).await.0, [hit(3, &[(4, 7)], 0)]);
    assert_eq!(file.find(regex("^e")).await.1, found(1));
    // 일치는 줄을 넘지 않고, 빈 일치는 세지 않는다
    assert_eq!(file.find(regex(r"b\s+")).await.1, found(1));
    assert_eq!(file.find(regex("q*")).await.1, found(0));
    assert_eq!(file.find(literal("end\r\nlast")).await.1, found(0));
    assert_eq!(file.find(literal("")).await.1, found(0));
}

/// 여러 구간에 걸친 파일에서 줄 번호가 정확하고, 읽을 수 없는 바이트 뒤의 위치도 보내는 글자와 맞는다
#[tokio::test(flavor = "multi_thread")]
async fn finds_far_lines_and_after_broken_bytes() {
    let folder = Folder::new().await;
    let mut body = Vec::new();
    let mut expected = Vec::new();
    for n in 0..60_000u32 {
        if n % 7_001 == 7_000 {
            expected.push(hit(n, &[(3, 9)], 0));
            body.extend_from_slice(b"\xe2\x98(needle)\n");
        } else {
            body.extend_from_slice(format!("ordinary line number {n:08} padding\n").as_bytes());
        }
    }
    // 앞부분(1 MiB)에 깨진 바이트가 있어 인코딩을 고른다
    folder.write("big.log", &body);
    let file = folder.open_as("big.log", Some(FsEncoding::Utf8)).await;
    let shown = file.texts(7_000, 1).await;
    let at = shown[0]
        .encode_utf16()
        .take_while(|&c| c != u16::from(b'n'))
        .count() as u32;
    for h in &mut expected {
        h.spans = vec![TextSpan {
            start: at,
            end: at + 6,
        }];
    }
    assert_eq!(file.find(literal("needle")).await.0, expected);
    assert_eq!(file.find(regex("n[e]{2}dle")).await.0, expected);
}

/// UTF-8 이 아니면 줄을 디코드해 찾는다
#[tokio::test(flavor = "multi_thread")]
async fn finds_in_euc_kr() {
    let folder = Folder::new().await;
    let long = "가".repeat(LARGE_LINE_MAX_BYTES);
    let body = FsEncoding::EucKr
        .encode(&format!("첫 줄\r\n가나 오류 abc 오류\n{long}끝\n"))
        .unwrap();
    let file = folder.open(body).await;
    let (hits, result) = file.find(literal("오류")).await;
    assert_eq!(hits, [hit(1, &[(3, 5), (10, 12)], 0)]);
    assert_eq!(result, found(2));
    assert_eq!(file.find(literal("끝")).await.0, [hit(2, &[], 1)]);
}

/// 보내지 않은 뒤쪽의 일치는 개수만 싣는다. 자른 곳에 걸친 일치도 뒤쪽이고, 줄의 앞 1 MiB 뒤는 찾지 않는다
#[tokio::test(flavor = "multi_thread")]
async fn hides_matches_past_the_cut() {
    let folder = Folder::new().await;
    let pad = "-".repeat(LARGE_LINE_MAX_BYTES - 5);
    let far = "-".repeat(2 * 1024 * 1024);
    let file = folder.open(format!("key{pad}key key{far}key\nkey")).await;
    let (hits, result) = file.find(literal("key")).await;
    assert_eq!(hits, [hit(0, &[(0, 3)], 2), hit(1, &[(0, 3)], 0)]);
    assert_eq!(result, found(4));
}

/// 상한에서 멈추고 알린다
#[tokio::test(flavor = "multi_thread")]
async fn stops_at_the_hit_limit() {
    let folder = Folder::new().await;
    let file = folder.open("aaa\n".repeat(LARGE_HIT_LIMIT as usize)).await;
    let (hits, result) = file.find(literal("a")).await;
    assert_eq!(
        result,
        LargeFindResult::Done {
            total: LARGE_HIT_LIMIT,
            truncated: true
        }
    );
    let sum: u32 = hits.iter().map(|h| h.spans.len() as u32 + h.hidden).sum();
    assert_eq!(sum, LARGE_HIT_LIMIT);
    assert!(hits.is_sorted_by_key(|h| h.line));
}

/// 취소·잘못된 정규식·닫힌 핸들
#[tokio::test(flavor = "multi_thread")]
async fn find_can_be_cancelled_refused_or_closed() {
    let folder = Folder::new().await;
    let file = folder.open("a line\n".repeat(400_000)).await;
    let find = |pattern, token: CancelToken| {
        let seen = token.clone();
        // 첫 묶음을 받으면 취소한다
        folder
            .core
            .fs_large_find(file.handle, pattern, token, move |_| seen.cancel())
    };
    assert_eq!(
        find(regex("l.ne"), CancelToken::new()).await.unwrap(),
        LargeFindResult::Cancelled
    );
    let cancelled = CancelToken::new();
    cancelled.cancel();
    assert_eq!(
        find(literal("none"), cancelled).await.unwrap(),
        LargeFindResult::Cancelled
    );
    assert!(matches!(
        find(regex("(a"), CancelToken::new()).await,
        Err(CoreError::Invalid(_))
    ));

    folder.core.fs_large_close(file.handle);
    folder.core.fs_large_close(file.handle);
    assert_eq!(
        find(literal("a"), CancelToken::new()).await.unwrap(),
        LargeFindResult::Closed
    );
    assert_eq!(
        folder.core.fs_large_lines(file.handle, 0, 5).await.unwrap(),
        LargeLines::Closed
    );
}

/// 연 뒤 파일이 줄면 읽히는 만큼만, 늘면 열 때의 크기까지만 다룬다
#[tokio::test(flavor = "multi_thread")]
async fn survives_outside_changes() {
    let folder = Folder::new().await;
    let file = folder.open("abcd\n".repeat(1000)).await;
    let path = folder.path.join("big.log");
    let on_disk = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
    on_disk.set_len(5 * 10 + 2).unwrap();
    assert_eq!(file.lines(8, 100).await.len(), 3);
    assert!(file.lines(900, 100).await.is_empty());
    assert_eq!(file.find(literal("bcd")).await.1, found(10));
    on_disk.set_len(0).unwrap();
    assert!(file.lines(0, 100).await.is_empty());
    assert_eq!(file.find(literal("a")).await.1, found(0));

    let file = folder.open("one\ntwo").await;
    std::fs::write(&path, "one\ntwo more\nthree\n").unwrap();
    assert_eq!(file.texts(0, 9).await, ["one", "two"]);
}

/// 실측용: `MGIT_LARGE_PERF_FILE` 의 파일로 열기·색인·찾기·끝 조회 시간을 출력한다. 찾을 글자는 `MGIT_LARGE_PERF_TEXT`
/// (없으면 파일에 드문 글자). `cargo test --release -p mgit-core --test fs_large -- --ignored --nocapture`
#[tokio::test(flavor = "multi_thread")]
#[ignore = "MGIT_LARGE_PERF_FILE 로 큰 파일을 지정해 손으로 돌린다"]
async fn perf_large_file() {
    let Ok(path) = std::env::var("MGIT_LARGE_PERF_FILE") else {
        eprintln!("MGIT_LARGE_PERF_FILE 이 없어 건너뜁니다");
        return;
    };
    let path = PathBuf::from(path).canonicalize().unwrap();
    let core = core().await;
    let (sink, _rx) = collector();
    let session = core
        .open_folder(path.parent().unwrap(), sink)
        .await
        .unwrap()
        .session;
    let name = path.file_name().unwrap().to_str().unwrap();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let from = Instant::now();
    let opened = core
        .fs_large_open(session, name, None, move |p| {
            let _ = tx.send(p);
        })
        .await
        .unwrap();
    let open_time = from.elapsed();
    let LargeFileOpen::Opened { handle, .. } = opened else {
        panic!("열지 못했다: {opened:?}");
    };
    let first = core.fs_large_lines(handle, 0, 200).await.unwrap();
    let first_time = from.elapsed();
    let mut last = None;
    while let Some(progress) = rx.recv().await {
        last = Some(progress);
    }
    let index_time = from.elapsed();
    let progress = last.unwrap();
    eprintln!("{opened:?}\n{progress:?}");
    let LargeLines::Lines { lines, .. } = first else {
        panic!("닫혔다");
    };
    eprintln!(
        "열기 {open_time:?}, 첫 {}줄 {first_time:?}, 색인 완료 {index_time:?}",
        lines.len()
    );

    let text = std::env::var("MGIT_LARGE_PERF_TEXT").unwrap_or_else(|_| "zq#no-such-text".into());
    for (label, pattern) in [
        ("글자", literal(&text)),
        ("정규식", regex(&regex_of(&text))),
    ] {
        let from = Instant::now();
        let result = core
            .fs_large_find(handle, pattern, CancelToken::new(), |_| {})
            .await
            .unwrap();
        eprintln!("{label} 찾기 {:?}: {result:?}", from.elapsed());
    }
    let from = Instant::now();
    let start = progress.lines.saturating_sub(LARGE_LINES_MAX);
    core.fs_large_lines(handle, start, LARGE_LINES_MAX)
        .await
        .unwrap();
    eprintln!("마지막 {LARGE_LINES_MAX}줄 {:?}", from.elapsed());
    core.fs_large_close(handle);
}

/// 같은 글자를 찾는 정규식 (영문·숫자가 아니면 이스케이프)
fn regex_of(text: &str) -> String {
    text.chars()
        .map(|c| {
            if c.is_alphanumeric() || c == ' ' {
                c.to_string()
            } else {
                format!(r"\x{{{:x}}}", u32::from(c))
            }
        })
        .collect()
}
