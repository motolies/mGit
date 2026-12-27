import { createNullClient, type FoundRepo, type IpcClient, type RepoSummary } from '@mgit/ipc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FOCUS_REFRESH_GAP_MS } from '../store/focus-refresh';
import {
  autoRefreshMs,
  createFolderStore,
  REPO_CHECK_MS,
  visibleSummaries,
} from '../store/folder-store';

/** 요약 한 줄 */
function summary(partial: Partial<RepoSummary> & { name: string }): RepoSummary {
  return {
    path: `/f/${partial.name}`,
    kind: 'standalone',
    color: 0,
    branch: 'main',
    detached: false,
    changed: 0,
    conflicted: 0,
    ahead: null,
    behind: null,
    op: null,
    lastFetch: null,
    error: null,
    ...partial,
  };
}

describe('visibleSummaries', () => {
  it('브랜치 부분 검색과 정확한 검색은 상태 조건과 함께 쓰며 분리 HEAD·미확인 행은 제외한다', () => {
    const list = [
      summary({ name: 'a', branch: 'feat/ABC', changed: 1 }),
      summary({ name: 'b', branch: 'feat/abc' }),
      summary({ name: 'c', branch: 'feat/ABC', detached: true }),
      summary({ name: 'd', branch: 'feat/ABC', error: 'failed' }),
      summary({ name: 'e', branch: null }),
    ];
    expect(visibleSummaries(list, 'all', 'name', { query: 'Ab', exact: false })).toEqual(
      list.slice(0, 2),
    );
    expect(visibleSummaries(list, 'changed', 'name', { query: 'Ab', exact: false })).toEqual([
      list[0],
    ]);
    expect(visibleSummaries(list, 'all', 'name', { query: 'feat/abc', exact: true })).toEqual([
      list[1],
    ]);
    expect(visibleSummaries(list, 'all', 'name', { query: 'abc', exact: true })).toEqual([]);
    expect(visibleSummaries(list, 'all', 'name', { query: '', exact: true })).toEqual(list);
  });

  const rows = [
    summary({ name: 'b', changed: 2 }),
    summary({ name: 'a' }),
    summary({ name: 'c', behind: 3, op: 'merge' }),
  ];

  it('필터·정렬을 적용한다', () => {
    expect(visibleSummaries([...rows], 'all', 'name').map((r) => r.name)).toEqual(['a', 'b', 'c']);
    expect(visibleSummaries([...rows], 'changed', 'name').map((r) => r.name)).toEqual(['b']);
    expect(visibleSummaries([...rows], 'behind', 'name').map((r) => r.name)).toEqual(['c']);
    expect(visibleSummaries([...rows], 'inProgress', 'name').map((r) => r.name)).toEqual(['c']);
    expect(visibleSummaries([...rows], 'all', 'changed').map((r) => r.name)).toEqual([
      'b',
      'a',
      'c',
    ]);
    expect(visibleSummaries([...rows], 'all', 'behind').map((r) => r.name)).toEqual([
      'c',
      'a',
      'b',
    ]);
  });

  it('보낼 것 있음·업스트림 없음·stash 있음 필터와 stash 수 정렬 (셋째 묶음 K)', () => {
    const list = [
      summary({ name: 'push', ahead: 2, behind: 0, stashCount: 1 }),
      summary({ name: 'synced', ahead: 0, behind: 4 }),
      // 업스트림이 없는 branch (ahead 가 비어 있다)
      summary({ name: 'fresh', stashCount: 3 }),
      // 분리 HEAD·상태를 못 읽은 줄은 업스트림 없음에 들지 않는다
      summary({ name: 'detached', branch: null, detached: true }),
      summary({ name: 'broken', branch: null, error: 'x' }),
      summary({ name: 'unborn-error', branch: 'main', error: 'x' }),
    ];
    const names = (filter: Parameters<typeof visibleSummaries>[1], sort: 'name' | 'stash') =>
      visibleSummaries([...list], filter, sort).map((r) => r.name);
    expect(names('ahead', 'name')).toEqual(['push']);
    expect(names('noUpstream', 'name')).toEqual(['fresh']);
    expect(names('stashed', 'name')).toEqual(['fresh', 'push']);
    expect(names('all', 'stash')).toEqual([
      'fresh',
      'push',
      'broken',
      'detached',
      'synced',
      'unborn-error',
    ]);
  });
});

