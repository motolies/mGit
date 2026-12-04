// 되돌리기 화면의 모델: 묶음 나누기, 열 때의 선택, 결과 글자, 코어에 넘길 경로와 지울 경로
import type { OpKind, RepoSummary, StatusEntry } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { describe, expect, it } from 'vitest';
import { type RollbackGroup, rollbackGroups } from '../features/project/file-actions-menu';
import {
  fileKey,
  initialChecked,
  picksNewFile,
  type RollbackPlan,
  rollbackCounts,
  rollbackEffect,
  rollbackPlan,
  rollbackRequests,
  rollbackRows,
  toggleRow,
} from '../features/rollback/rollback-model';

/** status 항목 하나 */
function entry(
  path: string,
  index: StatusEntry['index'],
  worktree: StatusEntry['worktree'],
  extra: Partial<StatusEntry> = {},
): StatusEntry {
  return {
    path,
    origPath: null,
    index,
    worktree,
    submodule: null,
    conflict: null,
    renameScore: null,
    ...extra,
  };
}

const REPO = '/w/api';
const WEB = '/w/web';
const ENTRIES: StatusEntry[] = [
  entry('src/a.ts', 'unmodified', 'modified'),
  entry('src/new.ts', 'added', 'unmodified'),
  entry('src/gone.ts', 'deleted', 'unmodified'),
  entry('src/moved.ts', 'renamed', 'unmodified', { origPath: 'old.ts' }),
  entry('src/memo.txt', 'unmodified', 'untracked'),
  entry('build/x.log', 'unmodified', 'untracked'),
];
/** 저장소 요약 (진행 중 작업을 준다) */
const summaryOf =
  (op: OpKind | null) =>
  (path: string): RepoSummary => ({
    path,
    name: path.slice(path.lastIndexOf('/') + 1),
    kind: 'standalone',
    color: 1,
    branch: 'feature/x',
    detached: false,
    changed: 0,
    conflicted: 0,
    ahead: null,
    behind: null,
    op,
    lastFetch: null,
    error: null,
  });
const noOp = summaryOf(null);

/** 저장소 하나의 변경 전부로 만든 계획 */
function planOf(entries: StatusEntry[] = ENTRIES, path = ''): RollbackPlan {
  return rollbackPlan(
    rollbackGroups([{ repoPath: REPO, path }], () => entries),
    noOp,
  );
}

/** 그려진 줄을 `깊이 이름 체크` 로 */
function shape(
  plan: RollbackPlan,
  checked: ReadonlySet<string>,
  collapsed: ReadonlySet<string> = new Set(),
) {
  return rollbackRows(plan, checked, collapsed).map(
    (r) => `${'  '.repeat(r.depth)}${r.name} ${r.check}`,
  );
}

/** 그 이름의 줄 */
function rowOf(plan: RollbackPlan, checked: ReadonlySet<string>, rowName: string, nth = 0) {
  const row = rollbackRows(plan, checked, new Set()).filter((r) => r.name === rowName)[nth];
  if (!row) {
    throw new Error(`줄 없음: ${rowName}`);
  }
  return row;
}

const keys = (...paths: string[]) => new Set(paths.map((p) => fileKey(REPO, p)));
/** 추적 파일을 모두 고른 선택 */
const allTracked = (plan: RollbackPlan) =>
  toggleRow(plan, new Set(), rowOf(plan, new Set(), S.rollback.tracked));

