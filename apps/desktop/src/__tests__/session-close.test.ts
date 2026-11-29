import { createNullClient } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppStore, type SessionMeta } from '../store/app-store';
import { useFileCloseStore } from '../store/file-editor-close';
import { fileEditors } from '../store/file-editor-store';
import { sessionCloseTargets } from '../store/session-close';
import { clearSessionRegistry, registerSession } from '../store/session-registry';

const sessions: Record<number, SessionMeta> = {
  1: { id: 1, kind: 'folder', name: 'folder', path: '/f', parent: null },
  2: { id: 2, kind: 'repo', name: 'child-a', path: '/f/a', parent: 1 },
  3: { id: 3, kind: 'repo', name: 'child-b', path: '/f/b', parent: 1 },
  4: { id: 4, kind: 'repo', name: 'other', path: '/r', parent: null },
};
const order = [1, 2, 3, 4];

/** 저장소 상태만 바꿀 수 있는 경량 장부로 닫기 대상을 검증한다. */
function setup() {
  const closeRepo = vi.fn(async () => {});
  const closeFolder = vi.fn(async () => {});
  const store = createAppStore({
    client: { ...createNullClient(), closeRepo, closeFolder },
    pickDirectory: async () => null,
  });
  store.setState({ sessions: { ...sessions }, sessionOrder: [...order], activeSessionId: 4 });
  const states = new Map<
    number,
    { busy: boolean; conflictDrafts: Record<string, { text: string }>; rewordEditor?: unknown }
  >();
  for (const id of [2, 3, 4]) {
    const state = { busy: false, conflictDrafts: {} };
    states.set(id, state);
    registerSession(id, {
      cache: { dispose() {} } as never,
      store: {
        subscribe: () => () => {},
        getState: () => ({
          ...states.get(id),
          status: { summary: { conflicted: 0 } },
          fileTree: { subscribe: () => () => {} },
        }),
      } as never,
    });
  }
  return { store, states, closeRepo, closeFolder };
}

afterEach(() => {
  vi.restoreAllMocks();
  clearSessionRegistry();
  useFileCloseStore.setState({ pending: null });
});

