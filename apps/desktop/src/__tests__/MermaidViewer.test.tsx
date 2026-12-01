import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MermaidViewer } from '../features/workspace/markdown/MermaidViewer';
import { useAppStore } from '../store';
import { getEditorPreferences } from '../store/editor-preferences';
import { installDialogStub, removeDialogStub } from './dialog-stub';

/** jsdom 에는 배치가 없다. 보이는 영역 832×632, 이미지 1600×600 (맞춤 50%) */
const NATURAL = { width: 1600, height: 600 };
beforeEach(() => {
  installDialogStub();
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(832);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(632);
  Object.assign(Element.prototype, {
    scrollBy: vi.fn(function scrollBy(this: Element, x: number, y: number) {
      this.scrollLeft += x;
      this.scrollTop += y;
    }),
  });
  HTMLElement.prototype.setPointerCapture = vi.fn();
});
afterEach(() => {
  cleanup();
  removeDialogStub();
  vi.restoreAllMocks();
  vi.useRealTimers();
  Reflect.deleteProperty(Element.prototype, 'scrollBy');
  Reflect.deleteProperty(HTMLElement.prototype, 'setPointerCapture');
  useAppStore.setState({ shortcutOverrides: {} });
});

/** 이미지의 고유 크기를 정해 불러온 것으로 만든다 */
function load(size = NATURAL): HTMLImageElement {
  const image = screen.getByRole('img', { hidden: true }) as HTMLImageElement;
  Object.defineProperty(image, 'naturalWidth', { value: size.width, configurable: true });
  Object.defineProperty(image, 'naturalHeight', { value: size.height, configurable: true });
  fireEvent.load(image);
  return image;
}

/** 열린 뷰어 */
function open(url = 'data:image/svg+xml,one') {
  const onClose = vi.fn();
  const view = render(
    <div data-testid="owner">
      <MermaidViewer url={url} onClose={onClose} />
    </div>,
  );
  const image = load();
  const viewport = image.parentElement as HTMLElement;
  const dialog = document.querySelector('dialog') as HTMLDialogElement;
  const press = (key: string, init: KeyboardEventInit = {}) =>
    fireEvent.keyDown(viewport, { key, ...init });
  const percent = () =>
    Number(
      /(\d+)%\)$/.exec(screen.getByRole('button', { name: /\(\d+%\)$/ }).ariaLabel ?? '')?.[1],
    );
  return { ...view, onClose, image, viewport, dialog, press, percent };
}

/** 취소할 수 있는 원시 이벤트를 보낸다 */
function send(target: Element, event: Event): Event {
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

const wheel = (init: WheelEventInit) =>
  new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });

/** WebKit 핀치 이벤트 */
const gesture = (type: string, scale: number) =>
  Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    scale,
    clientX: 400,
    clientY: 300,
  });

