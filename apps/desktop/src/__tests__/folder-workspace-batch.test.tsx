import {
  type BatchResult,
  createNullClient,
  type FileState,
  type FolderSettings,
  type FsDirListing,
  type FsEntry,
  type IpcClient,
  type RepoChanges,
  type RepoSummary,
  type StatusEntry,
} from '@mgit/ipc';
import { formatShortcut, formatTime, S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppBody } from '../App';
import { defaultShortcut } from '../command-keymap';
import { Toasts } from '../components/Toasts';
import { commandSourceOf } from '../features/workspace/editor-hints';
import { Toolbar } from '../layout/Toolbar';
import { getFolderStore, getWorkspaceStore, useAppStore } from '../store';
import { DEFAULT_DOCK, type SessionMeta } from '../store/app-store';
import { createFolderStore } from '../store/folder-store';
import {
  clearSessionRegistry,
  disposeFolder,
  disposeWorkspace,
  registerFolder,
  registerWorkspace,
} from '../store/session-registry';
import { createWorkspaceStore } from '../store/workspace-store';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

vi.mock('@mgit/terminal', () => ({ TerminalView: () => <div data-testid="term" /> }));
vi.mock('../features/home/HomeScreen', () => ({ HomeScreen: () => <div data-testid="home" /> }));
vi.mock('@mgit/graph-view', async (orig) => ({
  ...(await orig<typeof import('@mgit/graph-view')>()),
  GraphView: () => <div data-testid="graph-view" />,
}));

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 1200 });
});

const FOLDER_ID = 71;
const ROOT = '/f';
const NAMES = ['api', 'auth', 'web'];
const pathOf = (name: string) => `${ROOT}/${name}`;

/** 항목 하나 */
function entry(name: string, kind: FsEntry['kind'] = 'file'): FsEntry {
  return { name, kind, size: 10, mtimeMs: 0, openable: kind === 'file' };
}

const LAYOUT: Record<string, FsEntry[]> = {
  '': [...NAMES.map((n) => entry(n, 'dir')), entry('docs', 'dir'), entry('README.md')],
  api: [entry('src', 'dir'), entry('pom.xml')],
  'api/src': [entry('Main.java'), entry('New.java'), entry('Facet.kt')],
  auth: [entry('notes.md')],
  web: [entry('index.ts')],
  docs: [entry('guide.md')],
};

/** 요약 한 줄. api 는 보낼 commit 3개, auth 는 업스트림 없음, web 은 보낼 것 없음 */
function summary(name: string, ahead: number | null): RepoSummary {
  return {
    path: pathOf(name),
    name,
    kind: 'standalone',
    color: 0,
    branch: 'main',
    detached: false,
    changed: 0,
    conflicted: 0,
    ahead,
    behind: ahead === null ? null : 0,
    op: null,
    lastFetch: null,
    error: null,
    ...(ahead === null ? {} : { upstream: 'origin/main' }),
    ...(ahead !== null && ahead > 0 ? { pushTarget: 'origin/main' } : {}),
  };
}

const SUMMARIES = [summary('api', 3), summary('auth', null), summary('web', 0)];

/** 상태 엔트리 */
function st(path: string, index: FileState, worktree: FileState, conflict = false): StatusEntry {
  return {
    path,
    origPath: null,
    index,
    worktree,
    submodule: null,
    conflict: conflict ? 'bothModified' : null,
    renameScore: null,
  };
}

const CHANGES: RepoChanges[] = [
  {
    path: pathOf('api'),
    name: 'api',
    branch: 'main',
    entries: [
      st('src/Main.java', 'modified', 'unmodified'),
      st('src/New.java', 'added', 'unmodified'),
      st('src/Facet.kt', 'unmerged', 'unmerged', true),
      st('pom.xml', 'untracked', 'untracked'),
    ],
    summary: {
      staged: 1,
      unstaged: 1,
      untracked: 1,
      conflicted: 1,
      ahead: 3,
      behind: 0,
      stashCount: 0,
      upstream: 'origin/main',
    },
  },
];

const SETTINGS: FolderSettings = {
  exclude: [],
  pullMode: 'ffOnly',
  concurrency: 4,
  autoRefreshSecs: 0,
  worktreeRoot: null,
};

const RESULT: BatchResult = {
  label: '일괄 fetch',
  results: [],
  succeeded: 3,
  skipped: 0,
  failed: 0,
};

/** 폴더 탭을 등록하고 툴바·앱 본문을 그린다 */
async function mount(overrides: Partial<IpcClient> = {}) {
  const folderBatch = vi.fn<IpcClient['folderBatch']>(async () => RESULT);
  const folderSettingsSet = vi.fn<IpcClient['folderSettingsSet']>(async () => {});
  const client: IpcClient = {
    ...createNullClient(),
    folderSummaries: async () => SUMMARIES,
    folderChanges: async () => CHANGES,
    folderSettings: async () => SETTINGS,
    folderSettingsSet,
    folderBatch,
    fsListDir: async (_session, dir): Promise<FsDirListing> => ({
      kind: 'listed',
      entries: LAYOUT[dir] ?? [],
      total: LAYOUT[dir]?.length ?? 0,
      truncated: false,
      nonUtf8Names: 0,
    }),
    ...overrides,
  };
  registerFolder(
    FOLDER_ID,
    createFolderStore(
      {
        session: FOLDER_ID,
        path: ROOT,
        repos: NAMES.map((n) => ({ path: pathOf(n), kind: 'standalone' })),
      },
      client,
    ),
  );
  registerWorkspace(FOLDER_ID, createWorkspaceStore('folder'));
  const meta: SessionMeta = { id: FOLDER_ID, kind: 'folder', path: ROOT, name: 'f', parent: null };
  act(() => {
    useAppStore.setState({
      sessions: { [FOLDER_ID]: meta },
      sessionOrder: [FOLDER_ID],
      activeSessionId: FOLDER_ID,
      dock: DEFAULT_DOCK,
      leftTool: 'project',
      toasts: [],
    });
  });
  render(
    <>
      <Toolbar />
      <AppBody commands={commandSourceOf(() => [])} />
    </>,
  );
  await tick();
  return { folderBatch, folderSettingsSet };
}

