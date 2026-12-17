// 코드 글꼴이 바뀐 편집기: 문서 상태를 건드리지 않고 다시 재며, 조합·숨김 중에는 미룬다
import { openSearchPanel } from '@codemirror/search';
import { EditorView } from '@codemirror/view';
import { createNullClient, type FsEditableFile } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshFontMetrics } from '../features/workspace/editor/font-metrics';
import { formatText } from '../features/workspace/editor/formatter';
import { FileEditor } from '../features/workspace/FileEditor';
import { applyCodeFont } from '../store/code-font';
import { getEditorPreferences, setEditorPreferences } from '../store/editor-preferences';
import { type EditorFile, fileEditors } from '../store/file-editor-store';

// 다시 재기만 센다. 편집기는 공유 상태를 맞출 때도 setState 를 부른다 (분할·잠금)
vi.mock('../features/workspace/editor/font-metrics', async (orig) => {
  const real = await orig<typeof import('../features/workspace/editor/font-metrics')>();
  return { refreshFontMetrics: vi.fn(real.refreshFontMetrics) };
});
vi.mock('../features/workspace/editor/formatter', () => ({ formatText: vi.fn() }));
const preferences = getEditorPreferences();
/** 실제로 다시 잰 횟수 (숨은 편집기는 false 를 돌려준다) */
const refreshed = () =>
  vi.mocked(refreshFontMetrics).mock.results.filter((r) => r.value === true).length;

let session = 9900;
let opened: EditorFile | null = null;
let height = 600;
let disk = { text: 'const a = 1;\n', revision: '1' };
let resizes: (() => void)[] = [];
const heightOf = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight');
const Observer = globalThis.ResizeObserver;

beforeEach(() => {
  session++;
  height = 600;
  disk = { text: 'const a = 1;\n', revision: '1' };
  resizes = [];
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get: () => height,
  });
  globalThis.ResizeObserver = class {
    private readonly run: () => void;
    constructor(run: () => void) {
      this.run = run;
      resizes.push(run);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      resizes = resizes.filter((r) => r !== this.run);
    }
  } as unknown as typeof ResizeObserver;
});
afterEach(async () => {
  cleanup();
  if (opened) {
    fileEditors.lockMutation([opened], false);
    fileEditors.composition(opened, false);
  }
  opened = null;
  await fileEditors.discard(session);
  fileEditors.releaseSession(session);
  await applyCodeFont('builtin', null);
  setEditorPreferences(preferences);
  if (heightOf) Object.defineProperty(Element.prototype, 'clientHeight', heightOf);
  globalThis.ResizeObserver = Observer;
});

/** 같은 문서를 `count` 개의 편집기로 열고 그 화면들을 돌려준다 */
async function openEditors(count = 1) {
  const client = {
    ...createNullClient(),
    fsSaveFile: async () => ({ kind: 'saved' as const, revision: '2' }),
    fsReadEditableFile: async (): Promise<FsEditableFile> => ({
      kind: 'text',
      text: disk.text,
      size: disk.text.length,
      bom: false,
      lineEnding: 'lf',
      fileKey: `font-${session}`,
      revision: disk.revision,
    }),
  };
  const doc = (await fileEditors.open(client, session, 'a.ts')) as EditorFile;
  opened = doc;
  render(
    Array.from({ length: count }, (_, i) => `editor-${i}`).map((key) => (
      <FileEditor key={key} doc={doc} source={{ client, session, path: 'a.ts' }} />
    )),
  );
  await act(async () => {});
  const views = screen
    .getAllByTestId('file-editor')
    .map((host) => EditorView.findFromDOM(host.querySelector('.cm-editor') as HTMLElement));
  vi.mocked(refreshFontMetrics).mockClear();
  return { doc, views: views as EditorView[] };
}

/** 글꼴을 바꾼다 (jsdom 에서는 시스템·내장만 오간다) */
const change = (pref: 'system' | 'builtin') =>
  act(async () => {
    await applyCodeFont(pref, null);
  });

