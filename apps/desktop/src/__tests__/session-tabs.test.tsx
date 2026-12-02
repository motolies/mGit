import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SessionTabs } from '../layout/SessionTabs';
import { useAppStore } from '../store';
import type { SessionMeta } from '../store/app-store';
import { NO_PINNED } from '../store/tab-order';
import { tick } from './dialog-stub';

const original = useAppStore.getState();

/** 폴더 1(하위 2 → 손자 3, 하위 4), 독립 5, 부모가 닫힌 고아 6 */
const SESSIONS: Record<number, SessionMeta> = {
  1: { id: 1, kind: 'folder', name: 'nexkr', path: '/nexkr', parent: null },
  2: { id: 2, kind: 'repo', name: 'one-ui', path: '/nexkr/one-ui', parent: 1 },
  3: { id: 3, kind: 'repo', name: 'one-ui-wt', path: '/nexkr/one-ui-wt', parent: 2 },
  4: { id: 4, kind: 'repo', name: 'bff', path: '/nexkr/bff', parent: 1 },
  5: { id: 5, kind: 'repo', name: 'mGit', path: '/mgit', parent: null },
  6: { id: 6, kind: 'repo', name: 'orphan', path: '/nexkr/orphan', parent: 99 },
};
const ORDER = [1, 2, 3, 4, 5, 6];

beforeEach(() => {
  act(() =>
    useAppStore.setState({
      sessions: SESSIONS,
      sessionOrder: ORDER,
      activeSessionId: 2,
      tabPinned: NO_PINNED,
      homeVisible: false,
    }),
  );
});

afterEach(() => {
  cleanup();
  act(() => useAppStore.setState(original));
  vi.restoreAllMocks();
});

/** 상단 탭 줄 */
const top = () => screen.getByRole('tablist', { name: S.toolbar.tabsLabel });
/** 하위 탭 줄 (없으면 null) */
const child = () => screen.queryByRole('tablist', { name: S.toolbar.childTabsLabel('nexkr') });
/** 줄의 탭들 */
const tabsIn = (row: HTMLElement | null) => (row ? within(row).getAllByRole('tab') : []);
/** 줄에서 이름으로 탭을 찾는다 */
const tabOf = (row: HTMLElement | null, name: string) =>
  within(row as HTMLElement).getByRole('tab', { name });
/** 줄에 보이는 탭의 세션 id 들 */
const idsIn = (row: HTMLElement | null) =>
  tabsIn(row).map((t) => Number(t.closest<HTMLElement>('[data-session-tab]')?.dataset.sessionTab));
/** 알림 영역의 글 */
const status = () => document.querySelector('[aria-live="polite"]')?.textContent;