describe('다이어그램 크게 보기', () => {
  it('body 의 모달로 열려 전체가 보이고 보기 영역이 포커스를 받는다', () => {
    const { dialog, image, viewport, percent, getByTestId } = open();
    // 본문의 CSS zoom 을 물려받지 않게 body 에 그린다
    expect(dialog.parentElement).toBe(document.body);
    expect(getByTestId('owner').contains(dialog)).toBe(false);
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(document.activeElement).toBe(viewport);
    expect(percent()).toBe(50);
    expect([image.style.width, image.style.height]).toEqual(['800px', '300px']);
    const title = document.getElementById(dialog.getAttribute('aria-labelledby') ?? '');
    expect(title?.textContent).toBe(S.markdown.diagram);
    expect(document.querySelector('svg')).toBeNull();
  });

  it('그림을 읽기 전에는 보이지 않는다', () => {
    render(<MermaidViewer url="data:image/svg+xml,x" onClose={() => {}} />);
    const image = screen.getByRole('img', { hidden: true });
    expect(image.hasAttribute('data-ready')).toBe(false);
    load();
    expect(image.hasAttribute('data-ready')).toBe(true);
  });

  it('키와 단추로 단계·100%·맞춤을 오가고 한도에서 멈춘다', () => {
    const { press, percent } = open();
    press('1');
    expect(percent()).toBe(100);
    press('+', { shiftKey: true });
    expect(percent()).toBe(125);
    press('-');
    expect(percent()).toBe(100);
    for (let i = 0; i < 12; i += 1) press('=');
    expect(percent()).toBe(400);
    for (let i = 0; i < 20; i += 1) press('_', { shiftKey: true });
    expect(percent()).toBe(10);
    press('0');
    expect(percent()).toBe(50);
    fireEvent.click(screen.getByRole('button', { name: S.fileEditor.zoomIn }));
    expect(percent()).toBe(75);
    fireEvent.click(screen.getByRole('button', { name: S.fileEditor.zoomOut }));
    expect(percent()).toBe(50);
    fireEvent.click(screen.getByRole('button', { name: /\(\d+%\)$/ }));
    expect(percent()).toBe(100);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.viewerFit }));
    expect(percent()).toBe(50);
  });

  it('앱의 확대·축소 키(⌘=·⌘-)도 한 단계씩 움직여 한도에서 멈추고, 밖으로 흘리거나 편집기 배율을 바꾸지 않는다', () => {
    const { viewport, press, percent } = open();
    const editorZoom = getEditorPreferences().zoomPercent;
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    const zoomKey = (key: string) =>
      send(
        viewport,
        new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true }),
      );
    expect(zoomKey('=').defaultPrevented).toBe(true);
    expect(percent()).toBe(75);
    expect(zoomKey('-').defaultPrevented).toBe(true);
    expect(percent()).toBe(50);
    press('1');
    zoomKey('=');
    expect(percent()).toBe(125);
    for (let i = 0; i < 12; i += 1) zoomKey('=');
    expect(percent()).toBe(400);
    for (let i = 0; i < 20; i += 1) zoomKey('-');
    expect(percent()).toBe(10);
    // 한도에서도 키를 먹어 웹뷰·편집기가 확대하지 않는다
    expect(zoomKey('-').defaultPrevented).toBe(true);
    window.removeEventListener('keydown', outside);
    // 맨 글자 키 `1` 만 지나갔다
    expect(outside.mock.calls.map(([event]) => event.key)).toEqual(['1']);
    expect(getEditorPreferences().zoomPercent).toBe(editorZoom);
  });

  it('확대·축소 키를 재지정하면 새 키만 받고, 해제하면 맨 글자 키만 받는다', () => {
    const { press, percent } = open();
    act(() =>
      useAppStore.setState({
        shortcutOverrides: { 'editor.zoomIn': 'mod+shift+x', 'editor.zoomOut': 'mod+alt+y' },
      }),
    );
    expect(press('=', { ctrlKey: true })).toBe(true);
    expect(percent()).toBe(50);
    expect(press('X', { ctrlKey: true, shiftKey: true })).toBe(false);
    expect(percent()).toBe(75);
    expect(press('-', { ctrlKey: true })).toBe(true);
    expect(percent()).toBe(75);
    expect(press('y', { ctrlKey: true, altKey: true })).toBe(false);
    expect(percent()).toBe(50);
    act(() =>
      useAppStore.setState({
        shortcutOverrides: { 'editor.zoomIn': null, 'editor.zoomOut': null },
      }),
    );
    for (const [key, init] of [
      ['=', { ctrlKey: true }],
      ['-', { ctrlKey: true }],
      ['X', { ctrlKey: true, shiftKey: true }],
      ['y', { ctrlKey: true, altKey: true }],
    ] as const) {
      expect(press(key, init)).toBe(true);
      expect(percent()).toBe(50);
    }
    press('=');
    expect(percent()).toBe(75);
    press('-');
    expect(percent()).toBe(50);
  });

  it('확대·축소 단추의 툴팁에 맨 글자 키와 유효 키를 함께 적고, 해제하면 맨 글자 키만 적는다', () => {
    open();
    const titles = () =>
      [S.fileEditor.zoomOut, S.fileEditor.zoomIn].map(
        (name) => screen.getByRole('button', { name }).title,
      );
    expect(titles()).toEqual([
      `${S.fileEditor.zoomOut} (−, Ctrl+-)`,
      `${S.fileEditor.zoomIn} (+, Ctrl+=)`,
    ]);
    act(() =>
      useAppStore.setState({
        shortcutOverrides: { 'editor.zoomIn': 'mod+shift+x', 'editor.zoomOut': null },
      }),
    );
    expect(titles()).toEqual([
      `${S.fileEditor.zoomOut} (−)`,
      `${S.fileEditor.zoomIn} (+, Ctrl+Shift+X)`,
    ]);
  });

  it('그 밖의 수정키 조합과 추가 수정키는 무시하고, 한글 조합 중의 키도 받지 않는다', () => {
    const { press, percent } = open();
    const ignored: [string, KeyboardEventInit][] = [
      // mod 는 여기서 Ctrl 이다. `=`·`-` 의 Ctrl 은 확대·축소 키라 뺀다
      ...['+', '0', '1', 'ArrowRight'].map((key): [string, KeyboardEventInit] => [
        key,
        { ctrlKey: true },
      ]),
      ...['+', '=', '-', '0', '1', 'ArrowRight'].flatMap((key): [string, KeyboardEventInit][] => [
        [key, { metaKey: true }],
        [key, { altKey: true }],
      ]),
      ['+', { ctrlKey: true, shiftKey: true }],
      ['_', { ctrlKey: true, shiftKey: true }],
      ...['=', '-'].flatMap((key): [string, KeyboardEventInit][] => [
        [key, { ctrlKey: true, altKey: true }],
        [key, { ctrlKey: true, metaKey: true }],
        [key, { ctrlKey: true, isComposing: true }],
        [key, { ctrlKey: true, keyCode: 229 }],
      ]),
      ['1', { isComposing: true }],
    ];
    for (const [key, init] of ignored) {
      expect(press(key, init), `${key} ${JSON.stringify(init)}`).toBe(true);
      expect(percent(), `${key} ${JSON.stringify(init)}`).toBe(50);
    }
    expect(Element.prototype.scrollBy).not.toHaveBeenCalled();
  });

  it('방향키와 PageUp·PageDown 으로 움직인다', () => {
    const { press, viewport } = open();
    press('1');
    viewport.scrollLeft = 100;
    viewport.scrollTop = 100;
    press('ArrowRight');
    press('ArrowDown');
    expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([160, 160]);
    press('PageDown');
    expect(viewport.scrollTop).toBeCloseTo(160 + 632 * 0.9, 5);
    press('PageUp');
    press('ArrowLeft');
    press('ArrowUp');
    expect([viewport.scrollLeft, Math.round(viewport.scrollTop)]).toEqual([100, 100]);
  });

  it('⌘·Ctrl 휠은 배율을 바꾸고 기본 동작을 막지만, 일반 휠은 스크롤에 맡긴다', () => {
    const { viewport, percent } = open();
    expect(send(viewport, wheel({ deltaY: -40 })).defaultPrevented).toBe(false);
    expect(percent()).toBe(50);
    expect(send(viewport, wheel({ deltaY: -40, ctrlKey: true })).defaultPrevented).toBe(true);
    const zoomed = percent();
    expect(zoomed).toBeGreaterThan(50);
    expect(send(viewport, wheel({ deltaY: 40, metaKey: true })).defaultPrevented).toBe(true);
    expect(percent()).toBe(50);
  });

  it('휠 확대는 포인터 아래 지점을 지킨다', () => {
    const { press, viewport, image } = open();
    press('1');
    viewport.scrollLeft = 300;
    const at = () => (viewport.scrollLeft + 200) / (Number.parseFloat(image.style.width) / 1600);
    const before = at();
    for (let i = 0; i < 5; i += 1)
      send(viewport, wheel({ deltaY: -10, ctrlKey: true, clientX: 200, clientY: 300 }));
    expect(Math.abs(at() - before)).toBeLessThan(2);
  });

  it('핀치는 시작할 때의 배율에 곱하고, 핀치 중의 휠은 무시하며, 끝나면 다시 받는다', () => {
    const { viewport, press, percent } = open();
    press('1');
    expect(send(viewport, gesture('gesturestart', 1)).defaultPrevented).toBe(true);
    send(viewport, gesture('gesturechange', 1.5));
    expect(percent()).toBe(150);
    expect(send(viewport, wheel({ deltaY: -40, ctrlKey: true })).defaultPrevented).toBe(true);
    expect(send(viewport, wheel({ deltaY: 40 })).defaultPrevented).toBe(true);
    expect(percent()).toBe(150);
    send(viewport, gesture('gesturechange', 2));
    expect(percent()).toBe(200);
    send(viewport, gesture('gestureend', 2));
    send(viewport, wheel({ deltaY: 40, ctrlKey: true }));
    expect(percent()).toBeLessThan(200);
  });

  it('왼쪽 단추로 끌어 움직이고, 다른 단추와 스크롤 막대는 끌지 않는다', () => {
    const { press, viewport } = open();
    press('1');
    viewport.scrollLeft = 300;
    fireEvent.pointerDown(viewport, { button: 2, clientX: 400, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(viewport, { clientX: 300, clientY: 300, pointerId: 1 });
    expect(viewport.scrollLeft).toBe(300);
    fireEvent.pointerDown(viewport, { button: 0, clientX: 840, clientY: 300, pointerId: 1 });
    fireEvent.pointerMove(viewport, { clientX: 300, clientY: 300, pointerId: 1 });
    expect(viewport.scrollLeft).toBe(300);
    fireEvent.pointerDown(viewport, { button: 0, clientX: 400, clientY: 300, pointerId: 1 });
    expect(viewport.hasAttribute('data-dragging')).toBe(true);
    fireEvent.pointerMove(viewport, { clientX: 350, clientY: 300, pointerId: 1 });
    expect(viewport.scrollLeft).toBe(350);
    fireEvent.pointerUp(viewport, { pointerId: 1 });
    expect(viewport.hasAttribute('data-dragging')).toBe(false);
    fireEvent.pointerMove(viewport, { clientX: 100, clientY: 300, pointerId: 1 });
    expect(viewport.scrollLeft).toBe(350);
  });

  it('더블클릭은 맞춤과 100% 를 오간다', () => {
    const { viewport, press, percent } = open();
    fireEvent.doubleClick(viewport, { clientX: 400, clientY: 300 });
    expect(percent()).toBe(100);
    fireEvent.doubleClick(viewport, { clientX: 400, clientY: 300 });
    expect(percent()).toBe(50);
    press('+');
    fireEvent.doubleClick(viewport, { clientX: 400, clientY: 300 });
    expect(percent()).toBe(50);
  });

  it('닫기 단추와 탭 닫기 키(재지정 포함)로 닫고, 그 키를 밖으로 흘리지 않는다', () => {
    const { onClose, viewport, press, dialog } = open();
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    const event = new KeyboardEvent('keydown', {
      key: 'w',
      ctrlKey: true,
      metaKey: false,
      bubbles: true,
      cancelable: true,
    });
    send(viewport, event);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(outside).not.toHaveBeenCalled();
    act(() => useAppStore.setState({ shortcutOverrides: { 'repo.close': 'mod+shift+x' } }));
    press('w', { ctrlKey: true });
    expect(onClose).toHaveBeenCalledTimes(1);
    press('X', { ctrlKey: true, shiftKey: true });
    expect(onClose).toHaveBeenCalledTimes(2);
    window.removeEventListener('keydown', outside);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.viewerClose }));
    expect(onClose).toHaveBeenCalledTimes(3);
    // 바탕을 눌러도 닫히지 않는다
    fireEvent.mouseDown(dialog);
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(3);
    // Esc 는 브라우저가 dialog 를 닫고 close 이벤트로 알린다
    fireEvent(dialog, new Event('close'));
    expect(onClose).toHaveBeenCalledTimes(4);
  });

  it('단추를 눌러도 포커스를 잃지 않고, 우클릭은 바깥 메뉴로 올라가지 않는다', () => {
    const onContextMenu = vi.fn();
    render(
      // biome-ignore lint/a11y/noStaticElementInteractions: 바깥 영역으로 올라가는지 보는 픽스처다.
      <div onContextMenu={onContextMenu}>
        <MermaidViewer url="data:image/svg+xml,x" onClose={() => {}} />
      </div>,
    );
    const viewport = load().parentElement as HTMLElement;
    expect(fireEvent.mouseDown(screen.getByRole('button', { name: S.markdown.viewerFit }))).toBe(
      false,
    );
    expect(fireEvent.mouseDown(viewport)).toBe(true);
    expect(fireEvent.contextMenu(viewport)).toBe(false);
    expect(onContextMenu).not.toHaveBeenCalled();
  });

  it('그림이 바뀌어도 배율과 위치를 지킨다', () => {
    const { rerender, press, viewport, percent, image } = open();
    press('1');
    press('+');
    viewport.scrollLeft = 210;
    viewport.scrollTop = 90;
    rerender(
      <div data-testid="owner">
        <MermaidViewer url="data:image/svg+xml,two" onClose={() => {}} />
      </div>,
    );
    load({ width: 1800, height: 700 });
    expect(screen.getByRole('img', { hidden: true })).toBe(image);
    expect(image.getAttribute('src')).toBe('data:image/svg+xml,two');
    expect(percent()).toBe(125);
    expect(image.style.width).toBe('2250px');
    expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([210, 90]);
  });

  it('맞춤을 보는 동안 그림 크기가 바뀌면 다시 맞춘다', () => {
    const { percent } = open();
    load({ width: 3200, height: 600 });
    expect(percent()).toBe(25);
  });

  it('배율은 멈춘 뒤 400ms 에 마지막 값만 알리고, 열 때는 알리지 않는다', () => {
    vi.useFakeTimers();
    const { press } = open();
    const status = screen.getByRole('status', { hidden: true });
    act(() => vi.advanceTimersByTime(1000));
    expect(status.textContent).toBe('');
    press('1');
    act(() => vi.advanceTimersByTime(300));
    press('+');
    act(() => vi.advanceTimersByTime(399));
    expect(status.textContent).toBe('');
    act(() => vi.advanceTimersByTime(1));
    expect(status.textContent).toBe(S.markdown.viewerStatus(125));
  });

  it('움직임 효과를 쓰지 않는다', () => {
    const { press } = open();
    press('1');
    press('ArrowRight');
    expect(Element.prototype.scrollBy).toHaveBeenCalledWith(60, 0);
  });
});
