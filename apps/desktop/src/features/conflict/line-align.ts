import { diff } from '@codemirror/merge';

/** 양쪽에서 같은 줄의 짝 (0부터 센 줄 번호) */
export type LinePair = readonly [a: number, b: number];

/**
 * 맞추는 줄 수의 한도 (한쪽). 넘으면 맞추지 않는다 — 서로 다른 긴 블록의 비교가 화면을 붙잡지 않게. 줄마다 글자 하나를 쓰므로
 * 두 쪽을 합친 종류 수가 서로게이트 글자(U+D800)보다 작아야 하는 조건도 함께 지킨다
 */
export const MAX_ALIGN_LINES = 5000;

/** 맞출 수 있는 크기인지 */
export function canAlign(a: readonly string[], b: readonly string[]): boolean {
  return a.length <= MAX_ALIGN_LINES && b.length <= MAX_ALIGN_LINES;
}

/**
 * 두 줄 목록에서 같은 줄의 짝을 차례로 찾는다. 줄을 글자 하나로 바꿔 글자 비교에 맡긴다. 앞뒤의 같은 줄은 먼저 떼어 늘 앞뒤끼리
 * 짝짓고 (글자 비교는 공통 구간을 옮길 수 있다), 한쪽에만 있는 줄은 짝이 될 수 없으므로 비교에서 뺀다 (서로 다른 줄이 많을 때의
 * 비용이 줄 수의 제곱이다). 한도를 넘으면 빈 목록
 */
export function alignLines(a: readonly string[], b: readonly string[]): LinePair[] {
  if (!canAlign(a, b)) return [];
  const shorter = Math.min(a.length, b.length);
  let head = 0;
  while (head < shorter && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  /** 앞뒤를 뗀 가운데 줄 번호 가운데 다른 쪽 가운데에도 있는 것 */
  const shared = (lines: readonly string[], other: readonly string[]) => {
    const keys = new Set(other.slice(head, other.length - tail));
    return lines.flatMap((line, n) =>
      n >= head && n < lines.length - tail && keys.has(line) ? [n] : [],
    );
  };
  const left = shared(a, b);
  const right = shared(b, a);
  const codes = new Map<string, string>();
  const encode = (lines: readonly string[], numbers: readonly number[]) =>
    numbers
      .map((n) => {
        const line = lines[n] ?? '';
        const code = codes.get(line) ?? String.fromCharCode(codes.size);
        codes.set(line, code);
        return code;
      })
      .join('');
  const pairs: LinePair[] = Array.from({ length: head }, (_, n) => [n, n]);
  let i = 0;
  let j = 0;
  const pairUntil = (end: number) => {
    for (; i < end; i += 1, j += 1) {
      const [at, to] = [left[i], right[j]];
      if (at !== undefined && to !== undefined) pairs.push([at, to]);
    }
  };
  for (const change of diff(encode(a, left), encode(b, right))) {
    pairUntil(change.fromA);
    i = change.toA;
    j = change.toB;
  }
  pairUntil(left.length);
  for (let n = tail; n > 0; n -= 1) pairs.push([a.length - n, b.length - n]);
  return pairs;
}
