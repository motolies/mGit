// 파일에서 찾기의 OS 창: 여닫기와 순서, 문서 맞추기, 다른 문서에 그린 화면의 키·우클릭·닫힘, 앱 전역 키와 포커스.
import type { WorkspaceSearchResult } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand';
import {
  focusedDocument,
  isHtmlElement,
  raiseMain,
  sendAppKey,
  setAppKeyHandler,
  setSatellite,
  timerWindow,
} from '../app-windows';
import { defaultShortcut } from '../command-keymap';
import { commandTarget } from '../command-registry';
import { FindWindow } from '../features/find/FindWindow';
import { useFindWindow } from '../features/find/find-store';
import { mirrorDocument } from '../features/find/popup/mirror-document';
import { nativePopup } from '../features/find/popup/native-platform';
import { FindPopup, findPopup, type PopupPlatform } from '../features/find/popup/popup-window';
import { type GlobalKeyContext, handleGlobalKey, isModalOpen } from '../global-keys';
import { useFileCloseStore } from '../store/file-editor-close';
import { installDialogStub, removeDialogStub } from './dialog-stub';

type AppLike = {
  activeSessionId: number | null;
  sessions: Record<number, { path: string; name: string }>;
  shortcutOverrides: Record<string, string | null>;
  client: unknown;
};
const fixture = vi.hoisted(() => ({
  search: vi.fn(),
  openHit: vi.fn(),
  app: null as unknown as StoreApi<AppLike>,
  listeners: new Map<string, () => void>(),
}));
vi.mock('../store', async () => {
  const { createStore: create, useStore: use } = await import('zustand');
  fixture.app = create<AppLike>(() => ({
    activeSessionId: 1,
    sessions: {
      1: { path: '/workspace', name: 'workspace' },
      2: { path: '/other', name: 'other' },
    },
    shortcutOverrides: {},
    client: {
      workspaceSearch: fixture.search,
      workspaceSearchCancel: async () => {},
      workspaceFiles: async () => ({
        files: [],
        repos: [],
        skipped: 0,
        truncated: false,
        cancelled: false,
      }),
    },
  }));
  return {
    useAppStore: Object.assign((selector: (s: unknown) => unknown) => use(fixture.app, selector), {
      getState: () => fixture.app.getState(),
    }),
    useFolder: () => null,
    useSessionOf: (_id: unknown, selector: (s: unknown) => unknown) => selector({ modules: [] }),
    getFolderStore: () => undefined,
    getSessionStore: () => undefined,
    getWorkspaceStore: () => undefined,
  };
});
vi.mock('../store/editor-drafts', () => ({ editorDrafts: () => [], editorDraftStamp: () => '' }));
vi.mock('../features/search/open-hit', () => ({ openHit: fixture.openHit }));
vi.mock('../features/search/ReplacePreview', () => ({
  ReplacePreviewDialog: ({ onClose }: { onClose: () => void }) => (
    <dialog aria-label="replace" open>
      <button type="button" onClick={onClose}>
        done
      </button>
    </dialog>
  ),
}));
vi.mock('../features/find/FindPreview', () => ({ FindPreview: () => <div>preview</div> }));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, listener: () => void) => {
    fixture.listeners.set(name, listener);
    return () => {};
  },
}));

const t = S.find;
/** 결과 한 줄 */
const found: WorkspaceSearchResult = {
  hits: [
    {
      path: 'a.ts',
      repo: '',
      line: 1,
      column: 1,
      text: 'foo',
      textStart: 0,
      cutEnd: false,
      matches: [{ start: 0, end: 3 }],
      matchCount: 1,
    },
  ],
  matchTotal: 1,
  fileTotal: 1,
  skipped: 0,
  truncated: false,
  cancelled: false,
  scopeIgnored: false,
  problem: null,
};

