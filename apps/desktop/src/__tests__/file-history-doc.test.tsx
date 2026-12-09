import {
  type ChangedFile,
  type CommitDetail,
  createNullClient,
  type HistoryEntry,
  type IpcClient,
  IpcClientError,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';
import { executeCommand } from '../command-registry';
import { FileHistoryDoc } from '../features/history/FileHistoryDoc';
import {
  HISTORY_FIRST_LIMIT,
  openFileHistoryTab,
  takeFileHistoryRequest,
  WORKTREE,
} from '../features/history/file-history';
import { handleGlobalKey } from '../global-keys';
import { useAppStore as realAppStore } from '../store/app-store-instance';
import { disposeWorkspace, registerWorkspace } from '../store/session-registry';
import {
  createWorkspaceStore,
  type FileHistoryTarget,
  fileHistoryDoc,
  fileHistoryDocId,
} from '../store/workspace-store';
import { documentOf } from './diff-document-fixture';

const state = vi.hoisted(() => ({
  client: null as unknown,
  shortcutOverrides: {},
  tab: { id: 1, kind: 'repo' } as { id: number; kind: string } | null,
  /** "현재 파일 편집" 이 부르는 동작 */
  edit: vi.fn(),
  /** 저장소 탭의 로그 이동 */
  jump: vi.fn(async (_oid: string): Promise<string> => 'found'),
  /** 폴더 탭의 세션 얻기 */
  withRepoSession: vi.fn(),
  /** 폴더 스토어 (폴더 탭일 때만) */
  folder: null as { revealTimelineCommit: (repo: string, oid: string) => void } | null,
  dock: { tool: 'git', gitTab: 'log' },
  toggleDock: vi.fn(),
  repo: {
    refs: { head: { state: 'attached', branch: 'main', oid: 'f'.repeat(40) } as unknown },
    status: { entries: [] as { path: string; origPath: string | null }[] },
  },
  ws: {
    mode: 'split',
    options: {
      ignoreWhitespace: false,
      context: 3,
      wrap: false,
      tabWidth: 4,
      fullFile: false,
      horizontalSync: true,
      highlightMode: 'word',
    },
    setMode: () => {},
    setOptions: () => {},
  },
}));
vi.mock('../store', () => ({
  describeError: (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
  useAppStore: Object.assign((select: (s: unknown) => unknown) => select(state), {
    getState: () => ({ withRepoSession: state.withRepoSession }),
  }),
  useSessionOf: (_id: number | null, select: (s: unknown) => unknown) => select(state.repo),
  useWorkspace: (select: (s: unknown) => unknown) =>
    select({
      diffMode: state.ws.mode,
      diffOptions: state.ws.options,
      setDiffMode: state.ws.setMode,
      setDiffOptions: state.ws.setOptions,
    }),
  useActiveTab: () => state.tab,
  useFolder: (select: (s: unknown) => unknown) => (state.folder ? select(state.folder) : null),
  getSessionStore: () => ({
    getState: () => ({ jumpToCommit: state.jump }),
  }),
  getWorkspaceStore: () => undefined,
}));
vi.mock('../features/workspace/use-current-file', () => ({ useCurrentFile: () => state.edit }));
vi.mock('../features/history/comparison', () => ({
  LOCAL: '@LOCAL',
  comparisonDrafts: () => [],
}));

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
afterEach(cleanup);

const REPO = '/repo';
const PATH = 'src/a.ts';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

/** 이력 한 줄 */
const entry = (oid: string, subject: string, path = PATH): HistoryEntry => ({
  oid,
  subject,
  authorName: 'Jamie',
  authorTime: 1_761_632_400,
  path,
});
/** 변경 파일 한 줄 */
const changed = (path: string, oldPath: string | null = null): ChangedFile => ({
  path,
  oldPath,
  change: oldPath ? { kind: 'renamed', similarity: 90 } : { kind: 'modified' },
});
/** 커밋 상세 (부모·파일 목록만 시험이 정한다) */
const detail = (oid: string, files: ChangedFile[], parents = ['9'.repeat(40)]): CommitDetail => ({
  oid,
  parents,
  children: [],
  row: null,
  authorName: 'Jamie',
  authorEmail: 'jamie@example.com',
  authorTime: 1_761_632_400,
  committerName: 'Jamie',
  committerEmail: 'jamie@example.com',
  committerTime: 1_761_632_400,
  message: `subject ${oid.slice(0, 2)}\n\nbody`,
  refs: [],
  files,
});
/** 그 경로의 diff 문서 */
const diffOf = (path: string, oldPath: string | null = null) =>
  documentOf({
    oldPath: oldPath ?? path,
    newPath: path,
    change: { kind: 'modified' },
    binary: null,
    hunks: [],
    truncated: false,
    totalLines: 0,
    nonUtf8: false,
  });

const ENTRIES = [
  entry(A, 'newest'),
  entry(B, 'rename', 'src/old.ts'),
  entry(C, 'root', 'src/old.ts'),
];
const DETAILS: Record<string, CommitDetail> = {
  [A]: detail(A, [changed('README.md'), changed(PATH), changed('src/b.ts')]),
  [B]: detail(B, [changed('src/old.ts', 'src/older.ts'), changed('src/b.ts')]),
  [C]: detail(C, [{ path: 'src/old.ts', oldPath: null, change: { kind: 'added' } }], []),
};

/** 시험용 클라이언트: 이력 셋, 커밋마다 상세와 요청한 경로의 diff */
function clientOf(over: Partial<IpcClient> = {}) {
  const client = createNullClient();
  const spies = {
    fileHistory: vi.fn<IpcClient['fileHistory']>(async () => ENTRIES),
    historyCancel: vi.fn<IpcClient['historyCancel']>(async () => {}),
    commitDetail: vi.fn<IpcClient['commitDetail']>(async (_s, oid) => DETAILS[oid] as CommitDetail),
    commitFileDiffDocument: vi.fn<IpcClient['commitFileDiffDocument']>(
      async (_s, _oid, path, oldPath) => diffOf(path, oldPath),
    ),
    revisionFileContent: vi.fn<IpcClient['revisionFileContent']>(async () => 'line one\nline two'),
    compareLocalDocument: vi.fn<IpcClient['compareLocalDocument']>(async (_s, _b, path) =>
      diffOf(path),
    ),
  };
  Object.assign(client, spies, over);
  state.client = client;
  return { ...spies, ...over } as typeof spies;
}

const docOf = (over: Partial<FileHistoryTarget> = {}): FileHistoryTarget => ({
  kind: 'fileHistory',
  repoPath: REPO,
  repoName: 'repo',
  path: PATH,
  view: 'changes',
  ...over,
});

beforeEach(() => {
  state.tab = { id: 1, kind: 'repo' };
  state.folder = null;
  state.repo.status = { entries: [] };
  state.jump = vi.fn(async () => 'found');
  state.edit = vi.fn();
  state.withRepoSession = vi.fn();
});

const listbox = () => screen.getByRole('listbox', { name: S.fileHistory.commits });
const options = () => within(listbox()).getAllByRole('option');
const selectedOption = () =>
  options().find((option) => option.getAttribute('aria-selected') === 'true');
const grid = (path: string) => screen.findByRole('grid', { name: path });
const treeItem = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) =>
    item.textContent?.includes(name),
  ) as HTMLElement;
