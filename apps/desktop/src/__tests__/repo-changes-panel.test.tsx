// 저장소 탭 Commit 도구 창의 변경 트리: 앱 전체를 그려 저장소 줄(branch)·압축 폴더·체크·열기·되돌리기·충돌 띠·F7 따라가기를 본다

import type { GraphViewProps } from '@mgit/graph-view';
import {
  createMockClient,
  GraphRangeCache,
  type IpcClient,
  type SessionId,
  type StatusEntry,
} from '@mgit/ipc';
import { formatShortcut, S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { App } from '../App';
import { getWorkspaceStore, useAppStore } from '../store';
import { createRepoWorkspace, DEFAULT_DOCK, sessionRevealHooks } from '../store/app-store';
import {
  clearSessionRegistry,
  disposeWorkspace,
  registerSession,
  registerWorkspace,
} from '../store/session-registry';
import { createSessionStore } from '../store/session-store';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

vi.mock('@mgit/graph-view', async (orig) => ({
  ...(await orig<typeof import('@mgit/graph-view')>()),
  GraphView: (_props: GraphViewProps) => <div data-testid="graph-view" />,
}));
vi.mock('@mgit/terminal', () => ({ TerminalView: () => <div data-testid="term" /> }));
vi.mock('../features/home/HomeScreen', () => ({ HomeScreen: () => <div data-testid="home" /> }));

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  // 변경 트리는 가상 스크롤이라 모든 줄이 그려지도록 높게 잡는다
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 3000 });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 1200 });
});

const REPO = '/mock/storefront-web';
const DEEP = 'src/main/java/co/kr/dto';
const originalClient = useAppStore.getState().client;
let mounted: SessionId[] = [];

/** 상태 항목 */
function entry(
  path: string,
  index: StatusEntry['index'],
  worktree: StatusEntry['worktree'],
  extra: Partial<StatusEntry> = {},
): StatusEntry {
  return {
    path,
    origPath: null,
    index,
    worktree,
    submodule: null,
    conflict: null,
    renameScore: null,
    ...extra,
  };
}

const ENTRIES = [
  entry(`${DEEP}/A.java`, 'unmodified', 'modified'),
  entry(`${DEEP}/B.java`, 'modified', 'unmodified'),
  entry('README.md', 'modified', 'modified'),
  entry('memo.txt', 'unmodified', 'untracked'),
];
const CONFLICT = entry(`${DEEP}/C.java`, 'unmerged', 'unmerged', { conflict: 'bothModified' });

/** 저장소 탭을 등록하고 앱 전체를 그린다 (왼쪽은 Commit 도구 창). 목의 쓰기는 부름만 보도록 바꿔 끼운다 */
async function mountRepo(entries: StatusEntry[], over: Partial<IpcClient> = {}) {
  const base = createMockClient({ rows: 60, scene: 'repo', progressIntervalMs: 0 });
  const calls = {
    stagePaths: vi.fn(async () => {}),
    unstagePaths: vi.fn(async () => {}),
    stageAll: vi.fn(async () => {}),
    unstageAll: vi.fn(async () => {}),
    rollbackPaths: vi.fn(async () => [1]),
  };
  const mock: IpcClient = { ...base, ...calls, ...over };
  const opened = await mock.openRepo(REPO, () => {});
  const id = opened.session;
  mounted.push(id);
  const cache = new GraphRangeCache({ fetchWindow: () => Promise.reject(new Error('x')) });
  const store = createSessionStore(
    opened,
    mock,
    cache,
    sessionRevealHooks(useAppStore.getState, id),
  );
  store.setState((s) => ({
    loadState: 'complete',
    totalRows: 60,
    status: { ...s.status, entries },
  }));
  registerSession(id, { cache, store });
  registerWorkspace(id, createRepoWorkspace(id, useAppStore.getState));
  act(() =>
    useAppStore.setState({
      sessions: { [id]: { id, kind: 'repo', path: REPO, name: 'storefront-web', parent: null } },
      sessionOrder: [id],
      activeSessionId: id,
      dock: DEFAULT_DOCK,
      leftTool: 'commit',
      commitTab: 'changes',
      client: mock,
      conflictLeave: null,
      toasts: [],
    }),
  );
  render(<App />);
  await tick();
  return { calls, id, store, ws: () => getWorkspaceStore(id)?.getState() };
}

/** Commit 도구 창 영역 */
const commit = () => within(document.querySelector('[data-panel="commit"]') as HTMLElement);
/** 변경 트리 */
const tree = () => commit().getByRole('tree', { name: S.commitTool.tree });
/** 트리의 줄을 `깊이 이름` 으로 */
const shape = () =>
  within(tree())
    .getAllByRole('treeitem')
    .map((r) => `${r.getAttribute('aria-level')} ${r.textContent}`);
