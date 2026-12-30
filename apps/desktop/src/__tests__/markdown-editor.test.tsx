import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { createNullClient, type FsEditableFile, type FsSaveResult } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { editorContextItems } from '../features/workspace/editor/editor-context';
import { FileEditor } from '../features/workspace/FileEditor';
import { type EditorFile, fileEditors } from '../store/file-editor-store';

import { setFolderMode } from '../store/markdown-folder-modes';
import { selectMarkdownMode } from '../store/markdown-tab-modes';
import { disposeWorkspace, registerWorkspace } from '../store/session-registry';
import { createWorkspaceStore, fileViewDoc } from '../store/workspace-store';

// 원문이 viewer 면 크게 보기처럼 body 에 모달을 그린다
vi.mock('../features/workspace/markdown/MermaidBlock', () => ({
  MermaidBlock: ({ source }: { source: string }) =>
    source === 'viewer'
      ? createPortal(
          <dialog open>
            <button type="button">viewer</button>
          </dialog>,
          document.body,
        )
      : null,
}));
let serial = 6000;
let session = 0;
beforeEach(() => {
  vi.useFakeTimers();
  session = ++serial;
});
afterEach(async () => {
  cleanup();
  disposeWorkspace(session);
  setFolderMode(dir(), null);
  await fileEditors.discard(session);
  fileEditors.releaseSession(session);
  vi.useRealTimers();
});

/** 자동 저장 가능한 실제 공유 문서를 만들고 화면의 현재 경로를 별도로 전달한다. */
async function fixture(initial = '# Original\n') {
  let disk = initial;
  let revision = 1;
  const read = vi.fn(
    async (): Promise<FsEditableFile> => ({
      kind: 'text',
      text: disk,
      size: disk.length,
      bom: false,
      lineEnding: 'lf',
      fileKey: `markdown-${session}`,
      revision: String(revision),
    }),
  );
  const save = vi.fn(
    async (
      _session: number,
      _path: string,
      _revision: string,
      text: string,
    ): Promise<FsSaveResult> => {
      disk = text;
      revision++;
      return { kind: 'saved', revision: String(revision) };
    },
  );
  const client = { ...createNullClient(), fsReadEditableFile: read, fsSaveFile: save };
  const doc = (await fileEditors.open(client, session, 'readme.md')) as EditorFile;
  const props = {
    doc,
    absolutePath: `${dir()}/readme.md`,
    source: { client, session, path: 'readme.md' },
  };
  const view = render(<FileEditor {...props} />);
  return {
    ...view,
    doc,
    props,
    save,
    external: () => {
      disk = '# External';
      revision++;
    },
  };
}

/** CodeMirror가 저장한 상태를 바꾸고 실제 렌더링까지 반영한다. */
function edit(doc: EditorFile, text: string) {
  act(() =>
    fileEditors.update(
      doc,
      doc.state.update({
        changes: { from: 0, to: doc.state.doc.length, insert: text },
        selection: { anchor: text.length },
      }).state,
    ),
  );
}

/** 편집기 우클릭 메뉴의 동기화 항목 (없으면 undefined) */
function syncItem(container: HTMLElement) {
  const editor = container.querySelector<HTMLElement>('.cm-editor');
  const view = editor ? EditorView.findFromDOM(editor) : null;
  if (!view) throw new Error('missing editor');
  const item = editorContextItems
    .get(view)?.()
    .find((entry) => entry.label === S.markdown.syncPreview);
  return { view, item };
}

/** 미리보기의 찾기 줄 (testing-library 는 search 요소의 역할을 모른다) */
const previewFind = () => document.querySelector(`search[aria-label="${S.markdown.findBar}"]`);
const previewRegion = () => screen.getByRole('region', { name: S.markdown.preview });
const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed');
/** 다음 프레임까지 보낸다 (찾기 창 열기·미룬 포커스·메뉴 닫힘 뒤처리) */
const settle = () =>
  act(async () => {
    vi.advanceTimersByTime(50);
  });

const dir = () => `/workspace/docs-${session}`;

