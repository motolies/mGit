import type { FsDirListing, FsEntry } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import { createFileTree, type FileTreeSource, LIST_CONCURRENCY } from '../store/file-tree';

/** 목록에 사용할 파일·폴더 항목을 만든다. */
function entry(name: string, kind: FsEntry['kind'] = 'dir'): FsEntry {
  return { name, kind, size: null, mtimeMs: null, openable: kind === 'file' };
}

/** 완전한 디렉터리 응답을 만든다. */
function listing(entries: FsEntry[]): Extract<FsDirListing, { kind: 'listed' }> {
  return { kind: 'listed', entries, total: entries.length, truncated: false, nonUtf8Names: 0 };
}

/** 응답 시점을 제어해 접기·옵션 변경과 조회 사이의 경합을 확인한다. */
function fixture() {
  const calls: string[] = [];
  const pending = new Map<string, (result: FsDirListing) => void>();
  const source: FileTreeSource = {
    list: (dir) => {
      calls.push(dir);
      return new Promise((resolve) => pending.set(dir, resolve));
    },
    read: async () => ({ kind: 'missing' }),
  };
  const tree = createFileTree(source);
  const answer = async (dir: string, result: FsDirListing) => {
    const resolve = pending.get(dir);
    if (!resolve) throw new Error(`요청 없음: ${dir}`);
    pending.delete(dir);
    resolve(result);
    await new Promise<void>((done) => setTimeout(done, 0));
  };
  return { tree, calls, answer, pending };
}

/** 루트 아래의 src만 읽을 준비를 한다. 루트 자체는 단일 폴더라도 자동 탐색하지 않는다. */
async function opened() {
  const f = fixture();
  f.tree.getState().setCompactFolders(true);
  await f.answer('', listing([entry('src')]));
  expect(f.calls).toEqual(['']);
  f.tree.getState().setExpanded('src', true);
  return f;
}