describe('편집기 배율 복원', () => {
  it.each([true, false])(
    '커서가 보이는지에 따라 작업 줄 또는 맨 위 줄을 지킨다 (보임 %s)',
    async (visible) => {
      setEditorPreferences({ ...preferences, zoomPercent: 200 });
      disk.text = 'abcd\n'.repeat(500);
      const { views } = await openEditors();
      const [view] = views as [EditorView];
      const head = view.state.doc.line(426).from;
      act(() => view.dispatch({ selection: { anchor: head - 8, head } }));
      const state = view.state;
      const host = view.dom.parentElement as HTMLElement;
      // jsdom 에는 배치가 없어 배율 적용 전후의 줄 위치만 모의한다.
      const height = () => (host.style.getPropertyValue('--editor-font-size') === '24px' ? 40 : 20);
      const block = (index: number) =>
        ({
          from: state.doc.line(index + 1).from,
          top: index * height(),
          height: height(),
        }) as ReturnType<EditorView['lineBlockAt']>;
      vi.spyOn(view, 'coordsAtPos').mockReturnValue(visible ? new DOMRect(0, 244, 1, 30) : null);
      vi.spyOn(view, 'lineBlockAtHeight').mockImplementation((y) =>
        block(Math.max(0, Math.floor(y / height()))),
      );
      vi.spyOn(view, 'lineBlockAt').mockImplementation((pos) =>
        block(state.doc.lineAt(pos).number - 1),
      );
      view.scrollDOM.scrollTop = 419 * 40 + 6;
      view.scrollDOM.scrollLeft = 30;
      fireEvent.click(screen.getByText('200%'));
      expect(view.scrollDOM.scrollTop).toBe((visible ? 425 * 20 - 240 : 419 * 20) + 6);
      expect(view.scrollDOM.scrollLeft).toBe(30);
      expect(view.state).toBe(state);
    },
  );
});

describe('편집기 설정을 다시 구성할 때의 화면', () => {
  it('설정·잠금·줄바꿈이 바뀌어도 화면을 통째로 다시 만들지 않는다 (줄 높이가 어림값으로 돌아가 스크롤이 밀렸다)', async () => {
    const { doc, views } = await openEditors();
    const [view] = views as [EditorView];
    const rebuilt = vi.spyOn(view, 'setState');
    act(() => setEditorPreferences({ ...preferences, autoCloseBrackets: false }));
    await act(async () => {});
    act(() => fileEditors.lockMutation([doc], true));
    await act(async () => {});
    expect(view.state.readOnly).toBe(true);
    expect(rebuilt).not.toHaveBeenCalled();
    act(() => fileEditors.lockMutation([doc], false));
    await act(async () => {});
    // 잠긴 동안 화면만 앞서간 상태를 공유 상태에 맞추는 것은 다시 만들기가 맞다 (보던 자리는 지킨다)
    rebuilt.mockClear();
    fireEvent.click(screen.getByRole('button', { name: S.fileEditor.wrap }));
    await act(async () => {});
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(true);
    expect(rebuilt).not.toHaveBeenCalled();
  });

  it('밖에서 바뀐 원문을 다시 읽어도 줄 번호·단축키·줄바꿈 같은 편집기 설정이 남는다', async () => {
    const { doc, views } = await openEditors();
    const [view] = views as [EditorView];
    fireEvent.click(screen.getByRole('button', { name: S.fileEditor.wrap }));
    await act(async () => {});
    disk = { text: 'top\nconst a = 1;\n', revision: '2' };
    await act(async () => {
      await fileEditors.refreshAll();
    });
    await act(async () => {});
    expect(doc.generation).toBe(1);
    expect(view.state.doc.toString()).toBe(disk.text);
    expect(view.state).toBe(doc.state);
    expect(view.dom.querySelectorAll('.cm-lineNumbers')).toHaveLength(1);
    expect(view.contentDOM.getAttribute('aria-label')).toBe(S.fileEditor.content);
    expect(view.contentDOM.classList.contains('cm-lineWrapping')).toBe(true);
  });

  it('다시 연 문서는 보던 자리에서 시작한다', async () => {
    const { doc } = await openEditors();
    doc.scrollTop = 420;
    doc.scrollLeft = 30;
    cleanup();
    doc.scrollTop = 420;
    doc.scrollLeft = 30;
    render(<FileEditor doc={doc} source={{ client: createNullClient(), session, path: 'a.ts' }} />);
    await act(async () => {});
    const view = EditorView.findFromDOM(
      screen.getByTestId('file-editor').querySelector('.cm-editor') as HTMLElement,
    );
    expect([view?.scrollDOM.scrollTop, view?.scrollDOM.scrollLeft]).toEqual([420, 30]);
  });

  it('숨은 동안 문서가 바뀌면 보일 때 보던 자리로 되돌린다', async () => {
    const { doc, views } = await openEditors();
    const [view] = views as [EditorView];
    doc.scrollTop = 420;
    height = 0;
    view.scrollDOM.scrollTop = 0;
    act(() =>
      fileEditors.update(doc, doc.state.update({ changes: { from: 0, insert: 'Z' } }).state),
    );
    await act(async () => {});
    expect(view.state.doc.toString()).toBe('Zconst a = 1;\n');
    expect(view.scrollDOM.scrollTop).toBe(0);
    height = 600;
    act(() => {
      for (const run of [...resizes]) run();
    });
    expect(view.scrollDOM.scrollTop).toBe(420);

    // 한 번 되돌린 뒤에는 사용자가 옮긴 자리를 건드리지 않는다
    view.scrollDOM.scrollTop = 80;
    act(() => {
      for (const run of [...resizes]) run();
    });
    expect(view.scrollDOM.scrollTop).toBe(80);
  });
});

