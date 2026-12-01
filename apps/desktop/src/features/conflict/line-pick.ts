import { type DiffRow, type LineRef, lineKey, sourceRef } from '@mgit/diff-view';
import type { ConflictDoc, DiffDocument, DiffLine, FileDiff, Hunk } from '@mgit/ipc';
import {
  type ConflictOnly,
  isConflict,
  type ResolutionKind,
  sideDoc,
  stripCr,
} from '@mgit/merge-editor';
import { alignLines, canAlign, type LinePair } from './line-align';

export type PickSide = 'ours' | 'theirs';
/** 변경 안에서 먼저 넣을 쪽 */
export type PickOrder = 'oursFirst' | 'theirsFirst';

/** 줄 범위 (0부터, `to` 는 배타). 블록 안의 번호다 */
export interface Span {
  from: number;
  to: number;
}

/** 고를 수 있는 변경 하나 */
export interface PickChange {
  /** 변경 차례 (합성 diff 의 hunk 번호) */
  index: number;
  ours: Span;
  theirs: Span;
  /** 양쪽이 줄 끝 공백만 다르다. 처음엔 왼쪽만 고른다 */
  spaceOnly: boolean;
}

/** 블록을 나눈 구간. 차례로 이으면 양쪽 줄 전부다 */
type PickSection = { kind: 'common'; ours: Span; theirs: Span } | ({ kind: 'change' } & PickChange);

/** 줄을 맞춘 블록 (합치기를 켜고 꺼도 같다) */
interface AlignedBlock {
  ours: readonly string[];
  theirs: readonly string[];
  base: readonly string[];
  /** 줄 끝 공백을 빼고 같은 줄의 짝 */
  pairs: readonly LinePair[];
  /** 한도를 넘지 않아 맞췄는지 */
  aligned: boolean;
}

/** 줄 고르기의 모델. 선택은 들어 있지 않다 */
export interface PickModel extends AlignedBlock {
  merge: boolean;
  sections: readonly PickSection[];
  changes: readonly PickChange[];
  /** 처음에 빠져 있는 줄 */
  offByDefault: ReadonlySet<string>;
}

/** 사용자가 기본값에서 바꾼 줄만 기억한다 (줄 id → 넣는지). 합치기를 켜고 꺼도 그대로 쓴다 */
export type PickEdits = ReadonlyMap<string, boolean>;
export const NO_EDITS: PickEdits = new Map();

/** 블록 하나에서 고른 것 전부 (블록을 옮겨도 기억한다) */
export interface BlockPick {
  edits: PickEdits;
  merge: boolean;
  order: PickOrder;
}
export const DEFAULT_PICK: BlockPick = { edits: NO_EDITS, merge: true, order: 'oursFirst' };

/** 기본값에서 바꾼 것이 있는지 */
export function isTouched({ edits, merge, order }: BlockPick): boolean {
  return edits.size > 0 || merge !== DEFAULT_PICK.merge || order !== DEFAULT_PICK.order;
}

/** 다음 미해결 블록: 뒤에서 먼저 찾고 끝에서 앞으로 돈다. 자기 말고 남은 것이 없으면 null */
export function nextUnresolved(
  kinds: readonly { index: number; kind: ResolutionKind }[],
  index: number,
): number | null {
  const open = kinds
    .filter((entry) => entry.kind === 'unresolved' && entry.index !== index)
    .map((entry) => entry.index);
  return open.find((at) => at > index) ?? open[0] ?? null;
}

/** 고를 수 있는 줄의 id. 합치기를 켜고 꺼도 같은 줄을 가리킨다 */
export function lineId(side: PickSide, n: number): string {
  return `${side === 'ours' ? 'o' : 't'}${n}`;
}

/** 줄을 견줄 때 쓰는 열쇠 */
function keyOf(line: string): string {
  return line.trimEnd();
}

/** 글자나 숫자가 있는 줄인지 (빈 줄·구분 줄·괄호만 있는 줄이 아님) */
function hasWord(line: string | undefined): boolean {
  return line !== undefined && /[\p{L}\p{N}]/u.test(line);
}

