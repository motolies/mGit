// 개요와 프로젝트가 공유하는 브랜치 색. 기존 배정은 유지하고 새 이름은 사용 중인 색과 멀리 떨어뜨린다.

import type { RepoSummary } from '@mgit/ipc';
import { textHash } from '@mgit/ui';

/** 브랜치 이름 → 색 칸 번호. master와 main은 주황색을 공유한다 */
export type BranchColors = ReadonlyMap<string, number>;

// 두 테마 중 더 가까운 OKLab 거리 × 1000. 앱에서 CSS를 파싱하지 않도록 미리 계산한다.
// branch-colors.test.ts가 tokens.css의 실제 값과 대조한다.
export const BRANCH_DISTANCES = [
  [0, 169, 168, 167, 260, 222, 216, 121],
  [169, 0, 129, 201, 231, 128, 272, 254],
  [168, 129, 0, 127, 321, 165, 326, 271],
  [167, 201, 127, 0, 288, 158, 271, 227],
  [260, 231, 321, 288, 0, 155, 121, 182],
  [222, 128, 165, 158, 155, 0, 246, 266],
  [216, 272, 326, 271, 121, 246, 0, 132],
  [121, 254, 271, 227, 182, 266, 132, 0],
] as const;
export const BRANCH_COLOR_COUNT = BRANCH_DISTANCES.length;

/** 기본 브랜치 두 이름은 같은 주황색을 쓰고 청록색은 일반 브랜치에 배정한다. */
const FIXED = new Map([
  ['master', 0],
  ['main', 0],
  ['development', 2],
  ['staging', 3],
]);
const RESERVED = new Set(FIXED.values());
const REGULAR = Array.from({ length: BRANCH_COLOR_COUNT }, (_, i) => i).filter(
  (i) => !RESERVED.has(i),
);

/** 색을 받을 브랜치 이름. 분리 HEAD·상태를 못 읽은 줄·브랜치를 모르는 줄은 없다 */
export function coloredBranch(summary: RepoSummary): string | null {
  const failed = (summary.error ?? null) !== null;
  return failed || summary.detached ? null : (summary.branch ?? null);
}

/** 이미 쓰는 색과의 최소 거리가 가장 큰 칸을 고른다. 첫 색과 동점은 이름 해시로 정한다. */
function nextSlot(name: string, slots: ReadonlySet<number>): number {
  const free = REGULAR.filter((slot) => !slots.has(slot));
  const candidates = free.length ? free : [...RESERVED].filter((i) => !slots.has(i));
  const used = [...slots];
  const score = (slot: number) => Math.min(...used.map((i) => BRANCH_DISTANCES[slot]?.[i] ?? 0));
  const best = Math.max(...candidates.map(score));
  const ties = candidates.filter((slot) => score(slot) === best);
  const slot = ties[textHash(name) % ties.length];
  if (slot === undefined) throw new Error('No available branch color');
  return slot;
}

/**
 * 색을 받을 이름을 중요한 순서로 늘어놓는다: 고정 이름 → 이미 색이 있는 이름 → 저장소가 많은 이름 → 이름순.
 * 칸이 모자라면 앞에서부터만 색을 준다
 */
function rankNames(counts: ReadonlyMap<string, number>, previous: BranchColors): string[] {
  const rank = (name: string) => {
    const fixed = FIXED.get(name);
    return fixed ?? (previous.has(name) ? FIXED.size : FIXED.size + 1);
  };
  return [...counts.keys()].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (counts.get(b) ?? 0) - (counts.get(a) ?? 0) ||
      (a < b ? -1 : a > b ? 1 : 0),
  );
}

/**
 * 요약 목록(필터 전 전체)의 브랜치에 색 칸을 준다 (순수 함수). `previous` 에 있는 이름은 그 칸을 지키고, 사라진 이름은 칸이
 * 다른 이름에 넘어가기 전까지 기억한다. 칸을 돌려쓰지 않으므로 넘치는 이름은 색이 없다. 바뀐 것이 없으면 `previous` 를 그대로
 * 돌려준다 — 구독한 화면을 깨우지 않는다
 */
export function assignBranchColors(
  summaries: readonly RepoSummary[],
  previous: BranchColors,
): BranchColors {
  const counts = new Map<string, number>();
  for (const summary of summaries) {
    const name = coloredBranch(summary);
    if (name !== null) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const slots = new Set<number>();
  const colors = new Map<string, number>();
  const fresh: string[] = [];
  // 고정색을 먼저 확보한다. 같은 칸을 공유하는 기본 브랜치는 한 칸만 차지한다.
  for (const name of rankNames(counts, previous)) {
    const fixed = FIXED.get(name);
    if (fixed !== undefined) {
      colors.set(name, fixed);
      slots.add(fixed);
      continue;
    }
    if (slots.size + fresh.length >= BRANCH_COLOR_COUNT) break;
    const kept = previous.get(name);
    if (kept !== undefined && !slots.has(kept)) {
      colors.set(name, kept);
      slots.add(kept);
    } else fresh.push(name);
  }
  for (const name of fresh) {
    const slot = nextSlot(name, slots);
    colors.set(name, slot);
    slots.add(slot);
  }
  // 사라진 일반 브랜치는 다른 이름에 칸을 내줄 때까지 기억한다.
  for (const [name, slot] of previous) {
    if (!FIXED.has(name) && !counts.has(name) && !slots.has(slot)) {
      colors.set(name, slot);
      slots.add(slot);
    }
  }
  return colors.size === previous.size &&
    [...colors].every(([name, slot]) => previous.get(name) === slot)
    ? previous
    : colors;
}