/** 다른 창 하나 (iframe 의 창) */
function otherWindow(): Window {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  if (!frame.contentWindow) throw new Error('no window');
  // jsdom 에 없는 것 (테스트 준비가 메인 창에만 넣는다)
  Object.assign(frame.contentWindow, { ResizeObserver: globalThis.ResizeObserver });
  return frame.contentWindow;
}

/** 시험용 여닫기. 닫기는 `finish` 를 불러야 끝난다 */
function platform(open: () => Window | null = otherWindow) {
  let closed: () => void = () => {};
  let blurred: () => void = () => {};
  let finish: () => void = () => {};
  const calls: string[] = [];
  const made: PopupPlatform = {
    open: () => {
      calls.push('open');
      return open();
    },
    show: () => void calls.push('show'),
    close: () => {
      calls.push('close');
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
    raiseMain: () => void calls.push('raise'),
    onClosed: (listener) => {
      closed = listener;
    },
    onBlurred: (listener) => {
      blurred = listener;
    },
  };
  return {
    made,
    calls,
    closedByUser: () => closed(),
    blur: () => blurred(),
    finish: () => finish(),
  };
}
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  installDialogStub();
  fixture.search.mockResolvedValue(found);
  fixture.openHit.mockImplementation(
    async (_c: unknown, _s: unknown, _r: unknown, _h: unknown, o: { onRead?: () => void }) => {
      o.onRead?.();
    },
  );
});
afterEach(() => {
  act(() => useFindWindow.setState({ open: false, pinned: false, panels: {} }));
  cleanup();
  findPopup.close();
  setSatellite(null);
  useFileCloseStore.setState({ pending: null });
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  for (const name of document.documentElement.getAttributeNames())
    document.documentElement.removeAttribute(name);
  removeDialogStub();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('mirrorDocument', () => {
  it('제목 변경은 스타일을 읽지 않고 숨은 창은 다시 보일 때 최신 테마와 스타일을 반영한다', async () => {
    document.head.innerHTML = '<title>main</title><style>a{}</style>';
    const doc = otherWindow().document;
    const mirror = mirrorDocument(document, doc);
    const scan = vi.spyOn(document.head, 'querySelectorAll');
    document.title = 'other';
    await settle();
    expect(scan).not.toHaveBeenCalled();
    const visibility = vi.spyOn(doc, 'visibilityState', 'get').mockReturnValue('hidden');
    const style = document.head.querySelector('style');
    if (!style) throw Error('no style');
    style.textContent = 'b{}';
    document.documentElement.dataset.theme = 'dark';
    await settle();
    expect(scan).not.toHaveBeenCalled();
    expect(doc.head.textContent).toBe('a{}');
    visibility.mockReturnValue('visible');
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(doc.head.textContent).toBe('b{}');
    expect(doc.documentElement.dataset.theme).toBe('dark');
    mirror.stop();
    scan.mockRestore();
    visibility.mockRestore();
  });

  it('스타일과 루트 속성을 맞추고 바뀌면 따라간다', async () => {
    document.head.innerHTML =
      '<style>a{}</style><link rel="stylesheet" href="/x.css"><script></script><style>b{}</style>';
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.lang = 'ko';
    document.documentElement.style.setProperty('--font-mono', 'Mono');
    const doc = otherWindow().document;
    doc.documentElement.setAttribute('stale', '');
    const mirror = mirrorDocument(document, doc);
    const styles = () =>
      [...doc.head.children].map((el) => el.textContent || el.getAttribute('href'));
    expect(styles()).toEqual(['a{}', new URL('/x.css', document.baseURI).href, 'b{}']);
    expect(doc.documentElement.dataset.theme).toBe('dark');
    expect(doc.documentElement.lang).toBe('ko');
    expect(doc.documentElement.style.getPropertyValue('--font-mono')).toBe('Mono');
    expect(doc.documentElement.hasAttribute('stale')).toBe(false);

    const [first] = document.head.querySelectorAll('style');
    if (!first) throw new Error('no style');
    first.textContent = 'a2{}';
    const added = document.createElement('style');
    added.textContent = 'c{}';
    first.after(added);
    document.documentElement.dataset.theme = 'light';
    document.documentElement.removeAttribute('lang');
    await settle();
    expect(styles()).toEqual(['a2{}', 'c{}', new URL('/x.css', document.baseURI).href, 'b{}']);
    expect(doc.documentElement.dataset.theme).toBe('light');
    expect(doc.documentElement.hasAttribute('lang')).toBe(false);
    added.remove();
    await settle();
    expect(styles()).toHaveLength(3);

    mirror.stop();
    first.textContent = 'a3{}';
    document.documentElement.dataset.theme = 'dark';
    await settle();
    expect(styles()[0]).toBe('a2{}');
    expect(doc.documentElement.dataset.theme).toBe('light');
  });

  it('스타일 파일을 다 읽은 뒤에 준비되고, 오지 않으면 기다림을 끝낸다', async () => {
    document.head.innerHTML = '<link rel="stylesheet" href="/x.css">';
    const done = vi.fn();
    const doc = otherWindow().document;
    void mirrorDocument(document, doc).ready.then(done);
    await settle();
    expect(done).not.toHaveBeenCalled();
    doc.querySelector('link')?.dispatchEvent(new Event('load'));
    await settle();
    expect(done).toHaveBeenCalledOnce();

    const late = vi.fn();
    void mirrorDocument(document, otherWindow().document).ready.then(late);
    await settle(1400);
    expect(late).not.toHaveBeenCalled();
    await settle(200);
    expect(late).toHaveBeenCalledOnce();
  });
});

describe('FindPopup', () => {
  it('여는 방법이 없으면 앱 안에 보인다', () => {
    const popup = new FindPopup();
    popup.open();
    expect(popup.getState().kind).toBe('inline');
    popup.close();
    expect(popup.getState().kind).toBe('closed');
  });

  it('창의 문서를 표준 모드로 준비해 열고, 닫은 창이 사라진 뒤에 다시 연다', async () => {
    const p = platform();
    const popup = new FindPopup();
    popup.configure(p.made);
    popup.open();
    popup.open();
    expect(popup.getState().kind).toBe('opening');
    await settle();
    const first = popup.getState();
    if (first.kind !== 'open') throw new Error(first.kind);
    expect(first.window.document.compatMode).toBe('CSS1Compat');
    expect(first.container.ownerDocument).toBe(first.window.document);
    expect(first.window.document.body.matches('[data-find-window]')).toBe(true);
    popup.show();
    expect(p.calls).toEqual(['open', 'show']);

    popup.close();
    popup.open();
    await settle(500);
    expect(popup.getState().kind).toBe('opening');
    expect(p.calls).toEqual(['open', 'show', 'close']);
    p.finish();
    await settle();
    const second = popup.getState();
    expect(second.kind === 'open' && second.window !== first.window).toBe(true);
  });

  it('여는 중에 닫으면 열지 않거나 연 창을 없앤다', async () => {
    const p = platform();
    const popup = new FindPopup();
    popup.configure(p.made);
    popup.open();
    popup.close();
    await settle();
    expect(p.calls).toEqual([]);

    document.head.innerHTML = '<link rel="stylesheet" href="/x.css">';
    popup.open();
    await settle();
    expect(p.calls).toEqual(['open']);
    popup.close();
    await settle(2000);
    expect(p.calls).toEqual(['open', 'close']);
    expect(popup.getState().kind).toBe('closed');
  });

  it('열지 못하면 몇 번 더 해 보고 앱 안에 보인다', async () => {
    let left = 2;
    const p = platform(() => (left-- > 0 ? null : otherWindow()));
    const popup = new FindPopup();
    popup.configure(p.made);
    popup.open();
    await settle(400);
    expect(popup.getState().kind).toBe('open');
    expect(p.calls).toEqual(['open', 'open', 'open']);

    const never = platform(() => null);
    const other = new FindPopup();
    other.configure(never.made);
    other.open();
    await settle(1000);
    expect(other.getState().kind).toBe('inline');
    expect(never.calls).toEqual(Array(5).fill('open'));
  });

  it('문서를 만질 수 없는 창이면 없애고 앱 안에 보인다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const p = platform(
      () =>
        ({
          get document(): Document {
            throw new Error('cross-origin');
          },
        }) as unknown as Window,
    );
    const popup = new FindPopup();
    popup.configure(p.made);
    popup.open();
    await settle();
    expect(popup.getState().kind).toBe('inline');
    expect(p.calls).toEqual(['open', 'close']);
    error.mockRestore();
  });

  it('사용자가 닫으면 알리고, 코드가 닫은 것은 알리지 않는다', async () => {
    const p = platform();
    const popup = new FindPopup();
    const lost = vi.fn();
    popup.configure(p.made);
    popup.onLost(lost);
    popup.open();
    await settle();
    p.closedByUser();
    expect(lost).toHaveBeenCalledOnce();
    expect(popup.getState().kind).toBe('closed');
    expect(p.calls).toEqual(['open']);
    popup.open();
    await settle();
    popup.close();
    p.closedByUser();
    expect(lost).toHaveBeenCalledOnce();
  });
});