/** 블록의 `\r` 을 떼고 줄을 맞춘다 */
export function alignBlock(block: ConflictOnly): AlignedBlock {
  const ours = block.ours.map(stripCr);
  const theirs = block.theirs.map(stripCr);
  return {
    ours,
    theirs,
    base: block.base.map(stripCr),
    pairs: alignLines(ours.map(keyOf), theirs.map(keyOf)),
    aligned: canAlign(ours, theirs),
  };
}

/** 양쪽에서 이어진 짝들의 묶음 */
function runsOf(pairs: readonly LinePair[]): LinePair[][] {
  const runs: LinePair[][] = [];
  let last: LinePair | undefined;
  for (const pair of pairs) {
    if (last && pair[0] === last[0] + 1 && pair[1] === last[1] + 1) runs.at(-1)?.push(pair);
    else runs.push([pair]);
    last = pair;
  }
  return runs;
}

/**
 * 합치는 짝. 이어진 묶음마다 본다: (a) 블록의 맨 앞이나 맨 뒤, (b) 글자가 있는 줄이 base 에도 있음, (c) 맨 앞·맨 뒤 묶음을 뺀
 * 나머지에서 공통 글자 줄이 양쪽 각각의 글자 줄 절반을 넘음(글자 줄이 있는 묶음만). 줄 끝 공백은 보지 않는다 — 끝 공백 하나
 * 때문에 그 뒤의 같은 줄까지 두 번 들어가지 않게. (c)가 맨 앞·맨 뒤를 빼는 것은 긴 머리 문단만 같은 두 글의 서로 다른 항목을
 * 섞지 않으려는 것이다
 */
function mergedPairs({ ours, theirs, base, pairs }: AlignedBlock): LinePair[] {
  const baseKeys = new Set(base.map(keyOf));
  const runs = runsOf(pairs).map((run) => {
    const first = run[0];
    const last = run.at(-1);
    // 짝은 열쇠가 같으므로 글자 줄인지도 양쪽이 같다
    const words = run.map(([i]) => ours[i] ?? '').filter(hasWord);
    return {
      run,
      words: words.length,
      edge:
        (first?.[0] === 0 && first[1] === 0) ||
        (last?.[0] === ours.length - 1 && last[1] === theirs.length - 1),
      inBase: words.some((line) => baseKeys.has(keyOf(line))),
    };
  });
  const wordsIn = (edge: boolean) =>
    runs.reduce((count, entry) => count + (entry.edge === edge ? entry.words : 0), 0);
  const common = wordsIn(false);
  const similar = [ours, theirs].every(
    (side) => common * 2 > side.filter(hasWord).length - wordsIn(true),
  );
  return runs
    .filter(({ edge, inBase, words }) => edge || inBase || (similar && words > 0))
    .flatMap(({ run }) => run);
}

/**
 * 공통 구간과 변경으로 나눈다. `merge` 가 꺼져 있으면 블록 전체가 변경 하나다 (손대지 않은 결과 = 한쪽 전부 뒤에 다른 쪽 전부)
 */
export function buildPickModel(block: AlignedBlock, merge: boolean): PickModel {
  const { ours, theirs } = block;
  const sections: PickSection[] = [];
  const changes: PickChange[] = [];
  let i = 0;
  let j = 0;
  /** 지금 자리부터 `oursTo`·`theirsTo` 까지를 구간으로 넣는다. 앞 구간과 같은 종류면 잇는다 */
  const add = (kind: 'common' | 'space' | 'change', oursTo: number, theirsTo: number) => {
    if (i === oursTo && j === theirsTo) return;
    const last = sections.at(-1);
    const lastKind = last?.kind === 'change' && last.spaceOnly ? 'space' : last?.kind;
    if (last && lastKind === kind) {
      last.ours.to = oursTo;
      last.theirs.to = theirsTo;
    } else {
      const spans = { ours: { from: i, to: oursTo }, theirs: { from: j, to: theirsTo } };
      if (kind === 'common') sections.push({ kind, ...spans });
      else {
        const change: PickChange = { index: changes.length, ...spans, spaceOnly: kind === 'space' };
        changes.push(change);
        sections.push({ kind: 'change', ...change });
      }
    }
    i = oursTo;
    j = theirsTo;
  };
  for (const [a, b] of merge ? mergedPairs(block) : []) {
    add('change', a, b);
    add(ours[a] === theirs[b] ? 'common' : 'space', a + 1, b + 1);
  }
  add('change', ours.length, theirs.length);
  const offByDefault = new Set(
    changes.filter((change) => change.spaceOnly).flatMap((change) => changeIds(change, 'theirs')),
  );
  return { ...block, merge, sections, changes, offByDefault };
}

