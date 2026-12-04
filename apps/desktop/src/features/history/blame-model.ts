// 줄별 이력(blame) 보기의 계산: 묶음, 나이 단계, 생존 줄 수, 시점 사이의 줄 대응, 찾기. 화면·IPC 를 모르는 순수 함수다.

import type { BlameLine } from '@mgit/ipc';

/** 커밋하지 않은 줄인지 (git 은 해시를 0 으로 채운다. 빈 해시도 커밋이 없는 줄로 본다) */
export function isUncommitted(oid: string): boolean {
  return /^0*$/.test(oid);
}

/** 같은 커밋이 이어지는 줄의 묶음. `start`·`end` 는 줄 배열의 자리 (0부터, `end` 는 포함하지 않는다) */
export interface BlameGroup {
  oid: string;
  start: number;
  end: number;
}

/** 줄을 묶음으로 나눈다. `groupOf[i]` 는 i 번째 줄이 든 묶음의 차례다 */
export function groupBlame(lines: readonly BlameLine[]): {
  groups: BlameGroup[];
  groupOf: number[];
} {
  const groups: BlameGroup[] = [];
  const groupOf: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const oid = lines[i]?.oid ?? '';
    const last = groups[groups.length - 1];
    if (last && last.oid === oid) {
      last.end = i + 1;
    } else {
      groups.push({ oid, start: i, end: i + 1 });
    }
    groupOf.push(groups.length - 1);
  }
  return { groups, groupOf };
}

/** 나이 띠의 단계 수 (0 이 가장 오래됨, `AGE_LEVELS - 1` 이 가장 최근) */
export const AGE_LEVELS = 5;

/**
 * 커밋별 나이 단계. 기준은 고정 날짜가 아니라 이 파일 줄들의 작성 시각 중앙값이다 — 중앙값이 가운데 단계가 되고, 그보다
 * 최근은 가장 최근 줄까지, 오래된 쪽은 가장 오래된 줄까지를 고르게 나눈다 (오래된 파일에서도 대비가 남는다). 커밋하지
 * 않은 줄과 시각을 모르는 줄은 세지 않는다
 */
export function ageLevels(lines: readonly BlameLine[]): Map<string, number> {
  const times: number[] = [];
  const timeOf = new Map<string, number>();
  for (const line of lines) {
    if (line.authorTime === null || isUncommitted(line.oid)) continue;
    times.push(line.authorTime);
    timeOf.set(line.oid, line.authorTime);
  }
  const levels = new Map<string, number>();
  if (times.length === 0) return levels;
  times.sort((a, b) => a - b);
  const oldest = times[0] as number;
  const newest = times[times.length - 1] as number;
  const median = times[Math.floor((times.length - 1) / 2)] as number;
  for (const [oid, time] of timeOf) {
    let heat: number;
    if (newest === oldest) heat = 0.5;
    else if (time >= newest) heat = 1;
    else if (time <= oldest) heat = 0;
    else if (time >= median) heat = 0.5 + (0.5 * (time - median)) / (newest - median);
    else heat = (0.5 * (time - oldest)) / (median - oldest);
    levels.set(oid, Math.min(AGE_LEVELS - 1, Math.floor(heat * AGE_LEVELS)));
  }
  return levels;
}

/**
 * 생존 줄 수: 커밋마다 그 커밋이 쓴 줄이 이 blame 결과(지금 파일)에 몇 줄 남았는지. 커밋하지 않은 줄은 세지 않으므로
 * 값의 합은 파일 줄 수에서 커밋 전 줄을 뺀 것과 같다
 */
export function survivingLines(lines: readonly BlameLine[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines) {
    if (isUncommitted(line.oid)) continue;
    counts.set(line.oid, (counts.get(line.oid) ?? 0) + 1);
  }
  return counts;
}

/** 다른 시점에서 찾은 줄 */
export interface LineTarget {
  /** 그 시점의 줄 번호 (1부터) */
  line: number;
  /** 같은 줄(같은 커밋의 같은 원래 줄)을 찾았는지. 거짓이면 가장 가까운 줄이다 */
  exact: boolean;
  /** 가까운 줄을 이웃 줄에서 짚었는지. 거짓이면 두 시점에 함께 있는 줄이 없어 줄 번호만 맞춘 것이다 */
  anchored: boolean;
}

