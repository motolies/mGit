// 비교 화면의 "로컬로 복사": 화살표를 두는 조건, 공유 편집 문서에 넣고 되돌리기, 덮어쓰기를 막는 경우, 저장하지 못한 초안을 탭으로
// 남기기. 편집 문서 저장소·워크스페이스·현재 파일 열기는 실제 것을 쓰고, 디스크와 비교 조회만 흉내 낸다
import {
  createNullClient,
  type DiffDocument,
  type FsEditableFile,
  type FsSaveResult,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComparisonDoc } from '../features/history/ComparisonDoc';
import { type EditorFile, fileEditors, fileText } from '../store/file-editor-store';
import { type Notice, notifyHub } from '../store/notify';
import { disposeWorkspace, registerWorkspace } from '../store/session-registry';
import {
  type ComparisonTarget,
  createWorkspaceStore,
  fileViewDoc,
  type WorkspaceStore,
} from '../store/workspace-store';
import { compare } from './local-compare-fixture';

/** 폴더 탭(/ws)의 저장소 /ws/repo 를 비교한다. 조회는 숨은 세션 9, 편집 문서는 탭의 세션 20 이다 */
const TAB = 20;
const HIDDEN = 9;
const state = vi.hoisted(() => ({
  client: null as unknown,
  shortcutOverrides: {},
  activeSessionId: 20 as number | null,
  sessions: { 20: { id: 20, kind: 'folder', path: '/ws' } } as Record<number, unknown>,
  tab: { id: 20, kind: 'folder' } as { id: number; kind: string } | null,
  /** 탭의 루트 (null 이면 닫힌 세션) */
  root: '/ws' as string | null,
  openDoc: (() => {}) as unknown,
  repo: {
    refs: { head: {}, labels: [] },
    status: {},
    fetch: async () => {},
    busy: false,
    lastFetchAt: null,
  },
  options: {
    ignoreWhitespace: false,
    context: 3,
    wrap: false,
    tabWidth: 4,
    fullFile: false,
    horizontalSync: true,
    highlightMode: 'word',
  },
}));
vi.mock('../store', () => ({
  useAppStore: Object.assign((select: (s: unknown) => unknown) => select(state), {
    getState: () => ({
      withRepoSession: async (_folder: number, _repo: string, run: (s: unknown) => void) => {
        run({ id: 9 });
        return true;
      },
    }),
  }),
  useSessionOf: (_id: number, select: (s: unknown) => unknown) => select(state.repo),
  useWorkspace: (select: (s: unknown) => unknown) =>
    select({
      diffMode: 'split',
      diffOptions: state.options,
      setDiffMode: () => {},
      setDiffOptions: () => {},
      openDoc: state.openDoc,
    }),
  useFileTree: () => undefined,
  useScopeSessionId: () => 9,
  useActiveTab: () => state.tab,
  useSession: () => ({}),
  getSessionStore: () => null,
}));
vi.mock('../store/session-space', async () => {
  const { dirSpace } = await import('../store/root-space');
  return {
    spaceOf: (id: number) => (id === 20 && state.root !== null ? dirSpace(state.root) : null),
    tabSpace: (_id: number, key: string) => dirSpace(key),
  };
});
vi.mock('../features/history/ComparisonCommits', () => ({ ComparisonCommits: () => null }));
vi.mock('../features/history/comparison', async () => {
  const { editorDocStamp, editorDrafts } = await import('../store/editor-drafts');
  return {
    LOCAL: '@LOCAL',
    comparisonDrafts: (root: string) => editorDrafts(root).map((d) => [d.path, d.text]),
    comparisonStamp: (root: string) => editorDocStamp(root),
  };
});

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 800,
  });
});

/** 브랜치(왼쪽)의 두 파일. 로컬은 각각 한 줄이 다르다 */
const BRANCH: Record<string, string> = {
  'a.txt': 'h\na1\nm\na2\nt\n',
  'b.txt': 'x\nbranch\n',
};
let disk: Map<string, { text: string; revision: number }>;
let save: ReturnType<typeof vi.fn<(path: string) => FsSaveResult | undefined>>;
let read: ReturnType<typeof vi.fn<(path: string) => FsEditableFile | undefined>>;
/** 비교 문서를 바꿔 주는 자리 */
let adjust: (document: DiffDocument) => DiffDocument;
let workspace: WorkspaceStore;
let notices: Notice[];
let previousHandler: ReturnType<typeof notifyHub.setHandler>;

