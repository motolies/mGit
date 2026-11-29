// 파일에서 찾기 창: 조건 → 요청, 결과와 키보드, 핀·닫기, 탭마다 따로 남는 조건과 결과. 미리보기는 find-preview 에서 본다.
import type { WorkspaceSearchHit, WorkspaceSearchResult } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand';
import { FindWindow } from '../features/find/FindWindow';
import { type FindStart, PREF_FIND_WINDOW, useFindWindow } from '../features/find/find-store';
import { fileListCache } from '../features/search/file-list';
import { readPref, removePref } from '../store/prefs';
import { installDialogStub, removeDialogStub } from './dialog-stub';

type AppLike = {
  activeSessionId: number | null;
  sessions: Record<number, { path: string }>;
  shortcutOverrides: Record<string, string | null>;
  client: unknown;
};
type FolderLike = { repos: { path: string }[]; summaries: unknown[]; space: null };
const fixture = vi.hoisted(() => ({
  search: vi.fn(),
  cancel: vi.fn(async () => {}),
  files: vi.fn(),
  openHit: vi.fn(),
  replace: vi.fn(),
  draftStamp: '',
  app: null as unknown as StoreApi<AppLike>,
  folder: null as unknown as StoreApi<FolderLike>,
  isFolder: true,
  modules: [] as { path: string; name: string }[],
}));
vi.mock('../store', async () => {
  const { createStore: create, useStore: use } = await import('zustand');
  const { useShallow: shallow } = await import('zustand/react/shallow');
  fixture.app = create<AppLike>(() => ({
    activeSessionId: 1,
    sessions: { 1: { path: '/workspace' }, 2: { path: '/other' } },
    shortcutOverrides: {},
    client: {
      workspaceSearch: fixture.search,
      workspaceSearchCancel: fixture.cancel,
      workspaceFiles: fixture.files,
    },
  }));
  fixture.folder = create<FolderLike>(() => ({ repos: [], summaries: [], space: null }));
  return {
    useAppStore: (selector: (s: unknown) => unknown) => use(fixture.app, selector),
    useFolder: (selector: (s: unknown) => unknown) => {
      const value = use(fixture.folder, shallow(selector));
      return fixture.isFolder ? value : null;
    },
    useSessionOf: (_id: unknown, selector: (s: unknown) => unknown) =>
      selector({ modules: fixture.modules }),
    getFolderStore: () => ({
      getState: () => ({
        ...fixture.folder.getState(),
        fileTree: { getState: () => ({ epoch: 0 }) },
      }),
    }),
    getSessionStore: () => undefined,
    getWorkspaceStore: () => undefined,
  };
});
vi.mock('../store/editor-drafts', () => ({
  editorDrafts: () => [],
  editorDraftStamp: () => fixture.draftStamp,
}));
vi.mock('../features/search/open-hit', () => ({ openHit: fixture.openHit }));
vi.mock('../features/search/ReplacePreview', () => ({
  ReplacePreviewDialog: (props: { request: unknown }) => {
    fixture.replace(props.request);
    return <dialog aria-label="replace" open />;
  },
}));
vi.mock('../features/find/FindPreview', () => ({
  FindPreview: ({
    hit,
    actions,
  }: {
    hit?: WorkspaceSearchHit;
    actions: { onFocusChange: (focused: boolean) => void };
  }) => (
    <button
      type="button"
      onFocus={() => actions.onFocusChange(true)}
      onBlur={() => actions.onFocusChange(false)}
    >
      preview {hit ? `${hit.path}:${hit.line}` : '-'}
    </button>
  ),
}));

