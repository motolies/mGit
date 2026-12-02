//! 부분 스테이징용 패치 생성 (CHG-03).
//!
//! 사용자가 고른 줄만 담은 패치를 만들어 `git apply --cached --recount` 로 적용한다.
//! 고르지 않은 변경은 "패치를 적용할 쪽"에 이미 있는 모습으로 바꾼다:
//! - 정방향(old → new 로 적용, stage): 미선택 `-` 는 컨텍스트, 미선택 `+` 는 제거
//! - 역방향(new 쪽에 `-R` 로 적용, unstage·discard): 미선택 `+` 는 컨텍스트, 미선택 `-` 는 제거
//!
//! `--recount` 는 줄 수만 다시 세므로 hunk 시작 위치는 여기서 맞춘다 (`hunk_starts`).
//! 끝 줄바꿈 없음 표시는 결과 쪽의 마지막 줄에만 남긴다 (`keep_no_newline_last`)

use std::collections::HashSet;

use mgit_model::{DiffChange, FileDiff, Hunk, LineKind, LineSelection};

/// 패치 머리의 시작 위치 (`-` 쪽, `+` 쪽). `git apply` 는 정방향이면 `+` 쪽, `-R` 이면 `-` 쪽 시작을
/// 탐색 위치로 쓰고, 앞 hunk 를 적용한 뒤의 줄 번호로 해석한다. 내용이 반복되는 파일에서는 이 위치가
/// 어긋나면 다른 곳에 적용되므로, 대상 쪽 번호에 앞서 적용한 hunk 의 줄 수 차이(`shift`)를 더한다
fn hunk_starts(
    hunk: &Hunk,
    old_count: u32,
    new_count: u32,
    shift: i64,
    reverse: bool,
) -> (u32, u32) {
    if reverse {
        // 추가된 파일 전체를 되돌릴 때만 `-` 쪽이 0 이다
        let old = if old_count == 0 && hunk.old_start == 0 {
            0
        } else {
            search_position(hunk.new_start, new_count, shift)
        };
        (old, hunk.new_start)
    } else {
        // 삭제된 파일 전체를 적용할 때만 `+` 쪽이 0 이다
        let new = if new_count == 0 && hunk.new_start == 0 {
            0
        } else {
            search_position(hunk.old_start, old_count, shift)
        };
        (hunk.old_start, new)
    }
}

/// 탐색 위치. 줄 수가 0 인 쪽의 시작은 "그 줄 뒤"를 뜻하므로 1을 더해 실제 위치로 맞춘다
fn search_position(start: u32, count: u32, shift: i64) -> u32 {
    let anchor = i64::from(start) + i64::from(count == 0);
    (anchor + shift).max(1) as u32
}

/// 패치 본문 한 줄: 접두(` `·`+`·`-`), 내용, 뒤에 `\ No newline at end of file` 을 붙일지
type PatchLine<'a> = (char, &'a str, bool);

/// 끝 줄바꿈 없음 표시는 `git apply` 가 바로 앞 줄의 줄바꿈을 그 줄이 속한 쪽(문맥 줄이면 양쪽)에서 지우게 하므로
/// 각 쪽의 마지막 줄에만 있어야 한다. 고르지 않은 변경을 바꾸고 나면 결과 쪽(정방향 `+`, 역방향 `-`)에서 표시 달린
/// 줄 뒤에 줄이 이어질 수 있다 (예: HEAD `a\nb` 에 `c` 를 더하고 `+c` 만 stage 하면 index 가 `a\nbc` 가 된다).
/// 그런 줄은 결과 쪽에서 줄바꿈을 갖게 한다:
/// - 문맥 줄(정방향의 고르지 않은 `-`)은 원래 쪽(표시 유지)과 결과 쪽(표시 없음) 두 줄로 쪼갠다. 줄 수는 그대로다
/// - 결과 쪽 전용 줄(역방향의 고른 `-`)은 표시만 뺀다
fn keep_no_newline_last<'a>(lines: &[PatchLine<'a>], reverse: bool) -> Vec<PatchLine<'a>> {
    let result_only = if reverse { '-' } else { '+' };
    let on_result = |prefix: char| prefix == ' ' || prefix == result_only;
    let mut out = Vec::with_capacity(lines.len() + 1);
    for (i, &(prefix, text, no_newline)) in lines.iter().enumerate() {
        let continued = no_newline
            && on_result(prefix)
            && lines[i + 1..].iter().any(|&(next, _, _)| on_result(next));
        match (continued, prefix) {
            (false, _) => out.push((prefix, text, no_newline)),
            // 표시는 원래 쪽(정방향 `-`, 역방향 `+`)에만 남긴다
            (true, ' ') => {
                out.push(('-', text, !reverse));
                out.push(('+', text, reverse));
            }
            (true, _) => out.push((prefix, text, false)),
        }
    }
    out
}