function makeClient() {
  const local = (path: string, drafts: readonly [string, string][]) =>
    drafts.find(([at]) => at === path)?.[1] ?? disk.get(`repo/${path}`)?.text ?? '';
  const documentOf = (path: string, text: string) =>
    adjust(renamed(compare(BRANCH[path] ?? '', text), path));
  return {
    ...createNullClient(),
    resolveRevision: vi.fn(async () => 'a'.repeat(40)),
    compareRefs: vi.fn(async () => [
      { path: 'a.txt', oldPath: null, change: { kind: 'modified' as const } },
    ]),
    compareFileDiffDocument: vi.fn(async () =>
      documentOf('a.txt', disk.get('repo/a.txt')?.text ?? ''),
    ),
    compareLocalFiles: vi.fn(
      async (_session: number, base: string, drafts: [string, string][]) => ({
        base,
        files: Object.keys(BRANCH)
          .filter((path) => local(path, drafts) !== BRANCH[path])
          .map((path) => ({ path, oldPath: null, change: { kind: 'modified' as const } })),
      }),
    ),
    compareLocalDocument: vi.fn(
      async (_session: number, _base: string, path: string, draft: string | null) =>
        documentOf(path, draft ?? disk.get(`repo/${path}`)?.text ?? ''),
    ),
    fsReadEditableFile: vi.fn(async (_session: number, path: string): Promise<FsEditableFile> => {
      const forced = read(path);
      if (forced) return forced;
      const file = disk.get(path);
      if (!file) return { kind: 'missing' };
      return {
        kind: 'text',
        text: file.text,
        size: file.text.length,
        fileKey: `key-${path}`,
        revision: String(file.revision),
        bom: false,
        lineEnding: 'lf',
      };
    }),
    fsSaveFile: vi.fn(
      async (
        _session: number,
        path: string,
        expected: string,
        text: string,
      ): Promise<FsSaveResult> => {
        const forced = save(path);
        if (forced) return forced;
        const file = disk.get(path);
        if (!file || String(file.revision) !== expected) return { kind: 'conflict' };
        disk.set(path, { text, revision: file.revision + 1 });
        return { kind: 'saved', revision: String(file.revision + 1) };
      },
    ),
  };
}
let client: ReturnType<typeof makeClient>;

/** 비교 문서의 경로를 바꾼다 */
function renamed(document: DiffDocument, path: string): DiffDocument {
  return {
    ...document,
    diff: { ...document.diff, oldPath: path, newPath: path },
    old: { ...document.old, path },
    new: { ...document.new, path },
  };
}

const target = (over: Partial<ComparisonTarget> = {}): ComparisonTarget => ({
  kind: 'comparison',
  repoPath: '/ws/repo',
  repoName: 'repo',
  session: HIDDEN,
  a: 'feature',
  b: '@LOCAL',
  threeDot: false,
  ...over,
});

beforeEach(() => {
  disk = new Map([
    ['repo/a.txt', { text: 'h\nb1\nm\nb2\nt\n', revision: 1 }],
    ['repo/b.txt', { text: 'x\nlocal\n', revision: 1 }],
  ]);
  save = vi.fn();
  read = vi.fn();
  adjust = (document) => document;
  client = makeClient();
  state.client = client;
  state.tab = { id: TAB, kind: 'folder' };
  state.root = '/ws';
  workspace = createWorkspaceStore('folder');
  registerWorkspace(TAB, workspace);
  state.openDoc = workspace.getState().openDoc;
  notices = [];
  previousHandler = notifyHub.setHandler((notice) => notices.push(notice));
});
afterEach(async () => {
  cleanup();
  await wait();
  notifyHub.setHandler(previousHandler);
  await fileEditors.discard(TAB);
  fileEditors.releaseSession(TAB);
  disposeWorkspace(TAB);
});

const wait = (ms = 0) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const grid = (name = 'a.txt') => screen.findByRole('grid', { name });
const arrows = () =>
  screen.queryAllByRole<HTMLButtonElement>('button', { name: S.comparison.copyBlock });
const undoButton = () =>
  screen.queryByRole<HTMLButtonElement>('button', { name: S.comparison.copyUndo });