describe('상단 탭과 하위 탭 줄', () => {
  it('윗줄은 세트의 루트들, 아랫줄은 지금 보는 세트다. 둘을 이은 순서가 탭 순서다', () => {
    render(<SessionTabs />);
    expect(idsIn(top())).toEqual([1, 5, 6]);
    expect(idsIn(child())).toEqual([1, 2, 3, 4]);
    expect(tabOf(top(), 'nexkr').getAttribute('aria-selected')).toBe('true');
    expect(tabOf(child(), 'one-ui').getAttribute('aria-selected')).toBe('true');
    // 강조선은 실제로 보는 탭 하나에만 있다
    expect(
      [...document.querySelectorAll<HTMLElement>('[data-viewed="true"]')].map(
        (el) => el.dataset.sessionTab,
      ),
    ).toEqual(['2']);
    const ids = idsIn(top()).flatMap((id) => (id === 1 ? idsIn(child()) : [id]));
    expect(ids).toEqual(useAppStore.getState().sessionOrder);
  });

  it('하위 탭이 없는 탭을 보면 아랫줄이 없고 상단 탭이 강조된다', () => {
    act(() => useAppStore.setState({ activeSessionId: 5 }));
    render(<SessionTabs />);
    expect(child()).toBeNull();
    expect(document.querySelector<HTMLElement>('[data-viewed="true"]')?.dataset.sessionTab).toBe(
      '5',
    );
    // 하위 탭이 있는 비활성 상단 탭에는 개수가 보인다
    expect(tabOf(top(), 'nexkr').textContent).toContain('3');
  });

  it('탭이 없으면 그리지 않고, 하나면 보이고, 시작 화면에서는 선택 없이 윗줄만 보인다', () => {
    act(() => useAppStore.setState({ sessions: {}, sessionOrder: [], activeSessionId: null }));
    const { container } = render(<SessionTabs />);
    expect(container.firstChild).toBeNull();
    act(() =>
      useAppStore.setState({
        sessions: { 5: SESSIONS[5] as SessionMeta },
        sessionOrder: [5],
        activeSessionId: 5,
      }),
    );
    expect(idsIn(top())).toEqual([5]);
    act(() =>
      useAppStore.setState({
        sessions: SESSIONS,
        sessionOrder: ORDER,
        activeSessionId: null,
        homeVisible: true,
      }),
    );
    expect(child()).toBeNull();
    expect(tabsIn(top()).map((t) => t.getAttribute('aria-selected'))).toEqual([
      'false',
      'false',
      'false',
    ]);
    expect(tabsIn(top()).map((t) => t.tabIndex)).toEqual([0, -1, -1]);
  });

  it('첫 칸은 루트(글자는 종류)라 닫기·끌기가 없고, 손자에는 └ 가 붙는다', () => {
    render(<SessionTabs />);
    const root = tabOf(child(), S.toolbar.rootTabName('nexkr', S.toolbar.rootTab.folder));
    expect(root.textContent).toBe(S.toolbar.rootTab.folder);
    const cell = root.closest<HTMLElement>('[data-session-tab]') as HTMLElement;
    expect(within(cell).queryByRole('button')).toBeNull();
    expect(cell.hasAttribute('data-movable')).toBe(false);
    expect(tabOf(child(), 'one-ui').textContent).not.toContain('└');
    expect(tabOf(child(), 'one-ui-wt').textContent).toContain('└');
    fireEvent.click(root);
    expect(useAppStore.getState().activeSessionId).toBe(1);
  });

  it('설명에 종류·연 곳·고정·하위 탭 개수를 적는다', () => {
    act(() => useAppStore.setState({ tabPinned: new Set([1]) }));
    render(<SessionTabs />);
    expect(tabOf(top(), 'nexkr').getAttribute('aria-description')).toBe(
      [S.home.folder, S.toolbar.pinnedState, S.toolbar.childCount(3)].join(', '),
    );
    expect(tabOf(child(), 'one-ui').getAttribute('aria-description')).toBe(
      [S.home.repo, S.toolbar.openedFrom('nexkr')].join(', '),
    );
    expect(tabOf(top(), 'orphan').getAttribute('aria-description')).toBe(S.home.repo);
  });

  it('같은 이름의 탭에는 구별되는 상위 경로를 덧붙인다', () => {
    const named = {
      1: { id: 1, kind: 'repo', name: 'api', path: '/home/work/api', parent: null },
      2: { id: 2, kind: 'repo', name: 'api', path: '/home/oss/api', parent: null },
      3: { id: 3, kind: 'repo', name: 'web', path: '/home/web', parent: null },
    } as Record<number, SessionMeta>;
    act(() =>
      useAppStore.setState({ sessions: named, sessionOrder: [1, 2, 3], activeSessionId: 1 }),
    );
    render(<SessionTabs />);
    expect(tabsIn(top()).map((t) => t.textContent)).toEqual(['apiwork', 'apioss', 'web']);
  });

  it('상단 탭을 누르면 그 세트에서 마지막으로 본 탭이 열린다', () => {
    render(<SessionTabs />);
    act(() => useAppStore.getState().setActiveSession(4));
    fireEvent.click(tabOf(top(), 'mGit'));
    expect(useAppStore.getState().activeSessionId).toBe(5);
    fireEvent.click(tabOf(top(), 'nexkr'));
    expect(useAppStore.getState().activeSessionId).toBe(4);
  });
});

