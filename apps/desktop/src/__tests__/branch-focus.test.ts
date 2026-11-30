import type { FolderBranch, FolderBranchIn } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import { folderFocusScope } from '../features/branches/branch-focus';

describe('폴더 탭 더블클릭의 저장소 범위 (folderFocusScope)', () => {
  const at = (repo: string): FolderBranchIn => ({
    path: `/f/${repo}`,
    color: 0,
    current: false,
    upstream: null,
    ahead: null,
    behind: null,
    gone: false,
  });
  const branch = (name: string, ...repos: FolderBranchIn[]): FolderBranch => ({
    name,
    remote: false,
    remoteName: null,
    repos,
  });

  it('그 branch 가 있는 저장소(목록 순서), 모든 저장소에 있거나 하나도 못 찾으면 좁히지 않는다', () => {
    const repos = ['a', 'b', 'c'].map((name) => ({ path: `/f/${name}` }));
    expect(folderFocusScope(branch('x', at('a'), at('b'), at('c')), repos)).toEqual([]);
    expect(folderFocusScope(branch('master', at('a')), repos)).toEqual(['/f/a']);
    expect(folderFocusScope(branch('z', at('c'), at('a')), repos)).toEqual(['/f/a', '/f/c']);
    expect(folderFocusScope(branch('gone', at('zz')), repos)).toEqual([]);
  });
});