/** 비교를 열고 화살표가 켜질 때까지 기다린다 */
async function open(doc = target()) {
  const view = render(<ComparisonDoc doc={doc} />);
  await grid();
  await waitFor(() => expect(arrows().some((el) => !el.disabled)).toBe(true));
  return view;
}
async function copy(n = 0) {
  fireEvent.click(arrows()[n] as HTMLElement);
  await wait();
}
/** 파일 탭의 별칭으로 연 문서 */
const shared = (path = 'repo/a.txt') => fileEditors.get(TAB, path);
async function openShared(path = 'repo/a.txt'): Promise<EditorFile> {
  const doc = await fileEditors.open(client, TAB, path);
  if (!('fileKey' in doc)) throw new Error('텍스트가 아니다');
  return doc;
}
const titles = () => notices.map((notice) => notice.title);

describe('화살표를 두는 조건', () => {
  it('오른쪽이 로컬이면 변경마다 하나, 브랜치끼리 비교하면 없다', async () => {
    await open();
    expect(arrows()).toHaveLength(2);
    expect(arrows()[0]?.title).toBe(S.comparison.copyBlock);
    cleanup();
    render(<ComparisonDoc doc={target({ b: 'main' })} />);
    await grid();
    expect(arrows()).toHaveLength(0);
  });

  it.each<[string, (document: DiffDocument) => DiffDocument]>([
    ['왼쪽에만 있는 파일', (d) => ({ ...d, new: { ...d.new, path: null } })],
    ['오른쪽에만 있는 파일', (d) => ({ ...d, old: { ...d.old, path: null } })],
    ['줄 수 한도', (d) => ({ ...d, limitReason: 'line-limit' })],
    ['심볼릭 링크·서브모듈', (d) => ({ ...d, limitReason: 'unsupported-file-type' })],
    ['원문 없음', (d) => ({ ...d, old: { ...d.old, content: null } })],
    ['비 UTF-8', (d) => ({ ...d, diff: { ...d.diff, nonUtf8: true } })],
    ['잘린 diff', (d) => ({ ...d, diff: { ...d.diff, truncated: true } })],
    ['파일 종류가 바뀜', (d) => ({ ...d, diff: { ...d.diff, change: { kind: 'typeChanged' } } })],
  ])('%s 이면 없다', async (_name, change) => {
    adjust = change;
    render(<ComparisonDoc doc={target()} />);
    await grid();
    await wait(30);
    expect(arrows()).toHaveLength(0);
  });

  it('바이너리와 이 탭에서 열 수 없는 파일에는 없다', async () => {
    adjust = (d) => ({ ...d, diff: { ...d.diff, binary: { oldSize: 1, newSize: 2 } } });
    render(<ComparisonDoc doc={target()} />);
    await screen.findByText(S.diff.binary(1, 2));
    expect(arrows()).toHaveLength(0);
    cleanup();
    adjust = (d) => d;
    // 탭의 루트 밖에 있는 저장소
    state.root = '/elsewhere';
    render(<ComparisonDoc doc={target()} />);
    await grid();
    expect(arrows()).toHaveLength(0);
    cleanup();
    state.root = null;
    render(<ComparisonDoc doc={target()} />);
    await grid();
    expect(arrows()).toHaveLength(0);
  });

  it('읽는 동안은 화살표가 사라지지 않고 꺼진다', async () => {
    await open();
    let finish: () => void = () => {};
    client.resolveRevision.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = () => resolve('a'.repeat(40));
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: S.comparison.refresh }));
    await wait();
    expect(arrows().map((el) => el.disabled)).toEqual([true, true]);
    await act(async () => finish());
    await waitFor(() => expect(arrows().map((el) => el.disabled)).toEqual([false, false]));
  });
});

