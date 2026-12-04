// 되돌리기 화면의 모델 (HEAD 기준 Rollback). 화면(`RollbackDialog`)과 떼어 둔 순수 함수라 단위 테스트로 고정한다.
//
// 파일은 두 묶음이다. 추적 파일은 HEAD 로 되돌릴 원본이 있고, 추적하지 않는(untracked) 파일은 되돌리기가 곧 삭제다. 어느 쪽도
// 고르지 않은 채 열고 사용자가 고른다 — 그 파일 하나를 직접 골라 열었을 때만 체크한다. 새로 stage 한 파일(A·C·intent-to-add)은 추적
// 묶음에 있지만 HEAD 에 원본이 없어, "디스크에서도 삭제" 를 켜지 않으면 stage 만 푼다.
// 코어에는 되돌릴 경로(`paths`)와 그중 디스크에서 지우기로 한 경로(`remove`)를 나눠 넘긴다. 코어는 `remove` 에 없는 파일을
// 지우지 않으므로, 화면을 연 뒤 상태가 바뀌어도 고르지 않은 파일은 남는다.

import type { RepoChanges, RepoSummary, StatusEntry } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { baseName } from '../../store/fs-path';
import { entryInArea } from '../../store/session-store';
import {
  buildCommitRepos,
  type CheckOf,
  type CommitRootRow,
  type CommitRow,
  combineChecks,
  commitTreeRows,
  rowPath,
} from '../commit/commit-tree-model';
import type { RollbackGroup } from '../project/file-actions-menu';

/** 화면의 묶음: 추적 파일 / 추적하지 않는 파일 */
export type RollbackSection = 'tracked' | 'untracked';

const SECTIONS: readonly RollbackSection[] = ['tracked', 'untracked'];

/** 파일 하나를 되돌리면 무엇이 되는지 */
export type RollbackEffect = 'restore' | 'revive' | 'rename' | 'unstage' | 'remove';

/** 되돌릴 파일이 있는 저장소 하나 */
export interface RollbackRepo {
  repoPath: string;
  /** 저장소 이름 (요약이 없으면 경로의 마지막 요소) */
  name: string;
  /** 열 때의 요약 (branch·진행 중 작업·색). 아직 모르면 null */
  summary: RepoSummary | null;
  entries: readonly StatusEntry[];
  /** 그 파일 하나를 직접 골라 연 경로 (`RollbackGroup.direct`) */
  direct: string | null;
}

/** 화면을 연 때의 되돌릴 파일 (열려 있는 동안 바뀌지 않는다) */
export interface RollbackPlan {
  repos: readonly RollbackRepo[];
  /** 되돌리지 않고 빼 둔 수: 충돌 파일, 하위 저장소 폴더, 진행 중 작업의 stage 된 파일 */
  excluded: { conflicts: number; nested: number; staged: number };
}

/** 코어에 부를 것: 저장소 하나의 되돌릴 경로와 그중 디스크에서도 지울 경로 */
export interface RollbackRequest {
  repoPath: string;
  paths: string[];
  remove: string[];
}

/** 파일이 든 묶음 */
export function sectionOf(e: StatusEntry): RollbackSection {
  return e.worktree === 'untracked' ? 'untracked' : 'tracked';
}

/** HEAD 에 원본이 없는 추적 파일인지: index 에 추가(A)·복사(C)됐거나 intent-to-add 로 올린 파일 (코어 `is_new_to_head`) */
export function isNewFile(e: StatusEntry): boolean {
  return [e.index, e.worktree].some((state) => state === 'added' || state === 'copied');
}

/** 그 파일을 되돌리면 무엇이 되는지. `removeAdded` 는 "새로 추가한 파일은 디스크에서도 삭제" */
export function rollbackEffect(e: StatusEntry, removeAdded: boolean): RollbackEffect {
  if (sectionOf(e) === 'untracked') {
    return 'remove';
  }
  if (isNewFile(e)) {
    return removeAdded ? 'remove' : 'unstage';
  }
  if (e.index === 'renamed' || e.worktree === 'renamed') {
    return 'rename';
  }
  return e.index === 'deleted' || e.worktree === 'deleted' ? 'revive' : 'restore';
}

/** 파일 하나의 선택 키 */
export function fileKey(repoPath: string, path: string): string {
  return `${repoPath}\u0000${path}`;
}

