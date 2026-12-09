import type { DiffLine, FileDiff, Hunk } from '@mgit/ipc';

/** 줄 하나의 위치: hunk 번호와 그 안의 인덱스 */
export interface LineRef {
  hunk: number;
  index: number;
  line: DiffLine;
}

/** 표시 행 (unified·split 공용) */
export type DiffRow =
  | { kind: 'hunk'; hunk: number; header: string }
  | { kind: 'line'; ref: LineRef; pair: LineRef | null }
  | { kind: 'split'; hunk: number; left: LineRef | null; right: LineRef | null };

/** `@@ -a,b +c,d @@ section` 형식의 헤더 문구 */
export function hunkHeader(h: Hunk): string {
  const section = h.section ? ` ${h.section}` : '';
  return `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@${section}`;
}

/**
 * hunk 안에서 "삭제 묶음 뒤 추가 묶음" 을 같은 순서로 짝짓는다 (단어 강조 대상).
 * 돌려주는 맵은 양방향이다 (삭제 인덱스 → 추가 인덱스, 추가 → 삭제)
 */
export function pairChanges(h: Hunk): Map<number, number> {
  const pairs = new Map<number, number>();
  let i = 0;
  while (i < h.lines.length) {
    if (h.lines[i]?.kind !== 'del') {
      i++;
      continue;
    }
    const dels: number[] = [];
    while (i < h.lines.length && h.lines[i]?.kind === 'del') {
      dels.push(i);
      i++;
    }
    const adds: number[] = [];
    while (i < h.lines.length && h.lines[i]?.kind === 'add') {
      adds.push(i);
      i++;
    }
    const n = Math.min(dels.length, adds.length);
    for (let k = 0; k < n; k++) {
      const d = dels[k];
      const a = adds[k];
      if (d !== undefined && a !== undefined) {
        pairs.set(d, a);
        pairs.set(a, d);
      }
    }
  }
  return pairs;
}

/** unified 행 목록 */
export function buildUnifiedRows(diff: FileDiff): DiffRow[] {
  const rows: DiffRow[] = [];
  diff.hunks.forEach((h, hi) => {
    rows.push({ kind: 'hunk', hunk: hi, header: hunkHeader(h) });
    const pairs = pairChanges(h);
    h.lines.forEach((line, li) => {
      const p = pairs.get(li);
      const pairLine = p === undefined ? undefined : h.lines[p];
      rows.push({
        kind: 'line',
        ref: { hunk: hi, index: li, line },
        pair: p !== undefined && pairLine ? { hunk: hi, index: p, line: pairLine } : null,
      });
    });
  });
  return rows;
}

/** split(나란히) 행 목록: 컨텍스트는 양쪽, 삭제·추가 묶음은 같은 행에 짝지어 둔다 */
export function buildSplitRows(diff: FileDiff): DiffRow[] {
  const rows: DiffRow[] = [];
  diff.hunks.forEach((h, hi) => {
    rows.push({ kind: 'hunk', hunk: hi, header: hunkHeader(h) });
    let i = 0;
    while (i < h.lines.length) {
      const line = h.lines[i];
      if (!line) {
        break;
      }
      if (line.kind === 'context') {
        const ref = { hunk: hi, index: i, line };
        rows.push({ kind: 'split', hunk: hi, left: ref, right: ref });
        i++;
        continue;
      }
      const dels: LineRef[] = [];
      while (i < h.lines.length && h.lines[i]?.kind === 'del') {
        const l = h.lines[i];
        if (l) {
          dels.push({ hunk: hi, index: i, line: l });
        }
        i++;
      }
      const adds: LineRef[] = [];
      while (i < h.lines.length && h.lines[i]?.kind === 'add') {
        const l = h.lines[i];
        if (l) {
          adds.push({ hunk: hi, index: i, line: l });
        }
        i++;
      }
      const n = Math.max(dels.length, adds.length);
      for (let k = 0; k < n; k++) {
        rows.push({ kind: 'split', hunk: hi, left: dels[k] ?? null, right: adds[k] ?? null });
      }
      if (dels.length === 0 && adds.length === 0) {
        i++; // 알 수 없는 종류: 무한 루프 방지
      }
    }
  });
  return rows;
}

/** 문맥이 아닌 행인지 — 통합 보기는 추가·삭제 줄, 좌우 보기는 어느 한쪽이라도 추가·삭제인 행. 구간 머리 줄은 아니다 */
export function isChangeRow(row: DiffRow): boolean {
  if (row.kind === 'hunk') return false;
  if (row.kind === 'line') return row.ref.line.kind !== 'context';
  return (
    (!!row.left && row.left.line.kind !== 'context') ||
    (!!row.right && row.right.line.kind !== 'context')
  );
}

/**
 * 변경 덩어리마다 첫 행 번호 (반응성 J). 덩어리는 문맥이 아닌 행(`isChangeRow`)이 이어진 한 묶음이고, 문맥 줄과 구간 머리 줄이
 * 덩어리를 끊는다 — 한 구간 안에 떨어진 변경이 둘이면 덩어리도 둘이다. 다음/이전 변경·"n / 전체"·변경 위치 띠의 단위다
 */
