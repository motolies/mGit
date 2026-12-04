import type { GraphViewProps } from '@mgit/graph-view';
import {
  type AmendPreview,
  type BatchResult,
  createMockClient,
  type IndexWriteResult,
  type SessionId,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { App } from '../App';
import { useFindWindow } from '../features/find/find-store';
import { revealLabel } from '../features/project/file-actions-menu';
import { getFolderStore, getWorkspaceStore, useAppStore } from '../store';
import { DEFAULT_DOCK, type LeftTool } from '../store/app-store';
import { createFolderStore } from '../store/folder-store';
import {
  clearSessionRegistry,
  disposeFolder,
  disposeWorkspace,
  registerFolder,
  registerWorkspace,
} from '../store/session-registry';
import { conflictDocId, createWorkspaceStore } from '../store/workspace-store';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

// 로그·터미널·홈은 jsdom 에서 그리지 않는다 (뷰 자체는 각 패키지가 테스트한다)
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

// 목 폴더 장면 (계획 부록 "W14 ① 에서 확정"의 확인용 저장소)
const FOLDER = '/mock/acme-platform';
const AUTH = `${FOLDER}/auth-service`;
const CATALOG = `${FOLDER}/catalog-service`;
const WEB = `${FOLDER}/web-console`;
const ORDERS = 'apps/console/src/shared/api/orders.ts';
const MOD = /Mac/.test(navigator.platform ?? '') ? { metaKey: true } : { ctrlKey: true };

const originalClient = useAppStore.getState().client;
let mounted: SessionId[] = [];

/** 폴더 탭을 등록하고 앱 전체를 그린다. 앱 스토어·폴더 스토어의 클라이언트는 같은 목이다 */
async function mountFolder(leftTool: LeftTool = 'commit', folderOps = 0) {
  const mock = createMockClient({ rows: 60, scene: 'folder', progressIntervalMs: 0, folderOps });
  const opened = await mock.openFolder(FOLDER, (e) =>
    getFolderStore(e.session)?.getState().applyEvent(e),
  );
  const id = opened.session;
  mounted.push(id);
  registerFolder(id, createFolderStore(opened, mock));
  registerWorkspace(
    id,
    createWorkspaceStore('folder', {
      closeSessionDoc: (doc) => useAppStore.getState().closeRepoDiff(id, doc.repoPath),
    }),
  );
  act(() =>
    useAppStore.setState({
      sessions: { [id]: { id, kind: 'folder', path: FOLDER, name: 'acme-platform', parent: null } },
      sessionOrder: [id],
      activeSessionId: id,
      dock: DEFAULT_DOCK,
      leftTool,
      client: mock,
      repoSessions: {},
      repoSessionOpening: {},
      toasts: [],
    }),
  );
  render(<App />);
  await tick();
  await tick();
  return { mock, id };
}

/** Commit 도구 창 영역 */
const commitArea = () => document.querySelector<HTMLElement>('[data-panel="commit"]');
/** 변경 트리에서 그 이름의 줄 */
function crow(name: string): HTMLElement {
  const area = commitArea();
  if (!area) {
    throw new Error('Commit 도구 창이 없다');
  }
  const found = within(area)
    .getAllByRole('treeitem')
    .find((r) => [...r.querySelectorAll('span')].some((s) => s.textContent === name));
  if (!found) {
    throw new Error(`줄 없음: ${name}`);
  }
  return found;
}
/** 줄의 체크 상태 (`aria-checked`) */
const checkOf = (name: string) => crow(name).getAttribute('aria-checked');
/** 줄의 체크 상자를 누른다 */
const clickCheck = (name: string) =>
  act(() => {
    fireEvent.click(crow(name).querySelector('[data-check]') as HTMLElement);
  });
/** 띠 버튼 */
const stripe = (label: string) =>
  within(
    document.querySelector('[role="toolbar"][aria-orientation="vertical"]') as HTMLElement,
  ).getByRole('button', { name: label });
/** 커밋 메시지 입력란 */
const messageBox = () =>
  within(commitArea() as HTMLElement).getByRole<HTMLTextAreaElement>('textbox', {
    name: S.commitTool.message,
  });
/** 커밋 버튼 */
const commitButton = () =>
  within(commitArea() as HTMLElement).getByRole<HTMLButtonElement>('button', {
    name: S.commitTool.commit,
  });
/** 키를 누른다 (앱은 window 에서 받는다) */
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(() => {
    fireEvent.keyDown(document.body, { key, ...init });
  });

beforeEach(() => {
  localStorage.clear();
  installDialogStub();
  (globalThis as { __mgitMockBatches?: unknown[] }).__mgitMockBatches = [];
});

afterEach(() => {
  cleanup();
  removeDialogStub();
  act(() =>
    useAppStore.setState({
      shortcutOverrides: {},
      sessions: {},
      sessionOrder: [],
      activeSessionId: null,
      repoSessions: {},
      repoSessionOpening: {},
      client: originalClient,
      toasts: [],
    }),
  );
  for (const id of mounted) {
    disposeFolder(id);
    disposeWorkspace(id);
  }
  mounted = [];
  clearSessionRegistry();
});

describe('Commit 도구 창 자리 (WS-05, ⌘0)', () => {
  it('⌘0·띠 버튼으로 Project 자리에 번갈아 뜨고, 메시지 초안은 도구 창을 바꿔도 남는다', async () => {
    await mountFolder('project');
    expect(commitArea()).toBeNull();
    expect(document.querySelector('[data-panel="project"]')).not.toBeNull();
    press('0', /Mac/.test(navigator.platform ?? '') ? { metaKey: true } : { altKey: true });
    await tick();
    expect(useAppStore.getState().leftTool).toBe('commit');
    expect(commitArea()).not.toBeNull();
    expect(document.querySelector('[data-panel="project"]')).toBeNull();
    expect(stripe(S.commitTool.title).getAttribute('aria-pressed')).toBe('true');

    act(() => fireEvent.change(messageBox(), { target: { value: 'fix: 주문 내보내기' } }));
    act(() => fireEvent.click(stripe(S.project.title)));
    await tick();
    expect(commitArea()).toBeNull();
    act(() => fireEvent.click(stripe(S.commitTool.title)));
    await tick();
    expect(messageBox().value).toBe('fix: 주문 내보내기');
    // 띠 버튼을 다시 누르면 접힌다
    act(() => fireEvent.click(stripe(S.commitTool.title)));
    expect(useAppStore.getState().leftTool).toBeNull();
  });

  it('폴더 탭의 띠에는 Pull Requests 단추가 없다. 저장된 값이 Pull Requests(저장소 탭 전용, W24)여도 Project 가 보이고 Project 단추로 접힌다', async () => {
    await mountFolder('pullRequests');
    const labels = within(
      document.querySelector('[role="toolbar"][aria-orientation="vertical"]') as HTMLElement,
    )
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));
    expect(labels).toEqual([S.project.title, S.commitTool.title, S.dock.git, S.terminal.title]);
    expect(document.querySelector('[data-panel="project"]')).not.toBeNull();
    expect(document.querySelector('[data-panel="pull-requests"]')).toBeNull();
    expect(stripe(S.project.title).getAttribute('aria-pressed')).toBe('true');
    // 저장된 값은 그대로 (PR 이 있는 저장소 탭으로 가면 다시 PR)
    expect(useAppStore.getState().leftTool).toBe('pullRequests');
    act(() => fireEvent.click(stripe(S.project.title)));
    expect(useAppStore.getState().leftTool).toBeNull();
    expect(stripe(S.project.title).getAttribute('aria-pressed')).toBe('false');
    // Commit 도구 창(폴더 모드)은 그대로 열린다
    act(() => fireEvent.click(stripe(S.commitTool.title)));
    await tick();
    expect(commitArea()).not.toBeNull();
    expect(commitArea()?.querySelector('header')?.textContent).toBe(S.commitTool.title);
  });

  it('폴더 모드에는 탭이 없다: 머리는 제목과 도구 단추뿐이고 내용은 변경 트리·커밋 영역 그대로 (W23 의 변경 | Stash 는 저장소 탭만)', async () => {
    // 저장소 탭에서 Stash 탭을 보다 와도 폴더 탭은 같은 모양이다 (탭 상태는 앱 전역이지만 폴더 모드는 보지 않는다)
    act(() => useAppStore.getState().setCommitTab('stash'));
    await mountFolder('commit');
    const area = within(commitArea() as HTMLElement);
    expect(area.queryByRole('tablist')).toBeNull();
    expect(area.queryByRole('tab')).toBeNull();
    expect(area.queryByRole('tabpanel')).toBeNull();
    const header = commitArea()?.querySelector('header');
    expect(header?.textContent).toBe(S.commitTool.title);
    expect(
      within(header as HTMLElement)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual([
      S.treeView.options,
      S.project.menu.rollback,
      S.commitTool.expandAll,
      S.commitTool.collapseAll,
      S.commitTool.refresh,
    ]);
    expect(area.getByRole('tree', { name: S.commitTool.tree })).toBeTruthy();
    expect(messageBox()).toBeTruthy();
    expect(area.queryByRole('listbox', { name: S.stash.list })).toBeNull();
    act(() => useAppStore.getState().setCommitTab('changes'));
  });

  it('개요 탭의 "변경" 보기는 없고 Commit 도구 창을 여는 진입점이 있다 (FolderChanges 이전)', async () => {
    await mountFolder('project');
    const editor = within(document.querySelector('[data-panel="editor"]') as HTMLElement);
    // W17: 보기 전환이 없다 (커밋 검색은 로그 필터 바로 옮겼다). 옛 통합 변경 보기의 커밋 입력란·검색 칸도 없다
    expect(editor.getByRole('table')).toBeTruthy();
    expect(editor.queryByRole('textbox')).toBeNull();
    act(() => fireEvent.click(editor.getByRole('button', { name: S.folder.openCommitTool })));
    await tick();
    expect(useAppStore.getState().leftTool).toBe('commit');
    expect(commitArea()).not.toBeNull();
  });
});

