// 저장소 탭 branch 더블클릭·Enter 의 최신 커밋 이동 (`focusGraphBranch`, 2026-11-30 사용자 요청): 그 branch 만 보이면서 로그를
// 맨 위로 올리고 최신 커밋을 고른다. 다시 읽기의 이벤트는 응답보다 먼저 오기도 하고, 이미 돌던 다시 읽기의 옛 데이터가 먼저
// 오기도 한다 — 순서가 어떻든 마지막에 그 커밋이 골라져야 하고, 사용자가 그 사이 다른 것을 했으면 건드리지 않아야 한다.

import {
  createNullClient,
  emptyRepoState,
  GraphRangeCache,
  type GraphRow,
  type IpcClient,
  IpcClientError,
  type RepoOpened,
} from '@mgit/ipc';
import { describe, expect, it, vi } from 'vitest';
import { createSessionStore, DEFAULT_GRAPH_QUERY } from '../store/session-store';

const HEAD = 'a'.repeat(40);
const TIP_X = 'b'.repeat(40);
const TIP_Y = 'c'.repeat(40);
const OTHER = 'd'.repeat(40);
const SOLO_X = { ...DEFAULT_GRAPH_QUERY, revs: { kind: 'solo' as const, name: 'x' } };
const SOLO_Y = { ...DEFAULT_GRAPH_QUERY, revs: { kind: 'solo' as const, name: 'y' } };
const tick = () => new Promise((r) => setTimeout(r, 0));

/** 미뤄 둔 약속 */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 첫 로드가 끝난 저장소 탭 스토어 하나. `shown` 은 지금 로그에 있는 커밋 (앞이 맨 위) */
function setup(overrides: Partial<IpcClient> = {}) {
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
  const log = { shown: [HEAD, OTHER] as string[] };
  const findRow = vi.fn<IpcClient['findRow']>(async (_s, oid) => {
    const at = log.shown.indexOf(oid);
    return at < 0 ? null : at;
  });
  const setQuery = vi.fn<IpcClient['setGraphQuery']>(async () => {});
  const client: IpcClient = {
    ...createNullClient(),
    findRow,
    setGraphQuery: setQuery,
    searchCommits: async () => ({ rows: [1], total: 1, truncated: false }),
    ...overrides,
  };
  const cache = new GraphRangeCache({ fetchWindow: () => Promise.reject(new Error('x')) });
  const store = createSessionStore(opened, client, cache);
  store.setState({ loadState: 'complete', generation: 1, totalRows: 2 });
  let generation = 1;
  /** 다시 읽힌 데이터가 왔다: 로그에 `shown` 이 있다 */
  const reloaded = (shown: string[]) => {
    log.shown = shown;
    generation += 1;
    store.getState().applyEvent({
      type: 'graphReloaded',
      session: 1,
      generation,
      rows: shown.length,
      laneCount: 1,
    });
  };
  const st = () => store.getState();
  /** 이동의 결과: [맨 위 따라가기, 고른 커밋] */
  const moved = () => [st().followTop, st().selectedCommit];
  return { store, st, findRow, setQuery, reloaded, moved, log };
}

