import { EditorView } from '@codemirror/view';
import { createNullClient, type IpcClient } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppBody } from '../App';
import { revealLabel } from '../features/project/file-actions-menu';
import { commandSourceOf } from '../features/workspace/editor-hints';
import { FileEditorCloseDialog } from '../features/workspace/FileEditorCloseDialog';
import { createAppStore, shownDock } from '../store/app-store';
import { useAppStore } from '../store/app-store-instance';
import { useFileCloseStore } from '../store/file-editor-close';
import { fileEditors } from '../store/file-editor-store';
import { clearFileSession } from '../store/file-sessions';
import { scopeSessionId } from '../store/repo-sessions';
import { disposeWorkspace, getWorkspaceStore, registerWorkspace } from '../store/session-registry';
import { createWorkspaceStore, fileViewDoc } from '../store/workspace-store';
import { installDialogStub, removeDialogStub } from './dialog-stub';

vi.mock('@mgit/terminal', () => ({ TerminalView: () => <div data-testid="terminal" /> }));
vi.mock('../features/home/HomeScreen', () => ({ HomeScreen: () => <div data-testid="home" /> }));

/** 테스트에서 필요한 값이 없으면 즉시 실패한다. */
function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Required test value is missing');
  return value;
}

const original = useAppStore.getState();
let nextSession = 9000;
const used: number[] = [];
let off: (() => void) | undefined;

beforeEach(() => {
  installDialogStub();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  localStorage.clear();
});
afterEach(async () => {
  cleanup();
  removeDialogStub();
  off?.();
  off = undefined;
  for (const session of used.splice(0)) {
    await fileEditors.discard(session);
    fileEditors.releaseSession(session);
    clearFileSession(session);
    disposeWorkspace(session);
  }
  useAppStore.setState(original, true);
  useFileCloseStore.setState({ pending: null });
});

/** 네이티브 경로 등록과 실제 바이트 저장을 분리해 관찰하는 파일 클라이언트다. */
function fixture() {
  const disk = new Map([
    ['/Downloads/a.ts', 'const n = 1;'],
    ['/Downloads/b.ts', 'second'],
  ]);
  const entries = new Map<string, string>();
  let revision = 1;
  const client: IpcClient = {
    ...createNullClient(),
    classifyOpenPath: vi.fn(async (path) => {
      if (!disk.has(path)) throw new Error('missing');
      return { directory: false, path };
    }),
    registerFile: vi.fn(async (session, path) => {
      const id = session ?? ++nextSession;
      if (session === null) used.push(id);
      const name = path.split('/').at(-1) ?? '';
      const key = `token/${encodeURIComponent(path)}`;
      entries.set(key, path);
      return { session: id, key, path, name };
    }),
    releaseFile: vi.fn(async (_session, key) => {
      entries.delete(key);
    }),
    closeFileSession: vi.fn(async () => {}),
    openExternal: vi.fn(async () => {}),
    openInTerminal: vi.fn(async (path) => path.slice(0, path.lastIndexOf('/'))),
    openTabsSet: vi.fn(async () => {}),
    fsReadEditableFile: vi.fn<IpcClient['fsReadEditableFile']>(async (_session, key) => {
      const path = entries.get(key);
      if (!path || !disk.has(path)) throw new Error('missing');
      return {
        kind: 'text',
        text: disk.get(path) ?? '',
        fileKey: `${nextSession}:${path}`,
        revision: String(revision),
        size: 12,
        bom: false,
        lineEnding: 'lf',
      };
    }),
    fsSaveFile: vi.fn<IpcClient['fsSaveFile']>(async (_session, key, expected, text) => {
      if (expected !== String(revision)) return { kind: 'conflict' };
      disk.set(entries.get(key) ?? '', text);
      return { kind: 'saved', revision: String(++revision) };
    }),
  };
  const app = createAppStore({
    client,
    pickDirectory: async () => null,
    pickFiles: async () => ['/Downloads/a.ts'],
  });
  return { app, client, disk };
}

/** 공유 앱 훅에 테스트 앱의 상태 변경을 연결한다. */
function mountApp(app: ReturnType<typeof createAppStore>) {
  useAppStore.setState(app.getState(), true);
  off = app.subscribe((state) => useAppStore.setState(state, true));
  render(
    <>
      <AppBody commands={commandSourceOf(() => [])} />
      <FileEditorCloseDialog />
    </>,
  );
}