/** 영역 */
const area = (name: string) =>
  within(document.querySelector<HTMLElement>(`[data-panel="${name}"]`) as HTMLElement);
/** 이름으로 트리 행 */
const row = (name: string) =>
  area('project')
    .getAllByRole('treeitem')
    .find((r) => r.querySelector('span[title]')?.textContent === name) as HTMLElement;
/** 트리에서 고른 행 이름 (우클릭 메뉴가 열려 나머지가 aria-hidden 이어도 본다) */
const treeSelected = () =>
  area('project')
    .getAllByRole('treeitem', { hidden: true })
    .filter((r) => r.getAttribute('aria-selected') === 'true')
    .map((r) => r.querySelector('span[title]')?.textContent);
/** 개요 표에서 체크된 저장소 이름 */
const overviewChecked = () =>
  NAMES.filter(
    (n) =>
      area('editor').getByRole<HTMLInputElement>('checkbox', { name: S.folder.selectRepo(n) })
        .checked,
  );
/** 맨 위 툴바 (먼저 그린 header) */
const toolbar = () => within(document.querySelector('header') as HTMLElement);
/** 툴바의 버튼 */
const toolbarButton = (op: string, scope: string) =>
  toolbar().getByRole<HTMLButtonElement>('button', { name: S.folder.batch.withScope(op, scope) });
const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]');
const fileTree = () => getFolderStore(FOLDER_ID)?.getState().fileTree.getState();

beforeEach(() => {
  localStorage.clear();
  installDialogStub();
});

afterEach(() => {
  cleanup();
  removeDialogStub();
  act(() =>
    useAppStore.setState({
      sessions: {},
      sessionOrder: [],
      activeSessionId: null,
      dock: DEFAULT_DOCK,
      toasts: [],
    }),
  );
  disposeFolder(FOLDER_ID);
  disposeWorkspace(FOLDER_ID);
  clearSessionRegistry();
});