describe('FolderStore', () => {
  it('열면 요약을 읽고, folderChanged 가 몰려도 한 번만 다시 읽는다', async () => {
    vi.useFakeTimers();
    const client: IpcClient = {
      ...createNullClient(),
      folderSummaries: vi.fn(async () => [summary({ name: 'a' })]),
    };
    const store = createFolderStore({ session: 7, path: '/f', repos: [] }, client);
    await vi.runAllTimersAsync();
    expect(client.folderSummaries).toHaveBeenCalledTimes(1);
    expect(store.getState().summaries.map((s) => s.name)).toEqual(['a']);
    expect(store.getState().name).toBe('f');

    store.getState().applyEvent({ type: 'folderChanged', session: 7, refs: false });
    store.getState().applyEvent({ type: 'folderChanged', session: 7, refs: false });
    await vi.runAllTimersAsync();
    expect(client.folderSummaries).toHaveBeenCalledTimes(2);

    store.getState().dispose();
    store.getState().applyEvent({ type: 'folderChanged', session: 7, refs: false });
    await vi.runAllTimersAsync();
    expect(client.folderSummaries).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});

describe('창 포커스·주기 재조회 (MR-03)', () => {
  /** 요약 호출 수를 세는 폴더 스토어. 열자마자 한 번 읽는 것까지 끝낸 상태로 준다 */
  async function setup(autoRefreshSecs: number | null) {
    vi.useFakeTimers();
    const client: IpcClient = {
      ...createNullClient(),
      folderSummaries: vi.fn(async () => [summary({ name: 'a' })]),
      folderSettings: vi.fn(async () => {
        if (autoRefreshSecs === null) {
          throw new Error('설정 없음');
        }
        return {
          exclude: [],
          pullMode: 'ffOnly' as const,
          concurrency: 4,
          autoRefreshSecs,
          worktreeRoot: null,
        };
      }),
    };
    const store = createFolderStore({ session: 7, path: '/f', repos: [] }, client);
    await vi.advanceTimersByTimeAsync(0);
    expect(client.folderSummaries).toHaveBeenCalledTimes(1);
    return { store, calls: () => (client.folderSummaries as ReturnType<typeof vi.fn>).mock.calls };
  }

  it('간격은 폴더 설정의 초 단위 값을 따르고, 설정을 못 읽었으면 60초, 0 이면 끈다', () => {
    expect(autoRefreshMs(null)).toBe(60_000);
    expect(autoRefreshMs({ autoRefreshSecs: 15 })).toBe(15_000);
    expect(autoRefreshMs({ autoRefreshSecs: 0 })).toBe(0);
  });

  it('켜 둔 동안 창이 포커스를 받으면 요약을 다시 읽고, 끄면 더 읽지 않는다', async () => {
    const { store, calls } = await setup(0);
    // 켜기 전에는 포커스에 반응하지 않는다 (화면이 떠 있을 때만 돈다)
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls()).toHaveLength(1);

    const stop = store.getState().startAutoRefresh();
    // 열 때 막 읽었으므로 포커스 갱신 간격(G4)이 지난 뒤의 포커스다
    await vi.advanceTimersByTimeAsync(FOCUS_REFRESH_GAP_MS);
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls()).toHaveLength(2);
    expect(store.getState().refreshedAt).not.toBeNull();

    stop();
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls()).toHaveLength(2);
    vi.useRealTimers();
  });

  it('설정의 간격마다 다시 읽고, 끄면 타이머도 멈춘다', async () => {
    const { store, calls } = await setup(30);
    const stop = store.getState().startAutoRefresh();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(calls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls()).toHaveLength(3);
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls()).toHaveLength(3);
    vi.useRealTimers();
  });

  it('설정을 못 읽었으면 60초마다 읽고, 간격이 0 이면 주기 재조회를 하지 않는다', async () => {
    const fallback = await setup(null);
    const stopFallback = fallback.store.getState().startAutoRefresh();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fallback.calls()).toHaveLength(2);
    stopFallback();

    const off = await setup(0);
    const stopOff = off.store.getState().startAutoRefresh();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(off.calls()).toHaveLength(1);
    stopOff();
    vi.useRealTimers();
  });

  it('켜 둔 동안 설정의 간격이 바뀌면 새 간격으로 다시 맞춘다', async () => {
    const { store, calls } = await setup(30);
    const stop = store.getState().startAutoRefresh();
    const settings = store.getState().settings;
    if (!settings) {
      throw new Error('설정을 읽지 못함');
    }
    await store.getState().saveSettings({ ...settings, autoRefreshSecs: 7 });
    await vi.advanceTimersByTimeAsync(7_000);
    expect(calls()).toHaveLength(2);
    // 34초까지 7초 간격으로 4번(7·14·21·28초)만 읽는다. 옛 30초 타이머가 남았다면 한 번 더 읽는다
    await vi.advanceTimersByTimeAsync(27_000);
    expect(calls()).toHaveLength(5);
    stop();
    vi.useRealTimers();
  });
});

