// 폴더 탭 branch·HEAD 더블클릭·Enter 의 최신 커밋 이동 (`focusTimelineBranch`·`focusTimelineHead`, 2026-11-30 사용자 요청): 범위를
// 걸면서 로그를 맨 위로 올리고 첫 행(그 범위의 최신 커밋)을 고른다. 저장소 범위와 질의를 따로 보내 다시 읽기가 두 번 오고 첫
// 데이터는 옛 ref 범위일 수 있다 — 순서가 어떻든 마지막에 그 커밋이 골라져야 하고, 사용자가 그 사이 다른 것을 했으면
// 건드리지 않아야 한다.

import {
  type CommitDetail,
  createNullClient,
  type GraphRow,
  type GraphWindow,
  type IpcClient,
  IpcClientError,
  type RefLabel,
  type TimelineInfo,
} from '@mgit/ipc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { withText } from '../features/filter-bar/filter-model';
import { createFolderStore, DEFAULT_TIMELINE_QUERY } from '../store/folder-store';

const Q = DEFAULT_TIMELINE_QUERY;
const API = '/f/api';
const WEB = '/f/web';
const X = { kind: 'solo' as const, name: 'x' };
const Y = { kind: 'solo' as const, name: 'y' };
const LOCAL = (name: string) => `refs/heads/${name}`;
const REMOTE = (name: string) => `refs/remotes/${name}`;
const oid = (c: string) => c.repeat(40);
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

/** 타임라인 정보: api 0, web 1 */
const INFO: TimelineInfo = {
  generation: 1,
  rows: 10,
  finished: true,
  maxPerRepo: 10000,
  repos: [API, WEB].map((path, index) => ({
    index,
    name: path.split('/').pop() ?? '',
    path,
    color: index,
    headBranch: 'main',
    truncated: false,
    inScope: true,
  })),
  scoped: false,
};

/** 첫 행 하나: 저장소 번호, 커밋, 그 커밋을 가리키는 ref 들 */
function rowOf(repo: number, commit: string, refs: string[], isHead = false): GraphRow {
  return {
    row: 0,
    oid: commit,
    parents: [],
    authorName: '',
    authorEmail: '',
    authorTime: 0,
    commitTime: 0,
    subject: '',
    lane: 0,
    color: 0,
    refs: refs.map((fullName) => ({ fullName }) as RefLabel),
    isHead,
    inHead: true,
    repo,
  };
}

/** 첫 행이 든 창 */
const windowOf = (row: GraphRow | null): GraphWindow => ({
  generation: 1,
  start: 0,
  totalRows: row ? 10 : 0,
  finished: true,
  laneCount: 1,
  rows: row ? [row] : [],
  segments: [],
  edges: [],
  stubs: [],
});

