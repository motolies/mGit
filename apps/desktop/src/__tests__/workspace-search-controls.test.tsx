import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileListCache } from '../features/search/file-list';
import { type SearchMode, useSearchPanel } from '../features/search/search-state';
import { PREF_QUICK_OPEN } from '../features/search/use-dialog-width';
import { WorkspaceSearch } from '../features/search/WorkspaceSearch';
import { readPref, removePref, writePref } from '../store/prefs';
import { recentFilesKey, recordRecentFile } from '../store/recent-files';
import { installDialogStub, removeDialogStub } from './dialog-stub';

const fixture = vi.hoisted(() => ({
  search: vi.fn(),
  files: vi.fn(),
  cancel: vi.fn(async () => {}),
  open: vi.fn(async (): Promise<{ kind: string }> => ({ kind: 'binary' })),
  doc: vi.fn(),
  /** 폴더 스토어의 파일 트리 epoch (빠른 열기 목록 표지) */
  epoch: 0,
}));
vi.mock('../store', () => {
  const sessions = { 1: { path: '/workspace' } };
  const state = {
    activeSessionId: 1,
    sessions,
    client: {
      workspaceSearch: fixture.search,
      workspaceSearchCancel: fixture.cancel,
      workspaceFiles: fixture.files,
    },
  };
  const repos: unknown[] = [];
  const summaries: unknown[] = [];
  const folder = {
    getState: () => ({
      repos,
      summaries,
      fileTree: { getState: () => ({ epoch: fixture.epoch }) },
    }),
  };
  return {
    useAppStore: (selector: (state: unknown) => unknown) => selector(state),
    getFolderStore: () => folder,
    useFolder: (selector: (state: unknown) => unknown) => selector(folder.getState()),
    getSessionStore: () => undefined,
    getWorkspaceStore: () => ({ getState: () => ({ openDoc: fixture.doc }) }),
  };
});
vi.mock('../store/editor-drafts', () => ({ editorDrafts: () => [], editorDraftStamp: () => '' }));
vi.mock('../store/file-editor-store', () => ({
  fileEditors: {
    subscribe: () => () => {},
    getVersion: () => 0,
    open: fixture.open,
    reveal: vi.fn(),
  },
}));
/** 빠른 열기 파일 목록 응답 */
const fileList = (files: string[]) => ({
  files,
  repos: [''],
  skipped: 0,
  truncated: false,
  cancelled: false,
});
const input = () => screen.getByRole('combobox', { name: S.workspaceSearch.query });
const scroll = vi.fn();
let oldOffset: PropertyDescriptor | undefined;
let oldScroll: PropertyDescriptor | undefined;
let oldHeight: PropertyDescriptor | undefined;