/** 이 화면의 번호 키 동작 (전수 표의 기본 키와 같다) */
const HISTORY_ACTIONS: Action[] = (
  [
    ['history.viewChanges', '1'],
    ['history.viewBlame', '2'],
    ['history.viewContent', '3'],
    ['history.pinnedFile', '0'],
  ] as const
).map(([id, shortcut]) => ({
  id,
  title: id,
  group: 'view',
  scope: 'history',
  shortcut,
  enabled: false,
  input: 'deny',
  run: () => {
    executeCommand(id);
  },
}));
/** 전역 키 처리기를 창에 건다 (앱이 하는 것과 같다). 돌려준 함수로 뗀다 */
function installKeys() {
  const handler = (event: KeyboardEvent) =>
    handleGlobalKey(event, {
      actions: HISTORY_ACTIONS,
      openPalette: () => {},
      searchOpen: false,
      closeSearch: () => {},
      activeDoc: 'pinned',
      closeActiveDoc: () => {},
    });
  window.addEventListener('keydown', handler);
  return () => window.removeEventListener('keydown', handler);
}

describe('파일 이력 탭: 커밋 목록과 변경 보기', () => {
  it('열면 맨 위 커밋이 골라지고 보던 파일의 diff 가 먼저 열린다. 옆에는 그 커밋의 전체 변경 파일이 있다', async () => {
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    expect(options()).toHaveLength(3);
    expect(selectedOption()?.textContent).toContain('newest');
    // 이력 요청에는 취소에 쓸 식별자가 붙는다
    expect(spies.fileHistory).toHaveBeenCalledWith(
      1,
      PATH,
      HISTORY_FIRST_LIMIT,
      false,
      expect.any(String),
    );
    expect(spies.commitFileDiffDocument).toHaveBeenCalledTimes(1);
    expect(spies.commitFileDiffDocument).toHaveBeenCalledWith(1, A, PATH, null, false, {
      context: 3,
      ignoreWhitespace: false,
    });
    // 커밋 머리: 제목·작성자·파일 수
    const head = screen.getByText('subject aa').parentElement?.parentElement;
    expect(head?.textContent).toContain('Jamie');
    expect(head?.textContent).toContain(S.fileHistory.files(3));
    // 전체 변경 파일 목록과 고정 항목
    expect(treeItem('README.md')).toBeTruthy();
    expect(treeItem('b.ts')).toBeTruthy();
    const pinned = screen.getByRole('button', { name: PATH });
    expect(pinned.getAttribute('aria-pressed')).toBe('true');
    // 보기 방식은 탭 목록이고 "변경" 이 골라져 있다
    const tabs = within(screen.getByRole('tablist', { name: S.fileHistory.views })).getAllByRole(
      'tab',
    );
    expect(tabs.map((tab) => [tab.textContent, tab.getAttribute('aria-selected')])).toEqual([
      [S.fileHistory.viewChanges, 'true'],
      [S.fileHistory.viewBlame, 'false'],
      [S.fileHistory.viewContent, 'false'],
    ]);
  });

  it('다른 파일을 본 뒤 0 키나 고정 항목으로 보던 파일에 돌아온다. 커밋을 바꾸면 다시 보던 파일부터다', async () => {
    const spies = clientOf();
    const off = installKeys();
    try {
      render(<FileHistoryDoc doc={docOf()} />);
      await grid(PATH);
      fireEvent.click(treeItem('b.ts'));
      await grid('src/b.ts');
      expect(screen.getByRole('button', { name: PATH }).getAttribute('aria-pressed')).toBe('false');
      // 0 키: 탭 안 어디에 포커스가 있어도 받는다 (여기서는 커밋 목록)
      fireEvent.keyDown(listbox(), { key: '0' });
      await grid(PATH);
      // 고정 항목 클릭
      fireEvent.click(treeItem('README.md'));
      await grid('README.md');
      fireEvent.click(screen.getByRole('button', { name: PATH }));
      await grid(PATH);
      // 받아 둔 diff 는 다시 묻지 않는다 (보던 파일 1회 + 다른 파일 둘)
      expect(spies.commitFileDiffDocument).toHaveBeenCalledTimes(3);
      // 거르기 입력 칸에서는 0 이 글자다
      const filter = screen.getByRole('searchbox', { name: S.fileHistory.filter });
      fireEvent.click(treeItem('b.ts'));
      await grid('src/b.ts');
      fireEvent.keyDown(filter, { key: '0' });
      expect(screen.queryByRole('grid', { name: PATH })).toBeNull();
      // 커밋을 바꾸면 다시 그 커밋의 보던 파일부터 (이름이 바뀌기 전 경로)
      fireEvent.click(options()[1] as HTMLElement);
      await grid('src/old.ts');
    } finally {
      off();
    }
  });

  it('이름이 바뀐 커밋은 옛 경로를 넘겨 이름 변경으로 보이고, 당시 경로가 목록에 적힌다', async () => {
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    expect(options()[1]?.textContent).toContain(S.history.renamedFrom('src/old.ts'));
    fireEvent.click(options()[1] as HTMLElement);
    await grid('src/old.ts');
    expect(spies.commitFileDiffDocument).toHaveBeenLastCalledWith(
      1,
      B,
      'src/old.ts',
      'src/older.ts',
      false,
      { context: 3, ignoreWhitespace: false },
    );
    expect(screen.getByRole('button', { name: 'src/older.ts → src/old.ts' })).toBeTruthy();
  });

  it('루트 커밋(부모 없음)도 오류 없이 보인다', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    fireEvent.click(options()[2] as HTMLElement);
    await grid('src/old.ts');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('subject cc')).toBeTruthy();
  });

  it('↑↓ 로 커밋을 옮기고 보기 방식은 유지된다. 다시 고른 커밋은 받아 둔 것을 쓴다', async () => {
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    fireEvent.keyDown(listbox(), { key: 'ArrowDown' });
    await grid('src/old.ts');
    expect(selectedOption()?.textContent).toContain('rename');
    fireEvent.keyDown(listbox(), { key: 'ArrowUp' });
    await grid(PATH);
    expect(spies.commitDetail).toHaveBeenCalledTimes(2);
    expect(spies.commitFileDiffDocument).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(listbox(), { key: 'End' });
    await waitFor(() => expect(selectedOption()?.textContent).toContain('root'));
    fireEvent.keyDown(listbox(), { key: 'Home' });
    expect(selectedOption()?.textContent).toContain('newest');
  });

  it('커밋을 빠르게 넘기면 앞선 응답은 버리고 마지막에 고른 커밋만 남는다', async () => {
    const waiting = new Map<string, (value: CommitDetail) => void>();
    const spies = clientOf({
      commitDetail: vi.fn<IpcClient['commitDetail']>(
        (_s, oid) =>
          new Promise<CommitDetail>((resolve) => {
            waiting.set(oid, resolve);
          }),
      ),
    });
    render(<FileHistoryDoc doc={docOf()} />);
    // 맨 위 커밋의 상세를 물은 채 답이 오기 전에 두 번 넘긴다
    await waitFor(() => expect(waiting.has(A)).toBe(true));
    fireEvent.keyDown(listbox(), { key: 'ArrowDown' });
    fireEvent.keyDown(listbox(), { key: 'ArrowDown' });
    await waitFor(() => expect(waiting.has(C)).toBe(true));
    // 지나친 가운데 커밋은 묻지도 않는다
    expect(waiting.has(B)).toBe(false);
    await act(async () => {
      waiting.get(C)?.(DETAILS[C] as CommitDetail);
    });
    await grid('src/old.ts');
    // 늦게 온 앞선 응답은 화면을 바꾸지 않는다
    await act(async () => {
      waiting.get(A)?.(DETAILS[A] as CommitDetail);
    });
    expect(screen.getByText('subject cc')).toBeTruthy();
    expect(screen.queryByText('subject aa')).toBeNull();
    expect(spies.commitFileDiffDocument).toHaveBeenCalledTimes(1);
    expect(spies.commitFileDiffDocument.mock.calls[0]?.[1]).toBe(C);
  });

  it('상한에서 잘리면 표시와 "더 불러오기" 가 나오고, 누르면 더 많이 읽는다', async () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => entry(i.toString(16).padStart(40, '0'), `commit ${i}`));
    const spies = clientOf({
      fileHistory: vi.fn<IpcClient['fileHistory']>(async (_s, _p, limit) =>
        many(Math.min(limit, 700)),
      ),
      commitDetail: vi.fn<IpcClient['commitDetail']>(async (_s, oid) =>
        detail(oid, [changed(PATH)]),
      ),
    });
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    expect(screen.getByText(S.fileHistory.truncated(500))).toBeTruthy();
    expect(screen.getByText(S.fileHistory.count(500))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: S.fileHistory.loadMore }));
    await waitFor(() => expect(screen.getByText(S.fileHistory.count(700))).toBeTruthy());
    expect(spies.fileHistory).toHaveBeenLastCalledWith(1, PATH, 1000, false, expect.any(String));
    // 다 읽었으면 표시와 단추가 없다
    expect(screen.queryByText(S.fileHistory.truncated(700))).toBeNull();
    expect(screen.queryByRole('button', { name: S.fileHistory.loadMore })).toBeNull();
    // 요청마다 다른 식별자를 쓴다
    const ids = spies.fileHistory.mock.calls.map((call) => call[4]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('제목·작성자로 거른다', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    const filter = screen.getByRole('searchbox', { name: S.fileHistory.filter });
    fireEvent.change(filter, { target: { value: 'ROOT' } });
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining('root'),
    ]);
    fireEvent.change(filter, { target: { value: 'nothing' } });
    expect(screen.getByText(S.fileHistory.filterEmpty)).toBeTruthy();
    fireEvent.change(filter, { target: { value: 'jamie' } });
    expect(options()).toHaveLength(3);
  });

  it('"병합 커밋 포함" 을 켜면 그 인자로 다시 읽고, 병합 커밋의 diff 에는 첫 부모 기준 안내가 붙는다', async () => {
    const spies = clientOf({
      commitDetail: vi.fn<IpcClient['commitDetail']>(async (_s, oid) =>
        detail(oid, [changed(PATH)], ['1'.repeat(40), '2'.repeat(40)]),
      ),
    });
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    expect(screen.getByText(S.diff.mergeFirstParent)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('button', { name: S.fileHistory.options }), {
      key: 'Enter',
    });
    fireEvent.click(
      await screen.findByRole('menuitemcheckbox', { name: S.fileHistory.includeMerges }),
    );
    await waitFor(() =>
      expect(spies.fileHistory).toHaveBeenLastCalledWith(
        1,
        PATH,
        HISTORY_FIRST_LIMIT,
        true,
        expect.any(String),
      ),
    );
  });
});

