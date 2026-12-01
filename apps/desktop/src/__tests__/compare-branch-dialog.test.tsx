// Project 트리 "브랜치 비교…" 의 전체 흐름을 앱 화면으로 확인한다 (목 폴더 장면):
// - 폴더 탭: 저장소 행 우클릭 → 그 저장소의 숨은 세션 → 선택 창 → 고른 브랜치(A) → 현재 브랜치(B) 비교 탭
// - 저장소 탭: 루트 행 우클릭 → 같은 선택 창 → 비교 탭
// - 선택 창: 현재 브랜치 제외, 검색·Enter, 직접 입력 확인(성공·실패), Esc, 분리 HEAD
import type { GraphViewProps } from '@mgit/graph-view';
import { createMockClient, GraphRangeCache, type RefLabel, type SessionId } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { getFolderStore, getSessionStore, getWorkspaceStore, useAppStore } from '../store';
import { createRepoWorkspace, DEFAULT_DOCK, sessionRevealHooks } from '../store/app-store';
import { createFolderStore } from '../store/folder-store';
import { activeRepoLocked } from '../store/repo-sessions';
import {
  clearSessionRegistry,
  disposeFolder,
  disposeWorkspace,
  registerFolder,
  registerSession,
  registerWorkspace,
} from '../store/session-registry';
import { createSessionStore } from '../store/session-store';
import { createWorkspaceStore } from '../store/workspace-store';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

vi.mock('@mgit/graph-view', async (orig) => ({
  ...(await orig<typeof import('@mgit/graph-view')>()),
  GraphView: (_props: GraphViewProps) => <div data-testid="graph-view" />,
}));
vi.mock('@mgit/terminal', () => ({ TerminalView: () => <div data-testid="term" /> }));
vi.mock('../features/home/HomeScreen', () => ({ HomeScreen: () => <div data-testid="home" /> }));
// 비교 화면 자체는 comparison-doc 테스트가 본다. 여기서는 어떤 비교 문서가 열렸는지만 확인한다
vi.mock('../features/history/ComparisonDoc', async (orig) => ({
  ...(await orig<typeof import('../features/history/ComparisonDoc')>()),
  ComparisonDoc: () => <div data-testid="comparison" />,
}));

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 1200 });
});

const FOLDER = '/mock/acme-platform';
const API = `${FOLDER}/api-gateway`;
const AUTH = `${FOLDER}/auth-service`;
const originalClient = useAppStore.getState().client;
let mounted: SessionId[] = [];