/** 그 이름의 줄 */
function row(name: string): HTMLElement {
  const found = within(tree())
    .getAllByRole('treeitem')
    .find((r) => [...r.querySelectorAll('span')].some((s) => s.textContent === name));
  if (!found) {
    throw new Error(`줄 없음: ${name}`);
  }
  return found;
}
const checkOf = (name: string) => row(name).getAttribute('aria-checked');
/** 줄의 체크 상자를 누른다 */
const clickCheck = async (name: string) => {
  act(() => {
    fireEvent.click(row(name).querySelector('[data-check]') as HTMLElement);
  });
  await tick();
};
/** 우클릭해 열린 메뉴 항목의 글자 */
async function menuOf(name: string): Promise<string[]> {
  fireEvent.contextMenu(row(name));
  await tick();
  return screen.getAllByRole('menuitem').map((item) => {
    const copy = item.cloneNode(true) as HTMLElement;
    for (const key of copy.querySelectorAll('kbd')) key.remove();
    return copy.textContent ?? '';
  });
}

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
      client: originalClient,
      toasts: [],
      conflictLeave: null,
    }),
  );
  for (const id of mounted) {
    disposeWorkspace(id);
  }
  mounted = [];
  clearSessionRegistry();
});

describe('저장소 탭 변경 트리', () => {
  it('저장소 줄에 이름·branch·파일 수, 그 아래는 압축한 폴더와 파일. 체크는 git index 다', async () => {
    const { store } = await mountRepo(ENTRIES);
    const head = store.getState().refs.head;
    const branch = head.state === 'attached' ? head.branch : '';
    expect(branch).not.toBe('');
    expect(shape()).toEqual([
      `1 storefront-web${branch}${S.commitTool.files(4)}`,
      `2 ${DEEP}${S.commitTool.files(2)}`,
      '3 MA.java',
      '3 MB.java',
      '2 ?memo.txt',
      '2 MREADME.md',
    ]);
    expect(checkOf('storefront-web')).toBe('mixed');
    expect(checkOf(DEEP)).toBe('mixed');
    expect(checkOf('A.java')).toBe('false');
    expect(checkOf('B.java')).toBe('true');
    expect(checkOf('README.md')).toBe('mixed');
    // 저장소가 하나라 색 사각형이 없다
    expect(row('storefront-web').querySelector('[style*="--repo-color"]')).toBeNull();
  });

  it('체크를 누르면 빈 칸·가로줄은 stage, 체크는 unstage. 저장소는 전부, 폴더는 그 폴더', async () => {
    const { calls, id } = await mountRepo(ENTRIES);
    await clickCheck('A.java');
    expect(calls.stagePaths).toHaveBeenLastCalledWith(id, [`${DEEP}/A.java`]);
    await clickCheck('B.java');
    expect(calls.unstagePaths).toHaveBeenLastCalledWith(id, [`${DEEP}/B.java`]);
    await clickCheck(DEEP);
    expect(calls.stagePaths).toHaveBeenLastCalledWith(id, [DEEP]);
    await clickCheck('storefront-web');
    expect(calls.stageAll).toHaveBeenCalledTimes(1);
    expect(calls.unstageAll).not.toHaveBeenCalled();
  });

  it('쓰기가 도는 동안 누른 줄은 처리 중이고 다른 체크는 막힌다', async () => {
    let finish: () => void = () => {};
    const stagePaths = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { calls } = await mountRepo(ENTRIES, { stagePaths });
    await clickCheck('A.java');
    expect(row('A.java').textContent).toContain(S.commitTool.processing);
    expect(row('A.java').getAttribute('aria-busy')).toBe('true');
    expect(row('B.java').querySelector<HTMLElement>('[data-check]')?.dataset.disabled).toBe('true');
    await clickCheck('B.java');
    expect(calls.unstagePaths).not.toHaveBeenCalled();
    await act(async () => finish());
    await tick();
    expect(row('A.java').textContent).not.toContain(S.commitTool.processing);
    await clickCheck('B.java');
    expect(calls.unstagePaths).toHaveBeenCalledTimes(1);
  });

  it('파일을 누르면 작업 트리 diff(전부 stage 됐으면 staged)가 열리고 그 줄이 굵다. 일부만 stage 된 파일은 두 쪽을 바꾸는 단추가 있다', async () => {
    const { store, ws } = await mountRepo(ENTRIES);
    act(() => {
      fireEvent.click(row('A.java'));
    });
    await tick();
    expect(store.getState().selectedFile).toMatchObject({ path: `${DEEP}/A.java`, staged: false });
    expect(ws()?.sessionDocs[0]).toMatchObject({ kind: 'worktreeDiff', path: `${DEEP}/A.java` });
    expect(row('A.java').dataset.open).toBe('true');
    expect(screen.queryByRole('group', { name: S.workspace.diffArea })).toBeNull();
    act(() => {
      fireEvent.click(row('B.java'));
    });
    await tick();
    expect(store.getState().selectedFile).toMatchObject({ path: `${DEEP}/B.java`, staged: true });
    act(() => {
      fireEvent.click(row('README.md'));
    });
    await tick();
    const area = within(screen.getByRole('group', { name: S.workspace.diffArea }));
    act(() => {
      fireEvent.click(area.getByRole('button', { name: S.diff.stagedLabel }));
    });
    await tick();
    expect(store.getState().selectedFile).toMatchObject({ path: 'README.md', staged: true });
  });

  it('보는 diff 파일이 바뀌면 접힌 조상을 펴고 그 줄을 고른다. 트리에 포커스가 있으면 선택을 빼앗지 않는다', async () => {
    const { store } = await mountRepo(ENTRIES);
    act(() => {
      fireEvent.click(row(DEEP));
    });
    expect(() => row('A.java')).toThrow();
    act(() => {
      void store.getState().openFile(`${DEEP}/A.java`, false);
    });
    await tick();
    expect(row('A.java').getAttribute('aria-selected')).toBe('true');
    act(() => tree().focus());
    act(() => {
      void store.getState().openFile('memo.txt', false);
    });
    await tick();
    expect(row('A.java').getAttribute('aria-selected')).toBe('true');
    expect(row('memo.txt').getAttribute('aria-selected')).toBe('false');
  });

  it('우클릭 메뉴: 파일은 열기·이력·되돌리기·열기 프로그램, untracked 는 ignore 도, 폴더·저장소는 되돌리기와 열기', async () => {
    await mountRepo(ENTRIES);
    const labels = await menuOf('A.java');
    expect(labels.slice(0, 3)).toEqual([S.menu.showDiff, S.menu.blame, S.menu.fileHistory]);
    expect(labels).toContain(S.project.menu.rollback);
    expect(labels).toContain(S.actions.openEditor);
    expect(labels).toContain(S.actions.openTerminal);
    expect(labels).not.toContain(S.safety.ignore);
    act(() => {
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    });
    await tick();
    expect(await menuOf('memo.txt')).toContainEqual(expect.stringContaining(S.safety.ignore));
    act(() => {
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    });
    await tick();
    expect((await menuOf('storefront-web'))[0]).toBe(
      S.project.menu.many(S.project.menu.rollback, 4),
    );
  });

  it('편집기에서 열기는 그 파일의 절대 경로를 연다. 지워진 파일에는 항목이 없다', async () => {
    const { openInEditor } = useAppStore.getState();
    const open = vi.fn(async (_path: string) => true);
    act(() => useAppStore.setState({ openInEditor: open }));
    onTestFinished(() => useAppStore.setState({ openInEditor }));
    await mountRepo([
      ...ENTRIES,
      entry('gone.txt', 'unmodified', 'deleted'),
      entry('gone-staged.txt', 'deleted', 'unmodified'),
    ]);
    for (const name of ['gone.txt', 'gone-staged.txt']) {
      const labels = await menuOf(name);
      expect(labels).toContain(S.actions.openTerminal);
      expect(labels).not.toContain(S.actions.openEditor);
      act(() => {
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      });
      await tick();
    }
    await menuOf('A.java');
    act(() => {
      fireEvent.click(screen.getByRole('menuitem', { name: S.actions.openEditor }));
    });
    await tick();
    expect(open.mock.calls).toEqual([[`${REPO}/${DEEP}/A.java`]]);
  });

  it('머리의 되돌리기는 모든 변경을 고르지 않은 채 연다: 고른 묶음만 넘긴다', async () => {
    const { calls, id } = await mountRepo(ENTRIES);
    act(() => {
      fireEvent.click(commit().getByRole('button', { name: S.project.menu.rollback }));
    });
    await tick();
    const dialog = within(
      screen.getByRole('dialog', { name: S.rollback.titleOf('storefront-web') }),
    );
    const confirm = dialog.getByRole('button', { name: S.rollback.confirm }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    const group = dialog
      .getAllByRole('treeitem')
      .find((r) => r.textContent?.startsWith(S.rollback.tracked)) as HTMLElement;
    act(() => {
      fireEvent.click(group.querySelector('[data-check]') as HTMLElement);
    });
    act(() => {
      fireEvent.click(confirm);
    });
    await tick();
    expect(calls.rollbackPaths).toHaveBeenCalledWith(
      id,
      [`${DEEP}/A.java`, `${DEEP}/B.java`, 'README.md'],
      [],
    );
    expect(screen.queryByRole('dialog', { name: S.rollback.titleOf('storefront-web') })).toBeNull();
  });

  it('고른 줄에서 ⌥⌘Z(Windows·Linux 는 Ctrl+Alt+Z) 로 되돌리기 화면을 연다. 메뉴에도 그 키가 보인다', async () => {
    await mountRepo(ENTRIES);
    const mac = /Mac/.test(navigator.platform ?? '');
    const press = () =>
      act(() => {
        fireEvent.keyDown(tree(), {
          key: mac ? 'Ω' : 'z',
          code: 'KeyZ',
          altKey: true,
          ...(mac ? { metaKey: true } : { ctrlKey: true }),
        });
      });
    const opened = () =>
      screen.queryByRole('dialog', { name: S.rollback.titleOf('storefront-web') });
    act(() => tree().focus());
    // 고른 줄이 없으면 모든 변경
    press();
    expect(within(opened() as HTMLElement).getByTitle('README.md')).toBeTruthy();
    act(() => {
      fireEvent.click(
        within(opened() as HTMLElement).getByRole('button', { name: S.confirm.cancel }),
      );
    });
    act(() => {
      fireEvent.click(row(DEEP));
    });
    press();
    const dialog = within(opened() as HTMLElement);
    expect(dialog.getByTitle(`${DEEP}/A.java`)).toBeTruthy();
    expect(dialog.queryByTitle('README.md')).toBeNull();
    act(() => {
      fireEvent.click(dialog.getByRole('button', { name: S.confirm.cancel }));
    });
    fireEvent.contextMenu(row('memo.txt'));
    await tick();
    const item = screen.getByRole('menuitem', { name: new RegExp(S.project.menu.rollback) });
    expect(item.querySelector('kbd')?.textContent).toBe(formatShortcut('mod+alt+z'));
  });

  it('모두 접기는 저장소 줄까지만 접고 모두 펼치기로 되돌린다. 변경이 없으면 안내만 보이고 단추가 꺼진다', async () => {
    const { store } = await mountRepo(ENTRIES);
    const button = (name: string) => commit().getByRole('button', { name }) as HTMLButtonElement;
    act(() => {
      fireEvent.click(button(S.commitTool.collapseAll));
    });
    expect(shape()).toHaveLength(1);
    act(() => {
      fireEvent.click(button(S.commitTool.expandAll));
    });
    expect(shape()).toHaveLength(6);
    act(() => store.setState((s) => ({ status: { ...s.status, entries: [] } })));
    expect(commit().queryByRole('tree')).toBeNull();
    expect(commit().getByText(S.commitTool.empty)).toBeTruthy();
    for (const name of [
      S.project.menu.rollback,
      S.commitTool.expandAll,
      S.commitTool.collapseAll,
    ]) {
      expect(button(name).disabled, name).toBe(true);
    }
    expect(button(S.safety.fileBackups).disabled).toBe(false);
  });
});

describe('되돌리기 키는 어디서든 된다 (대상은 포커스가 있는 곳이 정한다)', () => {
  /** 포커스가 있는 곳에서 되돌리기 키를 누른다 */
  const press = async () => {
    const mac = /Mac/.test(navigator.platform ?? '');
    act(() => {
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: mac ? 'Ω' : 'z',
        code: 'KeyZ',
        altKey: true,
        ...(mac ? { metaKey: true } : { ctrlKey: true }),
      });
    });
    await tick();
  };
  /** 열린 되돌리기 화면의 파일 경로들. 닫혀 있으면 null */
  const files = () => {
    const dialog = screen.queryByRole('dialog', { name: S.rollback.titleOf('storefront-web') });
    return dialog
      ? [...dialog.querySelectorAll('[data-kind="file"] [title]')].flatMap((el) => {
          const title = el.getAttribute('title') ?? '';
          return ENTRIES.some((e) => e.path === title) ? [title] : [];
        })
      : null;
  };
  const ALL = [`${DEEP}/A.java`, `${DEEP}/B.java`, 'README.md', 'memo.txt'];
  /** 되돌리기 화면을 닫는다 */
  const cancel = () =>
    act(() => {
      fireEvent.click(
        within(
          screen.getByRole('dialog', { name: S.rollback.titleOf('storefront-web') }),
        ).getByRole('button', { name: S.confirm.cancel }),
      );
    });

  it('Git 로그·브랜치 칸·커밋 입력·포커스가 없는 곳에서는 모든 변경', async () => {
    await mountRepo(ENTRIES);
    const log = document.querySelector('[data-panel="git-log"]') as HTMLElement;
    log.tabIndex = -1;
    const places = [
      log,
      within(document.querySelector('[data-panel="git-branches"]') as HTMLElement).getByRole(
        'tree',
      ),
      commit().getByPlaceholderText(S.commit.summary),
      document.body,
    ];
    for (const place of places) {
      act(() =>
        place === document.body ? (document.activeElement as HTMLElement).blur() : place.focus(),
      );
      await press();
      expect(files()?.sort(), place.tagName).toEqual([...ALL].sort());
      cancel();
    }
  });

  it('Project 트리에서는 고른 것만, 변경이 없는 것을 골랐으면 알리기만 한다. 맨 위는 모든 변경', async () => {
    const { store } = await mountRepo(ENTRIES);
    act(() => useAppStore.getState().setLeftTool('project'));
    await tick();
    const project = document.querySelector('[data-panel="project"] [role="tree"]') as HTMLElement;
    const select = async (path: string) => {
      act(() => store.getState().fileTree.getState().select(path));
      await tick();
      act(() => project.focus());
      await press();
    };
    await select('memo.txt');
    expect(files()).toEqual(['memo.txt']);
    cancel();
    await select('package.json');
    expect(files()).toBeNull();
    expect(useAppStore.getState().toasts.map((t) => t.title)).toContain(S.rollback.nothingPicked);
    await select('');
    expect(files()?.length).toBe(ALL.length);
  });

  it('편집기에서는 보고 있는 작업 트리 파일만', async () => {
    const { store } = await mountRepo(ENTRIES);
    act(() => {
      void store.getState().openFile('README.md', false);
    });
    await tick();
    act(() => (document.querySelector('[data-panel="editor"]') as HTMLElement).focus());
    await press();
    expect(files()).toEqual(['README.md']);
  });
});

