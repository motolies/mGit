import {
  type BatchResult,
  createNullClient,
  type IndexWriteResult,
  type IpcClient,
  type RepoChanges,
} from '@mgit/ipc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFolderStore, type IndexWriteTarget } from '../store/folder-store';

const A = '/f/a';
const B = '/f/b';
const REPOS = [A, B].map((path) => ({ path, kind: 'standalone' as const }));
const DONE: IndexWriteResult = { ran: true, skipped: [] };

/** 기다렸다가 풀 수 있는 약속 */
function deferred<T>() {
  let resolve: (v: T) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** 변경 줄 하나 */
const repoChanges = (path: string, n: number): RepoChanges => ({
  path,
  name: path,
  branch: 'main',
  entries: [],
  summary: {
    staged: n,
    unstaged: 0,
    untracked: 0,
    conflicted: 0,
    ahead: 0,
    behind: 0,
    stashCount: 0,
    upstream: null,
  },
});

/** 폴더 스토어 + 호출을 기록하는 클라이언트. 변경 목록을 한 번 읽어 둔 상태로 시작한다 */
async function setup(overrides: Partial<IpcClient> = {}) {
  let staged = 0;
  const client: IpcClient = {
    ...createNullClient(),
    folderSummaries: vi.fn(async () => []),
    folderBranches: vi.fn(async () => ({ repos: [], branches: [] })),
    folderChanges: vi.fn(async (_s, repos?: readonly string[]) =>
      (repos && repos.length > 0 ? repos : [A, B]).map((p) => repoChanges(p, staged)),
    ),
    folderStage: vi.fn(async () => {
      staged = 1;
      return DONE;
    }),
    folderUnstage: vi.fn(async () => DONE),
    ...overrides,
  };
  const store = createFolderStore({ session: 9, path: '/f', repos: REPOS }, client);
  await store.getState().loadChanges();
  await flush();
  vi.mocked(client.folderChanges).mockClear();
  vi.mocked(client.folderSummaries).mockClear();
  return { client, store };
}

describe('폴더 stage·unstage (W14: 체크 = stage)', () => {
  it('그 저장소·대상으로 부르고, 돌던 동안 그 저장소를 "처리 중" 으로 두며, 그 저장소만 바로 다시 읽은 뒤에 끝난다', async () => {
    const gate = deferred<IndexWriteResult>();
    const { client, store } = await setup({ folderStage: vi.fn(() => gate.promise) });
    const target = { kind: 'paths' as const, paths: ['src/x.ts'] };
    const pending = store.getState().writeIndex(A, 'stage', target);
    expect(store.getState().indexWrites).toEqual({ [A]: { op: 'stage', target } });
    expect(client.folderStage).toHaveBeenCalledWith(9, A, target);
    // 같은 저장소의 두 번째 호출은 부르지 않는다. 다른 저장소는 된다
    expect(await store.getState().writeIndex(A, 'unstage', { kind: 'all' })).toEqual({
      kind: 'busy',
    });
    expect(client.folderUnstage).not.toHaveBeenCalled();

    gate.resolve(DONE);
    const outcome = await pending;
    expect(outcome).toEqual({ kind: 'done', result: DONE });
    // 디바운스를 기다리지 않고 그 저장소만 다시 읽었고, 그 뒤에 "처리 중" 이 풀렸다
    expect(client.folderChanges).toHaveBeenCalledWith(9, [A]);
    expect(client.folderSummaries).toHaveBeenCalledWith(9, [A]);
    expect(store.getState().indexWrites).toEqual({});
  });

  it('감시 이벤트가 먼저 와 디바운스에 걸려 있으면 그 예약을 당겨 한 번만 읽는다', async () => {
    const { client, store } = await setup({
      folderStage: vi.fn(async () => {
        // 코어처럼 쓰기 뒤 그 저장소의 folderChanged 를 응답보다 먼저 보낸다
        store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: false, repo: A });
        return DONE;
      }),
    });
    await store.getState().writeIndex(A, 'stage', { kind: 'all' });
    await new Promise((r) => setTimeout(r, 450));
    expect(client.folderChanges).toHaveBeenCalledTimes(1);
  });

  it('빈 경로 목록은 보내지 않는다 (코어에서도 아무것도 하지 않는다)', async () => {
    const { client, store } = await setup();
    const outcome = await store.getState().writeIndex(A, 'stage', { kind: 'paths', paths: [] });
    expect(outcome).toEqual({ kind: 'done', result: { ran: false, skipped: [] } });
    expect(client.folderStage).not.toHaveBeenCalled();
  });

  it('쓰기를 돌리지 않았으면(충돌뿐) 다시 읽지 않고, 건너뛴 경로를 돌려준다', async () => {
    const skipped: IndexWriteResult = {
      ran: false,
      skipped: [{ path: 'c.kt', reason: 'unmerged' }],
    };
    const { client, store } = await setup({ folderStage: vi.fn(async () => skipped) });
    expect(await store.getState().writeIndex(A, 'stage', { kind: 'all' })).toEqual({
      kind: 'done',
      result: skipped,
    });
    expect(client.folderChanges).not.toHaveBeenCalled();
  });

  it('실패하면 사유를 돌려주고 상태를 바꾸지 않는다. 일괄 작업 중에는 부르지 않는다', async () => {
    const { client, store } = await setup({
      folderUnstage: vi.fn(async () => {
        throw { kind: 'nestedRepos', paths: ['vendor/lib'] };
      }),
    });
    const before = store.getState().changes;
    const outcome = await store.getState().writeIndex(B, 'unstage', { kind: 'all' });
    expect(outcome.kind).toBe('failed');
    expect(store.getState().changes).toBe(before);
    expect(store.getState().indexWrites).toEqual({});
    expect(client.folderChanges).not.toHaveBeenCalled();

    store.setState({ batchRunning: true });
    expect(await store.getState().writeIndex(A, 'stage', { kind: 'all' })).toEqual({
      kind: 'busy',
    });
    expect(client.folderStage).not.toHaveBeenCalled();
  });
});