/** 저장소 목록 한 줄 */
const found = (name: string): FoundRepo => ({ path: `/f/${name}`, kind: 'standalone' });

/**
 * 밖에서 목록이 바뀌는 가짜 코어. 재스캔은 코어처럼 응답보다 먼저 `folderRescanned` 를 보낸다 — 확인(`onlyChanged`)은
 * 목록이 달라졌을 때만. 열자마자 한 번 읽는 것까지 끝낸 상태로 준다
 */
async function openRoster(autoRefreshSecs = 60) {
  vi.useFakeTimers();
  /** 디스크의 저장소와 코어가 아는 저장소 */
  const disk = { names: ['a', 'b'] };
  let known = [...disk.names];
  const folderSummaries = vi.fn(async () => known.map((name) => summary({ name })));
  const folderRescan = vi.fn(async (_session: number, onlyChanged?: boolean) => {
    const changed = known.join() !== disk.names.join();
    known = [...disk.names];
    const repos = known.map(found);
    if (changed || !onlyChanged) {
      store.getState().applyEvent({ type: 'folderRescanned', session: 7, repos });
    }
    return repos;
  });
  const client: IpcClient = {
    ...createNullClient(),
    folderSummaries,
    folderRescan,
    folderSettings: vi.fn(async () => ({
      exclude: [],
      pullMode: 'ffOnly' as const,
      concurrency: 4,
      autoRefreshSecs,
      worktreeRoot: null,
    })),
  };
  const store = createFolderStore({ session: 7, path: '/f', repos: disk.names.map(found) }, client);
  await vi.advanceTimersByTimeAsync(0);
  expect(folderSummaries).toHaveBeenCalledTimes(1);
  return {
    store,
    client,
    disk,
    folderSummaries,
    folderRescan,
    /** 목록 확인(`onlyChanged`)을 부른 수 */
    checks: () => folderRescan.mock.calls.filter((call) => call[1] === true).length,
    /** 요약에 있는 저장소 */
    names: () => store.getState().summaries.map((row) => row.name),
  };
}

