import {
  createNullClient,
  type FsEditableFile,
  type FsOperationPlan,
  type FsOperationRequest,
  type FsOperationResult,
  type FsSaveResult,
  type IpcClient,
} from '@mgit/ipc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  executeFileOperation,
  prepareFileOperation,
  selectionAfterTrash,
} from '../features/project/file-operation-coordinator';
import { flattenProjectTree } from '../features/project/project-tree-model';
import { useFileCloseStore } from '../store/file-editor-close';
import { type EditorFile, fileEditors } from '../store/file-editor-store';
import { getFolderMode, setFolderMode } from '../store/markdown-folder-modes';
import { createWorkspaceStore, fileViewDoc } from '../store/workspace-store';

const sessions = vi.hoisted(() => vi.fn());
vi.mock('../store/session-registry', () => ({
  fileWorkspaceSessions: sessions,
  getSessionStore: () => undefined,
}));
afterEach(() => {
  for (const doc of fileEditors.documents())
    for (const source of [...doc.sources.values()])
      fileEditors.release(source.session, source.path);
});

/** 두 Project의 같은 실제 파일을 준비한다. */
function setup() {
  const a = createWorkspaceStore('repo');
  const b = createWorkspaceStore('folder');
  const state = () => ({
    selected: 'api/a.ts',
    anchor: 'api/a.ts',
    selection: { 'api/a.ts': true },
    expanded: { '': true, api: true },
    revealSeq: 0,
    reload: vi.fn(async () => {}),
  });
  const makeTree = () => {
    let value = state();
    return {
      getState: () => value,
      setState: (next: Partial<typeof value>) => {
        value = { ...value, ...next };
      },
    };
  };
  const projects = [
    {
      id: 1,
      root: '/w',
      repoPaths: ['/w/api'],
      workspace: a,
      tree: makeTree(),
      refresh: vi.fn(async () => {}),
    },
    {
      id: 2,
      root: '/w/api',
      repoPaths: ['/w/api'],
      workspace: b,
      tree: makeTree(),
      refresh: vi.fn(async () => {}),
    },
  ];
  sessions.mockReturnValue(projects);
  a.getState().openDoc(
    fileViewDoc({ path: 'api/a.ts', name: 'a.ts', repoPath: '/w/api', repoName: 'api' }),
    'pinned',
  );
  b.getState().openDoc(
    fileViewDoc({ path: 'a.ts', name: 'a.ts', repoPath: '/w/api', repoName: 'api' }),
    'pinned',
  );
  let moved = false;
  const client = {
    ...createNullClient(),
    fsReadEditableFile: vi.fn(
      async (_session: number, path: string): Promise<FsEditableFile> => ({
        kind: 'text',
        text: 'source',
        size: 6,
        fileKey: moved ? 'new' : path.endsWith('a.ts') ? 'old' : 'target',
        revision: '1',
        bom: false,
        lineEnding: 'lf',
      }),
    ),
    fsExecuteOperation: vi.fn(async (): Promise<FsOperationResult> => {
      moved = true;
      return {
        id: 'op',
        items: [
          {
            status: 'committed' as const,
            source: '/w/api/a.ts',
            destination: '/w/api/b.ts',
            directory: false,
            error: null,
          },
        ],
      };
    }),
  };
  const plan: FsOperationPlan = {
    id: 'op',
    kind: 'rename',
    items: [
      {
        id: '1',
        source: '/w/api/a.ts',
        destination: '/w/api/b.ts',
        conflict: 'none',
        sourceSize: null,
        destinationSize: null,
        sourceMtimeMs: null,
        destinationMtimeMs: null,
        directory: false,
        error: null,
      },
    ],
  };
  return { projects, a, b, client, plan };
}

describe('파일 작업의 공유 문서 반영', () => {
  it('두 Project의 경로와 별칭을 함께 바꾸며 기존 대상 문서도 같은 객체로 합친다', async () => {
    const { client, plan, a, b, projects } = setup();
    const source = await fileEditors.open(client, 1, 'api/a.ts');
    await fileEditors.open(client, 2, 'a.ts');
    const target = await fileEditors.open(client, 1, 'api/b.ts');
    expect(target).not.toBe(source);
    await executeFileOperation(client, plan, [], 1);
    expect(fileEditors.get(1, 'api/b.ts')).toBe(source);
    expect(fileEditors.get(2, 'b.ts')).toBe(source);
    expect(fileEditors.get(1, 'api/a.ts')).toBeUndefined();
    expect(a.getState().docs.map((doc) => doc.id)).toContain('file:api/b.ts');
    expect(b.getState().docs.map((doc) => doc.id)).toContain('file:b.ts');
    expect(projects[0]?.tree.getState().selected).toBe('api/b.ts');
  });
  it('파일 이동 후 편집 조회가 실패해도 성공한 탭 경로 갱신을 마친다', async () => {
    const { client, plan, a } = setup();
    await fileEditors.open(client, 1, 'api/a.ts');
    client.fsReadEditableFile.mockRejectedValueOnce(new Error('temporarily denied'));
    const result = await executeFileOperation(client, plan, [], 1);
    expect(result.items[0]?.status).toBe('committed');
    expect(a.getState().docs.map((doc) => doc.id)).toContain('file:api/b.ts');
    expect(fileEditors.get(1, 'api/a.ts')).toBeUndefined();
  });
});

