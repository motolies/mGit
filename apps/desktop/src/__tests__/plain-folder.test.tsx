// 일반 폴더 탭(저장소 0개인 스캔 폴더)의 git 화면 숨김: 개요·동기화 단추·Commit 도구 창·Git 도구 창과 git 동작이 저장소
// 유무를 따라 숨고 다시 나타나는지, 가상 그룹은 그대로인지 확인한다.

import { EditorView } from '@codemirror/view';
import { createNullClient, type FsDirListing, type IpcClient } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppBody } from '../App';
import { type ActionContext, buildActions } from '../actions';
import { commandSourceOf } from '../features/workspace/editor-hints';
import { Toolbar } from '../layout/Toolbar';
import { getFolderStore, getWorkspaceStore, useAppStore } from '../store';
import { DEFAULT_DOCK } from '../store/app-store';
import { fileEditors } from '../store/file-editor-store';
import { createFolderStore } from '../store/folder-store';
import {
  clearSessionRegistry,
  disposeFolder,
  disposeWorkspace,
  registerFolder,
  registerWorkspace,
} from '../store/session-registry';
import { createWorkspaceStore, fileViewDoc, OVERVIEW_DOC } from '../store/workspace-store';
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

const originalClient = useAppStore.getState().client;
const ID = 83;
const ROOT = '/plain';
const REPO = { path: `${ROOT}/api`, kind: 'standalone' as const };
const NOTE = fileViewDoc({ path: 'note.md', name: 'note.md', repoPath: null, repoName: null });

/** 폴더 탭 하나를 등록하고 툴바와 앱 본문을 그린다. `group` 이면 멤버가 없는 가상 그룹이다 */
async function mount({ repos = [] as (typeof REPO)[], group = false } = {}) {
  const client: IpcClient = {
    ...createNullClient(),
    fsListDir: async (): Promise<FsDirListing> => ({
      kind: 'listed',
      entries: [],
      total: 0,
      truncated: false,
      nonUtf8Names: 0,
    }),
    fsReadEditableFile: async (_session, path) => ({
      kind: 'text',
      text: 'saved\n',
      size: 6,
      fileKey: `key:${path}`,
      revision: 'r',
      lineEnding: 'lf',
      bom: false,
    }),
  };
  const store = createFolderStore({ session: ID, path: ROOT, repos }, client);
  if (group) store.setState({ group: { id: 'g', name: 'g', members: [] } as never });
  registerFolder(ID, store);
  registerWorkspace(ID, createWorkspaceStore('folder'));
  act(() =>
    useAppStore.setState({
      client,
      sessions: { [ID]: { id: ID, kind: 'folder', path: ROOT, name: 'plain', parent: null } },
      sessionOrder: [ID],
      activeSessionId: ID,
      dock: DEFAULT_DOCK,
      leftTool: 'commit',
    }),
  );
  render(
    <>
      <Toolbar />
      <AppBody commands={commandSourceOf(() => [])} />
    </>,
  );
  await tick();
}

/** 재스캔이 저장소 목록을 바꾼 것처럼 한다 */
async function rescan(repos: (typeof REPO)[]) {
  act(() => getFolderStore(ID)?.setState({ repos }));
  await tick();
}

const ws = () => getWorkspaceStore(ID)?.getState();
const docIds = () => ws()?.docs.map((d) => d.id);
const area = (name: string) => document.querySelector(`[data-panel="${name}"]`);
const syncBar = () => screen.queryByRole('toolbar', { name: S.toolbar.groupSync });
const dockMode = () =>
  document.querySelector('[data-dock-mode]')?.getAttribute('data-dock-mode') ?? null;

/** git 화면이 모두 숨었는지 */
function expectGitHidden() {
  expect(docIds()).not.toContain(OVERVIEW_DOC.id);
  expect(syncBar()).toBeNull();
  expect(area('commit')).toBeNull();
  expect(area('project')).not.toBeNull();
  expect(dockMode()).toBe('hidden');
  expect(document.getElementById('git-dock-panel')).toBeNull();
}

/** git 화면이 모두 보이는지 */
function expectGitShown() {
  expect(docIds()).toContain(OVERVIEW_DOC.id);
  expect(syncBar()).not.toBeNull();
  expect(area('commit')).not.toBeNull();
  expect(dockMode()).toBe('normal');
  expect(document.getElementById('git-dock-panel')).not.toBeNull();
}

beforeEach(() => {
  localStorage.clear();
  installDialogStub();
});

