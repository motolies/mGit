import type { LargeHit } from '@mgit/ipc';

/** 일치 하나의 자리: 몇 번째 일치 줄의 몇 번째 일치인지. 보이는 부분의 일치가 아니면(잘린 뒤쪽) `span` 은 null */
export interface MatchPlace {
  line: number;
  /** 그 줄 안의 차례 (0부터, 잘린 뒤쪽 일치도 이어서 센다) */
  at: number;
  span: { start: number; end: number } | null;
}

/**
 * 찾은 일치의 목록. 코어가 줄 차례로 묶어 보내는 것을 그대로 쌓고, 줄마다 앞선 일치 수를 함께 두어 차례 ↔ 줄을 이진 탐색으로
 * 찾는다. 일치의 차례(ordinal)는 0부터이고 뒤에 더 쌓여도 바뀌지 않는다
 */
export class MatchIndex {
  private readonly hits: LargeHit[] = [];
  /** 그 줄 앞까지의 일치 수 */
  private readonly before: number[] = [];
  total = 0;

  add(batch: readonly LargeHit[]): void {
    for (const hit of batch) {
      this.hits.push(hit);
      this.before.push(this.total);
      this.total += hit.spans.length + hit.hidden;
    }
  }

  /** `line` 이상인 첫 일치 줄의 자리 (없으면 일치 줄 수) */
  private lowerBound(line: number): number {
    let low = 0;
    let high = this.hits.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.hits[middle]?.line ?? 0) < line) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  /** `line` 이상인 줄의 첫 일치의 차례. 없으면 전체 수 */
  firstFrom(line: number): number {
    return this.before[this.lowerBound(line)] ?? this.total;
  }

  /** 차례가 가리키는 일치의 자리 */
  locate(ordinal: number): MatchPlace | null {
    if (ordinal < 0 || ordinal >= this.total) return null;
    let low = 0;
    let high = this.hits.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((this.before[middle] ?? 0) <= ordinal) low = middle;
      else high = middle - 1;
    }
    const hit = this.hits[low];
    if (!hit) return null;
    const at = ordinal - (this.before[low] ?? 0);
    return { line: hit.line, at, span: hit.spans[at] ?? null };
  }

  /** 그 줄의 일치. 없으면 undefined */
  hitAt(line: number): LargeHit | undefined {
    const hit = this.hits[this.lowerBound(line)];
    return hit?.line === line ? hit : undefined;
  }

  /** 그 줄의 `at` 번째 일치의 차례. 없으면 null (다시 찾은 뒤 보던 일치를 되찾을 때) */
  ordinalOf(line: number, at: number): number | null {
    const hit = this.hitAt(line);
    if (!hit || at >= hit.spans.length + hit.hidden) return null;
    return this.firstFrom(line) + at;
  }
}
