// SVG 문서의 편집기·미리보기·분할 전환: 미리보기는 편집기 버퍼를 <img> 로만 그리고 Markdown 전용 동작은 켜지 않는다.
import { searchPanelOpen } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { createNullClient, type IpcClient } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { editorContextItems } from '../features/workspace/editor/editor-context';
import { FileViewDoc } from '../features/workspace/FileViewDoc';
import { svgDataUrl } from '../features/workspace/image/SvgPreview';
import { previewKind } from '../features/workspace/markdown/preview-state';
import { useAppStore } from '../store';
import { fileEditors } from '../store/file-editor-store';
import { disposeWorkspace, registerWorkspace } from '../store/session-registry';
import { createWorkspaceStore } from '../store/workspace-store';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><desc>한글</desc></svg>';
let session = 9900;
beforeEach(() => {
  session += 1;
  installDialogStub();
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(832);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(632);
});
afterEach(async () => {
  cleanup();
  await fileEditors.discard(session);
  fileEditors.releaseSession(session);
  disposeWorkspace(session);
  removeDialogStub();
  vi.restoreAllMocks();
});

/** 텍스트 파일 하나를 그 종류의 탭에서 연다. 닫았다 다시 열 수 있게 여는 함수를 돌려준다 */
async function open(path: string, { kind = 'folder' as 'folder' | 'files', text = SVG } = {}) {
  const client: IpcClient = {
    ...createNullClient(),
    fsReadEditableFile: async () => ({
      kind: 'text',
      text,
      size: text.length,
      fileKey: `${session}/${path}`,
      revision: '1',
      lineEnding: 'lf',
      bom: false,
    }),
  };
  registerWorkspace(session, createWorkspaceStore('folder'));
  act(() =>
    useAppStore.setState({
      client,
      sessions: { [session]: { id: session, kind, path: '/root', name: 'root', parent: null } },
      sessionOrder: [session],
      activeSessionId: session,
    }),
  );
  const doc = {
    kind: 'file' as const,
    id: `file:${path}`,
    path,
    name: path,
    repoPath: null,
    repoName: null,
  };
  const show = async () => {
    const view = render(<FileViewDoc doc={doc} />);
    await tick();
    return view;
  };
  return { ...(await show()), show };
}

/** 보기 방식 단추를 누른다 */
const choose = (mode: 'edit' | 'preview' | 'split') =>
  fireEvent.click(screen.getByRole('button', { name: S.markdown[mode] }));
const pressed = (mode: 'edit' | 'preview' | 'split') =>
  screen.getByRole('button', { name: S.markdown[mode] }).getAttribute('aria-pressed') === 'true';
const picture = () => screen.findByRole('img', { name: S.imageView.content });
const editor = () => {
  const view = EditorView.findFromDOM(screen.getByTestId('file-editor'));
  if (!view) throw new Error('편집기가 없습니다');
  return view;
};
/** 편집기 글 전체를 바꾼다 (저장하지 않은 초안) */
const write = (insert: string) =>
  act(() => {
    const view = editor();
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } });
  });

