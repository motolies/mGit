// 찾기 창의 편집 가능한 미리보기: 결과를 훑어도 열린 탭을 건드리지 않고, 고친 것은 공유 문서에 저장되며, 저장하지 못한 초안을
// 잃지 않는다. 문서 저장소·편집 화면은 실제 것을 쓴다.

import { findNext, openSearchPanel, SearchQuery, setSearchQuery } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import {
  createNullClient,
  type FsEditableFile,
  type FsSaveResult,
  type WorkspaceSearchHit,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';
import { defaultShortcut } from '../command-keymap';
import { FindPreview, type FindPreviewActions } from '../features/find/FindPreview';
import { matchRanges, textChange } from '../features/find/preview-editor';
import { FileEditor } from '../features/workspace/FileEditor';
import { handleGlobalKey } from '../global-keys';
import { type EditorFile, fileEditors } from '../store/file-editor-store';
import { type Notice, notifyHub } from '../store/notify';
import { disposeWorkspace, registerWorkspace } from '../store/session-registry';
import { createWorkspaceStore, fileViewDoc, type WorkspaceStore } from '../store/workspace-store';

vi.mock('../components/EditorZoom', () => {
  const metrics = { zoomPercent: 100, fontKey: 0, fontSize: 12, lineHeight: 20, scalePercent: 100 };
  return {
    EditorZoomControls: () => null,
    useEditorMetrics: () => metrics,
    useEditorZoom: () => metrics,
  };
});

const SESSION = 71;
const ROOT = '/workspace';
let workspace: WorkspaceStore;
let notices: Notice[];
let disk: Map<string, { text: string; revision: number }>;
let save: ReturnType<typeof vi.fn<(path: string, text: string) => FsSaveResult | undefined>>;

/** 여러 파일을 든 가짜 디스크 */
function makeClient() {
  return {
    ...createNullClient(),
    fsReadEditableFile: vi.fn(async (_session: number, path: string): Promise<FsEditableFile> => {
      const file = disk.get(path);
      if (!file) return { kind: 'missing' };
      if (file.text.includes('\0')) return { kind: 'binary', size: file.text.length };
      return {
        kind: 'text',
        text: file.text,
        size: file.text.length,
        fileKey: `key-${path}`,
        revision: String(file.revision),
        bom: false,
        lineEnding: 'lf',
      };
    }),
    fsSaveFile: vi.fn(
      async (
        _session: number,
        path: string,
        expected: string,
        text: string,
      ): Promise<FsSaveResult> => {
        const forced = save(path, text);
        if (forced) return forced;
        const file = disk.get(path);
        if (!file || String(file.revision) !== expected) return { kind: 'conflict' };
        file.text = text;
        file.revision += 1;
        return { kind: 'saved', revision: String(file.revision) };
      },
    ),
  };
}
let client: ReturnType<typeof makeClient>;

/** 결과 줄 하나 */
const hit = (
  path: string,
  line: number,
  text: string,
  ...starts: number[]
): WorkspaceSearchHit => ({
  path,
  repo: '',
  line,
  column: (starts[0] ?? 0) + 1,
  text,
  textStart: 0,
  cutEnd: false,
  matches: starts.map((start) => ({ start, end: start + 3 })),
  matchCount: starts.length,
});
const A1 = hit('a.ts', 1, 'foo one foo', 0, 8);
const A3 = hit('a.ts', 3, 'x foo', 2);
const B1 = hit('b.ts', 1, 'foo b', 0);
const HITS = [A1, A3, B1];

const actions = (): FindPreviewActions => ({
  onFocusChange: vi.fn(),
  onEscape: vi.fn(),
  onOpen: vi.fn(),
});
/** 미리보기를 그린다. `show` 로 고른 결과를 바꾼다 */
function mount(first: WorkspaceSearchHit | undefined, act_ = actions()) {
  const ui = (at: WorkspaceSearchHit | undefined, hits = HITS) => (
    <FindPreview
      client={client}
      session={SESSION}
      root={ROOT}
      hits={hits}
      hit={at}
      actions={act_}
    />
  );
  const view = render(ui(first));
  return {
    ...view,
    actions: act_,
    show: (at: WorkspaceSearchHit | undefined, hits?: WorkspaceSearchHit[]) =>
      view.rerender(ui(at, hits)),
  };
}
/** 미리보기의 편집 화면 */
const preview = (): EditorView => {
  const dom = screen.getByTestId('find-preview').querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('미리보기 편집 화면이 없다');
  return view;
};
/** 시간을 흘린다 (읽기 지연·자동 저장) */
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** 미리보기에 글자를 넣는다 */
const type = (at: number, insert: string) =>
  act(() => preview().dispatch({ changes: { from: at, insert }, userEvent: 'input.type' }));
/** 탭을 연다 (워크스페이스에 파일 문서) */
const openTab = (path: string) =>
  act(() =>
    workspace
      .getState()
      .openDoc(fileViewDoc({ path, name: path, repoPath: null, repoName: null }), 'pinned'),
  );
/** 이 세션에 남은 문서의 경로 */
const left = () => fileEditors.documents(SESSION).map((doc) => doc.path);

beforeEach(() => {
  vi.useFakeTimers();
  // jsdom 에는 글자 자리를 재는 것이 없다 (가짜 시계가 편집 화면의 측정까지 돌린다)
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  disk = new Map([
    ['a.ts', { text: 'foo one foo\nbar\nx foo\n', revision: 1 }],
    ['b.ts', { text: 'foo b\n', revision: 1 }],
    ['bin.dat', { text: '\0', revision: 1 }],
  ]);
  save = vi.fn(() => undefined);
  client = makeClient();
  notices = [];
  notifyHub.setHandler((notice) => notices.push(notice));
  workspace = createWorkspaceStore('folder');
  registerWorkspace(SESSION, workspace);
});
afterEach(async () => {
  cleanup();
  await vi.advanceTimersByTimeAsync(3000);
  await fileEditors.discard(SESSION);
  fileEditors.releaseSession(SESSION);
  disposeWorkspace(SESSION);
  notifyHub.setHandler(null);
  vi.useRealTimers();
});

describe('미리보기 계산', () => {
  it('차이는 앞뒤의 같은 부분을 뺀 가운데다', () => {
    expect(textChange('abc', 'abc')).toBeNull();
    expect(textChange('abc', 'abXc')).toEqual({ from: 2, to: 2, insert: 'X' });
    expect(textChange('aaa', 'aa')).toEqual({ from: 2, to: 3, insert: '' });
    expect(textChange('', 'x')).toEqual({ from: 0, to: 0, insert: 'x' });
  });

  it('결과의 일치를 원문 범위로 바꾸고, 짧아진 원문 밖의 것은 뺀다', async () => {
    mount(A1);
    await wait(0);
    const { doc } = preview().state;
    expect(matchRanges(doc, [A1, A3])).toEqual([
      { from: 0, to: 3 },
      { from: 8, to: 11 },
      { from: 18, to: 21 },
    ]);
    expect(matchRanges(doc, [hit('a.ts', 99, '', 0), hit('a.ts', 2, 'bar foo', 4)])).toEqual([]);
    expect(matchRanges(doc, [{ ...A3, textStart: 2, matches: [{ start: 0, end: 3 }] }])).toEqual([
      { from: 18, to: 21 },
    ]);
  });
});

describe('결과 훑기', () => {
  it('고른 결과의 파일과 일치를 보이고, 같은 파일의 다른 줄은 다시 읽지 않는다', async () => {
    const view = mount(A1);
    await wait(0);
    expect(preview().state.doc.toString()).toContain('foo one foo');
    expect(preview().dom.querySelectorAll('.cm-find-match')).toHaveLength(3);
    expect(preview().dom.querySelectorAll('.cm-find-match-current')).toHaveLength(1);
    expect([preview().state.selection.main.from, preview().state.selection.main.to]).toEqual([
      0, 3,
    ]);
    view.show(A3);
    expect(preview().state.selection.main.from).toBe(18);
    expect(client.fsReadEditableFile).toHaveBeenCalledTimes(1);
  });

  it('빠르게 옮기면 멈춘 결과의 파일만 읽고, 새 파일이 올 때까지 앞 파일을 보인다', async () => {
    const view = mount(A1);
    await wait(0);
    view.show(B1);
    await wait(50);
    view.show(A3);
    view.show(B1);
    expect(preview().state.doc.toString()).toContain('foo one foo');
    await wait(100);
    expect(preview().state.doc.toString()).toBe('foo b\n');
    expect(client.fsReadEditableFile).toHaveBeenCalledTimes(2);
    expect(left()).toEqual(['b.ts']);
  });

  it('탭을 만들지 않고, 창을 닫으면 남는 문서가 없다', async () => {
    const view = mount(A1);
    await wait(0);
    view.show(B1);
    await wait(100);
    expect(workspace.getState().docs.filter((doc) => doc.kind === 'file')).toEqual([]);
    view.unmount();
    await wait(0);
    expect(left()).toEqual([]);
    expect(save).not.toHaveBeenCalled();
  });

  it('같은 파일을 연 탭의 커서·스크롤·강조를 건드리지 않는다', async () => {
    const doc = (await fileEditors.open(client, SESSION, 'a.ts')) as EditorFile;
    openTab('a.ts');
    render(<FileEditor doc={doc} source={{ client, session: SESSION, path: 'a.ts' }} />);
    const dom = screen.getByTestId('file-editor').querySelector<HTMLElement>('.cm-editor');
    const tab = dom ? EditorView.findFromDOM(dom) : null;
    if (!tab) throw new Error('탭 편집 화면이 없다');
    act(() => tab.dispatch({ selection: { anchor: 14 } }));
    doc.scrollTop = 123;
    const view = mount(A1);
    await wait(0);
    view.show(A3);
    expect(tab.state.selection.main.head).toBe(14);
    expect(doc.state.selection.main.head).toBe(14);
    expect(doc.scrollTop).toBe(123);
    expect(tab.dom.querySelectorAll('.cm-find-match')).toHaveLength(0);
    // 미리보기가 놓아도 탭의 문서는 남는다
    view.unmount();
    await wait(0);
    expect(left()).toEqual(['a.ts']);
  });

  it('텍스트가 아닌 파일과 없는 파일은 안내를 보인다', async () => {
    const view = mount(hit('bin.dat', 1, '', 0));
    await wait(0);
    expect(screen.queryByTestId('find-preview')).toBeNull();
    expect(screen.getByText(S.fileView.binary('1 B'))).toBeTruthy();
    view.show(hit('gone.ts', 1, '', 0));
    await wait(100);
    expect(screen.getByText(S.fileView.missing)).toBeTruthy();
    view.show(undefined);
    expect(screen.getByText(S.find.previewEmpty)).toBeTruthy();
  });
});

describe('편집', () => {
  it('고친 글은 1초 뒤 저장된다. 강조는 편집에 맞춰 옮긴다', async () => {
    mount(A1);
    await wait(0);
    type(0, 'zz ');
    const [draft] = fileEditors.documents(SESSION);
    expect(draft?.dirty).toBe(true);
    expect(screen.getByText(S.fileEditor.pending)).toBeTruthy();
    const marks = [...preview().dom.querySelectorAll('.cm-find-match')].map((m) => m.textContent);
    expect(marks).toEqual(['foo', 'foo', 'foo']);
    await wait(1000);
    expect(disk.get('a.ts')?.text).toBe('zz foo one foo\nbar\nx foo\n');
    expect(screen.getByText(S.fileEditor.saved)).toBeTruthy();
  });

  it('열린 탭과 서로의 편집을 바로 보고, 실행 취소 기록은 하나다', async () => {
    const doc = (await fileEditors.open(client, SESSION, 'a.ts')) as EditorFile;
    openTab('a.ts');
    mount(A1);
    await wait(0);
    type(0, 'P');
    expect(doc.state.doc.toString().startsWith('Pfoo')).toBe(true);
    // 다른 화면(탭)의 편집: 미리보기의 커서가 함께 옮겨진다
    act(() => preview().dispatch({ selection: { anchor: 20 } }));
    act(() =>
      fileEditors.update(doc, doc.state.update({ changes: { from: 0, insert: 'TAB ' } }).state),
    );
    expect(preview().state.doc.toString().startsWith('TAB Pfoo')).toBe(true);
    expect(preview().state.selection.main.head).toBe(24);
    // 미리보기의 ⌘Z 는 공유 기록을 되돌린다 (jsdom 의 Mod 는 Ctrl)
    await wait(1100);
    fireEvent.keyDown(preview().contentDOM, { key: 'z', ctrlKey: true });
    expect(doc.state.doc.toString()).toBe(preview().state.doc.toString());
    expect(doc.state.doc.toString().startsWith('TAB ')).toBe(false);
    fireEvent.keyDown(preview().contentDOM, { key: 'z', ctrlKey: true });
    expect(doc.state.doc.toString()).toBe('foo one foo\nbar\nx foo\n');
    expect(preview().state.doc.toString()).toBe('foo one foo\nbar\nx foo\n');
  });

  it('디스크에서 다시 읽은 원문도 차이만 들어온다', async () => {
    mount(A1);
    await wait(0);
    const [doc] = fileEditors.documents(SESSION);
    if (!doc) throw new Error('문서가 없다');
    disk.set('a.ts', { text: 'foo one foo\nbar\nx foo\nnew\n', revision: 2 });
    await act(() => fileEditors.refresh(doc));
    expect(preview().state.doc.toString()).toBe('foo one foo\nbar\nx foo\nnew\n');
    type(0, 'Q');
    expect(doc.state.doc.toString().startsWith('Qfoo')).toBe(true);
  });

  it('구조 변경으로 잠긴 동안에는 입력을 받지 않는다', async () => {
    mount(A1);
    await wait(0);
    const [doc] = fileEditors.documents(SESSION);
    if (!doc) throw new Error('문서가 없다');
    act(() => fileEditors.lockMutation([doc], true));
    expect(preview().state.readOnly).toBe(true);
    type(0, 'X');
    expect(preview().state.doc.toString()).toBe('foo one foo\nbar\nx foo\n');
    act(() => fileEditors.lockMutation([doc], false));
    expect(preview().state.readOnly).toBe(false);
  });

  it('한글 조합 중에는 저장을 미룬다', async () => {
    mount(A1);
    await wait(0);
    fireEvent.compositionStart(preview().contentDOM);
    type(0, '가');
    await wait(3000);
    expect(save).not.toHaveBeenCalled();
    fireEvent.compositionEnd(preview().contentDOM);
    await wait(1000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('⌘S 저장, ⌘↵ 커서 위치로 열기, Esc 는 검색칸으로', async () => {
    const { actions: act_ } = mount(A1);
    await wait(0);
    type(0, 'S');
    fireEvent.keyDown(preview().contentDOM, { key: 's', ctrlKey: true });
    await wait(0);
    expect(save).toHaveBeenCalledTimes(1);
    act(() => preview().dispatch({ selection: { anchor: 15 } }));
    fireEvent.keyDown(preview().contentDOM, { key: 'Enter', ctrlKey: true });
    expect(act_.onOpen).toHaveBeenCalledWith(2, 3, true);
    fireEvent.keyDown(preview().contentDOM, { key: 'Escape' });
    expect(act_.onEscape).toHaveBeenCalledTimes(1);
  });

  it('안에서 ⌘F 로 찾은 현재 항목은 세로 가운데로 옮기고 채운 색으로 구분한다', async () => {
    mount(A1);
    await wait(0);
    const view = preview();
    act(() => {
      openSearchPanel(view);
      view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: 'foo' })) });
    });
    const dispatch = vi.spyOn(view, 'dispatch');
    act(() => {
      findNext(view);
    });
    const center = EditorView.scrollIntoView(view.state.selection.main, { y: 'center' });
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
      effects: expect.arrayContaining([center]),
    });
    expect(
      [...view.dom.querySelectorAll('.cm-searchMatch')].filter(
        (el) => getComputedStyle(el).backgroundColor === 'var(--accent-fill)',
      ),
    ).toHaveLength(1);
  });

  it('편집하는 동안(포커스가 안에 있으면) 다시 찾은 결과가 와도 커서를 옮기지 않는다', async () => {
    const view = mount(A1);
    await wait(0);
    act(() => preview().focus());
    expect(view.actions.onFocusChange).toHaveBeenLastCalledWith(true);
    act(() => preview().dispatch({ selection: { anchor: 5 } }));
    view.show({ ...A1 }, [{ ...A1 }, { ...A3 }]);
    expect(preview().state.selection.main.head).toBe(5);
  });
});

