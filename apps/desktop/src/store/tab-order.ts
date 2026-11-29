import type { SessionId } from '@mgit/ipc';
import type { SessionMeta } from './app-store';

// 상단 탭의 순서 (폴더·저장소 탭과 거기서 연 하위 탭의 세트, 고정, 이동). 두 탭 줄·방향키 이동·탭 목록·저장 순서가 모두 하나의
// `sessionOrder` 를 따르므로, 세트를 붙여 두고 고정한 것을 앞에 두고 옮기는 일을 그 순서를 다시 만드는 순수 함수로 한다. 화면은
// 순서를 바꾸지 않고 세트의 루트(윗줄)와 지금 보는 세트(아랫줄)로 나눠 그리기만 한다

type Sessions = Readonly<Record<SessionId, SessionMeta>>;

/** 재시작 뒤 하위 탭의 부모를 되살리는 설정 키. 값은 `{ 자식 탭 경로: 부모 탭 경로 }` */
export const PREF_TAB_PARENTS = 'mgit.tabs.parents';

/** 재시작 뒤 탭 고정을 되살리는 설정 키. 값은 고정한 탭의 경로들 */
export const PREF_TAB_PINNED = 'mgit.tabs.pinned';

/**
 * 탭의 최상위 조상. 열린 탭 안에서만 부모를 따라 오르므로 닫힌 부모에서 멈춘다(바로 위 부모가 닫혔으면 자기 자신).
 * 부모 관계가 돌면 자기 자신을 돌려준다
 */
export function tabRoot(id: SessionId, sessions: Sessions): SessionId {
  const seen = new Set<SessionId>([id]);
  let at = id;
  for (;;) {
    const parent = sessions[at]?.parent;
    if (parent === null || parent === undefined || !sessions[parent]) return at;
    if (seen.has(parent)) return id;
    seen.add(parent);
    at = parent;
  }
}

/** 고정한 탭이 없을 때 쓰는 빈 집합 (같은 객체를 돌려 다시 그리지 않게) */
export const NO_PINNED: ReadonlySet<SessionId> = new Set();

/** 열린 부모. 부모가 없거나 닫혔으면 null (고아 탭은 독립 탭이다) */
function openParent(id: SessionId, sessions: Sessions): SessionId | null {
  return tabRoot(id, sessions) === id ? null : (sessions[id]?.parent ?? null);
}

/** 고정한 것을 앞으로 모은다 (각각의 순서는 그대로) */
function pinnedFirst(ids: readonly SessionId[], pinned: ReadonlySet<SessionId>): SessionId[] {
  return [...ids.filter((id) => pinned.has(id)), ...ids.filter((id) => !pinned.has(id))];
}

/**
 * 탭 순서를 정리한다. 같은 루트의 탭(세트)이 이어지고, 세트 안은 부모 다음에 그 자식이 오는 깊이 우선이며, 세트끼리와 같은
 * 부모의 형제끼리는 고정한 것이 앞이다. 나머지는 기존 순서(세트는 처음 등장한 순서)를 따른다. 정리한 순서를 다시 정리해도
 * 그대로다 — 탭을 더하고 닫고 옮기고 고정하는 길이 모두 이것을 거쳐 화면·방향키·저장 순서가 같다
 */
export function groupTabOrder(
  order: readonly SessionId[],
  sessions: Sessions,
  pinned: ReadonlySet<SessionId> = NO_PINNED,
): SessionId[] {
  const roots: SessionId[] = [];
  const children = new Map<SessionId, SessionId[]>();
  const seenRoots = new Set<SessionId>();
  for (const id of order) {
    const root = tabRoot(id, sessions);
    if (!seenRoots.has(root)) {
      seenRoots.add(root);
      roots.push(root);
    }
    const parent = openParent(id, sessions);
    if (parent !== null) {
      const list = children.get(parent);
      if (list) list.push(id);
      else children.set(parent, [id]);
    }
  }
  const listed = new Set(order);
  const out: SessionId[] = [];
  const place = (id: SessionId) => {
    if (listed.has(id)) out.push(id);
    for (const child of pinnedFirst(children.get(id) ?? [], pinned)) place(child);
  };
  for (const root of pinnedFirst(roots, pinned)) place(root);
  return out;
}

/** `id` 와 그 아래 하위 탭들 (순서대로) */
export function tabSubtree(
  order: readonly SessionId[],
  sessions: Sessions,
  id: SessionId,
): SessionId[] {
  return order.filter((other) => other === id || isTabAncestor(id, other, sessions));
}