afterEach(async () => {
  cleanup();
  await fileEditors.discard();
  fileEditors.releaseSession(ID);
  removeDialogStub();
  act(() =>
    useAppStore.setState({
      client: originalClient,
      sessions: {},
      sessionOrder: [],
      activeSessionId: null,
      dock: DEFAULT_DOCK,
      leftTool: 'project',
      toasts: [],
    }),
  );
  disposeFolder(ID);
  disposeWorkspace(ID);
  clearSessionRegistry();
});

describe('일반 폴더 탭의 화면', () => {
  it('저장소가 없으면 git 화면을 숨기고 빈 상태를 안내하며, 터미널은 쓸 수 있다', async () => {
    await mount();
    expectGitHidden();
    expect(screen.getByText(S.folder.plain.hint)).toBeTruthy();
    act(() => useAppStore.getState().toggleDock('terminal'));
    await tick();
    expect(dockMode()).toBe('normal');
  });

  it('저장소가 생기면 git 화면이 나타나고 개요가 열린다', async () => {
    await mount();
    await rescan([REPO]);
    expectGitShown();
    expect(ws()?.activeDocId).toBe(OVERVIEW_DOC.id);
    expect(screen.queryByText(S.folder.plain.title)).toBeNull();
  });

  it('마지막 저장소가 사라지면 개요만 닫히고 파일 문서는 같은 객체로 남는다', async () => {
    await mount({ repos: [REPO] });
    expectGitShown();
    act(() => ws()?.openDoc(NOTE, 'pinned'));
    const file = ws()?.docs.find((d) => d.id === NOTE.id);
    act(() => ws()?.activateDoc(OVERVIEW_DOC.id));
    await rescan([]);
    expectGitHidden();
    expect(ws()?.docs).toEqual([file]);
    expect(ws()?.docs[0]).toBe(file);
    expect(ws()?.activeDocId).toBe(NOTE.id);
    // 다시 생기면 개요가 맨 앞에 오되 보던 파일을 가리지 않는다
    await rescan([REPO]);
    expect(docIds()).toEqual([OVERVIEW_DOC.id, NOTE.id]);
    expect(ws()?.activeDocId).toBe(NOTE.id);
  });

  it('마지막 저장소가 사라져도 저장하지 않은 초안이 있는 파일은 문서와 초안이 그대로 남는다', async () => {
    await mount({ repos: [REPO] });
    const path = 'api/draft.txt';
    act(() =>
      ws()?.openDoc(
        fileViewDoc({ path, name: 'draft.txt', repoPath: REPO.path, repoName: 'api' }),
        'pinned',
      ),
    );
    await tick();
    await tick();
    const view = () =>
      EditorView.findFromDOM(document.querySelector('.cm-editor') as HTMLElement) as EditorView;
    act(() => view().dispatch({ changes: { from: 0, insert: 'draft ' } }));
    expect(fileEditors.hasDirty(ID, path)).toBe(true);
    const doc = ws()?.docs.find((d) => d.kind === 'file');
    const file = fileEditors.get(ID, path);
    await rescan([]);
    expectGitHidden();
    expect(ws()?.docs).toHaveLength(1);
    expect(ws()?.docs[0]).toBe(doc);
    expect(ws()?.activeDocId).toBe(doc?.id);
    expect(fileEditors.get(ID, path)).toBe(file);
    expect(fileEditors.hasDirty(ID, path)).toBe(true);
    expect(view().state.doc.toString()).toBe('draft saved\n');
  });

  it('멤버가 없는 가상 그룹은 그대로다', async () => {
    await mount({ group: true });
    expectGitShown();
  });
});