describe('SVG 미리보기', () => {
  it('확장자로 미리보기 종류를 정한다', () => {
    expect(['a.svg', 'b/C.SVG', 'a.md', 'a.txt', 'svg', 'a.svg.bak'].map(previewKind)).toEqual([
      'svg',
      'svg',
      'markdown',
      null,
      null,
      null,
    ]);
  });

  it('한글과 짝이 없는 서로게이트가 든 글도 data URL 이 된다', () => {
    const url = svgDataUrl('<a>한#%\ud800</a>');
    expect(decodeURIComponent(url.slice(url.indexOf(',') + 1))).toBe('<a>한#%\ufffd</a>');
  });

  it('XML 선언의 인코딩 이름만 떼고 본문의 같은 글은 둔다', () => {
    const shown = (text: string) => decodeURIComponent(svgDataUrl(text).split(',')[1] ?? '');
    expect(shown('<?xml version="1.0" encoding="EUC-KR" standalone="no"?><a/>')).toBe(
      '<?xml version="1.0" standalone="no"?><a/>',
    );
    expect(shown("<?xml version='1.0' encoding='UTF-16'?><a/>")).toBe("<?xml version='1.0'?><a/>");
    const body = '<a><b encoding="x"/></a>';
    expect(shown(body)).toBe(body);
  });

  it('처음에는 소스 편집기로 열리고, 전환 단추로 그림을 보인다', async () => {
    await open('icon.svg');
    expect(pressed('edit')).toBe(true);
    expect(screen.queryByRole('img', { name: S.imageView.content })).toBeNull();
    choose('preview');
    expect((await picture()).getAttribute('src')).toBe(svgDataUrl(SVG));
    expect(screen.getByTestId('file-editor').hidden).toBe(true);
    choose('split');
    expect(screen.getByTestId('file-editor').hidden).toBe(false);
    expect(screen.getByRole('button', { name: S.markdown.resize })).toBeTruthy();
  });

  it('스크립트가 든 글도 앱 DOM 에 넣지 않고 img 하나로만 그린다', async () => {
    const hostile = `<svg xmlns="http://www.w3.org/2000/svg" onload="x()"><script>x()</script><image href="https://example.test/a.png"/></svg>`;
    await open('hostile.svg', { text: hostile });
    choose('split');
    const pane = (await picture()).closest('[data-kind="svg"]') as HTMLElement;
    expect(pane.querySelectorAll('img')).toHaveLength(1);
    expect(pane.querySelectorAll('svg, script, image, iframe, object, embed')).toHaveLength(0);
  });

  it('분할에서 저장하지 않은 수정을 그림에 반영하고, 조합 중에는 미룬다', async () => {
    await open('draft.svg');
    choose('split');
    const image = await picture();
    const next = SVG.replace('width="10"', 'width="20"');
    write(next);
    await waitFor(() => expect(image.getAttribute('src')).toBe(svgDataUrl(next)));
    expect(fileEditors.hasDirty(session)).toBe(true);
    fireEvent.compositionStart(editor().contentDOM);
    write(SVG);
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(image.getAttribute('src')).toBe(svgDataUrl(next));
    fireEvent.compositionEnd(editor().contentDOM);
    await waitFor(() => expect(image.getAttribute('src')).toBe(svgDataUrl(SVG)));
  });

  it('깨진 글이면 안내를 보이고 편집기는 그대로 두며, 고치면 그림이 돌아온다', async () => {
    await open('broken.svg', { text: '<svg' });
    choose('split');
    const image = await picture();
    fireEvent.error(image);
    expect(screen.getByText(S.imageView.undrawableSvg)).toBeTruthy();
    write(SVG);
    expect(editor().state.doc.toString()).toBe(SVG);
    await waitFor(() => expect(image.getAttribute('src')).toBe(svgDataUrl(SVG)));
    Object.defineProperty(image, 'naturalWidth', { value: 10, configurable: true });
    Object.defineProperty(image, 'naturalHeight', { value: 10, configurable: true });
    fireEvent.load(image);
    expect(screen.queryByText(S.imageView.undrawableSvg)).toBeNull();
    expect(image.hasAttribute('data-ready')).toBe(true);
  });

  it('미리보기만 볼 때의 찾기는 편집 보기로 바꿔 편집기에서 찾는다', async () => {
    await open('find.svg');
    choose('preview');
    // 도구 모음 단추도 미리보기 찾기가 아니라 편집기의 찾기·바꾸기다
    expect(screen.getByRole('button', { name: S.fileEditor.findReplace })).toBeTruthy();
    const image = await picture();
    fireEvent.keyDown(image.parentElement as HTMLElement, { key: 'f', ctrlKey: true });
    expect(pressed('edit')).toBe(true);
    await waitFor(() => expect(searchPanelOpen(editor().state)).toBe(true));
  });

  it('SVG 를 미리보기로만 볼 때는 편집기 글자 배율 단추를 숨기고, 다른 보기와 Markdown 에는 둔다', async () => {
    const editorZoom = () => screen.queryByRole('group', { name: S.fileEditor.zoom });
    const svg = await open('zoom.svg');
    expect(editorZoom()).toBeTruthy();
    choose('split');
    expect(editorZoom()).toBeTruthy();
    choose('preview');
    await picture();
    expect(editorZoom()).toBeNull();
    expect(screen.getByRole('group', { name: S.imageView.zoom })).toBeTruthy();
    choose('edit');
    expect(editorZoom()).toBeTruthy();
    svg.unmount();
    await open('zoom.md', { text: '# 제목' });
    for (const mode of ['edit', 'preview', 'split'] as const) {
      choose(mode);
      expect(editorZoom()).toBeTruthy();
    }
  });

  it('분할에서 그림에 포커스를 두고 찾으면 보기를 바꾸지 않고 편집기에서 찾는다', async () => {
    await open('find-split.svg');
    choose('split');
    const image = await picture();
    fireEvent.keyDown(image.parentElement as HTMLElement, { key: 'f', ctrlKey: true });
    await waitFor(() => expect(searchPanelOpen(editor().state)).toBe(true));
    expect(pressed('split')).toBe(true);
  });

  it('분할의 편집기 메뉴에 줄 맞춤 항목은 Markdown 에만 있다', async () => {
    const labels = () =>
      editorContextItems
        .get(editor())?.()
        .map((item) => item.label) ?? [];
    const svg = await open('menu.svg');
    choose('split');
    await picture();
    expect(labels()).not.toContain(S.markdown.syncPreview);
    svg.unmount();
    await open('menu.md', { text: '# 제목' });
    choose('split');
    expect(labels()).toContain(S.markdown.syncPreview);
  });

  it('보기 방식과 그림 배율은 문서를 닫았다 열어도 남는다', async () => {
    const { unmount, show } = await open('keep.svg');
    choose('split');
    const place = async () => {
      const image = await picture();
      Object.defineProperty(image, 'naturalWidth', { value: 100, configurable: true });
      Object.defineProperty(image, 'naturalHeight', { value: 100, configurable: true });
      fireEvent.load(image);
      return image.closest('[data-kind="svg"]') as HTMLElement;
    };
    await place();
    fireEvent.click(
      screen.getAllByRole('button', { name: S.fileEditor.zoomIn }).at(-1) as HTMLElement,
    );
    unmount();
    await show();
    expect(pressed('split')).toBe(true);
    expect((await place()).textContent).toContain('125%');
  });

  it('다른 텍스트 파일과 일반 파일 탭에는 전환이 없고, Markdown 은 본문으로 그린다', async () => {
    const plain = await open('note.txt');
    expect(screen.queryByRole('button', { name: S.markdown.preview })).toBeNull();
    plain.unmount();
    const standalone = await open('alone.svg', { kind: 'files' });
    expect(screen.getByTestId('file-editor')).toBeTruthy();
    expect(screen.queryByRole('button', { name: S.markdown.preview })).toBeNull();
    standalone.unmount();
    await open('note.md', { text: '# 제목' });
    choose('preview');
    expect(screen.getByRole('heading', { name: '제목' })).toBeTruthy();
    expect(screen.queryByRole('img', { name: S.imageView.content })).toBeNull();
  });
});
