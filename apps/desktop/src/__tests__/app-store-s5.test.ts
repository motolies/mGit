import {
  type AppEvent,
  createNullClient,
  emptyRepoState,
  type IpcClient,
  type RepoOpened,
  type SessionEvent,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '../store/app-store';
import { readPref, removePref, writePref } from '../store/prefs';
import { clearSessionRegistry, getFolderStore } from '../store/session-registry';
import { PREF_TAB_PARENTS, PREF_TAB_PINNED } from '../store/tab-order';

const HEAD = 'a'.repeat(40);

/** 경로별 응답을 정하는 가짜 클라이언트. `fail` 의 경로는 열기에 실패하고 `plain` 은 저장소가 없는 폴더다 */
function client(
  opts: {
    folders?: string[];
    plain?: string[];
    tabs?: string[];
    startup?: string[];
    fail?: string[];
  } = {},
) {
  let next = 1;
  const opened = (path: string): RepoOpened => ({
    session: next++,
    alreadyOpen: false,
    nestedRepos: [],
    superproject: null,
    info: {
      workTree: path,
      gitDir: `${path}/.git`,
      commonDir: `${path}/.git`,
      objectFormat: 'sha1',
      head: { state: 'attached', branch: 'main', oid: HEAD },
      commitGraph: { present: false },
      shallow: false,
    },
    state: emptyRepoState({ state: 'attached', branch: 'main', oid: HEAD }),
  });
  let cloneEvents: ((e: SessionEvent) => void) | null = null;
  const c: IpcClient & { cloneEvents: () => (e: SessionEvent) => void } = {
    ...createNullClient(),
    gitVersion: async () => ({ version: '2.54.0', path: '/usr/bin/git' }),
    openRepo: vi.fn(async (path: string) => {
      if (opts.fail?.includes(path)) {
        throw new Error(`cannot open ${path}`);
      }
      if (opts.folders?.includes(path)) {
        throw { kind: 'multiRepoFolder', path, repos: [`${path}/a`, `${path}/b`] };
      }
      if (opts.plain?.includes(path)) {
        throw { kind: 'notARepository', path };
      }
      return opened(path);
    }),
    openFolder: vi.fn(async (path: string) => ({
      session: next++,
      path,
      repos: opts.plain?.includes(path)
        ? []
        : [
            { path: `${path}/a`, kind: 'standalone' as const },
            { path: `${path}/b`, kind: 'worktree' as const },
          ],
    })),
    folderSummaries: vi.fn(async () => []),
    closeFolder: vi.fn(async () => {}),
    closeRepo: vi.fn(async () => {}),
    openTabsGet: vi.fn(async () => opts.tabs ?? []),
    openTabsSet: vi.fn(async () => {}),
    takeStartupPaths: vi.fn(async () => opts.startup ?? []),
    cloneRepo: vi.fn(async (req: { dest: string }, onEvent: (e: SessionEvent) => void) => {
      cloneEvents = onEvent;
      onEvent({ type: 'operationStarted', session: 0, opId: 9, kind: 'clone', label: 'clone x' });
      onEvent({
        type: 'operationProgress',
        session: 0,
        opId: 9,
        phase: 'Receiving objects',
        percent: 40,
        message: '',
      });
      onEvent({
        type: 'operationFinished',
        session: 0,
        opId: 9,
        ok: true,
        cancelled: false,
        message: '',
        lockLeft: false,
      });
      return req.dest;
    }),
    cloneEvents: () => cloneEvents ?? (() => {}),
  };
  return c;
}

/** 스토어 */
function setup(opts?: Parameters<typeof client>[0]) {
  const c = client(opts);
  const store = createAppStore({ client: c, pickDirectory: async () => null });
  return { store, client: c };
}

afterEach(() => {
  clearSessionRegistry();
  removePref(PREF_TAB_PARENTS);
  removePref(PREF_TAB_PINNED);
});

describe('AppStore (S5)', () => {
  it('멀티 저장소 폴더는 폴더 탭으로 열리고, 닫으면 하위 탭도 닫힌다', async () => {
    const { store, client: c } = setup({ folders: ['/f'] });
    await store.getState().openRepositoryAt('/f');
    const folderId = store.getState().activeSessionId;
    expect(folderId).not.toBeNull();
    expect(store.getState().sessions[folderId ?? -1]?.kind).toBe('folder');
    expect(getFolderStore(folderId ?? -1)).toBeDefined();
    expect(c.openFolder).toHaveBeenCalledWith('/f', expect.any(Function));

    await store.getState().openRepositoryAt('/f/a', folderId);
    const childId = store.getState().activeSessionId;
    expect(store.getState().sessions[childId ?? -1]?.parent).toBe(folderId);
    expect(c.openTabsSet).toHaveBeenLastCalledWith(['/f', '/f/a']);

    await store.getState().closeSession(folderId ?? -1);
    expect(store.getState().sessionOrder).toEqual([]);
    expect(c.closeRepo).toHaveBeenCalledWith(childId);
    expect(c.closeFolder).toHaveBeenCalledWith(folderId);
    expect(getFolderStore(folderId ?? -1)).toBeUndefined();
  });

  it('bootstrap 이 저장된 탭과 시작 인자를 차례로 연다', async () => {
    const { store, client: c } = setup({ tabs: ['/r1', '/r2'], startup: ['/r3'] });
    await store.getState().bootstrap();
    const paths = store.getState().sessionOrder.map((id) => store.getState().sessions[id]?.path);
    expect(paths).toEqual(['/r1', '/r2', '/r3']);
    expect(c.subscribeAppEvents).toBeDefined();
  });

  it('앱이 뜨는 중에 온 열기 요청은 저장된 탭을 되살린 뒤 열려 활성 탭이 된다', async () => {
    const { store, client: c } = setup({ tabs: ['/r1', '/r2'] });
    // 구독 전에 쌓인 요청은 구독하자마자 온다 (`mgit /r3` 으로 앱을 켬)
    c.subscribeAppEvents = async (onEvent) => onEvent({ type: 'openRequested', paths: ['/r3'] });
    await store.getState().bootstrap();
    await vi.waitFor(() => expect(store.getState().sessionOrder).toHaveLength(3));
    const { sessions, sessionOrder, activeSessionId } = store.getState();
    expect(sessionOrder.map((id) => sessions[id]?.path)).toEqual(['/r1', '/r2', '/r3']);
    expect(sessions[activeSessionId ?? -1]?.path).toBe('/r3');
  });

  it('이어서 온 열기 요청은 차례로 열려 마지막 요청의 탭이 활성이 된다', async () => {
    const { store, client: c } = setup();
    let emit: (event: AppEvent) => void = () => {};
    c.subscribeAppEvents = async (onEvent) => {
      emit = onEvent;
    };
    const open = c.openRepo;
    // 먼저 온 /a 가 늦게 열리고 /bad 는 열지 못한다 (`mgit a; mgit bad; mgit b`)
    let releaseA: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    c.openRepo = vi.fn(async (path, onEvent) => {
      if (path === '/a') await gate;
      if (path === '/bad') throw new Error('cannot open');
      return open(path, onEvent);
    });
    await store.getState().bootstrap();
    emit({ type: 'openRequested', paths: ['/a'] });
    emit({ type: 'openRequested', paths: ['/bad'] });
    emit({ type: 'openRequested', paths: ['/b'] });
    releaseA();
    const active = () => store.getState().sessions[store.getState().activeSessionId ?? -1]?.path;
    await vi.waitFor(() => expect(store.getState().sessionOrder).toHaveLength(2));
    expect(active()).toBe('/b');
    expect(store.getState().sessionOrder.map((id) => store.getState().sessions[id]?.path)).toEqual([
      '/a',
      '/b',
    ]);
  });

  it('clone 은 진행 이벤트를 cloneOp 로 보여 주고 끝나면 연다', async () => {
    const { store } = setup();
    const seen: (number | null)[] = [];
    const unsub = store.subscribe((s) => {
      if (s.cloneOp) {
        seen.push(s.cloneOp.percent);
      }
    });
    const ok = await store.getState().cloneRepository({
      url: 'u',
      dest: '/dest',
      branch: null,
      recurseSubmodules: false,
      depth: null,
      blobless: false,
      singleBranch: false,
    });
    unsub();
    expect(ok).toBe(true);
    expect(seen).toContain(40);
    expect(store.getState().cloneOp).toBeNull();
    const id = store.getState().activeSessionId;
    expect(store.getState().sessions[id ?? -1]?.path).toBe('/dest');
  });
});

describe('저장소가 아닌 폴더 열기', () => {
  /** 열린 탭의 종류·경로·부모를 순서대로 */
  const tabsOf = (store: ReturnType<typeof setup>['store']) =>
    store.getState().sessionOrder.map((id) => {
      const meta = store.getState().sessions[id];
      return { kind: meta?.kind, path: meta?.path, parent: meta?.parent };
    });

  it('폴더 고르기로 고르면 오류 없이 폴더 탭으로 열려 활성이 된다', async () => {
    const c = client({ plain: ['/notes'] });
    const store = createAppStore({ client: c, pickDirectory: async () => '/notes' });
    await store.getState().openRepository();
    expect(tabsOf(store)).toEqual([{ kind: 'folder', path: '/notes', parent: null }]);
    expect(store.getState().activeSessionId).toBe(store.getState().sessionOrder[0]);
    expect(store.getState().lastError).toBeNull();
    expect(store.getState().isOpening).toBe(false);
  });

  it('openPaths 는 폴더 탭으로 열고, 정말 열지 못한 경로만 실패로 알린다', async () => {
    const { store } = setup({ plain: ['/notes', '/docs'], fail: ['/bad'] });
    const notice = vi.fn();
    store.setState({ notice });
    await store.getState().openPaths(['/notes']);
    expect(store.getState().lastError).toBeNull();
    expect(notice).not.toHaveBeenCalled();

    await store.getState().openPaths(['/bad', '/docs', '/r']);
    expect(tabsOf(store).map((t) => [t.kind, t.path])).toEqual([
      ['folder', '/notes'],
      ['folder', '/docs'],
      ['repo', '/r'],
    ]);
    expect(notice).toHaveBeenCalledTimes(1);
    const { message } = notice.mock.calls[0]?.[0] ?? {};
    expect(message).toContain('/bad');
    expect(message).not.toContain('/docs');
  });

  it('폴더 세션을 열지 못하면 실패로 알린다', async () => {
    const { store, client: c } = setup({ plain: ['/notes'] });
    vi.mocked(c.openFolder).mockRejectedValueOnce(new Error('denied'));
    const notice = vi.fn();
    store.setState({ notice });
    await store.getState().openPaths(['/notes']);
    expect(tabsOf(store)).toEqual([]);
    expect(notice).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'error', message: expect.stringContaining('/notes') }),
    );
  });

  it('저장소 전용 열기(옵션 없음)는 탭을 열지 않고 null 과 lastError 를 남긴다', async () => {
    const { store, client: c } = setup({ plain: ['/notes'] });
    expect(await store.getState().openRepositoryAt('/notes')).toBeNull();
    expect(store.getState().lastError).toBe(`${S.error.notARepository}: /notes`);
    expect(tabsOf(store)).toEqual([]);
    expect(c.openFolder).not.toHaveBeenCalled();
  });

  it('여는 도중 다른 탭으로 옮겨도 폴더 탭(일반·멀티 레포)이 뒤에서 열리고 보던 탭은 그대로다', async () => {
    const { store } = setup({ plain: ['/notes'], folders: ['/f'] });
    await store.getState().openPaths(['/r1', '/r2']);
    const [first, second] = store.getState().sessionOrder;
    for (const path of ['/notes', '/f']) {
      store.getState().setActiveSession(second ?? -1);
      const opening = store.getState().openRepositoryAt(path, null, { allowPlainFolder: true });
      store.getState().setActiveSession(first ?? -1);
      await opening;
      expect(store.getState().activeSessionId).toBe(first);
    }
    expect(tabsOf(store).map((t) => [t.kind, t.path])).toEqual([
      ['repo', '/r1'],
      ['repo', '/r2'],
      ['folder', '/notes'],
      ['folder', '/f'],
    ]);
  });

  it('탭을 복원하는 도중 다른 탭을 눌러도 폴더 탭이 빠지지 않는다', async () => {
    const { store, client: c } = setup({
      plain: ['/notes'],
      folders: ['/f'],
      tabs: ['/r1', '/notes', '/f', '/r2'],
    });
    const open = vi.mocked(c.openRepo).getMockImplementation();
    vi.mocked(c.openRepo).mockImplementation(async (path, onEvent) => {
      const first = store.getState().sessionOrder[0];
      if (first !== undefined) store.getState().setActiveSession(first);
      if (!open) throw new Error('no openRepo');
      return open(path, onEvent);
    });
    await store.getState().bootstrap();
    expect(tabsOf(store).map((t) => t.path)).toEqual(['/r1', '/notes', '/f', '/r2']);
    expect(store.getState().activeSessionId).toBe(store.getState().sessionOrder[0]);
    expect(c.openTabsSet).toHaveBeenLastCalledWith(['/r1', '/notes', '/f', '/r2']);
  });

  it('저장소였던 탭이 더는 저장소가 아니면 복원 때 폴더 탭이 되고, 하위 탭이었으면 독립 탭이 된다', async () => {
    writePref(PREF_TAB_PARENTS, { '/f/a': '/f' });
    const { store } = setup({
      folders: ['/f'],
      plain: ['/f/a', '/was-repo'],
      tabs: ['/f', '/f/a', '/was-repo'],
    });
    await store.getState().bootstrap();
    expect(tabsOf(store)).toEqual([
      { kind: 'folder', path: '/f', parent: null },
      { kind: 'folder', path: '/f/a', parent: null },
      { kind: 'folder', path: '/was-repo', parent: null },
    ]);
    expect(readPref(PREF_TAB_PARENTS, {})).toEqual({});
  });
});