describe('세 상태 체크 = git index (W14)', () => {
  it('web-console 에 체크·중간·빔이 모두 보이고 저장소·폴더 줄이 아래를 모은다. 변경이 있는 저장소만 나온다', async () => {
    await mountFolder();
    expect(checkOf('OrderTable.tsx')).toBe('true');
    expect(checkOf('StatusFilter.tsx')).toBe('mixed');
    expect(checkOf('orders.ts')).toBe('false');
    expect(checkOf('Table.stories.tsx')).toBe('false');
    expect(checkOf('filters')).toBe('mixed');
    expect(checkOf('web-console')).toBe('mixed');
    expect(checkOf('shared')).toBe('false');
    // 저장소 줄: 브랜치·파일 수. 변경 없는 저장소(api-gateway)·요약 실패로 목록에 없는 저장소는 줄이 없다
    expect(crow('web-console').textContent).toContain('staging');
    expect(crow('web-console').textContent).toContain(S.commitTool.files(8));
    const repos = within(commitArea() as HTMLElement)
      .getAllByRole('treeitem')
      .filter((r) => r.getAttribute('data-kind') === 'repo')
      .map(
        (r) =>
          [...r.querySelectorAll('span')].find((s) => s.getAttribute('title')?.startsWith(FOLDER))
            ?.textContent,
      );
    expect(repos).toEqual([
      'auth-service',
      'catalog-service',
      'design-system-hotfix',
      'web-console',
    ]);
    // 진행 중 작업은 저장소 줄에 보인다
    expect(crow('catalog-service').textContent).toContain(S.project.rebasing);
  });

  it('파일 체크 → 그 저장소·그 경로로 stage 하고, 다시 읽은 값으로 체크가 채워지며 상위가 따라간다. 해제는 unstage', async () => {
    const { mock, id } = await mountFolder();
    const stage = vi.spyOn(mock, 'folderStage');
    const unstage = vi.spyOn(mock, 'folderUnstage');
    clickCheck('orders.ts');
    await tick();
    expect(stage).toHaveBeenCalledWith(id, WEB, { kind: 'paths', paths: [ORDERS] });
    expect(checkOf('orders.ts')).toBe('true');
    expect(checkOf('api')).toBe('true');
    expect(checkOf('shared')).toBe('mixed');

    clickCheck('orders.ts');
    await tick();
    expect(unstage).toHaveBeenCalledWith(id, WEB, { kind: 'paths', paths: [ORDERS] });
    expect(checkOf('orders.ts')).toBe('false');
  });

  it('이름이 바뀐 파일의 해제는 새 경로와 옛 경로를 함께 보내고, 폴더 줄은 그 디렉터리, 저장소 줄은 전부다', async () => {
    const { mock, id } = await mountFolder();
    const stage = vi.spyOn(mock, 'folderStage');
    const unstage = vi.spyOn(mock, 'folderUnstage');
    clickCheck('OrderExport.tsx');
    await tick();
    expect(unstage).toHaveBeenCalledWith(id, WEB, {
      kind: 'paths',
      paths: [
        'apps/console/src/pages/orders/OrderExport.tsx',
        'apps/console/src/pages/orders/Export.tsx',
      ],
    });
    clickCheck('filters');
    await tick();
    expect(stage).toHaveBeenLastCalledWith(id, WEB, {
      kind: 'paths',
      paths: ['apps/console/src/pages/orders/filters'],
    });
    expect(checkOf('filters')).toBe('true');
    clickCheck('web-console');
    await tick();
    expect(stage).toHaveBeenLastCalledWith(id, WEB, { kind: 'all' });
    expect(checkOf('web-console')).toBe('true');
    // 어떤 호출도 빈 경로 목록을 보내지 않았다
    for (const call of [...stage.mock.calls, ...unstage.mock.calls]) {
      const target = call[2];
      expect(target.kind === 'all' || target.paths.length > 0).toBe(true);
    }
  });

  it('충돌 파일은 체크할 수 없다 (호출 없음, 사유 툴팁·⚠). 누르면 그 저장소의 머지 편집기 탭을 연다 (W15)', async () => {
    const { mock, id } = await mountFolder();
    const stage = vi.spyOn(mock, 'folderStage');
    const open = vi.spyOn(mock, 'folderOpenRepoSession');
    const conflict = crow('FacetBuilder.kt');
    expect(conflict.getAttribute('aria-checked')).toBe('false');
    const box = conflict.querySelector('[data-check]') as HTMLElement;
    expect(box.getAttribute('data-disabled')).toBe('true');
    expect(box.getAttribute('title')).toBe(S.commitTool.conflictFile);
    expect(within(conflict).getByRole('img', { name: S.commitTool.conflictFile })).toBeTruthy();
    clickCheck('FacetBuilder.kt');
    await tick();
    expect(stage).not.toHaveBeenCalled();
    act(() => fireEvent.click(conflict));
    await tick();
    await tick();
    // W14 에서는 안내만 했다. W15 부터 그 저장소 세션을 열어 충돌 탭을 보인다
    expect(open).toHaveBeenCalledWith(id, CATALOG, expect.any(Function));
    expect(getWorkspaceStore(id)?.getState().activeDocId).toBe(conflictDocId(CATALOG));
  });

  it('충돌 파일을 품은 폴더를 누르면 충돌만 빼고 쓰고, 건너뛴 것을 알린다', async () => {
    const { mock, id } = await mountFolder();
    const unstage = vi.spyOn(mock, 'folderUnstage');
    // 충돌을 빼면 stage 된 두 파일뿐이라 체크 상태다 → 누르면 unstage
    expect(checkOf('src/search')).toBe('true');
    clickCheck('src/search');
    await tick();
    expect(unstage).toHaveBeenCalledWith(id, CATALOG, { kind: 'paths', paths: ['src/search'] });
    expect(checkOf('src/search')).toBe('false');
    expect(checkOf('FacetBuilder.kt')).toBe('false');
    const toast = useAppStore.getState().toasts.at(-1);
    expect(toast?.title).toBe(S.commitTool.skipped('catalog-service', 1));
    expect(toast?.message).toBe('src/search/facets/FacetBuilder.kt');
  });

  it('호출이 도는 동안 그 줄은 "처리 중" 이고 같은 저장소의 체크는 막힌다. 실패하면 사유를 알리고 표시는 그대로다', async () => {
    const { mock } = await mountFolder();
    let fail: (e: unknown) => void = () => {};
    const stage = vi.spyOn(mock, 'folderStage').mockImplementation(
      () =>
        new Promise<IndexWriteResult>((_resolve, reject) => {
          fail = reject;
        }),
    );
    clickCheck('orders.ts');
    await tick();
    expect(crow('orders.ts').getAttribute('aria-busy')).toBe('true');
    expect(crow('orders.ts').textContent).toContain(S.commitTool.processing);
    // 같은 저장소의 다른 줄은 막히고(툴팁이 사유) 눌러도 부르지 않는다
    const other = crow('ko.json').querySelector('[data-check]') as HTMLElement;
    expect(other.getAttribute('title')).toBe(S.commitTool.repoBusy);
    clickCheck('ko.json');
    expect(stage).toHaveBeenCalledTimes(1);
    // 다른 저장소는 막히지 않는다
    expect(
      crow('rate-limit.yaml').querySelector('[data-check]')?.getAttribute('data-disabled'),
    ).toBeNull();

    await act(async () => {
      fail({ kind: 'gitFailed', args: ['add'], stderr: 'fatal: boom', status: 128 });
    });
    await tick();
    expect(crow('orders.ts').getAttribute('aria-busy')).toBeNull();
    expect(checkOf('orders.ts')).toBe('false');
    expect(useAppStore.getState().toasts.at(-1)?.title).toBe(
      S.commitTool.writeFailed('web-console'),
    );
  });

  it('키보드: Space = 체크, Enter = 열기 (트리가 포커스를 받는다)', async () => {
    const { mock, id } = await mountFolder();
    const stage = vi.spyOn(mock, 'folderStage');
    const open = vi.spyOn(mock, 'folderOpenRepoSession');
    const tree = within(commitArea() as HTMLElement).getByRole('tree', { name: S.commitTool.tree });
    act(() => tree.focus());
    act(() => fireEvent.keyDown(tree, { key: 'Home' }));
    // 맨 위 줄은 루트, 그 다음 줄 = auth-service (중간) → Space 로 그 저장소만 전부 stage
    act(() => fireEvent.keyDown(tree, { key: 'ArrowDown' }));
    act(() => fireEvent.keyDown(tree, { key: ' ' }));
    await tick();
    expect(stage.mock.calls).toEqual([[id, AUTH, { kind: 'all' }]]);
    // 맨 아래 줄(파일)에서 Enter → 그 저장소 세션으로 diff 를 연다
    act(() => fireEvent.keyDown(tree, { key: 'End' }));
    act(() => fireEvent.keyDown(tree, { key: 'Enter' }));
    await tick();
    expect(open).toHaveBeenCalledWith(id, WEB, expect.any(Function));
  });
});

