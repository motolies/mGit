import type { BlameLine } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import {
  AGE_LEVELS,
  adjacentChunk,
  ageLevels,
  type BlamePoint,
  changeChunks,
  correspondingLine,
  type DeletionHunk,
  deletionMarks,
  findMatches,
  groupBlame,
  isUncommitted,
  markSpans,
  pushPoint,
  relativeAge,
  survivingLines,
  TRAIL_COALESCE_MS,
  TRAIL_MAX,
} from '../features/history/blame-model';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const LOCAL = '0'.repeat(40);

/** blame 줄들: `[커밋, 그 커밋에서의 줄 번호, 작성 시각?]` 을 차례로 준다 (줄 번호는 순서대로 매긴다) */
function blame(...rows: [oid: string, origLine: number, time?: number][]): BlameLine[] {
  return rows.map(([oid, origLine, time], index) => ({
    oid,
    origLine,
    line: index + 1,
    author: 'Jamie',
    authorMail: '<jamie@example.com>',
    authorTime: time ?? 1_000,
    summary: `subject ${oid.slice(0, 2)}`,
    previousOid: null,
    previousPath: null,
    boundary: false,
    text: `line ${index + 1}`,
  }));
}

describe('묶음과 생존 줄', () => {
  it('같은 커밋이 이어지는 줄을 묶고, 줄마다 묶음의 차례를 준다', () => {
    const { groups, groupOf } = groupBlame(blame([A, 1], [A, 2], [B, 1], [A, 3], [LOCAL, 5]));
    expect(groups).toEqual([
      { oid: A, start: 0, end: 2 },
      { oid: B, start: 2, end: 3 },
      { oid: A, start: 3, end: 4 },
      { oid: LOCAL, start: 4, end: 5 },
    ]);
    expect(groupOf).toEqual([0, 0, 1, 2, 3]);
    expect(groupBlame([])).toEqual({ groups: [], groupOf: [] });
  });

  it('생존 줄 수의 합은 파일 줄 수에서 커밋하지 않은 줄을 뺀 것과 같다', () => {
    const lines = blame([A, 1], [A, 2], [B, 1], [LOCAL, 4], [A, 3], [C, 9], [LOCAL, 7], ['', 8]);
    const counts = survivingLines(lines);
    expect(Object.fromEntries(counts)).toEqual({ [A]: 3, [B]: 1, [C]: 1 });
    const committed = lines.filter((line) => !isUncommitted(line.oid)).length;
    expect([...counts.values()].reduce((sum, n) => sum + n, 0)).toBe(committed);
    expect(committed).toBe(lines.length - 3);
  });
});

describe('나이 단계', () => {
  it('고정 날짜가 아니라 줄들의 중앙값을 가운데로 삼아 가장 오래된 줄부터 가장 최근 줄까지 나눈다', () => {
    // 줄의 대부분이 오래된 커밋(C)이고 최근 커밋 둘이 조금씩 있다 — 중앙값은 C 의 시각이다
    const lines = blame(
      [C, 1, 100],
      [C, 2, 100],
      [C, 3, 100],
      [C, 4, 100],
      [B, 1, 500],
      [A, 1, 900],
    );
    const levels = ageLevels(lines);
    expect(levels.get(A)).toBe(AGE_LEVELS - 1);
    expect(levels.get(C)).toBe(0);
    expect(levels.get(B)).toBeGreaterThan(0);
    expect(levels.get(B)).toBeLessThan(AGE_LEVELS - 1);
    // 전체가 수백 년 옛날로 옮겨 가도 단계는 같다 (기준이 파일 안에 있다)
    const old = ageLevels(
      lines.map((line) => ({ ...line, authorTime: (line.authorTime ?? 0) - 1e10 })),
    );
    expect([...old]).toEqual([...levels]);
  });

  it('최근 커밋이 줄의 절반을 넘어 중앙값과 같아져도 가장 최근 단계다. 시각이 모두 같으면 가운데 단계다', () => {
    const recent = ageLevels(blame([A, 1, 900], [A, 2, 900], [A, 3, 900], [C, 1, 100]));
    expect(recent.get(A)).toBe(AGE_LEVELS - 1);
    expect(recent.get(C)).toBe(0);
    expect(ageLevels(blame([A, 1, 5], [B, 1, 5])).get(A)).toBe(Math.floor(AGE_LEVELS / 2));
  });

  it('커밋하지 않은 줄과 시각을 모르는 줄은 세지 않는다', () => {
    const lines = blame([LOCAL, 1, 9_999], [A, 1, 100]);
    expect([...ageLevels(lines).keys()]).toEqual([A]);
    expect(ageLevels([{ ...(lines[1] as BlameLine), authorTime: null }]).size).toBe(0);
  });
});