beforeEach(() => {
  installDialogStub();
  oldOffset = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  oldHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get: () => 200000,
  });
  oldScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 340,
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scroll });
  fixture.search.mockReset();
  fixture.files.mockReset().mockResolvedValue(fileList(['file-0.ts', 'file-1.ts', 'file-2.ts']));
  fixture.open.mockReset().mockResolvedValue({ kind: 'binary' });
  fixture.epoch = 0;
  fileListCache.clear();
  writePref(recentFilesKey('/workspace'), []);
  removePref(PREF_QUICK_OPEN);
  useSearchPanel.setState({ mode: null, focusVersion: 0 });
});
afterEach(() => {
  cleanup();
  removeDialogStub();
  if (oldOffset) Object.defineProperty(HTMLElement.prototype, 'clientHeight', oldOffset);
  if (oldScroll) Object.defineProperty(HTMLElement.prototype, 'scrollTo', oldScroll);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  if (oldHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', oldHeight);
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollHeight');
  vi.clearAllMocks();
});
/** 검색창 열기를 실제 호출자 포커스와 함께 재현한다. */
function show(mode: SearchMode = 'files') {
  render(
    <>
      <button type="button">origin</button>
      <WorkspaceSearch />
    </>,
  );
  screen.getByText('origin').focus();
  act(() => useSearchPanel.getState().open(mode));
}

describe('검색 결과 키보드와 포커스', () => {
  it('한글 조합·Safari229 Enter는 파일을 열지 않고 일반 Enter만 연다', async () => {
    show();
    await waitFor(() => expect(input().getAttribute('aria-activedescendant')).toBeTruthy());
    fireEvent.compositionStart(input());
    fireEvent.keyDown(input(), { key: 'Enter' });
    fireEvent.compositionEnd(input());
    fireEvent.keyDown(input(), { key: 'Enter', keyCode: 229 });
    expect(fixture.open).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: 'Enter' });
    await waitFor(() =>
      expect(fixture.open).toHaveBeenCalledWith(expect.anything(), 1, 'file-0.ts'),
    );
  });

  it('빈 결과에서 아래 화살표를 눌러도 이후 첫 결과를 Enter로 열 수 있다', async () => {
    fixture.files.mockResolvedValue(fileList(['other.ts', 'file-0.ts']));
    show();
    await waitFor(() => expect(input().getAttribute('aria-activedescendant')).toBeTruthy());
    fireEvent.change(input(), { target: { value: 'zzz' } });
    await waitFor(() => expect(input().getAttribute('aria-activedescendant')).toBeNull());
    fireEvent.keyDown(input(), { key: 'ArrowDown' });
    fireEvent.change(input(), { target: { value: 'file' } });
    await waitFor(() => expect(input().getAttribute('aria-activedescendant')).toBeTruthy());
    fireEvent.keyDown(input(), { key: 'Enter' });
    await waitFor(() =>
      expect(fixture.open).toHaveBeenCalledWith(expect.anything(), 1, 'file-0.ts'),
    );
    expect(fixture.files).toHaveBeenCalledTimes(1);
    expect(fixture.search).not.toHaveBeenCalled();
  });

  it('퍼지 일치 글자를 강조하고 점수 순으로 보이며, 결과 수는 맞은 전체 파일 수다', async () => {
    fixture.files.mockResolvedValue(
      fileList(['docs/reference.md', 'src/FileEditor.tsx', 'src/fe.ts', 'zzz.md']),
    );
    show();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(4));
    fireEvent.change(input(), { target: { value: 'fe' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
    const options = screen.getAllByRole('option');
    expect(options.map((option) => option.getAttribute('title'))).toEqual([
      'src/fe.ts:1:1',
      'src/FileEditor.tsx:1:1',
      'docs/reference.md:1:1',
    ]);
    expect([...(options[1]?.querySelectorAll('mark') ?? [])].map((m) => m.textContent)).toEqual([
      'F',
      'E',
    ]);
    expect(screen.getByRole('status').textContent).toContain(S.workspaceSearch.results(3));
  });

  it('목록은 한 번만 받아 입력·다시 열기에 그대로 쓰고, 표지가 바뀐 뒤 열 때만 다시 받는다', async () => {
    show();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
    for (const value of ['f', 'fi', 'file-1']) fireEvent.change(input(), { target: { value } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    act(() => useSearchPanel.getState().close());
    act(() => useSearchPanel.getState().open('files'));
    act(() => useSearchPanel.getState().open('files'));
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
    expect(fixture.files).toHaveBeenCalledTimes(1);
    // 파일 트리를 다시 읽으면(창 포커스·새로고침·파일 작업 등) epoch 가 오른다
    fixture.files.mockResolvedValue(fileList(['file-0.ts', 'new.ts']));
    fixture.epoch = 1;
    act(() => useSearchPanel.getState().close());
    act(() => useSearchPanel.getState().open('files'));
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    expect(fixture.files).toHaveBeenCalledTimes(2);
  });

  it('최근 파일(저장한 배열)이 빈 검색어 맨 앞에 온다', async () => {
    recordRecentFile('/workspace', 'file-1.ts');
    recordRecentFile('/workspace', 'file-2.ts');
    show();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
    expect(screen.getAllByRole('option').map((option) => option.getAttribute('title'))).toEqual([
      'file-2.ts:1:1',
      'file-1.ts:1:1',
      'file-0.ts:1:1',
    ]);
  });

  it('최근 파일 창(⌘E)은 아직 있는 최근 파일만 최근 순서로 보이고, 검색어로 거르며 Enter 로 연다', async () => {
    recordRecentFile('/workspace', 'gone.ts');
    recordRecentFile('/workspace', 'file-0.ts');
    recordRecentFile('/workspace', 'file-2.ts');
    show('recent');
    expect(screen.getByText(S.workspaceSearch.recentFiles)).toBeTruthy();
    await waitFor(() =>
      expect(screen.getAllByRole('option').map((option) => option.getAttribute('title'))).toEqual([
        'file-2.ts:1:1',
        'file-0.ts:1:1',
      ]),
    );
    fireEvent.change(input(), { target: { value: 'f0' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    fireEvent.keyDown(input(), { key: 'Enter' });
    await waitFor(() =>
      expect(fixture.open).toHaveBeenCalledWith(expect.anything(), 1, 'file-0.ts'),
    );
    expect(fixture.doc).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'file-0.ts' }),
      'pinned',
    );
  });

  it('낡은 목록에서 고른 파일이 사라졌으면 그 탭은 열고 다음에 열 때 목록을 다시 받는다', async () => {
    fixture.open.mockResolvedValue({ kind: 'missing' });
    show();
    await waitFor(() => expect(input().getAttribute('aria-activedescendant')).toBeTruthy());
    fireEvent.keyDown(input(), { key: 'Enter' });
    await waitFor(() => expect(fixture.doc).toHaveBeenCalledTimes(1));
    act(() => useSearchPanel.getState().open('files'));
    await waitFor(() => expect(fixture.files).toHaveBeenCalledTimes(2));
  });

  it('긴 결과는 가상화하고 PageDown 선택을 스크롤하며 Home·End는 입력칸에 남긴다', async () => {
    fixture.files.mockResolvedValue(
      fileList(Array.from({ length: 2000 }, (_, i) => `file-${i}.ts`)),
    );
    show();
    await waitFor(() => expect(input().getAttribute('aria-activedescendant')).toBeTruthy());
    expect(screen.getAllByRole('option').length).toBeLessThan(50);
    expect(screen.getAllByRole('option').every((el) => el.tabIndex === -1)).toBe(true);
    for (let step = 0; step < 5; step++) fireEvent.keyDown(input(), { key: 'PageDown' });
    const active = input().getAttribute('aria-activedescendant');
    expect(document.getElementById(active ?? '')?.getAttribute('aria-posinset')).toBe('51');
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ top: expect.any(Number) }));
    expect(fireEvent.keyDown(input(), { key: 'Home' })).toBe(true);
    expect(fireEvent.keyDown(input(), { key: 'End' })).toBe(true);
    expect(input().getAttribute('aria-activedescendant')).toBe(active);
  });

  it('긴 결과를 내려 보다 닫고 짧은 최근 파일을 열면 첫 줄부터 모두 그린다', async () => {
    const names = Array.from({ length: 2000 }, (_, i) => `file-${i}.ts`);
    fixture.files.mockResolvedValue(fileList(names));
    show();
    await waitFor(() => expect(input().getAttribute('aria-activedescendant')).toBeTruthy());
    const list = screen.getByRole('listbox');
    list.scrollTop = 2000;
    fireEvent.scroll(list);
    await waitFor(() =>
      expect(screen.getAllByRole('option').at(-1)?.getAttribute('aria-posinset')).not.toBe('16'),
    );
    act(() => useSearchPanel.getState().close());
    for (const name of names.slice(0, 9)) recordRecentFile('/workspace', name);
    act(() => useSearchPanel.getState().open('recent'));
    // 9줄(306px)은 본문(340px)에 다 들어와 스크롤할 것이 없다
    await waitFor(() => expect(screen.getAllByRole('option').length).toBeGreaterThan(1));
    expect(screen.getAllByRole('option').map((option) => option.getAttribute('title'))).toEqual(
      names
        .slice(0, 9)
        .reverse()
        .map((name) => `${name}:1:1`),
    );
  });

  it('같은 명령은 입력칸으로 돌아가고 닫으면 원래 영역으로 복귀한다', async () => {
    show();
    const origin = screen.getByText('origin');
    origin.focus();
    act(() => useSearchPanel.getState().open('files'));
    expect(document.activeElement).toBe(input());
    act(() => useSearchPanel.getState().close());
    await waitFor(() => expect(document.activeElement).toBe(origin));
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('결과 줄과 창 너비', () => {
  const dialog = () => document.querySelector('dialog') as HTMLDialogElement;
  const edge = (side: 'w' | 'e') => dialog().querySelector(`[data-edge="${side}"]`) as HTMLElement;
  /** 저장한 너비 (없으면 undefined) */
  const savedWidth = () => readPref<{ width?: number }>(PREF_QUICK_OPEN, {}).width;
  /** 조각 안의 강조 글자 */
  const marks = (el: Element | undefined) =>
    [...(el?.querySelectorAll('mark') ?? [])].map((m) => m.textContent);

  it('폴더와 파일 이름을 따로 그리고 맞은 글자는 그 조각 안에서 강조하며, 줄의 글자는 경로와 저장소 이름이다', async () => {
    const path = 'src/feature/Editor.tsx';
    fixture.files.mockResolvedValue(fileList([path, 'README.md']));
    show();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(2));
    fireEvent.change(input(), { target: { value: 'src edit' } });
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(1));
    const row = screen.getAllByRole('option')[0];
    // 줄은 경로 칸과 저장소 이름이고, 경로 칸 안에 폴더와 파일 이름이 있다 (줄어드는 것은 폴더뿐이다)
    const [pathBox, repo] = [...(row?.children ?? [])];
    expect(row?.children).toHaveLength(2);
    const [dir, name] = [...(pathBox?.children ?? [])];
    expect(pathBox?.children).toHaveLength(2);
    // 폴더는 끝의 / 까지이고 <bdi> 로 감싸 rtl 줄임에서도 글자 순서를 지킨다
    expect(dir?.firstElementChild?.tagName).toBe('BDI');
    expect(dir?.textContent).toBe('src/feature/');
    expect(marks(dir)).toEqual(['src']);
    expect(name?.textContent).toBe('Editor.tsx');
    expect(marks(name)).toEqual(['Edit']);
    // 저장소 이름은 잘릴 수 있으므로 전체를 title 로 준다 (루트 저장소는 폴더 이름)
    expect(repo?.tagName).toBe('SMALL');
    expect(repo?.getAttribute('title')).toBe('workspace');
    expect(row?.textContent).toBe(`${path}workspace`);
    expect(row?.getAttribute('title')).toBe(`${path}:1:1`);
    // 루트의 파일은 폴더 조각을 그리지 않는다
    fireEvent.change(input(), { target: { value: 'readme' } });
    await waitFor(() =>
      expect(screen.getAllByRole('option')[0]?.getAttribute('title')).toBe('README.md:1:1'),
    );
    const root = screen.getAllByRole('option')[0];
    expect(root?.children[0]?.children).toHaveLength(1);
    expect(root?.textContent).toBe('README.mdworkspace');
    expect(marks(root?.children[0]?.children[0])).toEqual(['README']);
  });

  it('가장자리를 끌면 너비가 끈 거리의 두 배로 바뀌고 놓을 때만 저장하며, 다시 열어도 그 너비이고 더블클릭하면 기본으로 돌아간다', async () => {
    show();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
    expect(
      screen
        .getAllByRole('separator', { name: S.workspaceSearch.resizeWidth })
        .map((el) => el.getAttribute('data-edge')),
    ).toEqual(['w', 'e']);
    expect(dialog().style.width).toBe('');
    // jsdom 은 배치하지 않으므로 기본 너비를 잰 값을 정해 둔다
    dialog().getBoundingClientRect = () => ({ width: 800 }) as DOMRect;
    // 손잡이를 눌러도 입력칸의 포커스는 그대로다 (기본 동작을 막는다)
    expect(fireEvent.pointerDown(edge('e'), { button: 0, pointerId: 1, clientX: 900 })).toBe(false);
    expect(document.activeElement).toBe(input());
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 850 });
    expect(dialog().style.width).toBe('700px');
    expect(savedWidth()).toBeUndefined();
    fireEvent.pointerUp(window, { pointerId: 1 });
    expect(savedWidth()).toBe(700);
    // 왼쪽 손잡이를 안쪽(오른쪽)으로 끌면 좁아지고, 취소하면 되돌리며 저장하지 않는다
    fireEvent.pointerDown(edge('w'), { button: 0, pointerId: 2, clientX: 100 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 150 });
    expect(dialog().style.width).toBe('600px');
    fireEvent.pointerCancel(window, { pointerId: 2 });
    expect(dialog().style.width).toBe('700px');
    expect(savedWidth()).toBe(700);
    // 오른쪽 단추로는 끌지 않는다
    fireEvent.pointerDown(edge('e'), { button: 2, pointerId: 3, clientX: 900 });
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 1000 });
    expect(dialog().style.width).toBe('700px');
    fireEvent.pointerUp(window, { pointerId: 3 });
    // 최소 480px, 최대 화면 너비(jsdom 1024px)의 90%
    fireEvent.pointerDown(edge('w'), { button: 0, pointerId: 4, clientX: 100 });
    fireEvent.pointerMove(window, { pointerId: 4, clientX: 400 });
    expect(dialog().style.width).toBe('480px');
    fireEvent.pointerMove(window, { pointerId: 4, clientX: -400 });
    expect(dialog().style.width).toBe(`${Math.floor(window.innerWidth * 0.9)}px`);
    fireEvent.pointerCancel(window, { pointerId: 4 });
    // 닫았다 다시 열어도, 새로 그려도 저장한 너비다
    act(() => useSearchPanel.getState().close());
    act(() => useSearchPanel.getState().open('files'));
    expect(dialog().style.width).toBe('700px');
    cleanup();
    show();
    await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
    expect(dialog().style.width).toBe('700px');
    // 더블클릭하면 저장한 너비를 지우고 기본 너비(CSS)로 돌아간다
    fireEvent.doubleClick(edge('e'));
    expect(dialog().style.width).toBe('');
    expect(savedWidth()).toBeUndefined();
  });

  it('저장한 너비가 화면보다 크면 화면에 맞춰 그리고, 화면 크기가 바뀌면 다시 맞춘다. 모양이 다른 값은 기본 너비다', async () => {
    const old = Object.getOwnPropertyDescriptor(window, 'innerWidth');
    const setViewport = (width: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      fireEvent(window, new Event('resize'));
    };
    try {
      writePref(PREF_QUICK_OPEN, { width: 5000 });
      show();
      await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
      expect(dialog().style.width).toBe(`${Math.floor(window.innerWidth * 0.9)}px`);
      act(() => setViewport(800));
      expect(dialog().style.width).toBe('720px');
      act(() => setViewport(2000));
      expect(dialog().style.width).toBe('1800px');
      // 저장한 값은 그대로다 (화면이 다시 커지면 원래 너비로)
      expect(savedWidth()).toBe(5000);
      cleanup();
      writePref(PREF_QUICK_OPEN, { width: 'wide' });
      show();
      await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(3));
      expect(dialog().style.width).toBe('');
    } finally {
      if (old) Object.defineProperty(window, 'innerWidth', old);
      else Reflect.deleteProperty(window, 'innerWidth');
    }
  });
});