describe('워크트리 탭의 표시', () => {
  /** 폴더 1(저장소 2 → 격리 병합 워크트리 3·일반 저장소 5, 워크트리 4), 워크트리 6(→ 저장소 7), 독립 저장소 8 */
  const WITH_WORKTREES: Record<number, SessionMeta> = {
    1: { id: 1, kind: 'folder', name: 'nexkr', path: '/nexkr', parent: null },
    2: { id: 2, kind: 'repo', name: 'one-ui', path: '/nexkr/one-ui', parent: 1, worktree: false },
    3: { id: 3, kind: 'repo', name: 'merge-1', path: '/wt/merge-1', parent: 2, worktree: true },
    4: { id: 4, kind: 'repo', name: 'bff-wt', path: '/nexkr/bff-wt', parent: 1, worktree: true },
    5: { id: 5, kind: 'repo', name: 'lib', path: '/nexkr/one-ui/lib', parent: 2 },
    6: { id: 6, kind: 'repo', name: 'hotfix', path: '/wt/hotfix', parent: null, worktree: true },
    7: { id: 7, kind: 'repo', name: 'sub', path: '/wt/hotfix/sub', parent: 6, worktree: false },
    8: { id: 8, kind: 'repo', name: 'mGit', path: '/mgit', parent: null, worktree: false },
  };

  /** 탭 앞의 워크트리 아이콘 (없으면 null) */
  const worktreeIcon = (tab: HTMLElement) => tab.querySelector('.codicon-worktree');
  /** 이름이 `name` 인 상단 탭의 하위 탭 줄 */
  const childRow = (name: string) =>
    screen.getByRole('tablist', { name: S.toolbar.childTabsLabel(name) });

  beforeEach(() => {
    act(() =>
      useAppStore.setState({
        sessions: WITH_WORKTREES,
        sessionOrder: [1, 2, 3, 5, 4, 6, 7, 8],
        activeSessionId: 2,
      }),
    );
  });

  it('상단 줄의 워크트리 탭에 아이콘이 있고 툴팁·설명이 워크트리라고 알린다', () => {
    render(<SessionTabs />);
    const tab = tabOf(top(), 'hotfix');
    expect(worktreeIcon(tab)).not.toBeNull();
    expect(tab.title).toBe(`${S.folder.kind.worktree}: /wt/hotfix`);
    expect(tab.getAttribute('aria-description')).toBe(
      [S.folder.kind.worktree, S.toolbar.childCount(1)].join(', '),
    );
  });

  it('하위 줄의 워크트리 탭은 부모가 폴더든 저장소든 아이콘·툴팁·설명이 같다', () => {
    render(<SessionTabs />);
    const cases = [
      ['bff-wt', '/nexkr/bff-wt', 'nexkr'],
      ['merge-1', '/wt/merge-1', 'one-ui'],
    ] as const;
    for (const [name, path, opener] of cases) {
      const tab = tabOf(childRow('nexkr'), name);
      expect(worktreeIcon(tab)).not.toBeNull();
      expect(tab.title).toBe(
        [`${S.folder.kind.worktree}: ${path}`, S.toolbar.openedFrom(opener)].join('\n'),
      );
      expect(tab.getAttribute('aria-description')).toBe(
        [S.folder.kind.worktree, S.toolbar.openedFrom(opener)].join(', '),
      );
    }
  });

  it('하위 줄 첫 칸은 상단 탭이 워크트리면 워크트리라고 적는다', () => {
    act(() => useAppStore.setState({ activeSessionId: 7 }));
    render(<SessionTabs />);
    const root = tabOf(
      childRow('hotfix'),
      S.toolbar.rootTabName('hotfix', S.toolbar.rootTab.worktree),
    );
    expect(root.textContent).toBe(S.toolbar.rootTab.worktree);
  });

  it('워크트리가 아닌 저장소에는 어느 저장소에서 열었든 아이콘이 없고 저장소라고 적는다', () => {
    render(<SessionTabs />);
    for (const name of ['one-ui', 'lib']) {
      const tab = tabOf(childRow('nexkr'), name);
      expect(worktreeIcon(tab)).toBeNull();
      expect(tab.title.startsWith(`${S.home.repo}: `)).toBe(true);
    }
    expect(worktreeIcon(tabOf(top(), 'mGit'))).toBeNull();
    expect(tabOf(top(), 'mGit').title).toBe(`${S.home.repo}: /mgit`);
    expect(tabOf(top(), 'mGit').getAttribute('aria-description')).toBe(S.home.repo);
    // 폴더·그룹 탭의 표시는 그대로다
    expect(worktreeIcon(tabOf(top(), 'nexkr'))).toBeNull();
    act(() => useAppStore.setState({ activeSessionId: 7 }));
    expect(worktreeIcon(tabOf(childRow('hotfix'), 'sub'))).toBeNull();
  });

  it('첫 칸의 글자는 저장소 탭이면 저장소다', () => {
    act(() =>
      useAppStore.setState({
        sessions: { ...WITH_WORKTREES, 5: { ...(WITH_WORKTREES[5] as SessionMeta), parent: 8 } },
        sessionOrder: [1, 2, 3, 4, 6, 7, 8, 5],
        activeSessionId: 5,
      }),
    );
    render(<SessionTabs />);
    const root = tabOf(childRow('mGit'), S.toolbar.rootTabName('mGit', S.toolbar.rootTab.repo));
    expect(root.textContent).toBe(S.toolbar.rootTab.repo);
  });
});

