// diff 찾기의 계산: 원문 위치, 나란히·통합의 전체 수, 보기를 바꿔도 같은 항목
import type { FileDiff, Hunk } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import { type DiffFindQuery, findMatches, MAX_MATCHES, matchId } from '../find';
import { buildContextRows, buildDocumentRows, buildRows, type DiffRow } from '../rows';
import { applyRanges, markPieces } from '../word-diff';
import { diffOf, twoChunks } from './diff-layout-stub';

const query = (text: string, caseSensitive = false): DiffFindQuery => ({ text, caseSensitive });
/** 글자 하나짜리 통합 보기 행 */
const row = (text: string): DiffRow => ({
  kind: 'line',
  ref: { hunk: 0, index: 0, line: { kind: 'context', text, oldNo: 1, newNo: 1, noNewline: false } },
  pair: null,
});
const spans = (rows: DiffRow[], q: DiffFindQuery) =>
  findMatches(rows, q).list.map((m) => [m.row, m.from, m.to]);

describe('글자 찾기', () => {
  it('대소문자를 가리지 않고 찾으며, 가리게 할 수 있다', () => {
    expect(spans([row('Foo foo FOO')], query('foo'))).toEqual([
      [0, 0, 3],
      [0, 4, 7],
      [0, 8, 11],
    ]);
    expect(spans([row('Foo foo FOO')], query('foo', true))).toEqual([[0, 4, 7]]);
  });

  it('정규식 기호는 글자 그대로 찾는다', () => {
    for (const text of [
      'a.b',
      '(x)',
      '[0]',
      '{k}',
      'a|b',
      '$1',
      '^',
      'c\\d',
      '*/',
      'a+?',
      '-',
      '#',
    ])
      expect(spans([row(`_${text}_`)], query(text)), text).toEqual([[0, 1, 1 + text.length]]);
    expect(spans([row('axb')], query('a.b'))).toEqual([]);
  });

  it('한글·이모지와 소문자로 바꾸면 길이가 달라지는 글자 뒤에서도 원문 위치다', () => {
    expect(spans([row('가나다 가나')], query('가나'))).toEqual([
      [0, 0, 2],
      [0, 4, 6],
    ]);
    expect(spans([row('😀 abc')], query('abc'))).toEqual([[0, 3, 6]]);
    expect(spans([row('😀😀')], query('😀'))).toEqual([
      [0, 0, 2],
      [0, 2, 4],
    ]);
    // 'İ'.toLowerCase() 는 두 글자다
    expect(spans([row('İİ foo')], query('FOO'))).toEqual([[0, 3, 6]]);
  });

  it('빈 검색어는 아무것도 찾지 않고, 많으면 상한에서 끊는다', () => {
    expect(findMatches([row('abc')], query('')).list).toEqual([]);
    const many = findMatches([row('a'.repeat(MAX_MATCHES + 5))], query('a'));
    expect([many.list.length, many.truncated]).toEqual([MAX_MATCHES, true]);
    expect(findMatches([row('a'.repeat(MAX_MATCHES))], query('a')).truncated).toBe(false);
  });

  it('구간 머리 줄은 찾지 않는다', () => {
    expect(
      spans([{ kind: 'hunk', hunk: 0, header: '@@ foo @@' }, row('foo')], query('foo')),
    ).toEqual([[1, 0, 3]]);
  });
});

describe('나란히·통합 보기', () => {
  const { diff, document } = twoChunks();
  const old = document.old.content ?? '';
  const next = document.new.content ?? '';
  const builds = {
    전체: (mode: 'unified' | 'split') => buildDocumentRows(diff, old, next, mode),
    '변경 주변': (mode: 'unified' | 'split') => buildContextRows(diff, old, next, mode),
    원문없음: (mode: 'unified' | 'split') => buildRows(diff, mode),
  };

  it.each(Object.entries(builds))(
    '%s: 바뀌지 않은 줄은 한 번만 세어 전체 수가 같다',
    (_name, build) => {
      for (const text of ['line', 'new', '8', 'e'])
        expect(findMatches(build('split'), query(text)).list.length, text).toBe(
          findMatches(build('unified'), query(text)).list.length,
        );
    },
  );

  it('공백만 달라 좌우 글자가 다른 문맥 줄은 따로 세고, 같은 줄은 양쪽을 함께 가리킨다', () => {
    const line = (text: string, oldNo: number | null, newNo: number | null) => ({
      kind: 'context' as const,
      text,
      oldNo,
      newNo,
      noNewline: false,
    });
    const split = (a: string, b: string): DiffRow => ({
      kind: 'split',
      hunk: -1,
      left: { hunk: -1, index: 0, line: line(a, 1, null) },
      right: { hunk: -2, index: 0, line: line(b, null, 1) },
    });
    expect(findMatches([split('foo', 'foo')], query('foo')).list.map((m) => m.side)).toEqual([
      'both',
    ]);
    expect(findMatches([split('foo', ' foo')], query('foo')).list.map((m) => m.side)).toEqual([
      'left',
      'right',
    ]);
  });

  it('같은 행은 왼쪽이 먼저이고, 항목 이름은 보기 모드가 달라도 같다', () => {
    const split = buildDocumentRows(diff, old, next, 'split');
    const unified = buildDocumentRows(diff, old, next, 'unified');
    const ids = (rows: DiffRow[]) =>
      findMatches(rows, query('78'))
        .list.map((m) => matchId(rows, m))
        .sort();
    expect(ids(split)).toEqual(ids(unified));
    expect(new Set(ids(split)).size).toBe(ids(split).length);
    const at = findMatches(split, query('8')).list.filter((m) => m.row === 78);
    expect(at.map((m) => m.side)).toEqual(['left', 'right']);
  });

  it('바뀐 곳이 없는 diff 도 원문에서 찾는다', () => {
    const plain = { ...diffOf(), hunks: [] as Hunk[] } as FileDiff;
    const rows = buildDocumentRows(plain, 'a foo\nb\n', 'a foo\nb\n', 'split');
    expect(findMatches(rows, query('foo')).list).toEqual([
      { row: 0, side: 'both', from: 2, to: 5 },
    ]);
  });
});

describe('강조 조각', () => {
  it('구문·단어 강조의 경계와 겹쳐도 글자는 그대로이고 일치한 곳만 표시한다', () => {
    const pieces = applyRanges(
      [
        { text: 'const ', cls: 'k' },
        { text: 'foobar', cls: 'v' },
      ],
      [[8, 10]],
    );
    const marked = markPieces(pieces, [
      { from: 4, to: 9, current: true },
      { from: 10, to: 12, current: false },
    ]);
    expect(marked.map((p) => p.text).join('')).toBe('const foobar');
    expect(marked.map((p) => [p.text, p.cls, p.changed, p.match])).toEqual([
      ['cons', 'k', false, undefined],
      ['t ', 'k', false, 'current'],
      ['fo', 'v', false, 'current'],
      ['o', 'v', true, 'current'],
      ['b', 'v', true, undefined],
      ['ar', 'v', false, 'other'],
    ]);
  });

  it('일치가 없으면 받은 조각 그대로다', () => {
    const pieces = applyRanges([{ text: 'abc', cls: '' }], []);
    expect(markPieces(pieces, [])).toBe(pieces);
  });
});