describe('nativePopup', () => {
  it('남은 창을 없애고 시작하며, 닫기는 창이 사라졌다는 알림까지 기다린다', async () => {
    const client = {
      findWindowShow: vi.fn(async () => {}),
      findWindowClose: vi.fn(async () => false),
      findWindowRestack: vi.fn(async () => {}),
      mainWindowFocus: vi.fn(async () => {}),
    };
    const native = await nativePopup(client);
    expect(client.findWindowClose).toHaveBeenCalledOnce();
    // 메인을 최소화하거나 되돌리면 찾기 창도 맞춘다
    document.dispatchEvent(new Event('visibilitychange'));
    expect(client.findWindowRestack).toHaveBeenCalledOnce();
    const gone = fixture.listeners.get('mgit-find-window-closed');
    const lost = vi.fn();
    native.onClosed(lost);
    gone?.();
    expect(lost).toHaveBeenCalledOnce();
    const left = vi.fn();
    native.onBlurred(left);
    fixture.listeners.get('mgit-find-window-blurred')?.();
    expect(left).toHaveBeenCalledOnce();

    client.findWindowClose.mockResolvedValue(true);
    const closed = vi.fn();
    void native.close().then(closed);
    await settle();
    expect(closed).not.toHaveBeenCalled();
    gone?.();
    await settle();
    expect(closed).toHaveBeenCalledOnce();
    expect(lost).toHaveBeenCalledOnce();
    // 알림이 오지 않아도 멈추지 않는다
    void native.close().then(closed);
    await settle(1500);
    expect(closed).toHaveBeenCalledTimes(2);
    // 닫기가 끝난 뒤의 알림은 다시 사용자의 것이다
    gone?.();
    expect(lost).toHaveBeenCalledTimes(2);
  });
});