/** 시험용 ref 라벨 */
function label(fullName: string, current = false): RefLabel {
  const kind: RefLabel['kind'] = fullName.startsWith('refs/heads/')
    ? { kind: 'localBranch' }
    : { kind: 'remoteBranch', remote: 'origin' };
  return {
    fullName,
    shortName: fullName.replace(/^refs\/(heads|remotes)\//, ''),
    kind,
    target: 'a'.repeat(40),
    isCurrent: current,
    upstreamGone: false,
  };
}
const LABELS = [
  label('refs/heads/develop', true),
  label('refs/heads/main'),
  label('refs/heads/feat/cart'),
  label('refs/remotes/origin/develop'),
];
const OID = 'b'.repeat(40);

/** 폴더 탭을 등록하고 앱 전체를 그린다 (`openFolderAt` 이 주입하는 활성 저장소 잠금도 건다) */
async function mountFolder() {
  const mock = createMockClient({ rows: 60, scene: 'folder', progressIntervalMs: 0 });
  const opened = await mock.openFolder(FOLDER, (e) =>
    getFolderStore(e.session)?.getState().applyEvent(e),
  );
  const id = opened.session;
  mounted.push(id);
  registerFolder(id, createFolderStore(opened, mock));
  registerWorkspace(
    id,
    createWorkspaceStore('folder', {
      activeRepoLocked: () => {
        const active = getWorkspaceStore(id)?.getState().activeRepo ?? null;
        const entry =
          active === null ? undefined : useAppStore.getState().repoSessions[id]?.[active];
        return activeRepoLocked({
          opening: useAppStore.getState().repoSessionOpening[id] !== undefined,
          scope: (entry ? getSessionStore(entry.session)?.getState() : undefined) ?? null,
        });
      },
    }),
  );
  act(() =>
    useAppStore.setState({
      sessions: { [id]: { id, kind: 'folder', path: FOLDER, name: 'acme-platform', parent: null } },
      sessionOrder: [id],
      activeSessionId: id,
      dock: DEFAULT_DOCK,
      leftTool: 'project',
      client: mock,
      repoSessions: {},
      repoSessionOpening: {},
      toasts: [],
    }),
  );
  render(<App />);
  await tick();
  return { mock, id };
}

/** 저장소 탭 하나를 등록하고 앱 전체를 그린다 */
async function mountRepo(path = API) {
  const mock = createMockClient({ rows: 60, scene: 'folder', progressIntervalMs: 0 });
  const opened = await mock.openRepo(path, () => {});
  const id = opened.session;
  mounted.push(id);
  const cache = new GraphRangeCache({ fetchWindow: () => Promise.reject(new Error('x')) });
  const store = createSessionStore(
    opened,
    mock,
    cache,
    sessionRevealHooks(useAppStore.getState, id),
  );
  registerSession(id, { cache, store });
  registerWorkspace(id, createRepoWorkspace(id, useAppStore.getState));
  const name = path.slice(path.lastIndexOf('/') + 1);
  act(() =>
    useAppStore.setState({
      sessions: { [id]: { id, kind: 'repo', path, name, parent: null } },
      sessionOrder: [id],
      activeSessionId: id,
      dock: DEFAULT_DOCK,
      leftTool: 'project',
      client: mock,
      toasts: [],
    }),
  );
  render(<App />);
  await tick();
  return { mock, id, store };
}

/** 세션의 ref 를 시험용으로 바꾼다 */
function setRefs(session: SessionId, detached = false) {
  const store = getSessionStore(session);
  act(() =>
    store?.setState({
      refs: {
        ...store.getState().refs,
        head: detached
          ? { state: 'detached', oid: OID }
          : { state: 'attached', branch: 'develop', oid: OID },
        labels: detached ? LABELS.map((l) => ({ ...l, isCurrent: false })) : LABELS,
      },
    }),
  );
}

/** Project 도구 창의 이름이 그것인 행 */
const row = (name: string) =>
  within(document.querySelector<HTMLElement>('[data-panel="project"]') as HTMLElement)
    .getAllByRole('treeitem')
    .find((r) => r.querySelector('span[title]')?.textContent === name) as HTMLElement;
const dialog = () => document.querySelector<HTMLElement>('dialog[open]');
const box = () => within(dialog() as HTMLElement);
const search = () => box().getByRole('combobox');
const options = () =>
  box()
    .getAllByRole('option')
    .map((o) => o.getAttribute('title'));
/** 그 탭에서 열린 비교 문서들의 (저장소, 기준, 대상, three-dot) */
const comparisons = (tab: SessionId) =>
  (getWorkspaceStore(tab)?.getState().docs ?? []).flatMap((d) =>
    d.kind === 'comparison' ? [[d.repoPath, d.a, d.b, d.threeDot]] : [],
  );
/** 행의 메뉴를 열어 항목을 누른다 */
async function choose(target: HTMLElement, item: string) {
  fireEvent.contextMenu(target);
  await tick();
  act(() => fireEvent.click(screen.getByRole('menuitem', { name: item })));
  await tick();
  await tick();
}
/** 폴더 탭의 그 저장소 세션 */
const hidden = (folder: SessionId, path: string) =>
  useAppStore.getState().repoSessions[folder]?.[path]?.session ?? -1;
const API_ITEM = S.folder.batch.withScope(S.comparison.branch.menu, 'api-gateway');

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

describe('폴더 탭 (멀티 레포)', () => {
  it('저장소 행 → 그 저장소의 선택 창 → 고르면 닫히고 고른 브랜치 → 현재 브랜치 비교 탭이 열린다', async () => {
    const { id } = await mountFolder();
    await choose(row('api-gateway'), API_ITEM);
    expect(dialog()?.getAttribute('aria-label')).toBe(S.comparison.branch.title('api-gateway'));
    expect(getWorkspaceStore(id)?.getState().activeRepo).toBe(API);
    setRefs(hidden(id, API));
    expect(box().getByText(S.comparison.branch.direction('develop'))).toBeTruthy();
    expect(document.activeElement).toBe(search());
    act(() => fireEvent.click(box().getByTitle('refs/heads/main')));
    await tick();
    expect(dialog()).toBeNull();
    expect(comparisons(id)).toEqual([[API, 'refs/heads/main', 'refs/heads/develop', false]]);
    expect(screen.getByTestId('comparison')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /main → develop/ })).toBeTruthy();
  });

  it('선택 창이 떠 있는 동안 다른 저장소가 활성 저장소를 가져가지 않고, 닫으면 풀린다', async () => {
    const { id } = await mountFolder();
    await choose(row('api-gateway'), API_ITEM);
    const run = vi.fn();
    await act(async () => {
      expect(await useAppStore.getState().withRepoSession(id, AUTH, run)).toBe(false);
    });
    expect(run).not.toHaveBeenCalled();
    expect(dialog()?.getAttribute('aria-label')).toBe(S.comparison.branch.title('api-gateway'));
    act(() => (dialog() as HTMLDialogElement).close());
    await tick();
    expect(dialog()).toBeNull();
    await act(async () => {
      expect(await useAppStore.getState().withRepoSession(id, AUTH, run)).toBe(true);
    });
  });

  it('저장소를 여럿 고르면 항목이 없다', async () => {
    await mountFolder();
    fireEvent.click(row('api-gateway'));
    fireEvent.click(row('auth-service'), { metaKey: true });
    fireEvent.contextMenu(row('auth-service'));
    await tick();
    const items = screen.getAllByRole('menuitem').map((m) => m.textContent ?? '');
    expect(items.some((t) => t.startsWith(S.remote.fetch))).toBe(true);
    expect(items.filter((t) => t.includes(S.comparison.branch.menu))).toEqual([]);
  });
});

