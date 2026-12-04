import { useSyncExternalStore } from 'react';
import { readPref, writePref } from './prefs';

export type TreeViewKind =
  | 'project'
  | 'commit'
  | 'comparison'
  | 'commitDetail'
  | 'stash'
  | 'rollback';
const KEY = 'mgit.tree.compactFolders';
const kinds: readonly TreeViewKind[] = [
  'project',
  'commit',
  'comparison',
  'commitDetail',
  'stash',
  'rollback',
];
const saved = readPref<Record<string, unknown>>(KEY, {});
const values = Object.fromEntries(kinds.map((kind) => [kind, saved[kind] !== false])) as Record<
  TreeViewKind,
  boolean
>;
const listeners = new Set<() => void>();

/** 화면 종류별 폴더 압축 설정을 읽는다. */
export function getCompactFolders(kind: TreeViewKind): boolean {
  return values[kind];
}

/** 같은 종류의 열린 화면에 변경을 전달하고 재시작 후에도 기억한다. */
export function setCompactFolders(kind: TreeViewKind, on: boolean): void {
  if (values[kind] === on) return;
  values[kind] = on;
  writePref(KEY, values);
  for (const listener of listeners) listener();
}

/** 구독 함수를 안정적으로 유지해 설정과 무관한 렌더에서 구독을 다시 만들지 않는다. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 해당 화면 종류의 값이 바뀔 때만 화면을 다시 그린다. */
export function useCompactFolders(kind: TreeViewKind): boolean {
  return useSyncExternalStore(subscribe, () => getCompactFolders(kind));
}
