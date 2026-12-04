import type { FsEntry } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import {
  compactProjectSelection,
  compactProjectTree,
} from '../features/project/compact-project-tree';
import { filterProjectTree } from '../features/project/project-filter';
import { flattenProjectTree } from '../features/project/project-tree-model';
import type { DirMap, DirState } from '../store/file-tree';

/** 완전히 읽힌 디렉터리 나열을 만든다. */
function listed(names: string[]): DirState {
  const entries: FsEntry[] = names.map((name) => ({
    name: name.replace(/\/$/, ''),
    kind: name.endsWith('/') ? 'dir' : 'file',
    openable: !name.endsWith('/'),
    size: 1,
    mtimeMs: 0,
  }));
  return {
    load: { state: 'listed', entries, total: entries.length, truncated: false, nonUtf8Names: 0 },
    pending: false,
    limit: null,
  };
}
const dirs: DirMap = {
  '': listed(['src/', 'readme.md']),
  src: listed(['main/']),
  'src/main': listed(['java/']),
  'src/main/java': listed(['A.java', 'B.java']),
};
const expanded = { '': true, src: true, 'src/main': true, 'src/main/java': true } as const;
const none = new Set<string>();

/** 화면 행의 이름만 골라 압축 전후를 비교한다. */
function names(rows: ReturnType<typeof flattenProjectTree>) {
  return rows.map((row) => (row.kind === 'entry' ? row.name : row.kind));
}

describe('Project 폴더 경로 압축', () => {
  it('폴더 사슬을 합치고 실제 경로·부모·깊이·형제 위치를 보존한다', () => {
    const source = flattenProjectTree(dirs, expanded);
    const result = compactProjectTree(source, none);
    expect(names([...result.rows])).toEqual([
      'root',
      'src/main/java',
      'A.java',
      'B.java',
      'readme.md',
    ]);
    expect(result.rows[1]).toMatchObject({
      path: 'src/main/java',
      depth: 1,
      parentId: '',
      setSize: 2,
      posInSet: 1,
      compactPaths: ['src', 'src/main', 'src/main/java'],
    });
    expect(result.rows[2]).toMatchObject({ depth: 2, parentId: 'src/main/java', setSize: 2 });
    expect(names(source)).toContain('main');
    expect(
      compactProjectSelection(
        { src: true, 'src/main': true, 'src/main/java/A.java': true },
        result.aliases,
      ),
    ).toEqual({ 'src/main/java': true, 'src/main/java/A.java': true });
  });
  it('마지막 폴더를 접어도 압축 이름은 유지하고 자식은 숨긴다', () => {
    const result = compactProjectTree(
      flattenProjectTree(dirs, { '': true, src: true, 'src/main': true }),
      none,
    );
    expect(names([...result.rows])).toEqual(['root', 'src/main/java', 'readme.md']);
    expect(result.rows[1]).toMatchObject({ expanded: false });
  });
  it('저장소·모듈·편집 행 경계의 양쪽을 합치지 않는다', () => {
    const source = flattenProjectTree(dirs, expanded);
    const result = compactProjectTree(source, new Set(['src/main']));
    expect(result.rows).toBe(source);
    expect(result.aliases.size).toBe(0);
  });
  it('분기와 파일이 함께 있는 폴더는 그대로 두며 단일 파일은 이름에 합치지 않는다', () => {
    const branching = { ...dirs, src: listed(['main/', 'test/', 'pom.xml']) };
    const result = compactProjectTree(flattenProjectTree(branching, expanded), none);
    expect(names([...result.rows])).toEqual([
      'root',
      'src',
      'main/java',
      'A.java',
      'B.java',
      'test',
      'pom.xml',
      'readme.md',
    ]);
    const one = flattenProjectTree(
      { '': listed(['a/']), a: listed(['file.txt']) },
      { '': true, a: true },
    );
    expect(compactProjectTree(one, none).rows).toBe(one);
  });
  it.each(['truncated', 'nonUtf8', 'error', 'loading'] as const)(
    '%s 상태를 단일 폴더로 추정하지 않는다',
    (kind) => {
      const state = listed(['main/']);
      if (state.load.state !== 'listed') throw new Error('목록 없음');
      if (kind === 'truncated') state.load.truncated = true;
      else if (kind === 'nonUtf8') state.load.nonUtf8Names = 1;
      else
        state.load = kind === 'error' ? { state: 'error', error: 'failed' } : { state: 'loading' };
      const result = compactProjectTree(
        flattenProjectTree({ ...dirs, src: state }, expanded),
        none,
      );
      expect(result.rows[1]).toMatchObject({ name: 'src', path: 'src' });
    },
  );
  it('필터 결과를 합치고 여러 폴더에서 맞은 글자 위치와 탐색 대상을 옮긴다', () => {
    const filtered = filterProjectTree(
      { dirs: {}, files: ['src/main/java/A.java'], changed: null },
      [],
    );
    const result = compactProjectTree(
      filtered.rows,
      none,
      new Map([
        ['src', [0, 1]],
        ['src/main', [1, 2]],
        ['src/main/java', [0]],
      ]),
      new Set(['src']),
    );
    expect(result.rows[1]).toMatchObject({ name: 'src/main/java' });
    expect(result.marks.get('src/main/java')).toEqual([0, 1, 5, 6, 9]);
    expect(result.hits.has('src/main/java')).toBe(true);
  });
});