describe('저장소 탭 세트 (순서·재시작 유지)', () => {
  /** 열린 탭의 경로를 순서대로 */
  const pathsOf = (store: ReturnType<typeof setup>['store']) =>
    store.getState().sessionOrder.map((id) => store.getState().sessions[id]?.path);
  /** 경로로 탭 메타를 찾는다 */
  const metaOf = (store: ReturnType<typeof setup>['store'], path: string) =>
    Object.values(store.getState().sessions).find((m) => m.path === path);

  it('폴더 → 독립 저장소 → 폴더의 하위 저장소 순으로 열면 하위 탭이 폴더 세트 끝에 붙어 저장된다', async () => {
    const { store, client: c } = setup({ folders: ['/f'] });
    await store.getState().openRepositoryAt('/f');
    const folderId = store.getState().activeSessionId;
    await store.getState().openRepositoryAt('/r');
    await store.getState().openRepositoryAt('/f/a', folderId);
    expect(pathsOf(store)).toEqual(['/f', '/f/a', '/r']);
    expect(c.openTabsSet).toHaveBeenLastCalledWith(['/f', '/f/a', '/r']);
    expect(readPref(PREF_TAB_PARENTS, {})).toEqual({ '/f/a': '/f' });

    // 닫으면 맵을 지금 열린 탭으로 새로 써서 지난 항목이 남지 않는다
    await store.getState().closeSession(folderId ?? -1);
    expect(pathsOf(store)).toEqual(['/r']);
    expect(readPref(PREF_TAB_PARENTS, {})).toEqual({});
  });

  it('콜드 스타트 복원에서 하위 탭의 parent 가 부모 폴더 탭의 세션으로 이어진다', async () => {
    writePref(PREF_TAB_PARENTS, { '/f/a': '/f' });
    const { store } = setup({ folders: ['/f'], tabs: ['/f', '/f/a', '/r'] });
    await store.getState().bootstrap();
    expect(pathsOf(store)).toEqual(['/f', '/f/a', '/r']);
    const folder = metaOf(store, '/f');
    expect(folder?.kind).toBe('folder');
    expect(metaOf(store, '/f/a')?.parent).toBe(folder?.id);
    expect(metaOf(store, '/r')?.parent).toBeNull();
  });

  it('부모 경로를 열지 못하면 하위 탭은 독립 탭으로 복원된다', async () => {
    writePref(PREF_TAB_PARENTS, { '/f/a': '/f' });
    const { store } = setup({ fail: ['/f'], tabs: ['/f', '/f/a', '/r'] });
    await store.getState().bootstrap();
    expect(pathsOf(store)).toEqual(['/f/a', '/r']);
    expect(metaOf(store, '/f/a')?.parent).toBeNull();
  });

  it('시작 인자는 저장된 부모 맵이 있어도 독립 탭으로 연다', async () => {
    writePref(PREF_TAB_PARENTS, { '/f/b': '/f' });
    const { store } = setup({ folders: ['/f'], tabs: ['/f'], startup: ['/f/b'] });
    await store.getState().bootstrap();
    expect(pathsOf(store)).toEqual(['/f', '/f/b']);
    expect(metaOf(store, '/f/b')?.parent).toBeNull();
  });
});

