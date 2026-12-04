import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type BlameLine,
  type CommitDetail,
  createNullClient,
  type HistoryEntry,
  type IpcClient,
  IpcClientError,
} from '@mgit/ipc';
import { S, shortHash } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';
import { executeCommand } from '../command-registry';
import { LATEST_DELAY_MS } from '../features/history/blame-data';
import { isUncommitted } from '../features/history/blame-model';
import { FileHistoryDoc } from '../features/history/FileHistoryDoc';
import { handleGlobalKey } from '../global-keys';
import { getEditorPreferences, setEditorPreferences } from '../store/editor-preferences';
import type { FileHistoryTarget } from '../store/workspace-store';
import { documentOf } from './diff-document-fixture';

const state = vi.hoisted(() => ({
  client: null as unknown,
  shortcutOverrides: {},
  tab: { id: 1, kind: 'repo' } as { id: number; kind: string } | null,
  edit: vi.fn(),
  /** 저장소 탭의 로그 이동 */
  jump: vi.fn(async (_oid: string): Promise<string> => 'found'),
  dock: { tool: 'git', gitTab: 'log' },
  toggleDock: vi.fn(),
  repo: {
    refs: { head: { state: 'attached', branch: 'main', oid: 'f'.repeat(40) } as unknown },
    status: { entries: [] as { path: string; origPath: string | null }[] },
  },
  /** 전역 diff 옵션을 바꾸는 함수 (줄별 이력의 옵션은 이것을 부르지 않아야 한다) */
  setDiffOptions: vi.fn(),
}));
vi.mock('../store', () => ({
  describeError: (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
  useAppStore: Object.assign((select: (s: unknown) => unknown) => select(state), {
    getState: () => ({ withRepoSession: vi.fn() }),
  }),
  useSessionOf: (_id: number | null, select: (s: unknown) => unknown) => select(state.repo),
  useWorkspace: (select: (s: unknown) => unknown) =>
    select({
      diffMode: 'split',
      diffOptions: {
        ignoreWhitespace: false,
        context: 3,
        wrap: false,
        tabWidth: 4,
        fullFile: false,
        horizontalSync: true,
        highlightMode: 'word',
      },
      setDiffMode: () => {},
      setDiffOptions: state.setDiffOptions,
    }),
  useActiveTab: () => state.tab,
  useFolder: () => null,
  getSessionStore: () => ({ getState: () => ({ jumpToCommit: state.jump }) }),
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
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const REPO = '/repo';
const PATH = 'src/a.ts';
const OLD = 'src/old.ts';
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
const LOCAL = '0'.repeat(40);

const SUBJECT: Record<string, string> = { [A]: 'newest', [B]: 'rename', [C]: 'root' };
const ENTRIES: HistoryEntry[] = [
  { oid: A, subject: 'newest', authorName: 'Jamie', authorTime: 1_761_632_400, path: PATH },
  { oid: B, subject: 'rename', authorName: 'Jamie', authorTime: 1_730_000_000, path: OLD },
  { oid: C, subject: 'root', authorName: 'Jamie', authorTime: 1_700_000_000, path: OLD },
];
/** 커밋의 부모 시점: A 이전은 B(옛 경로), B 이전은 C, C 는 처음 쓴 커밋이라 없다 */
const PREVIOUS: Record<string, [string, string] | undefined> = { [A]: [B, OLD], [B]: [C, OLD] };

/** blame 줄들: `[커밋, 그 커밋에서의 줄 번호, 원문]` 을 차례로 준다 */
function blameOf(...rows: [oid: string, origLine: number, text: string][]): BlameLine[] {
  return rows.map(([oid, origLine, text], index) => ({
    oid,
    origLine,
    line: index + 1,
    author: 'Jamie',
    authorMail: '<jamie@example.com>',
    authorTime: isUncommitted(oid)
      ? null
      : (ENTRIES.find((e) => e.oid === oid)?.authorTime ?? null),
    summary: SUBJECT[oid] ?? '',
    previousOid: isUncommitted(oid) ? A : (PREVIOUS[oid]?.[0] ?? null),
    previousPath: isUncommitted(oid) ? PATH : (PREVIOUS[oid]?.[1] ?? null),
    boundary: false,
    text,
  }));
}
/** A 시점: C 의 두 줄 뒤에 A 가 한 줄을 고치고 한 줄을 더했다. 그 뒤는 B·C 의 줄 */
const AT_A = blameOf(
  [C, 1, 'one'],
  [C, 2, 'two'],
  [A, 3, 'three changed'],
  [A, 4, 'four new'],
  [B, 4, 'five'],
  [C, 5, 'six'],
);
const AT_B = blameOf([C, 1, 'one'], [C, 2, 'two'], [C, 3, 'three'], [B, 4, 'five'], [C, 5, 'six']);
const AT_C = blameOf(
  [C, 1, 'one'],
  [C, 2, 'two'],
  [C, 3, 'three'],
  [C, 4, 'old four'],
  [C, 5, 'six'],
);
/** 작업 트리: A 시점에 커밋하지 않은 줄 하나가 맨 위에 더해졌다 */
const AT_WORK = [
  ...blameOf([LOCAL, 1, 'draft']),
  ...AT_A.map((line) => ({ ...line, line: line.line + 1 })),
];
const TABLE: Record<string, BlameLine[]> = { [A]: AT_A, [B]: AT_B, [C]: AT_C };

/** 커밋 상세 */
const detailOf = (oid: string): CommitDetail => ({
  oid,
  parents: ['9'.repeat(40)],
  children: [],
  row: null,
  authorName: 'Jamie',
  authorEmail: 'jamie@example.com',
  authorTime: 1_761_632_400,
  committerName: 'Jamie',
  committerEmail: 'jamie@example.com',
  committerTime: 1_761_632_400,
  message: `${SUBJECT[oid]}\n\nbody of ${oid.slice(0, 2)}\nsecond\nthird\nfourth`,
  refs: [],
  files: [
    { path: oid === A ? PATH : OLD, oldPath: null, change: { kind: 'modified' } },
    { path: 'src/b.ts', oldPath: null, change: { kind: 'modified' } },
  ],
});
/** 그 경로의 빈 diff 문서 */
const diffOf = (path: string) =>
  documentOf({
    oldPath: path,
    newPath: path,
    change: { kind: 'modified' },
    binary: null,
    hunks: [],
    truncated: false,
    totalLines: 0,
    nonUtf8: false,
  });

/** 시험용 클라이언트: 이력 셋, 시점마다의 blame, 커밋 상세 */
function clientOf(over: Partial<IpcClient> = {}) {
  const client = createNullClient();
  const spies = {
    fileHistory: vi.fn<IpcClient['fileHistory']>(async () => ENTRIES),
    historyCancel: vi.fn<IpcClient['historyCancel']>(async () => {}),
    blame: vi.fn<IpcClient['blame']>(async (_s, _path, rev) =>
      rev === null ? AT_WORK : (TABLE[rev] ?? []),
    ),
    commitDetail: vi.fn<IpcClient['commitDetail']>(async (_s, oid) => detailOf(oid)),
    commitFileDiffDocument: vi.fn<IpcClient['commitFileDiffDocument']>(async (_s, _o, path) =>
      diffOf(path),
    ),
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
  view: 'blame',
  ...over,
});

beforeEach(() => {
  state.tab = { id: 1, kind: 'repo' };
  state.repo.status = { entries: [] };
  state.jump = vi.fn(async () => 'found');
  state.setDiffOptions = vi.fn();
});

const commits = () => screen.getByRole('listbox', { name: S.fileHistory.commits });
const commitOptions = () => within(commits()).getAllByRole('option');
/** 줄별 이력의 줄 영역 (그 경로의 것) */
const region = (path = PATH) =>
  screen.findByRole('listbox', { name: S.fileHistory.blame.region(path) });
const rows = (box: HTMLElement) => within(box).getAllByRole('option');
/** 그 줄의 메타 칸 (누르면 카드가 열린다) */
const gutter = (box: HTMLElement, line: number) =>
  (rows(box)[line - 1] as HTMLElement).firstElementChild as HTMLElement;
/** 원문이 꼭 그 글자인 줄이 보일 때까지 기다린다 (그 시점의 결과가 그려졌다 — 받는 동안에는 앞 시점의 줄이 남아 있다) */
const shows = (box: HTMLElement, text: string) =>
  waitFor(() => expect(rows(box).map((row) => row.lastElementChild?.textContent)).toContain(text));
const trail = () =>
  within(screen.getByRole('navigation', { name: S.fileHistory.blame.trail }))
    .getAllByRole('button')
    .map((button) => [button.textContent, button.getAttribute('aria-current')]);
const cardOf = (oid: string) =>
  screen.findByRole('dialog', { name: S.fileHistory.blame.card(shortHash(oid)) });
/** 그 줄의 커밋 카드를 연다 */
async function openCard(box: HTMLElement, line: number, oid: string) {
  fireEvent.click(gutter(box, line));
  return cardOf(oid);
}

/** 이 화면의 명령과 기본 키 (전수 표와 같다) */
const HISTORY_ACTIONS: Action[] = (
  [
    ['history.viewChanges', '1'],
    ['history.viewBlame', '2'],
    ['history.blameBack', 'alt+arrowleft'],
    ['history.blameForward', 'alt+arrowright'],
    ['history.blameBefore', ','],
    ['diff.nextHunk', 'f7'],
    ['diff.previousHunk', 'shift+f7'],
  ] as const
).map(([id, shortcut]) => ({
  id,
  title: id,
  group: 'view',
  scope: id.startsWith('diff.') ? 'diff' : 'history',
  shortcut,
  enabled: false,
  input: 'deny',
  run: () => {
    executeCommand(id);
  },
}));
/** 전역 키 처리기를 창에 건다 (앱이 하는 것과 같다). 돌려준 함수로 뗀다 */
function installKeys(actions: Action[] = HISTORY_ACTIONS) {
  const handler = (event: KeyboardEvent) =>
    handleGlobalKey(event, {
      actions,
      openPalette: () => {},
      searchOpen: false,
      closeSearch: () => {},
      activeDoc: 'pinned',
      closeActiveDoc: () => {},
    });
  window.addEventListener('keydown', handler);
  return () => window.removeEventListener('keydown', handler);
}

describe('줄별 이력 보기: 표시', () => {
  it('같은 커밋이 이어지는 줄을 묶어 첫 줄에만 해시·작성자·상대 시각·제목을 적고, 묶음마다 배경을 번갈아 준다', async () => {
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    // 요청: 고른 커밋·그 시점의 경로, 전역과 따로인 옵션(공백 무시 끔·이동 추적 켬), 취소에 쓸 식별자
    expect(spies.blame).toHaveBeenCalledWith(1, PATH, A, false, true, expect.any(String));
    const all = rows(box);
    expect(all).toHaveLength(6);
    // 3번 줄(A 묶음의 첫 줄): 메타에 제목이 보인다
    const meta = gutter(box, 3);
    expect(meta.textContent).toContain(shortHash(A));
    expect(meta.textContent).toContain('Jamie');
    expect(meta.textContent).toContain('newest');
    // 상대 시각은 글자로 적는다 (나이 띠의 색에만 기대지 않는다)
    expect(meta.textContent).toMatch(/\d/);
    expect(meta.querySelector('[data-age]')).not.toBeNull();
    // 같은 묶음의 둘째 줄에는 메타를 되풀이하지 않는다
    expect(gutter(box, 4).textContent).toBe('');
    expect(all[3]?.textContent).toContain('four new');
    // 묶음: C(1·2) / A(3·4) / B(5) / C(6) — 배경이 번갈아 바뀐다
    expect(all.map((row) => row.getAttribute('data-band'))).toEqual(['0', '0', '1', '1', '0', '1']);
    expect(all.map((row) => row.getAttribute('data-first') ?? '')).toEqual([
      'true',
      '',
      'true',
      '',
      'true',
      'true',
    ]);
    // 최근 커밋일수록 진한 단계다 (A 가 가장 최근, C 가 가장 오래됨)
    const age = (line: number) =>
      Number(gutter(box, line).querySelector('[data-age]')?.getAttribute('data-age'));
    expect(age(3)).toBeGreaterThan(age(5));
    expect(age(5)).toBeGreaterThan(age(1));
  });

  it('마우스를 올리거나 초점을 줘도 줄·목록의 강조가 생기지 않는다 (지금 줄의 표시만 있다)', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    fireEvent.mouseEnter(rows(box)[0] as HTMLElement);
    fireEvent.mouseOver(rows(box)[0] as HTMLElement);
    fireEvent.mouseMove(gutter(box, 1));
    expect(box.querySelector('[data-linked]')).toBeNull();
    expect(commits().querySelector('[data-linked]')).toBeNull();
    // 키보드로 옮긴 지금 줄은 그 줄 하나만 알린다 (같은 커밋의 다른 묶음으로 번지지 않는다)
    act(() => box.focus());
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(box.getAttribute('data-line')).toBe('3');
    expect(rows(box).filter((row) => row.getAttribute('aria-selected') === 'true')).toHaveLength(1);
    expect(box.querySelector('[data-linked]')).toBeNull();
    expect(commits().querySelector('[data-linked]')).toBeNull();
  });

  it('지금 보는 커밋이 쓴 줄은 추가 표시가 고정돼 있고, 그 커밋이 줄을 지운 자리에는 삭제 표시와 줄 수가 있다', async () => {
    // A 의 diff: 3번 줄을 고치고(1줄 지우고 2줄 씀) 파일 끝에서 2줄을 지웠다
    const hunks = [
      {
        oldStart: 2,
        oldLines: 2,
        newStart: 2,
        newLines: 3,
        section: '',
        lines: [
          { kind: 'context' as const, oldNo: 2, newNo: 2, text: 'two', noNewline: false },
          { kind: 'del' as const, oldNo: 3, newNo: null, text: 'three', noNewline: false },
          { kind: 'add' as const, oldNo: null, newNo: 3, text: 'three changed', noNewline: false },
          { kind: 'add' as const, oldNo: null, newNo: 4, text: 'four new', noNewline: false },
        ],
      },
      {
        oldStart: 6,
        oldLines: 3,
        newStart: 6,
        newLines: 1,
        section: '',
        lines: [
          { kind: 'context' as const, oldNo: 6, newNo: 6, text: 'six', noNewline: false },
          { kind: 'del' as const, oldNo: 7, newNo: null, text: 'seven', noNewline: false },
          { kind: 'del' as const, oldNo: 8, newNo: null, text: 'eight', noNewline: false },
        ],
      },
    ];
    const spies = clientOf({
      commitFileDiffDocument: vi.fn<IpcClient['commitFileDiffDocument']>(async (_s, _o, path) =>
        documentOf({
          oldPath: path,
          newPath: path,
          change: { kind: 'modified' },
          binary: null,
          hunks,
          truncated: false,
          totalLines: 7,
          nonUtf8: false,
        }),
      ),
    });
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    // 추가: A 가 쓴 3·4번 줄만
    expect(rows(box).map((row) => row.getAttribute('data-added') ?? '')).toEqual([
      '',
      '',
      'true',
      'true',
      '',
      '',
    ]);
    // 삭제: 3번 줄 위(1줄), 파일 끝(2줄). 색에만 기대지 않게 이름으로 줄 수를 알린다
    const marks = await waitFor(() => {
      const found = within(box).getAllByRole('img');
      expect(found).toHaveLength(2);
      return found;
    });
    expect(marks.map((mark) => mark.getAttribute('aria-label'))).toEqual([
      S.fileHistory.blame.deletedAbove(1),
      S.fileHistory.blame.deletedBelow(2),
    ]);
    expect(marks[0]?.parentElement).toBe(rows(box)[2]);
    expect(marks[1]?.parentElement).toBe(rows(box)[5]);
    // blame 의 옵션(공백 무시 끔)과 같은 기준의 diff 를 "변경" 보기와 같은 문맥 줄 수로 묻는다
    expect(spies.commitFileDiffDocument).toHaveBeenCalledWith(1, A, PATH, null, false, {
      context: 3,
      ignoreWhitespace: false,
    });
    // 요약(범례): 이 커밋 +2줄 −3줄
    const legend = screen.getByText(S.fileHistory.blame.legendCommit).parentElement;
    expect(legend?.textContent).toContain(S.fileHistory.blame.legendAdded(2));
    expect(legend?.textContent).toContain(S.fileHistory.blame.legendDeleted(3));
    // 받아 둔 diff 는 "변경" 보기가 다시 쓴다 (다시 묻지 않는다)
    fireEvent.click(screen.getByRole('tab', { name: S.fileHistory.viewChanges }));
    await screen.findByRole('grid', { name: PATH });
    expect(spies.commitFileDiffDocument).toHaveBeenCalledTimes(1);
  });

  it('그 커밋이 이 파일을 바꾸지 않은 시점(부모 시점 등)에는 추가·삭제 표시가 없고 diff 도 묻지 않는다', async () => {
    const spies = clientOf({
      commitDetail: vi.fn<IpcClient['commitDetail']>(async (_s, oid) => ({
        ...detailOf(oid),
        files: [{ path: 'src/other.ts', oldPath: null, change: { kind: 'modified' } }],
      })),
    });
    render(<FileHistoryDoc doc={docOf({ rev: B })} />);
    const box = await region(OLD);
    await shows(box, 'three');
    await waitFor(() =>
      expect(screen.getByText(S.fileHistory.blame.legendDeleted(0))).toBeTruthy(),
    );
    expect(within(box).queryAllByRole('img')).toHaveLength(0);
    expect(spies.commitFileDiffDocument).not.toHaveBeenCalled();
  });

  it('diff 를 받지 못해도 blame 과 추가 표시는 그대로 보이고 삭제 표시만 없다', async () => {
    clientOf({
      commitFileDiffDocument: vi.fn<IpcClient['commitFileDiffDocument']>(async () => {
        throw new Error('diff failed');
      }),
    });
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    expect(rows(box)).toHaveLength(6);
    expect(box.querySelectorAll('[data-added]')).toHaveLength(2);
    expect(within(box).queryAllByRole('img')).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
    // 요약에는 추가만 있다 (삭제 수는 모른다)
    const legend = screen.getByText(S.fileHistory.blame.legendCommit).parentElement;
    expect(legend?.textContent).toContain(S.fileHistory.blame.legendAdded(2));
    expect(legend?.textContent).not.toContain('−');
  });

  it('↑↓·Home·End 로 묶음 사이를 오가고 지금 줄을 알린다', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    act(() => box.focus());
    const line = () => box.getAttribute('data-line');
    expect(line()).toBe('1');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(line()).toBe('3');
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(line()).toBe('5');
    fireEvent.keyDown(box, { key: 'End' });
    expect(line()).toBe('6');
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(line()).toBe('5');
    fireEvent.keyDown(box, { key: 'Home' });
    expect(line()).toBe('1');
    const active = document.getElementById(box.getAttribute('aria-activedescendant') ?? '');
    expect(active?.getAttribute('aria-selected')).toBe('true');
    expect(active?.textContent).toContain('one');
  });

  it('커밋하지 않은 줄은 "로컬 변경" 으로 적고, 카드에서 로그에서 보기·해시 복사를 쓸 수 없다', async () => {
    state.repo.status = { entries: [{ path: PATH, origPath: null }] };
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'draft');
    // 작업 트리 시점은 커밋 없이(rev null) 묻는다
    expect(spies.blame).toHaveBeenCalledWith(1, PATH, null, false, true, expect.any(String));
    expect(gutter(box, 1).textContent).toBe(S.fileHistory.blame.localChanges);
    expect(gutter(box, 1).querySelector('[data-age]')?.getAttribute('data-age')).toBe('local');
    // 작업 트리 시점의 추가는 커밋하지 않은 줄이다 (맨 위 커밋 A 의 줄이 아니다)
    expect(rows(box).map((row) => row.getAttribute('data-added') ?? '')).toEqual([
      'true',
      '',
      '',
      '',
      '',
      '',
      '',
    ]);
    // 요약의 이름도 "로컬 변경" 이다 (메타 칸의 글자와 함께 둘)
    expect(screen.getAllByText(S.fileHistory.blame.legendLocal)).toHaveLength(2);
    // 삭제 자리는 HEAD 와 디스크의 파일을 비교해 구한다 (저장하지 않은 편집은 넣지 않는다)
    await waitFor(() =>
      expect(spies.compareLocalDocument).toHaveBeenCalledWith(
        1,
        'HEAD',
        PATH,
        null,
        { context: 3, ignoreWhitespace: false },
        false,
      ),
    );
    fireEvent.click(gutter(box, 1));
    const card = await screen.findByRole('dialog', { name: S.fileHistory.blame.cardLocal });
    const button = (name: string) =>
      within(card).getByRole('button', { name }) as HTMLButtonElement;
    expect(button(S.fileHistory.showInLog).disabled).toBe(true);
    expect(button(S.fileHistory.copyHash).disabled).toBe(true);
    expect(card.textContent).toContain(S.fileHistory.blame.localOnly);
    // 커밋 상세는 묻지 않는다 (커밋이 없다)
    expect(spies.commitDetail).not.toHaveBeenCalled();
    // "이 줄의 변경 보기" 는 작업 트리의 변경이다
    fireEvent.click(button(S.fileHistory.blame.showChange));
    await screen.findByRole('grid', { name: PATH });
    expect(
      commitOptions().find((option) => option.getAttribute('aria-selected') === 'true')
        ?.textContent,
    ).toContain(S.fileHistory.workTree);
    expect(spies.compareLocalDocument).toHaveBeenCalled();
  });

  it('1만 줄 파일도 보이는 줄만 그린다 (가상 스크롤)', async () => {
    const many = blameOf(
      ...Array.from(
        { length: 10_000 },
        (_, i) => [i % 7 < 3 ? A : C, i + 1, `line ${i + 1}`] as [string, number, string],
      ),
    );
    clientOf({ blame: vi.fn<IpcClient['blame']>(async () => many) });
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'line 1');
    expect(rows(box).length).toBeLessThan(100);
    expect(rows(box)[0]?.getAttribute('aria-setsize')).toBe('10000');
  });

  it('빈 파일과 읽지 못한 시점은 이 보기만 이유를 적은 빈 상태다 (탭의 나머지는 그대로다)', async () => {
    const blame = vi.fn<IpcClient['blame']>(async () => {
      throw new Error("fatal: no such path 'src/a.ts' in aaaa");
    });
    clientOf({ blame });
    render(<FileHistoryDoc doc={docOf()} />);
    expect(await screen.findByText(S.fileHistory.blame.unavailable)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('no such path');
    // 목록과 다른 보기는 그대로 쓸 수 있다
    expect(commitOptions()).toHaveLength(3);
    fireEvent.click(screen.getByRole('tab', { name: S.fileHistory.viewChanges }));
    await screen.findByRole('grid', { name: PATH });
  });
});

describe('줄별 이력 보기: 커밋 카드', () => {
  it('묶음을 누르면 카드에 제목·작성자·해시·본문 앞부분·파일 수와 네 동작이 나온다. Esc 로 닫으면 초점이 줄 영역으로 돌아온다', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    const card = await openCard(box, 3, A);
    expect(card.textContent).toContain('newest');
    expect(card.textContent).toContain('Jamie');
    expect(card.textContent).toContain(shortHash(A));
    // 본문은 앞의 세 줄만
    await waitFor(() => expect(card.textContent).toContain('body of aa'));
    expect(card.textContent).toContain('third');
    expect(card.textContent).not.toContain('fourth');
    expect(card.textContent).toContain(S.fileHistory.files(2));
    expect(
      within(card)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual([
      S.fileHistory.blame.showChange,
      S.fileHistory.blame.before,
      S.fileHistory.showInLog,
      S.fileHistory.copyHash,
    ]);
    // 누른 묶음이 지금 줄이다
    expect(box.getAttribute('data-line')).toBe('3');
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(box);
    // Enter 로도 연다
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await cardOf(A)).toBeTruthy();
  });

  it('"이 줄의 변경 보기" 는 왼쪽 목록에서 그 커밋을 고르고 "변경" 보기로 바꾼다 (그 시점의 경로로)', async () => {
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    const card = await openCard(box, 5, B);
    fireEvent.click(within(card).getByRole('button', { name: S.fileHistory.blame.showChange }));
    await screen.findByRole('grid', { name: OLD });
    expect(
      screen.getByRole('tab', { name: S.fileHistory.viewChanges }).getAttribute('aria-selected'),
    ).toBe('true');
    expect(
      commitOptions().find((option) => option.getAttribute('aria-selected') === 'true')
        ?.textContent,
    ).toContain('rename');
    expect(spies.commitFileDiffDocument).toHaveBeenCalledWith(1, B, OLD, null, false, {
      context: 3,
      ignoreWhitespace: false,
    });
  });

  it('"이 줄의 변경 보기" 는 diff 가 열린 뒤 그 줄(그 커밋에서의 줄 번호)로 가서 강조한다. 다른 커밋을 고르거나 돌아와도 다시 옮기지 않는다', async () => {
    /** 줄 하나 */
    const row = (kind: 'context' | 'add', no: number, text: string) => ({
      kind,
      oldNo: kind === 'add' ? null : no,
      newNo: no,
      text,
      noNewline: false,
    });
    // A 의 diff: 3·4번 줄을 더했다 (행: 구간 머리, 1, 2, 3, 4, 5, 6)
    const spies = clientOf({
      commitFileDiffDocument: vi.fn<IpcClient['commitFileDiffDocument']>(async (_s, oid, path) =>
        documentOf({
          oldPath: path,
          newPath: path,
          change: { kind: 'modified' },
          binary: null,
          hunks:
            oid === A
              ? [
                  {
                    oldStart: 1,
                    oldLines: 4,
                    newStart: 1,
                    newLines: 6,
                    section: '',
                    lines: [
                      row('context', 1, 'one'),
                      row('context', 2, 'two'),
                      row('add', 3, 'three changed'),
                      row('add', 4, 'four new'),
                      row('context', 5, 'five'),
                      row('context', 6, 'six'),
                    ],
                  },
                ]
              : [],
          truncated: false,
          totalLines: 6,
          nonUtf8: false,
        }),
      ),
    });
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    const arrived = () =>
      document.querySelector('[data-arrived-row]')?.getAttribute('data-arrived-row');
    // 4번 줄(A 가 쓴 줄, 그 커밋에서도 4번째 줄)의 카드에서 연다
    const card = await openCard(box, 4, A);
    fireEvent.click(within(card).getByRole('button', { name: S.fileHistory.blame.showChange }));
    await screen.findByRole('grid', { name: PATH });
    await waitFor(() => expect(arrived()).toBe('4'));
    expect(spies.commitFileDiffDocument).toHaveBeenCalledWith(1, A, PATH, null, false, {
      context: 3,
      ignoreWhitespace: false,
    });
    // 다른 커밋을 고르면 그 커밋의 diff 에는 줄 이동이 없다
    fireEvent.click(commitOptions()[1] as HTMLElement);
    await screen.findByRole('grid', { name: OLD });
    expect(arrived()).toBeUndefined();
    // 다시 A 를 골라도 한 번 쓴 이동은 되풀이하지 않는다
    fireEvent.click(commitOptions()[0] as HTMLElement);
    await screen.findByRole('grid', { name: PATH });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(arrived()).toBeUndefined();
  });

  it('"로그에서 보기" 는 탭을 닫지 않고, 지금 로그 필터에 없는 커밋이면 카드 안에 안내한다', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    state.jump = vi.fn(async () => 'missing');
    const card = await openCard(box, 3, A);
    fireEvent.click(within(card).getByRole('button', { name: S.fileHistory.showInLog }));
    await waitFor(() =>
      expect(within(card).getByRole('status').textContent).toBe(S.fileHistory.notInLog),
    );
    expect(state.jump).toHaveBeenCalledWith(A);
    // 로그에 있는 커밋이면 카드를 닫고 탭은 그대로다
    state.jump = vi.fn(async () => 'found');
    fireEvent.click(within(card).getByRole('button', { name: S.fileHistory.showInLog }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await region()).toBe(box);
  });

  it('"해시 복사" 는 전체 해시를 복사한다', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    const card = await openCard(box, 5, B);
    fireEvent.click(within(card).getByRole('button', { name: S.fileHistory.copyHash }));
    expect(writeText).toHaveBeenCalledWith(B);
    await waitFor(() =>
      expect(within(card).getByRole('status').textContent).toBe(S.fileHistory.blame.copied),
    );
  });

  it('이전 시점이 없는 줄(처음 쓴 커밋·경계 커밋)은 "이 변경 이전으로" 를 끄고 까닭을 적는다', async () => {
    const boundary = AT_A.map((line) => (line.oid === B ? { ...line, boundary: true } : line));
    clientOf({ blame: vi.fn<IpcClient['blame']>(async () => boundary) });
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    const beforeButton = (card: HTMLElement) =>
      within(card).getByRole('button', { name: S.fileHistory.blame.before }) as HTMLButtonElement;
    // C 는 이 줄을 처음 쓴 커밋이다
    const root = await openCard(box, 1, C);
    expect(beforeButton(root).disabled).toBe(true);
    expect(root.textContent).toContain(S.fileHistory.blame.beforeNone);
    fireEvent.keyDown(root, { key: 'Escape' });
    // B 는 얕은 복제의 경계 커밋이다 (이전 해시가 있어도 갈 수 없다)
    const shallow = await openCard(box, 5, B);
    expect(beforeButton(shallow).disabled).toBe(true);
    expect(shallow.textContent).toContain(S.fileHistory.blame.beforeBoundary);
    expect(shallow.textContent).toContain(S.fileHistory.blame.boundary);
  });
});