/** `ancestor` 가 `id` 의 (열린) 조상인지. 부모 관계가 돌면 멈춘다 */
export function isTabAncestor(ancestor: SessionId, id: SessionId, sessions: Sessions): boolean {
  const seen = new Set<SessionId>([id]);
  let at = openParent(id, sessions);
  while (at !== null && !seen.has(at)) {
    if (at === ancestor) return true;
    seen.add(at);
    at = openParent(at, sessions);
  }
  return false;
}

/** 함께 자리를 바꾸는 탭들: 상단 탭이면 세트의 루트들, 하위 탭이면 같은 부모의 형제들 (순서대로, 자신 포함) */
export function tabPeers(
  order: readonly SessionId[],
  sessions: Sessions,
  id: SessionId,
): SessionId[] {
  if (!sessions[id]) return [];
  const parent = openParent(id, sessions);
  return order.filter((other) => sessions[other] && openParent(other, sessions) === parent);
}

/**
 * 탭(과 그 하위 탭들)을 `before` 앞으로 옮긴 순서. `before` 는 함께 자리를 바꾸는 탭(`tabPeers`)이어야 하고 null 이면 끝이다.
 * 세트 밖이나 다른 부모 아래로는 옮기지 않으며, 고정한 구역과 일반 구역의 경계에서 멈춘다. 바뀌지 않으면 받은 순서를 그대로
 * 돌려준다
 */
export function moveTab(
  order: readonly SessionId[],
  sessions: Sessions,
  pinned: ReadonlySet<SessionId>,
  id: SessionId,
  before: SessionId | null,
): readonly SessionId[] {
  if (before === id) return order;
  if (before !== null && !tabPeers(order, sessions, id).includes(before)) return order;
  const block = tabSubtree(order, sessions, id);
  if (block.length === 0) return order;
  const moving = new Set(block);
  const rest = order.filter((other) => !moving.has(other));
  const at = before === null ? rest.length : rest.indexOf(before);
  const next = groupTabOrder([...rest.slice(0, at), ...block, ...rest.slice(at)], sessions, pinned);
  return next.every((other, i) => other === order[i]) ? order : next;
}

/** 탭을 한 칸 옮긴 순서 (-1 = 왼쪽, 1 = 오른쪽). 끝이거나 구역의 경계면 받은 순서를 그대로 돌려준다 */
export function stepTab(
  order: readonly SessionId[],
  sessions: Sessions,
  pinned: ReadonlySet<SessionId>,
  id: SessionId,
  delta: -1 | 1,
): readonly SessionId[] {
  const peers = tabPeers(order, sessions, id);
  const index = peers.indexOf(id);
  if (index < 0 || (delta === -1 && index === 0)) return order;
  const before = delta === -1 ? peers[index - 1] : peers[index + 2];
  return moveTab(order, sessions, pinned, id, before ?? null);
}

/**
 * 활성 탭을 닫은 뒤 볼 탭. 하위 탭이면 하위 탭 줄의 다음 → 이전 → 루트, 상단 탭이면 다음 → 이전 세트에서 마지막으로 본
 * 탭이다. 남는 탭이 없으면 null. `lastIn` 은 세트 루트 → 그 세트에서 마지막으로 본 탭
 */
export function tabAfterClose(
  order: readonly SessionId[],
  sessions: Sessions,
  id: SessionId,
  lastIn: (root: SessionId) => SessionId,
): SessionId | null {
  const root = tabRoot(id, sessions);
  const open = order.filter((other) => sessions[other]);
  if (root !== id) {
    const row = open.filter((other) => other !== root && tabRoot(other, sessions) === root);
    const closing = new Set(tabSubtree(open, sessions, id));
    const at = row.indexOf(id);
    const next = row.slice(at).find((other) => !closing.has(other));
    return next ?? row.slice(0, at).findLast((other) => !closing.has(other)) ?? root;
  }
  const roots = open.filter((other) => tabRoot(other, sessions) === other);
  const at = roots.indexOf(id);
  const next = roots[at + 1] ?? roots[at - 1];
  return next === undefined ? null : lastIn(next);
}

/** 저장할 부모 경로 맵 `{ 자식 경로: 부모 경로 }`. 부모 탭이 지금 열려 있는 탭만 담아 매번 새로 만든다 */
export function tabParentPaths(
  order: readonly SessionId[],
  sessions: Sessions,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const id of order) {
    const meta = sessions[id];
    const parent =
      meta?.parent === null || meta?.parent === undefined ? undefined : sessions[meta.parent];
    if (meta && parent) map[meta.path] = parent.path;
  }
  return map;
}

/** 저장할 고정 경로들. 지금 열려 있는 탭만 담아 매번 새로 만든다 */
export function pinnedTabPaths(
  order: readonly SessionId[],
  sessions: Sessions,
  pinned: ReadonlySet<SessionId>,
): string[] {
  return order.flatMap((id) => (pinned.has(id) && sessions[id] ? [sessions[id].path] : []));
}
