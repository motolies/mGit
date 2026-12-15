import { S } from '@mgit/ui';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SessionTabs } from '../layout/SessionTabs';
import { windowTabDrop } from '../layout/window-tab-drop';
import { useAppStore } from '../store';
import { mainWorkWindow } from '../work-context';
import { listWorkWindows, mergeWindows, moveToWindow } from '../work-windows';

vi.mock('../work-windows', () => ({
  canDetach: () => true,
  listWorkWindows: vi.fn(),
  mergeWindows: vi.fn(),
  moveToWindow: vi.fn(),
}));

const original = useAppStore.getState();
beforeEach(() => {
  vi.mocked(listWorkWindows).mockReturnValue([mainWorkWindow]);
  useAppStore.setState({
    sessions: {
      1: { id: 1, kind: 'folder', name: 'multi', path: '/multi', parent: null },
      2: { id: 2, kind: 'repo', name: 'child', path: '/multi/child', parent: 1 },
    },
    sessionOrder: [1, 2],
    activeSessionId: 2,
  });
});
afterEach(() => {
  delete mainWorkWindow.bounds;
  cleanup();
  useAppStore.setState(original);
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

/** 왼쪽 보조 모니터에 제목 표시줄 30px인 작업 창을 놓는다. */
function otherWindow() {
  const doc = document.implementation.createHTMLDocument('Other');
  Object.defineProperty(doc, 'visibilityState', { value: 'visible' });
  doc.body.innerHTML =
    '<div data-tab-row="top"><div role="tablist"><div data-session-tab="7" data-pinned="true"></div><div data-session-tab="9"></div></div></div>';
  const row = doc.querySelector('[role="tablist"]') as HTMLElement;
  row.getBoundingClientRect = () => new DOMRect(0, 40, 200, 30);
  [...row.children].forEach((tab, i) => {
    tab.getBoundingClientRect = () => new DOMRect(i * 100, 40, 100, 30);
  });
  return {
    id: 'other',
    window: {
      document: doc,
      screenX: -1000,
      screenY: 0,
      outerWidth: 1000,
      outerHeight: 730,
      innerWidth: 1000,
      innerHeight: 700,
    } as Window,
  };
}

/** 한 탭만 있어도 윗줄을 끌어 창 밖에 놓는다. */
function drag(x: number, y: number) {
  const tab = screen.getByRole('tab', { name: 'multi' });
  const point = { pointerId: 1, clientX: x, clientY: y, screenX: x, screenY: y };
  fireEvent.pointerDown(tab, { button: 0, buttons: 1, pointerId: 1, clientX: 50, clientY: 10 });
  fireEvent.pointerMove(tab, { buttons: 1, ...point });
  return () => fireEvent.pointerUp(tab, point);
}

it('한 세트만 있어도 창 밖에서 분리하고 Esc와 본문 드롭은 취소한다', () => {
  render(<SessionTabs />);
  drag(150, 200)();
  const release = drag(3000, 200);
  fireEvent.keyDown(window, { key: 'Escape' });
  release();
  expect(moveToWindow).not.toHaveBeenCalled();
  drag(3000, 200)();
  expect(moveToWindow).toHaveBeenCalledExactlyOnceWith(1, null, null, { x: 3000, y: 200 });
});

it('다른 창의 윗줄은 고정 경계와 창 위치를 반영하고 제목과 본문은 제외한다', () => {
  const windows = [mainWorkWindow, otherWindow()];
  expect(windowTabDrop(windows, -998, 80, false)).toMatchObject({ before: 9, line: { left: 100 } });
  expect(windowTabDrop(windows, -998, 80, true)).toMatchObject({ before: 7, line: { left: 0 } });
  expect(windowTabDrop(windows, -810, 80, false)).toMatchObject({ before: null });
  expect(windowTabDrop(windows, -810, 80, true)).toMatchObject({ before: 9 });
  expect(windowTabDrop(windows, -810, 20, false)).toBeNull();
  expect(windowTabDrop(windows, -810, 300, false)).toBeNull();
  vi.mocked(listWorkWindows).mockReturnValue(windows);
  render(<SessionTabs />);
  const release = drag(-998, 80);
  expect(windows[1]?.window.document.body.textContent).toContain('multi');
  release();
  expect(moveToWindow).toHaveBeenCalledExactlyOnceWith(1, 'other', 9);
});

it('상단 탭에서 현재 창으로 모든 창을 합친다', () => {
  vi.mocked(listWorkWindows).mockReturnValue([mainWorkWindow, otherWindow()]);
  render(<SessionTabs />);
  fireEvent.contextMenu(screen.getByRole('tab', { name: 'multi' }));
  fireEvent.click(screen.getByRole('menuitem', { name: S.toolbar.mergeAllWindows }));
  expect(mergeWindows).toHaveBeenCalledExactlyOnceWith('main');
});

it('WebKit이 화면 위치와 크기를 숨겨도 네이티브 좌표로 다른 창에 놓는다', () => {
  mainWorkWindow.bounds = {
    id: 'main',
    x: 300,
    y: 150,
    width: 1400,
    height: window.innerHeight + 32,
  };
  const target = {
    ...otherWindow(),
    bounds: { id: 'other', x: -900, y: 180, width: 1000, height: 730 },
  };
  vi.mocked(listWorkWindows).mockReturnValue([mainWorkWindow, target]);
  render(<SessionTabs />);
  drag(-1198, 78)();
  expect(moveToWindow).toHaveBeenCalledExactlyOnceWith(1, 'other', 9);
});