describe('부분 게시와 대상 타입 변경', () => {
  it('원본 제거 실패 후에도 목적지의 실제 변경을 읽고 원본 탭은 유지한다', async () => {
    const { client, plan, a } = setup();
    await fileEditors.open(client, 1, 'api/a.ts');
    const target = await fileEditors.open(client, 1, 'api/b.ts');
    client.fsExecuteOperation.mockImplementationOnce(async () => {
      client.fsReadEditableFile.mockImplementation(async (_session, path) => ({
        kind: 'text',
        text: path.endsWith('b.ts') ? 'published copy' : 'source',
        size: 6,
        fileKey: path.endsWith('b.ts') ? 'target' : 'old',
        revision: path.endsWith('b.ts') ? '2' : '1',
        bom: false,
        lineEnding: 'lf',
      }));
      return {
        id: 'op',
        items: [
          {
            status: 'failed',
            source: '/w/api/a.ts',
            destination: '/w/api/b.ts',
            directory: false,
            error: 'copied, source retained',
          },
        ],
      };
    });
    await executeFileOperation(client, plan, [], 1);
    expect(a.getState().docs.map((doc) => doc.id)).toContain('file:api/a.ts');
    expect('state' in target && target.state.doc.toString()).toBe('published copy');
  });

  it('파일이 바이너리로 교체되면 텍스트 편집기 별칭을 해제한다', async () => {
    const { client, plan } = setup();
    await fileEditors.open(client, 1, 'api/b.ts');
    client.fsExecuteOperation.mockImplementationOnce(async () => {
      client.fsReadEditableFile.mockResolvedValue({ kind: 'binary', size: 12 });
      return {
        id: 'op',
        items: [
          {
            status: 'committed',
            source: '/external/blob',
            destination: '/w/api/b.ts',
            directory: false,
            error: null,
          },
        ],
      };
    });
    await executeFileOperation(client, { ...plan, kind: 'copy' }, [], 1);
    expect(fileEditors.get(1, 'api/b.ts')).toBeUndefined();
  });
});

describe('파일 작업 계획 (+c)', () => {
  const request: FsOperationRequest = {
    kind: 'rename',
    sources: [{ kind: 'session', session: 1, path: 'api/a.ts' }],
    destination: null,
  };

  /** 예비 계획(`op`)과 다시 만든 계획(`op-2`)을 차례로 주는 계획 요청과 취소를 단다 */
  function planning(client: IpcClient, plan: FsOperationPlan) {
    const prepare = vi
      .fn<(request: FsOperationRequest) => Promise<FsOperationPlan>>()
      .mockResolvedValueOnce(plan)
      .mockResolvedValueOnce({ ...plan, id: 'op-2' });
    const cancel = vi.fn<(id: string) => Promise<void>>(async () => {});
    return {
      prepare,
      cancel,
      client: { ...client, fsPrepareOperation: prepare, fsCancelOperation: cancel },
    };
  }

  it('영향받는 열린 문서가 없으면 예비 계획을 그대로 쓰고 취소·재계획하지 않는다', async () => {
    const { client, plan } = setup();
    const t = planning(client, plan);
    expect(await prepareFileOperation(t.client, request)).toBe(plan);
    expect(t.prepare).toHaveBeenCalledOnce();
    expect(t.cancel).not.toHaveBeenCalled();
  });

  it('영향받는 문서가 있으면 저장 확인 뒤 예비 계획을 취소하고 다시 계획한다', async () => {
    const { client, plan } = setup();
    await fileEditors.open(client, 1, 'api/a.ts');
    const t = planning(client, plan);
    expect((await prepareFileOperation(t.client, request))?.id).toBe('op-2');
    expect(t.prepare).toHaveBeenCalledTimes(2);
    expect(t.cancel).toHaveBeenCalledExactlyOnceWith('op');
    expect(t.cancel.mock.invocationCallOrder[0]).toBeLessThan(
      t.prepare.mock.invocationCallOrder[1] ?? 0,
    );
  });

  it('저장 확인에서 취소하면 예비 계획을 취소하고 계획을 돌려주지 않는다', async () => {
    const { client, plan } = setup();
    const failing = {
      ...client,
      fsSaveFile: vi.fn(
        async (): Promise<FsSaveResult> => ({ kind: 'failed', message: 'disk full' }),
      ),
    };
    const doc = (await fileEditors.open(failing, 1, 'api/a.ts')) as EditorFile;
    fileEditors.update(doc, doc.state.update({ changes: { from: 0, insert: 'draft ' } }).state);
    const t = planning(failing, plan);
    const pending = prepareFileOperation(t.client, request);
    await vi.waitFor(() => expect(useFileCloseStore.getState().pending).not.toBeNull());
    useFileCloseStore.getState().choose('cancel');
    expect(await pending).toBeNull();
    expect(t.prepare).toHaveBeenCalledOnce();
    expect(t.cancel).toHaveBeenCalledExactlyOnceWith('op');
    await fileEditors.discard();
  });
});