describe('초안을 잃지 않는다', () => {
  it('다른 결과로 옮기면 저장을 마치고 놓는다', async () => {
    const view = mount(A1);
    await wait(0);
    type(0, 'N');
    view.show(B1);
    await wait(100);
    expect(disk.get('a.ts')?.text.startsWith('Nfoo')).toBe(true);
    expect(left()).toEqual(['b.ts']);
    expect(notices).toEqual([]);
  });

  it('창을 닫아도 저장을 마치고 놓는다', async () => {
    const view = mount(A1);
    await wait(0);
    type(0, 'C');
    view.unmount();
    await wait(0);
    expect(disk.get('a.ts')?.text.startsWith('Cfoo')).toBe(true);
    expect(left()).toEqual([]);
  });

  it.each([
    ['저장 실패', { kind: 'failed', message: 'disk full' } as const],
    ['충돌', { kind: 'conflict' } as const],
  ])('%s 이면 놓지 않고 그 파일을 고정 탭으로 남기고 알린다', async (_name, result) => {
    const view = mount(A1);
    await wait(0);
    type(0, 'K');
    save.mockReturnValue(result);
    view.show(B1);
    await wait(100);
    const doc = fileEditors.get(SESSION, 'a.ts');
    expect(doc?.state.doc.toString().startsWith('Kfoo')).toBe(true);
    expect(doc?.sources.size).toBe(1);
    expect(workspace.getState().docs).toContainEqual(
      expect.objectContaining({ id: 'file:a.ts', pinned: true }),
    );
    expect(notices.map((notice) => notice.title)).toEqual([S.find.kept]);
    // 탭으로 남은 초안은 다시 저장할 수 있다
    if (result.kind === 'failed' && doc) {
      save.mockReturnValue(undefined);
      await act(() => fileEditors.save(doc));
      expect(disk.get('a.ts')?.text.startsWith('Kfoo')).toBe(true);
    }
  });

  it('조합 중에 창을 닫아도 조합을 끝내고 저장한다', async () => {
    const view = mount(A1);
    await wait(0);
    fireEvent.compositionStart(preview().contentDOM);
    type(0, '나');
    view.unmount();
    await wait(1000);
    expect(disk.get('a.ts')?.text.startsWith('나foo')).toBe(true);
  });

  it('보는 동안 그 파일의 탭을 닫아도 이어서 저장된다', async () => {
    openTab('a.ts');
    const view = mount(A1);
    await wait(0);
    await act(async () => {
      await workspace.getState().closeDoc('file:a.ts');
    });
    expect(workspace.getState().docs.some((doc) => doc.id === 'file:a.ts')).toBe(false);
    type(0, 'T');
    await wait(1000);
    expect(disk.get('a.ts')?.text.startsWith('Tfoo')).toBe(true);
    view.unmount();
    await wait(0);
    expect(left()).toEqual([]);
  });

  it('보는 동안 탭이 열리면 미리보기가 놓아도 탭의 문서로 남고, 그 탭을 닫으면 놓는다', async () => {
    const view = mount(A1);
    await wait(0);
    openTab('a.ts');
    view.unmount();
    await wait(0);
    expect(left()).toEqual(['a.ts']);
    await act(async () => {
      await workspace.getState().closeDoc('file:a.ts');
    });
    expect(left()).toEqual([]);
  });

  it('이름이 바뀐 파일은 지금 별칭으로 저장하고 놓는다', async () => {
    const view = mount(A1);
    await wait(0);
    const [doc] = fileEditors.documents(SESSION);
    if (!doc) throw new Error('문서가 없다');
    disk.set('moved.ts', { text: 'foo one foo\nbar\nx foo\n', revision: 1 });
    act(() => fileEditors.renameSources(SESSION, (path) => (path === 'a.ts' ? 'moved.ts' : null)));
    type(0, 'M');
    view.unmount();
    await wait(0);
    expect(disk.get('moved.ts')?.text.startsWith('Mfoo')).toBe(true);
    expect(left()).toEqual([]);
  });

  it('같은 파일을 훅 없이 다시 열어도 탭의 훅을 지킨다 (검색 결과로 열기)', async () => {
    const onSaved = vi.fn();
    const doc = (await fileEditors.open(client, SESSION, 'a.ts', { onSaved })) as EditorFile;
    await fileEditors.open(client, SESSION, 'a.ts');
    fileEditors.update(doc, doc.state.update({ changes: { from: 0, insert: 'H' } }).state);
    await fileEditors.save(doc);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });
});