describe('복사와 되돌리기', () => {
  it('탭의 별칭으로 연 편집 문서에 넣고, 비교가 따라오며, 1초 뒤 저장된다', async () => {
    await open();
    await copy();
    const doc = shared();
    expect(doc && fileText(doc)).toBe('h\na1\nm\nb2\nt\n');
    expect(doc?.status).toBe('pending');
    // 조회는 숨은 세션으로, 편집은 탭의 세션으로
    expect(client.compareLocalDocument.mock.lastCall?.[0]).toBe(HIDDEN);
    expect(client.fsReadEditableFile).toHaveBeenCalledWith(TAB, 'repo/a.txt');
    // 남은 변경 하나만 화살표가 있다 (화살표는 다시 조회가 끝난 뒤 켜진다)
    await waitFor(() => expect(arrows().map((el) => el.disabled)).toEqual([false]));
    expect(screen.getByText(S.comparison.copied('a.txt'))).toBeTruthy();
    expect(undoButton()?.disabled).toBe(false);
    await wait(1100);
    expect(disk.get('repo/a.txt')?.text).toBe('h\na1\nm\nb2\nt\n');
    expect(client.fsSaveFile.mock.lastCall?.slice(0, 2)).toEqual([TAB, 'repo/a.txt']);
    // 저장한 뒤에도 되돌릴 수 있다
    expect(undoButton()?.disabled).toBe(false);
    expect(titles()).toEqual([]);
  });

  it('복사하면 기다리지 않고 다시 조회하고, 끝날 때까지 다른 화살표를 막는다. 되돌린 뒤도 바로 조회한다', async () => {
    await open();
    const calls = () => client.compareLocalFiles.mock.calls.length;
    let finish: () => void = () => {};
    const before = calls();
    const answer = client.compareLocalFiles.getMockImplementation();
    client.compareLocalFiles.mockImplementationOnce(
      (...args) =>
        new Promise((resolve) => {
          finish = () => resolve(answer?.(...args) as never);
        }),
    );
    await copy();
    // 초안 신호를 묶는 300ms 를 기다리지 않는다
    expect(calls()).toBe(before + 1);
    expect(arrows().every((el) => el.disabled)).toBe(true);
    await act(async () => finish());
    await waitFor(() => expect(arrows().map((el) => el.disabled)).toEqual([false]));
    await wait(400);
    const settled = calls();
    fireEvent.click(undoButton() as HTMLElement);
    await wait();
    expect(calls()).toBe(settled + 1);
  });

  it('되돌리기는 그 복사만 되돌리고 알림을 지운다', async () => {
    await open();
    await copy();
    await waitFor(() => expect(arrows().map((el) => el.disabled)).toEqual([false]));
    await copy();
    const doc = shared();
    expect(doc && fileText(doc)).toBe('h\na1\nm\na2\nt\n');
    fireEvent.click(undoButton() as HTMLElement);
    await wait();
    expect(doc && fileText(doc)).toBe('h\na1\nm\nb2\nt\n');
    expect(undoButton()).toBeNull();
    await waitFor(() => expect(arrows()).toHaveLength(1));
  });

  it('그 뒤에 다른 편집이 있으면 되돌리기가 꺼진다', async () => {
    await open();
    await copy();
    const doc = shared() as EditorFile;
    act(() =>
      fileEditors.update(doc, doc.state.update({ changes: { from: 0, insert: 'X' } }).state),
    );
    expect(undoButton()?.disabled).toBe(true);
    fireEvent.click(undoButton() as HTMLElement);
    expect(fileText(doc)).toBe('Xh\na1\nm\nb2\nt\n');
  });

  it('파일의 마지막 변경을 복사해 다음 파일로 넘어가도 되돌릴 수 있다', async () => {
    await open();
    await copy();
    await waitFor(() => expect(arrows().map((el) => el.disabled)).toEqual([false]));
    await copy();
    await grid('b.txt');
    expect(screen.getByText(S.comparison.copied('a.txt'))).toBeTruthy();
    fireEvent.click(undoButton() as HTMLElement);
    await wait();
    const doc = shared();
    expect(doc && fileText(doc)).toBe('h\na1\nm\nb2\nt\n');
  });

  it('다른 파일에 복사하면 앞 파일은 저장을 마치고 놓는다', async () => {
    await open();
    await copy();
    await waitFor(() => expect(arrows().map((el) => el.disabled)).toEqual([false]));
    fireEvent.click(screen.getByRole('button', { name: S.diff.nextFile }));
    await grid('b.txt');
    await waitFor(() => expect(arrows().some((el) => !el.disabled)).toBe(true));
    await copy();
    await waitFor(() => expect(disk.get('repo/a.txt')?.text).toBe('h\na1\nm\nb2\nt\n'));
    await waitFor(() => expect(shared()).toBeUndefined());
    expect(shared('repo/b.txt')).toBeDefined();
    expect(screen.getByText(S.comparison.copied('b.txt'))).toBeTruthy();
  });

  it('다른 파일의 복사가 거절돼도, 놓은 앞 파일의 되돌리기를 남기지 않는다', async () => {
    const b = await openShared('repo/b.txt');
    await open();
    await copy();
    await waitFor(() => expect(arrows().map((el) => el.disabled)).toEqual([false]));
    const a = shared() as EditorFile;
    fireEvent.click(screen.getByRole('button', { name: S.diff.nextFile }));
    await grid('b.txt');
    await waitFor(() => expect(arrows().some((el) => !el.disabled)).toBe(true));
    b.composing = true;
    await copy();
    b.composing = false;
    expect(titles()).toEqual([S.comparison.copyBlocked]);
    await waitFor(() => expect(shared()).toBeUndefined());
    expect(undoButton()).toBeNull();
    expect(screen.queryByText(S.comparison.copied('a.txt'))).toBeNull();
    // 저장된 내용은 그대로다
    expect(disk.get('repo/a.txt')?.text).toBe('h\na1\nm\nb2\nt\n');
    expect(fileText(a)).toBe('h\na1\nm\nb2\nt\n');
  });

  it('저장하지 않은 편집이 있는 파일은 그 초안 위에 넣고, 열린 탭과 같은 문서다', async () => {
    act(() =>
      workspace.getState().openDoc(
        fileViewDoc({
          path: 'repo/a.txt',
          name: 'a.txt',
          repoPath: '/ws/repo',
          repoName: 'repo',
        }),
        'pinned',
      ),
    );
    const doc = await openShared();
    fileEditors.update(doc, doc.state.update({ changes: { from: 0, insert: '초안\n' } }).state);
    const view = await open();
    const texts = arrows().length;
    expect(texts).toBeGreaterThan(0);
    // 첫 변경은 초안 줄(오른쪽에만 있음)이고, 둘째가 b1 이다
    await copy(1);
    expect(shared()).toBe(doc);
    expect(fileText(doc)).toBe('초안\nh\na1\nm\nb2\nt\n');
    view.unmount();
    await wait();
    // 탭이 열려 있으므로 놓지 않는다
    expect(shared()).toBe(doc);
  });
});