describe('상단 탭 닫기 집합', () => {
  /** 폴더 1 아래 2(아래에 손자 5)·3, 독립 4 */
  const nested: Record<number, SessionMeta> = {
    ...sessions,
    5: { id: 5, kind: 'repo', name: 'worktree', path: '/f/a-wt', parent: 2 },
  };
  const nestedOrder = [1, 2, 5, 3, 4];

  it('이 탭 제외 닫기는 그 탭의 세트 전체를 남기고, 이 탭 닫기는 손자까지 닫는다', () => {
    expect(sessionCloseTargets(order, sessions, 2, 'others')).toEqual([4]);
    expect(sessionCloseTargets(order, sessions, 1, 'others')).toEqual([4]);
    expect(sessionCloseTargets(order, sessions, 4, 'others')).toEqual([1, 2, 3]);
    expect(sessionCloseTargets(nestedOrder, nested, 1, 'this')).toEqual([1, 2, 5, 3]);
    expect(sessionCloseTargets(order, sessions, 2, 'all')).toEqual(order);
  });

  it('다른 하위 탭 닫기는 루트와 그 탭·조상·하위를 남긴다', () => {
    expect(sessionCloseTargets(nestedOrder, nested, 3, 'siblings')).toEqual([2, 5]);
    expect(sessionCloseTargets(nestedOrder, nested, 2, 'siblings')).toEqual([3]);
    expect(sessionCloseTargets(nestedOrder, nested, 5, 'siblings')).toEqual([3]);
    expect(sessionCloseTargets(nestedOrder, nested, 4, 'siblings')).toEqual([]);
  });

  it('여러 탭 닫기는 고정한 탭과 그 조상·하위를 남기고, 이 탭 닫기는 고정해도 닫는다', () => {
    const targets = (mode: Parameters<typeof sessionCloseTargets>[3], id: number, pin: number[]) =>
      sessionCloseTargets(nestedOrder, nested, id, mode, new Set(pin));
    // 하위 탭을 고정하면 그 조상도 남는다
    expect(targets('all', 4, [5])).toEqual([3, 4]);
    expect(targets('others', 4, [3])).toEqual([2, 5]);
    // 상단 탭을 고정하면 세트 전체가 남는다
    expect(targets('all', 4, [1])).toEqual([4]);
    // 그 세트를 직접 지정한 닫기는 세트의 고정이 막지 않는다
    expect(targets('children', 1, [1])).toEqual([2, 5, 3]);
    expect(targets('children', 1, [1, 2])).toEqual([3]);
    expect(targets('siblings', 3, [1])).toEqual([2, 5]);
    expect(targets('siblings', 3, [2])).toEqual([]);
    expect(targets('this', 1, [1, 2])).toEqual([1, 2, 5, 3]);
  });

  it('하위 탭만 닫기는 대상 탭을 남기고 손자까지 닫으며 하위 탭이 없으면 비어 있다', () => {
    expect(sessionCloseTargets(order, sessions, 1, 'children')).toEqual([2, 3]);
    expect(sessionCloseTargets(order, sessions, 2, 'children')).toEqual([]);
    expect(sessionCloseTargets(order, sessions, 4, 'children')).toEqual([]);
    expect(sessionCloseTargets(nestedOrder, nested, 1, 'children')).toEqual([2, 5, 3]);
    expect(sessionCloseTargets(nestedOrder, nested, 2, 'children')).toEqual([5]);
  });

  it('하위 탭만 닫으면 부모는 남고, 보던 하위 탭이 닫히면 부모 탭으로 간다', async () => {
    const { store, closeRepo, closeFolder } = setup();
    store.setState({ activeSessionId: 2 });
    await store.getState().requestCloseTabs(1, 'children');
    expect(store.getState().sessionOrder).toEqual([1, 4]);
    expect(store.getState().activeSessionId).toBe(1);
    expect(closeRepo.mock.calls).toEqual([[2], [3]]);
    expect(closeFolder).not.toHaveBeenCalled();
  });

  it('세트 밖의 탭을 보던 중 하위 탭만 닫으면 보던 탭을 유지한다', async () => {
    const { store } = setup();
    await store.getState().requestCloseTabs(1, 'children');
    expect(store.getState().sessionOrder).toEqual([1, 4]);
    expect(store.getState().activeSessionId).toBe(4);
  });

  it('작업 중 child와 부모는 보존하고 나머지를 닫는다', async () => {
    const { store, states, closeRepo, closeFolder } = setup();
    const busy = states.get(2);
    if (busy) busy.busy = true;
    await store.getState().requestCloseTabs(4, 'all');
    expect(store.getState().sessionOrder).toEqual([1, 2]);
    expect(closeRepo.mock.calls).toEqual([[3], [4]]);
    expect(closeFolder).not.toHaveBeenCalled();
  });

  it('초안 확인 취소는 모든 탭을 그대로 유지하고 중복 요청은 확인을 덮지 않는다', async () => {
    const { store, states } = setup();
    const state = states.get(3);
    if (state) state.conflictDrafts = { 'a.txt': { text: 'draft' } };
    await store.getState().requestCloseTabs(4, 'others');
    const pending = store.getState().closeTabsPending;
    expect(pending?.targets).toEqual([1, 2, 3]);
    await store.getState().requestCloseTabs(1, 'all');
    expect(store.getState().closeTabsPending).toBe(pending);
    store.getState().cancelCloseSession();
    expect(store.getState().sessionOrder).toEqual(order);
    expect(store.getState().closeTabsRunning).toBe(false);
  });

  it('확인 뒤 바뀐 초안은 다시 확인하고 새로 열린 child는 부모와 함께 보존한다', async () => {
    const { store, states } = setup();
    const state = states.get(3);
    if (state) state.conflictDrafts = { 'a.txt': { text: 'first' } };
    await store.getState().requestCloseTabs(1, 'all');
    if (state) state.conflictDrafts['a.txt'] = { text: 'changed' };
    await store.getState().confirmCloseSession();
    expect(store.getState().sessionOrder).toEqual(order);
    store.setState({
      sessions: {
        ...store.getState().sessions,
        5: { id: 5, kind: 'repo', name: 'new-child', path: '/f/new', parent: 1 },
      },
      sessionOrder: [...order, 5],
    });
    await store.getState().confirmCloseSession();
    expect(store.getState().sessionOrder).toEqual([...order, 5]);
    await store.getState().confirmCloseSession();
    expect(store.getState().sessionOrder).toEqual([1, 5]);
  });

  it('저장 실패에서 취소하면 확인 전후 어느 탭도 닫지 않는다', async () => {
    const { store, closeRepo, closeFolder } = setup();
    vi.spyOn(fileEditors, 'flush').mockResolvedValue(false);
    const closing = store.getState().requestCloseTabs(4, 'all');
    await vi.waitFor(() => expect(useFileCloseStore.getState().pending).not.toBeNull());
    useFileCloseStore.getState().choose('cancel');
    await closing;
    expect(store.getState().sessionOrder).toEqual(order);
    expect(closeRepo).not.toHaveBeenCalled();
    expect(closeFolder).not.toHaveBeenCalled();
  });

  it('확인 뒤 저장 대기 중 새 작업이 시작되면 해당 탭과 부모를 남긴다', async () => {
    const { store, states } = setup();
    let finish!: (ok: boolean) => void;
    vi.spyOn(fileEditors, 'flush')
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue(true);
    const closing = store.getState().requestCloseTabs(4, 'all');
    const state = states.get(2);
    if (state) state.rewordEditor = { phase: 'loading' };
    finish(true);
    await closing;
    expect(store.getState().sessionOrder).toEqual([1, 2]);
  });

  it('확인하는 사이 고정한 탭은 여러 탭 닫기에서 빠지고, 이 탭 닫기는 고정해도 닫는다', async () => {
    const { store, states } = setup();
    const state = states.get(3);
    if (state) state.conflictDrafts = { 'a.txt': { text: 'draft' } };
    await store.getState().requestCloseTabs(4, 'all');
    expect(store.getState().closeTabsPending?.targets).toEqual(order);
    store.getState().setTabPinned(3, true);
    await store.getState().confirmCloseSession();
    // 고정한 하위 탭과 그 부모만 남는다 (초안이 있던 탭이 빠져 다시 확인할 것이 없다)
    expect(store.getState().sessionOrder).toEqual([1, 3]);
    if (state) state.conflictDrafts = {};
    await store.getState().requestCloseTabs(3, 'this');
    expect(store.getState().sessionOrder).toEqual([1]);
  });

  it('하위 저장소를 닫아도 손자가 떨어져 나오지 않고, 폴더 닫기 확인에 손자와 고정을 적는다', async () => {
    const { store } = setup();
    store.setState({
      sessions: {
        ...sessions,
        5: { id: 5, kind: 'repo', name: 'worktree', path: '/f/a-wt', parent: 2 },
      },
      sessionOrder: [1, 2, 5, 3, 4],
      activeSessionId: 5,
    });
    store.getState().setTabPinned(3, true);
    await store.getState().requestCloseTabs(1, 'this');
    expect(store.getState().folderCloseConfirm?.risks).toEqual(
      ['child-b', 'child-a', 'worktree'].map((name) => ({
        kind: 'childTab',
        name: name === 'child-b' ? S.folderClose.pinnedName(name) : name,
        drafts: [],
      })),
    );
    store.getState().cancelCloseSession();
    await store.getState().requestCloseTabs(2, 'this');
    expect(store.getState().sessionOrder).toEqual([1, 3, 4]);
    expect(store.getState().activeSessionId).toBe(3);
  });

  it('다른 하위 탭 닫기에서 보던 탭이 닫히면 남은 그 탭으로 가고, 이 탭 제외 닫기는 세트에서 보던 탭을 유지한다', async () => {
    const { store } = setup();
    store.setState({ activeSessionId: 3 });
    await store.getState().requestCloseTabs(2, 'siblings');
    expect(store.getState().sessionOrder).toEqual([1, 2, 4]);
    expect(store.getState().activeSessionId).toBe(2);
    await store.getState().requestCloseTabs(1, 'others');
    expect(store.getState().sessionOrder).toEqual([1, 2]);
    expect(store.getState().activeSessionId).toBe(2);
  });
});
