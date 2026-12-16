import type { IpcClient, WorkWindowBounds } from '@mgit/ipc';
import { installDialogTabCycle, installTextInputDefaults, isMac, S } from '@mgit/ui';
import { create } from 'zustand';
import { mirrorDocument } from './features/find/popup/mirror-document';
import { installFullscreenEscapeGuard } from './fullscreen-escape';
import { dropBlocked, projectDropTarget } from './project-drop';
import { runtimeProfile } from './runtime';
import type { AppStore } from './store/app-store';
import { useAppStore as store } from './store/app-store-instance';
import { readPref, writePref } from './store/prefs';
import { tabRoot } from './store/tab-order';
import { localOrder, owner, switchWindow, transfer, windowView } from './store/window-state';
import {
  focusedWorkWindow,
  mainWorkWindow,
  setFocusedWorkWindow,
  setPreparingWorkWindow,
  type WorkWindow,
} from './work-context';

export { useWorkWindow } from './work-context';

interface Shell extends WorkWindow {
  container?: HTMLElement;
  dispose?: () => void;
}
interface Layout {
  id: string;
  roots: string[];
  active: string | null;
}
const PREF = 'mgit.tabs.windows.v1';
const MAIN = 'main';
export const useShells = create<Shell[]>(() => [mainWorkWindow]);
let native: IpcClient | undefined;
let busy = false;
let ready = false;
let recent: string[] = [MAIN];
let quitting: () => void = () => {};
export function canDetach() {
  return !!native && ready;
}
function shell(id: string) {
  return useShells.getState().find((w) => w.id === id);
}
export function listWorkWindows() {
  return [...useShells.getState()].sort((a, b) => recent.indexOf(a.id) - recent.indexOf(b.id));
}
function error(cause: unknown) {
  store.getState().notice({ kind: 'error', title: 'mGit', message: String(cause) });
}

/** 포커스를 받으면 같은 이벤트에서 실행하는 명령부터 새 창을 본다 */
export function focusShell(id: string) {
  const w = shell(id);
  if (!w) return;
  const s = store.getState();
  if (s.focusedWindow === id && recent[0] === id) return;
  setFocusedWorkWindow(w);
  if (recent[0] !== id) recent = [id, ...recent.filter((key) => key !== id)];
  if (s.focusedWindow !== id) store.setState(switchWindow(s, id));
}

/** 원래 탭은 빈 문서와 스타일, 네이티브 창 표시가 모두 준비될 때까지 남겨 둔다 */
async function prepare(id: string, point?: { x: number; y: number }): Promise<Shell> {
  if (!native) throw Error('Window unavailable');
  let popup: Window | null = null;
  let dispose: Shell['dispose'];
  try {
    setPreparingWorkWindow(true);
    try {
      await native.workWindowPrepare(id);
      popup = window.open('about:blank', '_blank', 'popup');
      if (!popup) throw Error('Could not open window');
    } finally {
      try {
        await native.workWindowPrepare('');
      } finally {
        setPreparingWorkWindow(false);
      }
    }
    const doc = popup.document;
    doc.open();
    doc.write(
      '<!doctype html><html><head><meta charset="utf-8"><title>mGit</title></head><body></body></html>',
    );
    doc.close();
    const container = doc.createElement('div');
    container.id = 'root';
    doc.body.append(container);
    const mirror = mirrorDocument(document, doc);
    const off = installDialogTabCycle(doc);
    const uninstallText = installTextInputDefaults(doc);
    const unguard = installFullscreenEscapeGuard(popup);
    const unwatch = window.__mgitPerf?.watchWindow(id, popup);
    dispose = () => {
      off();
      uninstallText();
      unguard();
      unwatch?.();
      mirror.stop();
    };
    await mirror.ready;
    await native.workWindowShow(id, point?.x ?? null, point?.y ?? null);
    if (popup.closed) throw Error('Window closed');
    return { id, window: popup, container, dispose, bounds: await native.workWindowBounds(id) };
  } catch (cause) {
    dispose?.();
    if (popup) await native.workWindowClose(id).catch(error);
    throw cause;
  }
}

/** 창을 비운 경우에만 네이티브 창을 없앤다. 실행 중인 터미널은 남긴다 */
async function retire(id: string, destroyed = false, explicit = false) {
  const w = shell(id);
  const state = store.getState();
  if (!w || useShells.getState().length === 1 || localOrder(state, id).length) return;
  if (!explicit && !destroyed && windowView(state, id).terminals.length) return;
  const next = useShells.getState().filter((item) => item !== w);
  const first = next[0];
  if (!first) return;
  if (state.focusedWindow === id) focusShell(first.id);
  if (!destroyed) await native?.workWindowClose(id);
  if (!shell(id)) return;
  w.dispose?.();
  useShells.setState(next, true);
  recent = recent.filter((key) => key !== id);
  const backgroundWindows = { ...store.getState().backgroundWindows };
  delete backgroundWindows[id];
  store.setState({ backgroundWindows });
  if (!busy) save();
}