describe('branch 더블클릭의 최신 커밋 이동 (저장소 탭, 다시 읽기와의 순서)', () => {
  it('응답 뒤 데이터가 오면 맨 위를 따라가고 최신 커밋을 고른다. 그 전에는 지금 로그를 움직이지 않는다', async () => {
    const { store, st, findRow, setQuery, reloaded, moved } = setup();
    await st().focusGraphBranch('x', TIP_X);
    await tick();
    expect(setQuery).toHaveBeenCalledTimes(1);
    expect(setQuery).toHaveBeenCalledWith(1, SOLO_X);
    expect(st().graphQuery).toEqual(SOLO_X);
    expect(moved()).toEqual([false, null]);
    expect(st().wipSelected).toBe(true);
    expect(findRow).not.toHaveBeenCalled();
    // 맨 위 따라가기는 새 데이터를 알리는 바로 그 변경에서 켠다 (새 세대인데 아직 꺼진 순간이 없다)
    const seen: boolean[] = [];
    const stop = store.subscribe((now, before) => {
      if (now.generation !== before.generation) {
        seen.push(now.followTop);
      }
    });
    reloaded([TIP_X, OTHER]);
    stop();
    expect(seen).toEqual([true]);
    await tick();
    expect(moved()).toEqual([true, TIP_X]);
    expect(st().wipSelected).toBe(false);
    // 행 이동(`scrollToRow`)은 쓰지 않는다 — 맨 위 따라가기를 이긴다
    expect(st().scrollToRow).toBeNull();
  });

  it('옛 범위의 데이터가 먼저 오면 다음 데이터까지 기다린다', async () => {
    const { st, reloaded, moved } = setup();
    await st().focusGraphBranch('x', TIP_X);
    reloaded([HEAD, OTHER]);
    await tick();
    expect(moved()).toEqual([true, null]);
    reloaded([TIP_X, OTHER]);
    await tick();
    expect(moved()).toEqual([true, TIP_X]);
  });

  it('데이터가 응답보다 먼저 와도 같다 (요청을 보내는 도중에 와도)', async () => {
    const answer = deferred<void>();
    const { st, reloaded, moved } = setup({ setGraphQuery: () => answer.promise });
    const done = st().focusGraphBranch('x', TIP_X);
    reloaded([TIP_X, OTHER]);
    await tick();
    expect(moved()).toEqual([true, TIP_X]);
    answer.resolve();
    await done;
    expect(moved()).toEqual([true, TIP_X]);

    // 요청 함수 안에서 곧바로 알리는 경우 (목 클라이언트)
    let emit = () => {};
    const sync = setup({
      setGraphQuery: async () => emit(),
    });
    emit = () => sync.reloaded([TIP_X]);
    await sync.st().focusGraphBranch('x', TIP_X);
    await tick();
    expect(sync.moved()).toEqual([true, TIP_X]);
  });

  it('이미 그 범위면 다시 읽지 않고 곧바로 이동한다. 범위가 걸리자마자(새 데이터 전) 다시 눌러도 이동한다', async () => {
    const { st, setQuery, reloaded, moved } = setup();
    await st().focusGraphBranch('x', TIP_X);
    // 응답은 왔지만 로그는 아직 옛 데이터다
    await st().focusGraphBranch('x', TIP_X);
    await tick();
    expect(setQuery).toHaveBeenCalledTimes(1);
    expect(st().selectedCommit).toBeNull();
    reloaded([TIP_X, OTHER]);
    await tick();
    expect(moved()).toEqual([true, TIP_X]);

    // 다른 행을 고르고 아래로 내려간 뒤 다시 더블클릭
    st().selectCommit(OTHER);
    st().endFollowTop();
    await st().focusGraphBranch('x', TIP_X);
    await tick();
    expect(setQuery).toHaveBeenCalledTimes(1);
    expect(moved()).toEqual([true, TIP_X]);
  });

  it('질의가 응답 전이면 지금 범위와 같아 보여도 다시 보낸다 (x 를 보다가 y, 곧바로 x)', async () => {
    const { st, setQuery, reloaded, moved } = setup();
    await st().focusGraphBranch('x', TIP_X);
    reloaded([TIP_X]);
    await tick();
    const answerY = deferred<void>();
    setQuery.mockImplementationOnce(() => answerY.promise);
    const toY = st().focusGraphBranch('y', TIP_Y);
    const toX = st().focusGraphBranch('x', TIP_X);
    expect(setQuery.mock.calls.map((call) => call[1].revs)).toEqual([
      SOLO_X.revs,
      SOLO_Y.revs,
      SOLO_X.revs,
    ]);
    answerY.resolve();
    await Promise.all([toY, toX]);
    reloaded([TIP_X]);
    await tick();
    expect(moved()).toEqual([true, TIP_X]);
  });

  it('다른 조건이 최신 커밋을 숨기면 맨 위로만 가고, 로그에 없는 커밋을 고르지 않는다', async () => {
    const { st, reloaded, moved } = setup();
    st().selectCommit(HEAD);
    await st().focusGraphBranch('x', TIP_X);
    reloaded([OTHER]);
    await tick();
    expect(moved()).toEqual([true, HEAD]);
    // 같은 범위를 다시 더블클릭해도 같다
    st().endFollowTop();
    await st().focusGraphBranch('x', TIP_X);
    await tick();
    expect(moved()).toEqual([true, HEAD]);
  });

  it('첫 로드 중에 더블클릭하면 로드가 끝난 데이터에서 이동한다', async () => {
    const { store, st, log, moved } = setup();
    store.setState({ loadState: 'streaming', graphQuery: SOLO_X });
    await st().focusGraphBranch('x', TIP_X);
    expect(st().followTop).toBe(false);
    log.shown = [TIP_X];
    st().applyEvent({
      type: 'graphLoadFinished',
      session: 1,
      generation: 1,
      rows: 1,
      laneCount: 1,
      elapsedMs: 1,
      commitGraphSuggested: false,
    });
    expect(st().followTop).toBe(true);
    await tick();
    expect(moved()).toEqual([true, TIP_X]);
  });
});