describe('파일 이력 탭: 로그에서 보기·보기 방식·상태', () => {
  it('"로그에서 보기" 는 탭을 닫지 않고, 지금 로그 필터에 없는 커밋이면 탭 안에 안내한다', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    fireEvent.click(screen.getByRole('button', { name: S.fileHistory.showInLog }));
    await waitFor(() => expect(state.jump).toHaveBeenCalledWith(A));
    expect(screen.queryByText(S.fileHistory.notInLog)).toBeNull();
    state.jump = vi.fn(async () => 'missing');
    fireEvent.click(screen.getByRole('button', { name: S.fileHistory.showInLog }));
    expect(await screen.findByText(S.fileHistory.notInLog)).toBeTruthy();
    // 탭은 그대로다
    expect(screen.getByRole('grid', { name: PATH })).toBeTruthy();
    // 커밋을 바꾸면 안내가 사라진다
    fireEvent.click(options()[1] as HTMLElement);
    await grid('src/old.ts');
    expect(screen.queryByText(S.fileHistory.notInLog)).toBeNull();
  });

  it('"해시 복사" 는 전체 해시를 복사한다', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    fireEvent.click(screen.getByRole('button', { name: S.fileHistory.copyHash }));
    expect(writeText).toHaveBeenCalledWith(A);
  });

  it('"당시 내용" 은 그 커밋 시점의 파일을 읽기 전용으로 보이고, 커밋을 바꿔도 보기 방식이 유지된다', async () => {
    const spies = clientOf();
    const off = installKeys();
    try {
      render(<FileHistoryDoc doc={docOf()} />);
      await grid(PATH);
      fireEvent.keyDown(listbox(), { key: '3' });
      const content = await screen.findByRole('region', { name: S.fileView.content });
      expect(content.textContent).toContain('line one');
      expect(spies.revisionFileContent).toHaveBeenCalledWith(1, A, PATH);
      fireEvent.keyDown(listbox(), { key: 'ArrowDown' });
      await waitFor(() =>
        expect(spies.revisionFileContent).toHaveBeenCalledWith(1, B, 'src/old.ts'),
      );
      expect(
        screen.getByRole('tab', { name: S.fileHistory.viewContent }).getAttribute('aria-selected'),
      ).toBe('true');
      // 1 키로 변경 보기에 돌아온다
      fireEvent.keyDown(listbox(), { key: '1' });
      await grid('src/old.ts');
    } finally {
      off();
    }
  });

  it('"당시 내용": 텍스트로 보일 수 없는 파일은 이유를 적은 빈 상태다', async () => {
    clientOf({ revisionFileContent: vi.fn<IpcClient['revisionFileContent']>(async () => null) });
    render(<FileHistoryDoc doc={docOf({ view: 'content' })} />);
    expect(await screen.findByText(S.fileHistory.contentUnreadable)).toBeTruthy();
  });

  it('"줄별 이력" 을 고르면 탭 안에서 고른 커밋 시점의 blame 을 그 시점의 경로로 묻는다', async () => {
    const blame = vi.fn<IpcClient['blame']>(async () => []);
    clientOf({ blame });
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    fireEvent.click(options()[1] as HTMLElement);
    await grid('src/old.ts');
    fireEvent.click(screen.getByRole('tab', { name: S.fileHistory.viewBlame }));
    // 줄이 없는 결과는 빈 파일 안내다. 요청에는 취소에 쓸 식별자가 붙는다
    expect(await screen.findByText(S.fileHistory.blame.empty)).toBeTruthy();
    expect(blame).toHaveBeenCalledWith(1, 'src/old.ts', B, false, true, expect.any(String));
  });

  it('커밋하지 않은 변경이 있으면 맨 위에 "작업 트리" 항목이 있고 HEAD 대비 로컬 변경을 보인다', async () => {
    state.repo.status = { entries: [{ path: PATH, origPath: null }] };
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    expect(options()).toHaveLength(4);
    expect(selectedOption()?.textContent).toContain(S.fileHistory.workTree);
    expect(spies.compareLocalDocument).toHaveBeenCalledWith(
      1,
      'HEAD',
      PATH,
      null,
      { context: 3, ignoreWhitespace: false },
      false,
    );
    expect(spies.commitDetail).not.toHaveBeenCalled();
  });

  it('커밋된 적 없는 파일은 안내와 "현재 파일 편집" 을 보인다', async () => {
    clientOf({ fileHistory: vi.fn<IpcClient['fileHistory']>(async () => []) });
    render(<FileHistoryDoc doc={docOf()} />);
    const note = await screen.findByText(S.fileHistory.neverCommitted);
    fireEvent.click(
      within(note.parentElement as HTMLElement).getByRole('button', {
        name: S.fileView.editCurrent,
      }),
    );
    expect(state.edit).toHaveBeenCalledWith(REPO, PATH, 'repo');
  });

  it('diff 도구 모음의 "현재 파일 편집" 은 보던 파일의 diff 면 보던 줄과, 다른 파일의 diff 면 줄 없이 보던 파일을 연다', async () => {
    // 모든 파일이 새 2번 줄을 고친 diff 다 (처음 열면 그 변경으로 옮겨 간다)
    clientOf({
      commitFileDiffDocument: vi.fn<IpcClient['commitFileDiffDocument']>(
        async (_s, _oid, path, oldPath) =>
          documentOf({
            oldPath: oldPath ?? path,
            newPath: path,
            change: { kind: 'modified' },
            binary: null,
            hunks: [
              {
                oldStart: 1,
                oldLines: 3,
                newStart: 1,
                newLines: 3,
                section: '',
                lines: [
                  { kind: 'context', oldNo: 1, newNo: 1, text: 'a', noNewline: false },
                  { kind: 'del', oldNo: 2, newNo: null, text: 'b', noNewline: false },
                  { kind: 'add', oldNo: null, newNo: 2, text: 'B', noNewline: false },
                  { kind: 'context', oldNo: 3, newNo: 3, text: 'c', noNewline: false },
                ],
              },
            ],
            truncated: false,
            totalLines: 3,
            nonUtf8: false,
          }),
      ),
    });
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    const edit = () =>
      within(screen.getByRole('toolbar', { name: S.diff.viewToolbar })).getByRole('button', {
        name: S.fileView.editCurrent,
      });
    fireEvent.click(edit());
    expect(state.edit).toHaveBeenLastCalledWith(REPO, PATH, 'repo', { line: 2, align: 'center' });
    // 다른 파일의 diff 를 보는 중: 단추는 여전히 보던 파일을 열지만 그 줄은 이 파일의 줄이 아니다
    fireEvent.click(treeItem('b.ts'));
    await grid('src/b.ts');
    fireEvent.click(edit());
    expect(state.edit).toHaveBeenLastCalledWith(REPO, PATH, 'repo', undefined);
  });

  it('이력을 읽지 못하면 목록에 오류를 보이고, 취소된 요청의 오류는 보이지 않는다', async () => {
    clientOf({
      fileHistory: vi.fn<IpcClient['fileHistory']>(async () => {
        throw new Error('boom');
      }),
    });
    const first = render(<FileHistoryDoc doc={docOf()} />);
    expect((await screen.findByRole('alert')).textContent).toContain('boom');
    first.unmount();
    clientOf({
      fileHistory: vi.fn<IpcClient['fileHistory']>(async () => {
        throw new IpcClientError({ kind: 'cancelled' });
      }),
    });
    render(<FileHistoryDoc doc={docOf()} />);
    await act(async () => {});
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('읽는 중에 탭을 떠나면 그 요청을 같은 식별자로 취소한다', async () => {
    const spies = clientOf({
      fileHistory: vi.fn<IpcClient['fileHistory']>(() => new Promise<HistoryEntry[]>(() => {})),
    });
    const view = render(<FileHistoryDoc doc={docOf()} />);
    await waitFor(() => expect(spies.fileHistory).toHaveBeenCalledTimes(1));
    expect(screen.getAllByText(S.history.loading).length).toBeGreaterThan(0);
    view.unmount();
    expect(spies.historyCancel).toHaveBeenCalledWith(1, spies.fileHistory.mock.calls[0]?.[4]);
  });

  it('탭으로 돌아오면(같은 문서) 고른 커밋·보기 방식이 그대로이고 다시 묻지 않는다', async () => {
    const spies = clientOf();
    const doc = docOf();
    const first = render(<FileHistoryDoc doc={doc} />);
    await grid(PATH);
    fireEvent.click(options()[1] as HTMLElement);
    await grid('src/old.ts');
    first.unmount();
    render(<FileHistoryDoc doc={doc} />);
    await grid('src/old.ts');
    expect(selectedOption()?.textContent).toContain('rename');
    expect(spies.fileHistory).toHaveBeenCalledTimes(1);
    expect(spies.commitDetail).toHaveBeenCalledTimes(2);
    expect(spies.commitFileDiffDocument).toHaveBeenCalledTimes(2);
  });

  it('폴더 탭에서는 대상 저장소의 세션을 얻어 쓰고 저장소 이름을 보인다. "로그에서 보기" 는 타임라인의 그 저장소 커밋으로 간다', async () => {
    state.tab = { id: 7, kind: 'folder' };
    const reveal = vi.fn();
    state.folder = { revealTimelineCommit: reveal };
    state.withRepoSession = vi.fn(async (_folder, _repo, run: (st: { id: number }) => void) => {
      run({ id: 500 });
      return true;
    });
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    expect(state.withRepoSession).toHaveBeenCalledWith(7, REPO, expect.any(Function));
    expect(screen.getByText(S.history.inRepo('repo'))).toBeTruthy();
    expect(spies.fileHistory.mock.calls[0]?.[0]).toBe(500);
    fireEvent.click(screen.getByRole('button', { name: S.fileHistory.showInLog }));
    await waitFor(() => expect(reveal).toHaveBeenCalledWith(REPO, A));
    expect(state.jump).not.toHaveBeenCalled();
  });

  it('처음 보기 방식과 처음 커밋을 문서로 받는다', async () => {
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf({ view: 'content', rev: B })} />);
    await screen.findByRole('region', { name: S.fileView.content });
    expect(selectedOption()?.textContent).toContain('rename');
    expect(spies.revisionFileContent).toHaveBeenCalledWith(1, B, 'src/old.ts');
  });
});