describe('루트 체크 (모든 저장소)', () => {
  const ROOT = S.commitTool.root;
  const HOTFIX = `${FOLDER}/design-system-hotfix`;
  const ALL = { kind: 'all' };
  /** 변경 트리 */
  const tree = () =>
    within(commitArea() as HTMLElement).getByRole('tree', { name: S.commitTool.tree });
  /** 루트의 체크 상자 */
  const rootBox = () => crow(ROOT).querySelector('[data-check]') as HTMLElement;
  /** 그 저장소의 변경 항목 (폴더 스토어가 마지막으로 읽은 값) */
  const entriesOf = (id: SessionId, path: string) =>
    getFolderStore(id)
      ?.getState()
      .changes.find((c) => c.path === path)?.entries;

  /** 저장소 줄에 적힌 파일 수의 합 */
  const filesShown = () =>
    within(commitArea() as HTMLElement)
      .getAllByRole('treeitem')
      .filter((r) => r.getAttribute('data-kind') === 'repo')
      .reduce((sum, r) => sum + Number(/파일 (\d+)개/.exec(r.textContent ?? '')?.[1] ?? 0), 0);

  it('맨 위에 모든 저장소 · 저장소 수 · 파일 수가 보이고 저장소는 한 단계 아래다. 커밋할 수 없는 저장소는 체크에서 뺐다고 알린다', async () => {
    await mountFolder();
    const items = within(commitArea() as HTMLElement).getAllByRole('treeitem');
    const root = crow(ROOT);
    expect(items[0]).toBe(root);
    expect(root.textContent).toBe(`${ROOT}· ${S.commitTool.rootSummary(4, filesShown())}`);
    expect([root.getAttribute('aria-level'), root.getAttribute('aria-setsize')]).toEqual([
      '1',
      '1',
    ]);
    expect(root.getAttribute('aria-expanded')).toBe('true');
    expect(root.getAttribute('aria-checked')).toBe('mixed');
    expect(rootBox().getAttribute('data-state')).toBe('mixed');
    // 좁은 창에서 잘려도 툴팁으로 저장소·파일 수를 볼 수 있다
    expect([...root.querySelectorAll('[title]')].map((el) => el.getAttribute('title'))).toContain(
      `${S.commitTool.rootSummary(4, filesShown())}\n${S.commitTool.rootExcluded(1)}`,
    );
    expect(rootBox().getAttribute('title')).toBe(
      `${S.commitTool.check.mixed}\n${S.commitTool.rootExcluded(1)}`,
    );
    expect(
      ['auth-service', 'catalog-service', 'design-system-hotfix', 'web-console'].map((name) => {
        const row = crow(name);
        return [
          row.getAttribute('aria-level'),
          row.getAttribute('aria-posinset'),
          row.getAttribute('aria-setsize'),
        ];
      }),
    ).toEqual([
      ['2', '1', '4'],
      ['2', '2', '4'],
      ['2', '3', '4'],
      ['2', '4', '4'],
    ]);
  });

  it('중간에서 누르면 커밋할 수 있는 저장소 전부 stage, 체크에서 누르면 전부 unstage. 진행 중 저장소의 index 는 그대로이고 그 때문에 중간으로 남지 않는다', async () => {
    const { mock, id } = await mountFolder();
    const stage = vi.spyOn(mock, 'folderStage');
    const unstage = vi.spyOn(mock, 'folderUnstage');
    // rebase 중인 catalog 를 빔으로 만들어 둔다 (셌다면 루트가 "중간"으로 남는다)
    clickCheck('src/search');
    await tick();
    expect(checkOf('catalog-service')).toBe('false');
    unstage.mockClear();
    const catalog = entriesOf(id, CATALOG);

    clickCheck(ROOT);
    await tick();
    expect(stage.mock.calls).toEqual([
      [id, AUTH, ALL],
      [id, HOTFIX, ALL],
      [id, WEB, ALL],
    ]);
    expect(unstage).not.toHaveBeenCalled();
    expect(checkOf(ROOT)).toBe('true');
    expect(['auth-service', 'design-system-hotfix', 'web-console'].map(checkOf)).toEqual([
      'true',
      'true',
      'true',
    ]);
    expect(checkOf('catalog-service')).toBe('false');
    expect(entriesOf(id, CATALOG)).toEqual(catalog);
    expect(useAppStore.getState().toasts.filter((t) => t.kind === 'error')).toEqual([]);

    stage.mockClear();
    clickCheck(ROOT);
    await tick();
    expect(stage).not.toHaveBeenCalled();
    expect(unstage.mock.calls).toEqual([
      [id, AUTH, ALL],
      [id, HOTFIX, ALL],
      [id, WEB, ALL],
    ]);
    expect(checkOf(ROOT)).toBe('false');
    expect(entriesOf(id, CATALOG)).toEqual(catalog);

    // 빔에서 누르면 다시 전부 stage
    clickCheck(ROOT);
    await tick();
    expect(stage.mock.calls.map((c) => c[1])).toEqual([AUTH, HOTFIX, WEB]);
    expect(checkOf(ROOT)).toBe('true');
  });

  it('이미 전부 stage 된 저장소는 다시 부르지 않는다', async () => {
    const { mock, id } = await mountFolder();
    clickCheck('web-console');
    await tick();
    expect(checkOf('web-console')).toBe('true');
    const stage = vi.spyOn(mock, 'folderStage');
    clickCheck(ROOT);
    await tick();
    expect(stage.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      [id, AUTH],
      [id, HOTFIX],
    ]);
    expect(checkOf(ROOT)).toBe('true');
  });

  it('키보드: Space = 체크, ←·→ = 접기·펼치기와 부모·첫 자식 이동, Enter = 펼침 뒤집기. 접어도 체크할 수 있고 우클릭 메뉴는 없다', async () => {
    const { mock } = await mountFolder();
    const stage = vi.spyOn(mock, 'folderStage');
    const open = vi.spyOn(mock, 'folderOpenRepoSession');
    const key = (k: string) => act(() => fireEvent.keyDown(tree(), { key: k }));
    const selected = () =>
      within(commitArea() as HTMLElement)
        .getAllByRole('treeitem')
        .find((r) => r.getAttribute('aria-selected') === 'true');
    act(() => tree().focus());
    key('Home');
    expect(selected()).toBe(crow(ROOT));
    // 펼친 루트에서 → 는 첫 저장소, 접힌 저장소의 ← 는 루트
    key('ArrowRight');
    expect(selected()).toBe(crow('auth-service'));
    key('ArrowLeft');
    expect(crow('auth-service').getAttribute('aria-expanded')).toBe('false');
    key('ArrowLeft');
    expect(selected()).toBe(crow(ROOT));
    key('ArrowLeft');
    expect(crow(ROOT).getAttribute('aria-expanded')).toBe('false');
    expect(within(commitArea() as HTMLElement).getAllByRole('treeitem')).toHaveLength(1);
    key(' ');
    await tick();
    expect(stage.mock.calls.map((c) => c[1])).toEqual([AUTH, HOTFIX, WEB]);
    expect(checkOf(ROOT)).toBe('true');
    key('Enter');
    expect(crow(ROOT).getAttribute('aria-expanded')).toBe('true');
    key('ArrowLeft');
    key('ArrowRight');
    expect(crow(ROOT).getAttribute('aria-expanded')).toBe('true');
    // 줄을 누르면 접고 펼 뿐 파일을 열지 않는다
    act(() => fireEvent.click(crow(ROOT)));
    expect(crow(ROOT).getAttribute('aria-expanded')).toBe('false');
    fireEvent.contextMenu(crow(ROOT));
    await tick();
    expect(screen.queryByRole('menu')).toBeNull();
    act(() => fireEvent.keyDown(tree(), { key: 'F10', shiftKey: true }));
    await tick();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('모두 접기는 저장소까지만 접고, 모두 펼치기는 접은 루트도 편다', async () => {
    await mountFolder();
    const area = within(commitArea() as HTMLElement);
    act(() => fireEvent.click(area.getByRole('button', { name: S.commitTool.collapseAll })));
    expect(area.getAllByRole('treeitem').map((r) => r.getAttribute('data-kind'))).toEqual([
      'root',
      'repo',
      'repo',
      'repo',
      'repo',
    ]);
    act(() => fireEvent.click(crow(ROOT)));
    expect(area.getAllByRole('treeitem')).toHaveLength(1);
    act(() => fireEvent.click(area.getByRole('button', { name: S.commitTool.expandAll })));
    expect(area.getAllByRole('treeitem').length).toBeGreaterThan(5);
  });

  it('선택한 루트의 스테이징·해제 명령은 방향을 정해 부른다', async () => {
    const { mock } = await mountFolder();
    const unstage = vi.spyOn(mock, 'folderUnstage');
    const stage = vi.spyOn(mock, 'folderStage');
    act(() => {
      useAppStore.getState().setShortcutOverrides({
        'file.stage': 'alt+shift+s',
        'file.unstage': 'alt+shift+u',
      });
      tree().focus();
    });
    act(() => fireEvent.keyDown(tree(), { key: 'Home' }));
    // 중간에서 해제: 이미 빔인 저장소(design-system-hotfix)는 부르지 않는다
    act(() => fireEvent.keyDown(tree(), { key: 'u', altKey: true, shiftKey: true }));
    await tick();
    expect(stage).not.toHaveBeenCalled();
    expect(unstage.mock.calls.map((c) => c[1])).toEqual([AUTH, WEB]);
    expect(checkOf(ROOT)).toBe('false');
    act(() => fireEvent.keyDown(tree(), { key: 's', altKey: true, shiftKey: true }));
    await tick();
    expect(stage.mock.calls.map((c) => c[1])).toEqual([AUTH, HOTFIX, WEB]);
    expect(checkOf(ROOT)).toBe('true');
  });

  it('하나가 실패해도 나머지는 적용되고, 실패와 건너뛴 충돌이 알림 하나에 저장소별 줄로 모인다', async () => {
    const { mock } = await mountFolder();
    const real = mock.folderStage;
    vi.spyOn(mock, 'folderStage').mockImplementation(async (session, repo, target) => {
      if (repo === AUTH) {
        throw { kind: 'gitFailed', args: ['add'], stderr: 'fatal: boom', status: 128 };
      }
      const result = await real(session, repo, target);
      return repo === HOTFIX
        ? { ...result, skipped: [{ path: 'c.css', reason: 'unmerged' as const }] }
        : result;
    });
    const before = useAppStore.getState().toasts.length;
    clickCheck(ROOT);
    await tick();
    expect(['auth-service', 'design-system-hotfix', 'web-console', ROOT].map(checkOf)).toEqual([
      'mixed',
      'true',
      'true',
      'mixed',
    ]);
    const toasts = useAppStore.getState().toasts.slice(before);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ kind: 'error', title: S.commitTool.rootFailed(1) });
    const lines = toasts[0]?.message?.split('\n') ?? [];
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('auth-service');
    expect(lines[0]).toContain('boom');
    expect(lines[1]).toBe(S.commitTool.skipped('design-system-hotfix', 1));
    // 다 끝나 처리 중이 남지 않았다
    expect(crow(ROOT).getAttribute('aria-busy')).toBeNull();
    expect(rootBox().getAttribute('data-disabled')).toBeNull();
  });

  it('건너뛴 충돌만 있으면 안내 하나로 알린다', async () => {
    const { mock } = await mountFolder();
    vi.spyOn(mock, 'folderStage').mockResolvedValue({
      ran: false,
      skipped: [{ path: 'a', reason: 'unmerged' }],
    });
    const before = useAppStore.getState().toasts.length;
    clickCheck(ROOT);
    await tick();
    const toasts = useAppStore.getState().toasts.slice(before);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({
      kind: 'info',
      title: S.commitTool.rootSkipped(3),
      message: ['auth-service', 'design-system-hotfix', 'web-console']
        .map((name) => S.commitTool.skipped(name, 1))
        .join('\n'),
    });
  });

  it('도는 동안 루트와 대상 저장소가 "처리 중"이고 그 체크·커밋이 막힌다. 다시 눌러도 부르지 않고, 대상이 아닌 저장소는 막히지 않는다', async () => {
    const { mock, id } = await mountFolder();
    const waiting: (() => void)[] = [];
    const stage = vi.spyOn(mock, 'folderStage').mockImplementation(
      () =>
        new Promise<IndexWriteResult>((resolve) => {
          waiting.push(() => resolve({ ran: true, skipped: [] }));
        }),
    );
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: x' } }));
    // 다시 그리기 전에 두 번 눌러도 한 번만 돈다
    act(() => {
      fireEvent.click(rootBox());
      fireEvent.click(rootBox());
    });
    await tick();
    expect(stage).toHaveBeenCalledTimes(3);
    for (const name of [ROOT, 'auth-service', 'design-system-hotfix', 'web-console']) {
      expect(crow(name).getAttribute('aria-busy'), name).toBe('true');
    }
    expect(crow('catalog-service').getAttribute('aria-busy')).toBeNull();
    expect(rootBox().getAttribute('title')).toContain(S.commitTool.rootBusy);
    expect(
      crow('src/search').querySelector('[data-check]')?.getAttribute('data-disabled'),
    ).toBeNull();
    expect(commitButton().getAttribute('title')).toBe(S.commitTool.pending);
    clickCheck(ROOT);
    clickCheck('orders.ts');
    expect(stage).toHaveBeenCalledTimes(3);
    await act(async () => {
      for (const finish of waiting) finish();
    });
    await tick();
    expect(getFolderStore(id)?.getState().indexWrites).toEqual({});
    expect(crow(ROOT).getAttribute('aria-busy')).toBeNull();
  });

  it('대상 저장소 하나라도 처리 중이거나 일괄 작업 중이면 막고 사유를 툴팁에 보인다', async () => {
    const { mock, id } = await mountFolder();
    let finish: (r: IndexWriteResult) => void = () => {};
    const stage = vi.spyOn(mock, 'folderStage').mockImplementation(
      () =>
        new Promise<IndexWriteResult>((resolve) => {
          finish = resolve;
        }),
    );
    clickCheck('orders.ts');
    await tick();
    expect(rootBox().getAttribute('data-disabled')).toBe('true');
    expect(rootBox().getAttribute('title')).toContain(S.commitTool.rootBusy);
    // 루트는 누른 줄이 아니므로 "처리 중"은 아니다
    expect(crow(ROOT).getAttribute('aria-busy')).toBeNull();
    clickCheck(ROOT);
    expect(stage).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ran: false, skipped: [] }));
    await tick();
    expect(rootBox().getAttribute('data-disabled')).toBeNull();

    act(() => getFolderStore(id)?.setState({ batchRunning: true }));
    expect(rootBox().getAttribute('title')).toContain(S.commitTool.committingLock);
    clickCheck(ROOT);
    await tick();
    expect(stage).toHaveBeenCalledTimes(1);
  });

  it('커밋할 수 있는 저장소가 하나도 없으면 체크할 수 없고 사유를 보인다', async () => {
    const { mock, id } = await mountFolder();
    const stage = vi.spyOn(mock, 'folderStage');
    act(() => {
      const st = getFolderStore(id)?.getState();
      getFolderStore(id)?.setState({
        summaries: st?.summaries.map((s) => ({ ...s, op: 'merge' as const })),
      });
    });
    expect(checkOf(ROOT)).toBe('false');
    expect(rootBox().getAttribute('data-disabled')).toBe('true');
    expect(rootBox().getAttribute('title')).toBe(
      `${S.commitTool.rootNoTargets}\n${S.commitTool.rootExcluded(4)}`,
    );
    clickCheck(ROOT);
    await tick();
    expect(stage).not.toHaveBeenCalled();
  });

  it('저장소가 하나뿐인 폴더와 변경이 없는 폴더에는 루트가 없다 (트리 모양이 전과 같다)', async () => {
    const { id } = await mountFolder();
    const before = getFolderStore(id)?.getState();
    act(() =>
      getFolderStore(id)?.setState({
        summaries: before?.summaries.filter((s) => s.path === WEB),
        changes: before?.changes.filter((c) => c.path === WEB),
      }),
    );
    expect(() => crow(ROOT)).toThrow();
    expect(crow('web-console').getAttribute('aria-level')).toBe('1');
    expect(crow('orders.ts').getAttribute('aria-level')).not.toBeNull();
    // 저장소가 여럿이어도 변경이 있는 저장소가 하나면 루트는 있다 (폴더 전체의 저장소 수로 정한다)
    act(() => getFolderStore(id)?.setState({ summaries: before?.summaries }));
    expect(crow('web-console').getAttribute('aria-level')).toBe('2');
    expect(crow(ROOT).textContent).toContain(S.commitTool.rootSummary(1, 8));
    act(() => getFolderStore(id)?.setState({ changes: [] }));
    expect(within(commitArea() as HTMLElement).queryByRole('tree')).toBeNull();
  });
});