export function changeStarts(rows: readonly DiffRow[]): number[] {
  const starts: number[] = [];
  let inside = false;
  rows.forEach((row, index) => {
    const change = isChangeRow(row);
    if (change && !inside) starts.push(index);
    inside = change;
  });
  return starts;
}

/** 그 행이 든 변경 덩어리의 첫 행과 마지막 행. 덩어리 밖(문맥·구간 머리 줄)이면 null */
export function chunkAt(
  rows: readonly DiffRow[],
  index: number,
): { start: number; end: number } | null {
  const change = (at: number) => {
    const row = rows[at];
    return row !== undefined && isChangeRow(row);
  };
  if (!change(index)) return null;
  let start = index;
  let end = index;
  while (change(start - 1)) start -= 1;
  while (change(end + 1)) end += 1;
  return { start, end };
}

/** 행의 새 파일 쪽 줄 번호 (통합 보기의 삭제 줄, 좌우 보기에서 오른쪽이 빈 행, 구간 머리 줄은 null) */
function newLineOf(row: DiffRow): number | null {
  if (row.kind === 'hunk') return null;
  return (row.kind === 'line' ? row.ref.line.newNo : row.right?.line.newNo) ?? null;
}

/**
 * 그 행이 가리키는 새 파일 쪽 줄 번호 ("현재 파일 편집" 이 편집기에서 보일 줄). 행에 새 파일 쪽 줄이 없으면(통합 보기의 삭제 줄,
 * 좌우 보기에서 오른쪽이 빈 행, 구간 머리 줄) 통합 보기의 짝(바뀐 줄) → 아래쪽 첫 새 줄 → 위쪽 마지막 새 줄의 다음 줄 차례로
 * 정한다 — 지운 줄은 지운 자리의 줄로 간다. 새 파일 쪽 줄이 하나도 없으면(파일을 지운 diff, 빈 diff) null
 */
export function newLineAtRow(rows: readonly DiffRow[], index: number): number | null {
  const row = rows[index];
  const own = row ? newLineOf(row) : null;
  if (own !== null) return own;
  if (row?.kind === 'line' && row.pair?.line.newNo != null) return row.pair.line.newNo;
  for (let below = index + 1; below < rows.length; below += 1) {
    const next = rows[below];
    const at = next ? newLineOf(next) : null;
    if (at !== null) return at;
  }
  for (let above = Math.min(index, rows.length) - 1; above >= 0; above -= 1) {
    const previous = rows[above];
    const at = previous ? newLineOf(previous) : null;
    if (at !== null) return at + 1;
  }
  return null;
}

/**
 * 새 파일 기준 `line` 번째 줄이 있는 행. 그 줄이 행 목록에 없으면("변경 주변" 보기에서 접힌 구간의 줄, 파일 범위를 넘는
 * 줄 번호) 줄 번호가 가장 가까운 행이다 — 그 줄에 가장 가까운 구간의 가장자리가 된다. 같은 거리면 위쪽 행. 새 파일 쪽
 * 줄이 하나도 없으면(파일을 지운 diff, 빈 diff) -1
 */
export function rowOfNewLine(rows: readonly DiffRow[], line: number): number {
  let best = -1;
  let distance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const at = row ? newLineOf(row) : null;
    if (at === null) continue;
    const gap = Math.abs(at - line);
    if (gap < distance) {
      best = index;
      distance = gap;
      if (gap === 0) break;
    }
  }
  return best;
}

/** 모드에 따라 행 목록을 만든다 */
export function buildRows(diff: FileDiff, mode: 'unified' | 'split'): DiffRow[] {
  return mode === 'split' ? buildSplitRows(diff) : buildUnifiedRows(diff);
}