describe('저장소 탭 (싱글 레포)', () => {
  /** 루트 메뉴로 선택 창을 연다 (ref 는 시험용) */
  async function openRepoPicker(detached = false) {
    const mounted = await mountRepo();
    setRefs(mounted.id, detached);
    await choose(row('api-gateway'), S.comparison.branch.menu);
    return mounted;
  }

  it('루트 행 → 선택 창 (현재 브랜치·HEAD 없음) → 검색 + Enter 로 비교 탭이 열린다', async () => {
    const { id } = await openRepoPicker();
    expect(options()).toEqual([
      'refs/heads/feat/cart',
      'refs/heads/main',
      'refs/remotes/origin/develop',
    ]);
    fireEvent.change(search(), { target: { value: 'origin' } });
    fireEvent.keyDown(search(), { key: 'Enter' });
    await tick();
    expect(dialog()).toBeNull();
    expect(comparisons(id)).toEqual([
      [API, 'refs/remotes/origin/develop', 'refs/heads/develop', false],
    ]);
  });

  it('직접 입력은 확인한 뒤 연다. 실패하면 창을 열어 둔 채 알리고 비교하지 않는다', async () => {
    const { mock, id } = await openRepoPicker();
    const resolve = vi.spyOn(mock, 'resolveRevision');
    resolve.mockRejectedValueOnce(new Error('없음'));
    fireEvent.change(search(), { target: { value: 'HEAD~999' } });
    fireEvent.keyDown(search(), { key: 'Enter' });
    await tick();
    expect(box().getByRole('alert').textContent).toContain(
      S.comparison.refPicker.notFound('HEAD~999'),
    );
    expect(comparisons(id)).toEqual([]);
    resolve.mockResolvedValueOnce(OID);
    fireEvent.change(search(), { target: { value: 'HEAD~3' } });
    fireEvent.keyDown(search(), { key: 'Enter' });
    await tick();
    expect(resolve).toHaveBeenLastCalledWith(id, 'HEAD~3');
    expect(comparisons(id)).toEqual([[API, 'HEAD~3', 'refs/heads/develop', false]]);
  });

  it('확인 중에 닫으면 늦게 온 성공으로 비교를 열지 않는다', async () => {
    const { mock, id, store } = await openRepoPicker();
    let done: (oid: string) => void = () => {};
    vi.spyOn(mock, 'resolveRevision').mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          done = resolve;
        }),
    );
    fireEvent.change(search(), { target: { value: 'HEAD~3' } });
    fireEvent.keyDown(search(), { key: 'Enter' });
    act(() => (dialog() as HTMLDialogElement).close());
    await tick();
    expect(store.getState().comparePicker).toBe(false);
    act(() => done(OID));
    await tick();
    expect(comparisons(id)).toEqual([]);
  });

  it('분리 HEAD 면 대상은 HEAD 다', async () => {
    const { id } = await openRepoPicker(true);
    expect(box().getByText(S.comparison.branch.direction('HEAD (bbbbbbbb)'))).toBeTruthy();
    expect(options()).toContain('refs/heads/develop');
    act(() => fireEvent.click(box().getByTitle('refs/heads/develop')));
    await tick();
    expect(comparisons(id)).toEqual([[API, 'refs/heads/develop', 'HEAD', false]]);
  });
});