describe('개요 필터와 일괄 대상', () => {
  const t = S.folder.batch;
  const search = () =>
    area('editor').getByRole<HTMLInputElement>('textbox', { name: S.folder.branchFilter });
  const button = (name: string) => area('editor').getByRole<HTMLButtonElement>('button', { name });

  it('개요 밖의 대상은 먼저 확인하고 보이는 저장소만 명시 경로로 넘긴다', async () => {
    const { folderBatch } = await mount();
    fireEvent.click(button(S.folder.filter.ahead));
    fireEvent.click(button(t.pull));
    expect(folderBatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: S.folder.batch.targetDialog.visible(1) }));
    await tick();
    expect(folderBatch).toHaveBeenCalledWith(FOLDER_ID, { kind: 'pull' }, [pathOf('api')]);
  });

  it('확인 중 선택이 모두 숨겨지면 다시 묻고 취소 때 빈 경로로 실행하지 않는다', async () => {
    const { folderBatch } = await mount();
    fireEvent.click(button(S.folder.filter.ahead));
    fireEvent.click(toolbarButton(S.remote.pull, [t.allRepos(3), t.hidden(2)].join(' · ')));
    act(() =>
      getFolderStore(FOLDER_ID)
        ?.getState()
        .setSelected([pathOf('auth')]),
    );
    fireEvent.click(screen.getByRole('button', { name: S.folder.batch.targetDialog.visible(1) }));
    await tick();
    expect(folderBatch).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: S.folder.batch.targetDialog.total(1) })).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: S.folder.batch.targetDialog.visible(0) }),
    ).toBeNull();
    fireEvent.click(
      within(document.querySelector('dialog[open]') as HTMLElement).getByRole('button', {
        name: S.confirm.cancel,
      }),
    );
    await tick();
    expect(folderBatch).not.toHaveBeenCalled();
  });

  it('검색 결과가 비어도 전체 실행을 명시적으로 확인하면 확인한 경로들만 넘긴다', async () => {
    const { folderBatch } = await mount();
    fireEvent.change(search(), { target: { value: 'no-match' } });
    fireEvent.click(button(t.pull));
    expect(folderBatch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: S.folder.batch.targetDialog.total(3) }));
    await tick();
    expect(folderBatch).toHaveBeenCalledWith(FOLDER_ID, { kind: 'pull' }, NAMES.map(pathOf));
  });

  it('실패 알림은 기록을 열어 해당 줄에 초점을 두고 삭제된 기록은 열지 않는다', async () => {
    await mount({
      folderBatch: async () => ({
        ...RESULT,
        failed: 1,
        results: [
          { name: 'api', path: pathOf('api'), ok: false, skipped: null, message: 'failed' },
        ],
      }),
    });
    render(<Toasts />);
    fireEvent.click(button(t.fetch));
    await tick();
    const toast = useAppStore.getState().toasts.at(-1);
    expect(toast?.persistent).toBe(true);
    expect(screen.getByRole('alert').textContent).not.toContain('api: failed');
    expect(toast?.task).toMatchObject({ folderId: FOLDER_ID, taskId: 1 });
    fireEvent.click(screen.getByRole('button', { name: S.folder.batch.targetDialog.history }));
    await tick();
    expect(document.activeElement?.getAttribute('aria-controls')).toBe('task-history-1');
    expect(useAppStore.getState().toasts).toHaveLength(0);
    act(() => getFolderStore(FOLDER_ID)?.getState().clearTaskHistory());
    expect(useAppStore.getState().openTask({ folderId: FOLDER_ID, taskId: 1 })).toBe(false);
  });

  it('표에 보이는 오류 저장소도 상단과 개요에 같은 미확인 수를 표시한다', async () => {
    await mount({
      folderSummaries: async () =>
        SUMMARIES.map((r, index) => (index === 0 ? { ...r, error: 'status failed' } : r)),
    });
    expect(area('editor').getByText(t.unknown(1))).toBeTruthy();
    expect(toolbarButton(S.remote.pull, [t.allRepos(3), t.unknown(1)].join(' · '))).toBeTruthy();
  });

  it('닫힌 보조 창의 실행 알림은 현재 창을 전환하지 않고, 알림이 쌓여도 최근 알림을 노출한다', async () => {
    await mount();
    render(<Toasts />);
    const stack = screen.getByRole('status', { name: S.notify.region });
    Object.defineProperty(stack, 'scrollHeight', { value: 920 });
    act(() => {
      for (let i = 0; i < 7; i++)
        useAppStore.getState().notice({ kind: 'error', persistent: true, title: String(i) });
    });
    expect(stack.scrollTop).toBe(920);
    expect(within(stack).getAllByRole('alert')).toHaveLength(7);
    fireEvent.click(button(t.fetch));
    await tick();
    const windows = useAppStore.getState().rootWindows;
    const dock = useAppStore.getState().dock;
    try {
      act(() => useAppStore.setState({ rootWindows: { [FOLDER_ID]: 'closed' } }));
      expect(useAppStore.getState().openTask({ folderId: FOLDER_ID, taskId: 1 })).toBe(false);
      expect(useAppStore.getState().dock).toBe(dock);
    } finally {
      act(() => useAppStore.setState({ rootWindows: windows }));
    }
  });

  it('선택이 없으면 필터 밖도 대상이며 검색은 추가 조회 없이 Esc로 해제된다', async () => {
    const folderSummaries = vi.fn(async () => SUMMARIES);
    const { folderBatch } = await mount({ folderSummaries });
    folderSummaries.mockClear();
    fireEvent.change(search(), { target: { value: 'MAIN' } });
    fireEvent.click(area('editor').getByRole('checkbox', { name: S.folder.exactBranch }));
    expect(area('editor').getByText(t.hidden(3))).toBeTruthy();
    expect(area('editor').getByText(S.folder.noMatches)).toBeTruthy();
    expect(area('editor').queryByText(S.folder.empty)).toBeNull();
    expect(area('editor').queryByText(t.keepVisible)).toBeNull();
    fireEvent.keyDown(search(), { key: 'Escape', shiftKey: true });
    expect(search().value).toBe('MAIN');
    fireEvent.keyDown(search(), { key: 'Escape' });
    expect(search().value).toBe('');
    expect(area('editor').queryByText(t.hidden(3))).toBeNull();
    fireEvent.click(button(S.folder.filter.ahead));
    expect(area('editor').getByText(t.hidden(2))).toBeTruthy();
    expect(folderSummaries).not.toHaveBeenCalled();
    fireEvent.click(button(t.fetch));
    await tick();
    expect(folderBatch).toHaveBeenCalledWith(FOLDER_ID, { kind: 'fetch', prune: true }, []);
  });

  it('동명 저장소를 경로로 구별하고 보이는 선택만 남겨도 일반 파일은 유지한다', async () => {
    await mount({ folderSummaries: async () => SUMMARIES.map((s) => ({ ...s, name: 'service' })) });
    for (const name of ['README.md', 'api', 'auth', 'web'])
      fireEvent.click(row(name), { metaKey: true });
    fireEvent.click(button(S.folder.filter.ahead));
    fireEvent.click(button(t.showTargets));
    const list = within(area('editor').getByRole('list'));
    expect(list.getAllByText('service')).toHaveLength(2);
    expect(list.getByText('/f/auth')).toBeTruthy();
    expect(list.getByText('/f/web')).toBeTruthy();
    fireEvent.click(button(t.keepVisible));
    expect(treeSelected()).toEqual(['api', 'README.md']);
    expect(area('editor').queryByText(t.hidden(2))).toBeNull();
  });

  it('전부 숨겨졌거나 일부 요약을 읽지 못한 선택은 정리하지 않는다', async () => {
    await mount({ folderSummaries: async () => SUMMARIES.slice(0, 2) });
    fireEvent.click(row('auth'), { metaKey: true });
    fireEvent.click(button(S.folder.filter.ahead));
    expect(button(t.keepVisible).disabled).toBe(true);
    fireEvent.click(row('api'), { metaKey: true });
    expect(button(t.keepVisible).disabled).toBe(false);
    fireEvent.click(row('web'), { metaKey: true });
    expect(button(t.keepVisible).disabled).toBe(true);
    expect(area('editor').getByText(t.unknown(1))).toBeTruthy();
    expect(treeSelected()).toEqual(['api', 'auth', 'web']);
  });

  it('첫 요약이 오기 전에는 상태 미확인과 목록 단추를 그리지 않고, 읽기에 실패하면 그린다', async () => {
    let fail!: (reason: unknown) => void;
    const pending = new Promise<RepoSummary[]>((_, reject) => {
      fail = reject;
    });
    await mount({ folderSummaries: () => pending });
    expect(button(t.fetch)).toBeTruthy();
    expect(area('editor').queryByText(t.unknown(NAMES.length))).toBeNull();
    expect(area('editor').queryByRole('button', { name: t.showTargets })).toBeNull();
    fail({ kind: 'internal', message: 'timeout' });
    await tick();
    expect(area('editor').getByText(t.unknown(NAMES.length))).toBeTruthy();
    expect(button(t.showTargets)).toBeTruthy();
  });
});