/**
 * 메뉴가 넘긴 묶음을 화면의 파일로 만든다. 진행 중 작업(bisect 제외 — 코어와 같은 규칙)이 있는 저장소의 stage 된 파일은
 * 코어가 거부하므로 뺀다
 */
export function rollbackPlan(
  groups: readonly RollbackGroup[],
  summaryOf: (repoPath: string) => RepoSummary | null,
): RollbackPlan {
  const excluded = { conflicts: 0, nested: 0, staged: 0 };
  const repos = groups.flatMap((g) => {
    const summary = summaryOf(g.repoPath);
    const op = summary?.op ?? null;
    const guarded = op !== null && op !== 'bisect';
    const entries = g.entries.filter((e) => !guarded || !entryInArea(e, true));
    excluded.conflicts += g.excluded.conflicts;
    excluded.nested += g.excluded.nested;
    excluded.staged += g.entries.length - entries.length;
    const name = summary?.name ?? baseName(g.repoPath);
    return entries.length > 0
      ? [{ repoPath: g.repoPath, name, summary, entries, direct: g.direct }]
      : [];
  });
  return { repos, excluded };
}

/** 열 때의 선택: 아무것도 고르지 않는다 (되돌릴 것은 사용자가 고른다). 그 파일 하나를 직접 골라 열었을 때만 그 파일 */
export function initialChecked(plan: RollbackPlan): Set<string> {
  return new Set(
    plan.repos.flatMap((r) => (r.direct === null ? [] : [fileKey(r.repoPath, r.direct)])),
  );
}

/** 묶음 줄의 id */
function groupRowId(section: RollbackSection): string {
  return `g:${section}`;
}

/** 줄이 든 묶음 (`rollbackRows` 가 붙인 id 로 안다) */
export function rowSection(row: CommitRow): RollbackSection {
  return row.id === groupRowId('untracked') || row.id.startsWith('untracked:')
    ? 'untracked'
    : 'tracked';
}

/** 그 묶음의 파일만 담은 저장소별 변경 목록 (트리 모델의 입력). 집계는 이 화면에서 쓰지 않는다 */
function sectionChanges(plan: RollbackPlan, section: RollbackSection): RepoChanges[] {
  return plan.repos.flatMap((r) => {
    const entries = r.entries.filter((e) => sectionOf(e) === section);
    return entries.length === 0
      ? []
      : [
          {
            path: r.repoPath,
            name: r.name,
            branch: r.summary?.branch ?? null,
            entries,
            summary: {
              staged: 0,
              unstaged: 0,
              untracked: 0,
              conflicted: 0,
              ahead: 0,
              behind: 0,
              stashCount: 0,
              upstream: null,
            },
          },
        ];
  });
}

/**
 * 화면에 그릴 줄: 묶음 › (저장소가 여럿이면 저장소) › 폴더 › 파일. 모양은 Commit 트리와 같고 체크는 화면의 선택이다. 같은
 * 폴더가 두 묶음에 있을 수 있어 줄 id 앞에 묶음 이름을 붙인다. `collapsed` 는 그 id 다
 */
export function rollbackRows(
  plan: RollbackPlan,
  checked: ReadonlySet<string>,
  collapsed: ReadonlySet<string>,
  compactFolders = true,
): CommitRow[] {
  const single = plan.repos.length === 1;
  const checkOf: CheckOf = (e, repoPath) =>
    checked.has(fileKey(repoPath, e.path)) ? 'checked' : 'unchecked';
  const summaries = plan.repos.flatMap((r) => (r.summary === null ? [] : [r.summary]));
  return SECTIONS.flatMap((section): CommitRow[] => {
    const repos = buildCommitRepos(
      sectionChanges(plan, section),
      summaries,
      checkOf,
      compactFolders,
    );
    if (repos.length === 0) {
      return [];
    }
    const id = groupRowId(section);
    const files = repos.reduce((sum, r) => sum + r.files, 0);
    const group: CommitRootRow = {
      kind: 'root',
      id,
      depth: 0,
      name: S.rollback[section],
      repoPath: null,
      parentId: null,
      expandable: true,
      expanded: !collapsed.has(id),
      repos: repos.length,
      files,
      summary: S.commitTool.files(files),
      targets: [],
      excluded: 0,
      check: combineChecks(repos.flatMap((r) => (r.check === null ? [] : [r.check]))),
    };
    if (!group.expanded) {
      return [group];
    }
    const prefix = `${section}:`;
    const inner = new Set(
      [...collapsed].filter((x) => x.startsWith(prefix)).map((x) => x.slice(prefix.length)),
    );
    const rows = commitTreeRows(repos, inner, false, checkOf).flatMap((row): CommitRow[] => {
      // 저장소가 하나뿐이면 저장소 줄을 빼고 그 아래를 묶음에 바로 건다
      if (single && row.kind === 'repo') {
        return [];
      }
      const top = row.parentId === null || (single && row.depth === 1);
      return [
        {
          ...row,
          id: prefix + row.id,
          ...(row.compactIds ? { compactIds: row.compactIds.map((id) => prefix + id) } : {}),
          depth: single ? row.depth : row.depth + 1,
          parentId: top ? id : `${prefix}${row.parentId}`,
        },
      ];
    });
    return [group, ...rows];
  });
}