/** 밖에서 풀어 주는 약속 */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('일반 폴더의 루트 저장소 확인', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 루트가 저장소인지 답하는 코어를 붙인 폴더. `names` 는 하위 저장소다 */
  async function openRoot(names: string[], autoRefreshSecs = 60) {
    const f = await openRoster(autoRefreshSecs);
    const root = { repository: false };
    const probe = vi.fn(async () => ({ ...root, gitignore: false }));
    f.client.folderProbeRoot = probe;
    f.disk.names = names;
    await f.store.getState().syncRepos();
    probe.mockClear();
    return { ...f, root, probe, isRepo: () => f.store.getState().rootIsRepo };
  }

  it('저장소가 없으면 10초 확인마다 함께 묻고, 실패하면 상태를 그대로 둔다', async () => {
    const f = await openRoot([]);
    const stop = f.store.getState().startAutoRefresh();
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS);
    expect(f.probe).toHaveBeenCalledTimes(1);
    expect(f.isRepo()).toBe(false);
    f.root.repository = true;
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS);
    expect(f.isRepo()).toBe(true);
    f.probe.mockRejectedValueOnce(new Error('dubious ownership'));
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS);
    expect(f.probe).toHaveBeenCalledTimes(3);
    expect(f.isRepo()).toBe(true);
    expect(f.store.getState().error).toBeNull();
    stop();
  });

  it('자동 갱신을 끄면 주기로는 묻지 않고 창 복귀와 새로고침(⌘R) 때 묻는다', async () => {
    const f = await openRoot([], 0);
    const stop = f.store.getState().startAutoRefresh();
    f.root.repository = true;
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS * 3);
    expect(f.probe).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(f.probe).toHaveBeenCalledTimes(1);
    expect(f.isRepo()).toBe(true);
    f.root.repository = false;
    await f.store.getState().rescan();
    expect(f.probe).toHaveBeenCalledTimes(2);
    expect(f.isRepo()).toBe(false);
    stop();
  });

  it('하위 저장소가 있거나 가상 그룹이면 묻지 않고, 하위 저장소가 생기면 상태를 되돌린다', async () => {
    const f = await openRoot([]);
    f.root.repository = true;
    await f.store.getState().syncRepos();
    expect(f.isRepo()).toBe(true);
    f.probe.mockClear();
    f.disk.names = ['a'];
    await f.store.getState().syncRepos();
    await f.store.getState().rescan();
    expect(f.isRepo()).toBe(false);
    f.store.setState({ repos: [], group: { id: 'g', name: 'g', members: [] } as never });
    expect(await f.store.getState().probeRoot()).toBeNull();
    expect(f.probe).not.toHaveBeenCalled();
  });
});

