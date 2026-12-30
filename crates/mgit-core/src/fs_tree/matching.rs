//! 내용 검색과 여러 파일 바꾸기가 함께 쓰는 조건. 무엇을(`SearchPattern`) 어느 파일에서(`SearchFilter`) 찾을지와 줄 나누기·
//! 긴 줄 자르기를 한 곳에 둔다 — 검색이 보여 준 것과 바꾸기가 바꾸는 것이 어긋나지 않게 두 기능은 이것만 쓴다.

use std::path::Path;

use ignore::overrides::{Override, OverrideBuilder};
use serde::{Deserialize, Serialize};

use crate::CoreError;

/// 결과·미리보기 줄의 최대 글자 수. 긴 줄은 첫 일치 앞 `LINE_LEAD` 글자부터 자른다
pub(super) const LINE_WINDOW: usize = 300;
/// 긴 줄을 자를 때 첫 일치 앞에 남기는 글자 수
pub(super) const LINE_LEAD: usize = 40;

/// 찾을 것. 미리보기와 적용이 같은 값을 보내야 순번이 같은 일치를 가리킨다
#[derive(Clone, Debug, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchPattern {
    pub text: String,
    /// 끄면 글자 그대로 찾는다
    pub regex: bool,
    pub case_sensitive: bool,
    /// 일치의 양 끝이 단어 경계여야 한다. 한글·한자도 단어 글자라 조사가 붙은 낱말은 맞지 않는다
    pub whole_word: bool,
}

/// 찾을 파일의 범위. 경로는 모두 공간 경로(루트 기준, 그룹은 `별칭/…`)다
#[derive(Clone, Debug, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SearchFilter {
    /// 디렉터리나 파일 하나. 비면 세션 전체
    pub scope: String,
    /// 범위 아래의 하위 디렉터리도 찾는다
    pub recursive: bool,
    /// 경로에 이 글자가 든 파일만 (대소문자 무시). 비면 모두
    pub path_filter: String,
    /// 파일 마스크: 쉼표로 나눈 glob (`*.ts,!*.test.ts`, `*.{ts,tsx}`, 대소문자 무시). 비면 모두
    pub file_mask: String,
}

/// 줄 글자 안의 위치 (UTF-16 단위, 끝 제외)
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TextSpan {
    pub start: u32,
    pub end: u32,
}

impl SearchPattern {
    /// 정규식 원문. 정규식이 아니면 글자 그대로 찾도록 이스케이프한다
    fn source(&self) -> String {
        let body = if self.regex {
            self.text.clone()
        } else {
            regex::escape(&self.text)
        };
        // 양쪽 반 경계: 기호로 시작·끝나는 검색어(`C++`)도 이웃 글자만 보고 판단한다
        if self.whole_word {
            format!(r"\b{{start-half}}(?:{body})\b{{end-half}}")
        } else {
            body
        }
    }

    /// Rust 정규식으로 만든다
    pub(super) fn build(&self) -> Result<regex::Regex, CoreError> {
        regex::RegexBuilder::new(&self.source())
            .case_insensitive(!self.case_sensitive)
            .size_limit(1024 * 1024)
            .build()
            .map_err(|e| CoreError::Invalid(e.to_string()))
    }

    /// 디코드하지 않은 UTF-8 바이트에서 찾는 정규식. 글자열용(`build`)을 먼저 만들어 같은 것을 거부한다 — 바이트용만
    /// 받는 문법(`(?-u:\xFF)`)이 글자 중간에서 맞는 일이 없다
    pub(super) fn build_bytes(&self) -> Result<regex::bytes::Regex, CoreError> {
        self.build()?;
        regex::bytes::RegexBuilder::new(&self.source())
            .case_insensitive(!self.case_sensitive)
            .size_limit(1024 * 1024)
            .build()
            .map_err(|e| CoreError::Invalid(e.to_string()))
    }
}

/// 경로 필터와 파일 마스크
pub(super) struct PathTest {
    filter: String,
    mask: Override,
}

impl PathTest {
    /// 마스크의 glob 이 잘못됐으면 거부한다
    pub(super) fn new(filter: &SearchFilter) -> Result<Self, CoreError> {
        Ok(Self {
            filter: filter.path_filter.to_lowercase(),
            mask: build_mask(&filter.file_mask)?,
        })
    }

    /// 공간 경로가 필터와 마스크에 드는지
    pub(super) fn accepts(&self, shown: &str) -> bool {
        (self.filter.is_empty() || shown.to_lowercase().contains(&self.filter))
            && !self.mask.matched(Path::new(shown), false).is_ignore()
    }
}

/// 파일 마스크를 만든다. `!` 로 시작하는 glob 은 빼기이고, 빼기만 있으면 나머지가 모두 든다
fn build_mask(mask: &str) -> Result<Override, CoreError> {
    let invalid = |e: ignore::Error| CoreError::Invalid(e.to_string());
    let mut builder = OverrideBuilder::new("");
    builder.case_insensitive(true).map_err(invalid)?;
    for glob in split_mask(mask) {
        builder.add(glob).map_err(invalid)?;
    }
    builder.build().map_err(invalid)
}