describe('app-windows', () => {
  it('포커스가 있는 창의 문서와 요소를 명령의 대상으로 본다', () => {
    const mine = document.createElement('input');
    document.body.append(mine);
    mine.focus();
    const other = otherWindow();
    const field = other.document.createElement('input');
    other.document.body.append(field);
    expect(commandTarget()).toBe(mine);
    setSatellite({ window: other, raiseMain: () => {} });
    const focus = vi.spyOn(other.document, 'hasFocus').mockReturnValue(true);
    field.focus();
    expect(focusedDocument()).toBe(other.document);
    expect(field instanceof HTMLElement).toBe(false);
    expect(isHtmlElement(field)).toBe(true);
    expect(commandTarget()).toBe(field);
    expect(timerWindow()).toBe(other);
    focus.mockReturnValue(false);
    // iframe 은 메인의 포커스를 가져가지만 따로 열린 창은 그렇지 않다
    mine.focus();
    expect(commandTarget()).toBe(mine);
    setSatellite(null);
    expect(timerWindow()).toBe(window);
    expect(isHtmlElement(document)).toBe(false);
    expect(isHtmlElement(null)).toBe(false);
  });

  it('다른 창의 키를 앱 전역 키 처리기에 넘긴다', () => {
    const handler = vi.fn();
    const off = setAppKeyHandler(handler);
    const event = new KeyboardEvent('keydown', { key: 'x' });
    sendAppKey(event);
    expect(handler).toHaveBeenCalledWith(event);
    off();
    sendAppKey(event);
    expect(handler).toHaveBeenCalledOnce();
  });
});