/** 범위의 줄 id */
function spanIds(side: PickSide, { from, to }: Span): string[] {
  return Array.from({ length: to - from }, (_, n) => lineId(side, from + n));
}

/** 변경의 줄 id (쪽을 주지 않으면 양쪽) */
export function changeIds(change: PickChange, side?: PickSide): string[] {
  return side
    ? spanIds(side, change[side])
    : [...spanIds('ours', change.ours), ...spanIds('theirs', change.theirs)];
}

/** 한쪽에서 고를 수 있는 줄 id (공통 줄은 없다) */
export function sideIds(model: PickModel, side: PickSide): string[] {
  return model.changes.flatMap((change) => changeIds(change, side));
}

/** 그 줄을 넣는지 */
export function isPicked(model: PickModel, edits: PickEdits, id: string): boolean {
  return edits.get(id) ?? !model.offByDefault.has(id);
}

/** 줄들을 넣거나 뺀다. 기본값과 같아진 줄은 잊는다 */
function setPicks(
  model: PickModel,
  edits: PickEdits,
  ids: readonly string[],
  value: boolean,
): PickEdits {
  const next = new Map(edits);
  for (const id of ids) {
    if (value === !model.offByDefault.has(id)) next.delete(id);
    else next.set(id, value);
  }
  return next;
}

