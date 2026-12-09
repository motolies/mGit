import type { FileDiff } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import {
  buildDocumentRows,
  buildSplitRows,
  buildUnifiedRows,
  changeStarts,
  hunkHeader,
  newLineAtRow,
  pairChanges,
  rowOfNewLine,
} from '../rows';
import {
  changeLineIndices,
  changeRangeKeys,
  changeUnits,
  countSelectedChanges,
  lineKey,
  rangeKeys,
  selectionFromKeys,
} from '../selection';
import { applyRanges, wordRanges } from '../word-diff';

/** 첫 hunk (없으면 실패) */
function hunk0() {
  const h = sample().hunks[0];
  if (!h) {
    throw new Error('hunk 없음');
  }
  return h;
}

/** 테스트용 diff: 컨텍스트, 삭제 2, 추가 1, 컨텍스트 */
function sample(): FileDiff {
  return {
    oldPath: 'a.rs',
    newPath: 'a.rs',
    change: { kind: 'modified' },
    binary: null,
    truncated: false,
    totalLines: 5,
    nonUtf8: false,
    hunks: [
      {
        oldStart: 1,
        oldLines: 4,
        newStart: 1,
        newLines: 3,
        section: 'fn main',
        lines: [
          { kind: 'context', oldNo: 1, newNo: 1, text: 'let a = 1;', noNewline: false },
          { kind: 'del', oldNo: 2, newNo: null, text: 'let b = 2;', noNewline: false },
          { kind: 'del', oldNo: 3, newNo: null, text: 'let c = 3;', noNewline: false },
          { kind: 'add', oldNo: null, newNo: 2, text: 'let b = 20;', noNewline: false },
          { kind: 'context', oldNo: 4, newNo: 3, text: 'done', noNewline: true },
        ],
      },
    ],
  };
}

describe('rows', () => {
  it('unified 행은 hunk 헤더 뒤에 줄이 오고 삭제·추가를 짝짓는다', () => {
    const rows = buildUnifiedRows(sample());
    expect(rows[0]).toEqual({ kind: 'hunk', hunk: 0, header: '@@ -1,4 +1,3 @@ fn main' });
    expect(rows).toHaveLength(6);
    const del = rows[2];
    const add = rows[4];
    expect(del?.kind === 'line' && del.pair?.index).toBe(3);
    expect(add?.kind === 'line' && add.pair?.index).toBe(1);
    const del2 = rows[3];
    expect(del2?.kind === 'line' && del2.pair).toBeNull();
    expect(hunkHeader({ ...hunk0(), section: '' })).toBe('@@ -1,4 +1,3 @@');
  });

  it('split 행은 컨텍스트를 양쪽에, 변경 묶음을 나란히 둔다', () => {
    const rows = buildSplitRows(sample());
    expect(rows.map((r) => r.kind)).toEqual(['hunk', 'split', 'split', 'split', 'split']);
    const first = rows[2];
    expect(first?.kind === 'split' && first.left?.index).toBe(1);
    expect(first?.kind === 'split' && first.right?.index).toBe(3);
    const second = rows[3];
    expect(second?.kind === 'split' && second.left?.index).toBe(2);
    expect(second?.kind === 'split' && second.right).toBeNull();
  });

  it('pairChanges 는 양방향 맵을 만든다', () => {
    const pairs = pairChanges(hunk0());
    expect([...pairs.entries()]).toEqual([
      [1, 3],
      [3, 1],
    ]);
  });
});