describe('사용자 키맵의 커밋 작업 흐름', () => {
  it('커밋 준비는 메시지를 포커스하고 실행 키 재지정은 입력 영역에만 적용한다', async () => {
    const { mock } = await mountFolder('project');
    const commit = vi.spyOn(mock, 'folderCommit');
    press('k', MOD);
    await tick();
    expect(document.activeElement).toBe(messageBox());
    act(() => {
      fireEvent.change(messageBox(), { target: { value: 'feat: keyboard' } });
      useAppStore.getState().setShortcutOverrides({ 'commit.execute': 'alt+enter' });
    });
    fireEvent.keyDown(messageBox(), { key: 'Enter', ...MOD });
    fireEvent.keyDown(document.body, { key: 'Enter', altKey: true });
    fireEvent.keyDown(messageBox(), { key: 'Enter', altKey: true, shiftKey: true });
    fireEvent.keyDown(messageBox(), { key: 'Enter', altKey: true, isComposing: true });
    expect(commit).not.toHaveBeenCalled();
    act(() => fireEvent.keyDown(messageBox(), { key: 'Enter', altKey: true }));
    await tick();
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it('Show Diff는 선택 파일의 저장소를 보존하고 명시적 해제를 따른다', async () => {
    const { mock, id } = await mountFolder();
    const open = vi.spyOn(mock, 'folderOpenRepoSession');
    const tree = within(commitArea() as HTMLElement).getByRole('tree', { name: S.commitTool.tree });
    act(() => {
      tree.focus();
      fireEvent.keyDown(tree, { key: 'End' });
      useAppStore.getState().setShortcutOverrides({ 'file.showDiff': null });
    });
    act(() => fireEvent.keyDown(tree, { key: 'd', ...MOD }));
    expect(open).not.toHaveBeenCalled();
    act(() => useAppStore.getState().setShortcutOverrides({}));
    act(() => fireEvent.keyDown(tree, { key: 'd', ...MOD }));
    await tick();
    expect(open).toHaveBeenCalledWith(id, WEB, expect.any(Function));
  });
});

describe('커밋 영역 (W14)', () => {
  it('누르기 전에 대상과 커밋되지 않을 저장소를 보이고, 메시지가 비면 버튼이 꺼진다', async () => {
    await mountFolder();
    const area = within(commitArea() as HTMLElement);
    // auth(A, MM) 2개 + web(M, R, A, MM) 4개. catalog 는 stage 된 것이 있지만 rebase 중이라 커밋되지 않는다
    expect(area.getByText(S.commitTool.targets(2, 6))).toBeTruthy();
    expect(
      area.getByText(S.commitTool.skipLine('catalog-service', S.commitTool.skip.inProgress)),
    ).toBeTruthy();
    expect(commitButton().disabled).toBe(true);
    expect(commitButton().getAttribute('title')).toBe(S.commitTool.noMessage);
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: x' } }));
    expect(commitButton().disabled).toBe(false);
  });

  it('커밋되지 않을 저장소가 여럿이면 한 줄로 접히고, 툴팁·펼치기로 저장소별 사유를 누르기 전에 본다 (W19)', async () => {
    // 조절값 3: catalog(rebase) 에 더해 billing(merge)·design-system(cherry-pick)·api-gateway(revert) 가 진행 중이다.
    // stage 된 것이 있어 커밋되지 않을 저장소는 billing·catalog·design-system 셋이다
    await mountFolder('commit', 3);
    const area = within(commitArea() as HTMLElement);
    const t = S.commitTool;
    const toggle = area.getByRole('button', { name: new RegExp(`^${t.skippedSummary(3)}`) });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(area.queryByRole('list', { name: t.skippedLabel })).toBeNull();
    // 접혀 있어도 툴팁에 저장소별 사유가 다 있다
    const lines = ['billing-service', 'catalog-service', 'design-system'].map((name) =>
      t.skipLine(name, t.skip.inProgress),
    );
    for (const line of lines) {
      expect(toggle.getAttribute('title')).toContain(line);
    }
    // 누르면 떠 있는 창에 저장소별 사유가 펼쳐진다 (낮은 칸에서도 단추 줄을 밀어내지 않는다)
    expect(toggle.getAttribute('aria-haspopup')).toBe('dialog');
    act(() => fireEvent.click(toggle));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const popup = screen.getByRole('dialog', { name: t.skippedLabel });
    const list = within(popup).getByRole('list', { name: t.skippedLabel });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(lines);
    // 커밋 단추는 그대로 있다
    expect(commitButton()).toBeTruthy();
    // Esc 로 닫으면 포커스가 접힌 줄로 돌아온다
    act(() => {
      fireEvent.keyDown(popup, { key: 'Escape' });
    });
    expect(screen.queryByRole('dialog', { name: t.skippedLabel })).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    // 다시 누르면 열리고, 한 번 더 누르면 닫힌다
    act(() => fireEvent.click(toggle));
    expect(screen.getByRole('dialog', { name: t.skippedLabel })).toBeTruthy();
    act(() => fireEvent.click(toggle));
    expect(screen.queryByRole('dialog', { name: t.skippedLabel })).toBeNull();
  });

  it('변경 목록 | 커밋 영역은 끌어 조절하는 분할이고, 저장된 크기로 다시 그린다 (W19)', async () => {
    // 저장 키는 앱 전역 1벌 (`react-resizable-panels:commit-tool`)
    localStorage.setItem(
      'react-resizable-panels:commit-tool',
      JSON.stringify({ 'commit-changes': 40, 'commit-message': 60 }),
    );
    await mountFolder();
    const area = commitArea() as HTMLElement;
    expect(within(area).getByRole('separator', { name: S.commitTool.resize })).toBeTruthy();
    const changes = document.getElementById('commit-changes') as HTMLElement;
    const message = document.getElementById('commit-message') as HTMLElement;
    // 위 칸에 변경 트리, 아래 칸에 커밋 영역
    expect(within(changes).getByRole('tree', { name: S.commitTool.tree })).toBeTruthy();
    expect(within(message).getByRole('textbox', { name: S.commitTool.message })).toBeTruthy();
    expect(changes.style.flexGrow).toBe('40');
    expect(message.style.flexGrow).toBe('60');
  });

  it('⌘Enter 로 커밋: 표시한 저장소의 명시 목록·stage 된 것만. 다시 읽은 뒤 커밋된 줄이 빠지고 메시지가 빈다', async () => {
    const { mock, id } = await mountFolder();
    const commit = vi.spyOn(mock, 'folderCommit');
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: 주문' } }));
    act(() => {
      messageBox().focus();
      fireEvent.keyDown(messageBox(), { key: 'Enter', ...MOD });
    });
    await tick();
    await tick();
    expect(commit).toHaveBeenCalledWith(id, [AUTH, WEB], 'feat: 주문', false);
    expect(messageBox().value).toBe('');
    // stage 됐던 줄은 사라지고 작업 트리 쪽만 남는다 (StatusFilter 는 작업 트리 변경이 남아 빔)
    expect(() => crow('OrderTable.tsx')).toThrow();
    expect(checkOf('StatusFilter.tsx')).toBe('false');
    // 앞섬이 오른 요약 (프로젝트 트리·상태 바가 쓰는 값)
    const auth = getFolderStore(id)
      ?.getState()
      .summaries.find((s) => s.path === AUTH);
    expect(auth?.ahead).toBe(4);
    expect(useAppStore.getState().toasts.at(-1)?.title).toBe('일괄 commit');
  });

  it('건너뛰거나 실패한 저장소가 있으면 메시지를 남긴다', async () => {
    const { mock } = await mountFolder();
    const partial: BatchResult = {
      label: '일괄 commit',
      results: [
        { path: AUTH, name: 'auth-service', ok: true, skipped: null, message: '' },
        { path: WEB, name: 'web-console', ok: false, skipped: null, message: 'hook 실패' },
      ],
      succeeded: 1,
      skipped: 0,
      failed: 1,
    };
    vi.spyOn(mock, 'folderCommit').mockResolvedValue(partial);
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: y' } }));
    act(() => fireEvent.click(commitButton()));
    await tick();
    expect(messageBox().value).toBe('feat: y');
    expect(useAppStore.getState().toasts.at(-1)?.kind).toBe('error');
  });

  it('Commit and Push… 는 커밋된 저장소로 push 체크 목록을 연다 (오른 앞섬으로)', async () => {
    const { mock, id } = await mountFolder();
    const batch = vi.spyOn(mock, 'folderBatch');
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: z' } }));
    act(() =>
      fireEvent.click(
        within(commitArea() as HTMLElement).getByRole('button', {
          name: S.commitTool.commitAndPush,
        }),
      ),
    );
    await tick();
    await tick();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]') as HTMLDialogElement;
    expect(dialog.querySelector('h2')?.textContent).toBe(S.folder.batch.pushTitle);
    // 대상은 커밋된 저장소다 — 트리에서 고르지 않았으므로 `선택 N개` 가 아니라 `저장소 N개` (#7)
    const copy = S.folder.batch;
    expect(dialog.querySelector('p')?.textContent).toContain(
      copy.pushMessage(copy.targets(S.folder.repos(2), 'auth-service, web-console')),
    );
    expect(dialog.textContent).not.toContain(copy.selected(2));
    expect(
      within(dialog)
        .getAllByRole('checkbox')
        .map((b) => b.closest('label')?.textContent),
    ).toEqual([
      `${copy.pushDirection('auth-service', 'feature/login-rate-limit', 'origin/feature/login-rate-limit')}${copy.pushCommits(4)}`,
      `${copy.pushDirection('web-console', 'staging', 'origin/staging')}${copy.pushCommits(2)} · ${copy.pushIncoming(2)}`,
    ]);
    act(() => fireEvent.submit(dialog.querySelector('form') as HTMLFormElement));
    await tick();
    expect(batch).toHaveBeenCalledWith(id, { kind: 'push', newUpstream: { remotes: [] } }, [
      AUTH,
      WEB,
    ]);
  });

  it('Commit and Push… 는 업스트림이 없는 새 branch 도 끊기지 않는다: origin 을 새 업스트림으로 보여 보내고 결과에 구분한다', async () => {
    const { mock, id } = await mountFolder();
    const batch = vi.spyOn(mock, 'folderBatch');
    // design-system-hotfix 는 업스트림이 없는 branch (hotfix/token-contrast) 다
    clickCheck('design-system-hotfix');
    await tick();
    act(() => fireEvent.change(messageBox(), { target: { value: 'fix: 대비' } }));
    act(() =>
      fireEvent.click(
        within(commitArea() as HTMLElement).getByRole('button', {
          name: S.commitTool.commitAndPush,
        }),
      ),
    );
    await tick();
    await tick();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]') as HTMLDialogElement;
    const b = S.folder.batch;
    expect(
      within(dialog)
        .getAllByRole<HTMLInputElement>('checkbox')
        .map((x) => [x.closest('label')?.textContent, x.checked, x.disabled]),
    ).toEqual([
      [
        `${b.pushDirection('auth-service', 'feature/login-rate-limit', 'origin/feature/login-rate-limit')}${b.pushCommits(4)}`,
        true,
        false,
      ],
      [
        `${b.pushDirection('design-system-hotfix', 'hotfix/token-contrast', 'origin/hotfix/token-contrast')}${b.pushSetsUpstream}`,
        true,
        false,
      ],
      [
        `${b.pushDirection('web-console', 'staging', 'origin/staging')}${b.pushCommits(2)} · ${b.pushIncoming(2)}`,
        true,
        false,
      ],
    ]);
    expect(dialog.querySelector('p')?.textContent).toContain(b.pushPublishNote);
    act(() => fireEvent.submit(dialog.querySelector('form') as HTMLFormElement));
    await tick();
    const hotfix = `${FOLDER}/design-system-hotfix`;
    expect(batch).toHaveBeenLastCalledWith(id, { kind: 'push', newUpstream: { remotes: [] } }, [
      AUTH,
      hotfix,
      WEB,
    ]);
    // 결과 알림: 새 업스트림을 지정한 저장소를 따로 보인다
    const toast = useAppStore.getState().toasts.at(-1);
    expect(toast?.message).toContain(
      `design-system-hotfix: ${b.upstreamSet('origin/hotfix/token-contrast')}`,
    );
    expect(toast?.message).toContain(b.resultPublished(2, 1, 0, 1));
  });

  it('폴더 탭의 ⌘T·⌘⇧K 는 툴바와 같은 일괄 흐름이다: pull 은 바로, push 는 체크 목록. ⌘⇧F 는 fetch 하지 않고 찾기 창을 연다', async () => {
    const { mock, id } = await mountFolder('project');
    const batch = vi.spyOn(mock, 'folderBatch');
    press('f', { ...MOD, shiftKey: true });
    await tick();
    expect(batch).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: S.find.title })).toBeTruthy();
    act(() => useFindWindow.getState().close(false));
    press('t', MOD);
    await tick();
    expect(batch).toHaveBeenLastCalledWith(id, { kind: 'pull' }, []);
    expect(batch).toHaveBeenCalledTimes(1);
    press('k', { ...MOD, shiftKey: true });
    await tick();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]') as HTMLDialogElement;
    expect(dialog.querySelector('h2')?.textContent).toBe(S.folder.batch.pushTitle);
    expect(batch).toHaveBeenCalledTimes(1);
    act(() => fireEvent.click(within(dialog).getByRole('button', { name: S.confirm.cancel })));
    await tick();
    // 일괄 작업 중이면 단축키가 꺼진다 (툴바 단추와 같이)
    act(() => getFolderStore(id)?.setState({ batchRunning: true }));
    press('t', MOD);
    await tick();
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('폴더 탭의 ⌘B·브랜치 만들기(팔레트)는 일괄 줄과 같은 입력 창이고, ⌘⇧E·⌘⇧T 는 폴더 루트를 연다', async () => {
    const { mock, id } = await mountFolder('project');
    const batch = vi.spyOn(mock, 'folderBatch');
    // 외부 앱 열기는 앱 스토어의 동작을 바꿔 본다 (스토어가 만들 때 받은 클라이언트는 이 목이 아니다)
    const { openExternal, openInTerminal } = useAppStore.getState();
    const external = vi.fn(async (_kind: string, _path: string) => true);
    const terminal = vi.fn(async (_path: string) => true);
    act(() => useAppStore.setState({ openExternal: external, openInTerminal: terminal }));
    onTestFinished(() => useAppStore.setState({ openExternal, openInTerminal }));
    const b = S.folder.batch;
    const openDialog = () =>
      document.querySelector<HTMLDialogElement>('dialog[open]') as HTMLDialogElement;
    // ⌘B: 이름을 받는 일괄 branch 전환 (대상 = 고른 저장소, 없으면 전부)
    press('b', MOD);
    await tick();
    let dialog = openDialog();
    expect(dialog.querySelector('h2')?.textContent).toBe(b.checkoutTitle);
    act(() =>
      fireEvent.change(within(dialog).getByRole('textbox', { name: b.branchName }), {
        target: { value: 'development' },
      }),
    );
    act(() => fireEvent.submit(dialog.querySelector('form') as HTMLFormElement));
    await tick();
    expect(batch).toHaveBeenLastCalledWith(id, { kind: 'checkout', name: 'development' }, []);
    // 브랜치 만들기는 기본 키가 없어 팔레트로: 같은 이름의 항목이 일괄 branch 만들기 창을 연다 (cmdk 가 고른 항목을
    // 스크롤하므로 jsdom 에 없는 scrollIntoView 를 채운다)
    Element.prototype.scrollIntoView ??= () => {};
    act(() => useAppStore.getState().setPaletteOpen(true));
    await tick();
    try {
      act(() => fireEvent.click(screen.getByRole('option', { name: S.actions.createBranch })));
      await tick();
    } finally {
      act(() => useAppStore.getState().setPaletteOpen(false));
    }
    dialog = openDialog();
    expect(dialog.querySelector('h2')?.textContent).toBe(b.branchTitle);
    act(() => fireEvent.click(within(dialog).getByRole('button', { name: S.confirm.cancel })));
    await tick();
    // ⌘⇧E·⌘⇧T: 폴더 탭의 루트 (Project 트리에서 고른 것과 상관없이)
    press('e', { ...MOD, shiftKey: true });
    press('t', { ...MOD, shiftKey: true });
    await tick();
    expect(external.mock.calls).toEqual([['editor', FOLDER]]);
    expect(terminal.mock.calls).toEqual([[FOLDER]]);
    // 일괄 작업 중이면 ⌘B 는 꺼지고 외부 앱 열기는 그대로다
    act(() => getFolderStore(id)?.setState({ batchRunning: true }));
    press('b', MOD);
    press('e', { ...MOD, shiftKey: true });
    await tick();
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(external).toHaveBeenCalledTimes(2);
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('커밋하는 동안 체크와 버튼이 막힌다', async () => {
    const { mock } = await mountFolder();
    let finish: (r: BatchResult) => void = () => {};
    vi.spyOn(mock, 'folderCommit').mockImplementation(
      () =>
        new Promise<BatchResult>((resolve) => {
          finish = resolve;
        }),
    );
    const stage = vi.spyOn(mock, 'folderStage');
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: w' } }));
    act(() => fireEvent.click(commitButton()));
    await tick();
    expect(
      within(commitArea() as HTMLElement).getByRole<HTMLButtonElement>('button', {
        name: S.commitTool.committing,
      }).disabled,
    ).toBe(true);
    const box = crow('orders.ts').querySelector('[data-check]') as HTMLElement;
    expect(box.getAttribute('title')).toBe(S.commitTool.committingLock);
    clickCheck('orders.ts');
    expect(stage).not.toHaveBeenCalled();
    await act(async () => {
      finish({ label: '일괄 commit', results: [], succeeded: 0, skipped: 0, failed: 0 });
    });
    await tick();
  });
});

