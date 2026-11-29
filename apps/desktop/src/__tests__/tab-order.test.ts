import { describe, expect, it } from 'vitest';
import type { SessionMeta } from '../store/app-store';
import {
  groupTabOrder,
  moveTab,
  pinnedTabPaths,
  stepTab,
  tabAfterClose,
  tabParentPaths,
  tabRoot,
} from '../store/tab-order';

/** 탭 메타 하나를 만든다 */
function tab(id: number, path: string, parent: number | null = null): SessionMeta {
  return { id, kind: parent === null ? 'folder' : 'repo', path, name: path, parent };
}

/** 탭 목록을 id 로 찾는 맵으로 바꾼다 */
function sessionsOf(...tabs: SessionMeta[]): Record<number, SessionMeta> {
  return Object.fromEntries(tabs.map((t) => [t.id, t]));
}

describe('탭 세트 순서 (tab-order)', () => {
  it('폴더 F → 독립 R → F 의 자식 C 순서로 열면 [F, C, R] 이다', () => {
    const sessions = sessionsOf(tab(1, '/f'), tab(2, '/r'), tab(3, '/f/a', 1));
    expect(groupTabOrder([1, 2, 3], sessions)).toEqual([1, 3, 2]);
  });

  it('손자도 같은 세트에 묶이고, 부모가 자식보다 앞에 온다', () => {
    const sessions = sessionsOf(tab(1, '/f'), tab(2, '/r'), tab(3, '/f/a', 1), tab(4, '/wt', 3));
    expect(tabRoot(4, sessions)).toBe(1);
    expect(groupTabOrder([1, 2, 3, 4], sessions)).toEqual([1, 3, 4, 2]);
    // 기존 순서에서 손자가 부모보다 앞이어도 부모를 먼저 둔다
    expect(groupTabOrder([4, 2, 3, 1], sessions)).toEqual([1, 3, 4, 2]);
  });

  it('부모가 닫힌 고아는 단독 탭이 된다', () => {
    const sessions = sessionsOf(tab(2, '/r'), tab(3, '/f/a', 1));
    expect(tabRoot(3, sessions)).toBe(3);
    expect(groupTabOrder([2, 3], sessions)).toEqual([2, 3]);
  });

  it('중간 부모가 닫히면 그 아래는 새 세트가 되고 남은 세트는 다시 붙는다', () => {
    // F 아래 C1·C2, C1 아래 W1, C2 아래 W2 에서 C1 을 닫았다
    const sessions = sessionsOf(
      tab(1, '/f'),
      tab(3, '/f/b', 1),
      tab(4, '/w1', 2),
      tab(5, '/w2', 3),
    );
    expect(groupTabOrder([1, 3, 4, 5], sessions)).toEqual([1, 3, 5, 4]);
  });

  it('부모 관계가 순환해도 멈추고 각자 단독 탭이 된다', () => {
    const sessions = sessionsOf(tab(1, '/a', 2), tab(2, '/b', 1), tab(3, '/c', 1));
    expect(tabRoot(1, sessions)).toBe(1);
    expect(tabRoot(2, sessions)).toBe(2);
    expect(tabRoot(3, sessions)).toBe(3);
    expect(groupTabOrder([1, 2, 3], sessions)).toEqual([1, 2, 3]);
  });

  it('세션이 없는 id 도 순서에 남긴다', () => {
    const sessions = sessionsOf(tab(1, '/f'));
    expect(groupTabOrder([1, 9], sessions)).toEqual([1, 9]);
  });

  it('저장할 부모 경로 맵은 부모가 열린 탭만 담는다', () => {
    const sessions = sessionsOf(
      tab(1, '/f'),
      tab(3, '/f/a', 1),
      tab(4, '/wt', 3),
      tab(5, '/orphan', 8),
    );
    expect(tabParentPaths([1, 3, 4, 5], sessions)).toEqual({ '/f/a': '/f', '/wt': '/f/a' });
  });
});