describe('찾기 창(OS 창)의 전역 키', () => {
  /** 동작 하나 */
  const action = (id: string, shortcut: string) => ({
    id,
    title: id,
    group: 'view' as const,
    shortcut,
    enabled: true,
    input: 'allow' as const,
    run: vi.fn(),
  });
  /** 전역 키 문맥 */
  const context = (actions: ReturnType<typeof action>[]) =>
    ({
      actions,
      openPalette: vi.fn(),
      searchOpen: false,
      closeSearch: vi.fn(),
      activeDoc: 'diff',
      closeActiveDoc: vi.fn(),
    }) as unknown as GlobalKeyContext;
  /** 다른 창의 요소에서 누른 키 */
  const press = (ctx: GlobalKeyContext, target: HTMLElement, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.addEventListener('keydown', (e) => handleGlobalKey(e as KeyboardEvent, ctx), {
      once: true,
    });
    target.dispatchEvent(event);
    return event;
  };

  it('찾기 창에 둔 명령만 실행하고, 메인에 보이는 명령이면 메인을 앞으로 가져온다', () => {
    const raise = vi.fn();
    const other = otherWindow();
    other.document.body.dataset.findWindow = '';
    setSatellite({ window: other, raiseMain: raise });
    const open = action('workspace.quickOpen', 'f6');
    const zoom = action('editor.zoomIn', 'f7');
    const close = action('repo.close', 'f8');
    const ctx = context([open, zoom, close]);
    press(ctx, other.document.body, { key: 'F6' });
    expect(open.run).toHaveBeenCalledOnce();
    expect(raise).toHaveBeenCalledOnce();
    press(ctx, other.document.body, { key: 'F7' });
    expect(zoom.run).toHaveBeenCalledOnce();
    expect(raise).toHaveBeenCalledOnce();
    const event = press(ctx, other.document.body, { key: 'F8' });
    expect(close.run).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
    press(ctx, other.document.body, { key: 'Escape' });
    expect(ctx.closeActiveDoc).not.toHaveBeenCalled();
  });

  it('⌘⇧K 는 Push 를 실행하지 않고 메인도 앞으로 가져오지 않는다', () => {
    const raise = vi.fn();
    const other = otherWindow();
    other.document.body.dataset.findWindow = '';
    other.document.body.innerHTML = '<input><button></button><div class="cm-content"></div>';
    setSatellite({ window: other, raiseMain: raise });
    const push = {
      ...action('sync.push', defaultShortcut('sync.push') ?? ''),
      input: 'writing' as const,
    };
    const ctx = { ...context([]), actions: [push] } as GlobalKeyContext;
    for (const selector of ['input', 'button', '.cm-content']) {
      const target = other.document.querySelector(selector) as HTMLElement;
      press(ctx, target, { key: 'K', ctrlKey: true, shiftKey: true });
    }
    expect(push.run).not.toHaveBeenCalled();
    expect(raise).not.toHaveBeenCalled();
  });

  it('어느 쪽 문서든 모달이 떠 있으면 건드리지 않는다', () => {
    const other = otherWindow();
    other.document.body.dataset.findWindow = '';
    const open = action('workspace.quickOpen', 'f6');
    const ctx = context([open]);
    other.document.body.innerHTML = '<dialog open></dialog>';
    press(ctx, other.document.body, { key: 'F6' });
    other.document.body.innerHTML = '<div role="menu"></div>';
    press(ctx, other.document.body, { key: 'F6' });
    other.document.body.innerHTML = '';
    document.body.insertAdjacentHTML('beforeend', '<div data-find-modal></div>');
    expect(isModalOpen()).toBe(true);
    press(ctx, other.document.body, { key: 'F6' });
    expect(open.run).not.toHaveBeenCalled();
    document.querySelector('[data-find-modal]')?.remove();
    press(ctx, other.document.body, { key: 'F6' });
    expect(open.run).toHaveBeenCalledOnce();
    raiseMain();
  });
});