describe('저장소로 만들기·다시 열기', () => {
  const GITIGNORE_LABEL = S.init.template;
  /** 트리 안내 줄이나 편집기의 단추 */
  const button = (panel: string, name: string) =>
    within(area(panel) as HTMLElement).queryByRole('button', { name });
  /** 루트의 답과 전환 동작을 바꿔 끼운다 */
  async function mountWith(probe: { repository: boolean; gitignore: boolean }) {
    await mount();
    const reopen = vi.fn(async () => null);
    act(() => {
      useAppStore.setState({
        reopenFolderAsRepo: reopen,
        templates: [{ id: 'node', label: 'Node' }],
      });
      getFolderStore(ID)?.setState({
        probeRoot: async () => {
          getFolderStore(ID)?.setState({ rootIsRepo: probe.repository });
          return probe;
        },
      });
    });
    return reopen;
  }
  const originalReopen = useAppStore.getState().reopenFolderAsRepo;
  afterEach(() => useAppStore.setState({ reopenFolderAsRepo: originalReopen, templates: [] }));

  it('트리 안내 줄에서 branch 와 템플릿만 받아 만들기로 넘긴다', async () => {
    const reopen = await mountWith({ repository: false, gitignore: false });
    const { initHere, title } = S.folder.plain;
    expect(within(area('project') as HTMLElement).getByText(title)).toBeTruthy();
    fireEvent.click(button('project', initHere) as HTMLElement);
    await tick();
    const dialog = screen.getByRole('dialog', { name: S.folder.plain.initTitle });
    expect(within(dialog).getByText(ROOT)).toBeTruthy();
    expect(within(dialog).queryByLabelText(S.init.name)).toBeNull();
    const branch = within(dialog).getByLabelText(S.init.branch) as HTMLInputElement;
    expect(branch.value).toBe('main');
    fireEvent.change(branch, { target: { value: 'my trunk' } });
    fireEvent.change(within(dialog).getByLabelText(GITIGNORE_LABEL), { target: { value: 'node' } });
    fireEvent.click(within(dialog).getByRole('button', { name: S.init.button }));
    await tick();
    expect(reopen).toHaveBeenCalledExactlyOnceWith(ID, { branch: 'my-trunk', template: 'node' });
  });

  it('.gitignore 가 있으면 템플릿 칸 대신 이유를 보이고 템플릿 없이 만든다', async () => {
    const reopen = await mountWith({ repository: false, gitignore: true });
    // 빈 편집기 안내에도 같은 단추가 있다
    const buttons = screen.getAllByRole('button', { name: S.folder.plain.initHere });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1] as HTMLElement);
    await tick();
    const dialog = screen.getByRole('dialog', { name: S.folder.plain.initTitle });
    expect(within(dialog).queryByLabelText(GITIGNORE_LABEL)).toBeNull();
    expect(dialog.textContent).toContain(S.folder.plain.gitignoreKept);
    fireEvent.click(within(dialog).getByRole('button', { name: S.init.button }));
    await tick();
    expect(reopen).toHaveBeenCalledExactlyOnceWith(ID, { branch: 'main', template: null });
  });

  it('루트가 저장소가 되면 다시 열기 안내로 바뀌고, 누르기 전에는 전환하지 않는다', async () => {
    const reopen = await mountWith({ repository: true, gitignore: false });
    const { became, reopen: label, initHere } = S.folder.plain;
    // 만들기를 누른 순간 이미 저장소면 만들지 않고 안내만 바꾼다
    fireEvent.click(button('project', initHere) as HTMLElement);
    await tick();
    expect(screen.queryByRole('dialog', { name: S.folder.plain.initTitle })).toBeNull();
    expect(within(area('project') as HTMLElement).getByText(became)).toBeTruthy();
    expect(button('project', initHere)).toBeNull();
    expect(reopen).not.toHaveBeenCalled();
    fireEvent.click(button('project', label) as HTMLElement);
    expect(reopen).toHaveBeenCalledExactlyOnceWith(ID);
  });

  it('하위 저장소가 있거나 가상 그룹이면 안내 단추가 없다', async () => {
    await mount({ group: true });
    expect(screen.queryByRole('button', { name: S.folder.plain.initHere })).toBeNull();
    act(() => getFolderStore(ID)?.setState({ group: null, repos: [REPO], rootIsRepo: true }));
    await tick();
    expect(screen.queryByRole('button', { name: S.folder.plain.reopen })).toBeNull();
  });
});