/** 다 읽힌 폴더 탭 스토어 하나. `log.top` 은 지금 로그의 첫 행 */
async function setup(overrides: Partial<IpcClient> = {}) {
  const log: { top: GraphRow | null } = { top: rowOf(0, oid('0'), [LOCAL('main')]) };
  const window = vi.fn<IpcClient['folderTimelineWindow']>(async () => windowOf(log.top));
  const querySet = vi.fn<IpcClient['folderTimelineQuerySet']>(async () => {});
  const scopeSet = vi.fn<IpcClient['folderTimelineScopeSet']>(async () => {});
  const client: IpcClient = {
    ...createNullClient(),
    folderSummaries: async () => [],
    folderTimelineOpen: async () => INFO,
    folderTimelineInfo: async () => INFO,
    folderTimelineReload: async () => {},
    folderTimelineQuerySet: querySet,
    folderTimelineScopeSet: scopeSet,
    folderTimelinePrefsSet: async () => {},
    folderTimelineWindow: window,
    folderTimelineFindRow: async () => 3,
    folderCommitDetail: async (_s, _repo, of) => ({ oid: of }) as unknown as CommitDetail,
    ...overrides,
  };
  const store = createFolderStore({ session: 9, path: '/f', repos: [] }, client);
  await store.getState().openTimeline();
  await tick();
  let generation = 1;
  /** 다시 읽힌 데이터가 왔다: 첫 행이 `top` 이다 */
  const reloaded = (top: GraphRow | null) => {
    log.top = top;
    generation += 1;
    store.getState().applyEvent({
      type: 'graphReloaded',
      session: 9,
      generation,
      rows: 10,
      laneCount: 1,
    });
  };
  const st = () => store.getState();
  const tl = () => store.getState().timeline;
  /** 이동의 결과: [맨 위 따라가기, 고른 커밋(저장소 + 커밋)] */
  const moved = () => {
    const { followTop, selected } = tl();
    return [followTop, selected ? `${selected.repoPath} ${selected.oid[0]}` : null];
  };
  return { store, st, tl, window, querySet, scopeSet, reloaded, moved, log };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('branch 더블클릭의 최신 커밋 이동 (폴더 탭, 다시 읽기와의 순서)', () => {
  it('데이터가 오면 맨 위를 따라가고 첫 행을 고른다. 그 전에는 지금 로그를 움직이지 않는다', async () => {
    const { store, st, tl, window, querySet, reloaded, moved } = await setup();
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    await tick();
    expect(querySet).toHaveBeenCalledWith(9, { ...Q, revs: X });
    expect(moved()).toEqual([false, null]);
    expect(window).not.toHaveBeenCalled();
    // 맨 위 따라가기는 새 데이터를 알리는 바로 그 변경에서 켠다
    const seen: boolean[] = [];
    const stop = store.subscribe((now, before) => {
      if (now.timeline.generation !== before.timeline.generation) {
        seen.push(now.timeline.followTop);
      }
    });
    reloaded(rowOf(1, oid('b'), [LOCAL('x')]));
    stop();
    expect(seen).toEqual([true]);
    await tick();
    expect(window).toHaveBeenCalledWith(9, 0, 1);
    // 첫 행의 저장소(여럿 중 web)의 커밋
    expect(moved()).toEqual([true, `${WEB} b`]);
    expect(tl().detail?.state).toBe('ready');
    expect(tl().reveal).toBeNull();
  });

  it('저장소 범위와 질의의 다시 읽기가 두 번 오고 첫 데이터가 옛 ref 범위면 다음 데이터까지 기다린다', async () => {
    const { st, scopeSet, reloaded, moved } = await setup();
    await st().focusTimelineBranch(X, [WEB], LOCAL('x'));
    expect(scopeSet).toHaveBeenCalledWith(9, [WEB]);
    reloaded(rowOf(1, oid('0'), [LOCAL('main')]));
    await tick();
    expect(moved()).toEqual([true, null]);
    reloaded(rowOf(1, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, `${WEB} b`]);
  });

  it('옛 데이터의 첫 행이 마침 그 branch 의 끝이어도, 새 데이터에서 다른 저장소의 끝이 더 최신이면 그것으로 바로잡는다', async () => {
    const { st, reloaded, moved } = await setup();
    // main 만 보던 중: api 의 main 과 x 는 같은 커밋이고, web 의 x 는 main 보다 앞서 있다
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    reloaded(rowOf(0, oid('0'), [LOCAL('main'), LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, `${API} 0`]);
    reloaded(rowOf(1, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, `${WEB} b`]);
  });

  it('첫 행 읽기의 응답이 뒤바뀌어 와도 나중 데이터의 것을 쓴다', async () => {
    const first = deferred<GraphWindow>();
    const { st, window, reloaded, moved } = await setup();
    window.mockImplementationOnce(() => first.promise);
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    reloaded(null);
    await tick();
    reloaded(rowOf(1, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, `${WEB} b`]);
    first.resolve(windowOf(rowOf(0, oid('0'), [LOCAL('main'), LOCAL('x')])));
    await tick();
    expect(moved()).toEqual([true, `${WEB} b`]);
  });

  it('데이터가 응답보다 먼저 와도 같다 (요청을 보내는 도중에 와도)', async () => {
    const answer = deferred<void>();
    const { st, reloaded, moved } = await setup({ folderTimelineQuerySet: () => answer.promise });
    const done = st().focusTimelineBranch(X, [], LOCAL('x'));
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, `${API} b`]);
    answer.resolve();
    await done;
    expect(moved()).toEqual([true, `${API} b`]);

    // 요청 함수 안에서 곧바로 알리는 경우 (목 클라이언트)
    let emit = () => {};
    const sync = await setup({
      folderTimelineScopeSet: async () => emit(),
      folderTimelineQuerySet: async () => emit(),
    });
    emit = () => sync.reloaded(rowOf(1, oid('b'), [LOCAL('x')]));
    await sync.st().focusTimelineBranch(X, [WEB], LOCAL('x'));
    await tick();
    expect(sync.moved()).toEqual([true, `${WEB} b`]);
  });

  it('이미 그 범위면 다시 읽지 않고 곧바로 이동한다. 아직 읽는 중이면 그 데이터에서 이동한다', async () => {
    const { st, querySet, reloaded, moved } = await setup();
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    expect(querySet).toHaveBeenCalledTimes(1);
    expect(moved()).toEqual([false, null]);
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, `${API} b`]);

    st().selectTimelineRow(WEB, oid('9'));
    st().endTimelineFollowTop();
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    await tick();
    expect(querySet).toHaveBeenCalledTimes(1);
    expect(moved()).toEqual([true, `${API} b`]);
  });

  it('다른 조건이 최신 커밋을 숨기면(첫 행이 그 branch 의 끝이 아님, 빈 로그) 맨 위로만 가고 고르지 않는다', async () => {
    const { st, reloaded, moved } = await setup();
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    reloaded(rowOf(0, oid('9'), []));
    await tick();
    expect(moved()).toEqual([true, null]);

    const empty = await setup();
    await empty.st().focusTimelineBranch(X, [], LOCAL('x'));
    empty.reloaded(null);
    await tick();
    expect(empty.moved()).toEqual([true, null]);
  });

  it('첫 행을 읽지 못하면 고르지 않고 다음 데이터를 기다린다', async () => {
    const { st, window, reloaded, moved } = await setup();
    window.mockRejectedValueOnce(new Error('x'));
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, null]);
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, `${API} b`]);
  });

  it('원격 branch 는 원격 ref 로 안다 (같은 이름의 로컬 branch 가 아니다)', async () => {
    const { st, reloaded, moved } = await setup();
    const revs = { kind: 'solo' as const, name: 'origin/x' };
    await st().focusTimelineBranch(revs, [], REMOTE('origin/x'));
    reloaded(rowOf(0, oid('0'), [LOCAL('origin/x')]));
    await tick();
    expect(moved()).toEqual([true, null]);
    reloaded(rowOf(1, oid('b'), [REMOTE('origin/x')]));
    await tick();
    expect(moved()).toEqual([true, `${WEB} b`]);
  });

  it('HEAD 행: HEAD 범위를 걸고 첫 행이 HEAD 면 고른다. 더블클릭이 좁힌 저장소 범위를 되돌리는 것도 기다림을 끝내지 않는다', async () => {
    const { st, tl, querySet, reloaded, moved } = await setup();
    await st().focusTimelineBranch(X, [WEB], LOCAL('x'));
    await st().focusTimelineHead();
    expect(querySet).toHaveBeenLastCalledWith(9, { ...Q, revs: { kind: 'head' } });
    expect(tl().scope).toEqual([]);
    reloaded(rowOf(1, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, null]);
    reloaded(rowOf(0, oid('e'), [LOCAL('main')], true));
    await tick();
    expect(moved()).toEqual([true, `${API} e`]);

    // 같은 범위: 다시 읽지 않고 곧바로
    st().selectTimelineRow(WEB, oid('9'));
    st().endTimelineFollowTop();
    const calls = querySet.mock.calls.length;
    await st().focusTimelineHead();
    await tick();
    expect(querySet.mock.calls.length).toBe(calls);
    expect(moved()).toEqual([true, `${API} e`]);
  });
});

