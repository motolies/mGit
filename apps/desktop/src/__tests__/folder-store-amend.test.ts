import {
  type AmendPreview,
  type AmendTarget,
  type BatchResult,
  createNullClient,
  type FolderBranches,
  type IpcClient,
  type RepoSummary,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { describe, expect, it, vi } from 'vitest';
import { createFolderStore } from '../store/folder-store';

// 합칠 커밋 미리보기: 언제 읽고 언제 버리는지, 늦게 온 응답, 커밋 호출의 인자

const A = '/f/a';
const B = '/f/b';
const W = '/f/b-tree';
const OID = (c: string) => c.repeat(40);

/** 요약 한 줄 (b-tree 는 b 의 워크트리라 색 번호가 같다) */
function summary(path: string, color: number, extra: Partial<RepoSummary> = {}): RepoSummary {
  return {
    path,
    name: path.slice(3),
    kind: 'standalone',
    color,
    branch: 'main',
    detached: false,
    changed: 1,
    conflicted: 0,
    ahead: 1,
    behind: 0,
    op: null,
    lastFetch: null,
    error: null,
    ...extra,
  };
}

/** 미리보기 한 줄 */
function preview(path: string, extra: Partial<AmendPreview> = {}): AmendPreview {
  return {
    path,
    name: path.slice(3),
    branch: 'main',
    head: OID('a'),
    subject: '제목',
    message: '제목',
    blocked: null,
    detail: null,
    ...extra,
  };
}

/** 저장소별 HEAD 의 브랜치 목록 */
function branches(heads: Record<string, string>): FolderBranches {
  return {
    repos: Object.entries(heads).map(([path, oid]) => ({
      path,
      name: path.slice(3),
      color: 0,
      head: { state: 'attached', branch: 'main', oid },
      error: null,
    })),
    branches: [],
  };
}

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

/** 폴더 스토어와 호출 기록. 요약·브랜치는 `now` 를 바꿔 다음 읽기에 실린다 */
async function setup(overrides: Partial<IpcClient> = {}) {
  const now = {
    summaries: [summary(A, 0), summary(B, 1), summary(W, 1)],
    branches: branches({ [A]: OID('a'), [B]: OID('a') }),
  };
  const client: IpcClient = {
    ...createNullClient(),
    folderSummaries: vi.fn(async (_s, repos?: readonly string[]) =>
      now.summaries.filter((s) => !repos?.length || repos.includes(s.path)),
    ),
    folderBranches: vi.fn(async (_s, repos?: readonly string[]) => ({
      ...now.branches,
      repos: now.branches.repos.filter((r) => !repos?.length || repos.includes(r.path)),
    })),
    folderChanges: vi.fn(async () => []),
    folderAmendPreview: vi.fn(async (_s: number, repos: string[]) => repos.map((p) => preview(p))),
    ...overrides,
  };
  const repos = [A, B, W].map((path) => ({ path, kind: 'standalone' as const }));
  const store = createFolderStore({ session: 9, path: '/f', repos }, client);
  await flush();
  await flush();
  const asked = () => vi.mocked(client.folderAmendPreview).mock.calls.map((c) => c[1]);
  const state = (path: string) => store.getState().amendPreviews[path]?.state;
  return { client, store, now, asked, state };
}

describe('합칠 커밋 미리보기 읽기', () => {
  it('없는 저장소만 한 번 읽고, 읽는 중·읽은 것은 다시 묻지 않는다', async () => {
    const { store, asked, state } = await setup();
    const { ensureAmendPreviews } = store.getState();
    ensureAmendPreviews([]);
    ensureAmendPreviews([A]);
    ensureAmendPreviews([A, B]);
    expect([state(A), state(B)]).toEqual(['loading', 'loading']);
    await flush();
    ensureAmendPreviews([A, B]);
    expect(asked()).toEqual([[A], [B]]);
    expect(store.getState().amendPreviews[A]).toEqual({ state: 'ready', preview: preview(A) });
  });

  it('응답에 줄이 없는 저장소만 읽지 못한 것이고, 요청이 실패하면 물은 저장소가 모두 실패다. 실패는 저절로 다시 묻지 않는다', async () => {
    const { client, store, asked, state } = await setup({
      folderAmendPreview: vi
        .fn()
        .mockResolvedValueOnce([preview(A)])
        .mockRejectedValueOnce({ kind: 'internal', message: '끊김' }),
    });
    store.getState().ensureAmendPreviews([A, B]);
    await flush();
    expect(state(A)).toBe('ready');
    expect(store.getState().amendPreviews[B]).toMatchObject({
      state: 'ready',
      preview: { blocked: 'readFailed', head: null },
    });
    store.getState().ensureAmendPreviews([W]);
    await flush();
    expect(store.getState().amendPreviews[W]).toEqual({ state: 'failed', error: '끊김' });
    store.getState().ensureAmendPreviews([A, B, W]);
    expect(asked()).toEqual([[A, B], [W]]);
    expect(client.folderAmendPreview).toHaveBeenCalledTimes(2);
  });

  it('늦게 온 옛 응답은 버린다: 그사이 버려진 저장소, 다시 물은 저장소, 닫힌 스토어', async () => {
    const first = deferred<AmendPreview[]>();
    const second = deferred<AmendPreview[]>();
    const { store, state } = await setup({
      folderAmendPreview: vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise),
    });
    store.getState().ensureAmendPreviews([A, B]);
    // a 만 낡았다 → 다시 묻는다
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: true, repo: A });
    expect([state(A), state(B)]).toEqual([undefined, 'loading']);
    store.getState().ensureAmendPreviews([A, B]);
    second.resolve([preview(A, { head: OID('2') })]);
    await flush();
    first.resolve([preview(A, { head: OID('1') }), preview(B, { head: OID('1') })]);
    await flush();
    expect(store.getState().amendPreviews[A]).toMatchObject({ preview: { head: OID('2') } });
    expect(store.getState().amendPreviews[B]).toMatchObject({ preview: { head: OID('1') } });
  });

  it('모두 버리면(체크를 끔) 도는 요청의 응답도 싣지 않고, 다시 켜면 다시 묻는다', async () => {
    const gate = deferred<AmendPreview[]>();
    const { store, asked } = await setup({
      folderAmendPreview: vi
        .fn()
        .mockReturnValueOnce(gate.promise)
        .mockResolvedValue([preview(A)]),
    });
    store.getState().ensureAmendPreviews([A]);
    store.getState().clearAmendPreviews();
    gate.resolve([preview(A, { head: OID('1') })]);
    await flush();
    expect(store.getState().amendPreviews).toEqual({});
    store.getState().ensureAmendPreviews([A]);
    await flush();
    expect(asked()).toEqual([[A], [A]]);
    expect(store.getState().amendPreviews[A]).toMatchObject({ preview: { head: OID('a') } });
  });

  it('닫힌 스토어는 읽지 않고, 늦게 온 응답도 싣지 않는다', async () => {
    const gate = deferred<AmendPreview[]>();
    const { store, asked, state } = await setup({
      folderAmendPreview: vi.fn(() => gate.promise),
    });
    store.getState().ensureAmendPreviews([A]);
    store.getState().dispose();
    gate.resolve([preview(A)]);
    await flush();
    expect(state(A)).toBe('loading');
    store.getState().ensureAmendPreviews([B]);
    expect(asked()).toEqual([[A]]);
  });
});