describe('탭 줄의 키', () => {
  /** 포커스가 있는 탭에 키를 보낸다 */
  const press = (key: string, init: Partial<KeyboardEventInit> = {}) =>
    act(() => {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key, ...init });
    });

  it('방향키·Home·End 는 줄 안에서 돌고 ↑↓ 는 줄을 오간다', () => {
    render(<SessionTabs />);
    act(() => tabOf(child(), 'one-ui').focus());
    press('ArrowRight');
    expect(useAppStore.getState().activeSessionId).toBe(3);
    press('End');
    press('ArrowRight');
    expect(useAppStore.getState().activeSessionId).toBe(1);
    press('ArrowUp');
    expect(document.activeElement).toBe(tabOf(top(), 'nexkr'));
    press('ArrowDown');
    expect(document.activeElement).toBe(
      tabOf(child(), S.toolbar.rootTabName('nexkr', S.toolbar.rootTab.folder)),
    );
    press('ArrowUp');
    press('ArrowRight');
    expect(useAppStore.getState().activeSessionId).toBe(5);
    expect(document.activeElement).toBe(tabOf(top(), 'mGit'));
    // 줄마다 Tab 정지는 하나다
    expect(tabsIn(top()).filter((t) => t.tabIndex === 0)).toHaveLength(1);
  });

  it('⌥⇧←→ 로 옮기면 순서가 바뀌고 포커스가 남으며 위치를 알린다. 끝에서는 더 옮길 수 없다고 알린다', async () => {
    render(<SessionTabs />);
    act(() => tabOf(top(), 'mGit').focus());
    press('ArrowLeft', { altKey: true, shiftKey: true });
    await tick();
    expect(useAppStore.getState().sessionOrder).toEqual([5, 1, 2, 3, 4, 6]);
    expect(document.activeElement).toBe(tabOf(top(), 'mGit'));
    expect(status()).toBe(S.toolbar.tabMoved('mGit', 1, 3));
    // 옮겨도 보던 탭은 그대로다
    expect(useAppStore.getState().activeSessionId).toBe(2);
    press('ArrowLeft', { altKey: true, shiftKey: true });
    expect(status()).toBe(S.toolbar.tabMoveEdge);
    act(() => tabOf(child(), 'bff').focus());
    press('ArrowLeft', { altKey: true, shiftKey: true });
    expect(useAppStore.getState().sessionOrder).toEqual([5, 1, 4, 2, 3, 6]);
  });

  it('Delete 는 탭을 닫고, 고정한 탭은 닫지 않고 알린다', async () => {
    const close = vi.fn(async () => {});
    act(() => useAppStore.setState({ requestCloseTabs: close, tabPinned: new Set([4]) }));
    render(<SessionTabs />);
    act(() => tabOf(child(), 'one-ui').focus());
    press('Delete');
    expect(close).toHaveBeenCalledWith(2, 'this');
    act(() => tabOf(child(), 'bff').focus());
    press('Delete');
    await tick();
    expect(close).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().toasts.at(-1)?.title).toBe(S.toolbar.pinnedCloseTitle);
  });

  it('하위 줄의 첫 칸은 보이지 않게 고정된 탭이라 Delete 로 닫지 않고, 윗줄의 같은 탭은 닫는다', () => {
    const close = vi.fn(async () => {});
    act(() => useAppStore.setState({ requestCloseTabs: close }));
    render(<SessionTabs />);
    act(() => tabOf(child(), S.toolbar.rootTabName('nexkr', S.toolbar.rootTab.folder)).focus());
    press('Delete');
    press('Backspace');
    expect(close).not.toHaveBeenCalled();
    act(() => tabOf(top(), 'nexkr').focus());
    press('Delete');
    expect(close).toHaveBeenCalledWith(1, 'this');
  });
});

