// 저장소 탭 변경 트리의 체크 → 세션 stage·unstage 인자. 세션 stage 는 충돌·하위 저장소를 가리지 않으므로 여기서 가린다
import type { StatusEntry } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import { indexRequest } from '../features/changes/repo-index';
import {
  buildCommitRepos,
  type CommitDirRow,
  type CommitFileRow,
  type CommitRepoRow,
  commitTreeRows,
} from '../features/commit/commit-tree-model';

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

const MODIFIED = entry('src/a.ts', 'unmodified', 'modified');
const STAGED = entry('src/b.ts', 'modified', 'unmodified');
const PARTIAL = entry('src/c.ts', 'modified', 'modified');
const MOVED = entry('src/new.ts', 'renamed', 'unmodified', { origPath: 'src/old.ts' });
const UNTRACKED = entry('src/x.txt', 'unmodified', 'untracked');
const CONFLICT = entry('src/z.ts', 'unmerged', 'unmerged', { conflict: 'bothModified' });
const NESTED = entry('src/lib/', 'unmodified', 'untracked');
const OUTSIDE = entry('srcx/o.ts', 'unmodified', 'modified');

/** 그 종류·이름의 줄에서 부를 것 */
function ask(
  entries: StatusEntry[],
  kind: 'repo' | 'dir' | 'file',
  name: string,
  op: 'stage' | 'unstage',
) {
  const repos = buildCommitRepos(
    [
      {
        path: '/r',
        name: 'r',
        branch: 'main',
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
    ],
    [],
  );
  const row = commitTreeRows(repos, new Set()).find((r) => r.kind === kind && r.name === name);
  if (!row) {
    throw new Error(`줄 없음: ${kind} ${name}`);
  }
  return indexRequest(entries, row as CommitRepoRow | CommitDirRow | CommitFileRow, op);
}

describe('indexRequest', () => {
  it('충돌이 없으면 저장소는 전부, 폴더는 그 폴더 하나로 부른다', () => {
    const entries = [MODIFIED, STAGED, UNTRACKED, OUTSIDE];
    for (const op of ['stage', 'unstage'] as const) {
      expect(ask(entries, 'repo', 'r', op)).toEqual({ all: true, paths: [], skipped: [] });
      expect(ask(entries, 'dir', 'src', op)).toEqual({ all: false, paths: ['src'], skipped: [] });
    }
  });

  it('파일은 그 경로, 이름 변경의 unstage 는 옛 경로도', () => {
    const entries = [MODIFIED, MOVED];
    expect(ask(entries, 'file', 'a.ts', 'stage').paths).toEqual(['src/a.ts']);
    expect(ask(entries, 'file', 'new.ts', 'unstage').paths).toEqual(['src/new.ts', 'src/old.ts']);
  });

  it('충돌이 있으면 충돌만 빼고 파일로 푼다: stage 는 작업 트리 쪽, unstage 는 index 쪽(옛 경로 포함)', () => {
    const entries = [MODIFIED, STAGED, PARTIAL, MOVED, UNTRACKED, CONFLICT, OUTSIDE];
    expect(ask(entries, 'dir', 'src', 'stage')).toEqual({
      all: false,
      paths: ['src/a.ts', 'src/c.ts', 'src/x.txt'],
      skipped: ['src/z.ts'],
    });
    expect(ask(entries, 'dir', 'src', 'unstage')).toEqual({
      all: false,
      paths: ['src/b.ts', 'src/c.ts', 'src/new.ts', 'src/old.ts'],
      skipped: ['src/z.ts'],
    });
    expect(ask(entries, 'repo', 'r', 'stage')).toEqual({
      all: false,
      paths: ['src/a.ts', 'src/c.ts', 'src/x.txt', 'srcx/o.ts'],
      skipped: ['src/z.ts'],
    });
    // 충돌이 없는 옆 폴더는 그대로 폴더로
    expect(ask(entries, 'dir', 'srcx', 'stage').paths).toEqual(['srcx']);
  });

  it('폴더 안에 하위 저장소가 있으면 stage 는 파일로 풀어 그 경로를 남긴다 (코어가 거부하고 묻는다). 저장소 전체는 stageAll 이 검사한다', () => {
    const entries = [MODIFIED, NESTED];
    expect(ask(entries, 'dir', 'src', 'stage').paths).toEqual(['src/a.ts', 'src/lib/']);
    expect(ask(entries, 'dir', 'src', 'unstage').paths).toEqual(['src']);
    expect(ask(entries, 'repo', 'r', 'stage').all).toBe(true);
  });

  it('충돌뿐이면 할 일이 없다', () => {
    expect(ask([CONFLICT], 'repo', 'r', 'stage')).toEqual({
      all: false,
      paths: [],
      skipped: ['src/z.ts'],
    });
  });
});