describe('탭 고정과 이동 (tab-order)', () => {
  /** 폴더 1(하위 2 → 손자 3, 하위 4), 독립 5, 폴더 6(하위 7) */
  const sessions = sessionsOf(
    tab(1, '/f'),
    tab(2, '/f/a', 1),
    tab(3, '/f/a-wt', 2),
    tab(4, '/f/b', 1),
    tab(5, '/r'),
    tab(6, '/g'),
    tab(7, '/g/a', 6),
  );
  const order = [1, 2, 3, 4, 5, 6, 7];
  const none = new Set<number>();
  /** 결과가 정리한 순서 그대로인지까지 본다 */
  const move = (id: number, before: number | null, pinned: ReadonlySet<number> = none) => {
    const from = groupTabOrder(order, sessions, pinned);
    const next = moveTab(from, sessions, pinned, id, before);
    expect(groupTabOrder(next, sessions, pinned)).toEqual(next);
    return { next, moved: next !== from };
  };

  it('세트 안은 부모 다음에 그 자식이 오는 깊이 우선이다', () => {
    expect(groupTabOrder([1, 2, 4, 3, 5, 6, 7], sessions)).toEqual(order);
  });

  it('고정한 것은 세트끼리·형제끼리 앞으로 모이고 다시 정리해도 그대로다', () => {
    const pinned = new Set([6, 4]);
    const next = groupTabOrder(order, sessions, pinned);
    expect(next).toEqual([6, 7, 1, 4, 2, 3, 5]);
    expect(groupTabOrder(next, sessions, pinned)).toEqual(next);
    // 고정하면 고정 구역의 끝, 풀면 일반 구역의 처음이다
    expect(groupTabOrder(next, sessions, new Set([6, 4, 5]))).toEqual([6, 7, 5, 1, 4, 2, 3]);
    expect(groupTabOrder([6, 7, 5, 1, 4, 2, 3], sessions, new Set([5]))).toEqual([
      5, 6, 7, 1, 4, 2, 3,
    ]);
  });

  it('상단 탭은 세트째 옮긴다', () => {
    expect(move(1, 6).next).toEqual([5, 1, 2, 3, 4, 6, 7]);
    expect(move(1, null).next).toEqual([5, 6, 7, 1, 2, 3, 4]);
    expect(move(6, 1).next).toEqual([6, 7, 1, 2, 3, 4, 5]);
  });

  it('하위 탭은 같은 부모의 형제 사이에서 하위 트리째 옮기고, 다른 부모·세트로는 옮기지 않는다', () => {
    expect(move(4, 2).next).toEqual([1, 4, 2, 3, 5, 6, 7]);
    expect(move(2, null).next).toEqual([1, 4, 2, 3, 5, 6, 7]);
    for (const [id, before] of [
      [3, 4],
      [4, 7],
      [4, 5],
      [5, 4],
      [1, 1],
      [9, 1],
    ] as const)
      expect(move(id, before).moved).toBe(false);
  });

  it('고정한 구역과 일반 구역의 경계에서 멈춘다', () => {
    const pinned = new Set([1, 5]);
    expect(groupTabOrder(order, sessions, pinned)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(move(6, 1, pinned).moved).toBe(false);
    expect(move(1, null, pinned).next).toEqual([5, 1, 2, 3, 4, 6, 7]);
    expect(move(5, null, pinned).moved).toBe(false);
  });

  it('한 칸 옮기기는 형제 하나를 넘고 끝과 경계에서는 그대로다', () => {
    expect(stepTab(order, sessions, none, 5, 1)).toEqual([1, 2, 3, 4, 6, 7, 5]);
    expect(stepTab(order, sessions, none, 5, -1)).toEqual([5, 1, 2, 3, 4, 6, 7]);
    expect(stepTab(order, sessions, none, 1, -1)).toBe(order);
    expect(stepTab(order, sessions, none, 6, 1)).toBe(order);
    expect(stepTab(order, sessions, none, 3, 1)).toBe(order);
    expect(stepTab(order, sessions, new Set([1]), 5, -1)).toBe(order);
    expect(stepTab(order, sessions, new Set([1]), 1, 1)).toBe(order);
  });

  it('닫은 뒤 볼 탭: 하위는 다음 → 이전 → 루트, 상단은 다음 → 이전 세트에서 마지막으로 본 탭', () => {
    const last = (root: number) => (root === 6 ? 7 : root);
    const shown = (id: number) => tabAfterClose(order, sessions, id, last);
    expect(shown(2)).toBe(4);
    expect(shown(4)).toBe(3);
    expect(shown(7)).toBe(6);
    expect(shown(1)).toBe(5);
    expect(shown(5)).toBe(7);
    expect(shown(6)).toBe(5);
    expect(tabAfterClose([5], sessionsOf(tab(5, '/r')), 5, last)).toBeNull();
  });

  it('저장할 고정 경로는 열린 탭만 담는다', () => {
    expect(pinnedTabPaths(order, sessions, new Set([4, 1, 9]))).toEqual(['/f', '/f/b']);
  });
});
