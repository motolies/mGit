import {
  createNullClient,
  emptyRepoState,
  GraphRangeCache,
  type IpcClient,
  type PullOutcome,
  type PushSpec,
  type RepoOpened,
  type StashEntry,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Notice, notifyHub } from '../store/notify';
import { createSessionStore, type SessionState } from '../store/session-store';
import { documentOf } from './diff-document-fixture';

const HEAD = 'a'.repeat(40);

/** 스태시 항목 */
function stash(index: number, ch: string, message: string): StashEntry {
  return {
    info: {
      index,
      oid: ch.repeat(40),
      base: HEAD,
      message,
      time: 1,
      includesUntracked: false,
      branch: 'main',
    },
    origin: null,
  };
}

/** 스토어 하나 */
function setup(over: Partial<IpcClient> = {}) {
  const head = { state: 'attached' as const, branch: 'main', oid: HEAD };
  const opened: RepoOpened = {
    session: 1,
    alreadyOpen: false,
    nestedRepos: [],
    superproject: null,
    info: {
      workTree: '/r',
      gitDir: '/r/.git',
      commonDir: '/r/.git',
      objectFormat: 'sha1',
      head,
      commitGraph: { present: false },
      shallow: false,
    },
    state: emptyRepoState(head),
  };
  const client: IpcClient = { ...createNullClient(), ...over };
  const cache = new GraphRangeCache({ fetchWindow: () => Promise.reject(new Error('x')) });
  return { store: createSessionStore(opened, client, cache), client };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

const notes: Notice[] = [];
beforeEach(() => {
  notes.length = 0;
  notifyHub.setHandler((n) => notes.push(n));
});

/** 현재 상태에 충돌 항목만 바꾼 statusChanged */
function statusEvent(s: SessionState, paths: string[]) {
  return {
    type: 'statusChanged' as const,
    session: 1,
    status: {
      ...s.status,
      entries: paths.map((path) => ({
        path,
        index: 'unmerged',
        worktree: 'unmerged',
        conflict: true,
      })),
    } as unknown as SessionState['status'],
    op: null,
  };
}

describe('스태시는 위치가 아니라 oid 로 다룬다', () => {
  it('목록이 바뀌면 보고 있는 스태시의 번호도 따라간다', async () => {
    let list = [stash(0, '1', 'A'), stash(1, '2', 'B'), stash(2, '3', 'C')];
    const { store } = setup({ listStashes: async () => list, stashFiles: async () => [] });
    await store.getState().selectStash(list[1] as StashEntry);
    list = [stash(0, '2', 'B'), stash(1, '3', 'C')];
    await store.getState().loadStashes();
    expect(store.getState().stashView?.entry.info.index).toBe(0);
    expect(store.getState().stashView?.entry.info.message).toBe('B');
  });

  it('drop·pop·apply 는 실행 직전 oid 로 번호를 다시 찾는다', async () => {
    let list = [stash(0, '1', 'A'), stash(1, '2', 'B')];
    const stashDrop = vi.fn(async () => {});
    const stashPop = vi.fn(async () => {});
    const stashApply = vi.fn(async () => {});
    const { store } = setup({ listStashes: async () => list, stashDrop, stashPop, stashApply });
    list = [stash(0, '9', 'NEW'), stash(1, '1', 'A'), stash(2, '2', 'B')];
    expect(await store.getState().stashDrop('2'.repeat(40))).toBe(true);
    expect(stashDrop).toHaveBeenCalledWith(1, 2);
    await store.getState().stashPop('1'.repeat(40));
    expect(stashPop).toHaveBeenCalledWith(1, 1);
    await store.getState().stashApply('9'.repeat(40));
    expect(stashApply).toHaveBeenCalledWith(1, 0);
  });

  it('이미 사라진 스태시는 다른 것을 건드리지 않고 알린다', async () => {
    const stashDrop = vi.fn(async () => {});
    const { store } = setup({ listStashes: async () => [stash(0, '1', 'A')], stashDrop });
    expect(await store.getState().stashDrop('2'.repeat(40))).toBe(false);
    expect(stashDrop).not.toHaveBeenCalled();
    expect(store.getState().actionError).toBeTruthy();
  });
});

describe('범위 diff', () => {
  it('무관한 상태 이벤트가 와도 닫히지 않는다', async () => {
    const { store } = setup({
      compareFileDiffDocument: async () => documentOf(),
    });
    store.setState({
      range: { from: 0, to: 1, newer: 'b', older: 'c', base: 'd', files: [], loading: false },
    });
    await store.getState().openRangeFile('r.ts');
    const s = store.getState();
    s.applyEvent({
      ...statusEvent(s, []),
      status: {
        ...s.status,
        entries: [
          {
            path: 'other.txt',
            index: 'unmodified',
            worktree: 'modified',
            conflict: false,
          } as unknown as SessionState['status']['entries'][number],
        ],
      },
    });
    expect(store.getState().selectedFile?.path).toBe('r.ts');
    // W20: 옛 가운데 화면 'diff' 단언 → diff 슬롯이 범위 diff 로 남아 있다 (보이는지는 워크스페이스가 정한다)
    expect(store.getState().selectedFile?.range?.label).toBeTruthy();
  });
});

describe('그래프 검색 응답 순서', () => {
  /** 호출마다 직접 끝낼 수 있는 검색 */
  function deferredSearch() {
    const pending: ((rows: number[]) => void)[] = [];
    const searchCommits = vi.fn(
      () =>
        new Promise<{ rows: number[]; total: number; truncated: boolean }>((resolve) => {
          pending.push((rows) => resolve({ rows, total: rows.length, truncated: false }));
        }),
    );
    return { pending, searchCommits };
  }

  it('늦게 온 옛 질의 응답이 새 결과를 덮지 않는다', async () => {
    const { pending, searchCommits } = deferredSearch();
    const { store } = setup({ searchCommits });
    const first = store.getState().runSearch('a');
    const second = store.getState().runSearch('ab');
    pending[1]?.([2]);
    await second;
    pending[0]?.([1]);
    await first;
    expect(store.getState().search.query).toBe('ab');
    expect(store.getState().search.rows).toEqual([2]);
  });

  it('닫은 뒤 도착한 응답이 검색을 다시 열지 않는다', async () => {
    const { pending, searchCommits } = deferredSearch();
    const { store } = setup({ searchCommits });
    store.getState().setSearchOpen(true);
    const run = store.getState().runSearch('abc');
    store.getState().setSearchOpen(false);
    pending[0]?.([5]);
    await run;
    expect(store.getState().search.open).toBe(false);
    expect(store.getState().scrollToRow).toBeNull();
  });
});

describe('그래프 질의 조정 이벤트', () => {
  it('코어가 좁힌 질의로 바꾸고 빠진 ref 를 알린다', () => {
    const { store } = setup();
    const query = { ...store.getState().graphQuery, revs: { kind: 'all' as const } };
    store.setState({ graphQuery: { ...query, revs: { kind: 'solo', name: 'gone' } } });
    store
      .getState()
      .applyEvent({ type: 'graphQueryAdjusted', session: 1, query, dropped: ['gone'] });
    expect(store.getState().graphQuery).toEqual(query);
    expect(notes.map((n) => `${n.title} ${n.message ?? ''}`).join()).toContain('gone');
  });
});

describe('undo·redo', () => {
  it('건너뛴 ref 를 알린다', async () => {
    const outcome = {
      entry: { id: 1, label: 'reset', refs: [], time: 0 },
      skipped: ['refs/heads/x'],
    } as unknown as Awaited<ReturnType<IpcClient['undo']>>;
    const { store } = setup({ undo: async () => outcome, redo: async () => outcome });
    await store.getState().undo();
    expect(notes.map((n) => n.message ?? n.title).join()).toContain('refs/heads/x');
    notes.length = 0;
    await store.getState().redo();
    expect(notes.map((n) => n.message ?? n.title).join()).toContain('refs/heads/x');
  });
});

describe('push 힌트는 처음 고른 대상을 보존한다', () => {
  const rejected = (hint: { kind: string }) => ({
    kind: 'gitFailed',
    args: ['push'],
    status: 1,
    stderr: 'rejected',
    hint,
  });

  it('nonFastForward·staleInfo 에 spec 이 들어 있다', async () => {
    const push = vi.fn(async (_s: number, spec: PushSpec) => {
      throw rejected({ kind: spec.forceWithLease ? 'staleInfo' : 'nonFastForward' });
    });
    const { store } = setup({ push });
    expect(await store.getState().push({ remote: 'fork' })).toBe(false);
    const hint = store.getState().pendingHint;
    expect(hint?.kind).toBe('nonFastForward');
    expect(hint && 'spec' in hint ? hint.spec?.remote : null).toBe('fork');
    await store.getState().push({ remote: 'fork', forceWithLease: true });
    const stale = store.getState().pendingHint;
    expect(stale?.kind).toBe('staleInfo');
    expect(stale && 'spec' in stale ? stale.spec?.forceWithLease : null).toBe(true);
  });

  it('갈라진 이력 안내(push·pull 거부)에만 로컬 병합 커밋 수를 채운다. 없거나 읽지 못하면 그대로다', async () => {
    const counts = [2, 0, new Error('x')];
    const localMergeCommits = vi.fn(async () => {
      const next = counts.shift();
      if (typeof next === 'number') return next;
      throw next;
    });
    const { store } = setup({
      localMergeCommits,
      push: async (_s, spec) => {
        throw rejected({ kind: spec.forceWithLease ? 'staleInfo' : 'nonFastForward' });
      },
      pull: async () => {
        throw rejected({ kind: 'divergentBranches' });
      },
    });
    await store.getState().push({ remote: 'fork' });
    await flush();
    expect(store.getState().pendingHint).toMatchObject({
      kind: 'nonFastForward',
      spec: { remote: 'fork' },
      mergeCommits: 2,
    });
    for (const _ of ['없음', '읽기 실패']) {
      store.getState().dismissHint();
      await store.getState().pull();
      await flush();
      expect(store.getState().pendingHint).toEqual({ kind: 'pullDiverged' });
    }
    store.getState().dismissHint();
    await store.getState().push({ remote: 'fork', forceWithLease: true });
    await flush();
    expect(store.getState().pendingHint).not.toHaveProperty('mergeCommits');
    expect(localMergeCommits).toHaveBeenCalledTimes(3);
  });

  it('갈라진 pull 의 안내에도 채우고, 그사이 닫았거나 다른 안내로 바뀌었으면 되살리거나 덮지 않는다', async () => {
    let answer: (n: number) => void = () => {};
    const { store } = setup({
      localMergeCommits: () =>
        new Promise<number>((resolve) => {
          answer = resolve;
        }),
      pull: async () => {
        throw rejected({ kind: 'divergentBranches' });
      },
    });
    const pulled = async () => {
      await store.getState().pull();
      return store.getState();
    };
    await pulled();
    answer(1);
    await flush();
    expect(store.getState().pendingHint).toEqual({ kind: 'pullDiverged', mergeCommits: 1 });

    (await pulled()).dismissHint();
    answer(1);
    await flush();
    expect(store.getState().pendingHint).toBeNull();

    await pulled();
    store.setState({ pendingHint: { kind: 'indexLock' } });
    answer(1);
    await flush();
    expect(store.getState().pendingHint).toEqual({ kind: 'indexLock' });
  });

  it('submoduleUnpushed 도 강제 여부까지 spec 을 보존한다', async () => {
    const { store } = setup({
      submoduleUnpushed: async () => [{ path: 'sub', count: 1 }] as never,
    });
    store.setState({ submodules: [{ path: 'sub' }] as never });
    await store.getState().push({ remote: 'fork', forceWithLease: true });
    const hint = store.getState().pendingHint;
    expect(hint?.kind).toBe('submoduleUnpushed');
    expect(hint && 'spec' in hint ? hint.spec : null).toMatchObject({
      remote: 'fork',
      forceWithLease: true,
    });
  });

  it('pushUpstreamMismatch 를 대화상자로 보낸다', async () => {
    const push = vi.fn(async () => {
      throw { kind: 'pushUpstreamMismatch', local: 'a', remote: 'origin', upstream: 'b' };
    });
    const { store } = setup({ push });
    await store.getState().push({ remote: 'origin' });
    expect(store.getState().pendingHint).toMatchObject({
      kind: 'pushUpstreamMismatch',
      local: 'a',
      remote: 'origin',
      upstream: 'b',
      spec: { remote: 'origin' },
    });
    expect(store.getState().actionError).toBeNull();
  });

  it('pull 은 성공 여부를 돌려준다', async () => {
    const ok = setup();
    expect(await ok.store.getState().pull()).toBe(true);
    const bad = setup({
      pull: async () => {
        throw { kind: 'internal', message: 'x' };
      },
    });
    expect(await bad.store.getState().pull()).toBe(false);
  });
});

describe('pull 의 결과와 알림 (RM-03)', () => {
  const failed = (kind: string | null, stderr = 'boom') => ({
    kind: 'gitFailed',
    args: ['pull'],
    status: 1,
    stderr,
    hint: kind === null ? null : { kind },
  });

  /** op 시작·끝 이벤트를 보낸다 */
  const events = (store: ReturnType<typeof setup>['store'], kind = 'pull') => ({
    start: () =>
      store
        .getState()
        .applyEvent({ type: 'operationStarted', session: 1, opId: 7, kind, label: kind }),
    finish: (ok: boolean, cancelled = false) =>
      store.getState().applyEvent({
        type: 'operationFinished',
        session: 1,
        opId: 7,
        ok,
        cancelled,
        message: ok ? '' : 'boom',
        lockLeft: false,
      }),
  });

  /** 응답이 `respond` 인 pull. 끝 이벤트는 응답 앞이나 뒤에 온다 */
  async function pullWith(
    order: 'before' | 'after',
    respond: () => Promise<PullOutcome>,
    ev: { ok: boolean; cancelled?: boolean },
  ) {
    const made = setup({
      pull: async () => {
        const e = events(made.store);
        e.start();
        if (order === 'before') {
          e.finish(ev.ok, ev.cancelled);
        }
        return await respond();
      },
    });
    const ok = await made.store.getState().pull();
    if (order === 'after') {
      events(made.store).finish(ev.ok, ev.cancelled);
    }
    return { store: made.store, ok };
  }

  /** 거부된 응답 */
  const reject = (e: unknown) => async (): Promise<PullOutcome> => {
    throw e;
  };

  for (const order of ['before', 'after'] as const) {
    const when = order === 'before' ? '앞' : '뒤';

    it(`실패는 한 번만 알린다 (끝 이벤트가 응답 ${when})`, async () => {
      const { store, ok } = await pullWith(order, reject(failed('authFailed')), { ok: false });
      expect(ok).toBe(false);
      expect(notes).toEqual([
        expect.objectContaining({
          kind: 'error',
          title: S.notify.opFailed('pull'),
          message: 'boom',
          os: true,
        }),
      ]);
      expect(store.getState().actionError).not.toBeNull();
      expect(store.getState().pendingHint).toBeNull();
    });

    it(`갈라져 거부되면 대화상자만 뜬다 (끝 이벤트가 응답 ${when})`, async () => {
      const { store, ok } = await pullWith(order, reject(failed('divergentBranches')), {
        ok: false,
      });
      expect(ok).toBe(false);
      expect(store.getState().pendingHint).toEqual({ kind: 'pullDiverged' });
      expect(store.getState().actionError).toBeNull();
      expect(notes).toEqual([]);
    });

    it(`합치다 충돌하면 병합·리베이스처럼 결과만 남긴다 (끝 이벤트가 응답 ${when})`, async () => {
      const { store, ok } = await pullWith(order, async () => 'conflicts', { ok: false });
      expect(ok).toBe(false);
      expect(store.getState().lastOutcome).toBe('conflicts');
      expect(store.getState().actionError).toBeNull();
      expect(notes).toEqual([]);
    });

    it(`사용자가 취소하면 알리지 않는다 (끝 이벤트가 응답 ${when})`, async () => {
      const { ok } = await pullWith(order, reject({ kind: 'cancelled' }), {
        ok: false,
        cancelled: true,
      });
      expect(ok).toBe(false);
      expect(notes).toEqual([]);
    });

    it(`되돌리다 충돌하면 원본이 스태시에 있다고 알린다 (끝 이벤트가 응답 ${when})`, async () => {
      const { store, ok } = await pullWith(order, async () => 'restoreConflicts', { ok: true });
      expect(ok).toBe(false);
      expect(notes.map((n) => [n.title, n.message])).toEqual([
        [S.dialog.pullRestoreConflicts, S.dialog.pullRestoreConflictsMessage(false)],
      ]);
      expect(store.getState().actionError).toBeNull();
    });
  }

  it('다른 대화상자(업스트림 없음)로 이어진 실패도 토스트를 겹치지 않는다', async () => {
    const { store } = await pullWith('before', reject(failed('noUpstream')), { ok: false });
    expect(store.getState().pendingHint).toEqual({ kind: 'noUpstream' });
    expect(notes).toEqual([]);
  });

  it('오래 걸린 성공은 그대로 알리고, push·fetch 의 실패 알림도 그대로다', () => {
    const { store } = setup();
    const e = events(store);
    e.start();
    const op = store.getState().operations[7];
    store.setState({
      operations: { 7: { ...(op as NonNullable<typeof op>), startedAt: Date.now() - 60_000 } },
    });
    e.finish(true);
    expect(notes.map((n) => n.title)).toEqual([S.notify.opDone('pull')]);
    for (const kind of ['push', 'fetch']) {
      notes.length = 0;
      const other = events(store, kind);
      other.start();
      other.finish(false);
      expect(notes.map((n) => n.title)).toEqual([S.notify.opFailed(kind)]);
    }
  });

  it('ff-only 는 갈라지면 묻고, 방식을 정한 pull 은 거부돼도 다시 묻지 않는다', async () => {
    const { store } = setup({ pull: reject(failed('divergentBranches')) });
    store.getState().setPullMode('ffOnly');
    await store.getState().pull();
    expect(store.getState().pendingHint).toEqual({ kind: 'pullDiverged' });
    store.getState().dismissHint();

    for (const run of [
      () => store.getState().pull({ mode: 'merge' }),
      () => {
        store.getState().setPullMode('merge');
        return store.getState().pull();
      },
    ]) {
      notes.length = 0;
      expect(await run()).toBe(false);
      expect(store.getState().pendingHint).toBeNull();
      expect(store.getState().actionError).toContain('boom');
      expect(notes.map((n) => n.title)).toEqual([S.notify.opFailed('pull')]);
    }
  });
});

describe('push 거부 뒤 합치고 이어서 push (RM-04)', () => {
  const spec: PushSpec = {
    remote: 'origin',
    setUpstream: false,
    tags: true,
    forceWithLease: false,
    confirmUpstreamMismatch: true,
    rememberUpstreamMismatch: false,
  };

  /** pull 응답을 정해 이어 push 를 돌린다 */
  async function run(respond: (store: ReturnType<typeof setup>['store']) => Promise<PullOutcome>) {
    const push = vi.fn(async () => {});
    const pull = vi.fn(async () => respond(made.store));
    const made = setup({ pull, push, submoduleUnpushed: vi.fn(async () => []) });
    made.store.setState({ submodules: [{ path: 'sub' }] as never });
    await made.store.getState().pullThenPush(spec, 'rebase');
    return { ...made, pull, push };
  }

  it('깨끗이 합쳤으면 거부된 push 를 그대로 다시 보낸다 (서브모듈은 다시 묻지 않는다)', async () => {
    const { pull, push, client, store } = await run(async () => 'clean');
    expect(pull).toHaveBeenCalledWith(1, 'rebase', true);
    expect(push).toHaveBeenCalledWith(1, spec);
    expect(client.submoduleUnpushed).not.toHaveBeenCalled();
    expect(store.getState().actionError).toBeNull();
    expect(notes).toEqual([]);
  });

  it('합치다 충돌하면 push 하지 않고 알린다', async () => {
    const { push, store } = await run(async () => 'conflicts');
    expect(push).not.toHaveBeenCalled();
    expect(store.getState().lastOutcome).toBe('conflicts');
    expect(notes.map((n) => n.title)).toEqual([S.dialog.pullConflictsNotPushed]);
  });

  it('되돌리다 충돌해도 push 하지 않고, 원본이 스태시에 있다고 알린다', async () => {
    const { push } = await run(async () => 'restoreConflicts');
    expect(push).not.toHaveBeenCalled();
    expect(notes.map((n) => [n.title, n.message])).toEqual([
      [S.dialog.pullRestoreConflicts, S.dialog.pullRestoreConflictsMessage(true)],
    ]);
  });

  it('실패·취소면 push 하지 않는다. 거부돼도 갈라진 pull 을 다시 묻지 않는다', async () => {
    const { push, store } = await run(async () => {
      throw {
        kind: 'gitFailed',
        args: ['pull'],
        status: 128,
        stderr: 'fatal: Not possible to fast-forward, aborting.',
        hint: { kind: 'divergentBranches' },
      };
    });
    expect(push).not.toHaveBeenCalled();
    expect(store.getState().pendingHint).toBeNull();
    expect(store.getState().actionError).toContain('Not possible to fast-forward');
    expect(notes.map((n) => n.title)).toEqual([S.notify.opFailed('pull')]);

    notes.length = 0;
    const cancelled = await run(async () => {
      throw { kind: 'cancelled' };
    });
    expect(cancelled.push).not.toHaveBeenCalled();
    expect(notes).toEqual([]);
  });

  it('도는 동안 branch 가 바뀌었으면 push 하지 않고 알린다', async () => {
    const { push } = await run(async (store) => {
      const refs = store.getState().refs;
      store.setState({
        refs: { ...refs, head: { state: 'attached', branch: 'other', oid: HEAD } },
      });
      return 'clean';
    });
    expect(push).not.toHaveBeenCalled();
    expect(notes.map((n) => n.title)).toEqual([S.dialog.pullBranchChanged]);
  });
});

describe('충돌 마커 확인', () => {
  const markers = { kind: 'conflictMarkers', files: ['m.txt'] };

  it('commit 이 마커로 거부되면 "그래도 커밋" 으로 다시 보낼 수 있다', async () => {
    const commit = vi.fn(async (_s: number, spec: { allowConflictMarkers: boolean }) => {
      if (!spec.allowConflictMarkers) {
        throw markers;
      }
      return HEAD;
    });
    const { store } = setup({ commit: commit as unknown as IpcClient['commit'] });
    store.getState().setCommitMessage('msg');
    expect(await store.getState().commit()).toBe(false);
    const hint = store.getState().pendingHint;
    expect(hint).toMatchObject({ kind: 'conflictMarkers', files: ['m.txt'] });
    expect(store.getState().commitError).toBeNull();
    expect(await store.getState().commit({ allowConflictMarkers: true })).toBe(true);
    expect(commit.mock.lastCall?.[1].allowConflictMarkers).toBe(true);
  });

  it('continue·저장도 허용 플래그를 코어까지 넘긴다', async () => {
    const opContinue = vi.fn(async (_s: number, allow: boolean) => {
      if (!allow) {
        throw markers;
      }
      return 'clean' as const;
    });
    const resolveFile = vi.fn(async (_s: number, _p: string, _c: string, allow: boolean) => {
      if (!allow) {
        throw markers;
      }
    });
    const { store } = setup({
      opContinue,
      resolveFile,
      syntaxCompare: async () => null as never,
    });
    await store.getState().opContinue();
    expect(store.getState().pendingHint).toMatchObject({
      kind: 'conflictMarkers',
      retry: { kind: 'opContinue' },
    });
    store.getState().dismissHint();
    await store.getState().opContinue(true);
    expect(opContinue).toHaveBeenLastCalledWith(1, true);

    store.setState({ conflict: { path: 'm.txt', payload: {} as never } });
    expect(await store.getState().saveConflict('body')).toBe(false);
    expect(store.getState().pendingHint).toMatchObject({
      kind: 'conflictMarkers',
      retry: { kind: 'saveConflict', content: 'body' },
    });
    store.getState().dismissHint();
    expect(await store.getState().saveConflict('body', { allowConflictMarkers: true })).toBe(true);
    expect(resolveFile).toHaveBeenLastCalledWith(1, 'm.txt', 'body', true);
  });

  it('구문 오류 힌트를 거쳐도 마커 허용이 유지된다', async () => {
    const { store } = setup({
      syntaxCompare: async () => ({ newErrors: true, resultErrors: 1 }) as never,
    });
    store.setState({ conflict: { path: 'm.txt', payload: {} as never } });
    await store.getState().saveConflict('body', { allowConflictMarkers: true });
    expect(store.getState().pendingHint).toMatchObject({
      kind: 'syntaxErrors',
      allowConflictMarkers: true,
    });
  });
});

describe('충돌 초안', () => {
  const draft = { text: 'mine', ranges: [], key: 'k' };

  it('화면을 떠나도 남고, 다시 충돌을 열어도 남는다', async () => {
    const { store } = setup({ conflictFile: async () => ({ labels: {} }) as never });
    store.setState({ conflict: { path: 'a.txt', payload: {} as never } });
    store.getState().setConflictDraft('a.txt', draft);
    store.getState().closeConflict();
    expect(store.getState().conflictDrafts['a.txt']).toEqual(draft);
    await store.getState().openConflict('a.txt');
    expect(store.getState().conflictDrafts['a.txt']).toEqual(draft);
    store.getState().setConflictDraft('a.txt', null);
    expect(store.getState().conflictDrafts['a.txt']).toBeUndefined();
  });

  it('밖에서 해결되어 사라지면 초안을 버리고 알린다', () => {
    const { store } = setup();
    store.setState({ conflict: { path: 'a.txt', payload: {} as never } });
    store.getState().setConflictDraft('a.txt', draft);
    store.getState().applyEvent(statusEvent(store.getState(), []));
    // 충돌 슬롯이 빈다 (옛 화면은 이때 그래프로 갔다 — 저장소 탭은 문서가 사라져 그래프가 된다, W20)
    expect(store.getState().conflict).toBeNull();
    expect(store.getState().conflictDrafts).toEqual({});
    expect(notes.length).toBe(1);
  });

  it('직접 저장해서 사라진 경우에는 알리지 않는다', async () => {
    let finish: () => void = () => {};
    const { store } = setup({
      syntaxCompare: async () => null as never,
      resolveFile: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    store.setState({ conflict: { path: 'a.txt', payload: {} as never } });
    store.getState().setConflictDraft('a.txt', draft);
    const saving = store.getState().saveConflict('body');
    await flush();
    store.getState().applyEvent(statusEvent(store.getState(), []));
    finish();
    await saving;
    expect(store.getState().conflictDrafts).toEqual({});
    expect(notes).toEqual([]);
  });

  it('저장이 실패하면 초안을 지우지 않는다', async () => {
    const { store } = setup({
      syntaxCompare: async () => null as never,
      resolveFile: async () => {
        throw { kind: 'internal', message: 'x' };
      },
    });
    store.setState({ conflict: { path: 'a.txt', payload: {} as never } });
    store.getState().setConflictDraft('a.txt', draft);
    expect(await store.getState().saveConflict('body')).toBe(false);
    expect(store.getState().conflictDrafts['a.txt']).toEqual(draft);
  });
});

describe('커밋 메시지 읽기', () => {
  it('전체 메시지를 돌려주고, 실패하면 null 과 오류를 남긴다', async () => {
    const ok = setup({ commitMessage: async () => 'subject\n\nbody' });
    expect(await ok.store.getState().commitMessageOf(HEAD)).toBe('subject\n\nbody');
    const bad = setup({
      commitMessage: async () => {
        throw { kind: 'internal', message: '없음' };
      },
    });
    expect(await bad.store.getState().commitMessageOf(HEAD)).toBeNull();
    expect(bad.store.getState().actionError).toContain('없음');
  });
});

describe('폐기 백업', () => {
  const rec = { id: 3, relPath: 'a.txt', savedAt: 1, reason: 'discard' };

  it('목록을 열고 복구하면 코어에 넘기고 알린다', async () => {
    const restoreBackup = vi.fn(async () => {});
    const { store } = setup({ listBackups: async () => [rec], restoreBackup });
    await store.getState().openFileBackups();
    expect(store.getState().fileBackups).toEqual([rec]);
    expect(await store.getState().restoreFileBackup(3)).toBe(true);
    expect(restoreBackup).toHaveBeenCalledWith(1, 3);
    expect(notes.length).toBe(1);
    store.getState().closeFileBackups();
    expect(store.getState().fileBackups).toBeNull();
  });

  it('복구 실패는 오류로 남긴다', async () => {
    const { store } = setup({
      restoreBackup: async () => {
        throw { kind: 'internal', message: '다른 저장소의 백업입니다' };
      },
    });
    expect(await store.getState().restoreFileBackup(3)).toBe(false);
    expect(store.getState().actionError).toContain('다른 저장소');
  });

  it('고른 것·기준 시각보다 오래된 것을 지우면 코어에 넘기고, 목록을 다시 읽고, 지운 수를 알린다 (#26)', async () => {
    let list = [rec, { ...rec, id: 4, relPath: 'b.txt', savedAt: 5 }];
    const deleteFileBackups = vi.fn(async (_s: number, ids: number[]) => {
      list = list.filter((b) => !ids.includes(b.id));
      return ids.length;
    });
    const deleteFileBackupsBefore = vi.fn(async (_s: number, before: number) => {
      const n = list.filter((b) => b.savedAt < before).length;
      list = list.filter((b) => b.savedAt >= before);
      return n;
    });
    const { store } = setup({
      listBackups: async () => list,
      deleteFileBackups,
      deleteFileBackupsBefore,
    });
    await store.getState().openFileBackups();
    expect(await store.getState().deleteFileBackups({ ids: [3] })).toBe(true);
    expect(deleteFileBackups).toHaveBeenCalledWith(1, [3]);
    expect(store.getState().fileBackups?.map((b) => b.id)).toEqual([4]);
    expect(notes.at(-1)?.title).toBe(S.safety.fileBackupsDeleted(1));
    expect(await store.getState().deleteFileBackups({ beforeMs: 10 })).toBe(true);
    expect(deleteFileBackupsBefore).toHaveBeenCalledWith(1, 10);
    expect(store.getState().fileBackups).toEqual([]);
    // 실패하면 오류로 남기고 알리지 않는다
    const failing = setup({
      deleteFileBackups: async () => {
        throw { kind: 'internal', message: '다른 저장소의 백업입니다' };
      },
    });
    const before = notes.length;
    expect(await failing.store.getState().deleteFileBackups({ ids: [9] })).toBe(false);
    expect(failing.store.getState().actionError).toContain('다른 저장소');
    expect(notes.length).toBe(before);
  });
});

describe('WIP 선택과 범위', () => {
  const range = { from: 0, to: 1, newer: 'b', older: 'c', base: 'd', files: [], loading: false };

  it('범위 선택을 지운다', () => {
    const { store } = setup();
    store.setState({ selectedCommit: 'b', range });
    store.getState().selectWip();
    expect(store.getState().range).toBeNull();
  });

  it('열려 있던 범위 diff 도 함께 닫는다', () => {
    const { store } = setup();
    store.setState({
      range,
      selectedFile: {
        path: 'r.ts',
        staged: false,
        commit: null,
        range: { base: 'd', newer: 'b', label: 'c..b' },
      },
      diff: {} as never,
    });
    store.getState().selectWip();
    // 옛 가운데 화면 'graph' 단언 → diff 슬롯이 빈다 (W20)
    expect(store.getState().selectedFile).toBeNull();
    expect(store.getState().diff).toBeNull();
  });

  it('작업 트리 파일 diff 는 건드리지 않는다', () => {
    const { store } = setup();
    const target = { path: 'w.ts', staged: false, commit: null };
    store.setState({ selectedFile: target });
    store.getState().selectWip();
    // 옛 가운데 화면 'diff' 단언 → diff 슬롯이 그 파일 그대로다 (W20)
    expect(store.getState().selectedFile).toBe(target);
  });

  it('범위 계산 중에 WIP 를 고르면 범위가 뒤늦게 살아나지 않는다', async () => {
    let answer: (row: number | null) => void = () => {};
    const { store } = setup({
      findRow: () => new Promise<number | null>((resolve) => (answer = resolve)),
    });
    store.setState({ selectedCommit: 'a'.repeat(40), wipSelected: false });
    const pending = store.getState().selectRange({ oid: 'b'.repeat(40), row: 5 } as never);
    store.getState().selectWip();
    answer(1);
    await pending;
    await flush();
    expect(store.getState().range).toBeNull();
  });
});

describe('범위의 기준 커밋 클릭', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const C = 'c'.repeat(40);
  const range = { from: 0, to: 1, newer: A, older: B, base: 'd', files: [], loading: false };
  const rangeDiff = {
    path: 'r.ts',
    staged: false,
    commit: null,
    range: { base: 'd', newer: A, label: 'b..a' },
  };

  it('범위를 지우고 단일 커밋 선택으로 돌아온다 (상세는 다시 읽지 않는다)', () => {
    const commitDetail = vi.fn(async () => ({}) as never);
    const { store } = setup({ commitDetail });
    const detail = { oid: A } as never;
    store.setState({ selectedCommit: A, wipSelected: false, detail, range });
    store.getState().selectCommit(A);
    expect(store.getState().range).toBeNull();
    expect(store.getState().selectedCommit).toBe(A);
    expect(store.getState().detail).toBe(detail);
    expect(commitDetail).not.toHaveBeenCalled();
  });

  it('열려 있던 범위 diff 도 함께 닫는다', () => {
    const { store } = setup();
    store.setState({
      selectedCommit: A,
      range,
      selectedFile: rangeDiff,
      diff: {} as never,
    });
    store.getState().selectCommit(A);
    // 옛 가운데 화면 'graph' 단언 → diff 슬롯이 빈다 (W20)
    expect(store.getState().selectedFile).toBeNull();
    expect(store.getState().diff).toBeNull();
  });

  it('다른 커밋을 골라도 범위 diff 가 남지 않는다', () => {
    const { store } = setup({ commitDetail: async () => ({}) as never });
    store.setState({ selectedCommit: A, range, selectedFile: rangeDiff });
    store.getState().selectCommit(B);
    expect(store.getState().range).toBeNull();
    expect(store.getState().selectedFile).toBeNull();
  });

  it('범위와 무관한 파일 diff 는 건드리지 않는다', () => {
    const { store } = setup({ commitDetail: async () => ({}) as never });
    const target = { path: 'w.ts', staged: false, commit: null };
    store.setState({ selectedCommit: A, range, selectedFile: target });
    store.getState().selectCommit(A);
    expect(store.getState().range).toBeNull();
    // 옛 `toEqual(target)` + 가운데 화면 'diff' 단언 → diff 슬롯이 같은 객체 그대로다 (W20)
    expect(store.getState().selectedFile).toBe(target);
  });

  it('범위가 없으면 같은 커밋을 다시 클릭해도 아무 일도 없다', () => {
    const commitDetail = vi.fn(async () => ({}) as never);
    const { store } = setup({ commitDetail });
    const target = { path: 'w.ts', staged: false, commit: A };
    store.setState({ selectedCommit: A, selectedFile: target });
    store.getState().selectCommit(A);
    expect(store.getState().selectedFile).toEqual(target);
    expect(commitDetail).not.toHaveBeenCalled();
  });

  /** 행 번호 조회를 직접 끝낼 수 있는 클라이언트 */
  function deferredRows() {
    const pending: ((row: number | null) => void)[] = [];
    const findRow = () => new Promise<number | null>((resolve) => pending.push(resolve));
    return { pending, findRow };
  }

  it('범위 계산 중에 기준 커밋을 클릭하면 범위가 뒤늦게 살아나지 않는다', async () => {
    const { pending, findRow } = deferredRows();
    const { store } = setup({ findRow });
    store.setState({ selectedCommit: A, wipSelected: false });
    const running = store.getState().selectRange({ oid: B, row: 5 } as never);
    store.getState().selectCommit(A);
    pending[0]?.(1);
    await running;
    await flush();
    expect(store.getState().range).toBeNull();
  });

  it('연달아 범위를 고르면 늦게 온 앞 요청이 뒤 범위를 덮지 않는다', async () => {
    const { pending, findRow } = deferredRows();
    const rangeFiles = vi.fn(async () => ({ base: 'd', files: [] }));
    const { store } = setup({ findRow, rangeFiles });
    store.setState({ selectedCommit: A, wipSelected: false });
    const first = store.getState().selectRange({ oid: B, row: 5 } as never);
    const second = store.getState().selectRange({ oid: C, row: 9 } as never);
    pending[1]?.(1);
    await second;
    pending[0]?.(1);
    await first;
    expect(store.getState().range?.older).toBe(C);
    expect(rangeFiles).toHaveBeenCalledTimes(1);
  });
});

describe('재로드 뒤 검색 재실행', () => {
  const reloaded = {
    type: 'graphReloaded' as const,
    session: 1,
    generation: 2,
    rows: 10,
    laneCount: 1,
  };
  const found = (rows: number[]) => ({ rows, total: rows.length, truncated: false });
  const text = {
    open: true,
    query: 'x',
    rows: [3, 7],
    total: 2,
    truncated: false,
    cursor: 1,
    advanced: null,
  };
  const advanced = {
    text: null,
    author: 'me',
    path: null,
    pickaxe: null,
    pickaxeRegex: false,
    since: null,
    until: null,
  };

  it('결과는 새로 받되 보던 위치로 스크롤하지 않고 현재 결과 번호를 유지한다', async () => {
    const { store } = setup({ searchCommits: async () => found([4, 8]) });
    store.setState({ search: text });
    store.getState().applyEvent(reloaded);
    await flush();
    expect(store.getState().search.rows).toEqual([4, 8]);
    expect(store.getState().search.cursor).toBe(1);
    expect(store.getState().scrollToRow).toBeNull();
  });

  it('고급 검색도 스크롤하지 않고 조건을 유지한다', async () => {
    const { store } = setup({ searchAdvanced: async () => found([4, 8]) });
    store.setState({ search: { ...text, advanced } });
    store.getState().applyEvent(reloaded);
    await flush();
    expect(store.getState().search.rows).toEqual([4, 8]);
    expect(store.getState().search.advanced).toEqual(advanced);
    expect(store.getState().search.cursor).toBe(1);
    expect(store.getState().scrollToRow).toBeNull();
  });

  it('결과가 줄면 번호를 마지막 결과로 맞춘다', async () => {
    const { store } = setup({ searchCommits: async () => found([4]) });
    store.setState({ search: { ...text, cursor: 5 } });
    store.getState().applyEvent(reloaded);
    await flush();
    expect(store.getState().search.cursor).toBe(0);
  });

  it('재실행 뒤 다음 결과 이동은 이어지고 스크롤한다', async () => {
    const { store } = setup({ searchCommits: async () => found([2, 4, 8]) });
    store.setState({ search: text });
    store.getState().applyEvent(reloaded);
    await flush();
    store.getState().searchStep(1);
    expect(store.getState().search.cursor).toBe(2);
    expect(store.getState().scrollToRow).toBe(8);
  });

  it('사용자가 직접 한 검색은 첫 결과로 스크롤한다', async () => {
    const { store } = setup({
      searchCommits: async () => found([4, 8]),
      searchAdvanced: async () => found([6]),
    });
    await store.getState().runSearch('x');
    expect(store.getState().scrollToRow).toBe(4);
    store.getState().consumeScroll();
    await store.getState().runAdvancedSearch(advanced);
    expect(store.getState().scrollToRow).toBe(6);
  });

  it('사용자 검색이 도는 중에 재로드가 오면 그 검색을 다시 돌리고 스크롤도 유지한다', async () => {
    const queries: string[] = [];
    const pending: (() => void)[] = [];
    const searchCommits = vi.fn(
      (_s: number, query: string) =>
        new Promise<ReturnType<typeof found>>((resolve) => {
          queries.push(query);
          pending.push(() => resolve(found([query === 'new' ? 5 : 1])));
        }),
    );
    const { store } = setup({ searchCommits });
    store.setState({ search: { ...text, query: 'old' } });
    void store.getState().runSearch('new');
    store.getState().applyEvent(reloaded);
    for (const finish of pending) {
      finish();
    }
    await flush();
    expect(queries).toEqual(['new', 'new']);
    expect(store.getState().search.query).toBe('new');
    expect(store.getState().scrollToRow).toBe(5);
  });

  it('재실행 응답이 오기 전에 사용자가 새로 검색하면 사용자 결과가 남는다', async () => {
    const pending: ((rows: number[]) => void)[] = [];
    const searchCommits = vi.fn(
      () =>
        new Promise<ReturnType<typeof found>>((resolve) => {
          pending.push((rows) => resolve(found(rows)));
        }),
    );
    const { store } = setup({ searchCommits });
    store.setState({ search: text });
    store.getState().applyEvent(reloaded);
    const user = store.getState().runSearch('y');
    pending[1]?.([9]);
    await user;
    pending[0]?.([1]);
    await flush();
    expect(store.getState().search.query).toBe('y');
    expect(store.getState().search.rows).toEqual([9]);
    expect(store.getState().scrollToRow).toBe(9);
  });

  it('검색을 닫으면 도는 중이던 사용자 검색을 재로드가 되살리지 않는다', async () => {
    const searchCommits = vi.fn(() => new Promise<ReturnType<typeof found>>(() => {}));
    const { store } = setup({ searchCommits });
    store.getState().setSearchOpen(true);
    void store.getState().runSearch('abc');
    store.getState().setSearchOpen(false);
    store.getState().applyEvent(reloaded);
    await flush();
    expect(searchCommits).toHaveBeenCalledTimes(1);
    expect(store.getState().search.open).toBe(false);
  });
});

it('스태시 파일 탐색은 목록 선택과 번호가 바뀌어도 원래 OID와 파일 목록을 유지한다', async () => {
  const files = ['a.txt', 'b.txt'].map((path) => ({
    path,
    oldPath: null,
    change: { kind: 'added' as const },
  }));
  const read = vi.fn(async () => documentOf());
  const { store } = setup({
    listStashes: async () => [stash(0, '1', 'original')],
    stashFiles: async () => files,
    stashFileDiffDocument: read,
  });
  const original = stash(0, '1', 'original');
  await store.getState().selectStash(original);
  await store.getState().openStashFile(original.info.oid, 'a.txt');
  const target = store.getState().selectedFile;
  expect(target?.origin?.kind).toBe('stash');
  if (!target) throw new Error('Expected stash target');
  await store.getState().selectStash(stash(0, '2', 'another'));
  await store.getState().openDiffTarget({ ...target, path: 'b.txt' });
  expect(read).toHaveBeenLastCalledWith(1, original.info.oid, 'b.txt', false, expect.anything());
  expect(store.getState().selectedFile?.origin?.files.map((file) => file.path)).toEqual([
    'a.txt',
    'b.txt',
  ]);
});

it('작업 트리 탐색 출처는 동일 저장소의 staged 또는 unstaged 영역만 포함한다', async () => {
  const { store } = setup({ workTreeDiffDocument: async () => documentOf() });
  const previous = store.getState().status;
  store.setState({
    status: {
      ...previous,
      entries: [
        { path: 'both.txt', index: 'modified', worktree: 'modified' },
        { path: 'stage-only.txt', index: 'modified', worktree: 'unmodified' },
        { path: 'work-only.txt', index: 'unmodified', worktree: 'modified' },
        { path: 'conflict.txt', index: 'unmerged', worktree: 'unmerged', conflict: 'bothModified' },
      ],
    },
  });
  await store.getState().openFile('both.txt', true);
  expect(store.getState().selectedFile?.origin?.files.map((file) => file.path)).toEqual([
    'both.txt',
    'stage-only.txt',
  ]);
  expect(store.getState().selectedFile?.origin).toMatchObject({
    repoPath: '/r',
    kind: 'worktree',
    staged: true,
  });
  await store.getState().openFile('both.txt', false);
  expect(store.getState().selectedFile?.origin?.files.map((file) => file.path)).toEqual([
    'both.txt',
    'work-only.txt',
  ]);
});