function roots(s: AppStore, key: string) {
  return localOrder(s, key).filter((id) => tabRoot(id, s.sessions) === id);
}
let pendingFocusSave: number | undefined;
/** 포커스만 빠르게 오가는 동안에는 최종 창 순서만 기록한다 */
function scheduleFocusSave() {
  window.clearTimeout(pendingFocusSave);
  pendingFocusSave = window.setTimeout(flushWindowLayout, 200);
}

/** 닫기·종료 시 마지막 창 선택을 설정 쓰기 대기열에 먼저 넣는다 */
export function flushWindowLayout() {
  if (pendingFocusSave !== undefined) save();
}

/** 1차 복원 자료인 열린 경로와 따로 저장하므로 읽을 때 실제로 열린 루트만 배치한다 */
function save() {
  if (!ready) return;
  window.clearTimeout(pendingFocusSave);
  pendingFocusSave = undefined;
  const s = store.getState();
  const layouts = listWorkWindows().map(({ id, window: w }) => {
    const view = windowView(s, id);
    const active = view.activeSessionId ?? view.homeReturnSessionId;
    const tab = active === null ? null : s.sessions[active];
    if (!w.closed) {
      const title = runtimeProfile().title;
      const name = tab ? `${tab.name} — ${title}` : title;
      if (w.document.title !== name) w.document.title = name;
    }
    return {
      id,
      active: tab?.path ?? null,
      roots: roots(s, id).flatMap((root) => {
        const m = s.sessions[root];
        return m && m.kind !== 'files' ? [m.path] : [];
      }),
    };
  });
  writePref(PREF, layouts);
}

/** 같은 트리를 재등록하지 않고 창 소속과 활성 탭만 변경한다 */
export async function moveToWindow(
  root: number,
  target: string | null,
  before: number | null,
  point?: { x: number; y: number },
) {
  if (!native || busy || !ready) return;
  const initial = store.getState();
  const meta = initial.sessions[root];
  if (
    !meta ||
    initial.closeTabsRunning ||
    tabRoot(root, initial.sessions) !== root ||
    meta.kind === 'files'
  )
    return;
  const source = owner(initial, root);
  if (target === source || (target && !shell(target))) return;
  busy = true;
  const key = target ?? `work-${crypto.randomUUID()}`;
  let created: Shell | undefined;
  try {
    if (!target) created = await prepare(key, point);
    const s = store.getState();
    if (
      s.sessions[root] !== meta ||
      s.closeTabsRunning ||
      owner(s, root) !== source ||
      (!created && !shell(key))
    )
      return;
    const update = transfer(s, root, key, before, s.lastTabIn(root));
    if (!update.sessionOrder) return;
    if (created) {
      useShells.setState([...useShells.getState(), created], true);
      created = undefined;
    }
    store.setState(update);
    focusShell(key);
    store.getState().persistTabs();
    // 새 창은 workWindowShow 단계에서 이미 앞으로 가져왔다.
    if (target && !shell(key)?.window.document.hasFocus()) await native.workWindowFocus(key);
    await retire(source);
  } catch (cause) {
    error(cause);
  } finally {
    if (created) {
      created.dispose?.();
      await native.workWindowClose(key).catch(error);
    }
    busy = false;
    save();
  }
}

/** 창별 순서대로 한 번에 합쳐 중간 선택 변경을 노출하지 않는다 */
export async function mergeWindows(target: string) {
  if (!native || busy || !ready || !shell(target) || store.getState().closeTabsRunning) return;
  busy = true;
  try {
    let s = store.getState();
    const active = windowView(s, target).activeSessionId;
    const others = listWorkWindows().filter((w) => w.id !== target);
    for (const { id } of others)
      for (const root of roots(s, id)) {
        s = { ...s, ...transfer(s, root, target, null, root) };
      }
    if (active !== null) s = { ...s, activeSessionId: active };
    store.setState(s);
    focusShell(target);
    s.persistTabs();
    if (!shell(target)?.window.document.hasFocus()) await native.workWindowFocus(target);
    for (const { id } of others) await retire(id);
  } catch (cause) {
    error(cause);
  } finally {
    busy = false;
    save();
  }
}

/** 닫기 확인이 취소되거나 작업 중인 탭이 남으면 창도 남긴다 */
export async function closeShell(id: string) {
  if (!shell(id) || busy) return;
  if (useShells.getState().length === 1) {
    quitting();
    return;
  }
  focusShell(id);
  const s = store.getState();
  const first = localOrder(s, id)[0];
  if (first !== undefined) {
    await s.requestCloseTabs(first, 'window');
    if (store.getState().closeTabsPending?.mode === 'window') {
      const off = store.subscribe((next) => {
        if (next.closeTabsRunning) return;
        off();
        void retire(id, false, true).catch(error);
      });
      return;
    }
  }
  await retire(id, false, true).catch(error);
}