describe('마크다운 폴더 설정', () => {
  it('첫 화면과 설정 변경은 상속하고 직접 선택은 실제 탭 닫기까지 유지한다', async () => {
    const workspace = createWorkspaceStore('folder');
    registerWorkspace(session, workspace);
    const file = fileViewDoc({
      path: 'readme.md',
      name: 'readme.md',
      repoPath: null,
      repoName: null,
    });
    workspace.getState().openDoc(file, 'pinned');
    setFolderMode(dir(), 'preview');
    const { props, unmount } = await fixture();
    expect(pressed(S.markdown.preview)).toBe('true');
    expect(screen.getByRole('heading', { name: 'Original' })).toBeTruthy();
    act(() => setFolderMode(dir(), 'split'));
    expect(pressed(S.markdown.split)).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.edit }));
    act(() => setFolderMode(dir(), 'preview'));
    expect(pressed(S.markdown.edit)).toBe('true');
    unmount();
    workspace.getState().splitDoc(file.id, 'main');
    expect(workspace.getState().split?.docs.some((doc) => doc.id === file.id)).toBe(true);
    workspace.getState().closeDocByKey(file.id, 'side');
    const again = render(<FileEditor {...props} />);
    expect(pressed(S.markdown.edit)).toBe('true');
    again.unmount();
    workspace.getState().closeDoc(file.id);
    await fixture();
    expect(pressed(S.markdown.preview)).toBe('true');
  });

  it('비활성 탭도 수정 중 설정이 바뀌면 저장 후에 보기를 유지한다', async () => {
    const { doc, props, unmount } = await fixture();
    edit(doc, '# 수정');
    unmount();
    setFolderMode(dir(), 'preview');
    await fileEditors.save(doc);
    expect(doc.dirty).toBe(false);
    render(<FileEditor {...props} />);
    expect(pressed(S.markdown.edit)).toBe('true');
  });

  it('새 파일은 편집으로 열고 사용자가 다시 전환할 수 있다', async () => {
    setFolderMode(dir(), 'preview');
    selectMarkdownMode(session, 'readme.md', 'edit');
    await fixture();
    expect(pressed(S.markdown.edit)).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    expect(pressed(S.markdown.split)).toBe('true');
  });

  it('미리보기 한도를 넘는 파일은 원문을 먼저 보여 준다', async () => {
    setFolderMode(dir(), 'preview');
    await fixture('x'.repeat(128 * 1024 + 1));
    expect(pressed(S.markdown.edit)).toBe('true');
  });
});

