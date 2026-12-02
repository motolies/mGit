import type { DiffRow, LineRef } from './rows';

/** diff 찾기의 조건 */
export interface DiffFindQuery {
  text: string;
  caseSensitive: boolean;
}

/** 일치 하나. `both` 는 나란히 보기에서 양쪽에 같은 글자로 보이는 문맥 줄이다 (한 항목으로 센다) */
export interface DiffMatch {
  row: number;
  side: 'left' | 'right' | 'both';
  from: number;
  to: number;
}

export interface DiffMatches {
  /** 위에서 아래로, 같은 행은 왼쪽에서 오른쪽으로 */
  list: readonly DiffMatch[];
  /** 행마다의 일치 (그릴 때 행 하나의 것만 넘긴다) */
  byRow: ReadonlyMap<number, readonly DiffMatch[]>;
  /** `MAX_MATCHES` 에서 끊었는지 */
  truncated: boolean;
}

/** 찾는 일치 수의 상한 (한 글자 검색어로 큰 파일을 찾을 때) */
export const MAX_MATCHES = 10_000;

export const NO_MATCHES: DiffMatches = { list: [], byRow: new Map(), truncated: false };

/** 나란히 보기의 두 쪽이 통합 보기에서는 한 줄로 보이는 문맥인지 (`rows.ts` 의 통합 보기 조건과 같다) */
function sameContext(left: LineRef, right: LineRef): boolean {
  return (
    left.line.kind === 'context' &&
    right.line.kind === 'context' &&
    left.line.text === right.line.text &&
    left.line.noNewline === right.line.noNewline
  );
}

/** 행에서 찾을 글자들: 통합 보기는 하나, 나란히 보기는 쪽마다 (같은 문맥이면 하나) */
function searchable(row: DiffRow): { side: DiffMatch['side']; text: string }[] {
  if (row.kind === 'hunk') return [];
  if (row.kind === 'line') return [{ side: 'right', text: row.ref.line.text }];
  const { left, right } = row;
  if (left && right && sameContext(left, right)) return [{ side: 'both', text: left.line.text }];
  return [
    ...(left ? [{ side: 'left' as const, text: left.line.text }] : []),
    ...(right ? [{ side: 'right' as const, text: right.line.text }] : []),
  ];
}

/**
 * 검색어를 글자 그대로 찾는 정규식. 원문에서 바로 찾아 위치가 어긋나지 않는다(소문자로 바꿔 찾으면 길이가 달라지는 글자가
 * 있다). diff 와 Markdown 미리보기의 찾기가 함께 쓴다. 검색어가 비어 있으면 쓰지 않는다
 */
export function literalPattern(query: DiffFindQuery): RegExp {
  return new RegExp(
    query.text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'),
    query.caseSensitive ? 'gu' : 'giu',
  );
}

/**
 * 행 목록에서 글자를 찾는다. `@@` 머리 줄과 "개행 없음" 표시는 찾지 않고, 나란히·통합 보기의 전체 수는 같다
 */
export function findMatches(rows: readonly DiffRow[], query: DiffFindQuery): DiffMatches {
  if (query.text === '') return NO_MATCHES;
  const pattern = literalPattern(query);
  const list: DiffMatch[] = [];
  const byRow = new Map<number, DiffMatch[]>();
  for (const [index, row] of rows.entries()) {
    for (const { side, text } of searchable(row)) {
      for (const hit of text.matchAll(pattern)) {
        if (list.length >= MAX_MATCHES) return { list, byRow, truncated: true };
        const match = { row: index, side, from: hit.index, to: hit.index + hit[0].length };
        list.push(match);
        const same = byRow.get(index);
        if (same) same.push(match);
        else byRow.set(index, [match]);
      }
    }
  }
  return { list, byRow, truncated: false };
}

/** 보기 모드가 바뀌어도 같은 항목을 가리키는 이름: 새 파일(없으면 옛 파일) 줄 번호와 글자 위치 */
export function matchId(rows: readonly DiffRow[], match: DiffMatch): string {
  const row = rows[match.row];
  if (!row || row.kind === 'hunk') return '';
  const ref = row.kind === 'line' ? row.ref : match.side === 'left' ? row.left : row.right;
  const { newNo, oldNo } = ref?.line ?? { newNo: null, oldNo: null };
  return `${newNo !== null ? `n${newNo}` : `o${oldNo}`}:${match.from}`;
}