/** 줄의 신원: 그 줄을 쓴 커밋과 그 커밋에서의 줄 번호. 시점이 달라도 살아남은 줄은 같은 값이다 */
function identity(line: BlameLine): string | null {
  return isUncommitted(line.oid) ? null : `${line.oid}:${line.origLine}`;
}

/**
 * 한 시점(`from`)의 줄 `fromLine`(1부터)에 대응하는 다른 시점(`to`)의 줄. blame 은 줄마다 "쓴 커밋과 그 커밋에서의 줄
 * 번호(`origLine`)" 를 주므로, 두 시점에 모두 살아 있는 줄은 그 값이 같다. 같은 줄이 없으면 `from` 에서 가장 가까운(위
 * 먼저) 살아 있는 이웃을 찾아 그 바로 옆 줄로 간다 — 없어진 줄이 있던 자리다
 */
export function correspondingLine(
  from: readonly BlameLine[],
  fromLine: number,
  to: readonly BlameLine[],
): LineTarget {
  if (to.length === 0) return { line: 1, exact: false, anchored: false };
  const clamp = (line: number) => Math.max(1, Math.min(to.length, line));
  const at = new Map<string, number>();
  for (const line of to) {
    const id = identity(line);
    if (id !== null && !at.has(id)) at.set(id, line.line);
  }
  /** `from` 의 그 줄이 `to` 에서 몇째 줄인지 (없으면 undefined) */
  const find = (line: number): number | undefined => {
    const source = from[line - 1];
    const id = source ? identity(source) : null;
    return id === null ? undefined : at.get(id);
  };
  const same = find(fromLine);
  if (same !== undefined) return { line: same, exact: true, anchored: true };
  for (let distance = 1; distance < from.length; distance += 1) {
    const above = fromLine - distance >= 1 ? find(fromLine - distance) : undefined;
    if (above !== undefined) return { line: clamp(above + 1), exact: false, anchored: true };
    const below = fromLine + distance <= from.length ? find(fromLine + distance) : undefined;
    if (below !== undefined) return { line: clamp(below - 1), exact: false, anchored: true };
  }
  return { line: clamp(fromLine), exact: false, anchored: false };
}

/** 줄 안의 일치 하나 */
export interface BlameMatch {
  /** 줄 배열의 자리 (0부터) */
  index: number;
  start: number;
  end: number;
}

/** 찾는 일치의 상한 (넘으면 앞에서부터 이만큼만) */
export const MATCH_LIMIT = 5000;

/** 원문에서 글자를 찾는다. 빈 글자는 일치가 없다 */
export function findMatches(
  texts: readonly string[],
  query: string,
  caseSensitive: boolean,
  limit = MATCH_LIMIT,
): { matches: BlameMatch[]; truncated: boolean } {
  const matches: BlameMatch[] = [];
  if (query === '') return { matches, truncated: false };
  const needle = caseSensitive ? query : query.toLowerCase();
  for (let index = 0; index < texts.length; index += 1) {
    const text = texts[index] ?? '';
    const hay = caseSensitive ? text : text.toLowerCase();
    // 대소문자를 바꾸면 길이가 달라지는 글자가 있는 줄은 자리가 어긋나므로 원문 그대로 찾는다
    const source = hay.length === text.length ? hay : text;
    let from = source.indexOf(needle);
    while (from >= 0) {
      if (matches.length >= limit) return { matches, truncated: true };
      matches.push({ index, start: from, end: from + needle.length });
      from = source.indexOf(needle, from + needle.length);
    }
  }
  return { matches, truncated: false };
}

/** 구문 조각 하나에 일치 표시를 얹은 것 */
export interface MarkedSpan {
  text: string;
  cls: string;
  /** 일치 구간인지, 그중 현재 일치인지 */
  mark: 'none' | 'match' | 'current';
}

/**
 * 한 줄의 구문 조각을 일치 구간의 경계에서 나눈다. `ranges` 는 그 줄의 일치(자리순, 겹치지 않음)이고 `current` 는 그중
 * 현재 일치의 차례다 (없으면 -1)
 */