describe('미리보기 동기화', () => {
  it('직접 스크롤한 쪽을 따라가고 반대편의 커서와 포커스는 바꾸지 않는다', async () => {
    const { container } = await fixture('가\n나\n다\n라');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    const { view } = syncItem(container);
    const preview = previewRegion();
    const editor = view.scrollDOM;
    const block = within(preview).getByText(/가/);
    block.getBoundingClientRect = () => ({ top: 0, height: 3000 }) as DOMRect;
    for (const pane of [editor, preview])
      Object.defineProperty(pane, 'clientHeight', { value: 200 });
    await settle();
    const second = view.lineBlockAt(view.state.doc.line(2).from);
    const pad = view.documentPadding.top;
    fireEvent.wheel(editor, { deltaY: 20 });
    editor.scrollTop = pad + second.top;
    fireEvent.scroll(editor);
    await settle();
    expect(preview.scrollTop).toBeCloseTo(750);
    preview.focus();
    const selection = view.state.selection;
    fireEvent.wheel(preview, { deltaY: 375 });
    preview.scrollTop = 1125;
    fireEvent.scroll(preview);
    await settle();
    expect(editor.scrollTop).toBeCloseTo(pad + second.top + second.height / 2);
    expect(view.state.selection).toBe(selection);
    expect(document.activeElement).toBe(preview);
    fireEvent.scroll(editor);
    await settle();
    expect(preview.scrollTop).toBe(1125);
  });

  it('분할에서만 자동 동기화를 켜고 끄며 다시 분할할 때도 기억한다', async () => {
    await fixture();
    const toggle = () => screen.queryByRole('button', { name: S.markdown.scrollSync });
    expect(toggle()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    expect(pressed(S.markdown.scrollSync)).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.scrollSync }));
    fireEvent.click(screen.getByRole('button', { name: S.markdown.preview }));
    expect(toggle()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    expect(pressed(S.markdown.scrollSync)).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.scrollSync }));
  });

  it('분할 보기에만 항목이 있고, 큰 문서에서는 꺼진다', async () => {
    const { container, doc } = await fixture();
    expect(syncItem(container).item).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: S.markdown.preview }));
    expect(syncItem(container).item).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    expect(syncItem(container).item?.disabled).toBe(false);
    edit(doc, `# 큰 문서\n${'x'.repeat(128 * 1024)}`);
    expect(syncItem(container).item?.disabled).toBe(true);
  });
  it('커서 줄로 옮기기 전에 아직 그리지 않은 초안을 반영하고 편집기에 포커스를 돌려준다', async () => {
    const { container, doc } = await fixture();
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    const text = '# 처음\n\n본문\n\n## 새 제목';
    edit(doc, text);
    expect(screen.queryByRole('heading', { name: '새 제목' })).toBeNull();
    const region = screen.getByRole('region', { name: S.markdown.preview });
    // 실제 스크롤 높이는 본문 1000px과 마지막 줄 아래 여백을 합친 값이다.
    Object.defineProperty(region, 'scrollHeight', {
      get: () => 1000 + (Number.parseFloat(region.style.paddingBottom) || 0),
    });
    Object.defineProperty(region, 'clientHeight', { value: 200 });
    const rects = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        const heading = this.tagName === 'H2';
        return {
          top: heading ? 700 : 0,
          left: 0,
          width: 900,
          height: heading ? 40 : this === region.firstElementChild ? 1000 : 10,
        } as DOMRect;
      });
    const { view, item } = syncItem(container);
    act(() => item?.onSelect?.());
    rects.mockRestore();
    expect(screen.getByRole('heading', { name: '새 제목' })).toBeTruthy();
    expect(region.scrollTop).toBe(600);
    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
  });
  it('분할 보기에서 우클릭한 줄이 현재 줄이 되고, 선택 안·조합 중·편집 보기에서는 커서를 옮기지 않는다', async () => {
    const { container, doc } = await fixture();
    edit(doc, '첫 줄\n둘째 줄\n셋째 줄');
    const { view } = syncItem(container);
    const third = doc.state.doc.line(3).from;
    vi.spyOn(view, 'posAtCoords').mockReturnValue(third);
    const cursor = () => view.state.doc.lineAt(view.state.selection.main.head).number;
    const place = (anchor: number, head = anchor) =>
      act(() => view.dispatch({ selection: { anchor, head } }));
    place(0);
    fireEvent.contextMenu(view.contentDOM);
    expect(cursor()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    fireEvent.contextMenu(view.contentDOM);
    expect(cursor()).toBe(3);
    // 선택 안을 누르면 복사할 선택을 지킨다
    place(third + 2, 0);
    fireEvent.contextMenu(view.contentDOM);
    expect(view.state.selection.main.empty).toBe(false);
    place(0);
    act(() => fileEditors.composition(doc, true));
    fireEvent.contextMenu(view.contentDOM);
    expect(cursor()).toBe(1);
    act(() => fileEditors.composition(doc, false));
  });
  it('다시 마운트하면 동기화한 줄이 아니라 마지막으로 보던 자리로 돌아온다', async () => {
    const { container, props, unmount } = await fixture();
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    act(() => syncItem(container).item?.onSelect?.());
    const region = screen.getByRole('region', { name: S.markdown.preview });
    fireEvent.wheel(region);
    region.scrollTop = 80;
    fireEvent.scroll(region);
    unmount();
    render(<FileEditor {...props} />);
    expect(screen.getByRole('region', { name: S.markdown.preview }).scrollTop).toBe(80);
  });
  it('미리보기의 로컬 링크는 받은 열기 함수로 연다', async () => {
    const { doc, props, rerender } = await fixture();
    const onOpenPath = vi.fn();
    rerender(<FileEditor {...props} onOpenPath={onOpenPath} />);
    edit(doc, '[문서](./다른 문서.md)');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    fireEvent.click(screen.getByRole('link', { name: '문서' }));
    expect(onOpenPath).toHaveBeenCalledWith('다른 문서.md');
  });
});

