import type { SessionId } from '@mgit/ipc';
import type { SessionMeta } from './app-store';
import { isTabAncestor, NO_PINNED, tabRoot } from './tab-order';

type Sessions = Readonly<Record<SessionId, SessionMeta>>;

/**
 * 탭 닫기 범위: 이 탭과 하위 탭 · 하위 탭만 · 하위 탭 줄의 다른 탭 · 이 세트 말고 모두 · 모두. `this` 말고는 여러 탭을
 * 한꺼번에 닫는 것이라 고정한 탭을 남긴다
 */
export type SessionCloseMode = 'this' | 'children' | 'siblings' | 'others' | 'all' | 'window';

export interface SessionClosePlan {
  target: SessionId;
  mode: SessionCloseMode;
  /** 확인 중 새로 열린 탭은 이 목록에 추가하지 않는다. */
  requested: readonly SessionId[];
  identities: Readonly<Record<SessionId, SessionMeta>>;
  targets: readonly SessionId[];
  protectedIds: readonly SessionId[];
  risks: readonly string[];
  signature: string;
}

/**
 * 여러 탭을 한꺼번에 닫을 때 고정 때문에 남기는 탭인지: 고정한 탭, 그 조상(부모를 닫으면 하위 탭도 닫히므로), 고정한 탭의
 * 하위 탭. 조상의 고정은 `scope` 아래에서만 본다 — 그 세트를 직접 지정한 닫기는 세트의 고정이 막지 않는다
 */
function keptByPin(
  id: SessionId,
  order: readonly SessionId[],
  sessions: Sessions,
  pinned: ReadonlySet<SessionId>,
  scope: SessionId | null,
): boolean {
  return (
    pinned.has(id) ||
    order.some(
      (other) =>
        pinned.has(other) &&
        sessions[other] !== undefined &&
        (isTabAncestor(id, other, sessions) ||
          (isTabAncestor(other, id, sessions) &&
            (scope === null || isTabAncestor(scope, other, sessions)))),
    )
  );
}

/**
 * 닫을 탭들 (순서대로). `this` 는 하위 탭을 모두 포함하고 고정해도 닫는다. `others` 는 그 탭의 세트 전체를 남긴다.
 * `siblings` 는 하위 탭 줄에서 그 탭과 그 조상·하위를 뺀 나머지다. `this` 말고는 고정한 탭을 남긴다 (`keptByPin`)
 */
export function sessionCloseTargets(
  order: readonly SessionId[],
  sessions: Sessions,
  target: SessionId,
  mode: SessionCloseMode,
  pinned: ReadonlySet<SessionId> = NO_PINNED,
): SessionId[] {
  if (!sessions[target]) return [];
  const root = tabRoot(target, sessions);
  const open = order.filter((id) => sessions[id]);
  const inRange = (id: SessionId): boolean => {
    switch (mode) {
      case 'this':
        return id === target || isTabAncestor(target, id, sessions);
      case 'children':
        return isTabAncestor(target, id, sessions);
      case 'siblings':
        return (
          isTabAncestor(root, id, sessions) &&
          id !== target &&
          !isTabAncestor(id, target, sessions) &&
          !isTabAncestor(target, id, sessions)
        );
      case 'others':
        return tabRoot(id, sessions) !== root;
      case 'window':
      case 'all':
        return true;
    }
  };
  const scope = mode === 'children' ? target : mode === 'siblings' ? root : null;
  return open.filter(
    (id) =>
      inRange(id) &&
      (mode === 'window' || mode === 'this' || !keptByPin(id, open, sessions, pinned, scope)),
  );
}