export function markSpans(
  spans: readonly { text: string; cls: string }[],
  ranges: readonly { start: number; end: number }[],
  current: number,
): MarkedSpan[] {
  const out: MarkedSpan[] = [];
  let offset = 0;
  let at = 0;
  for (const span of spans) {
    let rest = span.text;
    while (rest !== '') {
      while (at < ranges.length && (ranges[at]?.end ?? 0) <= offset) at += 1;
      const range = ranges[at];
      let take = rest.length;
      let mark: MarkedSpan['mark'] = 'none';
      if (range && range.start <= offset) {
        take = Math.min(take, range.end - offset);
        mark = at === current ? 'current' : 'match';
      } else if (range && range.start < offset + rest.length) {
        take = range.start - offset;
      }
      out.push({ text: rest.slice(0, take), cls: span.cls, mark });
      rest = rest.slice(take);
      offset += take;
    }
  }
  return out;
}

/** 상대 나이의 단위 */
export type AgeUnit = 'now' | 'minute' | 'hour' | 'day' | 'week' | 'month' | 'year';

/** 작성 시각(초)이 지금(밀리초)에서 얼마나 지났는지를 가장 큰 단위 하나로. 미래 시각은 "방금" 으로 본다 */
export function relativeAge(epochSeconds: number, nowMillis: number): { unit: AgeUnit; n: number } {
  const minutes = Math.floor((nowMillis / 1000 - epochSeconds) / 60);
  if (minutes < 1) return { unit: 'now', n: 0 };
  if (minutes < 60) return { unit: 'minute', n: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: 'hour', n: hours };
  const days = Math.floor(hours / 24);
  if (days < 7) return { unit: 'day', n: days };
  if (days < 30) return { unit: 'week', n: Math.floor(days / 7) };
  if (days < 365) return { unit: 'month', n: Math.floor(days / 30) };
  return { unit: 'year', n: Math.floor(days / 365) };
}

/** 줄별 이력의 시점 하나 (지나온 길의 한 칸) */
export interface BlamePoint {
  /** 커밋(전체 해시). null 은 작업 트리 */
  rev: string | null;
  /** 그 시점의 파일 경로 */
  path: string;
  /** "이 변경 이전으로" 로 온 시점이면 그 변경의 커밋 (길 표시에 "… 이전" 으로 적는다) */
  before: string | null;
  /**
   * 떠날 때 화면 맨 위에 있던 자리와 보던 줄 (돌아오면 그대로 보인다). 아직 본 적이 없으면 null. 맨 위 자리는 px 가 아니라
   * 줄 단위(소수 포함)로 적는다 — 떠나 있는 동안 글자 크기가 바뀌어도 같은 줄로 돌아온다
   */
  topLine: number | null;
  line: number | null;
  /** 이 칸에 들어온 시각 (목록을 빠르게 넘길 때 칸을 쌓지 않고 바꾸는 데 쓴다) */
  at: number;
}

/** 지나온 길에 두는 칸의 수 (넘으면 가장 오래된 칸부터 버린다) */
export const TRAIL_MAX = 30;
/** 이 시간 안에 목록에서 거듭 고르면 칸을 쌓지 않고 마지막 칸을 바꾼다 (화살표로 지나친 커밋) */
export const TRAIL_COALESCE_MS = 700;

/** 지나온 길과 지금 자리 */
export interface BlameTrail {
  points: BlamePoint[];
  index: number;
}

/**
 * 새 시점으로 간다: 지금 자리 뒤의 칸(앞으로 갈 길)을 버리고 새 칸을 잇는다. 목록에서 방금 고른 칸 위에 또 목록에서 고른
 * 것이면 그 칸을 바꾼다. 받은 길을 고치지 않고 새 길을 돌려준다
 */
export function pushPoint(trail: BlameTrail, point: BlamePoint): BlameTrail {
  const kept = trail.points.slice(0, trail.index + 1);
  const last = kept[kept.length - 1];
  const replace =
    last !== undefined &&
    kept.length > 1 &&
    last.before === null &&
    point.before === null &&
    point.at - last.at < TRAIL_COALESCE_MS;
  const points = [...(replace ? kept.slice(0, -1) : kept), point].slice(-TRAIL_MAX);
  return { points, index: points.length - 1 };
}

/** 삭제 자리 하나: 지금 보는 커밋이 줄을 지운 곳 */
export interface DeletionMark {
  /** 지운 줄이 있던 자리의 바로 아래 줄 (새 파일 기준, 1부터). 파일 끝에서 지웠으면 마지막 줄 번호 + 1 */
  before: number;
  /** 그 자리에서 지운 줄 수 */
  count: number;
}