describe('변경 덩어리 (J)', () => {
  /** 줄 하나 */
  const line = (
    kind: 'context' | 'add' | 'del',
    oldNo: number | null,
    newNo: number | null,
    noNewline = false,
  ) => ({
    kind,
    text: `${kind} ${oldNo ?? ''}/${newNo ?? ''}`,
    oldNo,
    newNo,
    noNewline,
  });
  /** 구간 둘: 첫 구간 안에 덩어리 둘(삭제 하나 / 삭제 둘 + 추가 하나), 둘째 구간은 끝 줄이 "개행 없음" 인 추가 */
  const value = {
    oldPath: 'a.txt',
    newPath: 'a.txt',
    change: { kind: 'modified' },
    binary: null,
    truncated: false,
    totalLines: 20,
    nonUtf8: false,
    hunks: [
      {
        oldStart: 1,
        oldLines: 6,
        newStart: 1,
        newLines: 4,
        section: '',
        lines: [
          line('context', 1, 1),
          line('del', 2, null),
          line('context', 3, 2),
          line('del', 4, null),
          line('del', 5, null),
          line('add', null, 3),
          line('context', 6, 4),
        ],
      },
      {
        oldStart: 10,
        oldLines: 1,
        newStart: 8,
        newLines: 2,
        section: '',
        lines: [line('context', 10, 8), line('add', null, 9, true)],
      },
    ],
  } as unknown as FileDiff;

  it('문맥 줄과 구간 머리 줄이 덩어리를 끊고, 한 구간 안의 떨어진 변경은 덩어리가 둘이다', () => {
    // 통합: 0 머리 · 1 문맥 · 2 삭제 · 3 문맥 · 4·5 삭제 · 6 추가 · 7 문맥 · 8 머리 · 9 문맥 · 10 추가(개행 없음)
    expect(changeStarts(buildUnifiedRows(value))).toEqual([2, 4, 10]);
    // 좌우: 0 머리 · 1 문맥 · 2 삭제|빈칸 · 3 문맥 · 4 삭제|추가 · 5 삭제|빈칸 · 6 문맥 · 7 머리 · 8 문맥 · 9 빈칸|추가
    expect(changeStarts(buildSplitRows(value))).toEqual([2, 4, 9]);
  });

  it('전체 파일 보기도 같은 덩어리를 같은 차례로 갖는다', () => {
    const old = Array.from({ length: 12 }, (_, i) => `del ${i + 1}/`).join('\n');
    const next = Array.from({ length: 10 }, (_, i) => `add /${i + 1}`).join('\n');
    for (const mode of ['unified', 'split'] as const) {
      const starts = changeStarts(buildDocumentRows(value, `${old}\n`, next, mode));
      expect(starts).toHaveLength(3);
    }
  });
});

describe('selection', () => {
  it('키 집합을 hunk 별 정렬된 선택으로 바꾼다', () => {
    expect(selectionFromKeys([lineKey(1, 5), lineKey(0, 3), lineKey(1, 2), lineKey(1, 2)])).toEqual(
      [
        { hunk: 0, lines: [3] },
        { hunk: 1, lines: [2, 5] },
      ],
    );
    expect(selectionFromKeys(['bad'])).toEqual([]);
  });

  it('수정 쌍과 남은 삭제 행을 나누고 같은 구간의 표시 순서로 범위를 고른다', () => {
    expect(changeUnits(hunk0())).toEqual([[1, 3], [2]]);
    expect(changeRangeKeys(hunk0(), 0, 3, 2)).toEqual(['0:1', '0:3', '0:2']);
    expect(changeRangeKeys(hunk0(), 0, 2, 1)).toEqual(['0:1', '0:3', '0:2']);
    expect(countSelectedChanges(sample(), [{ hunk: 0, lines: [1, 3] }])).toBe(1);
    expect(countSelectedChanges(sample(), [{ hunk: 0, lines: [] }])).toBe(2);
    expect(countSelectedChanges(sample(), [])).toBe(0);
  });

  it('변경 줄 인덱스와 Shift 범위', () => {
    const h = hunk0();
    expect(changeLineIndices(h)).toEqual([1, 2, 3]);
    expect(rangeKeys(h, 0, 3, 1)).toEqual(['0:1', '0:2', '0:3']);
  });
});

