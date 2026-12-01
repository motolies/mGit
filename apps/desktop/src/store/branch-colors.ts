// 개요 표의 브랜치 색 (`--branch-color-N`): 같은 이름은 같은 색, 다른 이름은 다른 색. 저장소 색(`--repo-color-N`)과는 별개다.
// 이름 해시만 쓰면 브랜치 서넛에서도 색이 겹치고, 이름순으로 주면 브랜치가 하나 늘 때 남의 색이 바뀐다. 그래서 해시로 선호
// 칸을 정하고, 화면 안에서 겹치면 빈 칸을 주고, 한 번 준 칸은 지킨다.

import type { RepoSummary } from '@mgit/ipc';
import { textHash } from '@mgit/ui';

/** 브랜치 이름 → 색 칸 번호. 한 칸에는 이름 하나만 있다 */
export type BranchColors = ReadonlyMap<string, number>;

/** 색 칸 수 (tokens.css 의 `--branch-color-0..7`) */
export const BRANCH_COLOR_COUNT = 8;

/** 늘 같은 칸을 먼저 잡는 이름. 나머지 이름은 이 칸들 뒤에서 고른다 */
const FIXED = ['master', 'main'] as const;
/** 빈 칸을 주는 순서: 고정 이름의 칸은 마지막에 쓴다 */
const FALLBACK_SLOTS = [
  ...Array.from({ length: BRANCH_COLOR_COUNT - FIXED.length }, (_, i) => FIXED.length + i),
  ...FIXED.map((_, i) => i),
];

/** 색을 받을 브랜치 이름. 분리 HEAD·상태를 못 읽은 줄·브랜치를 모르는 줄은 없다 */
export function coloredBranch(summary: RepoSummary): string | null {
  const failed = (summary.error ?? null) !== null;
  return failed || summary.detached ? null : (summary.branch ?? null);
}

/** 고정 이름의 순번. 고정 이름이 아니면 -1 */
function fixedIndex(name: string): number {
  return (FIXED as readonly string[]).indexOf(name);
}

/** 이름이 먼저 잡으려는 칸 */
function preferredSlot(name: string): number {
  const fixed = fixedIndex(name);
  return fixed >= 0 ? fixed : FIXED.length + (textHash(name) % (BRANCH_COLOR_COUNT - FIXED.length));
}

/**
 * 색을 받을 이름을 중요한 순서로 늘어놓는다: 고정 이름 → 이미 색이 있는 이름 → 저장소가 많은 이름 → 이름순.
 * 칸이 모자라면 앞에서부터만 색을 준다
 */
function rankNames(counts: ReadonlyMap<string, number>, previous: BranchColors): string[] {
  const rank = (name: string) => {
    const fixed = fixedIndex(name);
    return fixed >= 0 ? fixed : previous.has(name) ? FIXED.length : FIXED.length + 1;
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
  const chosen = rankNames(counts, previous).slice(0, BRANCH_COLOR_COUNT);
  const slots = new Map<number, string>();
  for (const name of chosen) {
    const kept = previous.get(name);
    if (kept !== undefined) {
      slots.set(kept, name);
    }
  }
  // 선호 칸이 빈 이름부터 앉히고, 밀린 이름에는 남은 칸을 준다
  const fresh = chosen.filter((name) => !previous.has(name));
  const displaced = fresh.filter((name) => {
    const slot = preferredSlot(name);
    if (slots.has(slot)) {
      return true;
    }
    slots.set(slot, name);
    return false;
  });
  for (const name of displaced) {
    const slot = FALLBACK_SLOTS.find((candidate) => !slots.has(candidate));
    if (slot !== undefined) {
      slots.set(slot, name);
    }
  }
  // 지금 없는 이름의 칸은 비어 있을 때만 기억한다. 지금 있는데 색을 못 받은 이름은 옛 칸을 잃는다
  for (const [name, slot] of previous) {
    if (!counts.has(name) && !slots.has(slot)) {
      slots.set(slot, name);
    }
  }
  const same =
    slots.size === previous.size && [...slots].every(([slot, name]) => previous.get(name) === slot);
  return same ? previous : new Map([...slots].map(([slot, name]) => [name, slot]));
}