describe('독립 파일 작업 공간', () => {
  it('동시 열기를 한 작업 공간으로 모으고 중복 탭과 영구 기록을 만들지 않는다', async () => {
    const { app, client } = fixture();
    await Promise.all([
      app.getState().openPaths(['/Downloads/a.ts']),
      app.getState().openPaths(['/Downloads/b.ts']),
    ]);
    expect(app.getState().sessionOrder).toHaveLength(1);
    const id = present(app.getState().activeSessionId);
    expect(getWorkspaceStore(id)?.getState().docs).toHaveLength(2);
    await app.getState().openPaths(['/Downloads/a.ts']);
    expect(getWorkspaceStore(id)?.getState().docs).toHaveLength(2);
    expect(client.registerFile).toHaveBeenCalledTimes(2);
    expect(client.openTabsSet).toHaveBeenLastCalledWith([]);
    expect(shownDock(app.getState()).tool).toBeNull();
    expect(
      scopeSessionId({ tab: { id, kind: 'files' }, ledgers: {}, activeRepo: '/old-repo' }),
    ).toBeNull();
  });

  it('실제 편집기에서 입력은 원본을 유지하고 ⌘S로 저장하며 닫기 취소·폐기를 지원한다', async () => {
    const { app, client, disk } = fixture();
    await app.getState().openFiles();
    mountApp(app);
    const editor = await screen.findByTestId('file-editor');
    const view = present(EditorView.findFromDOM(editor.querySelector('.cm-editor') as HTMLElement));
    expect(view).toBeTruthy();
    act(() =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'changed' } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(disk.get('/Downloads/a.ts')).toBe('const n = 1;');
    expect(client.fsSaveFile).not.toHaveBeenCalled();
    expect(screen.getByText(S.standaloneFiles.manual)).toBeTruthy();
    act(() => {
      fireEvent.keyDown(view.contentDOM, { key: 's', code: 'KeyS', ctrlKey: true });
    });
    await vi.waitFor(() => expect(disk.get('/Downloads/a.ts')).toBe('changed'));
    act(() =>
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'unsaved' } }),
    );
    const id = present(app.getState().activeSessionId);
    let closing!: Promise<void>;
    act(() => {
      closing = app.getState().closeSession(id);
    });
    await screen.findAllByText(S.standaloneFiles.closeMessage);
    expect(useFileCloseStore.getState().pending?.paths).toEqual(['/Downloads/a.ts']);
    act(() => useFileCloseStore.getState().choose('cancel'));
    await closing;
    expect(app.getState().sessions[id]).toBeTruthy();
    expect(disk.get('/Downloads/a.ts')).toBe('changed');
    act(() => {
      closing = app.getState().closeSession(id);
    });
    await vi.waitFor(() => expect(useFileCloseStore.getState().pending).not.toBeNull());
    act(() => useFileCloseStore.getState().choose('discard'));
    await act(async () => {
      await closing;
    });
    expect(app.getState().sessionOrder).toHaveLength(0);
    expect(disk.get('/Downloads/a.ts')).toBe('changed');
  });

  it('읽기 실패로 생긴 등록과 빈 작업 공간을 정리하고 나머지는 연다', async () => {
    const { app, client } = fixture();
    vi.mocked(client.fsReadEditableFile).mockRejectedValueOnce(new Error('read failed'));
    await app.getState().openPaths(['/Downloads/a.ts', '/Downloads/b.ts']);
    expect(client.releaseFile).toHaveBeenCalled();
    expect(client.closeFileSession).toHaveBeenCalledTimes(1);
    expect(app.getState().sessionOrder).toHaveLength(1);
    expect(
      getWorkspaceStore(present(app.getState().activeSessionId))?.getState().docs[0],
    ).toMatchObject({
      name: 'b.ts',
    });
  });
});

it('기존 저장소 미리보기 탭을 드롭하면 일반 탭과 수동 저장으로 전환한다', async () => {
  const { app, client } = fixture();
  const id = ++nextSession;
  used.push(id);
  vi.mocked(client.fsReadEditableFile).mockResolvedValue({
    kind: 'text',
    text: 'initial',
    fileKey: 'existing-repo-file',
    revision: '1',
    size: 7,
    bom: false,
    lineEnding: 'lf',
  });
  const ws = createWorkspaceStore('repo');
  registerWorkspace(id, ws);
  app.setState({
    sessions: { [id]: { id, kind: 'repo', path: '/Downloads', name: 'repo', parent: null } },
    sessionOrder: [id],
    activeSessionId: id,
  });
  ws.getState().openDoc(
    fileViewDoc({ name: 'a.ts', path: 'a.ts', repoPath: '/Downloads', repoName: 'repo' }),
    'preview',
  );
  const doc = await fileEditors.open(client, id, 'a.ts');
  if (!('fileKey' in doc)) throw new Error('Expected editable file');
  fileEditors.update(doc, doc.state.update({ changes: { from: 0, insert: 'new ' } }).state);
  await app.getState().openPaths(['/Downloads/a.ts']);
  expect(app.getState().sessionOrder).toEqual([id]);
  expect(ws.getState().docs).toHaveLength(1);
  expect(ws.getState().docs[0]?.pinned).toBe(true);
  expect(doc.saveMode).toBe('manual');
  expect(doc.timer).toBeUndefined();
  expect(client.registerFile).not.toHaveBeenCalled();
  expect(client.fsSaveFile).not.toHaveBeenCalled();
});