describe('일괄 커밋 뒤 다시 읽기 (W14)', () => {
  it('대상 저장소의 요약·변경을 다시 읽은 뒤에 결과를 돌려주고, 그때까지 실행 중이다', async () => {
    const result: BatchResult = {
      label: '일괄 commit',
      results: [{ path: A, name: 'a', ok: true, skipped: null, message: '' }],
      succeeded: 1,
      skipped: 0,
      failed: 0,
    };
    const { client, store } = await setup({ folderCommit: vi.fn(async () => result) });
    const pending = store.getState().commitAll([A], 'msg', false);
    expect(store.getState().batchRunning).toBe(true);
    expect(await pending).toBe(result);
    expect(client.folderCommit).toHaveBeenCalledWith(9, [A], 'msg', false);
    expect(client.folderSummaries).toHaveBeenCalledWith(9, [A]);
    expect(client.folderChanges).toHaveBeenCalledWith(9, [A]);
    expect(store.getState().batchRunning).toBe(false);
    expect(store.getState().taskHistory[0]).toMatchObject({ kind: 'commit', result });
  });
});

describe('여러 저장소 stage·unstage (루트 체크, writeIndexMany)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 저장소 n 개의 경로 */
  const paths = (n: number) => Array.from({ length: n }, (_, i) => `/f/r${i}`);
  /** 그 저장소들을 전부 stage 하는 대상 */
  const stageAll = (repos: readonly string[]): IndexWriteTarget[] =>
    repos.map((repo) => ({ repo, op: 'stage', target: { kind: 'all' } }));

  /** 저장소 목록을 정한 폴더 스토어와 호출 기록 (읽은 저장소 묶음을 `reads` 에 쌓는다) */
  async function many(repos: readonly string[], overrides: Partial<IpcClient> = {}) {
    const reads: string[][] = [];
    const client: IpcClient = {
      ...createNullClient(),
      folderSummaries: vi.fn(async (_s, asked?: readonly string[]) => {
        reads.push([...(asked ?? [])]);
        return [];
      }),
      folderBranches: vi.fn(async () => ({ repos: [], branches: [] })),
      folderChanges: vi.fn(async () => []),
      folderStage: vi.fn(async () => DONE),
      folderUnstage: vi.fn(async () => DONE),
      ...overrides,
    };
    const store = createFolderStore(
      {
        session: 9,
        path: '/f',
        repos: repos.map((path) => ({ path, kind: 'standalone' as const })),
      },
      client,
    );
    await store.getState().loadChanges();
    await store.getState().refresh();
    reads.length = 0;
    return { client, store, reads };
  }

  it('시작할 때 대상을 모두 "처리 중"에 올리고 동시에 네 저장소까지 부르며, 다 끝난 뒤 한 번만 다시 읽고 함께 푼다. 결과는 넘긴 차례다', async () => {
    const repos = paths(6);
    const gates = new Map(repos.map((r) => [r, deferred<IndexWriteResult>()]));
    let running = 0;
    let peak = 0;
    const { client, store, reads } = await many(repos, {
      folderStage: vi.fn(async (_s: number, repo: string) => {
        running += 1;
        peak = Math.max(peak, running);
        const result = await (gates.get(repo)?.promise ?? DONE);
        running -= 1;
        return result;
      }),
    });
    const pending = store.getState().writeIndexMany(stageAll(repos));
    expect(Object.keys(store.getState().indexWrites)).toEqual(repos);
    expect(client.folderStage).toHaveBeenCalledTimes(4);
    // 늦게 시작한 것이 먼저 끝나도 결과 차례는 그대로다
    for (const repo of [...repos].reverse()) {
      gates.get(repo)?.resolve({ ran: true, skipped: [{ path: repo, reason: 'unmerged' }] });
      await flush();
    }
    const reports = await pending;
    expect(peak).toBe(4);
    expect(reports?.map((r) => r.repo)).toEqual(repos);
    expect(
      reports?.map((r) => (r.outcome.kind === 'done' ? r.outcome.result.skipped[0]?.path : null)),
    ).toEqual(repos);
    expect(reads).toEqual([repos]);
    expect(client.folderChanges).toHaveBeenLastCalledWith(9, repos);
    expect(store.getState().indexWrites).toEqual({});
  });

  it('대상 하나라도 처리 중이거나 일괄 작업 중이거나 닫힌 스토어면 아무것도 시작하지 않는다', async () => {
    const [a, b] = paths(2) as [string, string];
    const gate = deferred<IndexWriteResult>();
    const { client, store } = await many([a, b], { folderUnstage: vi.fn(() => gate.promise) });
    const single = store.getState().writeIndex(a, 'unstage', { kind: 'all' });
    expect(await store.getState().writeIndexMany(stageAll([b, a]))).toBeNull();
    // 이미 도는 저장소의 기록은 그대로이고 나머지도 올리지 않았다
    expect(store.getState().indexWrites).toEqual({
      [a]: { op: 'unstage', target: { kind: 'all' } },
    });
    gate.resolve(DONE);
    await single;

    store.setState({ batchRunning: true });
    expect(await store.getState().writeIndexMany(stageAll([a, b]))).toBeNull();
    store.setState({ batchRunning: false });
    store.getState().dispose();
    expect(await store.getState().writeIndexMany(stageAll([a, b]))).toBeNull();
    expect(client.folderStage).not.toHaveBeenCalled();
    expect(store.getState().indexWrites).toEqual({});
  });

  it('하나가 실패해도(약속을 돌려주기 전에 던져도) 나머지를 이어 가고 실패한 것까지 한 번 다시 읽는다. 처리 중이 남지 않는다', async () => {
    const repos = paths(6);
    const { client, store, reads } = await many(repos, {
      folderStage: vi.fn((_s: number, repo: string) => {
        if (repo === repos[0]) {
          throw new Error('동기 실패');
        }
        return repo === repos[2] ? Promise.reject(new Error('거부')) : Promise.resolve(DONE);
      }),
    });
    const reports = await store.getState().writeIndexMany(stageAll(repos));
    expect(client.folderStage).toHaveBeenCalledTimes(6);
    expect(reports?.map((r) => r.outcome.kind)).toEqual([
      'failed',
      'done',
      'failed',
      'done',
      'done',
      'done',
    ]);
    expect(reads).toEqual([repos]);
    expect(store.getState().indexWrites).toEqual({});
  });

  it('다시 읽기에서 예외가 나도 처리 중이 남지 않는다', async () => {
    const repos = paths(2);
    const { store } = await many(repos);
    const off = store.subscribe((s, prev) => {
      if (s.refreshedAt !== prev.refreshedAt) {
        throw new Error('구독자 오류');
      }
    });
    await new Promise((r) => setTimeout(r, 2));
    const reports = await store.getState().writeIndexMany(stageAll(repos));
    off();
    expect(reports?.every((r) => r.outcome.kind === 'failed')).toBe(true);
    expect(store.getState().indexWrites).toEqual({});
  });

  it('도는 동안 시작한 다른 저장소의 기록을 지우지 않고, 그 저장소가 먼저 끝나도 대상의 기록은 남는다', async () => {
    const [a, b, c] = paths(3) as [string, string, string];
    const stage = deferred<IndexWriteResult>();
    const other = deferred<IndexWriteResult>();
    const first = deferred<IndexWriteResult>();
    const unstageGates = [first, other];
    const { store } = await many([a, b, c], {
      folderStage: vi.fn(() => stage.promise),
      folderUnstage: vi.fn(() => (unstageGates.shift() ?? other).promise),
    });
    const pending = store.getState().writeIndexMany(stageAll([a, b]));
    const quick = store.getState().writeIndex(c, 'unstage', { kind: 'all' });
    expect(Object.keys(store.getState().indexWrites)).toEqual([a, b, c]);
    first.resolve(DONE);
    await quick;
    expect(Object.keys(store.getState().indexWrites)).toEqual([a, b]);
    const slow = store.getState().writeIndex(c, 'unstage', { kind: 'all' });
    stage.resolve(DONE);
    await pending;
    expect(Object.keys(store.getState().indexWrites)).toEqual([c]);
    other.resolve(DONE);
    await slow;
    expect(store.getState().indexWrites).toEqual({});
  });

  it('도는 동안 스토어를 닫으면 아직 시작하지 않은 저장소는 부르지 않는다', async () => {
    const repos = paths(6);
    const gate = deferred<IndexWriteResult>();
    const { client, store } = await many(repos, { folderStage: vi.fn(() => gate.promise) });
    const pending = store.getState().writeIndexMany(stageAll(repos));
    store.getState().dispose();
    gate.resolve(DONE);
    expect((await pending)?.map((r) => r.outcome.kind)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'busy',
      'busy',
    ]);
    expect(client.folderStage).toHaveBeenCalledTimes(4);
    expect(store.getState().indexWrites).toEqual({});
  });

  it('저장소 20개가 500ms 간격으로 끝나며 저마다 folderChanged 를 보내도 다시 읽기는 끝에 한 번이다 (디바운스마다 읽지 않는다)', async () => {
    vi.useFakeTimers();
    const repos = paths(20);
    const { store, reads } = await many(repos, {
      folderStage: vi.fn(async (_s: number, repo: string) => {
        const i = repos.indexOf(repo);
        await new Promise((r) => setTimeout(r, i < 4 ? 500 * (i + 1) : 2000));
        store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: false, repo });
        return DONE;
      }),
    });
    const pending = store.getState().writeIndexMany(stageAll(repos));
    await vi.advanceTimersByTimeAsync(9_900);
    expect(reads).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    await pending;
    expect(reads).toEqual([repos]);
  });

  it('미루는 것은 도는 저장소뿐이다: 다른 저장소의 변경은 디바운스 뒤 바로 읽고, 도는 저장소에 온 다른 변경(ref 포함)은 끝의 다시 읽기가 읽는다', async () => {
    vi.useFakeTimers();
    const [a, b, c] = paths(3) as [string, string, string];
    const gate = deferred<IndexWriteResult>();
    const { client, store, reads } = await many([a, b, c], {
      folderStage: vi.fn(() => gate.promise),
    });
    vi.mocked(client.folderBranches).mockClear();
    const pending = store.getState().writeIndexMany(stageAll([a, b]));
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: true, repo: a });
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: true, repo: c });
    await vi.advanceTimersByTimeAsync(400);
    expect(reads).toEqual([[c]]);
    expect(client.folderBranches).toHaveBeenLastCalledWith(9, [c]);
    gate.resolve(DONE);
    await pending;
    expect(reads).toEqual([[c], [a, b]]);
    expect(client.folderBranches).toHaveBeenLastCalledWith(9, [a, b]);
    // 남은 예약이 없다
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reads).toHaveLength(2);
  });

  it('쓰기가 하나도 돌지 않아 끝에 다시 읽지 않아도, 그동안 미룬 변경 알림은 잃지 않고 디바운스 뒤 읽는다', async () => {
    vi.useFakeTimers();
    const [a, b] = paths(2) as [string, string];
    const gate = deferred<IndexWriteResult>();
    const { client, store, reads } = await many([a, b], { folderStage: vi.fn(() => gate.promise) });
    vi.mocked(client.folderBranches).mockClear();
    const pending = store.getState().writeIndexMany(stageAll([a, b]));
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: true, repo: a });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reads).toEqual([]);
    gate.reject(new Error('실패'));
    expect((await pending)?.every((r) => r.outcome.kind === 'failed')).toBe(true);
    await vi.advanceTimersByTimeAsync(400);
    expect(reads).toEqual([[a]]);
    expect(client.folderBranches).toHaveBeenLastCalledWith(9, [a]);
  });

  it('끝의 다시 읽기가 디바운스보다 오래 걸리는 동안 온 알림도 잃지 않는다', async () => {
    vi.useFakeTimers();
    const [a, b] = paths(2) as [string, string];
    const { client, store, reads } = await many([a, b]);
    const slow = deferred<[]>();
    vi.mocked(client.folderChanges).mockImplementationOnce(() => slow.promise);
    const pending = store.getState().writeIndexMany(stageAll([a, b]));
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toEqual([[a, b]]);
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: false, repo: b });
    await vi.advanceTimersByTimeAsync(1_000);
    slow.resolve([]);
    await pending;
    await vi.advanceTimersByTimeAsync(400);
    expect(reads).toEqual([[a, b], [b]]);
  });

  it('어느 저장소인지 모르는 알림은 미루지 않고 전부 읽는다', async () => {
    vi.useFakeTimers();
    const [a, b] = paths(2) as [string, string];
    const gate = deferred<IndexWriteResult>();
    const { store, reads } = await many([a, b], { folderStage: vi.fn(() => gate.promise) });
    const pending = store.getState().writeIndexMany(stageAll([a, b]));
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: false, repo: null });
    await vi.advanceTimersByTimeAsync(400);
    expect(reads).toEqual([[]]);
    gate.resolve(DONE);
    await pending;
    expect(reads).toEqual([[], [a, b]]);
  });
});