describe('FindWindow 가 OS 창에 그린다', () => {
  let p: ReturnType<typeof platform>;
  /** 열린 창 */
  const popup = () => {
    const state = findPopup.getState();
    if (state.kind !== 'open') throw new Error(state.kind);
    return state.window;
  };
  const inside = () => within(popup().document.body);
  const isOpen = () => useFindWindow.getState().open;
  /** 그리고 연다 */
  const show = async (parent: (child: React.ReactNode) => React.ReactNode = (child) => child) => {
    const rendered = render(parent(<FindWindow />));
    act(() => useFindWindow.getState().show(1));
    await settle();
    return rendered;
  };
  beforeEach(() => {
    p = platform();
    findPopup.configure(p.made);
  });
  afterEach(() => {
    act(() => useFindWindow.getState().close(false));
    p.finish();
  });

  it('메인이 아니라 새 창의 문서에 그리고 제목·포커스를 준다. 창 틀의 조작은 OS 의 것이다', async () => {
    await show();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const dialog = inside().getByRole('dialog', { name: t.title });
    expect(dialog.hasAttribute('data-os')).toBe(true);
    expect(dialog.getAttribute('style')).toBeNull();
    expect(inside().queryByRole('button', { name: t.close })).toBeNull();
    expect(dialog.querySelector('[data-edge]')).toBeNull();
    expect(popup().document.title).toBe(`${t.title} — workspace`);
    expect(popup().document.activeElement).toBe(inside().getByRole('combobox', { name: t.query }));
    expect(p.calls).toContain('show');
    act(() => fixture.app.setState({ activeSessionId: 1 }));
    act(() => useFindWindow.getState().show(1));
    expect(p.calls.filter((c) => c === 'show')).toHaveLength(2);
  });

  it('검색하고 결과를 열면 메인을 앞으로 가져오고 닫는다. 핀이면 닫지 않고, 남기기는 메인을 부르지 않는다', async () => {
    await show();
    const query = () => inside().getByRole('combobox', { name: t.query });
    fireEvent.change(query(), { target: { value: 'foo' } });
    await settle(150);
    expect(fixture.search).toHaveBeenCalledOnce();
    expect(query().getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(query(), { key: 'Enter', metaKey: true, ctrlKey: true });
    await settle();
    expect(isOpen()).toBe(true);
    expect(p.calls).not.toContain('raise');
    act(() => useFindWindow.getState().setPinned(true));
    fireEvent.keyDown(query(), { key: 'Enter' });
    await settle();
    expect(isOpen()).toBe(true);
    expect(p.calls.filter((c) => c === 'raise')).toHaveLength(1);
    act(() => useFindWindow.getState().setPinned(false));
    fireEvent.keyDown(query(), { key: 'Enter' });
    await settle();
    expect(isOpen()).toBe(false);
    expect(p.calls.filter((c) => c === 'raise')).toHaveLength(2);
    expect(p.calls.at(-1)).toBe('close');
  });

  it('Esc 와 "탭 닫기" 키는 이 창만 닫는다', async () => {
    await show();
    const dialog = inside().getByRole('dialog', { name: t.title });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(isOpen()).toBe(false);
    p.finish();
    act(() => useFindWindow.getState().show(1));
    await settle();
    fireEvent.keyDown(inside().getByRole('dialog', { name: t.title }), {
      key: 'w',
      metaKey: true,
      ctrlKey: false,
    });
    fireEvent.keyDown(inside().queryByRole('dialog', { name: t.title }) ?? dialog, {
      key: 'w',
      ctrlKey: true,
    });
    expect(isOpen()).toBe(false);
  });

  it('메인을 누르면 닫고, 핀이거나 새 창을 누르면 그대로 둔다', async () => {
    await show();
    fireEvent.pointerDown(inside().getByRole('dialog', { name: t.title }));
    expect(isOpen()).toBe(true);
    act(() => useFindWindow.getState().setPinned(true));
    fireEvent.pointerDown(document.body);
    expect(isOpen()).toBe(true);
    act(() => useFindWindow.getState().setPinned(false));
    fireEvent.pointerDown(document.body);
    expect(isOpen()).toBe(false);
  });

  it('핀이 없으면 포커스를 잃을 때 닫고, 핀이면 그대로 둔다', async () => {
    await show();
    act(() => useFindWindow.getState().setPinned(true));
    act(() => p.blur());
    expect(isOpen()).toBe(true);
    act(() => useFindWindow.getState().setPinned(false));
    act(() => p.blur());
    expect(isOpen()).toBe(false);
    expect(p.calls.at(-1)).toBe('close');
    // 닫힌 뒤에 늦게 온 알림은 아무것도 하지 않는다
    p.finish();
    act(() => p.blur());
    act(() => useFindWindow.getState().show(1));
    await settle();
    expect(isOpen()).toBe(true);
  });

  it('바꾸기를 보는 동안 메인이 포커스를 받으면 찾기 창으로 돌아온다', async () => {
    await show();
    act(() => useFindWindow.getState().setPanel(1, { replaceOpen: true }));
    fireEvent.change(inside().getByRole('combobox', { name: t.query }), {
      target: { value: 'foo' },
    });
    fireEvent.click(inside().getByRole('button', { name: S.workspaceSearch.replaceOpen }));
    const before = p.calls.filter((c) => c === 'show').length;
    act(() => p.blur());
    act(() => void window.dispatchEvent(new Event('focus')));
    await settle(200);
    expect(isOpen()).toBe(true);
    expect(p.calls.filter((c) => c === 'show')).toHaveLength(before + 1);
  });

  it('사용자가 창을 닫으면 닫힌 상태가 되고 다시 열면 조건이 남아 있다', async () => {
    await show();
    fireEvent.change(inside().getByRole('combobox', { name: t.query }), {
      target: { value: 'kept' },
    });
    act(() => p.closedByUser());
    expect(isOpen()).toBe(false);
    act(() => useFindWindow.getState().show(1));
    await settle();
    expect(inside().getByRole<HTMLInputElement>('combobox', { name: t.query }).value).toBe('kept');
  });

  it('우클릭은 메인으로 번지지 않고 글 쓰는 칸에서만 OS 메뉴를 쓴다', async () => {
    const menu = vi.fn();
    await show((child) => (
      // biome-ignore lint/a11y/noStaticElementInteractions: 번지는지 본다
      <div onContextMenu={menu}>{child}</div>
    ));
    const dialog = inside().getByRole('dialog', { name: t.title });
    expect(fireEvent.contextMenu(dialog)).toBe(false);
    expect(fireEvent.contextMenu(inside().getByRole('combobox', { name: t.query }))).toBe(true);
    expect(menu).not.toHaveBeenCalled();
  });

  it('처리하지 않은 키는 앱 전역 키로 넘긴다', async () => {
    const handler = vi.fn();
    const off = setAppKeyHandler(handler);
    await show();
    fireEvent.keyDown(inside().getByRole('dialog', { name: t.title }), { key: 'F6' });
    expect(handler).toHaveBeenCalledOnce();
    // 빈 곳(body)에서 누른 키도
    fireEvent.keyDown(popup().document.body, { key: 'F7' });
    expect(handler).toHaveBeenCalledTimes(2);
    off();
  });

  it('바꾸기 대화상자가 떠 있는 동안 메인을 덮고, 메인을 눌러도 닫지 않고 찾기 창으로 돌아온다', async () => {
    await show();
    act(() => useFindWindow.getState().setPanel(1, { replaceOpen: true }));
    fireEvent.change(inside().getByRole('combobox', { name: t.query }), {
      target: { value: 'foo' },
    });
    fireEvent.click(inside().getByRole('button', { name: S.workspaceSearch.replaceOpen }));
    expect(inside().getByRole('dialog', { name: 'replace' })).toBeTruthy();
    const veil = document.querySelector('[data-find-modal]');
    if (!veil) throw new Error('no veil');
    expect(isModalOpen()).toBe(true);
    const before = p.calls.filter((c) => c === 'show').length;
    fireEvent.pointerDown(veil);
    expect(isOpen()).toBe(true);
    expect(p.calls.filter((c) => c === 'show')).toHaveLength(before + 1);
    fireEvent.click(inside().getByRole('button', { name: 'done' }));
    expect(document.querySelector('[data-find-modal]')).toBeNull();
    fireEvent.pointerDown(document.body);
    expect(isOpen()).toBe(false);
  });

  it('메인에 저장 확인이 뜨면 가리지 않게 닫는다', async () => {
    await show();
    act(() => useFileCloseStore.setState({ pending: { paths: ['a'], resolve: () => {} } }));
    expect(isOpen()).toBe(false);
  });

  it('최근 검색은 새 창 안의 목록에서 고른다', async () => {
    act(() => useFindWindow.setState({ queries: ['first', 'second'] }));
    await show();
    fireEvent.click(inside().getByRole('button', { name: t.history }));
    const items = inside().getAllByRole('menuitem');
    expect(popup().document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0] as HTMLElement, { key: 'ArrowDown' });
    expect(popup().document.activeElement).toBe(items[1]);
    fireEvent.click(items[1] as HTMLElement);
    expect(inside().queryByRole('menu')).toBeNull();
    const query = inside().getByRole<HTMLInputElement>('combobox', { name: t.query });
    expect(query.value).toBe('second');
    expect(popup().document.activeElement).toBe(query);
    fireEvent.click(inside().getByRole('button', { name: t.history }));
    fireEvent.keyDown(inside().getByRole('menu'), { key: 'Escape' });
    expect(inside().queryByRole('menu')).toBeNull();
    expect(isOpen()).toBe(true);
    fireEvent.click(inside().getByRole('button', { name: t.history }));
    expect(inside().getByRole('menu')).toBeTruthy();
    // 나누기 손잡이(jsdom 에서는 0,0)에서 먼 곳을 누른다
    fireEvent.pointerDown(inside().getByRole('dialog', { name: t.title }), {
      clientX: 900,
      clientY: 900,
    });
    expect(inside().queryByRole('menu')).toBeNull();
  });

  it('다시 마운트해도 창을 여닫지 않는다 (언어 변경)', async () => {
    const { unmount } = await show();
    const before = popup();
    unmount();
    render(<FindWindow />);
    await settle();
    expect(popup()).toBe(before);
    expect(p.calls.filter((c) => c !== 'show')).toEqual(['open']);
    expect(inside().getByRole('dialog', { name: t.title })).toBeTruthy();
  });
});