describe('저장소 목록 확인 (MR-10)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('켜 둔 동안 10초마다 확인한다. 목록이 같으면 요약을 읽지 않고 스토어 상태도 그대로다', async () => {
    const f = await openRoster();
    const stop = f.store.getState().startAutoRefresh();
    const before = f.store.getState();
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS - 1);
    expect(f.checks()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.checks()).toBe(1);
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS * 2);
    expect(f.folderRescan.mock.calls).toEqual([
      [7, true],
      [7, true],
      [7, true],
    ]);
    expect(f.folderSummaries).toHaveBeenCalledTimes(1);
    expect(f.store.getState()).toBe(before);

    stop();
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS * 5);
    expect(f.checks()).toBe(3);
  });

  it('밖에서 지우거나 만든 저장소가 다음 확인에 목록과 요약에 반영된다. 응답은 스토어에 넣지 않는다', async () => {
    const f = await openRoster();
    const stop = f.store.getState().startAutoRefresh();
    f.disk.names = ['a'];
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS);
    expect(f.store.getState().repos).toEqual([found('a')]);
    expect(f.names()).toEqual(['a']);
    expect(f.folderSummaries).toHaveBeenCalledTimes(2);
    f.disk.names = ['a', 'c'];
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS);
    expect(f.names()).toEqual(['a', 'c']);
    expect(f.folderSummaries).toHaveBeenCalledTimes(3);

    // 이벤트 없이 온 응답은 목록을 바꾸지 않는다
    f.folderRescan.mockImplementationOnce(async () => []);
    await f.store.getState().syncRepos();
    expect(f.store.getState().repos).toEqual([found('a'), found('c')]);
    stop();
  });

  it('느린 확인은 겹치지 않고, 끝난 뒤에 10초를 센다. 겹친 요청은 도는 확인을 기다린다', async () => {
    const f = await openRoster();
    const slow = deferred<FoundRepo[]>();
    f.folderRescan.mockImplementationOnce(() => slow.promise);
    const stop = f.store.getState().startAutoRefresh();
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS * 3);
    expect(f.checks()).toBe(1);
    let joined = false;
    void f.store
      .getState()
      .syncRepos()
      .then(() => {
        joined = true;
      });
    await vi.advanceTimersByTimeAsync(0);
    expect([f.checks(), joined]).toEqual([1, false]);
    slow.resolve([]);
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS - 1);
    expect([f.checks(), joined]).toEqual([1, true]);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.checks()).toBe(2);
    stop();
  });

  it('자동 갱신 간격이 0 이면 확인하지 않고, 간격 설정이 0 과 양수 사이로 바뀌면 다시 맞춘다', async () => {
    const f = await openRoster(0);
    const stop = f.store.getState().startAutoRefresh();
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS * 6);
    expect(f.checks()).toBe(0);
    const settings = f.store.getState().settings;
    if (!settings) {
      throw new Error('설정을 읽지 못함');
    }
    await f.store.getState().saveSettings({ ...settings, autoRefreshSecs: 600 });
    // 마지막으로 찾아본 지 오래라 곧바로 본다
    await vi.advanceTimersByTimeAsync(0);
    expect(f.checks()).toBe(1);
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS);
    expect(f.checks()).toBe(2);
    await f.store.getState().saveSettings({ ...settings, autoRefreshSecs: 0 });
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS * 6);
    expect(f.checks()).toBe(2);
    stop();
  });

  it('탭을 다시 열면 마지막 확인이 10초보다 오래됐을 때만 곧바로 확인한다', async () => {
    const f = await openRoster(600);
    f.store.getState().startAutoRefresh()();
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS - 1_000);
    f.store.getState().startAutoRefresh()();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.checks()).toBe(0);
    // 닫혀 있는 동안은 확인하지 않는다
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS * 2);
    expect(f.checks()).toBe(0);
    const stop = f.store.getState().startAutoRefresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.checks()).toBe(1);
    stop();
  });

  it('일괄 작업 중에는 확인하지 않고, 끝나면(실패해도) 한 번 확인해 새 저장소를 반영한다', async () => {
    const f = await openRoster(600);
    const batch = deferred<never>();
    f.client.folderBatch = vi.fn(() => batch.promise);
    const stop = f.store.getState().startAutoRefresh();
    const running = f.store.getState().runBatch({ kind: 'fetch' } as never, []);
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS * 3);
    await f.store.getState().syncRepos();
    expect(f.checks()).toBe(0);
    f.disk.names = ['a', 'b', 'c'];
    batch.resolve({ results: [] } as never);
    await running;
    await vi.advanceTimersByTimeAsync(0);
    expect(f.checks()).toBe(1);
    expect(f.names()).toEqual(['a', 'b', 'c']);

    f.client.folderBatch = vi.fn(() => Promise.reject(new Error('실패')));
    await f.store.getState().runBatch({ kind: 'fetch' } as never, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.checks()).toBe(2);
    stop();
  });

  it('일괄 커밋 중에 온 차례는 건너뛰고, 끝난 뒤 다음 차례부터 이어서 확인한다', async () => {
    const f = await openRoster(600);
    const commit = deferred<never>();
    f.client.folderCommit = vi.fn(() => commit.promise);
    const stop = f.store.getState().startAutoRefresh();
    const running = f.store.getState().commitAll(['/f/a'], '메시지', false);
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS * 2);
    expect(f.checks()).toBe(0);
    commit.resolve({ results: [], succeeded: 0 } as never);
    await running;
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS);
    expect(f.checks()).toBe(1);
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS);
    expect(f.checks()).toBe(2);
    stop();
  });

  it('확인이 실패해도 던지지 않고 오류를 남기지 않으며, 다음 차례에 다시 확인한다', async () => {
    const f = await openRoster(600);
    const stop = f.store.getState().startAutoRefresh();
    const before = f.store.getState();
    f.folderRescan.mockImplementationOnce(() => Promise.reject(new Error('디스크 오류')));
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS);
    expect(f.checks()).toBe(1);
    expect(f.store.getState()).toBe(before);
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS);
    expect(f.checks()).toBe(2);
    stop();
  });
});