describe('Markdown editor lifecycle', () => {
  it('starts in edit, shows unsaved drafts immediately, preserves state, cursor, Undo and tab settings', async () => {
    const { doc, props, unmount } = await fixture();
    expect(screen.getByRole('button', { name: S.markdown.edit }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    edit(doc, '# Draft');
    const state = doc.state;
    fireEvent.click(screen.getByRole('button', { name: S.markdown.preview }));
    expect(screen.getByRole('heading', { name: 'Draft' })).toBeTruthy();
    expect(screen.getByTestId('file-editor').hidden).toBe(true);
    expect(doc.state.doc.toString()).toBe(state.doc.toString());
    expect(doc.state.selection.main.anchor).toBe(7);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    fireEvent.keyDown(screen.getByRole('button', { name: S.markdown.resize }), {
      key: 'ArrowRight',
    });
    const preview = screen.getByRole('region', { name: S.markdown.preview });
    fireEvent.wheel(preview);
    preview.scrollTop = 120;
    fireEvent.scroll(preview);
    unmount();
    render(<FileEditor {...props} />);
    expect(
      screen.getByRole('button', { name: S.markdown.split }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(screen.getByRole('button', { name: S.markdown.resize }).title).toContain('55%');
    expect(screen.getByRole('region', { name: S.markdown.preview }).scrollTop).toBe(120);
    act(() => {
      undo({
        state: doc.state,
        dispatch: (transaction) => fileEditors.update(doc, transaction.state),
      });
    });
    expect(doc.state.doc.toString()).toBe('# Original\n');
  });
  it('saves and finds inside the preview from the preview side of split mode', async () => {
    const { doc, save, container } = await fixture();
    edit(doc, '# Split draft');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    await act(async () => {
      fireEvent.keyDown(previewRegion(), { key: 's', metaKey: true });
    });
    expect(save).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(previewRegion(), { key: 'f', ctrlKey: true });
    await settle();
    // 보기는 그대로이고 미리보기 안의 찾기 줄이 열린다 (편집기의 찾기 창이 아니다)
    expect(pressed(S.markdown.split)).toBe('true');
    expect(previewFind()).not.toBeNull();
    expect(previewFind()?.contains(document.activeElement)).toBe(true);
    expect(container.querySelector('.cm-search')).toBeNull();
    // 찾기 줄의 칸에서 다시 눌러도 미리보기 찾기다
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'f', ctrlKey: true });
    await settle();
    expect(container.querySelector('.cm-search')).toBeNull();
    expect(pressed(S.markdown.split)).toBe('true');
  });
  it('분할 보기의 편집기 밖(도구 모음)·바꾸기 키는 보기를 바꾸지 않고 편집기 찾기 창을 연다', async () => {
    const { doc, container } = await fixture();
    edit(doc, '# Split draft');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    fireEvent.click(screen.getByRole('button', { name: S.fileEditor.findReplace }));
    await settle();
    expect(container.querySelector('.cm-search')).not.toBeNull();
    expect(pressed(S.markdown.split)).toBe('true');
    expect(previewFind()).toBeNull();
    // 미리보기 쪽에서 누른 바꾸기(⌘H)도 편집기 것이다
    fireEvent.keyDown(previewRegion(), { key: 'h', ctrlKey: true });
    await settle();
    expect(pressed(S.markdown.split)).toBe('true');
    expect(previewFind()).toBeNull();
  });
  it('미리보기만 볼 때 바꾸기 키는 편집 보기로 바꿔 편집기 찾기 창을 연다', async () => {
    const { doc, container } = await fixture();
    edit(doc, '# Draft');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.preview }));
    fireEvent.keyDown(previewRegion(), { key: 'h', ctrlKey: true });
    await settle();
    expect(pressed(S.markdown.edit)).toBe('true');
    expect(container.querySelector('.cm-search')).not.toBeNull();
  });
  it('큰 문서는 미리보기에 원문이 없어 찾기가 편집기로 간다', async () => {
    const { doc, container } = await fixture();
    edit(doc, `# 큰 문서\n${'x'.repeat(128 * 1024)}`);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.preview }));
    // 단추도 미리보기 찾기가 아니라 찾기·바꾸기다
    expect(screen.queryByRole('button', { name: S.markdown.find })).toBeNull();
    fireEvent.keyDown(previewRegion(), { key: 'f', ctrlKey: true });
    await settle();
    expect(previewFind()).toBeNull();
    expect(pressed(S.markdown.edit)).toBe('true');
    expect(container.querySelector('.cm-search')).not.toBeNull();
  });
  it('debounces preview 300ms and pauses during Korean IME composition', async () => {
    const { doc } = await fixture();
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    edit(doc, '# First');
    await act(async () => {
      vi.advanceTimersByTime(299);
    });
    expect(screen.queryByRole('heading', { name: 'First' })).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByRole('heading', { name: 'First' })).toBeTruthy();
    act(() => fileEditors.composition(doc, true));
    edit(doc, '# 한글 조합');
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByRole('heading', { name: '한글 조합' })).toBeNull();
    act(() => fileEditors.composition(doc, false));
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.getByRole('heading', { name: '한글 조합' })).toBeTruthy();
  });
  it('saves from preview keyboard and retains preview on save failure and external conflict', async () => {
    const { doc, save, external } = await fixture();
    edit(doc, '# Draft');
    save.mockResolvedValueOnce({ kind: 'failed', message: 'disk full' });
    fireEvent.click(screen.getByRole('button', { name: S.markdown.preview }));
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('region', { name: S.markdown.preview }), {
        key: 's',
        ctrlKey: true,
      });
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByText('disk full')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Draft' })).toBeTruthy();
    external();
    await act(async () => fileEditors.refresh(doc));
    expect(doc.status).toBe('conflict');
    expect(screen.getByRole('heading', { name: 'Draft' })).toBeTruthy();
    // 미리보기만 볼 때의 찾기 단추는 미리보기 안에서 찾는다 (보기는 그대로, 편집기는 숨은 채)
    expect(screen.queryByRole('button', { name: S.fileEditor.findReplace })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: S.markdown.find }));
    await settle();
    expect(previewFind()).not.toBeNull();
    expect(screen.getByTestId('file-editor').hidden).toBe(true);
    expect(pressed(S.markdown.preview)).toBe('true');
    // 편집기에 포커스가 없는 미리보기 전용 보기의 ⌘F 도 같다
    fireEvent.keyDown(previewRegion(), { key: 'Escape' });
    expect(previewFind()).toBeNull();
    fireEvent.keyDown(previewRegion(), { key: 'f', ctrlKey: true });
    await settle();
    expect(previewFind()).not.toBeNull();
    expect(pressed(S.markdown.preview)).toBe('true');
  });
  it('미리보기가 연 모달 안의 ⌘S·⌘F·⌘H 는 문서를 저장하거나 찾지 않는다', async () => {
    const { doc, save, container } = await fixture();
    edit(doc, '```mermaid\nviewer\n```');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.preview }));
    const inside = screen.getByRole('button', { name: 'viewer' });
    for (const key of ['s', 'f', 'h'])
      for (const modifier of [{ ctrlKey: true }, { metaKey: true }])
        await act(async () => {
          fireEvent.keyDown(inside, { key, ...modifier });
          vi.advanceTimersByTime(20);
        });
    expect(save).not.toHaveBeenCalled();
    expect(container.querySelector('.cm-search')).toBeNull();
    expect(previewFind()).toBeNull();
    expect(
      screen.getByRole('button', { name: S.markdown.preview }).getAttribute('aria-pressed'),
    ).toBe('true');
  });
});