describe('충돌이 있는 저장소 탭 변경 트리', () => {
  it('충돌 띠가 보이고, 충돌 파일은 체크할 수 없다. 누르면 머지 편집기가 열린다', async () => {
    const conflictFile = vi.fn(() => new Promise<never>(() => {}));
    const { calls, store, id } = await mountRepo([...ENTRIES, CONFLICT], { conflictFile });
    expect(commit().getByText(S.changes.conflicts(1))).toBeTruthy();
    expect(commit().getByRole('button', { name: S.assist.rulesButton })).toBeTruthy();
    await clickCheck('C.java');
    expect(calls.stagePaths).not.toHaveBeenCalled();
    act(() => {
      fireEvent.click(row('C.java'));
    });
    await tick();
    expect(store.getState().selectedFile).toBeNull();
    expect(conflictFile).toHaveBeenCalledWith(id, `${DEEP}/C.java`);
  });

  it('폴더·저장소를 체크하면 충돌 파일만 빼고 부르고 건너뛴 수를 알린다', async () => {
    const { calls, id } = await mountRepo([...ENTRIES, CONFLICT]);
    await clickCheck(DEEP);
    expect(calls.stagePaths).toHaveBeenLastCalledWith(id, [`${DEEP}/A.java`]);
    expect(useAppStore.getState().toasts.map((t) => t.title)).toContain(
      S.commitTool.skipped('storefront-web', 1),
    );
    await clickCheck('storefront-web');
    expect(calls.stageAll).not.toHaveBeenCalled();
    expect(calls.stagePaths).toHaveBeenLastCalledWith(id, [
      `${DEEP}/A.java`,
      'README.md',
      'memo.txt',
    ]);
  });

  it('충돌 파일은 우클릭의 해결 표시로 stage 한다', async () => {
    const { calls, id } = await mountRepo([...ENTRIES, CONFLICT]);
    expect((await menuOf('C.java')).slice(0, 2)).toEqual([
      S.commitTool.resolveConflict,
      S.commitTool.markResolved,
    ]);
    act(() => {
      fireEvent.click(screen.getByRole('menuitem', { name: S.commitTool.markResolved }));
    });
    await tick();
    expect(calls.stagePaths).toHaveBeenCalledWith(id, [`${DEEP}/C.java`]);
  });
});