describe('상단 탭 고정과 이동 (저장·복원)', () => {
  /** 열린 탭의 경로를 순서대로 */
  const pathsOf = (store: ReturnType<typeof setup>['store']) =>
    store.getState().sessionOrder.map((id) => store.getState().sessions[id]?.path);
  /** 경로로 탭 id 를 찾는다 */
  const idOf = (store: ReturnType<typeof setup>['store'], path: string) =>
    Object.values(store.getState().sessions).find((m) => m.path === path)?.id ?? -1;
  /** 고정한 탭의 경로 */
  const pinnedOf = (store: ReturnType<typeof setup>['store']) =>
    [...store.getState().tabPinned].map((id) => store.getState().sessions[id]?.path);

  /** 폴더 /f 와 하위 /f/a·/f/b, 독립 /r 을 연다 */
  async function opened() {
    const result = setup({ folders: ['/f'] });
    const { store } = result;
    await store.getState().openRepositoryAt('/f');
    const folder = store.getState().activeSessionId;
    await store.getState().openRepositoryAt('/f/a', folder);
    await store.getState().openRepositoryAt('/f/b', folder);
    await store.getState().openRepositoryAt('/r');
    return result;
  }

  it('고정하면 앞으로 모이고 순서와 고정이 저장되며, 닫으면 고정이 사라진다', async () => {
    const { store, client: c } = await opened();
    const before = store.getState().sessions;
    store.getState().setTabPinned(idOf(store, '/r'), true);
    expect(pathsOf(store)).toEqual(['/r', '/f', '/f/a', '/f/b']);
    expect(c.openTabsSet).toHaveBeenLastCalledWith(['/r', '/f', '/f/a', '/f/b']);
    expect(readPref(PREF_TAB_PINNED, [])).toEqual(['/r']);
    // 탭 정보 객체는 바뀌지 않는다 (닫기 확인이 참조로 비교한다)
    expect(store.getState().sessions).toBe(before);

    store.getState().setTabPinned(idOf(store, '/r'), false);
    expect(readPref(PREF_TAB_PINNED, [])).toEqual([]);
    store.getState().setTabPinned(idOf(store, '/r'), true);
    await store.getState().closeSession(idOf(store, '/r'));
    expect(store.getState().tabPinned.size).toBe(0);
    expect(readPref(PREF_TAB_PINNED, [])).toEqual([]);
  });

  it('옮기면 순서가 저장되고, 옮길 수 없으면 저장하지 않는다', async () => {
    const { store, client: c } = await opened();
    expect(store.getState().moveTabBy(idOf(store, '/f/b'), -1)).toBe(true);
    expect(c.openTabsSet).toHaveBeenLastCalledWith(['/f', '/f/b', '/f/a', '/r']);
    expect(store.getState().moveTabBefore(idOf(store, '/r'), idOf(store, '/f'))).toBe(true);
    expect(pathsOf(store)).toEqual(['/r', '/f', '/f/b', '/f/a']);
    const calls = vi.mocked(c.openTabsSet).mock.calls.length;
    expect(store.getState().moveTabBy(idOf(store, '/r'), -1)).toBe(false);
    expect(store.getState().moveTabBefore(idOf(store, '/f/a'), idOf(store, '/r'))).toBe(false);
    expect(vi.mocked(c.openTabsSet).mock.calls.length).toBe(calls);
  });

  it('콜드 스타트에서 순서·부모·고정이 이어지고, 열지 못한 경로와 시작 인자에는 고정이 붙지 않는다', async () => {
    writePref(PREF_TAB_PARENTS, { '/f/a': '/f', '/f/b': '/f' });
    writePref(PREF_TAB_PINNED, ['/gone', '/r', '/f/b', '/later']);
    const { store } = setup({
      folders: ['/f'],
      fail: ['/gone'],
      tabs: ['/gone', '/r', '/f', '/f/b', '/f/a'],
      startup: ['/later'],
    });
    await store.getState().bootstrap();
    expect(pathsOf(store)).toEqual(['/r', '/f', '/f/b', '/f/a', '/later']);
    expect(pinnedOf(store)).toEqual(['/r', '/f/b']);
    expect(readPref(PREF_TAB_PINNED, [])).toEqual(['/r', '/f/b']);
  });

  it('상단 탭을 누르면 그 세트에서 마지막으로 본 탭이 열리고, 닫혔으면 루트다', async () => {
    const { store } = await opened();
    store.getState().setActiveSession(idOf(store, '/f/a'));
    store.getState().setActiveSession(idOf(store, '/r'));
    store.getState().activateTabSet(idOf(store, '/f'));
    expect(store.getState().activeSessionId).toBe(idOf(store, '/f/a'));
    store.getState().setActiveSession(idOf(store, '/r'));
    await store.getState().closeSession(idOf(store, '/f/a'));
    store.getState().activateTabSet(idOf(store, '/f'));
    expect(store.getState().activeSessionId).toBe(idOf(store, '/f'));
  });

  it('보던 하위 탭을 닫으면 같은 세트에 머물고, 상단 탭을 닫으면 이웃 세트에서 마지막으로 본 탭으로 간다', async () => {
    const { store } = await opened();
    store.getState().setActiveSession(idOf(store, '/f/a'));
    await store.getState().requestCloseSession(idOf(store, '/f/a'));
    expect(store.getState().activeSessionId).toBe(idOf(store, '/f/b'));
    store.getState().setActiveSession(idOf(store, '/r'));
    await store.getState().requestCloseSession(idOf(store, '/r'));
    expect(store.getState().activeSessionId).toBe(idOf(store, '/f/b'));
    await store.getState().requestCloseSession(idOf(store, '/f/b'));
    expect(store.getState().activeSessionId).toBe(idOf(store, '/f'));
  });

  it('고정한 탭은 단축키로 닫지 않고 알리며, 이 탭 닫기로는 닫힌다', async () => {
    const { store } = await opened();
    const id = idOf(store, '/r');
    store.getState().setTabPinned(id, true);
    await store.getState().closeTabByKey(id);
    expect(pathsOf(store)).toContain('/r');
    expect(store.getState().toasts.at(-1)?.title).toBe(S.toolbar.pinnedCloseTitle);
    await store.getState().requestCloseSession(id);
    expect(pathsOf(store)).not.toContain('/r');
    await store.getState().closeTabByKey(idOf(store, '/f/a'));
    expect(pathsOf(store)).not.toContain('/f/a');
  });
});