describe('줄별 이력 보기: 시간 이동', () => {
  it('"이 변경 이전으로" 는 그 커밋 부모 시점의 blame 으로 가고 보던 줄을 따라간다. 뒤로 돌아오면 같은 줄이다', async () => {
    const spies = clientOf();
    const off = installKeys();
    try {
      render(<FileHistoryDoc doc={docOf()} />);
      const box = await region();
      await shows(box, 'three changed');
      expect(trail()).toEqual([[shortHash(A), 'step']]);
      const card = await openCard(box, 3, A);
      fireEvent.click(within(card).getByRole('button', { name: S.fileHistory.blame.before }));
      // 부모 시점은 옛 경로다 — 그 경로로 묻는다
      const old = await region(OLD);
      await shows(old, 'three');
      expect(spies.blame).toHaveBeenLastCalledWith(1, OLD, B, false, true, expect.any(String));
      // 고치기 전의 줄(3번)로 갔다. 고쳐서 없어진 줄을 따라온 것이므로 안내하지 않는다
      expect(old.getAttribute('data-line')).toBe('3');
      expect(rows(old)[2]?.textContent).toContain('three');
      expect(screen.queryByText(S.fileHistory.blame.lineMissing)).toBeNull();
      expect(trail()).toEqual([
        [shortHash(A), null],
        [S.fileHistory.blame.beforeOf(shortHash(A)), 'step'],
      ]);
      // 이 시점에서 다른 줄을 본다
      fireEvent.click(rows(old)[4] as HTMLElement);
      expect(old.getAttribute('data-line')).toBe('5');

      // 뒤로(⌥←): 떠나기 전의 줄로 돌아오고, 받아 둔 결과를 쓴다 (다시 묻지 않는다)
      const asked = spies.blame.mock.calls.length;
      fireEvent.keyDown(old, { key: 'ArrowLeft', altKey: true });
      const back = await region();
      await shows(back, 'three changed');
      expect(back.getAttribute('data-line')).toBe('3');
      expect(trail().map(([, current]) => current)).toEqual(['step', null]);
      expect(spies.blame.mock.calls.length).toBe(asked);
      // 앞으로(⌥→): 그 시점에서 보던 줄(5번)이다
      fireEvent.keyDown(back, { key: 'ArrowRight', altKey: true });
      const again = await region(OLD);
      await shows(again, 'three');
      expect(again.getAttribute('data-line')).toBe('5');
      expect(spies.blame.mock.calls.length).toBe(asked);
      // 지나온 길의 칸을 눌러도 그 시점으로 간다
      fireEvent.click(
        within(screen.getByRole('navigation', { name: S.fileHistory.blame.trail })).getByRole(
          'button',
          { name: shortHash(A) },
        ),
      );
      expect((await region()).getAttribute('data-line')).toBe('3');
    } finally {
      off();
    }
  });

  it('`,` 키와 도구줄 단추도 지금 줄의 "이 변경 이전으로" 다. 뒤로·앞으로 단추는 갈 곳이 있을 때만 켜진다', async () => {
    clientOf();
    const off = installKeys();
    try {
      render(<FileHistoryDoc doc={docOf()} />);
      const box = await region();
      await shows(box, 'three changed');
      const back = () =>
        screen.getByRole('button', { name: S.fileHistory.blame.back }) as HTMLButtonElement;
      const forward = () =>
        screen.getByRole('button', { name: S.fileHistory.blame.forward }) as HTMLButtonElement;
      expect(back().disabled).toBe(true);
      expect(forward().disabled).toBe(true);
      // 5번 줄(B 의 줄)에서 `,`
      fireEvent.click(rows(box)[4] as HTMLElement);
      fireEvent.keyDown(box, { key: ',' });
      const old = await region(OLD);
      await shows(old, 'old four');
      expect(trail().at(-1)).toEqual([S.fileHistory.blame.beforeOf(shortHash(B)), 'step']);
      expect(back().disabled).toBe(false);
      fireEvent.click(back());
      await shows(await region(), 'three changed');
      expect(forward().disabled).toBe(false);
      expect(back().disabled).toBe(true);
    } finally {
      off();
    }
  });

  it('왼쪽 목록에서 커밋을 골라도 같은 기록에 쌓이고, 그 시점에 없는 줄이면 가장 가까운 줄로 가서 안내한다', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    // 4번 줄(A 가 더한 줄)을 보다가 목록에서 C 를 고른다
    fireEvent.click(rows(box)[3] as HTMLElement);
    fireEvent.click(commitOptions()[2] as HTMLElement);
    const old = await region(OLD);
    await shows(old, 'old four');
    expect(old.getAttribute('data-line')).toBe('3');
    expect(screen.getByText(S.fileHistory.blame.lineMissing)).toBeTruthy();
    expect(trail()).toEqual([
      [shortHash(A), null],
      [shortHash(C), 'step'],
    ]);
    // 두 시점에 모두 있는 줄이면 안내 없이 그 줄로 간다 (C 의 5번 줄 = A 시점의 6번 줄)
    fireEvent.click(rows(old)[4] as HTMLElement);
    fireEvent.click(screen.getByRole('button', { name: S.fileHistory.blame.back }));
    const back = await region();
    await shows(back, 'three changed');
    // 뒤로는 떠나기 전의 줄이다
    expect(back.getAttribute('data-line')).toBe('4');
  });

  it('탭으로 돌아오면(같은 문서) 지나온 길과 보던 줄이 그대로다', async () => {
    const spies = clientOf();
    const doc = docOf();
    const first = render(<FileHistoryDoc doc={doc} />);
    const box = await region();
    await shows(box, 'three changed');
    const card = await openCard(box, 3, A);
    fireEvent.click(within(card).getByRole('button', { name: S.fileHistory.blame.before }));
    const old = await region(OLD);
    await shows(old, 'three');
    fireEvent.click(rows(old)[3] as HTMLElement);
    first.unmount();
    render(<FileHistoryDoc doc={doc} />);
    const again = await region(OLD);
    await shows(again, 'three');
    expect(again.getAttribute('data-line')).toBe('4');
    expect(trail()).toHaveLength(2);
    // 커밋 시점의 결과는 받아 둔 것을 쓴다 (A·B 한 번씩)
    expect(spies.blame.mock.calls.filter((call) => call[2] !== null)).toHaveLength(2);
  });
});

