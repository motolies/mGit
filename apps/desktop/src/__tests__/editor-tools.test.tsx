import { undo } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { createNullClient, type FsEditableFile } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  annotationExtension,
  blameLabel,
  changedLines,
  setGitBase,
} from '../features/workspace/editor/annotations';
import { formatText } from '../features/workspace/editor/formatter';
import { formatterParser } from '../features/workspace/editor/formatter-language';
import { FileEditor } from '../features/workspace/FileEditor';
import {
  BLAME_WIDTH,
  getEditorPreferences,
  normalizeEditorPreferences,
  setBlameWidth,
  setEditorPreferences,
} from '../store/editor-preferences';
import { type EditorFile, fileEditors, fileText } from '../store/file-editor-store';

vi.mock('../features/workspace/editor/formatter', () => ({ formatText: vi.fn() }));
let session = 9000;
beforeEach(() => {
  session++;
  vi.useFakeTimers();
  setEditorPreferences({
    printWidth: 200,
    currentBlame: true,
    allBlame: false,
    changeMarkers: true,
    formatOnSave: false,
    blameWidth: BLAME_WIDTH.fallback,
  });
  vi.mocked(formatText).mockReset();
});
afterEach(async () => {
  cleanup();
  await fileEditors.discard(session);
  fileEditors.releaseSession(session);
  vi.useRealTimers();
});
/** 줄마다 작성자가 다른 blame 두 줄 (`first`·`second`) */
function blameLines() {
  return ['first', 'second'].map((text, i) => ({
    oid: String(i + 1).repeat(40),
    origLine: i + 1,
    line: i + 1,
    author: i === 0 ? 'Kim' : 'Lee',
    authorMail: '',
    authorTime: 123,
    summary: text,
    boundary: false,
    text,
  }));
}
/** 주석 확장만 붙인 편집기를 만든다. 현재 줄·전체 줄 이력과 변경 표시를 모두 켠다 */
function annotatedView(data: Partial<Parameters<typeof annotationExtension>[0]> = {}) {
  const host = document.createElement('div');
  document.body.append(host);
  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: 'first\nsecond',
      extensions: [
        annotationExtension(
          {
            lines: blameLines(),
            head: 'first\nsecond',
            current: true,
            all: true,
            changes: true,
            openCommit: vi.fn(),
            preview: vi.fn(),
            ...data,
          },
          'first\nsecond',
        ),
      ],
    }),
  });
  return { host, view };
}
/** BOM과 CRLF를 가진 실제 공유 문서를 사용한다. */
async function fixture(mount = true) {
  const client = {
    ...createNullClient(),
    fsSaveFile: vi.fn(async () => ({ kind: 'saved' as const, revision: '2' })),
    fsReadEditableFile: async (): Promise<FsEditableFile> => ({
      kind: 'text',
      text: '\uFEFFconst x=1;\r\n',
      size: 15,
      bom: true,
      lineEnding: 'crlf',
      fileKey: `format-${session}`,
      revision: '1',
    }),
  };
  const doc = (await fileEditors.open(client, session, 'a.ts')) as EditorFile;
  if (mount) render(<FileEditor doc={doc} source={{ client, session, path: 'a.ts' }} />);
  return doc;
}
describe('editor tools', () => {
  it('an explicit reveal focuses only its target editor after a delayed mount', async () => {
    const doc = await fixture(false);
    const source = [...doc.sources.values()][0];
    if (!source) throw new Error('Missing fixture source');
    render(<button type="button">origin</button>);
    const origin = screen.getByText('origin');
    origin.focus();
    act(() => fileEditors.reveal(doc, 6, { session, path: 'a.ts' }));
    expect(document.activeElement).toBe(origin);
    const unrelated = render(<FileEditor doc={doc} source={{ ...source, session: session + 1 }} />);
    expect(document.activeElement).toBe(origin);
    expect(doc.revealFocus).toEqual({ session, path: 'a.ts' });
    expect(doc.revealPosition).toBe(6);
    unrelated.unmount();
    render(<FileEditor doc={doc} source={source} />);
    expect(document.activeElement).toBe(
      screen.getByRole('textbox', { name: S.fileEditor.content }),
    );
    expect(doc.state.selection.main.anchor).toBe(6);
    expect(doc.revealFocus).toBeUndefined();
    expect(doc.revealPosition).toBeUndefined();
  });

  it('a reveal keeps its alignment until the editor consumes it (diff top line → editor top)', async () => {
    const scroll = vi.spyOn(EditorView, 'scrollIntoView');
    try {
      const doc = await fixture(false);
      const source = [...doc.sources.values()][0];
      if (!source) throw new Error('Missing fixture source');
      act(() => fileEditors.reveal(doc, 6, { session, path: 'a.ts' }, 'start'));
      expect(doc.revealAlign).toBe('start');
      render(<FileEditor doc={doc} source={source} />);
      expect(scroll).toHaveBeenCalledWith(6, { y: 'start' });
      expect(doc.revealAlign).toBeUndefined();
      expect(doc.revealPosition).toBeUndefined();
      // 정렬을 주지 않은 요청(검색 결과)은 예전처럼 가운데다
      scroll.mockClear();
      act(() => fileEditors.reveal(doc, 2));
      expect(scroll).toHaveBeenCalledWith(2, { y: 'center' });
      expect(doc.revealAlign).toBeUndefined();
    } finally {
      scroll.mockRestore();
    }
  });

  it('workspace search modifiers propagate while ordinary editor search stays local', async () => {
    await fixture();
    const content = screen.getByRole('textbox', { name: S.fileEditor.content });
    const seen = vi.fn();
    document.addEventListener('keydown', seen);
    try {
      fireEvent.keyDown(content, { key: 'f', metaKey: true, altKey: true });
      expect(seen).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(content, { key: 'f', metaKey: true });
      expect(seen).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener('keydown', seen);
    }
  });
  it('toolbar arrows move focus without formatting or changing the draft', async () => {
    const doc = await fixture();
    const format = screen.getByRole('button', { name: S.fileEditor.format });
    const find = screen.getByRole('button', { name: S.fileEditor.findReplace });
    act(() => format.focus());
    fireEvent.keyDown(format, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(find);
    expect(formatText).not.toHaveBeenCalled();
    expect(doc.dirty).toBe(false);
  });
  it('formats once, preserves serialization and reverses in one Undo', async () => {
    const doc = await fixture();
    vi.mocked(formatText).mockResolvedValue('const x = 1;\n');
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: S.fileEditor.format })),
    );
    expect(formatText).toHaveBeenCalledWith('const x=1;\n', 'a.ts', 200);
    expect(fileText(doc)).toBe('\uFEFFconst x = 1;\r\n');
    act(() => undo({ state: doc.state, dispatch: (tr) => fileEditors.update(doc, tr.state) }));
    expect(fileText(doc)).toBe('\uFEFFconst x=1;\r\n');
  });
  it('discards results when the draft changes while formatting', async () => {
    const doc = await fixture();
    let resolve!: (text: string) => void;
    vi.mocked(formatText).mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    fireEvent.click(screen.getByRole('button', { name: S.fileEditor.format }));
    act(() =>
      fileEditors.update(
        doc,
        doc.state.update({ changes: { from: 0, to: doc.state.doc.length, insert: 'new draft' } })
          .state,
      ),
    );
    await act(async () => resolve('stale result'));
    expect(doc.state.doc.toString()).toBe('new draft');
    expect(screen.getByRole('alert').textContent).toBe(S.fileEditor.formatStale);
  });
  it('keeps the original text when a parser fails', async () => {
    const doc = await fixture();
    vi.mocked(formatText).mockRejectedValue(new Error('Invalid syntax'));
    await act(async () =>
      fireEvent.click(screen.getByRole('button', { name: S.fileEditor.format })),
    );
    expect(fileText(doc)).toBe('\uFEFFconst x=1;\r\n');
    expect(screen.getByRole('alert').textContent).toBe('Invalid syntax');
  });
  it('does not format auto saves, and formats an explicit save when enabled', async () => {
    const doc = await fixture();
    act(() =>
      setEditorPreferences({
        printWidth: 200,
        currentBlame: true,
        allBlame: false,
        changeMarkers: true,
        formatOnSave: true,
      }),
    );
    act(() =>
      fileEditors.update(
        doc,
        doc.state.update({ changes: { from: 0, to: doc.state.doc.length, insert: 'const y=2;\n' } })
          .state,
      ),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(formatText).not.toHaveBeenCalled();
    vi.mocked(formatText).mockResolvedValue('const y = 2;\n');
    await act(async () => {
      await doc.explicitSave?.();
    });
    expect(formatText).toHaveBeenCalledWith('const y=2;\n', 'a.ts', 200);
    expect(doc.state.doc.toString()).toBe('const y = 2;\n');
  });
  it('maps supported files and leaves unsupported types alone', () => {
    for (const path of ['a.tsx', 'a.js', 'a.json', 'a.html', 'a.css', 'a.md', 'a.yml', 'Main.java'])
      expect(formatterParser(path)).not.toBeNull();
    expect(formatterParser('image.png')).toBeNull();
  });
  it('shows current-line attribution as inert text and links commits from the all-line column', () => {
    const openCommit = vi.fn();
    const { host, view } = annotatedView({ openCommit });
    expect(host.querySelector('.mgit-inline-blame')?.textContent).toContain('Kim');
    // Blame는 코드 DOM 밖에 있어 줄 끝 커서·줄 높이·텍스트 선택에 포함되지 않는다.
    expect(view.contentDOM.querySelector('.mgit-inline-blame')).toBeNull();
    expect(view.contentDOM.textContent).toBe('firstsecond');
    expect(view.contentDOM.querySelector('.cm-widgetBuffer')).toBeNull();
    view.dispatch({ selection: { anchor: 6 } });
    expect(host.querySelector('.mgit-inline-blame')?.textContent).toContain('Lee');
    view.dispatch({ selection: { anchor: view.state.doc.line(2).to } });
    // 줄 끝 표시는 눌리지 않는 글자다: 단추가 아니고, 누름을 가로채지 않으며, 눌러도 로그로 가지 않는다
    const blame = host.querySelector('.mgit-inline-blame') as HTMLElement;
    expect(blame.tagName).toBe('DIV');
    expect(blame.hasAttribute('title')).toBe(false);
    expect(getComputedStyle(blame).pointerEvents).toBe('none');
    const position = view.state.selection.main.head;
    expect(fireEvent.mouseDown(blame)).toBe(true);
    expect(view.state.selection.main.head).toBe(position);
    expect(view.contentDOM.textContent).toBe('firstsecond');
    blame.click();
    expect(openCommit).not.toHaveBeenCalled();
    // 로그 이동은 전체 줄 칸의 줄 표시가 맡는다
    const markers = host.querySelectorAll<HTMLElement>('.mgit-blame-gutter .mgit-git-marker');
    expect([...markers].map((marker) => marker.textContent?.split(' ')[0])).toEqual(['Kim', 'Lee']);
    markers[1]?.click();
    expect(openCommit).toHaveBeenCalledTimes(1);
    expect(openCommit).toHaveBeenCalledWith('2'.repeat(40));
    view.destroy();
    expect(host.querySelector('.mgit-inline-blame')).toBeNull();
    host.remove();
  });
  it('resizes the all-line attribution column by dragging the handle at the right end of the gutters', () => {
    const openCommit = vi.fn();
    const onBlameWidth = vi.fn();
    const { host, view } = annotatedView({ openCommit, onBlameWidth, blameWidth: 220 });
    const handle = host.querySelector('.mgit-blame-handle') as HTMLElement;
    // 손잡이는 이력 칸 안이 아니라 여백 전체의 오른쪽 끝(접기 표시 뒤, 본문과의 경계)에 있다
    expect(handle.parentElement?.classList.contains('cm-gutters')).toBe(true);
    expect(handle.closest('.mgit-blame-gutter')).toBeNull();
    expect(handle.hidden).toBe(false);
    expect(getComputedStyle(handle).cursor).toBe('col-resize');
    const width = () => view.dom.style.getPropertyValue('--mgit-blame-width');
    expect(width()).toBe('220px');
    // 오른쪽 단추로는 끌기가 시작되지 않는다
    fireEvent.pointerDown(handle, { clientX: 300, pointerId: 1, button: 2 });
    fireEvent.pointerMove(handle, { clientX: 400, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 400, pointerId: 1 });
    expect(width()).toBe('220px');
    expect(onBlameWidth).not.toHaveBeenCalled();
    // 눌러 끌면 포인터를 따라 너비가 바뀌고 범위(80–800)를 넘지 않는다. 누름은 편집기 포커스·선택을 건드리지 않는다
    expect(fireEvent.mouseDown(handle, { clientX: 300, button: 0 })).toBe(false);
    expect(fireEvent.pointerDown(handle, { clientX: 300, pointerId: 1, button: 0 })).toBe(false);
    expect(handle.classList.contains('mgit-blame-resizing')).toBe(true);
    fireEvent.pointerMove(handle, { clientX: 380, pointerId: 1 });
    expect(width()).toBe('300px');
    fireEvent.pointerMove(handle, { clientX: -1000, pointerId: 1 });
    expect(width()).toBe('80px');
    fireEvent.pointerMove(handle, { clientX: 5000, pointerId: 1 });
    expect(width()).toBe('800px');
    // 다른 포인터의 움직임은 받지 않는다
    fireEvent.pointerMove(handle, { clientX: 320, pointerId: 9 });
    expect(width()).toBe('800px');
    fireEvent.pointerMove(handle, { clientX: 420, pointerId: 1 });
    expect(onBlameWidth).not.toHaveBeenCalled();
    // 놓을 때 한 번만 알린다. 그 뒤의 움직임은 너비를 바꾸지 않는다
    fireEvent.pointerUp(handle, { clientX: 420, pointerId: 1 });
    expect(width()).toBe('340px');
    expect(onBlameWidth).toHaveBeenCalledTimes(1);
    expect(onBlameWidth).toHaveBeenCalledWith(340);
    expect(handle.classList.contains('mgit-blame-resizing')).toBe(false);
    fireEvent.pointerMove(handle, { clientX: 500, pointerId: 1 });
    expect(width()).toBe('340px');
    // 누르기만 하고 놓으면 알리지 않고, 취소되면 끌기 전 너비로 돌아간다
    fireEvent.pointerDown(handle, { clientX: 300, pointerId: 2, button: 0 });
    fireEvent.pointerUp(handle, { clientX: 300, pointerId: 2 });
    fireEvent.pointerDown(handle, { clientX: 300, pointerId: 3, button: 0 });
    fireEvent.pointerMove(handle, { clientX: 342, pointerId: 3 });
    expect(width()).toBe('382px');
    fireEvent.pointerCancel(handle, { pointerId: 3 });
    expect(width()).toBe('340px');
    expect(onBlameWidth).toHaveBeenCalledTimes(1);
    // 좁은 편집기에서는 편집기 절반까지만 넓어진다
    Object.defineProperty(view.dom, 'clientWidth', { configurable: true, value: 400 });
    fireEvent.pointerDown(handle, { clientX: 300, pointerId: 4, button: 0 });
    fireEvent.pointerMove(handle, { clientX: 900, pointerId: 4 });
    expect(width()).toBe('200px');
    fireEvent.pointerUp(handle, { clientX: 900, pointerId: 4 });
    expect(onBlameWidth).toHaveBeenLastCalledWith(200);
    // 놓는 이벤트 없이 잡은 포인터가 풀리면 그때의 너비로 끝나고, 뒤따르는 움직임은 너비를 바꾸지 않는다
    fireEvent.pointerDown(handle, { clientX: 300, pointerId: 5, button: 0 });
    fireEvent.pointerMove(handle, { clientX: 280, pointerId: 5 });
    expect(width()).toBe('180px');
    handle.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 5 }));
    expect(handle.classList.contains('mgit-blame-resizing')).toBe(false);
    expect(onBlameWidth).toHaveBeenLastCalledWith(180);
    expect(onBlameWidth).toHaveBeenCalledTimes(3);
    fireEvent.pointerMove(handle, { clientX: 100, pointerId: 5 });
    expect(width()).toBe('180px');
    // 끌기는 줄 표시를 누른 것이 아니다
    expect(openCommit).not.toHaveBeenCalled();
    view.destroy();
    expect(width()).toBe('');
    expect(host.querySelector('.mgit-blame-handle')).toBeNull();
    host.remove();
  });
  it('shows the resize handle only while the all-line attribution column is shown', () => {
    const off = annotatedView({ all: false });
    expect((off.host.querySelector('.mgit-blame-handle') as HTMLElement).hidden).toBe(true);
    off.view.destroy();
    off.host.remove();
    // 이력을 아직 못 읽었으면 칸이 접혀 있어 손잡이도 숨는다. 읽으면 드러난다
    const pending = annotatedView({ lines: null });
    const handle = pending.host.querySelector('.mgit-blame-handle') as HTMLElement;
    expect(handle.hidden).toBe(true);
    pending.view.dispatch({
      effects: setGitBase.of({ lines: blameLines(), head: 'first\nsecond' }),
    });
    expect(handle.hidden).toBe(false);
    pending.view.destroy();
    pending.host.remove();
  });
  it('keeps the attribution column width in range and across other preference saves', () => {
    const { blameWidth: _saved, ...legacy } = getEditorPreferences();
    expect(normalizeEditorPreferences(legacy).blameWidth).toBe(220);
    expect(normalizeEditorPreferences({ ...legacy, blameWidth: 5000 }).blameWidth).toBe(220);
    expect(normalizeEditorPreferences({ ...legacy, blameWidth: 300.5 }).blameWidth).toBe(220);
    expect(normalizeEditorPreferences({ ...legacy, blameWidth: 300 }).blameWidth).toBe(300);
    setBlameWidth(300);
    expect(getEditorPreferences().blameWidth).toBe(300);
    // 설정 대화상자처럼 너비 없이 저장해도 지금 너비가 남는다
    setEditorPreferences({ ...legacy, formatOnSave: true });
    expect(getEditorPreferences().blameWidth).toBe(300);
    setBlameWidth(5000);
    expect(getEditorPreferences().blameWidth).toBe(800);
    setBlameWidth(12.4);
    expect(getEditorPreferences().blameWidth).toBe(80);
    setBlameWidth(300.6);
    expect(getEditorPreferences().blameWidth).toBe(301);
  });
  it('marks additions, modifications and deletions without inventing attribution', () => {
    expect([...changedLines('', 'new\n').values()].some((line) => line.kind === 'added')).toBe(
      true,
    );
    expect([...changedLines('old\n', '').values()].some((line) => line.kind === 'deleted')).toBe(
      true,
    );
    expect(
      [...changedLines('old\n', 'new\n').values()].some((line) => line.kind === 'modified'),
    ).toBe(true);
    expect(blameLabel(undefined)).toBe(S.fileEditor.localChange);
  });
});