describe('편집기의 코드 글꼴 변경', () => {
  it('화면을 다시 만들되 문서·선택·실행 취소와 공유 상태 객체를 그대로 둔다', async () => {
    const { doc, views } = await openEditors();
    const [view] = views as [EditorView];
    act(() => view.dispatch({ changes: { from: 0, insert: 'X' }, selection: { anchor: 1 } }));
    const before = doc.state;
    vi.mocked(refreshFontMetrics).mockClear();
    await change('system');
    expect(refreshed()).toBe(1);
    expect(doc.state).toBe(before);
    expect(view.state).toBe(before);
    expect(view.state.selection.main.head).toBe(1);

    // 같은 글꼴이면 다시 만들지 않는다
    vi.mocked(refreshFontMetrics).mockClear();
    await change('system');
    expect(refreshed()).toBe(0);
  });

  it('분할해 연 두 편집기를 모두 다시 재도 공유 상태와의 관계·내용이 그대로고, 저장할 때 포맷도 된다', async () => {
    const { doc, views } = await openEditors(2);
    act(() => views[0]?.dispatch({ changes: { from: 0, insert: 'Y' } }));
    await act(async () => {});
    const settled = views.map((view) => view.state === doc.state);
    vi.mocked(refreshFontMetrics).mockClear();
    await change('system');
    expect(refreshed()).toBe(2);
    expect(views.map((view) => view.state === doc.state)).toEqual(settled);
    expect(views.map((view) => view.state.doc.toString())).toEqual([
      'Yconst a = 1;\n',
      'Yconst a = 1;\n',
    ]);

    act(() => setEditorPreferences({ ...preferences, formatOnSave: true }));
    vi.mocked(formatText).mockResolvedValue('formatted;\n');
    await act(async () => {
      expect(await doc.explicitSave?.()).toBe(true);
    });
    expect(doc.state.doc.toString()).toBe('formatted;\n');
  });

  it('조합 중에는 미뤘다가 끝나면 한다', async () => {
    const { doc } = await openEditors();
    act(() => fileEditors.composition(doc, true));
    await change('system');
    expect(refreshed()).toBe(0);
    act(() => fileEditors.composition(doc, false));
    await act(async () => {});
    expect(refreshed()).toBe(1);
  });

  it('구조 변경으로 잠긴 동안에는 미뤘다가 풀리면 한다', async () => {
    const { doc } = await openEditors();
    act(() => fileEditors.lockMutation([doc], true));
    await act(async () => {});
    vi.mocked(refreshFontMetrics).mockClear();
    await change('system');
    expect(refreshed()).toBe(0);
    act(() => fileEditors.lockMutation([doc], false));
    await act(async () => {});
    expect(refreshed()).toBe(1);
  });

  it('숨은 편집기는 보일 때 다시 잰다', async () => {
    await openEditors();
    height = 0;
    await change('system');
    expect(refreshed()).toBe(0);
    act(() => {
      for (const run of [...resizes]) run();
    });
    expect(refreshed()).toBe(0);
    height = 600;
    act(() => {
      for (const run of [...resizes]) run();
    });
    expect(refreshed()).toBe(1);
    act(() => {
      for (const run of [...resizes]) run();
    });
    expect(refreshed()).toBe(1);
  });

  it('찾기 패널을 쓰던 중이면 검색어·포커스·선택이 새 패널로 이어진다', async () => {
    const { views } = await openEditors();
    const [view] = views as [EditorView];
    act(() => {
      openSearchPanel(view);
    });
    const field = () => view.dom.querySelector<HTMLInputElement>('.cm-panels [name="search"]');
    const first = field() as HTMLInputElement;
    first.value = 'const';
    first.dispatchEvent(new Event('change'));
    first.focus();
    first.setSelectionRange(1, 3);
    await change('system');
    const next = field() as HTMLInputElement;
    expect(next).not.toBe(first);
    expect(next.value).toBe('const');
    expect(document.activeElement).toBe(next);
    expect([next.selectionStart, next.selectionEnd]).toEqual([1, 3]);
  });
});