describe('줄별 이력 보기: 다음·이전 변경 (F7)', () => {
  /** A 의 diff: 6번 줄 위에서 한 줄을 지웠다 (추가 묶음 3·4번과 떨어진 자리) */
  const deletion = () =>
    vi.fn<IpcClient['commitFileDiffDocument']>(async (_s, _o, path) =>
      documentOf({
        oldPath: path,
        newPath: path,
        change: { kind: 'modified' },
        binary: null,
        hunks: [
          {
            oldStart: 5,
            oldLines: 2,
            newStart: 6,
            newLines: 1,
            section: '',
            lines: [
              { kind: 'del', oldNo: 5, newNo: null, text: 'gone', noNewline: false },
              { kind: 'context', oldNo: 6, newNo: 6, text: 'six', noNewline: false },
            ],
          },
        ],
        truncated: false,
        totalLines: 2,
        nonUtf8: false,
      }),
    );
  const previous = () =>
    screen.getByRole('button', { name: S.diff.previousChange }) as HTMLButtonElement;
  const next = () => screen.getByRole('button', { name: S.diff.nextChange }) as HTMLButtonElement;

  it('F7·⇧F7 은 지금 보는 커밋의 다음·이전 변경 덩어리 첫 줄로 가고, 끝에서는 머문다. 목록에 포커스가 있어도 된다', async () => {
    clientOf({ commitFileDiffDocument: deletion() });
    const off = installKeys();
    try {
      render(<FileHistoryDoc doc={docOf()} />);
      const box = await region();
      await shows(box, 'three changed');
      await waitFor(() => expect(within(box).getAllByRole('img')).toHaveLength(1));
      const line = () => box.getAttribute('data-line');
      // 덩어리: 추가 묶음(3~4번 줄), 삭제 자리(6번 줄)
      expect(previous().parentElement?.textContent).toContain('0 / 2');
      expect(previous().disabled).toBe(true);
      // 왼쪽 목록에 포커스가 있어도 탭이 받는다. 옮긴 뒤 포커스는 줄 영역이다
      act(() => commits().focus());
      fireEvent.keyDown(commits(), { key: 'F7' });
      expect(line()).toBe('3');
      expect(document.activeElement).toBe(box);
      expect(next().parentElement?.textContent).toContain('1 / 2');
      // 덩어리 안(4번 줄)에서는 그 덩어리를 건너뛴다
      fireEvent.click(rows(box)[3] as HTMLElement);
      fireEvent.keyDown(box, { key: 'F7' });
      expect(line()).toBe('6');
      expect(next().parentElement?.textContent).toContain('2 / 2');
      // 끝에서는 돌아가지 않고 머문다
      expect(next().disabled).toBe(true);
      fireEvent.keyDown(box, { key: 'F7' });
      expect(line()).toBe('6');
      fireEvent.keyDown(box, { key: 'F7', shiftKey: true });
      expect(line()).toBe('3');
      fireEvent.keyDown(box, { key: 'F7', shiftKey: true });
      expect(line()).toBe('3');
      // 도구줄 단추도 같다
      fireEvent.click(next());
      expect(line()).toBe('6');
      fireEvent.click(previous());
      expect(line()).toBe('3');
    } finally {
      off();
    }
  });

  it('삭제용 diff 를 받지 못했으면 추가 묶음만으로 옮기고, 그 커밋이 이 파일을 바꾸지 않은 시점에는 아무 일도 하지 않는다', async () => {
    clientOf({
      commitFileDiffDocument: vi.fn<IpcClient['commitFileDiffDocument']>(async () => {
        throw new Error('diff failed');
      }),
    });
    const off = installKeys();
    try {
      render(<FileHistoryDoc doc={docOf()} />);
      const box = await region();
      await shows(box, 'three changed');
      fireEvent.keyDown(box, { key: 'F7' });
      expect(box.getAttribute('data-line')).toBe('3');
      expect(next().disabled).toBe(true);
      // C 시점: 모든 줄이 C 의 것이라 추가 묶음이 파일 전체 하나다 → 그 안에서는 갈 곳이 없다
      fireEvent.click(commitOptions()[2] as HTMLElement);
      const old = await region(OLD);
      await shows(old, 'old four');
      expect(next().parentElement?.textContent).toContain('1 / 1');
      const at = old.getAttribute('data-line');
      fireEvent.keyDown(old, { key: 'F7' });
      expect(old.getAttribute('data-line')).toBe(at);
    } finally {
      off();
    }
  });

  it('덩어리가 없는 시점에는 단추가 꺼져 있고 키가 아무 일도 하지 않는다', async () => {
    // 모든 줄이 다른 커밋의 것인 시점 (부모 시점처럼 그 커밋이 이 파일을 바꾸지 않았다)
    const other = 'd'.repeat(40);
    clientOf({
      blame: vi.fn<IpcClient['blame']>(async () => AT_C),
      commitDetail: vi.fn<IpcClient['commitDetail']>(async (_s, oid) => ({
        ...detailOf(oid),
        files: [],
      })),
    });
    const off = installKeys();
    try {
      render(<FileHistoryDoc doc={docOf({ rev: other })} />);
      const box = await region();
      await shows(box, 'old four');
      expect(previous().parentElement?.textContent).toContain('0 / 0');
      expect(previous().disabled).toBe(true);
      expect(next().disabled).toBe(true);
      fireEvent.keyDown(box, { key: 'F7' });
      expect(box.getAttribute('data-line')).toBe('1');
    } finally {
      off();
    }
  });

  it('"변경" 보기에서는 줄별 이력이 이 명령을 받지 않는다. 사용자가 바꾼 키를 따른다', async () => {
    clientOf({ commitFileDiffDocument: deletion() });
    // 다음 변경을 F8 로 바꿨다
    const custom = HISTORY_ACTIONS.map((action) =>
      action.id === 'diff.nextHunk' ? { ...action, shortcut: 'f8', customized: true } : action,
    );
    state.shortcutOverrides = { 'diff.nextHunk': 'f8' };
    const off = installKeys(custom);
    try {
      render(<FileHistoryDoc doc={docOf({ view: 'changes' })} />);
      await screen.findByRole('grid', { name: PATH });
      // "변경" 보기: 이 탭에 등록한 명령이 없다 (diff 칸 밖의 포커스에서는 받을 곳이 없다)
      expect(executeCommand('diff.nextHunk', commits())).toBe(false);
      fireEvent.click(screen.getByRole('tab', { name: S.fileHistory.viewBlame }));
      const box = await region();
      await shows(box, 'three changed');
      let handled = false;
      act(() => {
        handled = executeCommand('diff.nextHunk', commits());
      });
      expect(handled).toBe(true);
      expect(box.getAttribute('data-line')).toBe('3');
      // 바꾼 키(F8)로 가고, 옛 키(F7)는 듣지 않는다. 단추의 툴팁도 바꾼 키다
      fireEvent.keyDown(box, { key: 'Home' });
      fireEvent.keyDown(box, { key: 'F7' });
      expect(box.getAttribute('data-line')).toBe('1');
      fireEvent.keyDown(box, { key: 'F8' });
      expect(box.getAttribute('data-line')).toBe('3');
      expect(next().title).toContain('F8');
    } finally {
      off();
      state.shortcutOverrides = {};
    }
  });
});