describe('고정', () => {
  it('고정한 탭에는 닫기 대신 핀 단추가 있고 누르면 풀린다', async () => {
    act(() => useAppStore.getState().setTabPinned(5, true));
    render(<SessionTabs />);
    expect(idsIn(top())).toEqual([5, 1, 6]);
    expect(within(top()).queryByRole('button', { name: S.workspace.closeTab('mGit') })).toBeNull();
    fireEvent.click(within(top()).getByRole('button', { name: `${S.toolbar.unpinTab}: mGit` }));
    await tick();
    expect(useAppStore.getState().tabPinned.size).toBe(0);
    expect(status()).toBe(S.toolbar.tabUnpinned('mGit'));
    expect(within(top()).getByRole('button', { name: S.workspace.closeTab('mGit') })).toBeTruthy();
  });
});

describe('탭 메뉴', () => {
  /** 탭의 메뉴를 열고 항목의 글과 꺼짐을 돌려준다 */
  const openMenu = (tab: HTMLElement) => {
    act(() => {
      tab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    });
    return screen
      .getAllByRole('menuitem')
      .map((item) => [item.textContent, item.getAttribute('data-disabled') !== null]);
  };

  it('상단 탭: 고정·옮기기·닫기. 첫 탭은 왼쪽으로 옮길 수 없다', () => {
    render(<SessionTabs />);
    expect(openMenu(tabOf(top(), 'nexkr'))).toEqual([
      [S.toolbar.pinTab, false],
      [S.toolbar.moveTabLeft, true],
      [S.toolbar.moveTabRight, false],
      [S.toolbar.closeThisTab, false],
      [S.toolbar.closeChildTabs, false],
      [S.toolbar.closeOtherTabs, false],
      [S.toolbar.closeAllTabs, false],
    ]);
    // 우클릭해도 보던 탭은 그대로다
    expect(useAppStore.getState().activeSessionId).toBe(2);
    fireEvent.click(screen.getByRole('menuitem', { name: S.toolbar.moveTabRight }));
    expect(useAppStore.getState().sessionOrder).toEqual([5, 1, 2, 3, 4, 6]);
  });

  it('하위 탭: 세트 밖을 닫는 항목 대신 다른 하위 탭 닫기가 있다', () => {
    const close = vi.fn(async () => {});
    act(() => useAppStore.setState({ requestCloseTabs: close }));
    render(<SessionTabs />);
    expect(openMenu(tabOf(child(), 'bff')).map(([label]) => label)).toEqual([
      S.toolbar.pinTab,
      S.toolbar.moveTabLeft,
      S.toolbar.moveTabRight,
      S.toolbar.closeThisTab,
      S.toolbar.closeSiblingTabs,
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: S.toolbar.closeSiblingTabs }));
    expect(close).toHaveBeenCalledWith(4, 'siblings');
  });

  it('고정한 탭이 있으면 상단 탭의 모두 닫기가 고정을 남긴다고 적는다', () => {
    act(() => useAppStore.setState({ tabPinned: new Set([5]), sessionOrder: [5, 1, 2, 3, 4, 6] }));
    render(<SessionTabs />);
    expect(openMenu(tabOf(top(), 'nexkr')).map(([label]) => label)).toContain(
      S.toolbar.closeAllUnpinned,
    );
  });

  /** 하위 줄의 첫 칸(세트 자신) */
  const rootCell = () => tabOf(child(), S.toolbar.rootTabName('nexkr', S.toolbar.rootTab.folder));

  it('하위 줄의 첫 칸은 보이지 않게 고정된 탭이라 고정한 탭 빼고 모두 닫기 하나뿐이고, 하위 탭만 닫는다', () => {
    const close = vi.fn(async () => {});
    act(() => useAppStore.setState({ requestCloseTabs: close }));
    render(<SessionTabs />);
    // 고정한 탭이 하나도 없어도 첫 칸 자신이 고정이라 같은 이름이다
    expect(openMenu(rootCell())).toEqual([[S.toolbar.closeAllUnpinned, false]]);
    fireEvent.click(screen.getByRole('menuitem', { name: S.toolbar.closeAllUnpinned }));
    expect(close).toHaveBeenCalledWith(1, 'children');
  });

  it('하위 탭이 모두 고정이면 첫 칸의 모두 닫기는 닫을 것이 없어 꺼진다', () => {
    act(() => useAppStore.setState({ tabPinned: new Set([2, 3, 4]) }));
    render(<SessionTabs />);
    expect(openMenu(rootCell())).toEqual([[S.toolbar.closeAllUnpinned, true]]);
  });
});