/** 줄 아래의 파일 키 전부 (그 줄의 묶음 안에서): 묶음·저장소·폴더·파일 줄을 눌렀을 때 함께 바뀌는 것 */
export function rowKeys(plan: RollbackPlan, row: CommitRow): string[] {
  const section = rowSection(row);
  const path = row.kind === 'root' ? '' : rowPath(row);
  return plan.repos
    .filter((r) => row.kind === 'root' || r.repoPath === row.repoPath)
    .flatMap((r) =>
      r.entries
        .filter((e) => sectionOf(e) === section)
        .filter((e) => path === '' || e.path === path || e.path.startsWith(`${path}/`))
        .map((e) => fileKey(r.repoPath, e.path)),
    );
}

/** 줄의 체크를 누른 뒤의 선택: 모두 체크면 전부 빼고, 아니면 전부 넣는다 */
export function toggleRow(
  plan: RollbackPlan,
  checked: ReadonlySet<string>,
  row: CommitRow,
): Set<string> {
  const keys = rowKeys(plan, row);
  const next = new Set(checked);
  const add = row.check !== 'checked';
  for (const key of keys) {
    if (add) {
      next.add(key);
    } else {
      next.delete(key);
    }
  }
  return next;
}

/** 고른 파일 (저장소별, 저장소 순서) */
function picked(plan: RollbackPlan, checked: ReadonlySet<string>) {
  return plan.repos.map((r) => ({
    repoPath: r.repoPath,
    entries: r.entries.filter((e) => checked.has(fileKey(r.repoPath, e.path))),
  }));
}

/** 고른 파일의 결과별 수: 되돌림(HEAD 로) / 파일 유지(stage 만 해제) / 삭제 */
export interface RollbackCounts {
  restored: number;
  kept: number;
  removed: number;
}

/** 고른 파일을 결과별로 센다 */
export function rollbackCounts(
  plan: RollbackPlan,
  checked: ReadonlySet<string>,
  removeAdded: boolean,
): RollbackCounts {
  const counts = { restored: 0, kept: 0, removed: 0 };
  for (const r of picked(plan, checked)) {
    for (const e of r.entries) {
      const effect = rollbackEffect(e, removeAdded);
      counts[effect === 'remove' ? 'removed' : effect === 'unstage' ? 'kept' : 'restored'] += 1;
    }
  }
  return counts;
}

/** 고른 파일 중 새로 추가한 파일이 있는지 ("디스크에서도 삭제" 칸을 보일지) */
export function picksNewFile(plan: RollbackPlan, checked: ReadonlySet<string>): boolean {
  return picked(plan, checked).some((r) =>
    r.entries.some((e) => sectionOf(e) === 'tracked' && isNewFile(e)),
  );
}

/** 고른 파일을 저장소별 호출로 만든다. 고른 것이 없는 저장소는 빠진다 */
export function rollbackRequests(
  plan: RollbackPlan,
  checked: ReadonlySet<string>,
  removeAdded: boolean,
): RollbackRequest[] {
  return picked(plan, checked).flatMap((r) =>
    r.entries.length === 0
      ? []
      : [
          {
            repoPath: r.repoPath,
            paths: r.entries.map((e) => e.path),
            remove: r.entries
              .filter((e) => rollbackEffect(e, removeAdded) === 'remove')
              .map((e) => e.path),
          },
        ],
  );
}