describe('덮어쓰지 않는다', () => {
  it('조회 뒤 로컬이 바뀌었으면 넣지 않고 다시 조회해 알린다', async () => {
    await open();
    disk.set('repo/a.txt', { text: 'h\n밖에서 고침\nm\nb2\nt\n', revision: 2 });
    const queries = client.compareLocalFiles.mock.calls.length;
    await copy();
    expect(titles()).toEqual([S.comparison.copyStale]);
    expect(client.compareLocalFiles.mock.calls.length).toBe(queries + 1);
    expect(undoButton()).toBeNull();
    const doc = shared();
    expect(doc && fileText(doc)).toBe('h\n밖에서 고침\nm\nb2\nt\n');
    expect(doc?.dirty).toBe(false);
    await waitFor(() => expect(screen.getByRole('grid').textContent).toContain('밖에서 고침'));
    // 다시 누르면 새 내용 위에 넣는다
    await waitFor(() => expect(arrows().some((el) => !el.disabled)).toBe(true));
    await copy();
    expect(doc && fileText(doc)).toBe('h\na1\nm\nb2\nt\n');
  });

  it('조회 뒤 편집기에서 고친 것도 덮어쓰지 않는다', async () => {
    await open();
    const doc = await openShared();
    fileEditors.update(
      doc,
      doc.state.update({ changes: { from: 2, to: 4, insert: '고침' } }).state,
    );
    await copy();
    expect(titles()).toEqual([S.comparison.copyStale]);
    expect(fileText(doc)).toBe('h\n고침\nm\nb2\nt\n');
  });

  it.each(['mutationLocked', 'composing', 'conflict', 'error'] as const)(
    '%s 이면 넣지 않고 알린다',
    async (kind) => {
      const doc = await openShared();
      await open();
      if (kind === 'mutationLocked') doc.mutationLocked = true;
      else if (kind === 'composing') doc.composing = true;
      else doc.status = kind;
      await copy();
      expect(titles()).toEqual([S.comparison.copyBlocked]);
      expect(fileText(doc)).toBe('h\nb1\nm\nb2\nt\n');
      expect(undoButton()).toBeNull();
      doc.mutationLocked = false;
      doc.composing = false;
      doc.status = 'saved';
    },
  );

  it('편집기로 열 수 없는 파일(줄 끝이 섞임)이나 읽지 못한 파일도 넣지 않고 알린다', async () => {
    await open();
    read.mockReturnValue({
      kind: 'mixedLineEndings',
      revision: '1',
      text: 'x\r\ny\n',
      size: 5,
      lf: 1,
      crlf: 1,
      cr: 0,
    });
    await copy();
    expect(titles()).toEqual([S.comparison.copyBlocked]);
    read.mockImplementation(() => {
      throw new Error('읽기 실패');
    });
    await copy();
    expect(notices.at(-1)).toMatchObject({ kind: 'error', title: S.comparison.copyBlocked });
    expect(client.fsSaveFile).not.toHaveBeenCalled();
  });

  it('줄 끝만 다르면 넣을 것이 없다고 알린다', async () => {
    BRANCH['a.txt'] = 'h\r\nb1\r\nm\r\nb2\r\nt\r\n';
    try {
      await open();
      await copy();
      expect(titles()).toEqual([S.comparison.copySame]);
      expect(shared()?.dirty).toBe(false);
    } finally {
      BRANCH['a.txt'] = 'h\na1\nm\na2\nt\n';
    }
  });

  it('복사한 뒤 밖에서 바뀐 파일은 저장 충돌이 되고 덮어쓰지 않는다', async () => {
    await open();
    await copy();
    disk.set('repo/a.txt', { text: '밖에서 고침\n', revision: 5 });
    await wait(1100);
    expect(shared()?.status).toBe('conflict');
    expect(disk.get('repo/a.txt')?.text).toBe('밖에서 고침\n');
    expect(undoButton()?.disabled).toBe(true);
  });
});