describe('시점 사이의 줄 대응', () => {
  // 지금: C 가 쓴 두 줄 뒤에 A 가 한 줄을 고치고(3) 한 줄을 더했고(4), 그 뒤는 B 의 줄이다
  const now = blame([C, 1], [C, 2], [A, 3], [A, 4], [B, 4], [C, 5]);
  // A 이전(B 시점): C 의 세 줄 + B 의 줄 + C 의 줄
  const atB = blame([C, 1], [C, 2], [C, 3], [B, 4], [C, 5]);

  it('두 시점에 모두 살아 있는 줄은 쓴 커밋과 원래 줄 번호로 찾는다 (줄 번호가 밀려도)', () => {
    expect(correspondingLine(now, 5, atB)).toEqual({ line: 4, exact: true, anchored: true });
    expect(correspondingLine(now, 6, atB)).toEqual({ line: 5, exact: true, anchored: true });
    expect(correspondingLine(atB, 4, now)).toEqual({ line: 5, exact: true, anchored: true });
  });

  it('그 시점에 없는 줄은 가장 가까운 살아 있는 이웃(위 먼저)의 바로 옆 줄로 간다', () => {
    // 3번 줄(A 가 고친 줄): 위의 2번 줄이 B 시점의 2번 줄 → 그 다음인 3번 줄(고치기 전의 줄)
    expect(correspondingLine(now, 3, atB)).toEqual({ line: 3, exact: false, anchored: true });
    // 4번 줄(A 가 더한 줄): 아래 5번 줄(거리 1)이 B 시점의 4번 줄 → 그 앞인 3번 줄
    expect(correspondingLine(now, 4, atB)).toEqual({ line: 3, exact: false, anchored: true });
    // 거꾸로: B 시점의 3번 줄(나중에 A 가 고쳐 없어짐)은 위 이웃 다음 줄로
    expect(correspondingLine(atB, 3, now)).toEqual({ line: 3, exact: false, anchored: true });
  });

  it('함께 있는 줄이 하나도 없으면 줄 번호만 맞추고(범위 안으로), 빈 시점은 첫 줄이다', () => {
    const other = blame([B, 1], [B, 2]);
    const mine = blame([A, 1], [A, 2], [A, 3], [A, 4]);
    expect(correspondingLine(mine, 4, other)).toEqual({ line: 2, exact: false, anchored: false });
    expect(correspondingLine(mine, 1, other)).toEqual({ line: 1, exact: false, anchored: false });
    expect(correspondingLine(mine, 3, [])).toEqual({ line: 1, exact: false, anchored: false });
  });

  it('커밋하지 않은 줄은 신원이 없어 같은 줄로 보지 않고 이웃으로 짚는다', () => {
    const work = blame([C, 1], [LOCAL, 2], [C, 2]);
    const head = blame([C, 1], [C, 2]);
    expect(correspondingLine(work, 2, head)).toEqual({ line: 2, exact: false, anchored: true });
    expect(correspondingLine(work, 3, head)).toEqual({ line: 2, exact: true, anchored: true });
  });
});

