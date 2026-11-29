import {
  createNullClient,
  emptyRepoState,
  GraphRangeCache,
  type IpcClient,
  type RepoOpened,
} from '@mgit/ipc';
import { describe, expect, it, vi } from 'vitest';
import { createSessionStore, DEFAULT_GRAPH_QUERY } from '../store/session-store';

// 커밋하면 로그가 맨 위를 따라간다 (저장소 탭). 뷰가 맨 위로 가고 지키는 것은 graph-view 가 테스트한다

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);

/** 스토어 하나. 커밋 관련 IPC 를 바꿀 수 있다 */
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
  const client: IpcClient = {
    ...createNullClient(),
    scanStagedSecrets: async () => [],
    commit: async () => HEAD,
    setGraphQuery: async () => {},
    ...overrides,
  };
  const cache = new GraphRangeCache({ fetchWindow: () => Promise.reject(new Error('x')) });
  const store = createSessionStore(opened, client, cache);
  store.getState().setCommitMessage('feat: x');
  return store;
}

/** 다시 읽힌 데이터가 왔다 */
const reloaded = (store: ReturnType<typeof setup>, generation: number) =>
  store.getState().applyEvent({
    type: 'graphReloaded',
    session: 1,
    generation,
    rows: 10,
    laneCount: 1,
  });

describe('커밋 뒤 로그의 맨 위 따라가기 (저장소 탭)', () => {
  it('커밋이 성공하면 켜지고, 고른 커밋은 그대로 둔다', async () => {
    const store = setup();
    store.setState({ selectedCommit: OTHER, wipSelected: false });
    expect(store.getState().followTop).toBe(false);
    expect(await store.getState().commit()).toBe(true);
    expect(store.getState().followTop).toBe(true);
    expect(store.getState().selectedCommit).toBe(OTHER);
    expect(store.getState().scrollToRow).toBeNull();
  });

  it('amend 로도 켜진다', async () => {
    const store = setup();
    await store.getState().setCommitAmend(true);
    expect(await store.getState().commit()).toBe(true);
    expect(store.getState().followTop).toBe(true);
  });

  it('커밋되지 않으면 켜지 않는다 (hook 실패·비밀 정보·충돌 마커)', async () => {
    const hook = setup({
      commit: async () => {
        throw new Error('hook');
      },
    });
    expect(await hook.getState().commit()).toBe(false);
    expect(hook.getState().followTop).toBe(false);

    const secret = setup({
      scanStagedSecrets: async () => [{ path: 'a', line: 1, rule: 'r', snippet: 's' }],
    });
    expect(await secret.getState().commit()).toBe(false);
    expect(secret.getState().followTop).toBe(false);

    const markers = setup({
      commit: async (_s, spec) => {
        if (!spec.allowConflictMarkers) {
          throw { kind: 'conflictMarkers', files: ['m.txt'] };
        }
        return HEAD;
      },
    });
    expect(await markers.getState().commit()).toBe(false);
    expect(markers.getState().followTop).toBe(false);
    // "그래도 커밋"
    expect(await markers.getState().commit({ allowConflictMarkers: true })).toBe(true);
    expect(markers.getState().followTop).toBe(true);
  });

  it('재로드가 여러 번 와도 풀리지 않고, 뷰가 끝을 알리면 풀린다', async () => {
    const store = setup();
    await store.getState().commit();
    reloaded(store, 2);
    reloaded(store, 3);
    expect(store.getState().followTop).toBe(true);
    store.getState().endFollowTop();
    expect(store.getState().followTop).toBe(false);
    // 이미 꺼졌으면 구독자를 깨우지 않는다 (스크롤 이벤트마다 불릴 수 있다)
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.getState().endFollowTop();
    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });

  it('질의를 바꾸면 요청할 때 풀린다 (재로드가 응답보다 먼저 올 수 있다)', async () => {
    let accept!: () => void;
    const store = setup({
      setGraphQuery: () => new Promise<void>((resolve) => (accept = resolve)),
    });
    await store.getState().commit();
    const done = store.getState().setGraphQuery({ ...DEFAULT_GRAPH_QUERY, hideRemotes: true });
    expect(store.getState().followTop).toBe(false);
    accept();
    await done;
    expect(store.getState().followTop).toBe(false);
  });
});