describe('줄별 이력 보기: 옵션·요청', () => {
  it('"공백 무시" 는 이 탭의 blame 만 다시 묻고 전역 diff 옵션과 다른 diff 는 건드리지 않는다', async () => {
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    // 삭제 자리용 diff 를 한 번 받은 뒤부터 센다
    await waitFor(() => expect(spies.commitFileDiffDocument).toHaveBeenCalledTimes(1));
    const diffs = spies.commitFileDiffDocument.mock.calls.length;
    fireEvent.keyDown(screen.getByRole('button', { name: S.fileHistory.options }), {
      key: 'Enter',
    });
    fireEvent.click(
      await screen.findByRole('menuitemcheckbox', { name: S.fileHistory.blame.ignoreWhitespace }),
    );
    await waitFor(() =>
      expect(spies.blame).toHaveBeenLastCalledWith(1, PATH, A, true, true, expect.any(String)),
    );
    // "이동·복사 추적" 을 끈다
    fireEvent.click(
      await screen.findByRole('menuitemcheckbox', {
        name: new RegExp(S.fileHistory.blame.detectMoves),
      }),
    );
    await waitFor(() =>
      expect(spies.blame).toHaveBeenLastCalledWith(1, PATH, A, true, false, expect.any(String)),
    );
    // 전역 diff 옵션은 그대로다 (열려 있는 다른 diff 가 다시 읽히지 않는다)
    expect(state.setDiffOptions).not.toHaveBeenCalled();
    // 이 보기의 삭제 자리만 blame 과 같은 기준(공백 무시)으로 다시 구한다
    await waitFor(() =>
      expect(spies.commitFileDiffDocument).toHaveBeenLastCalledWith(1, A, PATH, null, false, {
        context: 3,
        ignoreWhitespace: true,
      }),
    );
    expect(spies.commitFileDiffDocument.mock.calls.length).toBe(diffs + 1);
    expect(spies.compareLocalDocument).not.toHaveBeenCalled();
  });

  it('요청마다 식별자가 다르고, 받는 중에 다른 시점으로 가면 앞선 요청을 그 식별자로 취소한다. 취소된 요청의 오류는 보이지 않는다', async () => {
    let rejectFirst: (cause: unknown) => void = () => {};
    const blame = vi.fn<IpcClient['blame']>((_s, _path, rev) =>
      rev === A
        ? new Promise<BlameLine[]>((_resolve, reject) => {
            rejectFirst = reject;
          })
        : Promise.resolve(rev === null ? AT_WORK : (TABLE[rev] ?? [])),
    );
    const spies = clientOf({ blame });
    render(<FileHistoryDoc doc={docOf()} />);
    await waitFor(() => expect(blame.mock.calls.some((call) => call[2] === A)).toBe(true));
    const first = blame.mock.calls.find((call) => call[2] === A)?.[5];
    expect(spies.historyCancel).not.toHaveBeenCalledWith(1, first);
    // 받는 중에 목록에서 B 를 고른다
    fireEvent.click(commitOptions()[1] as HTMLElement);
    await waitFor(() => expect(spies.historyCancel).toHaveBeenCalledWith(1, first));
    const old = await region(OLD);
    await shows(old, 'three');
    // 취소된 요청이 뒤늦게 `cancelled` 로 끝나도 화면에 오류가 없다
    await act(async () => rejectFirst(new IpcClientError({ kind: 'cancelled' })));
    expect(screen.queryByRole('alert')).toBeNull();
    // 생존 줄 막대용 요청까지 모두 식별자가 다르다
    await waitFor(() => expect(blame.mock.calls.some((call) => call[2] === null)).toBe(true), {
      timeout: LATEST_DELAY_MS + 1500,
    });
    const ids = blame.mock.calls.map((call) => call[5]);
    expect(ids.every((id) => typeof id === 'string')).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    // 끝난 요청은 취소하지 않는다
    expect(spies.historyCancel).toHaveBeenCalledTimes(1);
  });

  it('받는 중에 탭을 떠나면 그 요청을 취소한다', async () => {
    const blame = vi.fn<IpcClient['blame']>(() => new Promise<BlameLine[]>(() => {}));
    const spies = clientOf({ blame });
    const view = render(<FileHistoryDoc doc={docOf()} />);
    await waitFor(() => expect(blame).toHaveBeenCalledTimes(1));
    view.unmount();
    expect(spies.historyCancel).toHaveBeenCalledWith(1, blame.mock.calls[0]?.[5]);
  });

  it('⌘F 로 찾기 줄을 열어 원문에서 찾고, Esc 로 닫으면 초점이 줄 영역으로 돌아온다', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    act(() => box.focus());
    const primary = /Mac|iPhone|iPad/.test(navigator.platform)
      ? { metaKey: true }
      : { ctrlKey: true };
    fireEvent.keyDown(box, { key: 'f', ...primary });
    const findBar = () =>
      document.querySelector<HTMLElement>(`search[aria-label="${S.fileHistory.blame.findBar}"]`);
    const bar = findBar() as HTMLElement;
    const input = within(bar).getByRole('textbox', { name: S.diff.findQuery });
    fireEvent.change(input, { target: { value: 'O' } });
    // "one"·"two"·"four new" 의 o — 대소문자를 가리지 않는다
    await waitFor(() => expect(box.querySelectorAll('span[class*="match"]').length).toBe(3));
    expect(bar.textContent).toContain(S.search.count(0, 3));
    // Enter 는 다음 일치로 가고 그 줄이 지금 줄이 된다
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(box.getAttribute('data-line')).toBe('2');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(findBar()).toBeNull();
    expect(document.activeElement).toBe(box);
  });
});

