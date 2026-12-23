// 이미지 뷰어 부품: 맞춤·단계 확대·정보 표시·그리지 못하는 그림·화소 표시·배율 기억·배율 명령
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';
import { defaultShortcut } from '../command-keymap';
import { executeCommand } from '../command-registry';
import { ImageView, type ImageViewProps } from '../features/workspace/image/ImageView';
import { handleGlobalKey } from '../global-keys';
import { getEditorPreferences } from '../store/editor-preferences';

/** jsdom 에는 배치가 없다. 보이는 영역 832×632, 이미지 1600×600 (맞춤 50%) */
const NATURAL = { width: 1600, height: 600 };
beforeEach(() => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(832);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(632);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 이미지의 고유 크기를 정해 불러온 것으로 만든다 */
function load(size = NATURAL): HTMLImageElement {
  const image = screen.getByRole<HTMLImageElement>('img');
  Object.defineProperty(image, 'naturalWidth', { value: size.width, configurable: true });
  Object.defineProperty(image, 'naturalHeight', { value: size.height, configurable: true });
  fireEvent.load(image);
  return image;
}

const PNG = { src: 'data:image/png;base64,one', mime: 'image/png' };

/** 불러온 그림을 보이는 뷰어 */
function open(props: Partial<ImageViewProps> = {}, size = NATURAL) {
  const view = render(<ImageView {...PNG} {...props} />);
  const image = load(size);
  return {
    ...view,
    image,
    viewport: image.parentElement as HTMLElement,
    percentButton: screen.getByRole('button', { name: /\(\d+%\)$/ }),
  };
}

/** 도구 줄에 보이는 배율 */
const percent = () => screen.getByRole('button', { name: /\(\d+%\)$/ }).textContent;
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

describe('이미지 뷰어', () => {
  it('처음에는 창에 맞추고, 창보다 작은 그림은 100% 로 둔다', () => {
    const { image, unmount } = open();
    expect(percent()).toBe('50%');
    expect(image.style.width).toBe('800px');
    unmount();
    open({}, { width: 16, height: 16 });
    expect(percent()).toBe('100%');
  });

  it('확대·축소 단추로 단계를 오가고 3200% 에서 멈춘다', () => {
    open();
    fireEvent.click(button(S.fileEditor.zoomIn));
    expect(percent()).toBe('75%');
    fireEvent.click(button(S.fileEditor.zoomOut));
    expect(percent()).toBe('50%');
    for (let i = 0; i < 20; i += 1) fireEvent.click(button(S.fileEditor.zoomIn));
    expect(percent()).toBe('3200%');
    for (let i = 0; i < 20; i += 1) fireEvent.click(button(S.fileEditor.zoomOut));
    expect(percent()).toBe('10%');
  });

  it('배율 단추와 더블클릭은 맞춤과 100% 를 오간다', () => {
    const { percentButton, viewport } = open();
    fireEvent.click(percentButton);
    expect(percent()).toBe('100%');
    fireEvent.click(percentButton);
    expect(percent()).toBe('50%');
    fireEvent.doubleClick(viewport, { clientX: 400, clientY: 300 });
    expect(percent()).toBe('100%');
    fireEvent.doubleClick(viewport, { clientX: 400, clientY: 300 });
    expect(percent()).toBe('50%');
  });

  it('크기·파일 크기·형식과 받은 단추를 도구 줄에 적는다', () => {
    const { rerender } = open({ size: 2048, tools: <button type="button">밖에서</button> });
    for (const text of ['1600 × 600 px', '2.0 KB', 'PNG', '밖에서'])
      expect(screen.getByText(text)).toBeTruthy();
    rerender(<ImageView {...PNG} mime="image/x-icon" />);
    expect(screen.getByText('ICO')).toBeTruthy();
    expect(screen.queryByText('2.0 KB')).toBeNull();
  });

  it('읽는 동안과 그리지 못할 때 안내를 보이고, 그릴 수 있는 그림이 오면 돌아온다', () => {
    const { rerender } = render(<ImageView {...PNG} />);
    const image = screen.getByRole('img');
    expect(screen.getByRole('status').textContent).toBe(S.fileView.loading);
    expect(button(S.fileEditor.zoomIn).disabled).toBe(true);
    fireEvent.error(image);
    expect(screen.getByRole('status').textContent).toBe(S.imageView.undrawable);
    expect(image.hasAttribute('data-ready')).toBe(false);
    rerender(<ImageView {...PNG} src="data:image/png;base64,two" />);
    expect(screen.getByRole('status').textContent).toBe(S.fileView.loading);
    load();
    expect(screen.queryByRole('status')).toBeNull();
    expect(image.hasAttribute('data-ready')).toBe(true);
    expect(percent()).toBe('50%');
  });

  it('그리지 못하는 SVG 는 형식이 아니라 소스를 확인하라고 안내한다', () => {
    render(<ImageView src="data:image/svg+xml,x" mime="image/svg+xml" />);
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByRole('status').textContent).toBe(S.imageView.undrawableSvg);
  });

  it('100% 를 넘을 때만 화소를 또렷하게 그리고 SVG 는 뺀다', () => {
    const { image, rerender, percentButton } = open();
    fireEvent.click(percentButton);
    expect(image.hasAttribute('data-pixelated')).toBe(false);
    fireEvent.click(button(S.fileEditor.zoomIn));
    expect(image.hasAttribute('data-pixelated')).toBe(true);
    rerender(<ImageView {...PNG} mime="image/svg+xml" />);
    expect(image.hasAttribute('data-pixelated')).toBe(false);
  });

  it('SVG 도 앱 DOM 에 넣지 않고 img 로만 그린다', () => {
    const { container } = open({ src: 'data:image/svg+xml,<svg/>', mime: 'image/svg+xml' });
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.getByText('SVG')).toBeTruthy();
  });

  it('그림이 같은 크기로 바뀌면 배율·위치를 지키고 앞의 그림을 감추지 않는다', () => {
    const { rerender, viewport, image, percentButton } = open();
    fireEvent.click(percentButton);
    viewport.scrollLeft = 210;
    rerender(<ImageView {...PNG} src="data:image/png;base64,two" />);
    expect(image.hasAttribute('data-ready')).toBe(true);
    load();
    expect([percent(), viewport.scrollLeft]).toEqual(['100%', 210]);
  });

  it('이름이 같으면 다시 열 때 배율과 스크롤이 돌아오고, 다른 이름은 맞춤으로 시작한다', () => {
    const first = open({ viewKey: 'view-a' });
    fireEvent.click(first.percentButton);
    fireEvent.click(button(S.fileEditor.zoomIn));
    first.viewport.scrollLeft = 333;
    first.viewport.scrollTop = 44;
    first.unmount();
    const other = open({ viewKey: 'view-b' });
    expect(percent()).toBe('50%');
    other.unmount();
    const again = open({ viewKey: 'view-a' });
    expect(percent()).toBe('125%');
    expect([again.viewport.scrollLeft, again.viewport.scrollTop]).toEqual([333, 44]);
    fireEvent.click(again.percentButton);
    again.unmount();
    // 맞춤으로 떠났으면 다시 열 때의 창과 그림에 맞춘다
    open({ viewKey: 'view-a' }, { width: 3200, height: 600 });
    expect(percent()).toBe('25%');
  });

  it('그림을 놓기 전에 떠나면 기억한 배율을 지우지 않는다', () => {
    const first = open({ viewKey: 'view-c' });
    fireEvent.click(first.percentButton);
    first.unmount();
    render(<ImageView {...PNG} viewKey="view-c" />).unmount();
    open({ viewKey: 'view-c' });
    expect(percent()).toBe('100%');
  });
});