/** Shift 로 잡은 범위: 같은 쪽의 고를 수 있는 줄만. 다른 쪽이거나 기준 줄을 고를 수 없으면 누른 줄뿐이다 */
function rangeIds(model: PickModel, anchor: string, id: string): string[] {
  const ids = sideIds(model, id.startsWith('o') ? 'ours' : 'theirs');
  const from = ids.indexOf(anchor);
  const to = ids.indexOf(id);
  return from < 0 || to < 0 ? [id] : ids.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** 줄 하나를 뒤집는다. `anchor` 를 주면 그 줄부터의 범위를 누른 줄의 새 값으로 맞춘다 */
export function togglePick(
  model: PickModel,
  edits: PickEdits,
  id: string,
  anchor?: string | null,
): PickEdits {
  return setPicks(
    model,
    edits,
    anchor ? rangeIds(model, anchor, id) : [id],
    !isPicked(model, edits, id),
  );
}

/** 변경 하나에서 고른 모양 */
export type PickChoice = PickSide | 'both' | 'none';

/** 변경의 줄을 한 번에 고른다 */
export function chooseChange(
  model: PickModel,
  edits: PickEdits,
  change: PickChange,
  choice: PickChoice,
): PickEdits {
  const left = setPicks(
    model,
    edits,
    changeIds(change, 'ours'),
    choice === 'ours' || choice === 'both',
  );
  return setPicks(
    model,
    left,
    changeIds(change, 'theirs'),
    choice === 'theirs' || choice === 'both',
  );
}

/** 한쪽의 고를 수 있는 줄을 모두 넣거나 뺀다 */
export function chooseSide(
  model: PickModel,
  edits: PickEdits,
  side: PickSide,
  value: boolean,
): PickEdits {
  return setPicks(model, edits, sideIds(model, side), value);
}

/** 줄들 가운데 고른 수 */
export function countPicked(
  model: PickModel,
  edits: PickEdits,
  ids: readonly string[],
): { picked: number; total: number } {
  return { picked: ids.filter((id) => isPicked(model, edits, id)).length, total: ids.length };
}

/** 변경에서 지금 고른 모양. 넷 중 어느 것도 아니면(일부만) null */
export function changeChoice(
  model: PickModel,
  edits: PickEdits,
  change: PickChange,
): PickChoice | null {
  const left = countPicked(model, edits, changeIds(change, 'ours'));
  const right = countPicked(model, edits, changeIds(change, 'theirs'));
  if (left.picked + right.picked === 0) return 'none';
  const allLeft = left.picked === left.total;
  const allRight = right.picked === right.total;
  if (allLeft && allRight) return 'both';
  if (allLeft && right.picked === 0) return 'ours';
  if (allRight && left.picked === 0) return 'theirs';
  return null;
}

/** 결과 줄 하나와 그 출처 (블록 안의 줄 번호, 없으면 null) */
interface PickedLine {
  text: string;
  source: PickSide | 'common';
  ours: number | null;
  theirs: number | null;
}

/** 결과를 만든다: 공통 줄은 한 번, 변경마다 고른 왼쪽 → 고른 오른쪽 (오른쪽 먼저면 변경 안에서만 뒤집는다) */
export function assemblePick(model: PickModel, edits: PickEdits, order: PickOrder): PickedLine[] {
  const chosen = (side: PickSide, { from, to }: Span): PickedLine[] =>
    model[side].slice(from, to).flatMap((text, at) => {
      const n = from + at;
      return isPicked(model, edits, lineId(side, n))
        ? [{ text, source: side, ours: null, theirs: null, [side]: n }]
        : [];
    });
  return model.sections.flatMap((section) => {
    const { ours, theirs } = section;
    if (section.kind === 'common')
      return model.ours.slice(ours.from, ours.to).map(
        (text, at): PickedLine => ({
          text,
          source: 'common',
          ours: ours.from + at,
          theirs: theirs.from + at,
        }),
      );
    const left = chosen('ours', ours);
    const right = chosen('theirs', theirs);
    return order === 'theirsFirst' ? [...right, ...left] : [...left, ...right];
  });
}

/** 고른 줄을 diff 줄 키로 (`DiffPick.selected`) */
export function selectedKeys(model: PickModel, edits: PickEdits): Set<string> {
  return new Set(
    model.changes.flatMap((change) =>
      changeIds(change).flatMap((id, index) =>
        isPicked(model, edits, id) ? [lineKey(change.index, index)] : [],
      ),
    ),
  );
}

/** diff 줄이 가리키는 줄 id. 문맥·공통 줄이면 null */
export function refId(model: PickModel, ref: LineRef): string | null {
  const change = model.changes[ref.hunk];
  if (!change) return null;
  const { ours, theirs } = change;
  const left = ours.to - ours.from;
  return ref.index < left
    ? lineId('ours', ours.from + ref.index)
    : lineId('theirs', theirs.from + ref.index - left);
}

/** 비교 본문에 넘길 합성 diff. 선택과 분리되어 있어 선택을 바꿔도 그대로다 */
export interface PickView {
  diff: FileDiff;
  document: DiffDocument;
  /** 변경마다 머리 행을 두고 맞춘 좌우 행 */
  rows: DiffRow[];
  /** 양쪽 공통 줄의 키 (문맥 줄과 구분한다) */
  common: ReadonlySet<string>;
}

/** 블록 밖에 보이는 문맥 줄 수 */
const CONTEXT_LINES = 3;

/** 그 쪽 파일의 줄 전부와 블록의 첫 줄 자리 (0부터) */
function sideLines(doc: ConflictDoc, index: number, side: PickSide) {
  const lines = doc.blocks
    .flatMap((block) => (isConflict(block) ? block[side] : block.lines))
    .map(stripCr);
  return {
    lines,
    // 빈 줄도 파일 줄로 세도록 줄마다 개행을 붙인다
    content: lines.map((line) => `${line}\n`).join(''),
    offset: (sideDoc(doc, side).blockLines[index]?.from ?? 1) - 1,
  };
}

/**
 * 합성 diff·원문·행을 만든다. 변경 하나가 hunk 하나이고(왼쪽 줄 전부 뒤에 오른쪽 줄 전부), 행은 맞춘 짝대로 놓는다 — 삭제 묶음
 * 뒤 추가 묶음을 짝짓는 보통 행으로는 왼쪽에만 있는 줄 다음의 같은 줄을 한 행에 둘 수 없다
 */
export function buildPickView(
  doc: ConflictDoc,
  index: number,
  model: PickModel,
  path: string,
): PickView {
  const old = sideLines(doc, index, 'ours');
  const next = sideLines(doc, index, 'theirs');
  const rows: DiffRow[] = [];
  const common = new Set<string>();
  /** 원문 줄을 그대로 보이는 행 (문맥·공통). 양쪽 다 없으면 넣지 않는다 */
  const sourceRow = (oldAt: number, newAt: number) => {
    const left = sourceRef(old.lines, oldAt, 'old', old.content);
    const right = sourceRef(next.lines, newAt, 'new', next.content);
    if (left || right) rows.push({ kind: 'split', hunk: -1, left, right });
    return [left, right];
  };
  const hunks = model.changes.map((change) => changeHunk(model, change, old.offset, next.offset));
  for (let n = CONTEXT_LINES; n > 0; n -= 1) sourceRow(old.offset - n, next.offset - n);
  let pairAt = 0;
  for (const section of model.sections) {
    if (section.kind === 'common') {
      for (let n = 0; n < section.ours.to - section.ours.from; n += 1) {
        const refs = sourceRow(
          old.offset + section.ours.from + n,
          next.offset + section.theirs.from + n,
        );
        for (const ref of refs) if (ref) common.add(lineKey(ref.hunk, ref.index));
      }
      continue;
    }
    const { index: hunk, ours, theirs } = section;
    rows.push({ kind: 'hunk', hunk, header: '' });
    const ref = (at: number): LineRef | null => {
      const line = hunks[hunk]?.lines[at];
      return line ? { hunk, index: at, line } : null;
    };
    let i = ours.from;
    let j = theirs.from;
    /** 짝 사이의 줄은 위에서부터 나란히 놓는다 */
    const sideBySide = (oursTo: number, theirsTo: number) => {
      while (i < oursTo || j < theirsTo) {
        const left = i < oursTo ? ref(i++ - ours.from) : null;
        const right = j < theirsTo ? ref(ours.to - ours.from + (j++ - theirs.from)) : null;
        rows.push({ kind: 'split', hunk, left, right });
      }
    };
    while ((model.pairs[pairAt]?.[0] ?? ours.to) < ours.from) pairAt += 1;
    for (
      let pair = model.pairs[pairAt];
      pair && pair[0] < ours.to;
      pairAt += 1, pair = model.pairs[pairAt]
    ) {
      sideBySide(pair[0], pair[1]);
      sideBySide(pair[0] + 1, pair[1] + 1);
    }
    sideBySide(ours.to, theirs.to);
  }
  for (let n = 0; n < CONTEXT_LINES; n += 1)
    sourceRow(old.offset + model.ours.length + n, next.offset + model.theirs.length + n);
  const diff: FileDiff = {
    oldPath: path,
    newPath: path,
    change: { kind: 'modified' },
    binary: null,
    hunks,
    truncated: false,
    totalLines: hunks.reduce((count, hunk) => count + hunk.lines.length, 0),
    nonUtf8: false,
  };
  const document: DiffDocument = {
    diff,
    old: { path, label: '', content: old.content, lineCount: old.lines.length },
    new: { path, label: '', content: next.content, lineCount: next.lines.length },
    revision: `line-pick:${index}:${model.merge ? 'merge' : 'plain'}`,
    limitReason: null,
  };
  return { diff, document, rows, common };
}

/** 변경 하나의 hunk: 왼쪽 줄 전부(삭제) 뒤에 오른쪽 줄 전부(추가). 줄 번호는 파일 기준이다 */
function changeHunk(
  model: PickModel,
  { ours, theirs }: PickChange,
  oursOffset: number,
  theirsOffset: number,
): Hunk {
  const line = (side: PickSide, n: number): DiffLine => ({
    kind: side === 'ours' ? 'del' : 'add',
    text: model[side][n] ?? '',
    oldNo: side === 'ours' ? oursOffset + n + 1 : null,
    newNo: side === 'theirs' ? theirsOffset + n + 1 : null,
    noNewline: false,
  });
  const lines = (side: PickSide, { from, to }: Span) =>
    Array.from({ length: to - from }, (_, at) => line(side, from + at));
  return {
    // 줄이 없는 쪽은 git 처럼 바로 앞 줄을 가리킨다
    oldStart: oursOffset + ours.from + (ours.to > ours.from ? 1 : 0),
    oldLines: ours.to - ours.from,
    newStart: theirsOffset + theirs.from + (theirs.to > theirs.from ? 1 : 0),
    newLines: theirs.to - theirs.from,
    section: '',
    lines: [...lines('ours', ours), ...lines('theirs', theirs)],
  };
}

/** 비교 본문의 커서 자리 */
export interface PickCursor {
  row: number;
  side: 'left' | 'right';
}

export type CursorMove =
  | 'up'
  | 'down'
  | 'pageUp'
  | 'pageDown'
  | 'first'
  | 'last'
  | 'left'
  | 'right';

/** 커서가 멈추는 행 (쪽마다 차례로) */
interface CursorStops {
  left: readonly number[];
  right: readonly number[];
}

/** 커서가 멈추는 행: 블록의 고르는 줄과 공통 줄. 머리 줄·블록 밖 문맥·빈 자리는 건너뛴다 */
export function cursorStops({ rows, common }: Pick<PickView, 'rows' | 'common'>): CursorStops {
  const of = (side: 'left' | 'right') =>
    rows.flatMap((row, at) => {
      const ref = row.kind === 'split' ? row[side] : null;
      const inBlock =
        ref && (ref.line.kind !== 'context' || common.has(lineKey(ref.hunk, ref.index)));
      return inBlock ? [at] : [];
    });
  return { left: of('left'), right: of('right') };
}

/** 그 행부터 처음 멈추는 자리 (같은 행이면 왼쪽). 뒤에 없으면 마지막 자리, 멈출 곳이 없으면 null */
export function cursorAt(stops: CursorStops, row: number): PickCursor | null {
  const at = (side: 'left' | 'right') => stops[side].find((stop) => stop >= row);
  const left = at('left');
  const right = at('right');
  if (left !== undefined && (right === undefined || left <= right))
    return { row: left, side: 'left' };
  if (right !== undefined) return { row: right, side: 'right' };
  const lastLeft = stops.left.at(-1) ?? -1;
  const lastRight = stops.right.at(-1) ?? -1;
  if (lastLeft < 0 && lastRight < 0) return null;
  return lastLeft >= lastRight
    ? { row: lastLeft, side: 'left' }
    : { row: lastRight, side: 'right' };
}

/** 커서를 옮긴다. `page` 는 한 화면의 행 수. 갈 곳이 없으면 그대로다 */
export function moveCursor(
  stops: CursorStops,
  cursor: PickCursor,
  move: CursorMove,
  page: number,
): PickCursor {
  const { row, side } = cursor;
  if (move === 'left' || move === 'right') {
    if (move === side) return cursor;
    // 그 행이 비었으면 가장 가까운 행 (같으면 아래)
    const near = [...stops[move]].sort((a, b) => Math.abs(a - row) - Math.abs(b - row) || b - a)[0];
    return near === undefined ? cursor : { row: near, side: move };
  }
  const list = stops[side];
  const next = list.find((stop) => stop > row);
  const previous = list.findLast((stop) => stop < row);
  // 한 화면을 넘지 않는 가장 먼 자리. 그 안에 없으면 바로 다음 자리
  const targets: Record<typeof move, number | undefined> = {
    up: previous,
    down: next,
    pageUp: list.find((stop) => stop >= row - page && stop < row) ?? previous,
    pageDown: list.findLast((stop) => stop <= row + page && stop > row) ?? next,
    first: list[0],
    last: list.at(-1),
  };
  return { row: targets[move] ?? row, side };
}