describe('word-diff', () => {
  it('바뀐 단어 범위를 찾고 조각에 표시한다', () => {
    const w = wordRanges('let b = 2;', 'let b = 20;');
    expect(w.add.length).toBeGreaterThan(0);
    const pieces = applyRanges([{ text: 'let b = 20;', cls: '' }], w.add);
    const changed = pieces
      .filter((p) => p.changed)
      .map((p) => p.text)
      .join('');
    // '2' → '20' 은 '0' 하나가 끼어든 것이므로 그 글자만 강조된다
    expect(changed).toBe('0');
    expect(w.del).toEqual([]);
    expect(pieces.map((p) => p.text).join('')).toBe('let b = 20;');
  });

  it('완전히 다른 줄은 강조하지 않는다', () => {
    const w = wordRanges('abc', 'xyz');
    expect(w).toEqual({ del: [], add: [] });
    expect(applyRanges([{ text: 'xyz', cls: 'k' }], [])).toEqual([
      { text: 'xyz', cls: 'k', changed: false },
    ]);
  });

  it('범위가 조각 경계를 가로질러도 텍스트가 보존된다', () => {
    const pieces = applyRanges(
      [
        { text: 'ab', cls: 'x' },
        { text: 'cd', cls: 'y' },
      ],
      [[1, 3]],
    );
    expect(pieces).toEqual([
      { text: 'a', cls: 'x', changed: false },
      { text: 'b', cls: 'x', changed: true },
      { text: 'c', cls: 'y', changed: true },
      { text: 'd', cls: 'y', changed: false },
    ]);
  });
});

describe('새 파일 줄 번호로 행 찾기', () => {
  /** 줄 하나 */
  const line = (kind: 'context' | 'add' | 'del', oldNo: number | null, newNo: number | null) => ({
    kind,
    oldNo,
    newNo,
    text: `${kind} ${newNo ?? oldNo}`,
    noNewline: false,
  });
  // 두 구간: 새 파일 10~13번 줄(11번을 고침), 40~41번 줄(40번 위에서 한 줄 지움)
  const diff: FileDiff = {
    oldPath: 'a.ts',
    newPath: 'a.ts',
    change: { kind: 'modified' },
    binary: null,
    hunks: [
      {
        oldStart: 10,
        oldLines: 3,
        newStart: 10,
        newLines: 4,
        section: '',
        lines: [
          line('context', 10, 10),
          line('del', 11, null),
          line('add', null, 11),
          line('add', null, 12),
          line('context', 12, 13),
        ],
      },
      {
        oldStart: 38,
        oldLines: 3,
        newStart: 40,
        newLines: 2,
        section: '',
        lines: [line('del', 38, null), line('context', 39, 40), line('context', 40, 41)],
      },
    ],
    truncated: false,
    totalLines: 8,
    nonUtf8: false,
  };
  /** 그 행의 새 파일 쪽 줄 번호 */
  const newNoAt = (rows: ReturnType<typeof buildUnifiedRows>, index: number) => {
    const row = rows[index];
    if (!row || row.kind === 'hunk') return null;
    return (row.kind === 'line' ? row.ref.line.newNo : row.right?.line.newNo) ?? null;
  };

  it('통합·좌우 보기 모두 그 줄이 있는 행을 준다 (삭제 줄·구간 머리 줄은 건너뛴다)', () => {
    for (const rows of [buildUnifiedRows(diff), buildSplitRows(diff)]) {
      for (const wanted of [10, 11, 12, 13, 40, 41]) {
        expect(newNoAt(rows, rowOfNewLine(rows, wanted))).toBe(wanted);
      }
    }
  });

  it('보이는 행에 없는 줄(접힌 구간·범위 밖)은 줄 번호가 가장 가까운 행이다', () => {
    const rows = buildUnifiedRows(diff);
    // 20번 줄은 두 구간 사이에 접혀 있다: 13번이 40번보다 가깝다
    expect(newNoAt(rows, rowOfNewLine(rows, 20))).toBe(13);
    expect(newNoAt(rows, rowOfNewLine(rows, 35))).toBe(40);
    // 범위 밖
    expect(newNoAt(rows, rowOfNewLine(rows, 1))).toBe(10);
    expect(newNoAt(rows, rowOfNewLine(rows, 9_999))).toBe(41);
  });

  it('새 파일 쪽 줄이 하나도 없으면 -1 이다', () => {
    const deleted: FileDiff = {
      ...diff,
      newPath: null,
      change: { kind: 'deleted' },
      hunks: [
        {
          oldStart: 1,
          oldLines: 2,
          newStart: 0,
          newLines: 0,
          section: '',
          lines: [line('del', 1, null), line('del', 2, null)],
        },
      ],
    };
    expect(rowOfNewLine(buildUnifiedRows(deleted), 1)).toBe(-1);
    expect(rowOfNewLine([], 1)).toBe(-1);
  });
});