/// 선택한 줄만 담은 unified diff 를 만든다. 고른 hunk 가 하나도 없으면 `None`.
/// `reverse` 가 true 면 `git apply -R` 로 적용할 패치(역방향 규칙)를 만든다
pub fn build_partial_patch(
    diff: &FileDiff,
    selection: &[LineSelection],
    reverse: bool,
) -> Option<Vec<u8>> {
    let old_path = diff.old_path.as_deref();
    let new_path = diff.new_path.as_deref();
    let path = diff.path();
    if path.is_empty() || diff.binary.is_some() {
        return None;
    }
    let mut out = String::new();
    out.push_str(&format!("diff --git a/{path} b/{path}\n"));
    match diff.change {
        DiffChange::Added => out.push_str(&format!(
            "new file mode {:o}\n",
            diff.new_mode.unwrap_or(0o100644)
        )),
        DiffChange::Deleted => out.push_str(&format!(
            "deleted file mode {:o}\n",
            diff.old_mode.unwrap_or(0o100644)
        )),
        _ => {}
    }
    out.push_str(&format!(
        "--- {}\n",
        old_path
            .map(|p| format!("a/{p}"))
            .unwrap_or_else(|| "/dev/null".into())
    ));
    out.push_str(&format!(
        "+++ {}\n",
        new_path
            .map(|p| format!("b/{p}"))
            .unwrap_or_else(|| "/dev/null".into())
    ));

    let mut wrote_hunk = false;
    // 앞서 적용한 hunk 들이 만든 줄 수 차이. 고르지 않은 hunk 는 적용되지 않으므로 세지 않는다
    let mut shift = 0i64;
    let mut sorted: Vec<&LineSelection> = selection.iter().collect();
    sorted.sort_by_key(|s| s.hunk);
    sorted.dedup_by_key(|s| s.hunk);
    for sel in sorted {
        let Some(hunk) = diff.hunks.get(sel.hunk as usize) else {
            continue;
        };
        let chosen: HashSet<u32> = sel.lines.iter().copied().collect();
        let all = sel.lines.is_empty();
        let mut kept: Vec<PatchLine<'_>> = Vec::with_capacity(hunk.lines.len());
        let mut any_change = false;
        for (i, line) in hunk.lines.iter().enumerate() {
            let selected = all || chosen.contains(&(i as u32));
            let emitted: Option<char> = match (line.kind, selected, reverse) {
                (LineKind::Context, _, _) => Some(' '),
                (LineKind::Add, true, _) | (LineKind::Del, true, _) => {
                    any_change = true;
                    Some(if line.kind == LineKind::Add { '+' } else { '-' })
                }
                // 미선택 변경: 적용 대상 쪽의 모습으로
                (LineKind::Del, false, false) => Some(' '),
                (LineKind::Add, false, false) => None,
                (LineKind::Add, false, true) => Some(' '),
                (LineKind::Del, false, true) => None,
            };
            if let Some(prefix) = emitted {
                kept.push((prefix, line.text.as_str(), line.no_newline));
            }
        }
        if !any_change {
            continue;
        }
        let mut body = String::new();
        let mut old_count = 0u32;
        let mut new_count = 0u32;
        for (prefix, text, no_newline) in keep_no_newline_last(&kept, reverse) {
            match prefix {
                ' ' => {
                    old_count += 1;
                    new_count += 1;
                }
                '+' => new_count += 1,
                '-' => old_count += 1,
                _ => {}
            }
            body.push(prefix);
            body.push_str(text);
            body.push('\n');
            if no_newline {
                body.push_str("\\ No newline at end of file\n");
            }
        }
        let (old_start, new_start) = hunk_starts(hunk, old_count, new_count, shift, reverse);
        shift += if reverse {
            i64::from(old_count) - i64::from(new_count)
        } else {
            i64::from(new_count) - i64::from(old_count)
        };
        out.push_str(&format!(
            "@@ -{old_start},{old_count} +{new_start},{new_count} @@\n"
        ));
        out.push_str(&body);
        wrote_hunk = true;
    }
    wrote_hunk.then(|| out.into_bytes())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::parse::parse_diff;

    const SAMPLE: &str = "diff --git a/f.txt b/f.txt\nindex 1111111..2222222 100644\n--- a/f.txt\n+++ b/f.txt\n@@ -1,4 +1,4 @@\n a\n-b\n+B\n-c\n+C\n d\n";

    #[test]
    fn forward_partial_converts_unselected_del_to_context_and_drops_unselected_add() {
        let diff = &parse_diff(SAMPLE.as_bytes())[0];
        // 줄 인덱스: 0 a, 1 -b, 2 +B, 3 -c, 4 +C, 5 d  → b→B 만 선택
        let patch = build_partial_patch(
            diff,
            &[LineSelection {
                hunk: 0,
                lines: vec![1, 2],
            }],
            false,
        )
        .unwrap();
        let text = String::from_utf8(patch).unwrap();
        assert!(
            text.contains("@@ -1,4 +1,4 @@\n a\n-b\n+B\n c\n d\n"),
            "{text}"
        );
    }

    #[test]
    fn reverse_partial_converts_unselected_add_to_context_and_drops_unselected_del() {
        let diff = &parse_diff(SAMPLE.as_bytes())[0];
        let patch = build_partial_patch(
            diff,
            &[LineSelection {
                hunk: 0,
                lines: vec![1, 2],
            }],
            true,
        )
        .unwrap();
        let text = String::from_utf8(patch).unwrap();
        assert!(
            text.contains("@@ -1,4 +1,4 @@\n a\n-b\n+B\n C\n d\n"),
            "{text}"
        );
    }

    /// 앞 hunk 는 위에 6줄 추가, 뒤 hunk 는 한 줄 수정
    const TWO_HUNKS: &str = "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,2 +1,8 @@\n+n1\n+n2\n+n3\n+n4\n+n5\n+n6\n a\n b\n@@ -24,3 +30,3 @@\n x\n-y\n+Y\n z\n";

    /// 고른 hunk 들로 패치를 만들어 문자열로
    fn patch_of(sample: &str, hunks: &[u32], reverse: bool) -> String {
        let diff = &parse_diff(sample.as_bytes())[0];
        let selection: Vec<LineSelection> = hunks
            .iter()
            .map(|&hunk| LineSelection {
                hunk,
                lines: vec![],
            })
            .collect();
        String::from_utf8(build_partial_patch(diff, &selection, reverse).unwrap()).unwrap()
    }

    #[test]
    fn skipped_hunk_does_not_shift_forward_target_position() {
        // index 에는 앞 hunk 가 없으므로 뒤 hunk 의 위치는 old 쪽 번호 그대로다
        let text = patch_of(TWO_HUNKS, &[1], false);
        assert!(text.contains("@@ -24,3 +24,3 @@\n"), "{text}");
    }

    #[test]
    fn skipped_hunk_does_not_shift_reverse_target_position() {
        // -R 은 `-` 쪽 시작을 탐색 위치로 쓰므로 대상(new 쪽) 번호를 넣어야 한다
        let text = patch_of(TWO_HUNKS, &[1], true);
        assert!(text.contains("@@ -30,3 +30,3 @@\n"), "{text}");
    }

    #[test]
    fn applied_hunks_accumulate_offset_in_both_directions() {
        let forward = patch_of(TWO_HUNKS, &[0, 1], false);
        assert!(forward.contains("@@ -1,2 +1,8 @@\n"), "{forward}");
        assert!(forward.contains("@@ -24,3 +30,3 @@\n"), "{forward}");
        // 역방향: 앞 hunk 를 되돌리면 6줄 줄어든 뒤의 위치에서 찾는다
        let reverse = patch_of(TWO_HUNKS, &[0, 1], true);
        assert!(reverse.contains("@@ -1,2 +1,8 @@\n"), "{reverse}");
        assert!(reverse.contains("@@ -24,3 +30,3 @@\n"), "{reverse}");
    }

    #[test]
    fn zero_context_hunks_keep_insert_and_delete_positions() {
        let insert =
            "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -3,0 +4,2 @@\n+p\n+q\n";
        assert!(
            patch_of(insert, &[0], false).contains("@@ -3,0 +4,2 @@\n"),
            "{}",
            patch_of(insert, &[0], false)
        );
        assert!(
            patch_of(insert, &[0], true).contains("@@ -4,0 +4,2 @@\n"),
            "{}",
            patch_of(insert, &[0], true)
        );
        let delete = "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -5 +4,0 @@\n-x\n";
        assert!(
            patch_of(delete, &[0], false).contains("@@ -5,1 +5,0 @@\n"),
            "{}",
            patch_of(delete, &[0], false)
        );
        assert!(
            patch_of(delete, &[0], true).contains("@@ -5,1 +4,0 @@\n"),
            "{}",
            patch_of(delete, &[0], true)
        );
    }

    #[test]
    fn whole_hunk_when_lines_empty_and_none_when_nothing_selected() {
        let diff = &parse_diff(SAMPLE.as_bytes())[0];
        let whole = build_partial_patch(
            diff,
            &[LineSelection {
                hunk: 0,
                lines: vec![],
            }],
            false,
        )
        .unwrap();
        assert!(
            String::from_utf8(whole)
                .unwrap()
                .contains("-b\n+B\n-c\n+C\n")
        );
        assert!(
            build_partial_patch(
                diff,
                &[LineSelection {
                    hunk: 0,
                    lines: vec![0]
                }],
                false
            )
            .is_none(),
            "컨텍스트만 고르면 변경이 없다"
        );
        assert!(build_partial_patch(diff, &[], false).is_none());
    }

    /// 줄 끝 `\` 를 끝 줄바꿈 없음 표시 줄로 바꾼다 (기대값을 짧게 쓰기 위해)
    fn marked(text: &str) -> String {
        text.replace("\\\n", "\\ No newline at end of file\n")
    }

    /// 첫 hunk 에서 `lines` 만 골라 만든 패치
    fn lines_patch(sample: &str, lines: &[u32], reverse: bool) -> String {
        let diff = &parse_diff(sample.as_bytes())[0];
        let selection = [LineSelection {
            hunk: 0,
            lines: lines.to_vec(),
        }];
        String::from_utf8(build_partial_patch(diff, &selection, reverse).unwrap()).unwrap()
    }

    /// HEAD `a\nb` → `a\nB\nc` (둘 다 끝 줄바꿈 없음). 줄: 0 ` a`, 1 `-b`(표시), 2 `+B`, 3 `+c`(표시)
    fn no_newline_sample() -> String {
        marked(
            "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n a\n-b\n\\\n+B\n+c\n\\\n",
        )
    }

    #[test]
    fn forward_splits_unselected_last_line_when_a_selected_add_follows() {
        // index 에 남는 `b` 뒤에 `c` 가 오므로 결과 쪽 `b` 는 줄바꿈을 가져야 한다
        let text = lines_patch(&no_newline_sample(), &[3], false);
        assert!(
            text.ends_with(&marked("@@ -1,2 +1,3 @@\n a\n-b\n\\\n+b\n+c\n\\\n")),
            "{text}"
        );
    }

    #[test]
    fn forward_split_ends_with_newline_when_the_last_add_is_not_selected() {
        let text = lines_patch(&no_newline_sample(), &[2], false);
        assert!(
            text.ends_with(&marked("@@ -1,2 +1,3 @@\n a\n-b\n\\\n+b\n+B\n")),
            "{text}"
        );
    }

    #[test]
    fn forward_selected_del_keeps_its_marker() {
        let text = lines_patch(&no_newline_sample(), &[1, 3], false);
        assert!(
            text.ends_with(&marked("@@ -1,2 +1,2 @@\n a\n-b\n\\\n+c\n\\\n")),
            "{text}"
        );
    }

    #[test]
    fn reverse_drops_marker_of_selected_del_when_context_follows() {
        // `-R` 의 결과 쪽(`-`)에서 되살린 `b` 뒤에 `B`·`c` 가 남는다
        let text = lines_patch(&no_newline_sample(), &[1], true);
        assert!(
            text.ends_with(&marked("@@ -1,4 +1,3 @@\n a\n-b\n B\n c\n\\\n")),
            "{text}"
        );
    }

    #[test]
    fn reverse_drops_marker_of_selected_del_before_selected_add() {
        let text = lines_patch(&no_newline_sample(), &[1, 2], true);
        assert!(
            text.ends_with(&marked("@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n\\\n")),
            "{text}"
        );
    }

    #[test]
    fn reverse_unselected_del_is_dropped_and_markers_stay() {
        let text = lines_patch(&no_newline_sample(), &[3], true);
        assert!(
            text.ends_with(&marked("@@ -1,2 +1,3 @@\n a\n B\n+c\n\\\n")),
            "{text}"
        );
    }

    #[test]
    fn all_lines_or_whole_hunk_keep_the_original_markers() {
        let original = marked("@@ -1,2 +1,3 @@\n a\n-b\n\\\n+B\n+c\n\\\n");
        for reverse in [false, true] {
            for lines in [vec![], vec![1, 2, 3]] {
                let text = lines_patch(&no_newline_sample(), &lines, reverse);
                assert!(text.ends_with(&original), "{reverse} {lines:?}\n{text}");
            }
        }
    }

    #[test]
    fn split_does_not_change_hunk_positions_of_two_hunks() {
        let sample = marked(
            "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,4 +1,4 @@\n-x\n+X\n l2\n l3\n l4\n@@ -6,4 +6,5 @@\n l6\n l7\n l8\n-b\n\\\n+b\n+c\n\\\n",
        );
        let diff = &parse_diff(sample.as_bytes())[0];
        let selection = |last: u32| {
            [
                LineSelection {
                    hunk: 0,
                    lines: vec![],
                },
                LineSelection {
                    hunk: 1,
                    lines: vec![last],
                },
            ]
        };
        let forward =
            String::from_utf8(build_partial_patch(diff, &selection(5), false).unwrap()).unwrap();
        assert!(forward.contains("@@ -1,4 +1,4 @@\n"), "{forward}");
        assert!(
            forward.ends_with(&marked(
                "@@ -6,4 +6,5 @@\n l6\n l7\n l8\n-b\n\\\n+b\n+c\n\\\n"
            )),
            "{forward}"
        );
        let reverse =
            String::from_utf8(build_partial_patch(diff, &selection(3), true).unwrap()).unwrap();
        assert!(reverse.contains("@@ -1,4 +1,4 @@\n"), "{reverse}");
        assert!(
            reverse.ends_with(&marked("@@ -6,6 +6,5 @@\n l6\n l7\n l8\n-b\n b\n c\n\\\n")),
            "{reverse}"
        );
    }

    /// 공백 무시 화면에서 문맥 줄 표시를 index 에 맞춘 뒤의 정방향(stage): 표시 달린 문맥 ` b` 뒤에 결과 쪽 `+c` 가
    /// 오면 ` b` 를 원래 쪽 `-b`(표시)와 결과 쪽 `+b` 로 쪼갠다
    #[test]
    fn forward_splits_a_marked_context_line_followed_by_an_add() {
        let sample = marked(
            "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,2 +1,3 @@\n a\n b\n\\\n+c\n\\\n",
        );
        let text = lines_patch(&sample, &[], false);
        assert!(
            text.ends_with(&marked("@@ -1,2 +1,3 @@\n a\n-b\n\\\n+b\n+c\n\\\n")),
            "{text}"
        );
    }

    /// 역방향(unstage·discard): 표시 달린 문맥 ` b` 뒤에 결과 쪽(`-R` 의 `-`) `-c` 가 오면 ` b` 를 결과 쪽 `-b` 와
    /// 원래 쪽 `+b`(표시)로 쪼갠다
    #[test]
    fn reverse_splits_a_marked_context_line_followed_by_a_del() {
        let sample = marked(
            "diff --git a/f b/f\nindex 1..2 100644\n--- a/f\n+++ b/f\n@@ -1,3 +1,2 @@\n a\n b\n\\\n-c\n",
        );
        let text = lines_patch(&sample, &[], true);
        assert!(
            text.ends_with(&marked("@@ -1,3 +1,2 @@\n a\n-b\n+b\n\\\n-c\n")),
            "{text}"
        );
    }

    #[test]
    fn new_file_lines_are_unchanged() {
        let sample = marked(
            "diff --git a/f b/f\nnew file mode 100644\nindex 0000000..1111111\n--- /dev/null\n+++ b/f\n@@ -0,0 +1,2 @@\n+a\n+b\n\\\n",
        );
        let forward = lines_patch(&sample, &[1], false);
        assert!(
            forward.ends_with(&marked("@@ -0,0 +1,1 @@\n+b\n\\\n")),
            "{forward}"
        );
        let reverse = lines_patch(&sample, &[0], true);
        assert!(
            reverse.ends_with(&marked("@@ -1,1 +1,2 @@\n+a\n b\n\\\n")),
            "{reverse}"
        );
    }

    #[test]
    fn deleted_file_lines_are_unchanged() {
        // 고르지 않은 마지막 `-b` 는 결과 쪽에서도 마지막이라 문맥 줄에 표시가 남는다
        let sample = marked(
            "diff --git a/f b/f\ndeleted file mode 100644\nindex 1111111..0000000\n--- a/f\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-a\n-b\n\\\n",
        );
        let forward = lines_patch(&sample, &[0], false);
        assert!(
            forward.ends_with(&marked("@@ -1,2 +1,1 @@\n-a\n b\n\\\n")),
            "{forward}"
        );
        let reverse = lines_patch(&sample, &[1], true);
        assert!(
            reverse.ends_with(&marked("@@ -1,1 +0,0 @@\n-b\n\\\n")),
            "{reverse}"
        );
    }
}