describe('미리보기에서 편집기로 이동', () => {
  // 포커스를 받은 편집기가 다음 프레임에 화면을 잴 때 쓴다 (jsdom 에는 없다)
  beforeEach(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  });
  afterEach(() => {
    Reflect.deleteProperty(Range.prototype, 'getClientRects');
  });
  const text = '# 제목\n\n첫 문단\n\n둘째 문단\n\n셋째 문단';
  /** 편집기의 커서 줄 */
  const cursor = (view: EditorView) => view.state.doc.lineAt(view.state.selection.main.head).number;
  /** 미리보기의 그 글자를 우클릭해 이동 항목을 고른다 (실제 메뉴를 거친다) */
  async function reveal(label: string) {
    fireEvent.contextMenu(within(previewRegion()).getByText(label));
    fireEvent.click(screen.getByRole('menuitem', { name: S.markdown.revealSource }));
    await settle();
  }

  it('분할 보기에서는 보기를 두고 편집기의 커서와 포커스를 그 줄로 옮긴다', async () => {
    const { doc, container } = await fixture();
    edit(doc, text);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    const { view } = syncItem(container);
    const scroll = vi.spyOn(EditorView, 'scrollIntoView');
    previewRegion().focus();
    await reveal('둘째 문단');
    expect(cursor(view)).toBe(5);
    expect(view.state.selection.main.empty).toBe(true);
    expect(scroll).toHaveBeenCalledWith(doc.state.doc.line(5).from, { y: 'center' });
    // 메뉴가 닫히며 열기 전 자리(미리보기)로 돌아가는 포커스보다 뒤에 편집기로 옮긴다
    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
    expect(pressed(S.markdown.split)).toBe('true');
    scroll.mockRestore();
  });
  it('미리보기만 볼 때는 분할로 바꾸고 미리보기도 그 줄에 맞춘다', async () => {
    const { doc, container } = await fixture();
    edit(doc, text);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.preview }));
    expect(screen.getByTestId('file-editor').hidden).toBe(true);
    const region = previewRegion();
    // 실제 스크롤 높이는 본문 1000px과 마지막 줄 아래 여백을 합친 값이다.
    Object.defineProperty(region, 'scrollHeight', {
      get: () => 1000 + (Number.parseFloat(region.style.paddingBottom) || 0),
    });
    Object.defineProperty(region, 'clientHeight', { value: 200 });
    const target = within(region).getByText('셋째 문단');
    const rects = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        return {
          top: this === target ? 700 : 0,
          left: 0,
          width: 900,
          height: this === region.firstElementChild ? 1000 : 10,
        } as DOMRect;
      });
    await reveal('셋째 문단');
    rects.mockRestore();
    const { view } = syncItem(container);
    expect(pressed(S.markdown.split)).toBe('true');
    expect(screen.getByTestId('file-editor').hidden).toBe(false);
    expect(cursor(view)).toBe(7);
    expect(view.contentDOM.contains(document.activeElement)).toBe(true);
    expect(region.scrollTop).toBe(600);
  });
  it('미리보기가 아직 옛 초안이면 줄을 지금 문서 안으로 자른다', async () => {
    const { doc, container } = await fixture();
    edit(doc, text);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    // 다시 그리기(0.3초) 전: 미리보기는 7줄짜리 옛 글, 문서는 2줄
    edit(doc, '# 제목\n짧은 글');
    const { view } = syncItem(container);
    // 옮기지 않은 것과 구분되게 커서를 첫 줄에 둔다
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    expect(cursor(view)).toBe(1);
    fireEvent.contextMenu(within(previewRegion()).getByText('셋째 문단'));
    fireEvent.click(screen.getByRole('menuitem', { name: S.markdown.revealSource }));
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    expect(cursor(view)).toBe(2);
  });
  it('한글 조합 중에는 옮기지 않는다', async () => {
    const { doc, container } = await fixture();
    edit(doc, text);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    const { view } = syncItem(container);
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    act(() => fileEditors.composition(doc, true));
    await reveal('둘째 문단');
    expect(cursor(view)).toBe(1);
    act(() => fileEditors.composition(doc, false));
  });
  it('큰 문서의 미리보기에는 이동 항목이 없다', async () => {
    const { doc } = await fixture();
    edit(doc, `# 큰 문서\n${'x'.repeat(128 * 1024)}`);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    fireEvent.contextMenu(within(previewRegion()).getByText(S.markdown.tooLarge));
    expect(screen.queryByRole('menuitem', { name: S.markdown.revealSource })).toBeNull();
  });
});
