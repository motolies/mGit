import { createNullClient } from '@mgit/ipc';
import { expect, it, vi } from 'vitest';
import { useAppStore as store } from '../store/app-store-instance';
import { readPref, writePref } from '../store/prefs';
import { localOrder, windowView } from '../store/window-state';
import {
  closeShell,
  flushWindowLayout,
  focusShell,
  installWorkWindows,
  listWorkWindows,
  mergeWindows,
  moveToWindow,
} from '../work-windows';

vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

/** JS가 공유되는 네이티브 팝업 대신 같은 출처의 문서를 사용한다 */
function popup() {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  return frame.contentWindow;
}
it('복원, 분리 실패, 세 창 사이의 이동, 고정과 닫기 범위를 함께 검증한다', async () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  const open = vi.spyOn(window, 'open').mockImplementation(popup);
  const a = 'work-12345678-0000-0000-0000-123456789abc';
  const client = {
    ...createNullClient(),
    workWindowClose: vi.fn(async () => {}),
    workWindowFocus: vi.fn(async () => {}),
  };
  const quit = vi.fn();
  const restore = await installWorkWindows(client, quit);

  store.setState({
    sessionOrder: [1, 2, 3, 4],
    tabPinned: new Set([1]),
    activeSessionId: 3,
    sessions: {
      1: { id: 1, path: '/multi', name: 'multi', kind: 'folder', parent: null },
      2: { id: 2, path: '/multi/child', name: 'child', kind: 'repo', parent: 1 },
      3: { id: 3, path: '/b', name: 'b', kind: 'repo', parent: null },
      4: { id: 4, path: '/c', name: 'c', kind: 'repo', parent: null },
    },
  });
  const initial = store.getState();
  writePref('mgit.tabs.windows.v1', [
    { id: a, roots: ['/multi', '/gone'], active: '/multi/child' },
    { id: 'main', roots: ['/b', '/c'], active: '/b' },
  ]);
  await restore?.();
  expect(localOrder(store.getState(), a)).toEqual([1, 2]);
  expect(store.getState().activeSessionId).toBe(2);
  expect(windowView(store.getState(), 'main').activeSessionId).toBe(3);
  const snapshot = store.getState();
  const mainView = windowView(snapshot, 'main');
  expect(windowView(snapshot, 'main')).toBe(mainView);
  expect(windowView(snapshot, a)).not.toBe(mainView);
  client.workWindowFocus.mockClear();
  focusShell('main');
  focusShell(a);
  focusShell('main');
  expect(client.workWindowFocus).not.toHaveBeenCalled();
  expect(windowView(store.getState(), 'main')).not.toBe(mainView);
  const saved = () => readPref<{ id: string }[]>('mgit.tabs.windows.v1', [])[0]?.id;
  expect(saved()).toBe(a);
  flushWindowLayout();
  expect(saved()).toBe('main');
  store.getState().openTerminal('/b', 'build', 'test');
  const terminal = store.getState().activeTerminal;
  if (terminal === null) throw new Error('missing terminal');
  open.mockReturnValueOnce(null);
  await moveToWindow(3, null, null);
  expect(localOrder(store.getState())).toEqual([3, 4]);
  await moveToWindow(3, null, null);
  expect(client.workWindowFocus).not.toHaveBeenCalled();
  const b = store.getState().focusedWindow;
  expect(listWorkWindows()).toHaveLength(3);
  expect(store.getState().terminals).toHaveLength(0);
  store.getState().clearTerminalInput(terminal);
  store.getState().markTerminalExited(terminal, 0);
  expect(windowView(store.getState(), 'main').terminals[0]).toMatchObject({
    id: terminal,
    initialInput: null,
    exitCode: 0,
  });
  expect(localOrder(store.getState(), b)).toEqual([3]);
  await moveToWindow(1, b, 3);
  expect(localOrder(store.getState(), b)).toEqual([1, 2, 3]);
  expect(store.getState().activeSessionId).toBe(2);
  expect(client.workWindowClose).toHaveBeenCalledWith(a);
  expect(store.getState().sessions).toBe(initial.sessions);
  await mergeWindows('main');
  expect(store.getState().activeTerminal).toBe(terminal);
  expect(store.getState().tabPinned.has(1)).toBe(true);
  expect(localOrder(store.getState())).toEqual([1, 2, 4, 3]);
  expect(listWorkWindows()).toHaveLength(1);
  await moveToWindow(4, null, null);
  await closeShell('main');
  expect(store.getState().sessionOrder).toEqual([4]);
  expect(readPref('mgit.tabs.windows.v1', [])).toHaveLength(1);
  await closeShell(store.getState().focusedWindow);
  expect(quit).toHaveBeenCalledOnce();
  vi.restoreAllMocks();
});