/** 원문의 개행을 보존하면서 실제 파일 줄만 분리한다. 마지막 LF는 빈 줄을 추가하지 않는다. */
export function sourceLines(content: string): string[] {
  if (!content) return [];
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

/** 원문 행은 음수 hunk로 구분하여 Git의 부분 작업 인덱스에 연결되지 않게 한다. */
export function sourceRef(
  lines: string[],
  index: number,
  side: 'old' | 'new',
  content: string,
): LineRef | null {
  const text = lines[index];
  if (text === undefined) return null;
  return {
    hunk: side === 'old' ? -1 : -2,
    index,
    line: {
      kind: 'context',
      text,
      oldNo: side === 'old' ? index + 1 : null,
      newNo: side === 'new' ? index + 1 : null,
      noNewline: index === lines.length - 1 && !content.endsWith('\n'),
    },
  };
}

/** 패치의 구간과 변경 인덱스를 유지하고, 구간 사이에는 양쪽 원문을 각각 채운다. */
export function buildDocumentRows(
  diff: FileDiff,
  oldContent: string,
  newContent: string,
  mode: 'unified' | 'split',
): DiffRow[] {
  const oldLines = sourceLines(oldContent);
  const newLines = sourceLines(newContent);
  const rows: DiffRow[] = [];
  let oldAt = 0;
  let newAt = 0;
  /** 문맥 행은 좌우 내용을 따로 보존하며 통합 모드에서도 공백 차이를 숨기지 않는다. */
  const contextUntil = (oldEnd: number, newEnd: number) => {
    while (oldAt < oldEnd || newAt < newEnd) {
      const left = oldAt < oldEnd ? sourceRef(oldLines, oldAt++, 'old', oldContent) : null;
      const right = newAt < newEnd ? sourceRef(newLines, newAt++, 'new', newContent) : null;
      if (mode === 'split') {
        rows.push({ kind: 'split', hunk: -1, left, right });
      } else if (
        left &&
        right &&
        left.line.text === right.line.text &&
        left.line.noNewline === right.line.noNewline
      ) {
        rows.push({
          kind: 'line',
          ref: { ...right, line: { ...right.line, oldNo: left.line.oldNo } },
          pair: null,
        });
      } else {
        if (left) rows.push({ kind: 'line', ref: left, pair: null });
        if (right) rows.push({ kind: 'line', ref: right, pair: null });
      }
    }
  };
  diff.hunks.forEach((h, hi) => {
    contextUntil(
      Math.min(oldLines.length, h.oldStart - (h.oldLines > 0 ? 1 : 0)),
      Math.min(newLines.length, h.newStart - (h.newLines > 0 ? 1 : 0)),
    );
    rows.push({ kind: 'hunk', hunk: hi, header: hunkHeader(h) });
    let i = 0;
    while (i < h.lines.length) {
      const line = h.lines[i];
      if (!line) break;
      if (line.kind === 'context') {
        contextUntil(line.oldNo ?? oldAt, line.newNo ?? newAt);
        i++;
        continue;
      }
      const dels: LineRef[] = [];
      const adds: LineRef[] = [];
      while (h.lines[i]?.kind === 'del') {
        const entry = h.lines[i];
        if (!entry) break;
        const no = entry.oldNo;
        dels.push({
          hunk: hi,
          index: i++,
          line: { ...entry, text: no ? (oldLines[no - 1] ?? entry.text) : entry.text },
        });
        if (no) oldAt = no;
      }
      while (h.lines[i]?.kind === 'add') {
        const entry = h.lines[i];
        if (!entry) break;
        const no = entry.newNo;
        adds.push({
          hunk: hi,
          index: i++,
          line: { ...entry, text: no ? (newLines[no - 1] ?? entry.text) : entry.text },
        });
        if (no) newAt = no;
      }
      if (mode === 'split') {
        for (let k = 0; k < Math.max(dels.length, adds.length); k++) {
          rows.push({ kind: 'split', hunk: hi, left: dels[k] ?? null, right: adds[k] ?? null });
        }
      } else {
        dels.forEach((ref, k) => {
          rows.push({ kind: 'line', ref, pair: adds[k] ?? null });
        });
        adds.forEach((ref, k) => {
          rows.push({ kind: 'line', ref, pair: dels[k] ?? null });
        });
      }
      if (!dels.length && !adds.length) i++;
    }
  });
  contextUntil(oldLines.length, newLines.length);
  return rows;
}

/** 변경 주변 모드에서도 패치가 생략한 공백을 각 원문에서 복원한다. */
export function buildContextRows(
  diff: FileDiff,
  oldContent: string,
  newContent: string,
  mode: 'unified' | 'split',
): DiffRow[] {
  const oldLines = sourceLines(oldContent);
  const newLines = sourceLines(newContent);
  /** 변경 참조는 그대로 두고 문맥만 원문의 독립 참조로 교체한다. */
  const original = (ref: LineRef | null, side: 'old' | 'new') => {
    if (!ref) return null;
    const no = side === 'old' ? ref.line.oldNo : ref.line.newNo;
    if (!no) return ref;
    const raw = sourceRef(
      side === 'old' ? oldLines : newLines,
      no - 1,
      side,
      side === 'old' ? oldContent : newContent,
    );
    if (!raw) return ref;
    return ref.line.kind === 'context'
      ? raw
      : { ...ref, line: { ...ref.line, text: raw.line.text } };
  };
  return buildRows(diff, mode).flatMap((row): DiffRow[] => {
    if (row.kind === 'hunk') return [row];
    if (row.kind === 'split')
      return [{ ...row, left: original(row.left, 'old'), right: original(row.right, 'new') }];
    if (row.ref.line.kind !== 'context')
      return [
        { ...row, ref: original(row.ref, row.ref.line.kind === 'del' ? 'old' : 'new') ?? row.ref },
      ];
    const left = original(row.ref, 'old');
    const right = original(row.ref, 'new');
    if (
      left &&
      right &&
      left.line.text === right.line.text &&
      left.line.noNewline === right.line.noNewline
    ) {
      return [{ ...row, ref: { ...right, line: { ...right.line, oldNo: left.line.oldNo } } }];
    }
    return [left, right].flatMap((ref) => (ref ? [{ kind: 'line', ref, pair: null }] : []));
  });
}