describe('미리보기의 ⌘⇧K', () => {
  it('줄을 지우지 않고 Push 도 하지 않는다', async () => {
    const { container } = mount(A1);
    await wait(0);
    // 찾기 창 안이다
    container.dataset.findWindow = '';
    const push: Action = {
      id: 'sync.push',
      title: 'push',
      group: 'sync',
      shortcut: defaultShortcut('sync.push'),
      input: 'writing',
      enabled: true,
      run: vi.fn(),
    };
    /** 전역 처리기 바로 앞에서 본 키: 편집 화면이 처리했는지 */
    const handled = vi.fn();
    const onKey = (event: KeyboardEvent) => {
      handled(event.defaultPrevented);
      handleGlobalKey(event, {
        actions: [push],
        openPalette: vi.fn(),
        searchOpen: false,
        closeSearch: vi.fn(),
        activeDoc: null,
        closeActiveDoc: vi.fn(),
      });
    };
    window.addEventListener('keydown', onKey);
    try {
      const before = preview().state.doc.toString();
      // jsdom 은 macOS 가 아니므로 CodeMirror 의 Mod 와 앱의 mod 가 모두 Ctrl 이다
      fireEvent.keyDown(preview().contentDOM, {
        key: 'K',
        code: 'KeyK',
        keyCode: 75,
        ctrlKey: true,
        shiftKey: true,
      });
      expect(handled.mock.calls).toEqual([[false]]);
      expect(push.run).not.toHaveBeenCalled();
      expect(preview().state.doc.toString()).toBe(before);
      await wait(1000);
      expect(save).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', onKey);
    }
  });
});