describe('저장소별 메시지·이 저장소만 커밋', () => {
  const t = S.commitTool;
  /** 커밋 영역의 대상 줄 펼침 단추 (이름 = 대상 줄 글자) */
  const targetsToggle = (text: string) =>
    within(commitArea() as HTMLElement).getByRole('button', { name: text });
  /** 저장소별 메시지 떠 있는 창 */
  const messagesPopup = () => screen.getByRole('dialog', { name: t.repoMessagesLabel });
  /** 떠 있는 창의 그 저장소 줄 */
  const messageRow = (name: string) => {
    const row = within(messagesPopup())
      .getAllByRole('listitem')
      .find((li) => li.querySelector('span')?.textContent === name);
    if (!row) {
      throw new Error(`저장소 줄 없음: ${name}`);
    }
    return row;
  };
  /** 열린 메뉴의 항목 */
  const menuItem = (name: string) => screen.getByRole('menuitem', { name });

  it('대상이 둘이면 대상 줄을 눌러 저장소마다 메시지를 덮어쓰고, 다른 메시지 수를 누르기 전에 보인 뒤 그대로 넘긴다', async () => {
    const { mock, id } = await mountFolder();
    const commit = vi.spyOn(mock, 'folderCommit');
    const base = t.targets(2, 6);
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: 공통\n\n본문' } }));
    // 기본 화면은 대상 줄 그대로다 (펼치기 전에는 떠 있는 창이 없다)
    const toggle = targetsToggle(base);
    expect(toggle.getAttribute('aria-haspopup')).toBe('dialog');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('dialog', { name: t.repoMessagesLabel })).toBeNull();
    act(() => fireEvent.click(toggle));
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const inputs = within(messagesPopup()).getAllByRole<HTMLTextAreaElement>('textbox');
    expect(inputs.map((i) => i.getAttribute('aria-label'))).toEqual([
      t.repoMessage('auth-service'),
      t.repoMessage('web-console'),
    ]);
    // 빈 칸은 공통 메시지의 첫 줄을 안내하고, 열면 첫 칸에 포커스가 간다
    expect(inputs[0]?.placeholder).toBe(t.commonMessage('feat: 공통'));
    expect(document.activeElement).toBe(inputs[0]);
    act(() => fireEvent.change(inputs[0] as HTMLElement, { target: { value: 'docs: 인증 안내' } }));
    // 메시지가 다른 저장소 수를 대상 줄에, 저장소별 제목을 툴팁에 보인다
    const text = `${base} · ${t.ownMessages(1)}`;
    expect(targetsToggle(text).getAttribute('title')).toContain(
      t.ownMessageLine('auth-service', 'docs: 인증 안내'),
    );
    act(() => {
      fireEvent.keyDown(messagesPopup(), { key: 'Escape' });
    });
    expect(screen.queryByRole('dialog', { name: t.repoMessagesLabel })).toBeNull();
    act(() => fireEvent.click(commitButton()));
    await tick();
    await tick();
    expect(commit).toHaveBeenCalledWith(id, [AUTH, WEB], 'feat: 공통\n\n본문', false, [
      { path: AUTH, message: 'docs: 인증 안내' },
    ]);
    // 대상이 모두 커밋되면 공통 메시지와 커밋된 저장소의 메시지가 빈다
    expect(messageBox().value).toBe('');
    expect(getWorkspaceStore(id)?.getState().commitRepoMessages).toEqual({});
  });

  it('공통 메시지가 비면 대상 모두에 자기 메시지가 있어야 커밋할 수 있다', async () => {
    const { mock, id } = await mountFolder();
    const commit = vi.spyOn(mock, 'folderCommit');
    act(() => getWorkspaceStore(id)?.getState().setCommitRepoMessage(AUTH, 'feat: a'));
    expect(commitButton().disabled).toBe(true);
    expect(commitButton().getAttribute('title')).toBe(t.noMessage);
    act(() => getWorkspaceStore(id)?.getState().setCommitRepoMessage(WEB, 'feat: w'));
    expect(commitButton().disabled).toBe(false);
    act(() => fireEvent.click(commitButton()));
    await tick();
    await tick();
    expect(commit).toHaveBeenCalledWith(id, [AUTH, WEB], '', false, [
      { path: AUTH, message: 'feat: a' },
      { path: WEB, message: 'feat: w' },
    ]);
  });

  it('저장소 줄의 "이 저장소만 커밋" 은 그 저장소만 같은 흐름으로 커밋하고 공통 메시지는 남은 대상에 남긴다. 대상이 하나면 대상 줄은 글자뿐이다', async () => {
    const { mock, id } = await mountFolder();
    const commit = vi.spyOn(mock, 'folderCommit');
    act(() => fireEvent.change(messageBox(), { target: { value: 'fix: 웹' } }));
    // 커밋되지 않을 저장소는 꺼지고 그 사유가 툴팁이다
    fireEvent.contextMenu(crow('catalog-service'));
    await tick();
    expect(menuItem(t.commitOnly).getAttribute('aria-disabled')).toBe('true');
    expect(menuItem(t.commitOnly).getAttribute('title')).toBe(t.skip.inProgress);
    expect(menuItem(t.commitOnlyAndPush).getAttribute('aria-disabled')).toBe('true');
    act(() => {
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    });
    await tick();
    fireEvent.contextMenu(crow('web-console'));
    await tick();
    expect(menuItem(t.commitOnly).getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(menuItem(t.commitOnly));
    await tick();
    await tick();
    expect(commit).toHaveBeenCalledWith(id, [WEB], 'fix: 웹', false);
    // auth 가 아직 대상이라 공통 메시지는 남는다. 대상이 하나라 대상 줄은 펼침 단추가 아니다
    expect(messageBox().value).toBe('fix: 웹');
    const area = within(commitArea() as HTMLElement);
    expect(area.getByText(t.targets(1, 2)).closest('button')).toBeNull();
  });

  it('"이 저장소만 커밋 후 푸시…" 는 그 저장소만 커밋하고 그 저장소로 push 체크 목록을 연다 (업스트림이 없으면 새 업스트림으로)', async () => {
    const { mock, id } = await mountFolder();
    const commit = vi.spyOn(mock, 'folderCommit');
    const batch = vi.spyOn(mock, 'folderBatch');
    const hotfix = `${FOLDER}/design-system-hotfix`;
    // design-system-hotfix 는 업스트림이 없는 branch 다. stage 해서 대상으로 만든다
    clickCheck('design-system-hotfix');
    await tick();
    act(() => fireEvent.change(messageBox(), { target: { value: 'fix: 대비' } }));
    fireEvent.contextMenu(crow('design-system-hotfix'));
    await tick();
    fireEvent.click(menuItem(t.commitOnlyAndPush));
    await tick();
    await tick();
    expect(commit).toHaveBeenCalledWith(id, [hotfix], 'fix: 대비', false);
    // 남은 대상(auth·web)이 있어 공통 메시지는 남는다
    expect(messageBox().value).toBe('fix: 대비');
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]') as HTMLDialogElement;
    const b = S.folder.batch;
    expect(dialog.querySelector('h2')?.textContent).toBe(b.pushTitle);
    expect(
      within(dialog)
        .getAllByRole('checkbox')
        .map((x) => x.closest('label')?.textContent),
    ).toEqual([
      `${b.pushDirection('design-system-hotfix', 'hotfix/token-contrast', 'origin/hotfix/token-contrast')}${b.pushSetsUpstream}`,
    ]);
    act(() => fireEvent.submit(dialog.querySelector('form') as HTMLFormElement));
    await tick();
    expect(batch).toHaveBeenLastCalledWith(id, { kind: 'push', newUpstream: { remotes: [] } }, [
      hotfix,
    ]);
  });

  it('떠 있는 창의 "이 저장소만 커밋" 은 그 저장소의 자기 메시지로 커밋하고, 대상이 하나로 줄면 창이 닫힌다', async () => {
    const { mock, id } = await mountFolder();
    const commit = vi.spyOn(mock, 'folderCommit');
    act(() => fireEvent.click(targetsToggle(t.targets(2, 6))));
    const button = () =>
      within(messageRow('web-console')).getByRole<HTMLButtonElement>('button', {
        name: t.commitOnly,
      });
    // 공통 메시지도 자기 메시지도 없으면 꺼져 있다
    expect(button().disabled).toBe(true);
    expect(button().getAttribute('title')).toBe(t.noMessage);
    act(() =>
      fireEvent.change(within(messageRow('web-console')).getByRole('textbox'), {
        target: { value: 'fix: 웹 표' },
      }),
    );
    expect(button().disabled).toBe(false);
    act(() => fireEvent.click(button()));
    await tick();
    await tick();
    expect(commit).toHaveBeenCalledWith(id, [WEB], '', false, [
      { path: WEB, message: 'fix: 웹 표' },
    ]);
    expect(getWorkspaceStore(id)?.getState().commitRepoMessages).toEqual({});
    expect(screen.queryByRole('dialog', { name: t.repoMessagesLabel })).toBeNull();
  });
});