describe('생존 줄 막대', () => {
  it('"변경" 보기로 열어도 잠깐 뒤 최신 시점의 blame 을 한 번 받아 커밋별 남은 줄 수를 보인다. 합은 커밋하지 않은 줄을 뺀 줄 수다', async () => {
    state.repo.status = { entries: [{ path: PATH, origPath: null }] };
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf({ view: 'changes' })} />);
    await screen.findByRole('grid', { name: PATH });
    // 목록은 막대 없이 먼저 보인다
    expect(commitOptions()).toHaveLength(4);
    expect(within(commits()).queryAllByRole('button')).toHaveLength(0);
    expect(spies.blame).not.toHaveBeenCalled();
    const bars = await waitFor(
      () => {
        const found = within(commits()).getAllByRole('button');
        expect(found).toHaveLength(3);
        return found;
      },
      { timeout: LATEST_DELAY_MS + 1500 },
    );
    // 추가 git 호출 없이 최신 시점(작업 트리) blame 하나로 센다
    expect(spies.blame).toHaveBeenCalledTimes(1);
    expect(spies.blame).toHaveBeenCalledWith(1, PATH, null, false, true, expect.any(String));
    expect(bars.map((bar) => bar.getAttribute('aria-label'))).toEqual([
      S.fileHistory.blame.survivingShow(shortHash(A), 2),
      S.fileHistory.blame.survivingShow(shortHash(B), 1),
      S.fileHistory.blame.survivingShow(shortHash(C), 3),
    ]);
    const total = bars.reduce((sum, bar) => sum + Number(bar.textContent), 0);
    expect(total).toBe(AT_WORK.filter((line) => !isUncommitted(line.oid)).length);
    expect(total).toBe(AT_WORK.length - 1);
    // 작업 트리 항목에는 막대가 없다
    expect(within(commitOptions()[0] as HTMLElement).queryByRole('button')).toBeNull();
  });

  it('막대를 누르면 최신 시점의 줄별 이력으로 가서 그 커밋의 줄을 강조한다 (받아 둔 blame 을 쓴다). 다시 누르거나 Esc 로 푼다', async () => {
    state.repo.status = { entries: [{ path: PATH, origPath: null }] };
    const spies = clientOf();
    render(<FileHistoryDoc doc={docOf({ view: 'changes', rev: B })} />);
    await screen.findByRole('grid', { name: OLD });
    const bar = await waitFor(
      () =>
        within(commits()).getByRole('button', {
          name: S.fileHistory.blame.survivingShow(shortHash(C), 3),
        }),
      { timeout: LATEST_DELAY_MS + 1500 },
    );
    fireEvent.click(bar);
    const box = await region();
    await shows(box, 'draft');
    // 작업 트리 시점: 1 draft / 2·3 C / 4·5 A / 6 B / 7 C
    expect(rows(box).map((row) => row.getAttribute('data-linked') ?? '')).toEqual([
      '',
      'true',
      'true',
      '',
      '',
      '',
      'true',
    ]);
    // 그 커밋의 첫 줄이 지금 줄이다
    expect(box.getAttribute('data-line')).toBe('2');
    expect(commitOptions()[3]?.getAttribute('data-linked')).toBe('true');
    // 작업 트리 시점은 받아 둔 최신 blame 을 그대로 쓴다
    expect(spies.blame).toHaveBeenCalledTimes(1);
    // Esc 로 강조를 푼다 (초점이 줄 영역을 떠나면 지금 줄의 묶음 강조도 없다)
    act(() => box.focus());
    fireEvent.keyDown(box, { key: 'Escape' });
    act(() => box.blur());
    expect(commits().querySelector('[data-linked]')).toBeNull();
    expect(box.querySelector('[data-linked]')).toBeNull();
  });
});