/** 삭제 위치 근처의 실제 항목으로 선택을 이어가는 규칙을 검증한다. */
describe('삭제 후 선택', () => {
  const rows = flattenProjectTree(
    {
      '': {
        pending: false,
        limit: null,
        load: {
          state: 'listed',
          entries: ['a.ts', 'b.ts', 'c.ts'].map((name) => ({
            name,
            kind: 'file' as const,
            size: 0,
            mtimeMs: 0,
            openable: true,
          })),
          total: 3,
          truncated: false,
          nonUtf8Names: 0,
        },
      },
    },
    { '': true },
  );
  it('중간 행은 다음 행으로, 마지막 행은 이전 행으로 이동한다', () => {
    expect(selectionAfterTrash(rows, 'b.ts', { 'b.ts': true }, ['b.ts']).selected).toBe('c.ts');
    expect(selectionAfterTrash(rows, 'c.ts', { 'c.ts': true }, ['c.ts']).selected).toBe('b.ts');
  });
  it('부분 실패의 생존 선택을 우선하고 모두 삭제하면 루트로 돌아간다', () => {
    expect(selectionAfterTrash(rows, 'b.ts', { 'a.ts': true, 'b.ts': true }, ['b.ts'])).toEqual({
      selected: 'a.ts',
      anchor: 'a.ts',
      selection: { 'a.ts': true },
    });
    expect(selectionAfterTrash(rows, 'b.ts', { 'b.ts': true }, ['a.ts', 'b.ts', 'c.ts'])).toEqual({
      selected: '',
      anchor: '',
      selection: { '': true },
    });
  });
  it('사용자가 다른 행으로 옮겼다면 선택과 범위 시작점을 보존한다', () => {
    expect(
      selectionAfterTrash(rows, 'c.ts', { 'a.ts': true, 'c.ts': true }, ['b.ts'], 'a.ts'),
    ).toEqual({ selected: 'c.ts', anchor: 'a.ts', selection: { 'a.ts': true, 'c.ts': true } });
  });
  it('삭제 폴더의 하위 항목은 다음 선택 후보에서 제외한다', () => {
    const nested = rows.map((row, index) =>
      index === 1 || index === 2 ? { ...row, id: index === 1 ? 'dir' : 'dir/child.ts' } : row,
    );
    expect(selectionAfterTrash(nested, 'dir', { dir: true }, ['dir']).selected).toBe('c.ts');
  });
});

it('성공한 폴더 이동과 삭제에만 하위 보기 설정을 반영한다', async () => {
  const { client, plan } = setup();
  sessions.mockReturnValue([]);
  setFolderMode('/w/docs', 'preview');
  setFolderMode('/w/docs/draft', 'edit');
  const directory = { source: '/w/docs', destination: '/w/manual', directory: true, error: null };
  for (const status of ['failed', 'committed'] as const) {
    client.fsExecuteOperation.mockResolvedValueOnce({
      id: plan.id,
      items: [{ ...directory, status }],
    });
    await executeFileOperation(
      client,
      { ...plan, kind: status === 'failed' ? 'move' : 'copy' },
      [],
    );
    expect(getFolderMode('/w/docs').own).toBe('preview');
    expect(getFolderMode('/w/manual').own).toBeNull();
  }
  client.fsExecuteOperation.mockResolvedValueOnce({
    id: plan.id,
    items: [{ ...directory, status: 'committed' }],
  });
  await executeFileOperation(client, plan, []);
  expect(getFolderMode('/w/docs').own).toBeNull();
  expect(getFolderMode('/w/manual').own).toBe('preview');
  expect(getFolderMode('/w/manual/draft').own).toBe('edit');
  client.fsExecuteOperation.mockResolvedValueOnce({
    id: plan.id,
    items: [{ ...directory, source: '/w/manual', destination: null, status: 'committed' }],
  });
  await executeFileOperation(client, { ...plan, kind: 'trash' }, []);
  expect(getFolderMode('/w/manual')).toMatchObject({ own: null, descendants: 0 });
});