describe('열 때의 선택', () => {
  it('추적 파일도 추적하지 않는 파일도 고르지 않은 채 연다. 같은 폴더도 묶음마다 따로 나온다', () => {
    const plan = planOf();
    const checked = initialChecked(plan);
    expect(shape(plan, checked)).toEqual([
      `${S.rollback.tracked} unchecked`,
      '  src unchecked',
      '    a.ts unchecked',
      '    gone.ts unchecked',
      '    moved.ts unchecked',
      '    new.ts unchecked',
      `${S.rollback.untracked} unchecked`,
      '  build unchecked',
      '    x.log unchecked',
      '  src unchecked',
      '    memo.txt unchecked',
    ]);
    expect(checked).toEqual(new Set());
    const rows = rollbackRows(plan, checked, new Set());
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    const ids = new Set(rows.map((r) => r.id));
    expect(rows.every((r) => r.parentId === null || ids.has(r.parentId))).toBe(true);
  });

  it('그 파일 하나를 직접 골라 열었을 때만 체크한다 (폴더로 열거나 여러 개를 골라 열면 빈 칸)', () => {
    for (const path of ['src/memo.txt', 'src/a.ts']) {
      expect(initialChecked(planOf(ENTRIES, path)), path).toEqual(keys(path));
    }
    expect(initialChecked(planOf(ENTRIES, 'src'))).toEqual(new Set());
    const two = rollbackGroups(
      [
        { repoPath: REPO, path: 'src/a.ts' },
        { repoPath: REPO, path: 'src/gone.ts' },
      ],
      () => ENTRIES,
    );
    expect(initialChecked(rollbackPlan(two, noOp))).toEqual(new Set());
  });

  it('저장소가 여럿이면 묶음 아래에 저장소 줄을 둔다', () => {
    const groups: RollbackGroup[] = rollbackGroups(
      [
        { repoPath: REPO, path: '' },
        { repoPath: WEB, path: '' },
      ],
      (repo) =>
        repo === REPO
          ? [entry('a.ts', 'unmodified', 'modified')]
          : [entry('b.ts', 'unmodified', 'modified'), entry('c.ts', 'unmodified', 'untracked')],
    );
    const plan = rollbackPlan(groups, noOp);
    const checked = allTracked(plan);
    expect(shape(plan, checked)).toEqual([
      `${S.rollback.tracked} checked`,
      '  api checked',
      '    a.ts checked',
      '  web checked',
      '    b.ts checked',
      `${S.rollback.untracked} unchecked`,
      '  web unchecked',
      '    c.ts unchecked',
    ]);
    // 저장소 줄은 실제 branch 를 보인다 (모르면 이름만 경로에서)
    const repoRows = rollbackRows(plan, checked, new Set()).flatMap((r) =>
      r.kind === 'repo' ? [[r.repo.branch, r.repo.detached]] : [],
    );
    expect(repoRows).toEqual([
      ['feature/x', false],
      ['feature/x', false],
      ['feature/x', false],
    ]);
    expect(rollbackPlan(groups, () => null).repos.map((r) => r.name)).toEqual(['api', 'web']);
    expect(rollbackRequests(plan, checked, false)).toEqual([
      { repoPath: REPO, paths: ['a.ts'], remove: [] },
      { repoPath: WEB, paths: ['b.ts'], remove: [] },
    ]);
  });
});

describe('되돌릴 수 없는 파일', () => {
  it('충돌·하위 저장소 폴더는 수만 알리고 빠진다', () => {
    const plan = planOf([
      ...ENTRIES,
      entry('c.txt', 'unmerged', 'unmerged', { conflict: 'bothModified' }),
      entry('nested/', 'unmodified', 'untracked'),
    ]);
    expect(plan.excluded).toEqual({ conflicts: 1, nested: 1, staged: 0 });
    expect(plan.repos[0]?.entries).toHaveLength(ENTRIES.length);
  });

  it('진행 중 작업이 있으면 stage 된 파일을 뺀다 (코어가 거부한다). bisect 는 빼지 않는다', () => {
    const groups = rollbackGroups([{ repoPath: REPO, path: '' }], () => ENTRIES);
    const merging = rollbackPlan(groups, summaryOf('merge'));
    expect(merging.repos[0]?.entries.map((e) => e.path)).toEqual([
      'src/a.ts',
      'src/memo.txt',
      'build/x.log',
    ]);
    expect(merging.excluded.staged).toBe(3);
    expect(rollbackPlan(groups, summaryOf('bisect')).excluded.staged).toBe(0);
    const onlyStaged = rollbackGroups([{ repoPath: REPO, path: 'src/new.ts' }], () => ENTRIES);
    expect(rollbackPlan(onlyStaged, summaryOf('merge')).repos).toEqual([]);
  });
});

describe('체크 누르기', () => {
  it('폴더는 그 묶음 안의 아래만 바꾼다. 일부만 체크된 폴더를 누르면 전부 체크', () => {
    const plan = planOf();
    const start = allTracked(plan);
    const untrackedSrc = toggleRow(plan, start, rowOf(plan, start, 'src', 1));
    expect(untrackedSrc).toEqual(new Set([...start, fileKey(REPO, 'src/memo.txt')]));
    const without = toggleRow(plan, start, rowOf(plan, start, 'a.ts'));
    expect(rowOf(plan, without, 'src').check).toBe('mixed');
    expect(toggleRow(plan, without, rowOf(plan, without, 'src'))).toEqual(start);
    expect(toggleRow(plan, start, rowOf(plan, start, 'src'))).toEqual(new Set());
  });

  it('묶음 줄은 그 묶음 전부를 바꾼다', () => {
    const plan = planOf();
    const start = allTracked(plan);
    const all = toggleRow(plan, start, rowOf(plan, start, S.rollback.untracked));
    expect(all.size).toBe(ENTRIES.length);
    expect(toggleRow(plan, all, rowOf(plan, all, S.rollback.tracked))).toEqual(
      keys('src/memo.txt', 'build/x.log'),
    );
  });

  it('접은 줄의 아래는 그리지 않는다 (두 묶음의 같은 폴더는 따로 접힌다)', () => {
    const plan = planOf();
    const checked = allTracked(plan);
    const id = rowOf(plan, checked, 'src').id;
    expect(shape(plan, checked, new Set([id]))).toEqual([
      `${S.rollback.tracked} checked`,
      '  src checked',
      `${S.rollback.untracked} unchecked`,
      '  build unchecked',
      '    x.log unchecked',
      '  src unchecked',
      '    memo.txt unchecked',
    ]);
  });
});