/** 네이티브 창이 예기치 않게 사라져도 세션을 잃지 않는다 */
async function lost(id: string) {
  const other = listWorkWindows().find((w) => w.id !== id);
  if (!other || !shell(id)) return;
  let s = store.getState();
  for (const root of roots(s, id)) s = { ...s, ...transfer(s, root, other.id, null, root) };
  store.setState(s);
  await retire(id, true);
}

/** 복원 도중에 열린 경로와 설정이 다르면 나머지는 메인에 둔다 */
async function restore() {
  const saved = readPref<Layout[]>(PREF, []);
  const claimed = new Set<number>();
  const initial = store.getState();
  const all = roots(initial, MAIN);
  for (const entry of saved) {
    if (
      !entry ||
      typeof entry.id !== 'string' ||
      !/^work-[0-9a-f-]{36}$/.test(entry.id) ||
      shell(entry.id) ||
      !Array.isArray(entry.roots)
    )
      continue;
    const ids = all.filter(
      (id) => !claimed.has(id) && entry.roots.includes(initial.sessions[id]?.path ?? ''),
    );
    if (!ids.length) continue;
    try {
      const w = await prepare(entry.id);
      let s = store.getState();
      for (const id of ids) {
        claimed.add(id);
        s = { ...s, ...transfer(s, id, w.id, null, id) };
      }
      useShells.setState([...useShells.getState(), w], true);
      store.setState(s);
    } catch (cause) {
      error(cause);
    }
  }
  for (const entry of [...saved].reverse()) {
    if (!entry || !shell(entry.id)) continue;
    focusShell(entry.id);
    const s = store.getState();
    const active = localOrder(s, entry.id).find((id) => s.sessions[id]?.path === entry.active);
    if (active !== undefined) s.setActiveSession(active);
  }
  if (!saved.some((e) => e?.id === MAIN)) await retire(MAIN).catch(error);
  ready = true;
  const key = store.getState().focusedWindow;
  focusShell(key);
  if (useShells.getState().length > 1 || key !== MAIN)
    await native?.workWindowFocus(key).catch(error);
  save();
}

/** 메인에서만 네이티브 이벤트를 구독한다 */
export async function installWorkWindows(client: IpcClient, quit: () => void) {
  if (!isMac()) return;
  native = client;
  quitting = quit;
  const { listen } = await import('@tauri-apps/api/event');
  await listen<WorkWindowBounds>('mgit-work-bounds', ({ payload }) => {
    const w = shell(payload.id);
    if (w) w.bounds = payload;
  });
  mainWorkWindow.bounds = await client.workWindowBounds(MAIN).catch((cause) => {
    error(cause);
    return undefined;
  });
  await listen<string>('mgit-work-close-requested', (e) => void closeShell(e.payload));
  await listen<string>('mgit-work-closed', (e) => void lost(e.payload));
  await listen<string>('mgit-work-focused', (e) => {
    if (ready) focusShell(e.payload);
  });
  await listen<{ id: string; paths: string[]; x: number; y: number }>(
    'mgit-work-drop',
    async ({ payload: p }) => {
      const doc = shell(p.id)?.window.document;
      if (!doc || dropBlocked(doc)) return;
      focusShell(p.id);
      try {
        const target = projectDropTarget(p, 1, doc);
        if (!target) return await store.getState().openPaths(p.paths);
        const grant = await client.fsRegisterDrop(p.paths);
        window.dispatchEvent(
          new CustomEvent('mgit-project-import', {
            detail: { session: target.session, directory: target.directory, ...grant },
          }),
        );
      } catch (cause) {
        store
          .getState()
          .notice({ kind: 'error', title: S.textContext.importError, message: String(cause) });
      }
    },
  );
  store.subscribe((s, prev) => {
    if (!ready) return;
    if (s.focusedWindow !== prev.focusedWindow) {
      const w = shell(s.focusedWindow);
      if (w && w.window !== focusedWorkWindow() && !w.window.document.hasFocus() && !busy)
        void client.workWindowFocus(w.id).catch(error);
      if (w) {
        if (recent[0] !== w.id) recent = [w.id, ...recent.filter((key) => key !== w.id)];
        setFocusedWorkWindow(w);
      }
    }
    if (busy) return;
    if (s.sessionOrder !== prev.sessionOrder) save();
    else if (s.focusedWindow !== prev.focusedWindow) scheduleFocusSave();
    else if (s.activeSessionId !== prev.activeSessionId) save();
  });
  return restore;
}
