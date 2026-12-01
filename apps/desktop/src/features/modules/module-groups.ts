import type { Module, StatusEntry } from '@mgit/ipc';

/** 경로가 속한 모듈 (가장 긴 접두 일치). 없으면 null */
export function moduleOf(path: string, modules: readonly Module[]): Module | null {
  let best: Module | null = null;
  for (const m of modules) {
    if (path === m.path || path.startsWith(`${m.path}/`)) {
      if (!best || m.path.length > best.path.length) {
        best = m;
      }
    }
  }
  return best;
}

/** 모듈 안에 있는 변경 수 */
export function changesInModule(path: string, entries: readonly StatusEntry[]): number {
  return entries.filter((e) => e.path === path || e.path.startsWith(`${path}/`)).length;
}