const t = S.find;
/** 결과 줄 하나 */
const hit = (index: number, patch: Partial<WorkspaceSearchHit> = {}): WorkspaceSearchHit => ({
  path: `file-${index}.ts`,
  repo: '',
  line: index + 1,
  column: 1,
  text: `foo ${index}`,
  textStart: 0,
  cutEnd: false,
  matches: [{ start: 0, end: 3 }],
  matchCount: 1,
  ...patch,
});
/** 검색 결과 */
const result = (
  hits: WorkspaceSearchHit[],
  patch: Partial<WorkspaceSearchResult> = {},
): WorkspaceSearchResult => ({
  hits,
  matchTotal: hits.reduce((sum, item) => sum + item.matchCount, 0),
  fileTotal: new Set(hits.map((item) => item.path)).size,
  skipped: 0,
  truncated: false,
  cancelled: false,
  scopeIgnored: false,
  problem: null,
  ...patch,
});
const many = (n: number) => result(Array.from({ length: n }, (_, i) => hit(i)));
const query = () => screen.getByRole('combobox', { name: t.query });
const dialog = () => screen.getByRole('dialog', { name: t.title });
const options = () => screen.queryAllByRole('option');
const button = (name: string | RegExp) => screen.getByRole('button', { name });
/** 시간을 흘린다 (입력 멈춤 100ms) */
const wait = (ms = 250) => act(() => vi.advanceTimersByTimeAsync(ms));
/** 마지막 검색 요청 */
const lastQuery = () => fixture.search.mock.calls.at(-1)?.[2];
/** 창을 연다 */
const show = (start?: FindStart, session = 1) =>
  act(() => useFindWindow.getState().show(session, start));
/** 검색어를 적고 결과를 기다린다 */
const type = async (text: string) => {
  fireEvent.change(query(), { target: { value: text } });
  await wait();
};

/** jsdom 에 없는 크기 (가상 스크롤) */
const SIZES = { clientHeight: 340, offsetHeight: 340, offsetWidth: 900, scrollHeight: 200000 };
const before = new Map<string, PropertyDescriptor | undefined>();