describe('최신 커밋 이동을 버리는 때 (저장소 탭)', () => {
  /** 대기 중 사용자가 한 일 → 그 뒤의 데이터가 와도 고르지도 올리지도 않는다. 값은 남아야 할 선택 */
  const actions: [string, (s: ReturnType<typeof setup>) => unknown, string | null][] = [
    ['다른 커밋을 고름', ({ st }) => st().selectCommit(OTHER), OTHER],
    ['WIP 행을 고름', ({ st }) => st().selectWip(), null],
    ['다른 커밋으로 이동', ({ st }) => st().jumpToCommit(OTHER), OTHER],
    [
      '범위 선택',
      ({ store, st }) => {
        store.setState({ selectedCommit: HEAD, wipSelected: false });
        return st().selectRange({ oid: OTHER, row: 1 } as GraphRow);
      },
      HEAD,
    ],
    ['다른 질의', ({ st }) => st().setGraphQuery({ ...st().graphQuery, noMerges: true }), null],
    ['찾기', ({ st }) => st().runSearch('fix'), null],
  ];
  it.each(actions)('%s', async (_why, act, kept) => {
    const s = setup();
    await s.st().focusGraphBranch('x', TIP_X);
    await act(s);
    await tick();
    s.reloaded([TIP_X, HEAD, OTHER]);
    await tick();
    expect(s.moved()).toEqual([false, kept]);
  });

  it('찾기의 다음·이전 이동', async () => {
    const s = setup();
    await s.st().runSearch('fix');
    s.st().consumeScroll();
    await s.st().focusGraphBranch('x', TIP_X);
    s.st().searchStep(1);
    s.reloaded([TIP_X, OTHER]);
    await tick();
    expect(s.moved()).toEqual([false, null]);
  });

  it('옛 데이터에서 맨 위로 간 뒤 사용자가 벗어나면, 새 데이터가 와도 고르지도 올리지도 않는다', async () => {
    const { st, reloaded, moved } = setup();
    await st().focusGraphBranch('x', TIP_X);
    reloaded([HEAD, OTHER]);
    await tick();
    expect(st().followTop).toBe(true);
    st().endFollowTop();
    reloaded([TIP_X, OTHER]);
    await tick();
    expect(moved()).toEqual([false, null]);
  });

  it('맨 위를 따라가지 않는 동안의 끝 알림(옮기기 전 스크롤)은 버리는 이유가 아니다', async () => {
    const { st, reloaded, moved } = setup();
    await st().focusGraphBranch('x', TIP_X);
    st().endFollowTop();
    reloaded([TIP_X, OTHER]);
    await tick();
    expect(moved()).toEqual([true, TIP_X]);
  });

  it('행을 찾는 사이 사용자가 다른 것을 고르면 늦은 응답이 덮지 않는다', async () => {
    const row = deferred<number | null>();
    const { st, reloaded, moved } = setup({ findRow: () => row.promise });
    await st().focusGraphBranch('x', TIP_X);
    reloaded([TIP_X]);
    st().selectCommit(OTHER);
    row.resolve(0);
    await tick();
    expect(moved()).toEqual([true, OTHER]);
  });

  it.each([
    ['잘못된 정규식', new IpcClientError({ kind: 'invalidFilter', message: '(' })],
    ['없는 ref', new IpcClientError({ kind: 'internal', message: '찾을 수 없는 참조: x' })],
  ])('요청이 실패하면(%s) 뒤에 온 다른 데이터로 이동하지 않는다', async (_why, error) => {
    const { st, reloaded, moved, findRow } = setup({
      setGraphQuery: async () => {
        throw error;
      },
    });
    await st().focusGraphBranch('x', TIP_X);
    reloaded([HEAD, TIP_X]);
    await tick();
    expect(moved()).toEqual([false, null]);
    expect(findRow).not.toHaveBeenCalled();
  });

  it('다시 읽기가 실패하면 버린다. 코어가 범위를 고쳤으면(사라진 ref) 버린다', async () => {
    const failed = setup();
    await failed.st().focusGraphBranch('x', TIP_X);
    failed.st().applyEvent({ type: 'graphReloadFailed', session: 1, message: 'x' });
    failed.reloaded([TIP_X]);
    await tick();
    expect(failed.moved()).toEqual([false, null]);

    const adjusted = setup();
    await adjusted.st().focusGraphBranch('x', TIP_X);
    adjusted.st().applyEvent({
      type: 'graphQueryAdjusted',
      session: 1,
      query: DEFAULT_GRAPH_QUERY,
      dropped: ['x'],
    });
    adjusted.reloaded([HEAD, TIP_X]);
    await tick();
    expect(adjusted.moved()).toEqual([false, null]);
  });

  it('이어서 더블클릭하면 나중 것만 이동한다. 앞 요청이 늦게 실패해도 나중 것의 대기는 남는다', async () => {
    const { st, setQuery, reloaded, moved } = setup();
    const answerX = deferred<void>();
    setQuery.mockImplementationOnce(() => answerX.promise);
    const toX = st().focusGraphBranch('x', TIP_X);
    const toY = st().focusGraphBranch('y', TIP_Y);
    // 앞 branch 의 데이터가 먼저 왔다
    reloaded([TIP_X, OTHER]);
    await tick();
    expect(st().selectedCommit).toBeNull();
    answerX.reject(new Error('늦은 실패'));
    await Promise.all([toX, toY]);
    reloaded([TIP_Y, OTHER]);
    await tick();
    expect(moved()).toEqual([true, TIP_Y]);
  });

  it('이동이 끝난 뒤의 다시 읽기(fetch·commit)는 선택을 바꾸지 않고, 맨 위를 벗어났으면 다시 올리지 않는다', async () => {
    const { st, reloaded, moved, findRow } = setup();
    await st().focusGraphBranch('x', TIP_X);
    reloaded([TIP_X, OTHER]);
    await tick();
    st().selectCommit(OTHER);
    st().endFollowTop();
    const asked = findRow.mock.calls.length;
    reloaded([HEAD, TIP_X, OTHER]);
    await tick();
    expect(moved()).toEqual([false, OTHER]);
    expect(findRow.mock.calls.length).toBe(asked);

    // 아무것도 하지 않았어도 새 최신 커밋으로 선택을 옮기지 않고, 기다림이 끝났으니 다시 찾지도 않는다
    await st().focusGraphBranch('x', TIP_X);
    await tick();
    const settled = findRow.mock.calls.length;
    reloaded([HEAD, TIP_X, OTHER]);
    await tick();
    expect(st().selectedCommit).toBe(TIP_X);
    expect(findRow.mock.calls.length).toBe(settled);
  });

  it('앞서 미뤄 둔 커밋 이동(`pendingJump`)은 나중의 더블클릭이 이긴다. 그 반대도 같다', async () => {
    const { store, st, reloaded, moved } = setup();
    store.setState({ loadState: 'streaming' });
    st().jumpToCommitWhenLoaded(OTHER);
    await st().focusGraphBranch('x', TIP_X);
    reloaded([TIP_X, OTHER]);
    await tick();
    expect(moved()).toEqual([true, TIP_X]);
    expect(st().scrollToRow).toBeNull();

    const later = setup();
    later.store.setState({ loadState: 'streaming' });
    await later.st().focusGraphBranch('x', TIP_X);
    later.st().jumpToCommitWhenLoaded(OTHER);
    later.reloaded([TIP_X, OTHER]);
    await tick();
    expect(later.moved()).toEqual([false, OTHER]);
    expect(later.st().scrollToRow).toBe(1);
  });

  it('더블클릭이 아닌 질의 변경(필터 바·"이 branch 만 그래프에 표시")은 이동하지 않는다', async () => {
    const { st, reloaded, moved, findRow } = setup();
    await st().setGraphQuery(SOLO_X);
    reloaded([TIP_X, OTHER]);
    await tick();
    expect(moved()).toEqual([false, null]);
    expect(findRow).not.toHaveBeenCalled();
  });
});