describe('이미지 뷰어의 배율 명령', () => {
  /** 실제 전역 라우터에 그 명령의 기본 키를 전달한다 */
  function press(target: HTMLElement, id: string, key: string) {
    const action: Action = {
      id,
      title: id,
      group: 'view',
      enabled: false,
      scope: 'editor',
      input: 'allow',
      shortcut: defaultShortcut(id),
      run: vi.fn(),
    };
    const listener = (event: KeyboardEvent) =>
      handleGlobalKey(event, {
        actions: [action],
        openPalette: vi.fn(),
        searchOpen: false,
        closeSearch: vi.fn(),
        activeDoc: null,
        closeActiveDoc: vi.fn(),
      });
    window.addEventListener('keydown', listener);
    const mac = /Mac/.test(navigator.platform);
    const allowed = fireEvent.keyDown(target, { key, metaKey: mac, ctrlKey: !mac });
    window.removeEventListener('keydown', listener);
    return allowed;
  }

  it('포커스가 뷰어에 있으면 확대·축소 키와 초기화 명령이 그림만 바꾼다', () => {
    const { viewport } = open();
    const editorZoom = getEditorPreferences().zoomPercent;
    viewport.focus();
    expect(press(viewport, 'editor.zoomIn', '=')).toBe(false);
    expect(percent()).toBe('75%');
    expect(press(viewport, 'editor.zoomOut', '-')).toBe(false);
    expect(percent()).toBe('50%');
    fireEvent.click(button(S.fileEditor.zoomIn));
    let handled = false;
    act(() => {
      handled = executeCommand('editor.zoomReset');
    });
    expect(handled).toBe(true);
    // 100% 가 아니라 맞춤으로 돌아간다
    expect(percent()).toBe('50%');
    expect(getEditorPreferences().zoomPercent).toBe(editorZoom);
  });

  it('포커스가 뷰어 밖에 있으면 받지 않고, 떠나면 등록을 푼다', () => {
    const { viewport, unmount } = open();
    expect(executeCommand('editor.zoomIn', document.body)).toBe(false);
    expect(percent()).toBe('50%');
    const parent = viewport.parentElement as HTMLElement;
    unmount();
    expect(executeCommand('editor.zoomIn', parent)).toBe(false);
  });
});