describe('찾기', () => {
  it('대소문자 구분 여부대로 줄 안의 모든 일치를 찾고, 상한을 넘으면 잘렸다고 알린다', () => {
    const texts = ['Foo foo', 'bar', 'FOO'];
    expect(findMatches(texts, 'foo', false).matches).toEqual([
      { index: 0, start: 0, end: 3 },
      { index: 0, start: 4, end: 7 },
      { index: 2, start: 0, end: 3 },
    ]);
    expect(findMatches(texts, 'foo', true).matches).toEqual([{ index: 0, start: 4, end: 7 }]);
    expect(findMatches(texts, '', false)).toEqual({ matches: [], truncated: false });
    expect(findMatches(texts, 'foo', false, 2)).toMatchObject({ truncated: true });
    expect(findMatches(texts, 'foo', false, 2).matches).toHaveLength(2);
  });

  it('구문 조각을 일치 구간의 경계에서 나누고 현재 일치를 구분한다', () => {
    const spans = [
      { text: 'const ', cls: 'tok-keyword' },
      { text: 'value', cls: '' },
    ];
    // "t va" (4~8) 는 두 조각에 걸친다
    expect(markSpans(spans, [{ start: 4, end: 8 }], 0)).toEqual([
      { text: 'cons', cls: 'tok-keyword', mark: 'none' },
      { text: 't ', cls: 'tok-keyword', mark: 'current' },
      { text: 'va', cls: '', mark: 'current' },
      { text: 'lue', cls: '', mark: 'none' },
    ]);
    expect(
      markSpans(
        [{ text: 'aXbXc', cls: '' }],
        [
          { start: 1, end: 2 },
          { start: 3, end: 4 },
        ],
        1,
      ).map((span) => [span.text, span.mark]),
    ).toEqual([
      ['a', 'none'],
      ['X', 'match'],
      ['b', 'none'],
      ['X', 'current'],
      ['c', 'none'],
    ]);
  });
});

describe('상대 나이와 지나온 길', () => {
  it('지난 시간을 가장 큰 단위 하나로 줄인다. 미래 시각은 "방금" 이다', () => {
    const now = 10_000_000_000;
    const ago = (seconds: number) => relativeAge(now / 1000 - seconds, now);
    expect(ago(-50)).toEqual({ unit: 'now', n: 0 });
    expect(ago(30)).toEqual({ unit: 'now', n: 0 });
    expect(ago(5 * 60)).toEqual({ unit: 'minute', n: 5 });
    expect(ago(3 * 3600)).toEqual({ unit: 'hour', n: 3 });
    expect(ago(3 * 86_400)).toEqual({ unit: 'day', n: 3 });
    expect(ago(15 * 86_400)).toEqual({ unit: 'week', n: 2 });
    expect(ago(100 * 86_400)).toEqual({ unit: 'month', n: 3 });
    expect(ago(800 * 86_400)).toEqual({ unit: 'year', n: 2 });
  });

  /** 길의 칸 */
  const point = (rev: string | null, at: number, before: string | null = null): BlamePoint => ({
    rev,
    path: 'a.ts',
    before,
    scrollTop: null,
    line: null,
    at,
  });

  it('새 시점은 지금 자리 뒤에 잇고, 뒤로 간 자리에서 새로 가면 앞으로 갈 길을 버린다', () => {
    let trail = pushPoint({ points: [], index: -1 }, point(null, 0));
    trail = pushPoint(trail, point(A, 10_000));
    trail = pushPoint(trail, point(B, 20_000, A));
    expect(trail.points.map((p) => p.rev)).toEqual([null, A, B]);
    expect(trail.index).toBe(2);
    // 첫 칸으로 돌아가 다른 곳으로 가면 뒤의 두 칸이 사라진다. 받은 길은 고치지 않는다
    const back = { points: trail.points, index: 0 };
    const next = pushPoint(back, point(C, 30_000));
    expect(next.points.map((p) => p.rev)).toEqual([null, C]);
    expect(trail.points).toHaveLength(3);
  });

  it('목록에서 빠르게 거듭 고르면 칸을 쌓지 않고 마지막 칸을 바꾼다. "이전으로" 는 늘 새 칸이다', () => {
    let trail = pushPoint({ points: [], index: -1 }, point(null, 0));
    trail = pushPoint(trail, point(A, 10_000));
    trail = pushPoint(trail, point(B, 10_000 + TRAIL_COALESCE_MS - 1));
    expect(trail.points.map((p) => p.rev)).toEqual([null, B]);
    trail = pushPoint(trail, point(C, 10_100, B));
    expect(trail.points.map((p) => p.rev)).toEqual([null, B, C]);
    // 처음 칸은 바꾸지 않는다
    const first = pushPoint({ points: [point(null, 0)], index: 0 }, point(A, 1));
    expect(first.points.map((p) => p.rev)).toEqual([null, A]);
  });

  it('칸이 상한을 넘으면 가장 오래된 칸부터 버린다', () => {
    let trail = { points: [] as BlamePoint[], index: -1 };
    for (let i = 0; i < TRAIL_MAX + 5; i += 1) {
      trail = pushPoint(trail, point(String(i), i * 10_000));
    }
    expect(trail.points).toHaveLength(TRAIL_MAX);
    expect(trail.points[0]?.rev).toBe('5');
    expect(trail.index).toBe(TRAIL_MAX - 1);
  });
});