/// 마스크를 쉼표로 나눈다. 중괄호 안의 쉼표(`*.{ts,tsx}`)는 나누지 않고, 빈 조각은 버린다
fn split_mask(mask: &str) -> impl Iterator<Item = &str> {
    let mut depth = 0usize;
    mask.split(move |c: char| {
        match c {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            _ => {}
        }
        c == ',' && depth == 0
    })
    .map(str::trim)
    .filter(|glob| !glob.is_empty())
}

/// 원문을 (줄 끝을 뺀 본문, 줄 끝) 으로 나눈다. 첫 줄 앞 BOM 은 본문에서 뺀다 (바꾸기 적용이 따로 붙인다)
pub(super) fn lines(text: &str) -> impl Iterator<Item = (&str, &str)> {
    text.strip_prefix('\u{feff}')
        .unwrap_or(text)
        .split_inclusive('\n')
        .map(|line| match line.strip_suffix('\n') {
            Some(rest) => match rest.strip_suffix('\r') {
                Some(body) => (body, "\r\n"),
                None => (rest, "\n"),
            },
            None => (line, ""),
        })
}

/// UTF-16 단위 길이 (편집기의 열과 같은 단위)
pub(super) fn utf16_len(text: &str) -> u32 {
    text.encode_utf16().count() as u32
}

/// 줄에서 보일 바이트 범위: 짧으면 줄 전체, 길면 첫 일치 앞 `LINE_LEAD` 글자부터 `LINE_WINDOW` 글자
pub(super) fn window(body: &str, first: usize) -> (usize, usize) {
    if body.chars().count() <= LINE_WINDOW {
        return (0, body.len());
    }
    let skip = body[..first].chars().count().saturating_sub(LINE_LEAD);
    let from = body.char_indices().nth(skip).map_or(body.len(), |(i, _)| i);
    let to = body[from..]
        .char_indices()
        .nth(LINE_WINDOW)
        .map_or(body.len(), |(i, _)| from + i);
    (from, to)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    /// 글자 그대로의 찾을 것
    fn literal(text: &str, whole_word: bool) -> regex::Regex {
        SearchPattern {
            text: text.into(),
            whole_word,
            ..SearchPattern::default()
        }
        .build()
        .unwrap()
    }

    /// 단어 단위는 양 끝 이웃 글자만 본다: 기호로 끝나는 검색어도 맞고, 한글 조사는 단어 글자라 맞지 않는다
    #[test]
    fn whole_word_uses_half_boundaries() {
        let word = literal("foo", true);
        assert!(word.is_match("a foo b") && word.is_match("(foo)") && word.is_match("foo"));
        assert!(!word.is_match("foobar") && !word.is_match("a_foo") && !word.is_match("foo1"));
        assert!(literal("foo", false).is_match("foobar"));
        assert!(
            literal("C++", true).is_match("C++ 코드") && !literal("C++", true).is_match("XC++")
        );
        assert!(literal("코드", true).is_match("이 코드 는"));
        assert!(!literal("코드", true).is_match("코드를"));
        // 정규식의 갈래 전체에 경계가 걸린다
        let either = SearchPattern {
            text: "ab|cd".into(),
            regex: true,
            whole_word: true,
            ..SearchPattern::default()
        }
        .build()
        .unwrap();
        assert!(either.is_match("x cd") && !either.is_match("xcd") && !either.is_match("abx"));
    }

    /// 파일 마스크: 이름 glob 은 어느 깊이에서나, `!` 는 빼기, 중괄호 안 쉼표는 나누지 않고, 대소문자를 가리지 않는다
    #[test]
    fn file_mask_accepts_globs() {
        let test = |mask: &str, path: &str| {
            PathTest::new(&SearchFilter {
                file_mask: mask.into(),
                ..SearchFilter::default()
            })
            .unwrap()
            .accepts(path)
        };
        for (mask, path, expected) in [
            ("", "src/a.ts", true),
            ("*.ts", "src/a.ts", true),
            ("*.ts", "src/a.rs", false),
            ("*.TS", "src/a.ts", true),
            ("*.ts,!*.test.ts", "src/a.test.ts", false),
            ("*.ts , !*.test.ts", "src/a.ts", true),
            ("!*.md", "README.md", false),
            ("!*.md", "src/a.ts", true),
            ("*.{ts,tsx},*.rs", "src/a.tsx", true),
            ("*.{ts,tsx},*.rs", "src/a.rs", true),
            ("*.{ts,tsx},*.rs", "src/a.md", false),
            ("README.md", "docs/README.md", true),
            ("docs/*.md", "docs/a.md", true),
            ("docs/*.md", "docs/sub/a.md", false),
            ("docs/**/*.md", "docs/sub/a.md", true),
        ] {
            assert_eq!(test(mask, path), expected, "{mask} {path}");
        }
        assert!(
            PathTest::new(&SearchFilter {
                file_mask: "[a".into(),
                ..SearchFilter::default()
            })
            .is_err()
        );
    }
}