describe('초안을 잃지 않는다', () => {
  it('화면이 사라지면 저장을 마치고 놓는다', async () => {
    const view = await open();
    await copy();
    view.unmount();
    await wait();
    expect(disk.get('repo/a.txt')?.text).toBe('h\na1\nm\nb2\nt\n');
    expect(shared()).toBeUndefined();
    expect(titles()).toEqual([]);
  });

  it.each([
    ['저장 실패', { kind: 'failed', message: 'disk full' } as const],
    ['충돌', { kind: 'conflict' } as const],
  ])(
    '폴더 탭에서 %s 이면 놓지 않고 그 파일을 이 탭의 고정 탭으로 열어 남긴다',
    async (_name, result) => {
      const view = await open();
      await copy();
      save.mockReturnValue(result);
      view.unmount();
      await wait();
      const doc = shared();
      expect(doc && fileText(doc)).toBe('h\na1\nm\nb2\nt\n');
      // 비교는 숨은 세션이지만 초안은 폴더 탭의 워크스페이스에 파일 탭으로 보인다
      expect(workspace.getState().docs).toContainEqual(
        expect.objectContaining({
          id: 'file:repo/a.txt',
          kind: 'file',
          pinned: true,
          path: 'repo/a.txt',
          repoPath: '/ws/repo',
        }),
      );
      expect(titles()).toEqual([S.find.kept]);
      expect(disk.get('repo/a.txt')?.text).toBe('h\nb1\nm\nb2\nt\n');
    },
  );

  it('놓는 동안 이름이 바뀐 파일은 지금 이름의 탭으로 남긴다', async () => {
    const view = await open();
    await copy();
    act(() =>
      fileEditors.renameSources(TAB, (path) => (path === 'repo/a.txt' ? 'repo/dir/new.txt' : null)),
    );
    view.unmount();
    await wait();
    expect(workspace.getState().docs.map((doc) => doc.id)).toContain('file:repo/dir/new.txt');
  });

  it('이미 잡은 파일에 복사하자마자 화면이 사라지면, 놓은 문서에 넣지 않는다', async () => {
    const view = await open();
    await copy();
    const doc = shared() as EditorFile;
    await act(async () => void (await fileEditors.flush(TAB, 'repo/a.txt')));
    await waitFor(() => expect(arrows().map((el) => el.disabled)).toEqual([false]));
    fireEvent.click(arrows()[0] as HTMLElement);
    view.unmount();
    await wait();
    expect(shared()).toBeUndefined();
    expect(fileText(doc)).toBe('h\na1\nm\nb2\nt\n');
    expect(disk.get('repo/a.txt')?.text).toBe('h\na1\nm\nb2\nt\n');
  });

  it('여는 동안 화면이 사라지면 넣지 않고 놓는다', async () => {
    const view = await open();
    let finish: () => void = () => {};
    client.fsReadEditableFile.mockImplementationOnce(
      () =>
        new Promise<FsEditableFile>((resolve) => {
          finish = () =>
            resolve({
              kind: 'text',
              text: 'h\nb1\nm\nb2\nt\n',
              size: 10,
              fileKey: 'key-repo/a.txt',
              revision: '1',
              bom: false,
              lineEnding: 'lf',
            });
        }),
    );
    fireEvent.click(arrows()[0] as HTMLElement);
    view.unmount();
    await act(async () => finish());
    await wait();
    expect(shared()).toBeUndefined();
    expect(client.fsSaveFile).not.toHaveBeenCalled();
  });
});