describe('마지막 커밋에 합치기 (amend)', () => {
  const t = S.commitTool;
  const HOTFIX = `${FOLDER}/design-system-hotfix`;
  const area = () => within(commitArea() as HTMLElement);
  /** amend 체크 */
  const check = () => area().getByRole<HTMLInputElement>('checkbox', { name: S.commit.amend });
  /** 체크를 누르고 미리보기가 실리기를 기다린다 */
  const toggle = async () => {
    act(() => fireEvent.click(check()));
    await tick();
  };
  /** 커밋 영역의 단추 */
  const button = (name: string) => area().getByRole<HTMLButtonElement>('button', { name });
  /** 대상 줄 단추 (저장소별 메시지 창을 여는 단추) */
  const targetsLine = () =>
    area()
      .getAllByRole('button')
      .find((b) => b.textContent?.startsWith('저장소 ')) as HTMLButtonElement;
  /** 저장소 한 줄의 미리보기를 바꿔 주는 가짜 (나머지는 목 그대로) */
  function previewWith(
    mock: Awaited<ReturnType<typeof mountFolder>>['mock'],
    patch: Record<string, Partial<AmendPreview>>,
  ) {
    const real = mock.folderAmendPreview;
    return vi
      .spyOn(mock, 'folderAmendPreview')
      .mockImplementation(async (session, repos) =>
        (await real(session, repos)).map((row) => ({ ...row, ...patch[row.path] })),
      );
  }
  /** 지금 HEAD (브랜치 목록의 값) */
  async function heads(mock: Awaited<ReturnType<typeof mountFolder>>['mock'], id: SessionId) {
    const rows = await mock.folderAmendPreview(id, [AUTH, WEB]);
    return Object.fromEntries(rows.map((r) => [r.path, r.head]));
  }

  it('꺼져 있으면 미리보기를 읽지 않고 커밋 호출의 인자가 전과 같다', async () => {
    const { mock, id } = await mountFolder();
    const preview = vi.spyOn(mock, 'folderAmendPreview');
    const commit = vi.spyOn(mock, 'folderCommit');
    expect(check().checked).toBe(false);
    expect(check().closest('label')?.textContent).toBe(S.commit.amend);
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: x' } }));
    act(() => fireEvent.click(commitButton()));
    await tick();
    await tick();
    expect(commit.mock.calls).toEqual([[id, [AUTH, WEB], 'feat: x', false]]);
    expect(preview).not.toHaveBeenCalled();
  });

  it('켜면 커밋될 저장소의 합칠 커밋만 읽어 대상 툴팁·안내·단추 이름으로 보이고, 메시지 칸은 채우지 않는다', async () => {
    const { mock, id } = await mountFolder();
    const preview = vi.spyOn(mock, 'folderAmendPreview');
    await toggle();
    // catalog(리베이스 중)·design-system-hotfix(stage 없음)는 묻지 않는다
    expect(preview.mock.calls).toEqual([[id, [AUTH, WEB]]]);
    expect(check().checked).toBe(true);
    expect(messageBox().value).toBe('');
    expect(messageBox().placeholder).toContain('기존 메시지 유지');
    const [auth, web] = await mock.folderAmendPreview(id, [AUTH, WEB]);
    const label = (p: AmendPreview | undefined) => `${p?.head?.slice(0, 8)} ${p?.subject}`;
    expect(targetsLine().textContent).toBe(t.targets(2, 6));
    expect(targetsLine().title).toBe(
      [
        t.targets(2, 6),
        t.amendKeepLine('auth-service', label(auth)),
        t.amendKeepLine('web-console', label(web)),
        t.amendMessagesTip,
      ].join('\n'),
    );
    expect(button(t.amendCommit).disabled).toBe(false);
    expect(button(t.amendAndPush).disabled).toBe(false);
    // 공통 메시지를 쓰면 무엇을 덮는지 누르기 전에 보인다
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: 덮음' } }));
    expect(targetsLine().textContent).toBe(`${t.targets(2, 6)} · ${t.amendReplaced(2)}`);
    expect(targetsLine().title).toContain(
      t.amendReplaceLine('auth-service', label(auth), 'feat: 덮음'),
    );
  });

  it('메시지 없이 합치면 화면에 보인 branch·HEAD 를 그대로 넘기고, 커밋 수는 그대로이며, 모두 성공하면 체크가 꺼진다', async () => {
    const { mock, id } = await mountFolder();
    const shown = await mock.folderAmendPreview(id, [AUTH, WEB]);
    const preview = vi.spyOn(mock, 'folderAmendPreview');
    const commit = vi.spyOn(mock, 'folderCommit');
    await toggle();
    act(() => fireEvent.click(button(t.amendCommit)));
    await tick();
    await tick();
    // 실행 중 온 ref 알림으로 다시 읽지 않았다 (모두 성공해 체크가 꺼졌으므로 뒤에도 읽지 않는다)
    expect(preview).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls).toEqual([
      [
        id,
        [AUTH, WEB],
        '',
        false,
        [],
        shown.map(({ path, branch, head }) => ({ path, branch, head })),
      ],
    ]);
    const after = await mock.folderAmendPreview(id, [AUTH, WEB]);
    expect(after.map((r, i) => [r.message, r.head !== shown[i]?.head])).toEqual(
      shown.map((r) => [r.message, true]),
    );
    const ahead = getFolderStore(id)
      ?.getState()
      .summaries.find((s) => s.path === AUTH)?.ahead;
    expect(ahead).toBe(3);
    expect(check().checked).toBe(false);
    expect(commitButton().textContent).toBe(t.commit);
    expect(getFolderStore(id)?.getState().amendPreviews).toEqual({});
    expect(useAppStore.getState().toasts.at(-1)?.title).toBe('일괄 커밋 합치기');
  });

  it('⌘Enter 로도 합치고, 공통·저장소별 메시지를 함께 넘긴 뒤 메시지와 체크를 함께 비운다', async () => {
    const { mock, id } = await mountFolder();
    const commit = vi.spyOn(mock, 'folderCommit');
    await toggle();
    act(() => {
      fireEvent.change(messageBox(), { target: { value: 'feat: 공통' } });
      getWorkspaceStore(id)?.getState().setCommitRepoMessage(WEB, 'fix: 웹');
    });
    act(() => {
      messageBox().focus();
      fireEvent.keyDown(messageBox(), { key: 'Enter', ...MOD });
    });
    await tick();
    await tick();
    const [call] = commit.mock.calls;
    expect(call?.slice(0, 5)).toEqual([
      id,
      [AUTH, WEB],
      'feat: 공통',
      false,
      [{ path: WEB, message: 'fix: 웹' }],
    ]);
    expect(call?.[5]?.map((x) => x.path)).toEqual([AUTH, WEB]);
    expect(messageBox().value).toBe('');
    expect(getWorkspaceStore(id)?.getState().commitRepoMessages).toEqual({});
    expect(check().checked).toBe(false);
  });

  it('합칠 수 없는 저장소는 누르기 전에 사유와 함께 빠지고 실행에도 넘기지 않는다. stage 는 여전히 할 수 있다', async () => {
    const { mock, id } = await mountFolder();
    previewWith(mock, { [WEB]: { blocked: 'published' } });
    const commit = vi.spyOn(mock, 'folderCommit');
    const before = await heads(mock, id);
    await toggle();
    expect(targetsLine().textContent).toBe(t.targets(1, 2));
    const skipLine = area().getByRole('button', { name: new RegExp(t.skippedSummary(2)) });
    expect(skipLine.title).toBe(
      [
        t.skippedLabel,
        t.skipLine('catalog-service', t.skip.inProgress),
        t.skipLine('web-console', t.skip.published),
      ].join('\n'),
    );
    // 사유는 글자로 읽힌다 (색만으로 전하지 않는다)
    act(() => fireEvent.click(skipLine));
    expect(
      within(screen.getByRole('dialog', { name: t.skippedLabel }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toContain(t.skipLine('web-console', t.skip.published));
    act(() => fireEvent.click(skipLine));
    // 막힌 저장소의 "이 저장소만 합치기" 는 꺼지고 사유가 툴팁이다
    fireEvent.contextMenu(crow('web-console'));
    await tick();
    const only = screen.getByRole('menuitem', { name: t.amendOnly });
    expect(only.getAttribute('aria-disabled')).toBe('true');
    expect(only.getAttribute('title')).toBe(t.skip.published);
    act(() => {
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    });
    await tick();
    // 루트 체크의 대상에는 남는다 (amend 사유는 stage 를 막지 않는다)
    const stage = vi.spyOn(mock, 'folderStage');
    clickCheck(S.commitTool.root);
    await tick();
    expect(stage.mock.calls.map((c) => c[1])).toEqual([AUTH, HOTFIX, WEB]);

    act(() => fireEvent.click(button(t.amendCommit)));
    await tick();
    await tick();
    expect(commit.mock.calls[0]?.[1]).toEqual([AUTH, HOTFIX]);
    expect(commit.mock.calls[0]?.[5]?.map((x) => x.path)).toEqual([AUTH, HOTFIX]);
    const after = await heads(mock, id);
    expect(after[WEB]).toBe(before[WEB]);
    expect(after[AUTH]).not.toBe(before[AUTH]);
  });

  it('모두 막혔으면 합칠 수 있는 저장소가 없다고 말하고 누를 수 없다', async () => {
    const { mock } = await mountFolder();
    previewWith(mock, { [WEB]: { blocked: 'publishUnknown' }, [AUTH]: { blocked: 'readFailed' } });
    const commit = vi.spyOn(mock, 'folderCommit');
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: x' } }));
    await toggle();
    expect(button(t.amendCommit).disabled).toBe(true);
    expect(button(t.amendCommit).title).toBe(t.noAmendTargets);
    act(() => {
      messageBox().focus();
      fireEvent.keyDown(messageBox(), { key: 'Enter', ...MOD });
    });
    expect(commit).not.toHaveBeenCalled();
    // 체크를 끄면 새 커밋은 할 수 있다
    await toggle();
    expect(commitButton().disabled).toBe(false);
  });

  it('읽는 동안과 읽지 못했을 때는 커밋·⌘Enter·이 저장소만·푸시가 모두 막히고 사유가 툴팁에 보인다. 새로고침하면 다시 읽는다', async () => {
    const { mock } = await mountFolder();
    let fail: (e: unknown) => void = () => {};
    const real = mock.folderAmendPreview;
    const preview = vi.spyOn(mock, 'folderAmendPreview').mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    const commit = vi.spyOn(mock, 'folderCommit');
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: x' } }));
    await toggle();
    /** 네 길이 모두 그 사유로 막혔는지 */
    const expectBlocked = async (why: string, tip = why) => {
      expect([button(t.amendCommit).disabled, button(t.amendCommit).title]).toEqual([true, tip]);
      expect([button(t.amendAndPush).disabled, button(t.amendAndPush).title]).toEqual([true, tip]);
      act(() => {
        messageBox().focus();
        fireEvent.keyDown(messageBox(), { key: 'Enter', ...MOD });
      });
      fireEvent.contextMenu(crow('web-console'));
      await tick();
      for (const name of [t.amendOnly, t.amendOnlyAndPush]) {
        const item = screen.getByRole('menuitem', { name });
        expect([item.getAttribute('aria-disabled'), item.getAttribute('title')]).toEqual([
          'true',
          why,
        ]);
      }
      act(() => {
        fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      });
      await tick();
      act(() => fireEvent.click(targetsLine()));
      const rows = within(screen.getByRole('dialog', { name: t.repoMessagesLabel }));
      expect(
        rows
          .getAllByRole<HTMLButtonElement>('button', { name: t.amendOnly })
          .map((b) => [b.disabled, b.title]),
      ).toEqual([
        [true, why],
        [true, why],
      ]);
      act(() => fireEvent.click(targetsLine()));
      expect(commit).not.toHaveBeenCalled();
    };
    await expectBlocked(t.amendReading);
    await act(async () => fail({ kind: 'internal', message: '끊김' }));
    await tick();
    await expectBlocked(t.amendFailed, `${t.amendFailed}\n끊김`);
    // 실패는 저절로 다시 묻지 않고, 새로고침하면 다시 읽는다
    expect(preview).toHaveBeenCalledTimes(1);
    preview.mockImplementation(real);
    act(() => fireEvent.click(area().getByRole('button', { name: t.refresh })));
    await tick();
    await tick();
    expect(preview).toHaveBeenCalledTimes(2);
    expect(button(t.amendCommit).disabled).toBe(false);
  });

  it('파일을 stage 할 때마다 다시 묻지 않는다: 새로 대상이 된 저장소만, ref 가 바뀐 저장소만 다시 묻는다', async () => {
    const { mock, id } = await mountFolder();
    const preview = vi.spyOn(mock, 'folderAmendPreview');
    await toggle();
    expect(preview.mock.calls.map((c) => c[1])).toEqual([[AUTH, WEB]]);
    clickCheck('orders.ts');
    await tick();
    clickCheck('ko.json');
    await tick();
    expect(preview).toHaveBeenCalledTimes(1);
    clickCheck('design-system-hotfix');
    await tick();
    await tick();
    expect(preview.mock.calls.map((c) => c[1])).toEqual([[AUTH, WEB], [HOTFIX]]);
    act(() =>
      getFolderStore(id)
        ?.getState()
        .applyEvent({ type: 'folderChanged', session: id, refs: true, repo: AUTH }),
    );
    expect(button(t.amendCommit).title).toBe(t.amendReading);
    await tick();
    expect(preview.mock.calls.map((c) => c[1])).toEqual([[AUTH, WEB], [HOTFIX], [AUTH]]);
    expect(button(t.amendCommit).disabled).toBe(false);
  });

  it('실행 중 건너뛰거나 실패한 저장소가 있으면 메시지와 체크를 남기고 미리보기를 다시 읽는다', async () => {
    const { mock, id } = await mountFolder();
    const preview = vi.spyOn(mock, 'folderAmendPreview');
    vi.spyOn(mock, 'folderCommit').mockResolvedValue({
      label: '일괄 커밋 합치기',
      results: [
        { path: AUTH, name: 'auth-service', ok: true, skipped: null, message: '' },
        { path: WEB, name: 'web-console', ok: true, skipped: '확인 이후 변경', message: '' },
      ],
      succeeded: 1,
      skipped: 1,
      failed: 0,
    });
    await toggle();
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: 남김' } }));
    const before = preview.mock.calls.length;
    act(() => fireEvent.click(button(t.amendCommit)));
    await tick();
    await tick();
    expect(messageBox().value).toBe('feat: 남김');
    expect(check().checked).toBe(true);
    expect(preview.mock.calls.slice(before).flatMap((c) => c[1])).toEqual([AUTH, WEB]);
    expect(getWorkspaceStore(id)?.getState().commitAmend).toBe(true);
  });

  it('대상이 하나여도 저장소별 메시지 창이 열리고 합칠 커밋을 보인다. "이 저장소만 합치기" 는 그 저장소만 넘기고 체크·공통 메시지는 남은 대상에 남긴다', async () => {
    const { mock, id } = await mountFolder();
    const commit = vi.spyOn(mock, 'folderCommit');
    await toggle();
    act(() => fireEvent.click(targetsLine()));
    const dialog = within(screen.getByRole('dialog', { name: t.repoMessagesLabel }));
    const [auth] = await mock.folderAmendPreview(id, [AUTH]);
    expect(dialog.getByText(`${auth?.head?.slice(0, 8)} ${auth?.subject}`).title).toBe(
      auth?.message,
    );
    expect(dialog.getByText(t.amendMessagesHint)).toBeTruthy();
    expect(
      dialog.getByRole<HTMLTextAreaElement>('textbox', { name: t.repoMessage('auth-service') })
        .placeholder,
    ).toBe(t.amendKeepMessage(auth?.subject ?? ''));
    const before = await heads(mock, id);
    act(() =>
      fireEvent.click(dialog.getAllByRole('button', { name: t.amendOnly })[1] as HTMLElement),
    );
    await tick();
    await tick();
    expect(commit.mock.calls[0]?.slice(0, 5)).toEqual([id, [WEB], '', false, []]);
    expect(commit.mock.calls[0]?.[5]?.map((x) => x.path)).toEqual([WEB]);
    const after = await heads(mock, id);
    expect(after[AUTH]).toBe(before[AUTH]);
    expect(after[WEB]).not.toBe(before[WEB]);
    // auth 가 남은 대상이라 체크가 남고, 하나뿐이어도 창을 열 수 있다
    expect(check().checked).toBe(true);
    expect(targetsLine().textContent).toBe(t.targets(1, 2));
    expect(targetsLine().getAttribute('aria-haspopup')).toBe('dialog');
    // 공통 메시지를 쓰면 안내가 바뀐다
    act(() => fireEvent.change(messageBox(), { target: { value: 'feat: 공통' } }));
    const open = screen.queryByRole('dialog', { name: t.repoMessagesLabel });
    if (!open) {
      act(() => fireEvent.click(targetsLine()));
    }
    const again = within(screen.getByRole('dialog', { name: t.repoMessagesLabel }));
    expect(again.getByText(t.amendMessagesCommonHint)).toBeTruthy();
    expect(again.getByRole<HTMLTextAreaElement>('textbox').placeholder).toBe(
      t.commonMessage('feat: 공통'),
    );
  });

  it('합친 뒤 푸시… 는 합친 저장소로 push 체크 목록을 연다 (앞선 커밋 수는 그대로)', async () => {
    await mountFolder();
    await toggle();
    act(() => fireEvent.click(button(t.amendAndPush)));
    await tick();
    await tick();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]') as HTMLDialogElement;
    expect(
      within(dialog)
        .getAllByRole('checkbox')
        .map((b) => b.closest('label')?.textContent),
    ).toEqual([
      `${S.folder.batch.pushDirection('auth-service', 'feature/login-rate-limit', 'origin/feature/login-rate-limit')}${S.folder.batch.pushCommits(3)}`,
      `${S.folder.batch.pushDirection('web-console', 'staging', 'origin/staging')}${S.folder.batch.pushCommits(1)} · ${S.folder.batch.pushIncoming(2)}`,
    ]);
  });

  it('합치는 동안 체크·입력·단추가 막히고 단추가 합치는 중이라고 말한다', async () => {
    const { mock } = await mountFolder();
    let finish: (r: BatchResult) => void = () => {};
    vi.spyOn(mock, 'folderCommit').mockImplementation(
      () =>
        new Promise<BatchResult>((resolve) => {
          finish = resolve;
        }),
    );
    await toggle();
    act(() => fireEvent.click(button(t.amendCommit)));
    await tick();
    expect(check().disabled).toBe(true);
    expect(messageBox().readOnly).toBe(true);
    expect(button(t.amending).disabled).toBe(true);
    await act(async () => {
      finish({ label: '', results: [], succeeded: 0, skipped: 0, failed: 0 });
    });
    await tick();
    expect(check().disabled).toBe(false);
  });

  it('끄면 미리보기를 버리고 새 커밋으로 돌아오며, 다시 켜면 새로 읽는다', async () => {
    const { mock, id } = await mountFolder();
    const preview = vi.spyOn(mock, 'folderAmendPreview');
    await toggle();
    await toggle();
    expect(getFolderStore(id)?.getState().amendPreviews).toEqual({});
    expect(commitButton().title).toBe(t.noMessage);
    await toggle();
    expect(preview).toHaveBeenCalledTimes(2);
  });

  it('체크와 미리보기는 폴더·그룹 탭마다 따로다: 다른 탭으로 바꿔도 새지 않고, 돌아오면 남아 있다. 저장하지 않는다. 그룹 탭에서도 합친다', async () => {
    const { mock, id } = await mountFolder();
    const group = await mock.groupCreate('작업', [AUTH, WEB]);
    const opened = await mock.openGroup(group.id, (e) =>
      getFolderStore(e.session)?.getState().applyEvent(e),
    );
    const other = opened.session;
    expect(other).not.toBe(id);
    mounted.push(other);
    registerFolder(other, createFolderStore(opened, mock));
    registerWorkspace(other, createWorkspaceStore('folder'));
    await toggle();
    expect(JSON.stringify({ ...localStorage })).not.toContain('mend');
    const preview = vi.spyOn(mock, 'folderAmendPreview');
    /** 그 탭으로 바꾼다 */
    const show = async (active: SessionId) => {
      act(() => useAppStore.setState({ activeSessionId: active }));
      await tick();
      await tick();
    };
    act(() =>
      useAppStore.setState((st) => ({
        sessions: {
          ...st.sessions,
          [other]: { id: other, kind: 'folder', path: opened.path, name: '작업', parent: null },
        },
        sessionOrder: [id, other],
      })),
    );
    await show(other);
    expect(check().checked).toBe(false);
    expect(commitButton().textContent).toBe(t.commit);
    expect(getFolderStore(other)?.getState().amendPreviews).toEqual({});
    expect(preview).not.toHaveBeenCalled();
    // 그룹 탭에서 켜면 그룹의 저장소로 묻고, 그 탭의 세션으로 합친다
    await toggle();
    expect(preview.mock.calls).toEqual([[other, [AUTH, WEB]]]);
    const commit = vi.spyOn(mock, 'folderCommit');
    act(() => fireEvent.click(button(t.amendCommit)));
    await tick();
    await tick();
    expect(commit.mock.calls[0]?.[0]).toBe(other);
    expect(commit.mock.calls[0]?.[5]?.map((x) => x.path)).toEqual([AUTH, WEB]);
    expect(check().checked).toBe(false);
    // 첫 탭의 체크는 그대로다
    await show(id);
    expect(check().checked).toBe(true);
  });
});

describe('Commit 도구 창 → 작업 트리 diff 탭 (ED-05)', () => {
  it('파일을 누르면 그 저장소 세션으로 diff 탭을 연다 (작업 트리 쪽). 체크된 파일은 staged 쪽', async () => {
    const { mock, id } = await mountFolder();
    const open = vi.spyOn(mock, 'folderOpenRepoSession');
    const diff = vi.spyOn(mock, 'workTreeDiffDocument');
    act(() => fireEvent.click(crow('orders.ts')));
    await tick();
    expect(open).toHaveBeenCalledWith(id, WEB, expect.any(Function));
    expect(diff).toHaveBeenLastCalledWith(
      expect.any(Number),
      ORDERS,
      false,
      false,
      expect.anything(),
    );
    const ws = getWorkspaceStore(id)?.getState();
    expect(ws?.activeDocId).toBe(`worktreeDiff:${WEB}`);
    act(() => fireEvent.click(crow('OrderTable.tsx')));
    await tick();
    expect(diff).toHaveBeenLastCalledWith(
      expect.any(Number),
      'apps/console/src/pages/orders/OrderTable.tsx',
      true,
      false,
      expect.anything(),
    );
    expect(open).toHaveBeenCalledTimes(1);
  });
});

describe('commit 메시지 칸의 Esc (#37)', () => {
  it('메시지를 쓰는 중 Esc 는 열린 작업 트리 diff 탭을 닫지 않고, 입력란 밖의 Esc 는 닫는다', async () => {
    const { id } = await mountFolder();
    act(() => fireEvent.click(crow('orders.ts')));
    await tick();
    expect(getWorkspaceStore(id)?.getState().activeDocId).toBe(`worktreeDiff:${WEB}`);
    act(() => fireEvent.change(messageBox(), { target: { value: 'fix: 주문' } }));
    act(() => {
      messageBox().focus();
      fireEvent.keyDown(messageBox(), { key: 'Escape' });
    });
    await tick();
    expect(getWorkspaceStore(id)?.getState().activeDocId).toBe(`worktreeDiff:${WEB}`);
    expect(messageBox().value).toBe('fix: 주문');
    press('Escape');
    await tick();
    expect(getWorkspaceStore(id)?.getState().activeDocId).not.toBe(`worktreeDiff:${WEB}`);
  });
});

describe('Commit 도구 창 파일 메뉴 (Finder·터미널·변경 되돌리기)', () => {
  /** 열린 메뉴 항목의 이름 (구분선은 `─` 를 앞에 붙인다) */
  const menuLabels = () =>
    screen.getAllByRole('menuitem').map((i) => {
      const copy = i.cloneNode(true) as HTMLElement;
      copy.querySelectorAll('kbd').forEach((el) => {
        el.remove();
      });
      return copy.textContent ?? '';
    });

  it('파일: 열기·저장소 탭 뒤에 변경 되돌리기와 Finder·터미널. 되돌리기는 되돌리기 화면 → 그 저장소 세션으로 Rollback', async () => {
    const { mock } = await mountFolder();
    // Finder·터미널은 앱 스토어가 만들 때 받은 클라이언트로 부른다
    const reveal = vi.spyOn(originalClient, 'openExternal').mockResolvedValue();
    const rollback = vi.spyOn(mock, 'rollbackPaths');
    fireEvent.contextMenu(crow('orders.ts'));
    await tick();
    const m = S.project.menu;
    expect(menuLabels()).toEqual([
      S.menu.showDiff,
      S.project.openAsTab,
      m.rollback,
      revealLabel(),
      S.actions.openTerminal,
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: revealLabel() }));
    await tick();
    expect(reveal).toHaveBeenCalledWith('reveal', `${WEB}/${ORDERS}`);

    fireEvent.contextMenu(crow('orders.ts'));
    await tick();
    fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(`^${m.rollback}`) }));
    await tick();
    const dialog = screen.getByRole('dialog', { name: S.rollback.titleOf('web-console') });
    expect(within(dialog).getByTitle(ORDERS)).toBeTruthy();
    expect(dialog.textContent).toContain(S.rollback.backup);
    fireEvent.click(within(dialog).getByRole('button', { name: S.rollback.confirm }));
    await tick();
    await tick();
    expect(rollback).toHaveBeenCalledWith(expect.any(Number), [ORDERS], []);
    // 목은 상태에서 그 항목을 빼고 폴더 변경 알림을 낸다 → 폴더 스토어가 (디바운스 뒤) 다시 읽어 변경 트리에서 사라진다
    await vi.waitFor(() => expect(() => crow('orders.ts')).toThrow(), { timeout: 2000 });
  });

  it('되돌리기 키: Git 로그에서는 모든 저장소, Project 트리에서는 고른 저장소만. 일괄 작업이 도는 동안은 열리지 않는다', async () => {
    const { id } = await mountFolder('project');
    const press = async () => {
      const mac = /Mac/.test(navigator.platform ?? '');
      act(() => {
        fireEvent.keyDown(document.activeElement ?? document.body, {
          key: mac ? 'Ω' : 'z',
          code: 'KeyZ',
          altKey: true,
          ...MOD,
        });
      });
      await tick();
    };
    const dialog = () => document.querySelector<HTMLElement>('dialog[open][aria-describedby]');
    const cancel = () =>
      act(() => {
        fireEvent.click(
          within(dialog() as HTMLElement).getByRole('button', { name: S.confirm.cancel }),
        );
      });
    const log = document.querySelector('[data-panel="git-log"]') as HTMLElement;
    log.tabIndex = -1;
    act(() => log.focus());
    await press();
    for (const name of ['auth-service', 'design-system-hotfix', 'web-console']) {
      expect(dialog()?.textContent, name).toContain(name);
    }
    cancel();
    // Project 트리의 맨 위(폴더)를 골랐으면 모든 저장소
    act(() => getFolderStore(id)?.getState().fileTree.getState().select(''));
    await tick();
    act(() =>
      (document.querySelector('[data-panel="project"] [role="tree"]') as HTMLElement).focus(),
    );
    await press();
    expect(dialog()?.textContent).toContain('auth-service');
    cancel();
    act(() => getFolderStore(id)?.getState().fileTree.getState().select('web-console'));
    await tick();
    act(() =>
      (document.querySelector('[data-panel="project"] [role="tree"]') as HTMLElement).focus(),
    );
    await press();
    expect(screen.getByRole('dialog', { name: S.rollback.titleOf('web-console') })).toBeTruthy();
    cancel();
    act(() => getFolderStore(id)?.setState({ batchRunning: true }));
    await tick();
    act(() => log.focus());
    await press();
    expect(dialog()).toBeNull();
  });

  it('되돌리기 화면에서 취소하면 부르지 않고, 저장소 줄은 이 저장소만 커밋 두 가지·저장소 탭 열기·되돌리기 뒤 Finder·터미널', async () => {
    const { mock } = await mountFolder();
    const rollback = vi.spyOn(mock, 'rollbackPaths');
    // 터미널은 코어가 돌려준 폴더로 새 터미널 탭을 열고 터미널 도구 창을 보인다
    const terminal = vi.spyOn(originalClient, 'openInTerminal').mockResolvedValue(WEB);
    const { dock, terminals, activeTerminal } = useAppStore.getState();
    onTestFinished(() => useAppStore.setState({ dock, terminals, activeTerminal }));
    fireEvent.contextMenu(crow('orders.ts'));
    await tick();
    fireEvent.click(
      screen.getByRole('menuitem', { name: new RegExp(`^${S.project.menu.rollback}`) }),
    );
    await tick();
    const dialog = screen.getByRole('dialog', { name: S.rollback.titleOf('web-console') });
    fireEvent.click(within(dialog).getByRole('button', { name: S.confirm.cancel }));
    await tick();
    expect(rollback).not.toHaveBeenCalled();
    expect(crow('orders.ts')).toBeTruthy();

    fireEvent.contextMenu(crow('web-console'));
    await tick();
    const webFiles = getFolderStore(useAppStore.getState().activeSessionId as SessionId)
      ?.getState()
      .changes?.find((c) => c.path === WEB)?.entries.length as number;
    expect(menuLabels()).toEqual([
      S.commitTool.commitOnly,
      S.commitTool.commitOnlyAndPush,
      S.project.openAsTab,
      S.project.menu.many(S.project.menu.rollback, webFiles),
      revealLabel(),
      S.actions.openTerminal,
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: S.actions.openTerminal }));
    await tick();
    expect(terminal).toHaveBeenCalledWith(WEB);
    expect(useAppStore.getState().terminals.map((t) => t.cwd)).toEqual([
      ...terminals.map((t) => t.cwd),
      WEB,
    ]);
    expect(useAppStore.getState().dock.tool).toBe('terminal');
  });
});