describe('파일 이력 탭 열기', () => {
  const TAB = 4242;
  afterEach(() => {
    disposeWorkspace(TAB);
    realAppStore.setState({ activeSessionId: null });
  });

  it('같은 저장소·경로를 다시 열면 새 탭을 만들지 않고 기존 탭(같은 문서 객체)으로 간다', () => {
    const workspace = createWorkspaceStore('repo');
    registerWorkspace(TAB, workspace);
    realAppStore.setState({ activeSessionId: TAB });
    openFileHistoryTab({ repoPath: REPO, repoName: 'repo', path: PATH });
    const id = fileHistoryDocId(REPO, PATH);
    const opened = workspace.getState().docs.find((doc) => doc.id === id);
    expect(opened).toMatchObject({ kind: 'fileHistory', view: 'changes', pinned: true });
    expect(takeFileHistoryRequest(id)).toBeNull();
    // 다른 문서를 보다가 다시 연다
    openFileHistoryTab({ repoPath: REPO, repoName: 'repo', path: 'src/b.ts' });
    expect(workspace.getState().docs).toHaveLength(2);
    openFileHistoryTab({ repoPath: REPO, repoName: 'repo', path: PATH });
    expect(workspace.getState().docs).toHaveLength(2);
    expect(workspace.getState().activeDocId).toBe(id);
    expect(workspace.getState().docs.find((doc) => doc.id === id)).toBe(opened);
  });

  it('보기 방식·커밋을 주면 열린 탭에 요청으로 남기고, 탭이 한 번 받아 간다', async () => {
    const workspace = createWorkspaceStore('repo');
    registerWorkspace(TAB, workspace);
    realAppStore.setState({ activeSessionId: TAB });
    const id = fileHistoryDocId(REPO, PATH);
    openFileHistoryTab({ repoPath: REPO, path: PATH, view: 'blame', rev: B });
    expect(workspace.getState().docs.find((doc) => doc.id === id)).toMatchObject({
      repoName: 'repo',
      view: 'blame',
      rev: B,
    });
    expect(takeFileHistoryRequest(id)).toEqual({ view: 'blame', rev: B });
    expect(takeFileHistoryRequest(id)).toBeNull();

    // 이미 그려진 탭은 새 요청을 받아 그 보기 방식·커밋으로 옮긴다
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    await grid(PATH);
    act(() => openFileHistoryTab({ repoPath: REPO, path: PATH, view: 'content', rev: C }));
    await screen.findByRole('region', { name: S.fileView.content });
    expect(selectedOption()?.textContent).toContain('root');
    expect(spies.revisionFileContent).toHaveBeenCalledWith(1, C, 'src/old.ts');
    // 작업 트리 식별자는 커밋 해시와 섞이지 않는다
    expect(WORKTREE.startsWith('@')).toBe(true);
    expect(fileHistoryDoc({ repoPath: REPO, repoName: 'repo', path: PATH }).id).toBe(id);
  });
});
