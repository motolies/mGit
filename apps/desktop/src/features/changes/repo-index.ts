// 저장소 탭의 변경 트리에서 체크를 눌렀을 때 세션에 부를 것을 정하는 순수 함수.
//
// 폴더 탭의 stage(`folderStage`)는 코어가 대상 안의 충돌 파일을 건너뛰고 하위 저장소를 막지만, 세션의 stage 는 받은 경로를
// 그대로 `git add` 한다: 폴더를 통째로 넘기면 충돌 표시가 남은 파일이 해결된 것으로 들어가고, 그 안의 하위 저장소가 내용
// 없는 포인터로 들어간다. 그래서 그런 것이 있을 때만 폴더·저장소를 파일 경로로 풀어 넘긴다 (코어 `expand_without_unmerged`
// 와 같은 규칙. 하위 저장소의 경로는 남겨 코어가 거부하고 대화상자로 묻게 한다).

import type { StatusEntry } from '@mgit/ipc';
import type { IndexOp } from '../../store/folder-store';
import { entryInArea } from '../../store/session-store';
import {
  type CommitDirRow,
  type CommitFileRow,
  type CommitRepoRow,
  fileTarget,
  isConflict,
  rowPath,
} from '../commit/commit-tree-model';

/** 세션에 부를 것 */
export interface IndexRequest {
  /** 전부(`stageAll`·`unstageAll`). 아니면 `paths` 만 */
  all: boolean;
  paths: string[];
  /** 건너뛴 충돌 파일 */
  skipped: string[];
}

/** 통째로 untracked 인 디렉터리인지 (하위 저장소 — git 이 내려가지 않는다) */
function nestedRepo(e: StatusEntry): boolean {
  return e.worktree === 'untracked' && e.path.endsWith('/');
}

/** 풀어 넘길 파일 경로: stage = 작업 트리 쪽이 바뀐 것, unstage = index 쪽이 바뀐 것과 이름 변경의 옛 경로 */
function expand(entries: readonly StatusEntry[], op: IndexOp): string[] {
  const paths = entries.flatMap((e) => {
    if (op === 'stage') {
      return entryInArea(e, false) ? [e.path] : [];
    }
    return entryInArea(e, true) ? [e.path, ...(e.origPath ? [e.origPath] : [])] : [];
  });
  return [...new Set(paths)];
}

/** 저장소·폴더·파일 줄에서 `op` 를 할 때 세션에 부를 것. 할 일이 없으면 `all` 이 거짓이고 `paths` 가 비었다 */
export function indexRequest(
  entries: readonly StatusEntry[],
  row: CommitRepoRow | CommitDirRow | CommitFileRow,
  op: IndexOp,
): IndexRequest {
  if (row.kind === 'file') {
    const target = fileTarget(row.entry, op);
    return { all: false, paths: target.kind === 'paths' ? target.paths : [], skipped: [] };
  }
  const path = rowPath(row);
  const scope =
    path === '' ? entries : entries.filter((e) => e.path === path || e.path.startsWith(`${path}/`));
  const usable = scope.filter((e) => !isConflict(e));
  const skipped = scope.filter(isConflict).map((e) => e.path);
  // 저장소 전체의 하위 저장소는 `stageAll` 이 스스로 검사한다
  const hidden = path !== '' && op === 'stage' && usable.some(nestedRepo);
  if (skipped.length === 0 && !hidden) {
    return path === '' ? { all: true, paths: [], skipped } : { all: false, paths: [path], skipped };
  }
  return { all: false, paths: expand(usable, op), skipped };
}
