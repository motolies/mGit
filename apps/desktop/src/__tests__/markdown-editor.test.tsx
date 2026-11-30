import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { createNullClient, type FsEditableFile, type FsSaveResult } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { editorContextItems } from '../features/workspace/editor/editor-context';
import { FileEditor } from '../features/workspace/FileEditor';
import { type EditorFile, fileEditors } from '../store/file-editor-store';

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
  await fileEditors.discard(session);
  fileEditors.releaseSession(session);
  vi.useRealTimers();
});

/** 자동 저장 가능한 실제 공유 문서를 만들고 화면의 현재 경로를 별도로 전달한다. */
async function fixture() {
  let disk = '# Original\n';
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
  const props = { doc, source: { client, session, path: 'readme.md' } };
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

describe('미리보기 동기화', () => {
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
    Object.defineProperty(region, 'scrollHeight', { value: 1000 });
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
  it('saves and opens find from the preview side of split mode', async () => {
    const { doc, save } = await fixture();
    edit(doc, '# Split draft');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.split }));
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('region', { name: S.markdown.preview }), {
        key: 's',
        metaKey: true,
      });
    });
    expect(save).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole('region', { name: S.markdown.preview }), {
      key: 'f',
      ctrlKey: true,
    });
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    expect(screen.getByRole('button', { name: S.markdown.edit }).getAttribute('aria-pressed')).toBe(
      'true',
    );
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
    fireEvent.click(screen.getByRole('button', { name: S.fileEditor.findReplace }));
    await act(async () => {
      vi.advanceTimersByTime(20);
    });
    expect(screen.getByTestId('file-editor').hidden).toBe(false);
    expect(screen.getByRole('button', { name: S.markdown.edit }).getAttribute('aria-pressed')).toBe(
      'true',
    );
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
    expect(
      screen.getByRole('button', { name: S.markdown.preview }).getAttribute('aria-pressed'),
    ).toBe('true');
  });
});