describe('줄별 이력 보기: 글자 크기 (설정의 편집기 글자 크기 × 배율)', () => {
  const original = getEditorPreferences();
  afterEach(() => setEditorPreferences(original));

  it('글자 크기·줄 높이·줄 위치·전체 높이가 함께 바뀐다 (줄 위치가 옛 높이로 남지 않는다)', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    const second = () => rows(box)[1] as HTMLElement;
    expect(box.style.getPropertyValue('--blame-font-size')).toBe('12px');
    expect(box.style.getPropertyValue('--blame-line-height')).toBe('20px');
    expect(second().style.transform).toBe('translateY(20px)');

    act(() => setEditorPreferences({ ...original, fontSize: 18 }));
    expect(box.style.getPropertyValue('--blame-font-size')).toBe('18px');
    expect(box.style.getPropertyValue('--blame-line-height')).toBe('30px');
    expect(second().style.height).toBe('30px');
    expect(second().style.transform).toBe('translateY(30px)');
    // 여섯 줄 × 30
    expect((box.firstElementChild as HTMLElement).style.height).toBe('180px');
  });

  it('줄 영역에 초점이 있으면 배율 명령(⌘+/-)을 받는다', async () => {
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    act(() => box.focus());
    let handled = false;
    act(() => {
      handled = executeCommand('editor.zoomIn');
    });
    expect(handled).toBe(true);
    expect(getEditorPreferences().zoomPercent).toBe(110);
    expect(box.style.getPropertyValue('--blame-line-height')).toBe('22px');
  });

  it('다른 시점에 가 있는 동안 글자 크기를 바꿔도, 뒤로 돌아오면 떠나기 전에 보던 줄이 맨 위다', async () => {
    /** 300줄짜리 시점 (원문 앞 글자로 시점을 구분한다) */
    const long = (oid: string, mark: string) =>
      blameOf(
        ...Array.from({ length: 300 }, (_, i): [string, number, string] => [
          oid,
          i + 1,
          `${mark} ${i}`,
        ]),
      );
    clientOf({
      blame: vi.fn<IpcClient['blame']>(async (_s, _path, rev) =>
        rev === B ? long(B, 'b') : long(A, 'a'),
      ),
    });
    // jsdom 은 스크롤 높이를 늘 0 으로 알린다: 가상 스크롤이 이동 목표를 "갈 수 있는 끝"(0)으로 자르지 않게, 브라우저처럼
    // 안쪽 상자의 높이를 알린다
    const scrollHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
    Object.defineProperty(Element.prototype, 'scrollHeight', {
      configurable: true,
      get(this: Element) {
        const inner = this.firstElementChild as HTMLElement | null;
        return Number.parseFloat(inner?.style.height ?? '') || 0;
      },
    });
    // jsdom 에는 요소의 scrollTo 가 없다: 가상 스크롤의 이동이 본문 위치를 바꾸고 scroll 이벤트를 내게 한다
    const scrollTo = Element.prototype.scrollTo;
    Element.prototype.scrollTo = function stub(this: Element, options?: ScrollToOptions | number) {
      const top = typeof options === 'number' ? options : options?.top;
      if (top === undefined || top === this.scrollTop) return;
      this.scrollTop = top;
      // 브라우저처럼 scroll 이벤트는 다음 차례에 온다
      setTimeout(() => this.dispatchEvent(new Event('scroll')), 0);
    } as Element['scrollTo'];
    /** 가상 스크롤이 제 이동이 닿았는지 다음 프레임에 확인하고 끝낼 때까지 기다린다 (그 전의 스크롤은 되돌린다) */
    const settled = () => act(() => new Promise<void>((done) => setTimeout(done, 60)));
    try {
      render(<FileHistoryDoc doc={docOf()} />);
      const box = await region();
      await shows(box, 'a 0');
      await settled();
      // A 시점에서 101번째 줄을 맨 위에 두고 본다 (줄 높이 20)
      box.scrollTop = 2000;
      fireEvent.scroll(box);
      await shows(box, 'a 100');
      // 목록에서 B 시점으로 간다
      fireEvent.click(commitOptions()[1] as HTMLElement);
      const old = await region(OLD);
      await waitFor(() =>
        expect(rows(old).some((row) => row.lastElementChild?.textContent?.startsWith('b '))).toBe(
          true,
        ),
      );
      await settled();
      // A 를 떠나 있는 동안 글자 크기를 키운다 (줄 높이 30)
      act(() => setEditorPreferences({ ...original, fontSize: 18 }));
      await settled();
      fireEvent.click(screen.getByRole('button', { name: S.fileHistory.blame.back }));
      const back = await region();
      await shows(back, 'a 100');
      // px 로 기억했다면 2000(67번째 줄)이다. 줄 단위라 같은 줄(101번째 = 100 × 30)로 돌아온다
      expect(back.scrollTop).toBe(3000);
      expect(rows(back)[0]?.lastElementChild?.textContent).not.toBe('a 0');
    } finally {
      Element.prototype.scrollTo = scrollTo;
      if (scrollHeight) Object.defineProperty(Element.prototype, 'scrollHeight', scrollHeight);
    }
  });
});

describe('줄별 이력 보기: 텍스트 선택', () => {
  const blameCss = readFileSync(
    join(import.meta.dirname, '../features/history/BlameView.module.css'),
    'utf8',
  );
  /** 선택자 하나의 선언 블록 (첫 번째) */
  const rule = (selector: string) => {
    const at = blameCss.indexOf(`${selector} {`);
    return at < 0 ? '' : blameCss.slice(at, blameCss.indexOf('}', at));
  };

  it('원문 칸은 끌어서 선택할 수 있고, 메타·줄 번호 칸은 선택되지 않는다', async () => {
    // 줄이 목록 항목(role="option")이라 전역 선택 정책이 줄 전체의 선택을 막는다 — 원문 칸에만 다시 켜야 한다
    clientOf();
    render(<FileHistoryDoc doc={docOf()} />);
    const box = await region();
    await shows(box, 'three changed');
    expect(rows(box)[0]?.getAttribute('role')).toBe('option');
    expect(rule('.code')).toContain('-webkit-user-select: text;');
    expect(rule('.code')).toMatch(/\n\s*user-select: text;/);
    for (const selector of ['.gutter', '.no']) {
      expect(rule(selector), selector).toMatch(/\n\s*user-select: none;/);
    }
  });
});