it('비활성 동명 파일의 우클릭은 Finder·터미널 순서로 정확한 절대 경로를 넘긴다', async () => {
  const { app, client, disk } = fixture();
  const first = '/Downloads/한글 폴더/같은 이름.ts';
  const second = '/Downloads/다른 폴더/같은 이름.ts';
  disk.set(first, 'first');
  disk.set(second, 'second');
  await app.getState().openPaths([first, second]);
  mountApp(app);
  await screen.findByTestId('file-editor');
  const tabs = screen.getAllByRole('tab', { name: /같은 이름.ts/ });
  expect(tabs).toHaveLength(2);
  expect(tabs[0]?.getAttribute('aria-selected')).toBe('false');
  fireEvent.contextMenu(present(tabs[0]));
  const labels = screen.getAllByRole('menuitem').map((item) => item.textContent);
  expect(
    labels.filter((label) => label === revealLabel() || label === S.actions.openTerminal),
  ).toEqual([revealLabel(), S.actions.openTerminal]);
  expect(screen.queryByRole('menuitem', { name: S.workspace.revealInProject })).toBeNull();
  expect(screen.queryByRole('menuitem', { name: S.project.menu.copyRelative })).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: revealLabel() }));
  await vi.waitFor(() => expect(client.openExternal).toHaveBeenCalledWith('reveal', first));
  fireEvent.contextMenu(present(tabs[0]));
  fireEvent.click(screen.getByRole('menuitem', { name: S.actions.openTerminal }));
  await vi.waitFor(() => expect(client.openInTerminal).toHaveBeenCalledWith(first));
  expect(app.getState().terminals.at(-1)?.cwd).toBe('/Downloads/한글 폴더');
  expect(shownDock(app.getState()).tool).toBe('terminal');
  expect(await screen.findByTestId('terminal')).toBeTruthy();
  expect(client.fsSaveFile).not.toHaveBeenCalled();
});

it('분할 파일 메뉴의 외부 터미널은 내장 창을 만들지 않고 미저장 내용을 보존한다', async () => {
  const { app, client } = fixture();
  vi.mocked(client.openInTerminal).mockResolvedValue(null);
  await app.getState().openPaths(['/Downloads/a.ts', '/Downloads/b.ts']);
  const id = present(app.getState().activeSessionId);
  const ws = present(getWorkspaceStore(id));
  const first = present(ws.getState().docs[0]);
  ws.getState().splitDoc(first.id, 'main');
  mountApp(app);
  const right = screen.getByRole('group', { name: S.workspace.split.sideGroup });
  const editor = await within(right).findByTestId('file-editor');
  const view = present(EditorView.findFromDOM(editor.querySelector('.cm-editor') as HTMLElement));
  act(() => view.dispatch({ changes: { from: 0, insert: 'unsaved ' } }));
  fireEvent.contextMenu(within(right).getByRole('tab', { name: /a.ts/ }));
  fireEvent.click(screen.getByRole('menuitem', { name: S.actions.openTerminal }));
  await vi.waitFor(() => expect(client.openInTerminal).toHaveBeenCalledWith('/Downloads/a.ts'));
  expect(app.getState().terminals).toHaveLength(0);
  expect(shownDock(app.getState()).tool).toBeNull();
  expect(fileEditors.hasDirty(id)).toBe(true);
  expect(client.fsSaveFile).not.toHaveBeenCalled();
});

it('Files 내장 터미널은 숨김·재표시·최대화를 지원하고 Git 도구는 차단한다', async () => {
  const { app } = fixture();
  await app.getState().openFiles();
  await app.getState().openInTerminal('/Downloads/a.ts');
  expect(shownDock(app.getState()).tool).toBe('terminal');
  app.getState().toggleDockMaximized();
  expect(shownDock(app.getState()).maximized).toBe(true);
  app.getState().hideDock();
  expect(shownDock(app.getState()).tool).toBeNull();
  app.getState().toggleDock('terminal');
  expect(shownDock(app.getState()).tool).toBe('terminal');
  app.getState().toggleDock('git', 'console');
  expect(shownDock(app.getState()).tool).toBe('terminal');
  app.getState().toggleDock('git', 'log');
  expect(shownDock(app.getState()).tool).toBe('terminal');
  expect(app.getState().terminals).toHaveLength(1);
});

it('파일 열기 동작 실패는 기존 오류를 표시하고 저장하거나 내장 터미널을 만들지 않는다', async () => {
  const { app, client } = fixture();
  await app.getState().openFiles();
  vi.mocked(client.openExternal).mockRejectedValue(new Error('file was deleted'));
  vi.mocked(client.openInTerminal).mockRejectedValue(new Error('cannot open terminal'));
  expect(await app.getState().openExternal('reveal', '/Downloads/a.ts')).toBe(false);
  expect(app.getState().lastError).toContain('file was deleted');
  expect(await app.getState().openInTerminal('/Downloads/a.ts')).toBe(false);
  expect(app.getState().lastError).toContain('cannot open terminal');
  expect(app.getState().terminals).toHaveLength(0);
  expect(client.fsSaveFile).not.toHaveBeenCalled();
});