describe('Project 압축 보기의 단일 폴더 사슬 조회', () => {
  it('한 번 펼치면 사슬을 이어 읽고 파일에서 멈추며, 접었다 펴도 캐시를 재사용한다', async () => {
    const f = await opened();
    await f.answer('src', listing([entry('main')]));
    await f.answer('src/main', listing([entry('java')]));
    await f.answer('src/main/java', listing([entry('Main.java', 'file')]));
    expect(f.calls).toEqual(['', 'src', 'src/main', 'src/main/java']);
    expect(f.tree.getState().expanded).toEqual({
      '': true,
      src: true,
      'src/main': true,
      'src/main/java': true,
    });
    f.tree.getState().setExpanded('src/main/java', false);
    f.tree.getState().open();
    expect(f.tree.getState().expanded['src/main/java']).toBeUndefined();
    f.tree.getState().setExpanded('src/main/java', true);
    f.tree.getState().open();
    expect(f.calls).toEqual(['', 'src', 'src/main', 'src/main/java']);
  });

  it.each([
    ['분기', listing([entry('main'), entry('test')])],
    ['파일 혼재', listing([entry('main'), entry('README.md', 'file')])],
    ['심볼릭 링크', listing([entry('main', 'symlink')])],
    ['잘린 목록', { ...listing([entry('main')]), total: 2, truncated: true }],
    ['이름 누락', { ...listing([entry('main')]), nonUtf8Names: 1 }],
    ['권한 오류', { kind: 'denied' as const }],
    ['사라진 폴더', { kind: 'missing' as const }],
  ])('%s에서는 추정해서 하위 폴더를 읽지 않는다', async (_, result) => {
    const f = await opened();
    await f.answer('src', result);
    expect(f.calls).toEqual(['', 'src']);
    expect(f.tree.getState().expanded['src/main']).toBeUndefined();
  });

  it.each(['src', 'src/main'])('압축 경계 %s를 넘지 않는다', async (boundary) => {
    const f = fixture();
    f.tree.getState().setCompactFolders(true, [boundary]);
    await f.answer('', listing([entry('src')]));
    f.tree.getState().setExpanded('src', true);
    await f.answer('src', listing([entry('main')]));
    expect(f.calls).toEqual(['', 'src']);
    f.tree.getState().setExpanded('src/main', true);
    await f.answer('src/main', listing([entry('java')]));
    expect(f.calls.includes('src/main/java')).toBe(boundary !== 'src/main');
  });

  it.each(['collapse', 'off', 'dispose'] as const)(
    '조회 중 %s 뒤에 응답이 와도 후속 사슬을 펼치지 않는다',
    async (action) => {
      const f = await opened();
      await f.answer('src', listing([entry('main')]));
      if (action === 'collapse') f.tree.getState().setExpanded('src', false);
      if (action === 'off') f.tree.getState().setCompactFolders(false);
      if (action === 'dispose') f.tree.getState().dispose();
      await f.answer('src/main', listing([entry('java')]));
      expect(f.calls).toEqual(['', 'src', 'src/main']);
      expect(f.tree.getState().expanded['src/main/java']).toBeUndefined();
      if (action === 'collapse') expect(f.tree.getState().expanded.src).toBeUndefined();
    },
  );

  it('옵션을 켜면 이미 펼친 경로만 이어 읽고 다른 닫힌 가지는 읽지 않는다', async () => {
    const f = fixture();
    f.tree.getState().open();
    await f.answer('', listing([entry('src'), entry('closed')]));
    f.tree.getState().setExpanded('src', true);
    await f.answer('src', listing([entry('main')]));
    expect(f.calls).toEqual(['', 'src']);
    f.tree.getState().setCompactFolders(true);
    await f.answer('src/main', listing([entry('App.java', 'file')]));
    expect(f.calls).toEqual(['', 'src', 'src/main']);
  });

  it('사용자가 접은 마지막 폴더는 옵션을 다시 켜거나 갱신해도 열지 않는다', async () => {
    const f = await opened();
    await f.answer('src', listing([entry('main')]));
    await f.answer('src/main', listing([entry('java')]));
    await f.answer('src/main/java', listing([entry('App.java', 'file')]));
    f.tree.getState().setExpanded('src/main/java', false);
    f.tree.getState().setCompactFolders(false);
    f.tree.getState().setCompactFolders(true);
    const refresh = f.tree.getState().reload();
    await f.answer('', listing([entry('src')]));
    await f.answer('src', listing([entry('main')]));
    await f.answer('src/main', listing([entry('java')]));
    await refresh;
    expect(f.tree.getState().expanded['src/main/java']).toBeUndefined();
    expect(f.calls.filter((dir) => dir === 'src/main/java')).toHaveLength(1);
  });

  it('조회 중 새로 지정한 경계에서 후속 사슬을 멈춘다', async () => {
    const f = await opened();
    f.tree.getState().setCompactFolders(true, ['src/main']);
    await f.answer('src', listing([entry('main')]));
    expect(f.calls).toEqual(['', 'src']);
  });

  it('갱신 중 조상의 옛 목록을 근거로 사라진 가지를 더 읽지 않는다', async () => {
    const f = await opened();
    await f.answer('src', listing([entry('main')]));
    await f.answer('src/main', listing([entry('App.java', 'file')]));
    const refresh = f.tree.getState().reload();
    await f.answer('src/main', listing([entry('java')]));
    expect(f.calls).not.toContain('src/main/java');
    await f.answer('', listing([]));
    await f.answer('src', listing([entry('main')]));
    await refresh;
    expect(f.calls).not.toContain('src/main/java');
    expect(f.tree.getState().expanded).toEqual({ '': true });
  });

  it('여러 펼친 사슬에서도 기존 동시 조회 상한을 지킨다', async () => {
    const f = fixture();
    f.tree.getState().setCompactFolders(true);
    const roots = Array.from({ length: LIST_CONCURRENCY + 2 }, (_, i) => `dir${i}`);
    await f.answer('', listing(roots.map((name) => entry(name))));
    for (const name of roots) f.tree.getState().setExpanded(name, true);
    expect(f.pending.size).toBe(LIST_CONCURRENCY);
    for (const name of roots) {
      await f.answer(name, listing([entry('child')]));
      expect(f.pending.size).toBeLessThanOrEqual(LIST_CONCURRENCY);
    }
    for (const name of roots) {
      await f.answer(`${name}/child`, listing([entry('leaf.txt', 'file')]));
      expect(f.pending.size).toBeLessThanOrEqual(LIST_CONCURRENCY);
    }
    expect(f.calls).toHaveLength(1 + roots.length * 2);
  });

  it('선택·범위 기준점을 마지막 폴더로 함께 대응하고 중복과 불필요한 통지를 없앤다', () => {
    const f = fixture();
    f.tree.setState({
      selection: { src: true, 'src/main': true, 'other.txt': true },
      selected: 'src',
      anchor: 'src/main',
    });
    let changes = 0;
    f.tree.subscribe(() => changes++);
    const aliases = new Map([
      ['src', 'src/main/java'],
      ['src/main', 'src/main/java'],
    ]);
    f.tree.getState().remapSelection(aliases);
    expect(f.tree.getState()).toMatchObject({
      selection: { 'src/main/java': true, 'other.txt': true },
      selected: 'src/main/java',
      anchor: 'src/main/java',
    });
    const selection = f.tree.getState().selection;
    f.tree.getState().remapSelection(aliases);
    expect(changes).toBe(1);
    expect(f.tree.getState().selection).toBe(selection);
  });
});