describe('트리 선택과 개요 체크박스는 한 상태다 (PT-07)', () => {
  it('⌘클릭으로 저장소 셋을 고르면 개요의 체크박스 셋이 체크되고, 개요에서 풀면 트리 선택에서 빠진다', async () => {
    await mount();
    // 파일을 그냥 누르면 미리보기 탭이 개요를 가리므로 ⌘ 로 고른다
    fireEvent.click(row('README.md'), { metaKey: true });
    fireEvent.click(row('api'), { metaKey: true });
    fireEvent.click(row('auth'), { metaKey: true });
    fireEvent.click(row('web'), { metaKey: true });
    expect(overviewChecked()).toEqual(['api', 'auth', 'web']);
    act(() =>
      fireEvent.click(area('editor').getByRole('checkbox', { name: S.folder.selectRepo('auth') })),
    );
    // 다른 선택(README.md)은 그대로
    expect(treeSelected()).toEqual(['api', 'web', 'README.md']);
    expect(overviewChecked()).toEqual(['api', 'web']);
  });

  it('⇧클릭 범위, 개요의 전체 선택은 저장소 행만 넣고 빼며 트리의 다른 선택을 지킨다', async () => {
    await mount();
    // 디렉터리를 그냥 누르면 펼쳐져 범위에 자식이 끼므로 ⌘ 로 시작 행을 고른다
    fireEvent.click(row('api'), { metaKey: true });
    fireEvent.click(row('web'), { shiftKey: true });
    expect(treeSelected()).toEqual(['api', 'auth', 'web']);
    expect(overviewChecked()).toEqual(['api', 'auth', 'web']);
    fireEvent.click(row('README.md'), { metaKey: true });
    const all = area('editor').getByRole<HTMLInputElement>('checkbox', {
      name: S.folder.selectAll,
    });
    expect(all.checked).toBe(true);
    act(() => fireEvent.click(all));
    expect(treeSelected()).toEqual(['README.md']);
    act(() => fireEvent.click(all));
    expect(treeSelected()).toEqual(['api', 'auth', 'web', 'README.md']);
  });

  it('활성 저장소는 마지막으로 고른 행이 정한다 (WS-07)', async () => {
    await mount();
    fireEvent.click(row('api'));
    fireEvent.click(row('web'), { metaKey: true });
    expect(fileTree()?.selected).toBe('web');
    expect(getWorkspaceStore(FOLDER_ID)?.getState().activeRepo).toBe(pathOf('web'));
    // 개요에서 체크해도 기준 행·활성 저장소는 그대로다
    act(() =>
      fireEvent.click(area('editor').getByRole('checkbox', { name: S.folder.selectRepo('auth') })),
    );
    expect(getWorkspaceStore(FOLDER_ID)?.getState().activeRepo).toBe(pathOf('web'));
    // ⌘ 로 뺀 행은 기준 행이 되지만 활성 저장소를 가져가지 않는다
    fireEvent.click(row('api'), { metaKey: true });
    expect(fileTree()?.selected).toBe('api');
    expect(getWorkspaceStore(FOLDER_ID)?.getState().activeRepo).toBe(pathOf('web'));
  });
});