describe('탭 끌기', () => {
  /** 탭을 100px 씩 나란히 놓은 것처럼 만든다 */
  const layout = () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const row = this.closest<HTMLElement>('[role="tablist"]');
      const tabs = row ? [...row.querySelectorAll('[data-session-tab]')] : [];
      const at = tabs.indexOf(this);
      return at >= 0 ? new DOMRect(at * 100, 0, 100, 30) : new DOMRect(0, 0, 1000, 30);
    });
  };
  const cellOf = (row: HTMLElement | null, name: string) =>
    tabOf(row, name).closest<HTMLElement>('[data-session-tab]') as HTMLElement;
  const down = (el: HTMLElement, x: number, init: PointerEventInit = {}) =>
    fireEvent.pointerDown(el, { button: 0, buttons: 1, pointerId: 1, clientX: x, ...init });
  const moveTo = (el: HTMLElement, x: number) =>
    fireEvent.pointerMove(el, { buttons: 1, pointerId: 1, clientX: x });
  const up = (el: HTMLElement, x: number) => fireEvent.pointerUp(el, { pointerId: 1, clientX: x });
  const line = () => document.querySelector<HTMLElement>('[data-drop-line]')?.style.left;

  it('6px 전은 클릭이고, 넘으면 놓을 자리를 보이고 놓으면 세트째 옮긴다. 보던 탭은 그대로다', async () => {
    layout();
    render(<SessionTabs />);
    const mgit = cellOf(top(), 'mGit');
    down(mgit, 150);
    moveTo(mgit, 154);
    expect(mgit.dataset.dragging).toBe('false');
    up(mgit, 154);
    fireEvent.click(tabOf(top(), 'mGit'));
    expect(useAppStore.getState().activeSessionId).toBe(5);

    down(mgit, 150);
    moveTo(mgit, 20);
    expect(mgit.dataset.dragging).toBe('true');
    expect(line()).toBe('1px');
    up(mgit, 20);
    // 끌기가 끝난 뒤의 클릭은 먹지 않고, 다음 누름부터는 다시 먹는다
    fireEvent.click(tabOf(top(), 'orphan'));
    expect(useAppStore.getState().activeSessionId).toBe(5);
    await tick();
    expect(useAppStore.getState().sessionOrder).toEqual([5, 1, 2, 3, 4, 6]);
    expect(status()).toBe(S.toolbar.tabMoved('mGit', 1, 3));
    down(cellOf(top(), 'orphan'), 250);
    up(cellOf(top(), 'orphan'), 250);
    fireEvent.click(tabOf(top(), 'orphan'));
    expect(useAppStore.getState().activeSessionId).toBe(6);
  });

  it('하위 탭은 같은 부모의 형제 사이에서 하위 트리를 건너뛰어 옮긴다', () => {
    layout();
    render(<SessionTabs />);
    // 아랫줄: 폴더(0) one-ui(100) one-ui-wt(200) bff(300). one-ui 와 그 하위는 한 덩어리다
    const bff = cellOf(child(), 'bff');
    down(bff, 350);
    moveTo(bff, 190);
    expect(line()).toBe('100px');
    up(bff, 190);
    expect(useAppStore.getState().sessionOrder).toEqual([1, 4, 2, 3, 5, 6]);
  });

  it('고정한 구역의 경계에서 멈춘다 (옮겨지지 않으면 놓일 자리가 없다)', () => {
    act(() => useAppStore.setState({ tabPinned: new Set([1]) }));
    layout();
    render(<SessionTabs />);
    const mgit = cellOf(top(), 'mGit');
    down(mgit, 150);
    moveTo(mgit, 10);
    expect(mgit.dataset.dragging).toBe('true');
    expect(line()).toBeUndefined();
    up(mgit, 10);
    expect(useAppStore.getState().sessionOrder).toEqual(ORDER);
  });

  it('Esc 는 끌기만 취소하고 다른 처리로 넘어가지 않으며, 창 포커스를 잃어도 취소다', () => {
    layout();
    render(<SessionTabs />);
    const later = vi.fn();
    window.addEventListener('keydown', later);
    const mgit = cellOf(top(), 'mGit');
    down(mgit, 150);
    moveTo(mgit, 20);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => {
      document.body.dispatchEvent(esc);
    });
    window.removeEventListener('keydown', later);
    expect(esc.defaultPrevented).toBe(true);
    expect(later).not.toHaveBeenCalled();
    expect(mgit.dataset.dragging).toBe('false');
    expect(status()).toBe(S.toolbar.tabMoveCanceled);
    up(mgit, 20);
    expect(useAppStore.getState().sessionOrder).toEqual(ORDER);

    down(mgit, 150);
    moveTo(mgit, 20);
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });
    up(mgit, 20);
    expect(useAppStore.getState().sessionOrder).toEqual(ORDER);
  });

  it('터치·우클릭·Ctrl·닫기 단추·하위 줄의 첫 칸에서는 끌기를 시작하지 않는다', () => {
    layout();
    render(<SessionTabs />);
    const mgit = cellOf(top(), 'mGit');
    const close = within(top()).getByRole('button', { name: S.workspace.closeTab('mGit') });
    const root = tabOf(
      child(),
      S.toolbar.rootTabName('nexkr', S.toolbar.rootTab.folder),
    ).closest<HTMLElement>('[data-session-tab]') as HTMLElement;
    for (const [el, init] of [
      [mgit, { pointerType: 'touch' }],
      [mgit, { button: 2 }],
      [mgit, { ctrlKey: true }],
      [close, {}],
      [root, {}],
    ] as const) {
      down(el, 150, init);
      moveTo(el, 20);
      expect(document.querySelector('[data-dragging="true"]')).toBeNull();
      up(el, 20);
    }
  });

  it('끌던 탭이 닫히면 취소한다', () => {
    layout();
    render(<SessionTabs />);
    const mgit = cellOf(top(), 'mGit');
    down(mgit, 150);
    moveTo(mgit, 20);
    const { 5: _closed, ...rest } = SESSIONS;
    act(() => useAppStore.setState({ sessions: rest, sessionOrder: [1, 2, 3, 4, 6] }));
    expect(document.querySelector('[data-drop-line]')).toBeNull();
    expect(status()).toBe(S.toolbar.tabMoveCanceled);
  });
});

describe('닫은 뒤의 포커스', () => {
  it('포커스가 있던 탭이 사라지면 지금 보는 탭으로 돌아간다', async () => {
    const client = vi.fn(async () => {
      const { 2: _a, 3: _b, ...rest } = SESSIONS;
      useAppStore.setState({ sessions: rest, sessionOrder: [1, 4, 5, 6], activeSessionId: 4 });
    });
    act(() => useAppStore.setState({ requestCloseTabs: client }));
    render(<SessionTabs />);
    const tab = tabOf(child(), 'one-ui');
    act(() => tab.focus());
    await act(async () => {
      fireEvent.keyDown(tab, { key: 'Delete' });
    });
    await tick();
    expect(document.activeElement).toBe(tabOf(child(), 'bff'));
  });
});