describe('합칠 커밋 미리보기를 버리는 때', () => {
  /** 셋 다 읽어 둔 스토어 */
  async function loaded(overrides: Partial<IpcClient> = {}) {
    const ctx = await setup(overrides);
    ctx.store.getState().ensureAmendPreviews([A, B, W]);
    await flush();
    const kept = () => Object.keys(ctx.store.getState().amendPreviews);
    expect(kept()).toEqual([A, B, W]);
    return { ...ctx, kept };
  }

  it('ref 가 바뀐 저장소만 버린다. 워크트리는 ref 를 나눠 쓰므로 함께, 어느 저장소인지 모르면 모두', async () => {
    const { store, kept } = await loaded();
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: true, repo: A });
    expect(kept()).toEqual([B, W]);
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: true, repo: W });
    expect(kept()).toEqual([]);
    const other = await loaded();
    other.store
      .getState()
      .applyEvent({ type: 'folderChanged', session: 9, refs: true, repo: null });
    expect(other.kept()).toEqual([]);
  });

  it('stage·unstage 로는 버리지 않는다 (index 만 바뀐 알림, 쓰기 뒤 다시 읽기)', async () => {
    const { store, kept, asked } = await loaded({
      folderStage: vi.fn(async () => {
        store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: false, repo: A });
        return { ran: true, skipped: [] };
      }),
    });
    const before = store.getState().amendPreviews;
    await store.getState().writeIndex(A, 'stage', { kind: 'all' });
    expect(store.getState().amendPreviews).toBe(before);
    expect(kept()).toEqual([A, B, W]);
    expect(asked()).toHaveLength(1);
  });

  it('알림을 놓쳤어도 다시 읽은 요약의 branch 나 브랜치 목록의 HEAD 가 어긋나면 그 저장소를 버린다', async () => {
    const { store, now, kept } = await loaded({
      folderStage: vi.fn(async () => ({ ran: true, skipped: [] })),
    });
    // a: 다른 branch 로 옮겼다 (요약만 다시 읽는다)
    now.summaries = [summary(A, 0, { branch: 'dev' }), summary(B, 1), summary(W, 1)];
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: false, repo: A });
    await new Promise((r) => setTimeout(r, 450));
    expect(kept()).toEqual([B, W]);
    // b: HEAD 가 옮겨졌다 (쓰기 뒤 다시 읽기는 브랜치 목록까지 읽는다). 요약의 branch 는 같다
    now.branches = branches({ [A]: OID('a'), [B]: OID('b') });
    await store.getState().writeIndex(B, 'stage', { kind: 'all' });
    expect(kept()).toEqual([W]);
    // 워크트리: 분리 HEAD 가 됐다
    now.summaries = [summary(A, 0), summary(B, 1), summary(W, 1, { detached: true, branch: null })];
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: false, repo: W });
    await new Promise((r) => setTimeout(r, 450));
    expect(kept()).toEqual([]);
  });

  it('브랜치 목록의 HEAD 가 같으면 배경의 전체 다시 읽기로는 버리지 않는다. 사용자 새로고침과 재스캔은 모두 버린다', async () => {
    const { store, kept } = await loaded();
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: false, repo: null });
    await new Promise((r) => setTimeout(r, 450));
    expect(kept()).toEqual([A, B, W]);
    const done = store.getState().refresh();
    expect(kept()).toEqual([]);
    await done;
    const again = await loaded();
    again.store.getState().applyEvent({
      type: 'folderRescanned',
      session: 9,
      repos: [A, B, W].map((path) => ({ path, kind: 'standalone' as const })),
    });
    expect(again.kept()).toEqual([]);
  });

  it('배경 전체 읽기에서 branch 상태(원격 branch 등)가 달라진 저장소를 버린다 (다른 곳에서 push 했다)', async () => {
    const { store, now, kept } = await loaded();
    now.branches = {
      ...branches({ [A]: OID('a'), [B]: OID('a') }),
      branches: [
        {
          name: 'origin/main',
          remote: true,
          remoteName: 'origin',
          repos: [
            {
              path: A,
              color: 0,
              current: false,
              upstream: null,
              ahead: null,
              behind: null,
              gone: false,
            },
          ],
        },
      ],
    };
    store.getState().applyEvent({ type: 'folderChanged', session: 9, refs: false, repo: null });
    await new Promise((r) => setTimeout(r, 450));
    expect(kept()).toEqual([B, W]);
  });
});