describe('삭제 자리', () => {
  type Row = ['context' | 'add' | 'del', number | null];
  /** hunk: 새 파일 쪽 시작·줄 수와 줄들(`[종류, 새 파일 줄 번호]`) */
  const hunk = (newStart: number, newLines: number, rows: Row[]): DeletionHunk => ({
    newStart,
    newLines,
    lines: rows.map(([kind, newNo]) => ({ kind, newNo })),
  });

  it('파일 처음에서 지운 줄은 첫 줄 위다 (문맥이 있을 때와 없을 때)', () => {
    // 문맥 3줄: 지운 두 줄 뒤에 문맥
    expect(
      deletionMarks([
        hunk(1, 3, [
          ['del', null],
          ['del', null],
          ['context', 1],
          ['context', 2],
          ['context', 3],
        ]),
      ]),
    ).toEqual([{ before: 1, count: 2 }]);
    // 문맥 0줄의 순수 삭제: git 은 `-1,2 +0,0` 으로 적는다 (앞 줄이 없어 0)
    expect(
      deletionMarks([
        hunk(0, 0, [
          ['del', null],
          ['del', null],
        ]),
      ]),
    ).toEqual([{ before: 1, count: 2 }]);
  });

  it('파일 중간의 순수 삭제는 지운 자리 바로 아래 줄 위다', () => {
    expect(
      deletionMarks([
        hunk(4, 4, [
          ['context', 4],
          ['context', 5],
          ['del', null],
          ['context', 6],
          ['context', 7],
        ]),
      ]),
    ).toEqual([{ before: 6, count: 1 }]);
    // 문맥 0줄: `-6 +5,0` — newStart 는 지운 자리의 앞 줄이다
    expect(deletionMarks([hunk(5, 0, [['del', null]])])).toEqual([{ before: 6, count: 1 }]);
  });

  it('파일 끝에서 지운 줄은 마지막 줄 번호 + 1 이다', () => {
    expect(
      deletionMarks([
        hunk(8, 2, [
          ['context', 8],
          ['context', 9],
          ['del', null],
          ['del', null],
          ['del', null],
        ]),
      ]),
    ).toEqual([{ before: 10, count: 3 }]);
    expect(
      deletionMarks([
        hunk(9, 0, [
          ['del', null],
          ['del', null],
        ]),
      ]),
    ).toEqual([{ before: 10, count: 2 }]);
  });

  it('고친 hunk(지우고 다시 쓴 줄)는 다시 쓴 첫 줄 위다. 한 hunk 안의 여러 묶음과 여러 hunk 를 차례로 준다', () => {
    expect(
      deletionMarks([
        hunk(2, 5, [
          ['context', 2],
          ['del', null],
          ['del', null],
          ['add', 3],
          ['context', 4],
          ['del', null],
          ['add', 5],
          ['add', 6],
        ]),
        hunk(20, 1, [
          ['del', null],
          ['add', 20],
        ]),
      ]),
    ).toEqual([
      { before: 3, count: 2 },
      { before: 5, count: 1 },
      { before: 20, count: 1 },
    ]);
  });

  it('추가만 있는 hunk 와 빈 diff 는 삭제 자리가 없다', () => {
    expect(
      deletionMarks([
        hunk(3, 2, [
          ['add', 3],
          ['add', 4],
        ]),
      ]),
    ).toEqual([]);
    expect(deletionMarks([])).toEqual([]);
  });
});

