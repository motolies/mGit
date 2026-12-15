import type { AppStore } from './app-store';
import { groupTabOrder, tabRoot, tabSubtree } from './tab-order';

/** 창 전환 때 보관할 상태. 세션과 편집기 등은 앱에서 한 번만 관리한다 */
export function windowFields(s: AppStore) {
  const {
    activeSessionId,
    homeVisible,
    homeReturnSessionId,
    dock,
    leftTool,
    commitTab,
    lastToolSlot,
    terminals,
    activeTerminal,
  } = s;
  return {
    activeSessionId,
    homeVisible,
    homeReturnSessionId,
    dock,
    leftTool,
    commitTab,
    lastToolSlot,
    terminals,
    activeTerminal,
  };
}
export type WindowFields = ReturnType<typeof windowFields>;
export interface WindowState {
  focusedWindow: string;
  backgroundWindows: Record<string, WindowFields>;
  /** 루트의 창만 기록한다. 기록이 없으면 메인이다 */
  rootWindows: Record<number, string>;
}
export function owner(s: AppStore, id: number) {
  return s.rootWindows[tabRoot(id, s.sessions)] ?? 'main';
}

/** 한 창에 보이는 순서만 추린다. 관련 없는 상태가 바뀌어도 같은 배열을 돌려준다 */
const orders = new WeakMap<number[], WeakMap<WindowState['rootWindows'], Map<string, number[]>>>();
export function localOrder(s: AppStore, key = s.focusedWindow) {
  if (!Object.keys(s.backgroundWindows).length && key === s.focusedWindow) return s.sessionOrder;
  let byOwner = orders.get(s.sessionOrder);
  if (!byOwner) {
    byOwner = new WeakMap();
    orders.set(s.sessionOrder, byOwner);
  }
  let byWindow = byOwner.get(s.rootWindows);
  if (!byWindow) {
    byWindow = new Map();
    byOwner.set(s.rootWindows, byWindow);
  }
  let ids = byWindow.get(key);
  if (!ids) {
    ids = s.sessionOrder.filter((id) => owner(s, id) === key);
    byWindow.set(key, ids);
  }
  return ids;
}

/** 셸에서 읽는 창별 상태 */
export function windowView(s: AppStore, key: string): AppStore {
  const sessionOrder = localOrder(s, key);
  if (sessionOrder === s.sessionOrder) return s;
  return { ...s, ...s.backgroundWindows[key], sessionOrder };
}

/** 포커스가 있는 창의 도구와 선택을 기존 앱 명령들이 읽도록 교체한다 */
export function switchWindow(s: AppStore, key: string): Partial<AppStore> {
  const next = s.backgroundWindows[key];
  if (!next) return {};
  const backgroundWindows = { ...s.backgroundWindows, [s.focusedWindow]: windowFields(s) };
  delete backgroundWindows[key];
  return { ...next, backgroundWindows, focusedWindow: key };
}

/** 세션을 닫지 않고 하위 트리를 통째로 옮긴다. 새 창의 터미널은 비어 있다 */
export function transfer(
  s: AppStore,
  root: number,
  target: string,
  before: number | null,
  active: number,
): Partial<AppStore> {
  const source = owner(s, root);
  if (source === target || !s.sessions[root] || tabRoot(root, s.sessions) !== root) return {};
  const block = tabSubtree(s.sessionOrder, s.sessions, root);
  const rest = s.sessionOrder.filter((id) => !block.includes(id));
  const at = before === null ? rest.length : rest.indexOf(before);
  if (
    at < 0 ||
    (before !== null && (owner(s, before) !== target || tabRoot(before, s.sessions) !== before))
  )
    return {};
  const sessionOrder = groupTabOrder(
    [...rest.slice(0, at), ...block, ...rest.slice(at)],
    s.sessions,
    s.tabPinned,
  );
  const views = { ...s.backgroundWindows, [s.focusedWindow]: windowFields(s) };
  const from = views[source];
  if (!from) return {};
  const remaining = rest.filter((id) => owner(s, id) === source);
  const lost = (id: number | null) => id !== null && block.includes(id);
  views[source] = {
    ...from,
    activeSessionId: lost(from.activeSessionId) ? (remaining.at(-1) ?? null) : from.activeSessionId,
    homeReturnSessionId: lost(from.homeReturnSessionId) ? null : from.homeReturnSessionId,
  };
  const next = views[target] ?? {
    ...from,
    terminals: [],
    activeTerminal: null,
    dock: { ...from.dock, tool: from.dock.tool === 'terminal' ? null : from.dock.tool },
  };
  delete views[target];
  return {
    ...next,
    activeSessionId: block.includes(active) ? active : root,
    homeVisible: false,
    homeReturnSessionId: null,
    sessionOrder,
    focusedWindow: target,
    backgroundWindows: views,
    rootWindows: { ...s.rootWindows, [root]: target },
  };
}