describe('왼쪽 띠', () => {
  const ALL = [S.project.title, S.commitTool.title, S.dock.git, S.terminal.title];
  const buttons = () =>
    within(screen.getByRole('toolbar', { name: S.workspace.stripe })).getAllByRole('button');
  const labels = () => buttons().map((b) => b.getAttribute('aria-label'));
  /** 강조된 단추 이름 */
  const pressed = () =>
    buttons()
      .filter((b) => b.getAttribute('aria-pressed') === 'true')
      .map((b) => b.getAttribute('aria-label'));

  it('일반 폴더 탭에는 Commit·Git 단추가 없고 Project 가 강조되며, 저장소가 생기면 다시 나타난다', async () => {
    await mount();
    expect(labels()).toEqual([S.project.title, S.terminal.title]);
    expect(pressed()).toEqual([S.project.title]);
    await rescan([REPO]);
    expect(labels()).toEqual(ALL);
    expect(pressed()).toEqual([S.commitTool.title, S.dock.git]);
    await rescan([]);
    expect(labels()).toEqual([S.project.title, S.terminal.title]);
  });

  it('저장된 값이 Commit 이어도 강조된 Project 단추는 한 번에 접히고, 다시 누르면 Project 가 열린다', async () => {
    await mount();
    const project = () => screen.getByRole('button', { name: S.project.title });
    fireEvent.click(project());
    await tick();
    expect(useAppStore.getState().leftTool).toBeNull();
    expect(pressed()).toEqual([]);
    fireEvent.click(project());
    await tick();
    expect(useAppStore.getState().leftTool).toBe('project');
    expect(pressed()).toEqual([S.project.title]);
  });

  it('처음부터 저장소가 있는 폴더 탭은 그대로다', async () => {
    await mount({ repos: [REPO] });
    expect(labels()).toEqual(ALL);
    expect(pressed()).toEqual([S.commitTool.title, S.dock.git]);
    // 저장된 값이 Commit 이면 Project 단추는 접지 않고 Project 로 바꾼다
    fireEvent.click(screen.getByRole('button', { name: S.project.title }));
    expect(useAppStore.getState().leftTool).toBe('project');
  });

  it('멤버가 없는 가상 그룹 탭은 그대로다', async () => {
    await mount({ group: true });
    expect(labels()).toEqual(ALL);
    expect(pressed()).toEqual([S.commitTool.title, S.dock.git]);
  });

  it('저장소 탭은 그대로다', async () => {
    await mount();
    act(() =>
      useAppStore.setState({
        sessions: { 84: { id: 84, kind: 'repo', path: '/r', name: 'r', parent: null } },
        sessionOrder: [84],
        activeSessionId: 84,
      }),
    );
    await tick();
    expect(labels()).toEqual(ALL);
    expect(pressed()).toEqual([S.commitTool.title, S.dock.git]);
  });
});

describe('개요 문서와 저장한 탭 복원', () => {
  it('일반 폴더에서는 복원·열기가 개요를 되살리지 않고, 사용자가 닫은 개요는 다시 맞춰도 닫혀 있다', () => {
    const store = createWorkspaceStore('folder');
    store.getState().setOverviewAvailable(false);
    store.getState().restoreDocs([NOTE], null, { at: 0, sticky: true });
    store.getState().openDoc(OVERVIEW_DOC, 'pinned');
    expect(store.getState().docs.map((d) => d.id)).toEqual([NOTE.id]);
    store.getState().setOverviewAvailable(true);
    store.getState().closeDoc(OVERVIEW_DOC.id);
    store.getState().setOverviewAvailable(true);
    expect(store.getState().docs.map((d) => d.id)).toEqual([NOTE.id]);
  });
});

describe('일반 폴더 탭의 동작', () => {
  /** 지금 상태로 만든 동작의 활성 여부. 일괄 흐름은 앱처럼 저장소가 있을 때만 켠다 */
  const enabledOf = (repoCount: number) => {
    const none = () => {};
    const actions = buildActions({
      app: useAppStore.getState(),
      session: null,
      tabKind: 'folder',
      folder: {
        enabled: repoCount > 0,
        root: ROOT,
        groupId: null,
        fetch: none,
        pull: none,
        push: none,
        createBranch: none,
        checkout: none,
        runCommand: none,
      },
    } as unknown as ActionContext);
    return (id: string) => actions.find((a) => a.id === id)?.enabled;
  };
  const GIT_ACTIONS = [
    'sync.fetch',
    'sync.pull',
    'sync.push',
    'branch.create',
    'branch.quickSwitch',
    'folder.runCommand',
    'commit.prepare',
    'view.toolCommit',
    'view.focusGraph',
    'view.focusDetail',
    'view.graphFilter',
    'view.search',
    'view.log',
  ];
  const FILE_ACTIONS = ['workspace.quickOpen', 'workspace.searchContent', 'view.terminal'];

  it('git 동작은 꺼지고 파일·터미널 동작은 켜져 있으며, 저장소가 생기면 git 동작도 켜진다', async () => {
    await mount();
    const plain = enabledOf(0);
    expect(GIT_ACTIONS.filter((id) => plain(id) !== false)).toEqual([]);
    expect(FILE_ACTIONS.filter((id) => plain(id) !== true)).toEqual([]);
    await rescan([REPO]);
    const withRepo = enabledOf(1);
    expect(GIT_ACTIONS.filter((id) => withRepo(id) !== true)).toEqual([]);
  });
});