describe('변경 덩어리', () => {
  /** 추가 줄 여부: `+` 는 추가 줄, 그 밖은 아닌 줄 */
  const added = (pattern: string) => [...pattern].map((ch) => ch === '+');

  it('이어진 추가 줄 묶음 하나가 한 덩어리다 (파일 처음·끝 포함)', () => {
    expect(changeChunks(added('++..+.++'), [])).toEqual([
      { start: 1, end: 2 },
      { start: 5, end: 5 },
      { start: 7, end: 8 },
    ]);
    expect(changeChunks(added('....'), [])).toEqual([]);
  });

  it('삭제 자리만 있어도 한 덩어리다. 파일 끝에서 지운 자리는 마지막 줄이다', () => {
    expect(
      changeChunks(added('.....'), [
        { before: 1, count: 2 },
        { before: 3, count: 1 },
        { before: 6, count: 4 },
      ]),
    ).toEqual([
      { start: 1, end: 1 },
      { start: 3, end: 3 },
      { start: 5, end: 5 },
    ]);
  });

  it('추가 묶음 바로 위(고친 줄)나 묶음 안의 삭제 자리는 그 묶음에 합친다. 묶음 바로 아래의 삭제는 따로다', () => {
    expect(
      changeChunks(added('..++..'), [
        { before: 3, count: 1 },
        { before: 4, count: 1 },
      ]),
    ).toEqual([{ start: 3, end: 4 }]);
    expect(changeChunks(added('..++..'), [{ before: 5, count: 1 }])).toEqual([
      { start: 3, end: 4 },
      { start: 5, end: 5 },
    ]);
  });

  it('줄이 없는 파일은 덩어리가 없다', () => {
    expect(changeChunks([], [{ before: 1, count: 3 }])).toEqual([]);
  });

  it('다음은 그 줄 아래에서 시작하는 첫 덩어리, 이전은 그 줄 위에서 끝나는 마지막 덩어리다. 든 덩어리는 건너뛰고 끝에서는 없다', () => {
    const chunks = changeChunks(added('.++..+..++'), []);
    // 덩어리: 2~3, 6, 9~10
    expect(adjacentChunk(chunks, 1, 1)).toEqual({ start: 2, end: 3 });
    expect(adjacentChunk(chunks, 2, 1)).toEqual({ start: 6, end: 6 });
    expect(adjacentChunk(chunks, 3, 1)).toEqual({ start: 6, end: 6 });
    expect(adjacentChunk(chunks, 9, 1)).toBeUndefined();
    expect(adjacentChunk(chunks, 10, -1)).toEqual({ start: 6, end: 6 });
    expect(adjacentChunk(chunks, 5, -1)).toEqual({ start: 2, end: 3 });
    expect(adjacentChunk(chunks, 3, -1)).toBeUndefined();
    expect(adjacentChunk([], 1, 1)).toBeUndefined();
  });
});