describe('툴바의 Fetch·Pull·Push (WS-09)', () => {
  it('대상은 고른 저장소, 없으면 전체 — 접근성 이름과 툴팁에 수를 쓴다. Fetch 는 바로 그 저장소로 부른다', async () => {
    const { folderBatch } = await mount();
    const all = S.folder.batch.allRepos(3);
    expect(toolbarButton(S.remote.fetch, all).getAttribute('title')).toBe(
      S.folder.batch.withScope(S.remote.fetch, all),
    );
    expect(toolbarButton(S.remote.pull, all).getAttribute('title')).toContain(
      S.folder.batch.pullTip(S.folder.settings.ffOnly),
    );
    fireEvent.click(row('api'));
    fireEvent.click(row('web'), { metaKey: true });
    const two = S.folder.batch.selected(2);
    act(() => fireEvent.click(toolbarButton(S.remote.fetch, two)));
    await tick();
    expect(folderBatch).toHaveBeenCalledWith(FOLDER_ID, { kind: 'fetch', prune: true }, [
      pathOf('api'),
      pathOf('web'),
    ]);
    // 결과는 개요를 열지 않아도 토스트로 보인다
    expect(useAppStore.getState().toasts.map((t) => t.title)).toEqual([RESULT.label]);
    act(() => fireEvent.click(toolbarButton(S.remote.pull, two)));
    await tick();
    expect(folderBatch).toHaveBeenLastCalledWith(FOLDER_ID, { kind: 'pull' }, [
      pathOf('api'),
      pathOf('web'),
    ]);
  });

  it('Push 는 체크 목록이다: 올라갈 commit 이 있는 저장소만 체크된 칸, 건너뛸 저장소는 같은 목록의 꺼진 칸과 사유. 취소하면 부르지 않는다', async () => {
    const { folderBatch } = await mount();
    const all = S.folder.batch.allRepos(3);
    act(() => fireEvent.click(toolbarButton(S.remote.push, all)));
    await tick();
    const open = dialog() as HTMLDialogElement;
    expect(open.querySelector('h2')?.textContent).toBe(S.folder.batch.pushTitle);
    // 체크할 수 있는 칸은 올라갈 commit 이 있는 api 하나 (처음엔 체크됨). 건너뛸 저장소는 꺼진 빈 칸 (W19)
    const b = S.folder.batch;
    const boxes = within(open).getAllByRole<HTMLInputElement>('checkbox');
    expect(boxes.map((x) => [x.closest('label')?.textContent, x.checked, x.disabled])).toEqual([
      [`${b.pushDirection('api', 'main', 'origin/main')}${b.pushCommits(3)}`, true, false],
      [`${b.pushBranch('auth', 'main')}${b.noUpstream}`, false, true],
      [`${b.pushDirection('web', 'main', 'origin/main')}${b.nothingToPush}`, false, true],
    ]);
    // 저장소 옆 글자가 길고 저장소가 많을 수 있어 이 창만 넓고 목록이 창 높이까지 쓴다
    expect([open.dataset.size, open.dataset.list]).toEqual(['wide', 'tall']);
    // 사유는 꺼진 칸의 설명이고, 목록은 "대상 저장소" 묶음 하나다. 사유 줄은 설명 글에 더는 없다
    const auth = boxes[1] as HTMLInputElement;
    expect(document.getElementById(auth.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      b.noUpstream,
    );
    expect(within(open).getByRole('group', { name: b.repoGroup(3) })).toBeTruthy();
    expect(open.querySelector('p')?.textContent).not.toContain(b.noUpstream);
    // 체크할 수 있는 칸의 보조 글자(커밋 수)도 그 칸의 설명이다
    const api = boxes[0] as HTMLInputElement;
    expect(document.getElementById(api.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      b.pushCommits(3),
    );
    act(() => fireEvent.click(within(open).getByRole('button', { name: S.confirm.cancel })));
    await tick();
    expect(folderBatch).not.toHaveBeenCalled();

    // 확인하면 체크한 저장소만 명시 목록으로 넘긴다 (빈 목록 = 전부로 보내지 않는다)
    act(() => fireEvent.click(toolbarButton(S.remote.push, all)));
    await tick();
    act(() => fireEvent.submit(dialog()?.querySelector('form') as HTMLFormElement));
    await tick();
    expect(folderBatch).toHaveBeenCalledWith(
      FOLDER_ID,
      { kind: 'push', newUpstream: { remotes: [] } },
      [pathOf('api')],
    );
  });

  it('Push 목록의 전체 경로 설명은 행을 가리지 않게 표 밖 한 줄에 있고, 포커스한 행의 것을 보인다', async () => {
    await mount();
    act(() => fireEvent.click(toolbarButton(S.remote.push, S.folder.batch.allRepos(3))));
    await tick();
    const open = dialog() as HTMLDialogElement;
    const b = S.folder.batch;
    const line = open.querySelector('p[aria-hidden="true"]') as HTMLElement;
    expect(line.closest('table')).toBeNull();
    expect(open.querySelectorAll('table [aria-hidden="true"]').length).toBe(0);
    const api = within(open).getAllByRole<HTMLInputElement>('checkbox')[0] as HTMLInputElement;
    act(() => api.focus());
    expect(line.textContent).toBe(
      `${b.pushDirection('api', 'main', 'origin/main')} · ${b.pushCommits(3)}`,
    );
    // 표를 벗어나면 자리는 남기고 글만 비운다
    act(() => within(open).getByRole('button', { name: S.confirm.cancel }).focus());
    expect(line.textContent).toBe('');
  });

  it('업스트림이 없는 저장소: origin 이면 새 업스트림으로 보이고, origin 이 없으면 원격 칸에서 고른 값을 넘긴다', async () => {
    // api: origin 없이 원격 둘 (고르지 않음), auth: origin 있음, web: 원격 하나 (미리 고름)
    const summaries = [
      { ...summary('api', null), remotes: ['team', 'fork'] },
      { ...summary('auth', null), remotes: ['origin'] },
      { ...summary('web', null), remotes: ['upstream'] },
    ];
    const { folderBatch } = await mount({ folderSummaries: async () => summaries });
    const all = S.folder.batch.allRepos(3);
    const b = S.folder.batch;
    act(() => fireEvent.click(toolbarButton(S.remote.push, all)));
    await tick();
    let open = dialog() as HTMLDialogElement;
    expect(open.querySelector('p')?.textContent).toContain(b.pushPublishNote);
    const choose = `${b.pushSetsUpstream} · ${b.pushChooseBelow}`;
    expect(
      within(open)
        .getAllByRole<HTMLInputElement>('checkbox')
        .map((x) => [x.closest('label')?.textContent, x.checked, x.disabled]),
    ).toEqual([
      [`${b.pushBranch('api', 'main')}${choose}`, true, false],
      [`${b.pushDirection('auth', 'main', 'origin/main')}${b.pushSetsUpstream}`, true, false],
      [`${b.pushBranch('web', 'main')}${choose}`, true, false],
    ]);
    // 원격 칸: 체크 칸 바로 아래, 하나뿐이면 미리 골라 두고 여럿이면 비워 둔다. 고르지 않으면 건너뛴다는 설명이 붙는다
    const apiRemote = within(open).getByRole<HTMLSelectElement>('combobox', {
      name: b.pushRemote('api'),
    });
    const webRemote = within(open).getByRole<HTMLSelectElement>('combobox', {
      name: b.pushRemote('web'),
    });
    expect(apiRemote.value).toBe('');
    expect([...apiRemote.options].map((o) => o.value)).toEqual(['', 'team', 'fork']);
    expect(webRemote.value).toBe('upstream');
    expect(
      document.getElementById(apiRemote.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(b.pushRemoteNote);
    act(() => fireEvent.change(apiRemote, { target: { value: 'fork' } }));
    act(() => fireEvent.submit(open.querySelector('form') as HTMLFormElement));
    await tick();
    expect(folderBatch).toHaveBeenLastCalledWith(
      FOLDER_ID,
      {
        kind: 'push',
        newUpstream: {
          remotes: [
            { path: pathOf('api'), remote: 'fork' },
            { path: pathOf('web'), remote: 'upstream' },
          ],
        },
      },
      [pathOf('api'), pathOf('auth'), pathOf('web')],
    );

    // 고르지 않은 저장소도 체크했으면 넘긴다 (코어가 사유와 함께 건너뛴다). 체크를 푼 저장소의 선택은 넘기지 않는다
    act(() => fireEvent.click(toolbarButton(S.remote.push, all)));
    await tick();
    open = dialog() as HTMLDialogElement;
    act(() =>
      fireEvent.click(
        within(open).getByRole('checkbox', {
          name: (text) => text.startsWith(b.pushBranch('web', 'main')),
        }) as HTMLElement,
      ),
    );
    act(() => fireEvent.submit(open.querySelector('form') as HTMLFormElement));
    await tick();
    expect(folderBatch).toHaveBeenLastCalledWith(
      FOLDER_ID,
      { kind: 'push', newUpstream: { remotes: [] } },
      [pathOf('api'), pathOf('auth')],
    );
  });

  it('다른 이름의 업스트림 변경은 선택이 바뀔 때마다 다시 확인하고 선택한 저장소만 보낸다', async () => {
    const branch = 'feature/PD-2660-return-tracking';
    const summaries = ['api', 'auth'].map((name) => ({
      ...summary(name, 1),
      branch,
      pushTarget: null,
      upstream: 'origin/master',
      republishRemote: 'origin',
    }));
    const { folderBatch } = await mount({
      folderSummaries: async () => [...summaries, summary('web', 0)],
    });
    act(() => fireEvent.click(toolbarButton(S.remote.push, S.folder.batch.allRepos(3))));
    await tick();
    const open = dialog() as HTMLDialogElement;
    const form = open.querySelector('form') as HTMLFormElement;
    const check = within(open).getByRole<HTMLInputElement>('checkbox', {
      name: S.folder.batch.pushApprove(2),
    });
    expect(open.querySelector('tbody tr td:nth-child(4)')?.textContent).toBe(`origin/${branch}`);
    act(() => fireEvent.submit(form));
    expect(folderBatch).not.toHaveBeenCalled();
    act(() => fireEvent.click(check));
    act(() => fireEvent.click(within(open).getAllByRole('checkbox')[1] as HTMLInputElement));
    expect(check.checked).toBe(false);
    act(() => fireEvent.click(check));
    act(() => fireEvent.submit(form));
    await tick();
    expect(folderBatch).toHaveBeenCalledWith(
      FOLDER_ID,
      {
        kind: 'push',
        newUpstream: {
          remotes: [],
          replacements: [
            { path: pathOf('api'), remote: 'origin', branch, upstream: 'origin/master' },
          ],
        },
      },
      [pathOf('api')],
    );
  });

  it('Push 체크를 모두 풀면 확인 단추가 꺼지고, 그래도 제출되면 부르지 않는다 (빈 목록이 "전부" 로 가지 않는다)', async () => {
    const { folderBatch } = await mount();
    act(() => fireEvent.click(toolbarButton(S.remote.push, S.folder.batch.allRepos(3))));
    await tick();
    const open = dialog() as HTMLDialogElement;
    const confirm = within(open).getByRole<HTMLButtonElement>('button', { name: S.remote.push });
    expect(confirm.disabled).toBe(false);
    for (const box of within(open).getAllByRole<HTMLInputElement>('checkbox')) {
      act(() => fireEvent.click(box));
    }
    expect(confirm.disabled).toBe(true);
    expect(within(open).getByRole('status').textContent).toBe(S.folder.batch.noneChecked);
    act(() => fireEvent.submit(open.querySelector('form') as HTMLFormElement));
    await tick();
    expect(folderBatch).not.toHaveBeenCalled();
  });

  it('보낼 저장소가 하나도 없으면 꺼진 칸과 사유만 보이고 확인이 꺼져 있다. 제출되어도 부르지 않는다', async () => {
    const { folderBatch } = await mount();
    // auth(업스트림 없음)·web(보낼 commit 없음)만 고른다
    fireEvent.click(row('auth'));
    fireEvent.click(row('web'), { metaKey: true });
    act(() => fireEvent.click(toolbarButton(S.remote.push, S.folder.batch.selected(2))));
    await tick();
    const open = dialog() as HTMLDialogElement;
    expect(
      within(open)
        .getAllByRole<HTMLInputElement>('checkbox')
        .map((x) => [x.checked, x.disabled]),
    ).toEqual([
      [false, true],
      [false, true],
    ]);
    expect(
      within(open).getByRole<HTMLButtonElement>('button', { name: S.remote.push }).disabled,
    ).toBe(true);
    expect(open.querySelector('p')?.textContent).toContain(S.folder.batch.pushNone);
    act(() => fireEvent.submit(open.querySelector('form') as HTMLFormElement));
    await tick();
    expect(folderBatch).not.toHaveBeenCalled();
  });

  it('실행 중에는 세 버튼을 다시 누를 수 없고 진행을 보인다', async () => {
    let finish: (r: BatchResult) => void = () => {};
    await mount({
      folderBatch: vi.fn(
        () =>
          new Promise<BatchResult>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    const all = S.folder.batch.allRepos(3);
    act(() => fireEvent.click(toolbarButton(S.remote.fetch, all)));
    act(() =>
      getFolderStore(FOLDER_ID)?.getState().applyEvent({
        type: 'operationStarted',
        session: FOLDER_ID,
        opId: 1,
        kind: 'batch',
        label: '일괄 fetch',
      }),
    );
    for (const op of [S.remote.fetch, S.remote.pull, S.remote.push]) {
      expect(toolbarButton(op, all).disabled, op).toBe(true);
    }
    expect(toolbar().getByRole('status').textContent).toContain('일괄 fetch');
    act(() => finish(RESULT));
    await tick();
    expect(toolbarButton(S.remote.fetch, all).disabled).toBe(false);
  });

  it('진행 옆 × 로 일괄 작업을 취소한다: 한 번만 부르고 끝날 때까지 꺼지며, 결과는 취소됨을 건너뜀과 따로 센다', async () => {
    let finish: (r: BatchResult) => void = () => {};
    const cancelOperation = vi.fn<IpcClient['cancelOperation']>(async () => true);
    await mount({
      folderBatch: vi.fn(
        () =>
          new Promise<BatchResult>((resolve) => {
            finish = resolve;
          }),
      ),
      cancelOperation,
    });
    const all = S.folder.batch.allRepos(3);
    const b = S.folder.batch;
    // 도는 작업이 없으면 취소 단추가 없다
    expect(toolbar().queryByRole('button', { name: b.cancel })).toBeNull();
    act(() => fireEvent.click(toolbarButton(S.remote.fetch, all)));
    act(() =>
      getFolderStore(FOLDER_ID)?.getState().applyEvent({
        type: 'operationStarted',
        session: FOLDER_ID,
        opId: 9,
        kind: 'batch',
        label: '일괄 fetch',
      }),
    );
    // 개요의 일괄 작업 줄에도 같은 취소가 있다
    expect(area('editor').getByRole('button', { name: b.cancel })).toBeTruthy();
    const cancel = toolbar().getByRole<HTMLButtonElement>('button', { name: b.cancel });
    act(() => fireEvent.click(cancel));
    await tick();
    expect(cancelOperation).toHaveBeenCalledWith(9);
    expect(cancel.disabled).toBe(true);
    expect(toolbar().getByRole('status').textContent).toContain(b.cancelling);
    act(() => fireEvent.click(cancel));
    await tick();
    expect(cancelOperation).toHaveBeenCalledTimes(1);
    // 코어의 결과: 끝난 저장소 하나, 실행 중에 멈춘 것 하나, 시작 전에 취소된 것 하나
    const cancelled: BatchResult = {
      label: '일괄 fetch',
      results: [
        { path: pathOf('api'), name: 'api', ok: true, skipped: null, message: '' },
        {
          path: pathOf('auth'),
          name: 'auth',
          ok: true,
          skipped: '실행 중에 취소했습니다 (반영 여부를 확인하세요)',
          message: '',
          cancelled: true,
        },
        {
          path: pathOf('web'),
          name: 'web',
          ok: true,
          skipped: '취소됨',
          message: '',
          cancelled: true,
        },
      ],
      succeeded: 1,
      skipped: 0,
      failed: 0,
      cancelled: 2,
    };
    act(() => finish(cancelled));
    await tick();
    expect(toolbar().queryByRole('button', { name: b.cancel })).toBeNull();
    expect(toolbarButton(S.remote.fetch, all).disabled).toBe(false);
    const toast = useAppStore.getState().toasts.at(-1);
    expect(toast?.message?.split('\n')).toEqual([
      b.withCancelled(b.result(1, 0, 0), 2),
      'auth: 실행 중에 취소했습니다 (반영 여부를 확인하세요)',
      'web: 취소됨',
    ]);
  });

  it('브랜치 트리 세로 툴바의 일괄 대상도 같은 집합이다', async () => {
    await mount();
    const newBranch = () =>
      within(screen.getByRole('toolbar', { name: S.branches.toolbar.label })).getByRole('button', {
        name: S.branches.toolbar.newBranch,
      });
    expect(newBranch().getAttribute('title')).toBe(
      S.folder.batch.withScope(S.branches.toolbar.newBranch, S.folder.batch.allRepos(3)),
    );
    fireEvent.click(row('auth'));
    expect(newBranch().getAttribute('title')).toBe(
      S.folder.batch.withScope(S.branches.toolbar.newBranch, S.folder.batch.selected(1)),
    );
  });
});

describe('개요의 일괄 작업 결과 → 토스트·작업 기록', () => {
  const DETAILED: BatchResult = {
    label: '일괄 fetch',
    results: [
      { path: pathOf('api'), name: 'api', ok: true, skipped: null, message: '' },
      { path: pathOf('web'), name: 'web', ok: false, skipped: null, message: 'fatal: x' },
    ],
    succeeded: 1,
    skipped: 0,
    failed: 1,
  };

  it('개요에서 fetch 하면 결과 목록을 남기지 않고 토스트로 알리며, 작업 기록 탭에 끝난 시각과 함께 남는다', async () => {
    await mount({ folderBatch: async () => DETAILED });
    act(() => fireEvent.click(area('editor').getByRole('button', { name: S.folder.batch.fetch })));
    await tick();
    // 개요에는 저장소별 결과가 남지 않는다 (닫기 단추도 없다)
    expect(area('editor').queryByText('fatal: x')).toBeNull();
    expect(document.querySelector('[data-panel="editor"] li[data-state]')).toBeNull();
    expect(useAppStore.getState().toasts.map((t) => [t.kind, t.title])).toEqual([
      ['error', DETAILED.label],
    ]);

    const dock = within(screen.getByRole('region', { name: S.dock.label }));
    act(() => fireEvent.click(dock.getByRole('tab', { name: S.dock.tabs.history })));
    await tick();
    const entry = getFolderStore(FOLDER_ID)?.getState().taskHistory[0];
    const panel = within(dock.getByRole('region', { name: S.folder.history.title }));
    const toggle = panel.getByRole('button', { expanded: false });
    const line = toggle.closest('li') as HTMLElement;
    expect(line.textContent).toContain(formatTime(entry?.finishedAt ?? 0));
    expect(toggle.textContent).toContain(DETAILED.label);
    expect(toggle.textContent).toContain(S.folder.batch.result(1, 0, 1));
    expect(line.getAttribute('data-failed')).toBe('true');
    act(() => fireEvent.click(toggle));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(
      [...line.querySelectorAll('li[data-state]')].map((li) => li.getAttribute('data-state')),
    ).toEqual(['ok', 'failed']);
    expect(panel.getByText('fatal: x')).toBeTruthy();

    // 기록 지우기: 빈 상태 안내가 보이고 단추가 꺼진다
    act(() => fireEvent.click(panel.getByRole('button', { name: S.folder.history.clear })));
    expect(panel.getByText(S.folder.history.empty)).toBeTruthy();
    expect(
      panel.getByRole<HTMLButtonElement>('button', { name: S.folder.history.clear }).disabled,
    ).toBe(true);
  });
});

describe('트리의 우클릭 메뉴 (PT-07)', () => {
  it('고른 저장소 위의 우클릭은 선택 전체가 대상이고 항목에 수를 쓴다. 선택 밖은 그 행만', async () => {
    const { folderBatch } = await mount();
    fireEvent.click(row('api'));
    fireEvent.click(row('web'), { metaKey: true });
    fireEvent.contextMenu(row('web'));
    await tick();
    const scope = S.project.menu.repos(2);
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toContain(
      S.folder.batch.withScope(S.remote.fetch, scope),
    );
    act(() => fireEvent.click(screen.getByText(S.folder.batch.withScope(S.remote.fetch, scope))));
    await tick();
    expect(folderBatch).toHaveBeenLastCalledWith(FOLDER_ID, { kind: 'fetch', prune: true }, [
      pathOf('api'),
      pathOf('web'),
    ]);

    fireEvent.contextMenu(row('auth'));
    await tick();
    expect(treeSelected()).toEqual(['auth']);
    expect(screen.getByRole('menuitem', { name: S.project.openAsTab })).toBeTruthy();
    expect(screen.getByText(S.folder.batch.withScope(S.remote.pull, 'auth'))).toBeTruthy();
  });

  it('루트 메뉴의 "폴더 설정…" 이 대화상자를 연다', async () => {
    await mount();
    fireEvent.contextMenu(row('f'));
    await tick();
    act(() => fireEvent.click(screen.getByRole('menuitem', { name: S.project.settings })));
    await tick();
    expect(screen.getByRole('dialog', { name: S.folder.settings.title })).toBeTruthy();
  });
});

describe('파일 상태 색 (PT-06)', () => {
  it('변경 목록을 한 번 읽어 수정·추가·충돌·untracked 를 행에 칠하고 상태 문자를 붙인다', async () => {
    await mount();
    expect(row('api').getAttribute('data-status')).toBe('modified');
    fireEvent.click(row('api'));
    await tick();
    fireEvent.click(row('src'));
    await tick();
    expect(row('src').getAttribute('data-status')).toBe('modified');
    const of = (name: string) => [
      row(name).getAttribute('data-status'),
      row(name).querySelector('[title]:last-child')?.textContent,
    ];
    expect(of('Main.java')).toEqual(['modified', 'M']);
    expect(of('New.java')).toEqual(['added', 'A']);
    expect(of('Facet.kt')).toEqual(['conflict', 'U']);
    expect(of('pom.xml')).toEqual(['untracked', '?']);
    // 변경 없는 저장소·폴더는 칠하지 않는다
    expect(row('web').getAttribute('data-status')).toBeNull();
    expect(row('docs').getAttribute('data-status')).toBeNull();
  });
});

describe('폴더 설정 대화상자 (W12)', () => {
  it('개요 탭·Project 머리줄에서 열고, 저장하고, close(Esc) 로 닫힌다', async () => {
    const { folderSettingsSet } = await mount();
    act(() =>
      fireEvent.click(area('editor').getByRole('button', { name: S.folder.settings.open })),
    );
    await tick();
    const box = screen.getByRole('dialog', { name: S.folder.settings.title });
    fireEvent.change(within(box).getByLabelText(S.folder.settings.exclude), {
      target: { value: 'auth, web' },
    });
    act(() => fireEvent.click(within(box).getByText(S.folder.settings.save)));
    await tick();
    expect(folderSettingsSet).toHaveBeenCalledWith(
      FOLDER_ID,
      expect.objectContaining({ exclude: ['auth', 'web'] }),
    );
    // 브라우저는 Esc 에서 cancel → close 를 보낸다
    act(() => {
      box.dispatchEvent(new Event('close'));
    });
    await tick();
    expect(screen.queryByRole('dialog', { name: S.folder.settings.title })).toBeNull();

    act(() => fireEvent.click(area('project').getByRole('button', { name: S.project.settings })));
    await tick();
    expect(screen.getByRole('dialog', { name: S.folder.settings.title })).toBeTruthy();
  });
});

describe('앱 툴바', () => {
  it('열기 단추는 짧은 글자로 보이고 툴팁이 풀어 말한다. 새로고침은 없다 (Project 머리와 ⌘R 이 맡는다)', async () => {
    await mount();
    const open = toolbar().getByRole('button', { name: S.toolbar.open });
    expect(open.textContent).toBe(S.toolbar.open);
    expect(open.title).toBe(S.toolbar.openRepo);
    expect(open.hasAttribute('aria-label')).toBe(false);
    expect(toolbar().queryByRole('button', { name: S.folder.refresh })).toBeNull();
  });

  it('앱 도구는 설정 아이콘 하나다. Git 콘솔 단추(⌘J·콘솔 탭)와 테마 선택(설정 대화상자)은 없다', async () => {
    await mount();
    const tools = within(toolbar().getByRole('toolbar', { name: S.toolbar.groupApp }));
    const buttons = tools.getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([S.actions.settings]);
    expect(buttons[0]?.title).toBe(
      `${S.actions.settings} (${formatShortcut(defaultShortcut('app.settings') ?? '')})`,
    );
    expect(buttons[0]?.textContent).toBe('');
    expect(tools.queryByRole('combobox')).toBeNull();
    act(() => fireEvent.click(buttons[0] as HTMLElement));
    expect(useAppStore.getState().settingsOpen).toBe(true);
    act(() => useAppStore.getState().setSettingsOpen(false));
  });
});

describe('Project 새로고침·재스캔 (W12 추가)', () => {
  it('폴더 탭에서 Project 의 새로고침은 켜져 있고, 요약과 함께 펼친 파일 트리를 다시 읽는다', async () => {
    const fsListDir = vi.fn(
      async (_session: number, dir: string): Promise<FsDirListing> => ({
        kind: 'listed',
        entries: LAYOUT[dir] ?? [],
        total: LAYOUT[dir]?.length ?? 0,
        truncated: false,
        nonUtf8Names: 0,
      }),
    );
    const folderSummaries = vi.fn(async () => SUMMARIES);
    const folderRescan = vi.fn(async () => SUMMARIES.map(({ path, kind }) => ({ path, kind })));
    await mount({ fsListDir, folderSummaries, folderRescan });
    // 다시 스캔 단추는 없고 새로고침이 그 일까지 한다
    expect(area('project').queryByRole('button', { name: /다시 스캔|rescan/i })).toBeNull();
    fireEvent.click(row('api'));
    await tick();
    fsListDir.mockClear();
    const refresh = area('project').getByRole<HTMLButtonElement>('button', {
      name: S.folder.refresh,
    });
    expect(refresh.disabled).toBe(false);
    expect(refresh.title).toBe(`${S.folder.refresh} (${formatShortcut('mod+r')})`);
    folderSummaries.mockClear();
    act(() => fireEvent.click(refresh));
    await tick();
    expect(folderSummaries).toHaveBeenCalled();
    expect(fsListDir.mock.calls.map((c) => c[1])).toEqual(['', 'api']);
    expect(folderRescan.mock.calls).toEqual([[FOLDER_ID, false]]);
  });

  it('재스캔으로 활성 저장소가 저장소 목록에서 빠지면 비운다. 남아 있으면 그대로다', async () => {
    await mount();
    fireEvent.click(row('web'));
    const ws = () => getWorkspaceStore(FOLDER_ID)?.getState();
    expect(ws()?.activeRepo).toBe(pathOf('web'));
    const rescanned = (names: string[]) =>
      act(() =>
        getFolderStore(FOLDER_ID)
          ?.getState()
          .applyEvent({
            type: 'folderRescanned',
            session: FOLDER_ID,
            repos: names.map((n) => ({ path: pathOf(n), kind: 'standalone' as const })),
          }),
      );
    rescanned(['api', 'web']);
    expect(ws()?.activeRepo).toBe(pathOf('web'));
    rescanned(['api', 'auth']);
    expect(ws()?.activeRepo).toBeNull();
    await tick();
  });
});