/** 삭제 자리 계산이 읽는 hunk 의 모양 (diff 문서의 hunk 와 같다) */
export interface DeletionHunk {
  newStart: number;
  newLines: number;
  lines: readonly { kind: string; newNo?: number | null }[];
}

/**
 * diff 의 hunk 에서 "새 파일 기준 삭제 자리와 줄 수" 를 구한다. 지운 줄은 새 파일에 없으므로, 이어진 삭제 줄 묶음마다 그
 * 바로 뒤에 오는 새 파일 줄(추가·문맥) 위를 자리로 삼는다 — 고친 줄(지우고 다시 쓴 줄)은 다시 쓴 첫 줄 위다. hunk 가
 * 삭제로 끝나면 그 hunk 에서 마지막으로 본 새 파일 줄의 다음 줄이고, 새 파일 쪽 줄이 하나도 없는 hunk(순수 삭제, 문맥
 * 0줄)는 git 이 `newStart` 에 "그 앞 줄" 을 적으므로 그 다음 줄이다. 같은 자리의 삭제는 합친다
 */
export function deletionMarks(hunks: readonly DeletionHunk[]): DeletionMark[] {
  const marks: DeletionMark[] = [];
  /** 그 자리에 삭제를 더한다 */
  const add = (before: number, count: number) => {
    const last = marks[marks.length - 1];
    if (last && last.before === before) last.count += count;
    else marks.push({ before, count });
  };
  for (const hunk of hunks) {
    // 다음에 올 새 파일 줄 번호 (새 파일 쪽 줄이 없는 hunk 는 newStart 가 앞 줄이다)
    let next = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart;
    let pending = 0;
    for (const line of hunk.lines) {
      if (line.kind === 'del') {
        pending += 1;
        continue;
      }
      if (line.newNo == null) continue;
      if (pending > 0) {
        add(line.newNo, pending);
        pending = 0;
      }
      next = line.newNo + 1;
    }
    if (pending > 0) add(next, pending);
  }
  return marks;
}

/** 지금 보는 시점의 변경 덩어리 하나 (줄 번호는 1부터, `end` 포함) */
export interface ChangeChunk {
  start: number;
  end: number;
}

/**
 * 변경 덩어리 목록 (다음·이전 변경 이동의 단위). 이어진 추가 줄 묶음 하나가 한 덩어리이고, 삭제 자리도 한 덩어리다 (그
 * 자리의 바로 아래 줄, 파일 끝에서 지웠으면 마지막 줄). 삭제 자리가 추가 묶음의 첫 줄 위(고친 줄)이거나 묶음 안이면 그
 * 묶음에 합친다. `added[i]` 는 i+1 번째 줄이 추가 줄인지다. 줄이 없는 파일은 덩어리가 없다
 */
export function changeChunks(
  added: readonly boolean[],
  marks: readonly DeletionMark[],
): ChangeChunk[] {
  const chunks: ChangeChunk[] = [];
  for (let i = 0; i < added.length; i += 1) {
    if (!added[i]) continue;
    const last = chunks[chunks.length - 1];
    if (last && last.end === i) last.end = i + 1;
    else chunks.push({ start: i + 1, end: i + 1 });
  }
  if (added.length === 0) return chunks;
  const spots: ChangeChunk[] = [];
  for (const mark of marks) {
    const line = Math.max(1, Math.min(added.length, mark.before));
    const covered =
      chunks.some((chunk) => chunk.start <= line && line <= chunk.end) ||
      spots.some((spot) => spot.start === line);
    if (!covered) spots.push({ start: line, end: line });
  }
  return [...chunks, ...spots].sort((a, b) => a.start - b.start);
}

/**
 * 그 줄에서 다음(1)·이전(-1) 덩어리. 다음은 그 줄보다 아래에서 시작하는 첫 덩어리, 이전은 그 줄보다 위에서 끝나는 마지막
 * 덩어리다 — 그 줄이 든 덩어리는 건너뛴다. 끝에서는 돌아가지 않고 undefined 다
 */
export function adjacentChunk(
  chunks: readonly ChangeChunk[],
  line: number,
  direction: 1 | -1,
): ChangeChunk | undefined {
  if (direction === 1) return chunks.find((chunk) => chunk.start > line);
  for (let i = chunks.length - 1; i >= 0; i -= 1) {
    const chunk = chunks[i];
    if (chunk && chunk.end < line) return chunk;
  }
  return undefined;
}