describe('결과와 코어 호출', () => {
  it('상태마다 무엇이 되는지', () => {
    const effect = (
      index: StatusEntry['index'],
      worktree: StatusEntry['worktree'],
      removeAdded = false,
    ) => rollbackEffect(entry('x', index, worktree), removeAdded);
    expect(effect('unmodified', 'modified')).toBe('restore');
    expect(effect('modified', 'modified')).toBe('restore');
    expect(effect('unmodified', 'typeChanged')).toBe('restore');
    expect(effect('deleted', 'unmodified')).toBe('revive');
    expect(effect('unmodified', 'deleted')).toBe('revive');
    expect(effect('renamed', 'modified')).toBe('rename');
    expect(effect('added', 'modified')).toBe('unstage');
    expect(effect('copied', 'unmodified')).toBe('unstage');
    // intent-to-add
    expect(effect('unmodified', 'added')).toBe('unstage');
    expect(effect('added', 'modified', true)).toBe('remove');
    expect(effect('unmodified', 'untracked')).toBe('remove');
    expect(effect('modified', 'modified', true)).toBe('restore');
  });

  it('지울 경로는 체크한 untracked 와, 디스크에서도 삭제를 켠 추가 파일뿐이다', () => {
    const plan = planOf();
    const start = allTracked(plan);
    const tracked = ['src/a.ts', 'src/new.ts', 'src/gone.ts', 'src/moved.ts'];
    expect(rollbackRequests(plan, start, false)).toEqual([
      { repoPath: REPO, paths: tracked, remove: [] },
    ]);
    expect(rollbackCounts(plan, start, false)).toEqual({ restored: 3, kept: 1, removed: 0 });
    expect(rollbackRequests(plan, start, true)[0]?.remove).toEqual(['src/new.ts']);
    expect(rollbackCounts(plan, start, true)).toEqual({ restored: 3, kept: 0, removed: 1 });
    const memo = new Set([...start, fileKey(REPO, 'src/memo.txt')]);
    expect(rollbackRequests(plan, memo, false)).toEqual([
      { repoPath: REPO, paths: [...tracked, 'src/memo.txt'], remove: ['src/memo.txt'] },
    ]);
    expect(rollbackRequests(plan, new Set(), true)).toEqual([]);
  });

  it('디스크에서도 삭제 칸은 체크한 추가 파일이 있을 때만 보인다 (untracked 는 아니다)', () => {
    const plan = planOf();
    expect(picksNewFile(plan, allTracked(plan))).toBe(true);
    expect(picksNewFile(plan, keys('src/a.ts', 'src/memo.txt'))).toBe(false);
  });
});

describe('되돌리기 폴더 압축 옵션', () => {
  it('체크와 되돌릴 파일은 유지하고 숨은 폴더의 접힘 id에 묶음 이름을 붙인다', () => {
    const plan = planOf([entry('src/main/java/A.java', 'unmodified', 'modified')]);
    const checked = keys('src/main/java/A.java');
    const normal = rollbackRows(plan, checked, new Set(), false);
    const ancestor = normal.find((row) => row.kind === 'dir' && row.name === 'main');
    if (!ancestor) throw new Error('중간 폴더가 없습니다');
    const compact = rollbackRows(plan, checked, new Set());
    const dir = compact.find((row) => row.kind === 'dir');
    expect(dir?.name).toBe('src/main/java');
    expect(dir?.compactIds).toContain(ancestor.id);
    expect(dir?.check).toBe('checked');
    expect(compact.filter((row) => row.kind === 'file').map((row) => row.id)).toEqual(
      normal.filter((row) => row.kind === 'file').map((row) => row.id),
    );
    expect(
      rollbackRows(plan, checked, new Set([ancestor.id])).some((row) => row.kind === 'file'),
    ).toBe(false);
  });
});