describe('일괄 커밋의 인자', () => {
  const result: BatchResult = {
    label: '일괄 커밋 합치기',
    results: [{ path: A, name: 'a', ok: true, skipped: null, message: '' }],
    succeeded: 1,
    skipped: 0,
    failed: 0,
  };
  const targets: AmendTarget[] = [{ path: A, branch: 'main', head: OID('a') }];

  it('amend 가 없으면 옛 호출 그대로다 (인자를 더 붙이지 않는다)', async () => {
    const { client, store } = await setup({ folderCommit: vi.fn(async () => result) });
    await store.getState().commitAll([A], 'm', false);
    await store.getState().commitAll([A], 'm', false, [{ path: A, message: 'x' }]);
    expect(vi.mocked(client.folderCommit).mock.calls).toEqual([
      [9, [A], 'm', false],
      [9, [A], 'm', false, [{ path: A, message: 'x' }]],
    ]);
  });

  it('amend 면 저장소별 메시지와 합칠 커밋을 함께 넘기고, 대상의 미리보기를 버리며, 작업 기록에 합치기로 남는다', async () => {
    const { client, store, state } = await setup({ folderCommit: vi.fn(async () => result) });
    store.getState().ensureAmendPreviews([A, B]);
    await flush();
    await store.getState().commitAll([A], '', false, [], targets);
    expect(vi.mocked(client.folderCommit).mock.calls).toEqual([[9, [A], '', false, [], targets]]);
    expect([state(A), state(B)]).toEqual([undefined, 'ready']);
    expect(store.getState().taskHistory[0]?.label).toBe('일괄 커밋 합치기');
  });

  it('호출이 실패하면 결과를 모르므로 미리보기를 모두 버리고, 작업 기록에 합치기 실패로 남는다', async () => {
    const { store, state } = await setup({
      folderCommit: vi.fn(async () => {
        throw { kind: 'internal', message: '끊김' };
      }),
    });
    store.getState().ensureAmendPreviews([A, B]);
    await flush();
    expect(await store.getState().commitAll([A], '', false, [], targets)).toBeNull();
    expect([state(A), state(B)]).toEqual([undefined, undefined]);
    expect(store.getState().taskHistory[0]).toMatchObject({
      label: S.folder.history.ops.amend,
      error: '끊김',
    });
  });
});