describe('전부 읽기와 재스캔이 겹칠 때', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('옛 목록을 읽는 중에 목록이 바뀌면 새 목록으로 한 번 더 읽는다', async () => {
    const f = await openRoster();
    const old = deferred<RepoSummary[]>();
    f.folderSummaries.mockImplementationOnce(() => old.promise);
    const full = f.store.getState().refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.folderSummaries).toHaveBeenCalledTimes(2);
    f.disk.names = ['a'];
    await f.store.getState().syncRepos();
    expect(f.store.getState().repos).toEqual([found('a')]);
    old.resolve([summary({ name: 'a' }), summary({ name: 'b' })]);
    await full;
    await vi.advanceTimersByTimeAsync(0);
    expect(f.names()).toEqual(['a']);
    expect(f.folderSummaries).toHaveBeenCalledTimes(3);
    expect(f.store.getState().loading).toBe(false);
  });

  it('읽는 중에 목록이 바뀌었어도 읽은 것이 이미 새 목록이면 다시 읽지 않는다', async () => {
    const f = await openRoster();
    const fresh = deferred<RepoSummary[]>();
    f.folderSummaries.mockImplementationOnce(() => fresh.promise);
    const full = f.store.getState().refresh();
    await vi.advanceTimersByTimeAsync(0);
    f.disk.names = ['a'];
    await f.store.getState().syncRepos();
    fresh.resolve([summary({ name: 'a' })]);
    await full;
    await vi.advanceTimersByTimeAsync(0);
    expect(f.names()).toEqual(['a']);
    expect(f.folderSummaries).toHaveBeenCalledTimes(2);
  });

  it('새로고침의 다시 찾기는 이벤트 → 응답 순서에서 한 번만 읽고, 연달아 부르면 하나로 합친다', async () => {
    const f = await openRoster();
    const read = deferred<RepoSummary[]>();
    f.folderSummaries.mockImplementationOnce(() => read.promise);
    f.disk.names = ['a'];
    const first = f.store.getState().rescan();
    const second = f.store.getState().rescan();
    await vi.advanceTimersByTimeAsync(0);
    expect(f.store.getState().loading).toBe(true);
    read.resolve([summary({ name: 'a' })]);
    await Promise.all([first, second]);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.folderRescan.mock.calls).toEqual([[7, false]]);
    expect(f.folderSummaries).toHaveBeenCalledTimes(2);
    expect(f.names()).toEqual(['a']);
    // 끝난 뒤에는 다시 부를 수 있다. 이벤트가 시작한 읽기가 응답보다 먼저 끝나도 한 번만 읽는다
    f.folderRescan.mockImplementationOnce(async () => {
      const repos = [found('a')];
      f.store.getState().applyEvent({ type: 'folderRescanned', session: 7, repos });
      await vi.advanceTimersByTimeAsync(0);
      expect(f.folderSummaries).toHaveBeenCalledTimes(3);
      return repos;
    });
    await f.store.getState().rescan();
    expect(f.folderRescan).toHaveBeenCalledTimes(2);
    expect(f.folderSummaries).toHaveBeenCalledTimes(3);
    expect(f.store.getState().loading).toBe(false);
  });

  it('다시 찾지 못해도 상태는 읽고 오류를 남긴다. 다음 새로고침이 성공하면 지운다', async () => {
    const f = await openRoster();
    f.folderRescan.mockImplementationOnce(() => Promise.reject(new Error('다시 찾기 실패')));
    await f.store.getState().rescan();
    expect(f.folderSummaries).toHaveBeenCalledTimes(2);
    expect(f.store.getState().error).toContain('다시 찾기 실패');
    expect(f.store.getState().repos).toEqual([found('a'), found('b')]);
    await f.store.getState().rescan();
    expect(f.store.getState().error).toBeNull();
  });

  it('새로고침도 저장소를 찾아본 것이라 다음 확인은 그 뒤 10초다', async () => {
    const f = await openRoster(600);
    const stop = f.store.getState().startAutoRefresh();
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS - 1_000);
    await f.store.getState().rescan();
    await vi.advanceTimersByTimeAsync(REPO_CHECK_MS - 1);
    expect(f.checks()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.checks()).toBe(1);
    stop();
  });
});