describe('행의 새 파일 줄 (현재 파일 편집)', () => {
  /** 줄 하나 */
  const line = (kind: 'context' | 'add' | 'del', oldNo: number | null, newNo: number | null) => ({
    kind,
    oldNo,
    newNo,
    text: `${kind} ${newNo ?? oldNo}`,
    noNewline: false,
  });
  /** 구간들로 된 diff */
  const diffOf = (...hunks: FileDiff['hunks']): FileDiff => ({
    oldPath: 'a.ts',
    newPath: 'a.ts',
    change: { kind: 'modified' },
    binary: null,
    hunks,
    truncated: false,
    totalLines: 8,
    nonUtf8: false,
  });
  // 구간 둘: 새 10~13번 줄(옛 11번 → 새 11·12번), 새 40~41번 줄(그 위에서 옛 38번을 지움)
  const diff = diffOf(
    {
      oldStart: 10,
      oldLines: 3,
      newStart: 10,
      newLines: 4,
      section: '',
      lines: [
        line('context', 10, 10),
        line('del', 11, null),
        line('add', null, 11),
        line('add', null, 12),
        line('context', 12, 13),
      ],
    },
    {
      oldStart: 38,
      oldLines: 3,
      newStart: 40,
      newLines: 2,
      section: '',
      lines: [line('del', 38, null), line('context', 39, 40), line('context', 40, 41)],
    },
  );

  it('통합 보기: 공통·추가 줄은 그 줄, 짝 있는 삭제 줄은 짝의 줄, 짝 없는 삭제 줄·구간 머리 줄은 아래 첫 줄', () => {
    const rows = buildUnifiedRows(diff);
    // 0 머리 · 1 공통 10 · 2 삭제(짝 11) · 3 추가 11 · 4 추가 12 · 5 공통 13 · 6 머리 · 7 삭제(짝 없음) · 8 공통 40 · 9 공통 41
    expect(rows.map((_, index) => newLineAtRow(rows, index))).toEqual([
      10, 10, 11, 11, 12, 13, 40, 40, 40, 41,
    ]);
  });

  it('좌우 보기: 오른쪽이 빈 행(지운 줄이 더 많음)은 지운 자리 아래의 첫 줄이다', () => {
    const rows = buildSplitRows(sample());
    // 0 머리 · 1 공통 1 · 2 삭제 2 | 추가 2 · 3 삭제 3 | 빈 칸 · 4 공통 3
    expect(rows.map((_, index) => newLineAtRow(rows, index))).toEqual([1, 1, 2, 3, 3]);
  });

  it('아래에 새 줄이 없으면(파일 끝에서 지움) 위쪽 마지막 줄의 다음 줄이다', () => {
    const tail = diffOf({
      oldStart: 1,
      oldLines: 2,
      newStart: 1,
      newLines: 1,
      section: '',
      lines: [line('context', 1, 1), line('del', 2, null)],
    });
    for (const rows of [buildUnifiedRows(tail), buildSplitRows(tail)]) {
      expect(newLineAtRow(rows, rows.length - 1)).toBe(2);
    }
  });

  it('새 파일 쪽 줄이 하나도 없으면(파일 삭제·빈 목록) null 이다', () => {
    const deleted: FileDiff = {
      ...diffOf({
        oldStart: 1,
        oldLines: 2,
        newStart: 0,
        newLines: 0,
        section: '',
        lines: [line('del', 1, null), line('del', 2, null)],
      }),
      newPath: null,
      change: { kind: 'deleted' },
    };
    for (const rows of [buildUnifiedRows(deleted), buildSplitRows(deleted)]) {
      expect(rows.map((_, index) => newLineAtRow(rows, index))).toEqual([null, null, null]);
    }
    expect(newLineAtRow([], 0)).toBeNull();
  });
});