beforeEach(() => {
  vi.useFakeTimers();
  installDialogStub();
  for (const [name, value] of Object.entries(SIZES)) {
    before.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
  }
  before.set('scrollTo', Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo'));
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  fixture.search.mockReset().mockResolvedValue(many(3));
  fixture.cancel.mockClear();
  fixture.files.mockReset().mockResolvedValue({
    files: ['src/a/x.ts', 'docs/y.md'],
    repos: [''],
    skipped: 0,
    truncated: false,
    cancelled: false,
  });
  fixture.openHit
    .mockReset()
    .mockImplementation(async (_c, _s, _r, _h, options?: { onRead?: () => void }) => {
      options?.onRead?.();
      return { kind: 'binary' };
    });
  fixture.replace.mockClear();
  fixture.draftStamp = '';
  fixture.isFolder = true;
  fixture.modules = [];
  fixture.app.setState({
    activeSessionId: 1,
    sessions: { 1: { path: '/workspace' }, 2: { path: '/other' } },
    shortcutOverrides: {},
  });
  fixture.folder.setState({ repos: [] });
  fileListCache.clear();
  removePref(PREF_FIND_WINDOW);
  useFindWindow.setState({
    open: false,
    focusVersion: 0,
    panels: {},
    frame: null,
    pinned: false,
    queries: [],
    masks: [],
    directories: [],
  });
  render(
    <>
      <button type="button">origin</button>
      <FindWindow />
    </>,
  );
});
afterEach(() => {
  cleanup();
  removeDialogStub();
  for (const [name, descriptor] of before) {
    if (descriptor) Object.defineProperty(HTMLElement.prototype, name, descriptor);
    else Reflect.deleteProperty(HTMLElement.prototype, name);
  }
  vi.useRealTimers();
});

describe('열기와 닫기', () => {
  it('열면 검색칸을 고르고, 다시 실행하면 검색칸으로 돌아가며, Esc 로 닫으면 출발한 곳으로 간다', async () => {
    screen.getByText('origin').focus();
    show();
    expect(document.activeElement).toBe(query());
    await type('foo');
    button(t.matchCase).focus();
    show();
    expect(document.activeElement).toBe(query());
    const input = query() as HTMLInputElement;
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 3]);
    fireEvent.keyDown(input, { key: 'Escape' });
    await wait(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByText('origin'));
  });

  it('조합 중의 Esc 는 창을 닫지 않는다', () => {
    show();
    fireEvent.keyDown(query(), { key: 'Escape', isComposing: true });
    fireEvent.keyDown(query(), { key: 'Escape', keyCode: 229 });
    expect(dialog()).toBeTruthy();
  });

  it('탭 닫기 키는 창만 닫고 바깥으로 흘리지 않는다 (다시 지정한 키도)', () => {
    const outer = vi.fn();
    window.addEventListener('keydown', outer);
    show();
    fireEvent.keyDown(query(), { key: 'w', ctrlKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(outer).not.toHaveBeenCalled();
    act(() => fixture.app.setState({ shortcutOverrides: { 'repo.close': 'mod+alt+q' } }));
    show();
    fireEvent.keyDown(query(), { key: 'w', ctrlKey: true });
    expect(dialog()).toBeTruthy();
    fireEvent.keyDown(query(), { key: 'q', ctrlKey: true, altKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
    window.removeEventListener('keydown', outer);
  });

  it('핀이 없으면 바깥을 눌러 닫고 포커스는 누른 곳에 둔다. 핀이면 남고, 핀은 저장된다', async () => {
    show();
    fireEvent.pointerDown(dialog());
    expect(dialog()).toBeTruthy();
    fireEvent.pointerDown(screen.getByText('origin'));
    expect(screen.queryByRole('dialog')).toBeNull();
    show();
    fireEvent.click(button(t.pin));
    expect(button(t.pin).getAttribute('aria-pressed')).toBe('true');
    expect(readPref(PREF_FIND_WINDOW, { pinned: false }).pinned).toBe(true);
    fireEvent.pointerDown(screen.getByText('origin'));
    expect(dialog()).toBeTruthy();
  });

  it('비모달 대화상자다', () => {
    show();
    expect(dialog().getAttribute('aria-modal')).toBe('false');
    expect(dialog().hasAttribute('data-find-window')).toBe(true);
  });
});

describe('조건', () => {
  it('켜고 끈 조건·마스크·경로 필터가 요청에 실리고, 접은 필터는 빠진다', async () => {
    show();
    await type('foo');
    expect(lastQuery()).toEqual({
      pattern: { text: 'foo', regex: false, caseSensitive: false, wholeWord: false },
      filter: { scope: '', recursive: true, pathFilter: '', fileMask: '' },
      drafts: [],
    });
    for (const name of [t.matchCase, t.wholeWord, t.regex]) fireEvent.click(button(name));
    // 마스크를 적으면 켜진다
    fireEvent.change(screen.getByRole('combobox', { name: t.mask }), {
      target: { value: '*.ts' },
    });
    expect((screen.getByRole('checkbox', { name: t.mask }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(button(t.pathFilter));
    fireEvent.change(screen.getByRole('textbox', { name: t.pathFilter }), {
      target: { value: 'src' },
    });
    await wait();
    expect(lastQuery()).toMatchObject({
      pattern: { regex: true, caseSensitive: true, wholeWord: true },
      filter: { pathFilter: 'src', fileMask: '*.ts' },
    });
    fireEvent.click(button(t.pathFilter));
    fireEvent.click(screen.getByRole('checkbox', { name: t.mask }));
    await wait();
    expect(lastQuery()).toMatchObject({ filter: { pathFilter: '', fileMask: '' } });
  });

  it('디렉터리로 열면 그 범위로 찾고, 하위 포함을 끌 수 있으며, 후보에서 고를 수 있다', async () => {
    show({ area: 'directory', directory: 'src' });
    await type('foo');
    expect(lastQuery()).toMatchObject({ filter: { scope: 'src', recursive: true } });
    fireEvent.click(button(t.recursive));
    await wait();
    expect(lastQuery()).toMatchObject({ filter: { scope: 'src', recursive: false } });
    const field = screen.getByRole('combobox', { name: t.directoryPath });
    fireEvent.change(field, { target: { value: 'a' } });
    const list = screen.getByRole('listbox', { name: t.suggestions(t.directoryPath) });
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['src/a']);
    // 조합 중의 키는 후보를 건드리지 않는다
    fireEvent.keyDown(field, { key: 'ArrowDown', keyCode: 229 });
    expect(field.getAttribute('aria-activedescendant')).toBeNull();
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect((field as HTMLInputElement).value).toBe('src/a');
    await wait();
    expect(lastQuery()).toMatchObject({ filter: { scope: 'src/a' } });
    // 후보 목록의 Esc 는 목록만 닫는다
    fireEvent.change(field, { target: { value: 'doc' } });
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(dialog()).toBeTruthy();
    expect(screen.queryByRole('listbox', { name: t.suggestions(t.directoryPath) })).toBeNull();
  });

  it('폴더 탭의 저장소 탭은 폴더를 다시 훑으면 따라 바뀌고, 저장소가 없어지면 전체로 돌아간다', async () => {
    act(() => fixture.folder.setState({ repos: [{ path: '/workspace/api' }] }));
    show({ area: 'part', part: 'api' });
    await type('foo');
    expect(lastQuery()).toMatchObject({ filter: { scope: 'api' } });
    const names = () =>
      [...screen.getByRole('combobox', { name: t.repo }).querySelectorAll('option')].map(
        (o) => o.textContent,
      );
    expect(names()).toEqual(['api']);
    act(() =>
      fixture.folder.setState({ repos: [{ path: '/workspace/api' }, { path: '/workspace/web' }] }),
    );
    expect(names()).toEqual(['api', 'web']);
    act(() => fixture.folder.setState({ repos: [{ path: '/workspace/web' }] }));
    await wait();
    expect(lastQuery()).toMatchObject({ filter: { scope: 'web' } });
    act(() => fixture.folder.setState({ repos: [] }));
    await wait();
    expect(lastQuery()).toMatchObject({ filter: { scope: '' } });
    expect(screen.queryByRole('button', { name: t.repo })).toBeNull();
  });

  it('저장소 탭은 모듈을 고른다. 모듈이 없으면 그 단추가 없다', async () => {
    fixture.isFolder = false;
    show();
    expect(screen.queryByRole('button', { name: t.module })).toBeNull();
    fixture.modules = [{ path: 'packages/ui', name: 'ui' }];
    act(() => fixture.app.setState({ activeSessionId: 2 }));
    show({}, 2);
    fireEvent.click(button(t.module));
    await type('foo');
    expect(lastQuery()).toMatchObject({ filter: { scope: 'packages/ui' } });
  });

  it('최근 검색에서 다시 고른다', async () => {
    show();
    await type('first');
    fireEvent.keyDown(query(), { key: 'Enter' });
    await wait(0);
    expect(useFindWindow.getState().queries).toEqual(['first']);
    show();
    await type('second');
    fireEvent.keyDown(query(), { key: 'ArrowDown', altKey: true });
    await wait(0);
    fireEvent.click(screen.getByRole('menuitem', { name: 'first' }));
    await wait();
    expect((query() as HTMLInputElement).value).toBe('first');
  });
});

describe('결과', () => {
  it('한 줄의 일치를 모두 강조하고 일치·파일 수를 센다. 상한이면 이상으로 보인다', async () => {
    const three = hit(0, {
      text: 'foo foo foo',
      matches: [
        { start: 0, end: 3 },
        { start: 4, end: 7 },
        { start: 8, end: 11 },
      ],
      matchCount: 3,
    });
    fixture.search.mockResolvedValue(result([three]));
    show();
    await type('foo');
    expect(options()).toHaveLength(1);
    expect(options()[0]?.querySelectorAll('mark')).toHaveLength(3);
    expect(options()[0]?.textContent).toContain('file-0.ts');
    expect(screen.getByText(t.summary(3, 1, false))).toBeTruthy();
    fixture.search.mockResolvedValue(result([three], { truncated: true }));
    await type('fo');
    expect(screen.getByText(t.summary(3, 1, true))).toBeTruthy();
    expect(screen.getByText(t.limited)).toBeTruthy();
  });

  it('↑↓ 로 고르면 미리보기가 따라가고, 클릭은 고르기, 두 번 누르기는 열기다', async () => {
    show();
    await type('foo');
    expect(screen.getByText('preview file-0.ts:1')).toBeTruthy();
    fireEvent.keyDown(query(), { key: 'ArrowDown' });
    expect(screen.getByText('preview file-1.ts:2')).toBeTruthy();
    expect(query().getAttribute('aria-activedescendant')).toBe(options()[1]?.id);
    fireEvent.click(options()[2] as HTMLElement);
    expect(screen.getByText('preview file-2.ts:3')).toBeTruthy();
    expect(fixture.openHit).not.toHaveBeenCalled();
    fireEvent.doubleClick(options()[2] as HTMLElement);
    expect(fixture.openHit.mock.calls[0]?.[3]).toMatchObject({ path: 'file-2.ts', line: 3 });
    await wait(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Enter 는 열고 닫고, ⌘↵ 는 열고 창을 남긴다. 핀이면 Enter 도 남는다. 조합 중에는 열지 않는다', async () => {
    show();
    await type('foo');
    fireEvent.keyDown(query(), { key: 'Enter', isComposing: true });
    fireEvent.keyDown(query(), { key: 'Enter', keyCode: 229 });
    expect(fixture.openHit).not.toHaveBeenCalled();
    fireEvent.keyDown(query(), { key: 'Enter', ctrlKey: true });
    await wait(0);
    expect(dialog()).toBeTruthy();
    expect(fixture.openHit.mock.calls[0]?.[4]).toMatchObject({ focus: false });
    fireEvent.click(button(t.pin));
    fireEvent.keyDown(query(), { key: 'Enter' });
    await wait(0);
    expect(dialog()).toBeTruthy();
    expect(fixture.openHit.mock.calls[1]?.[4]).toMatchObject({ focus: true });
    fireEvent.click(button(t.pin));
    fireEvent.keyDown(query(), { key: 'Enter' });
    await wait(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('검색어를 바꾸고 새 결과가 오기 전의 Enter 는 옛 결과를 열지 않고, 앞 결과는 그대로 보인다', async () => {
    show();
    await type('foo');
    fireEvent.change(query(), { target: { value: 'foob' } });
    expect(options()).toHaveLength(3);
    fireEvent.keyDown(query(), { key: 'Enter' });
    expect(fixture.openHit).not.toHaveBeenCalled();
    let done: (value: WorkspaceSearchResult) => void = () => {};
    fixture.search.mockImplementation(
      () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    );
    await wait();
    const list = screen.getByRole('listbox', { name: t.results(3) });
    expect(list.getAttribute('aria-busy')).toBe('true');
    fireEvent.keyDown(query(), { key: 'Enter' });
    expect(fixture.openHit).not.toHaveBeenCalled();
    await act(async () => done(many(1)));
    expect(options()).toHaveLength(1);
    fireEvent.keyDown(query(), { key: 'Enter' });
    expect(fixture.openHit).toHaveBeenCalledTimes(1);
  });

  it('늦게 온 옛 응답은 버리고, 도는 중이던 요청은 취소한다', async () => {
    let first: (value: WorkspaceSearchResult) => void = () => {};
    fixture.search.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          first = resolve;
        }),
    );
    show();
    await type('f');
    const id = fixture.search.mock.calls[0]?.[1];
    fixture.search.mockResolvedValue(many(2));
    await type('fo');
    expect(fixture.cancel).toHaveBeenCalledWith(1, id);
    await act(async () => first(many(9)));
    expect(options()).toHaveLength(2);
  });

  it('긴 결과는 가상화하고 PageDown 으로 넘기며 Home·End 는 입력칸에 남긴다', async () => {
    fixture.search.mockResolvedValue(many(2000));
    show();
    await type('foo');
    expect(options().length).toBeLessThan(60);
    for (let step = 0; step < 5; step++) fireEvent.keyDown(query(), { key: 'PageDown' });
    const active = query().getAttribute('aria-activedescendant') ?? '';
    expect(document.getElementById(active)?.getAttribute('aria-posinset')).toBe('51');
    expect(fireEvent.keyDown(query(), { key: 'Home' })).toBe(true);
    expect(fireEvent.keyDown(query(), { key: 'End' })).toBe(true);
    expect(query().getAttribute('aria-activedescendant')).toBe(active);
  });

  it('초안이 바뀌면 다시 찾고 보던 줄을 잇는다. 미리보기를 편집하는 동안에는 멈췄다가 나오면 한 번 찾는다', async () => {
    show();
    await type('foo');
    fireEvent.keyDown(query(), { key: 'ArrowDown' });
    const calls = fixture.search.mock.calls.length;
    const bump = async (stamp: string) => {
      fixture.draftStamp = stamp;
      act(() => useFindWindow.getState().setPanel(1, {}));
      await wait();
    };
    await bump('one');
    expect(fixture.search.mock.calls.length).toBe(calls + 1);
    expect(screen.getByText('preview file-1.ts:2')).toBeTruthy();
    act(() => button(/^preview/).focus());
    await bump('two');
    await bump('three');
    expect(fixture.search.mock.calls.length).toBe(calls + 1);
    act(() => query().focus());
    await wait();
    expect(fixture.search.mock.calls.length).toBe(calls + 2);
  });
});

describe('상태', () => {
  it('빈 검색어는 찾지 않고 안내하며, 지우기 단추로 비운다', async () => {
    show();
    await wait();
    expect(screen.getByText(t.hint)).toBeTruthy();
    expect(fixture.search).not.toHaveBeenCalled();
    await type('foo');
    fireEvent.click(button(t.clear));
    await wait();
    expect(options()).toHaveLength(0);
    expect(screen.getByText(t.hint)).toBeTruthy();
    expect(document.activeElement).toBe(query());
  });

  it('없음: 좁혀 찾았으면 프로젝트 전체에서 찾기를 권한다', async () => {
    fixture.search.mockResolvedValue(result([]));
    show();
    await type('zzz');
    expect(screen.getByText(t.none)).toBeTruthy();
    expect(screen.queryByRole('button', { name: t.searchProject })).toBeNull();
    show({ area: 'directory', directory: 'src' });
    await wait();
    fireEvent.click(button(t.searchProject));
    await wait();
    expect(lastQuery()).toMatchObject({ filter: { scope: '' } });
  });

  it('잘못된 정규식·마스크와 없는 범위는 해당 칸과 문구로 알린다', async () => {
    fixture.search.mockResolvedValue(
      result([], { problem: { kind: 'pattern', message: 'unclosed' } }),
    );
    show({ area: 'directory', directory: 'nope' });
    await type('(');
    expect(query().getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe(t.badPattern('unclosed'));
    fixture.search.mockResolvedValue(result([], { problem: { kind: 'mask', message: 'bad' } }));
    await type('x');
    expect(query().getAttribute('aria-invalid')).toBeNull();
    const mask = screen.getByRole('combobox', { name: t.mask });
    expect(mask.getAttribute('aria-invalid')).toBe('true');
    fixture.search.mockResolvedValue(result([], { problem: { kind: 'scopeMissing' } }));
    await type('xy');
    expect(
      screen.getByRole('combobox', { name: t.directoryPath }).getAttribute('aria-invalid'),
    ).toBe('true');
    expect(screen.getByRole('alert').textContent).toBe(t.scopeMissing);
  });

  it('건너뜀·무시된 곳·취소는 서로 다른 문구다', async () => {
    fixture.search.mockResolvedValue(
      result([hit(0)], { skipped: 2, scopeIgnored: true, cancelled: true }),
    );
    show();
    await type('foo');
    const text = [t.stopped, t.scopeIgnored, t.skipped(2)].join(' ');
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('도는 중에는 취소할 수 있고, 실패하면 사유를 보인다', async () => {
    fixture.search.mockImplementationOnce(() => new Promise(() => {}));
    show();
    await type('f');
    fireEvent.click(button(t.cancel));
    expect(fixture.cancel).toHaveBeenCalledWith(1, fixture.search.mock.calls[0]?.[1]);
    fixture.search.mockRejectedValue(new Error('boom'));
    await type('fo');
    expect(screen.getByRole('alert').textContent).toContain('boom');
  });
});

describe('탭마다 따로', () => {
  it('닫고 다시 열면 검색어·조건·결과가 남는다', async () => {
    show({ area: 'directory', directory: 'src' });
    await type('foo');
    fireEvent.keyDown(query(), { key: 'ArrowDown' });
    fireEvent.keyDown(query(), { key: 'Escape' });
    show();
    expect((query() as HTMLInputElement).value).toBe('foo');
    expect(options()).toHaveLength(3);
    expect(screen.getByText('preview file-1.ts:2')).toBeTruthy();
    await wait();
    expect(screen.getByText('preview file-1.ts:2')).toBeTruthy();
    expect(lastQuery()).toMatchObject({ filter: { scope: 'src' } });
  });

  it('탭을 옮기면 핀이 없는 창은 닫히고, 핀이면 그 탭의 찾기를 보인다', async () => {
    show();
    await type('one');
    act(() => fixture.app.setState({ activeSessionId: 2 }));
    expect(screen.queryByRole('dialog')).toBeNull();
    show({}, 2);
    fireEvent.click(button(t.pin));
    expect((query() as HTMLInputElement).value).toBe('');
    await type('two');
    act(() => fixture.app.setState({ activeSessionId: 1 }));
    expect((query() as HTMLInputElement).value).toBe('one');
    act(() => fixture.app.setState({ activeSessionId: null }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('닫힌 탭의 찾기는 버린다', async () => {
    show();
    await type('one');
    act(() => fixture.app.setState({ activeSessionId: 2, sessions: { 2: { path: '/other' } } }));
    expect(Object.keys(useFindWindow.getState().panels)).toEqual([]);
  });
});

describe('바꾸기', () => {
  it('접어 둔 줄을 펴고, 검색과 같은 조건으로 바꾸기 창을 연다', async () => {
    show({ area: 'directory', directory: 'src' });
    await type('foo');
    fireEvent.click(button(t.wholeWord));
    expect(screen.queryByRole('textbox', { name: S.workspaceSearch.replaceWith })).toBeNull();
    fireEvent.click(button(t.replace));
    const field = screen.getByRole('textbox', { name: S.workspaceSearch.replaceWith });
    fireEvent.change(field, { target: { value: 'bar' } });
    await wait();
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 });
    expect(fixture.replace).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    const { drafts: _drafts, ...same } = lastQuery();
    expect(fixture.replace).toHaveBeenLastCalledWith({ ...same, replacement: 'bar' });
    // 바꾸기 창을 눌러도 찾기 창은 남는다
    fireEvent.pointerDown(screen.getByLabelText('replace'));
    expect(dialog()).toBeTruthy();
  });
});

describe('자리', () => {
  it('머리줄을 끌어 옮기고 손잡이로 크기를 바꾸며, 놓을 때 저장한다. 취소하면 되돌린다', () => {
    show();
    const head = dialog().querySelector('header') as HTMLElement;
    const at = () => dialog().style.transform;
    const before = at();
    fireEvent.pointerDown(head, { button: 0, pointerId: 1, clientX: 300, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 290, clientY: 110 });
    expect(at()).not.toBe(before);
    expect(useFindWindow.getState().frame).toBeNull();
    fireEvent.pointerCancel(window, { pointerId: 1 });
    expect(at()).toBe(before);
    fireEvent.pointerDown(head, { button: 0, pointerId: 1, clientX: 300, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 290, clientY: 110 });
    fireEvent.pointerUp(window, { pointerId: 1 });
    expect(useFindWindow.getState().frame).not.toBeNull();
    const width = dialog().style.width;
    const edge = dialog().querySelector('[data-edge="e"]') as HTMLElement;
    fireEvent.pointerDown(edge, { button: 0, pointerId: 2, clientX: 900, clientY: 300 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 860, clientY: 300 });
    fireEvent.pointerUp(window, { pointerId: 2 });
    expect(dialog().style.width).not.toBe(width);
  });

  it('머리줄 안의 조작 요소를 누르면 끌지 않는다', () => {
    show();
    const before = dialog().style.transform;
    fireEvent.pointerDown(button(t.pin), { button: 0, pointerId: 1, clientX: 300, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 200, clientY: 200 });
    expect(dialog().style.transform).toBe(before);
  });
});