describe('최신 커밋 이동을 버리는 때 (폴더 탭)', () => {
  type Setup = Awaited<ReturnType<typeof setup>>;
  /** 대기 중 사용자가 한 일 → 그 뒤의 데이터가 와도 고르지도 올리지도 않는다. 값은 남아야 할 선택 */
  const actions: [string, (s: Setup) => unknown, string | null][] = [
    ['다른 커밋을 고름', ({ st }) => st().selectTimelineRow(WEB, oid('9')), `${WEB} 9`],
    ['다른 커밋으로 이동', ({ st }) => st().revealTimelineCommit(WEB, oid('9')), `${WEB} 9`],
    [
      '다른 조건',
      ({ st, tl }) =>
        st().setTimelineQuery(
          withText(tl().query, { pattern: 'fix', regex: false, matchCase: false }),
        ),
      null,
    ],
    ['저장소 범위', ({ st }) => st().setTimelineScope([API]), null],
  ];
  it.each(actions)('%s', async (_why, act, kept) => {
    const s = await setup();
    await s.st().focusTimelineBranch(X, [], LOCAL('x'));
    await act(s);
    s.reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(s.moved()).toEqual([false, kept]);
  });

  it('옛 데이터에서 맨 위로 간 뒤 사용자가 벗어나면, 새 데이터가 와도 고르지도 올리지도 않는다', async () => {
    const { st, tl, reloaded, moved } = await setup();
    await st().focusTimelineBranch(X, [WEB], LOCAL('x'));
    reloaded(rowOf(1, oid('0'), [LOCAL('main')]));
    await tick();
    expect(tl().followTop).toBe(true);
    st().endTimelineFollowTop();
    reloaded(rowOf(1, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([false, null]);
  });

  it('맨 위를 따라가지 않는 동안의 끝 알림(옮기기 전 스크롤)은 버리는 이유가 아니다', async () => {
    const { st, reloaded, moved } = await setup();
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    st().endTimelineFollowTop();
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, `${API} b`]);
  });

  it('첫 행을 읽는 사이 사용자가 다른 것을 고르면 늦은 응답이 덮지 않는다', async () => {
    const late = deferred<GraphWindow>();
    const { st, window, reloaded, moved } = await setup();
    window.mockImplementationOnce(() => late.promise);
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    st().selectTimelineRow(WEB, oid('9'));
    late.resolve(windowOf(rowOf(0, oid('b'), [LOCAL('x')])));
    await tick();
    expect(moved()).toEqual([true, `${WEB} 9`]);
  });

  const failures: [string, Partial<IpcClient>][] = [
    [
      '잘못된 정규식',
      {
        folderTimelineQuerySet: async () => {
          throw new IpcClientError({ kind: 'invalidFilter', message: '(' });
        },
      },
    ],
    [
      '질의 실패',
      {
        folderTimelineQuerySet: async () => {
          throw new Error('x');
        },
      },
    ],
    [
      '저장소 범위 실패',
      {
        folderTimelineScopeSet: async () => {
          throw new Error('x');
        },
      },
    ],
  ];
  it.each(failures)('요청이 실패하면(%s) 뒤에 온 데이터로 이동하지 않는다', async (_why, over) => {
    const { st, reloaded, moved, window } = await setup(over);
    await st().focusTimelineBranch(X, [WEB], LOCAL('x'));
    reloaded(rowOf(1, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([false, null]);
    expect(window).not.toHaveBeenCalled();
  });

  it('다시 읽기가 실패하면 버린다', async () => {
    const { st, reloaded, moved } = await setup();
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    st().applyEvent({ type: 'graphReloadFailed', session: 9, message: 'x' });
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([false, null]);
  });

  it('이어서 더블클릭하면 나중 것만 이동한다. 앞 요청이 늦게 실패해도 나중 것의 대기는 남는다', async () => {
    const { st, querySet, reloaded, moved } = await setup();
    const answerX = deferred<void>();
    querySet.mockImplementationOnce(() => answerX.promise);
    const toX = st().focusTimelineBranch(X, [], LOCAL('x'));
    const toY = st().focusTimelineBranch(Y, [], LOCAL('y'));
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, null]);
    answerX.reject(new Error('늦은 실패'));
    await Promise.all([toX, toY]);
    reloaded(rowOf(1, oid('c'), [LOCAL('y')]));
    await tick();
    expect(moved()).toEqual([true, `${WEB} c`]);
  });

  /** 이동이 끝난 뒤의 다시 읽기: 더블클릭과 무관한 다시 읽기를 일으키는 길 (코어는 스스로 다시 읽지 않는다) */
  const later: [string, (s: Setup) => unknown][] = [
    [
      'ref 변경 (fetch·commit·push)',
      async ({ st }) => {
        vi.useFakeTimers();
        st().applyEvent({ type: 'folderChanged', session: 9, repo: API, refs: true });
        vi.advanceTimersByTime(1500);
        vi.useRealTimers();
        await tick();
      },
    ],
    ['새로고침', ({ st }) => st().reloadTimeline()],
    ['재스캔', ({ st }) => st().applyEvent({ type: 'folderRescanned', session: 9, repos: [] })],
    ['보기 옵션', ({ st }) => st().setTimelinePrefs({ collapseLongEdges: false } as never)],
  ];
  it.each(later)('이동이 끝난 뒤의 다시 읽기(%s)는 선택을 바꾸지 않는다', async (_why, act) => {
    const s = await setup();
    await s.st().focusTimelineBranch(X, [], LOCAL('x'));
    s.reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(s.moved()).toEqual([true, `${API} b`]);
    await act(s);
    s.reloaded(rowOf(1, oid('f'), [LOCAL('x')]));
    await tick();
    expect(s.tl().selected).toEqual({ repoPath: API, oid: oid('b') });
  });

  it('최신 커밋이 숨어 맨 위로만 간 뒤의 다시 읽기(fetch)도 나중에 고르지 않는다', async () => {
    const { st, tl, reloaded } = await setup();
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    reloaded(rowOf(0, oid('9'), []));
    await tick();
    await st().reloadTimeline();
    reloaded(rowOf(1, oid('f'), [LOCAL('x')]));
    await tick();
    expect(tl().selected).toBeNull();
  });

  it('데이터를 기다리는 중에 온 다시 읽기(ref 변경)는 기다림을 끝내지 않는다', async () => {
    const { st, reloaded, moved } = await setup();
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    await st().reloadTimeline();
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, `${API} b`]);
  });

  it('이동이 끝난 뒤 다른 행을 고르고 내려갔으면 다시 읽혀도 그대로다', async () => {
    const { st, reloaded, moved } = await setup();
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    st().selectTimelineRow(WEB, oid('9'));
    st().endTimelineFollowTop();
    reloaded(rowOf(1, oid('f'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([false, `${WEB} 9`]);
  });

  it('앞서 미뤄 둔 커밋 보이기("필터 지우고 보기")는 나중의 더블클릭이 이긴다', async () => {
    const { st, tl, reloaded, moved } = await setup();
    st().revealOnNextLoad({ repoPath: WEB, oid: oid('9') });
    await st().focusTimelineBranch(X, [], LOCAL('x'));
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([true, `${API} b`]);
    expect(tl().reveal).toBeNull();
  });

  it('더블클릭이 아닌 범위 변경(⌘ 클릭·필터 바·"이 branch 만 보기")은 이동하지 않는다', async () => {
    const { st, window, reloaded, moved } = await setup();
    await st().setTimelineQuery({ ...Q, revs: X });
    reloaded(rowOf(0, oid('b'), [LOCAL('x')]));
    await tick();
    expect(moved()).toEqual([false, null]);
    expect(window).not.toHaveBeenCalled();
  });
});
