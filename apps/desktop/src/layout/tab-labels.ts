import type { SessionId } from '@mgit/ipc';
import type { SessionMeta } from '../store/app-store';
import { isGroupKey } from '../store/root-space';

/** 절대 경로의 상위 디렉터리 이름들 (POSIX·Windows 구분자 모두). 마지막 구성요소는 뺀다 */
function parentNames(path: string): string[] {
  return path
    .split(/[\\/]+/)
    .filter((part) => part !== '')
    .slice(0, -1);
}

/**
 * 같은 줄에서 이름이 겹치는 탭을 구별하는 상위 경로 (탭 id → 흐리게 덧붙일 글자). 겹치는 탭들이 서로 달라지는 가장 짧은
 * 상위 경로를 쓰고, 이름이 겹치지 않는 탭과 경로가 없는 그룹 탭은 넣지 않는다
 */
export function tabPathHints(
  ids: readonly SessionId[],
  sessions: Readonly<Record<SessionId, SessionMeta>>,
): ReadonlyMap<SessionId, string> {
  const byName = new Map<string, SessionMeta[]>();
  for (const id of ids) {
    const meta = sessions[id];
    if (!meta || isGroupKey(meta.path)) continue;
    const same = byName.get(meta.name);
    if (same) same.push(meta);
    else byName.set(meta.name, [meta]);
  }
  const hints = new Map<SessionId, string>();
  for (const same of byName.values()) {
    if (same.length < 2) continue;
    const parents = same.map((meta) => parentNames(meta.path));
    const deepest = Math.max(...parents.map((names) => names.length));
    for (let depth = 1; depth <= deepest; depth++) {
      const labels = parents.map((names) => names.slice(-depth).join('/'));
      if (depth < deepest && new Set(labels).size < labels.length) continue;
      same.forEach((meta, i) => {
        hints.set(meta.id, labels[i] ?? '');
      });
      break;
    }
  }
  return hints;
}
