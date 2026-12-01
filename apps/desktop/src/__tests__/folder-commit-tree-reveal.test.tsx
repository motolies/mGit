import type { RepoChanges, StatusEntry } from '@mgit/ipc';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildCommitRepos, commitTreeRows, fileRowId } from '../features/commit/commit-tree-model';
import { FolderCommitTree, type FolderCommitTreeProps } from '../features/commit/FolderCommitTree';

const REPO = '/f/web';
const ROW_H = 22;
const VIEW_H = 220;
const scrollTo = vi.fn();
const originals = {
  offsetHeight: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight'),
  offsetWidth: Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth'),
  clientHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight'),
  scrollHeight: Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight'),
  scrollTo: Element.prototype.scrollTo,
};

/** 파일 100개짜리 저장소 하나의 트리 줄 (0 = 저장소, 1 부터 파일) */
const entries = Array.from(
  { length: 100 },
  (_, i): StatusEntry => ({
    path: `f${String(i).padStart(3, '0')}.ts`,
    origPath: null,
    index: 'unmodified',
    worktree: 'modified',
    submodule: null,
    conflict: null,
    renameScore: null,
  }),
);
const rows = commitTreeRows(
  buildCommitRepos(
    [{ path: REPO, name: 'web', branch: 'main', entries } as unknown as RepoChanges],
    [],
  ),
  new Set(),
);
const indexOf = (path: string) => rows.findIndex((r) => r.id === fileRowId(REPO, path));

beforeEach(() => {
  scrollTo.mockClear();
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
    configurable: true,
    get: () => VIEW_H,
  });
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
    configurable: true,
    get: () => 300,
  });
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get: () => VIEW_H,
  });
  Object.defineProperty(Element.prototype, 'scrollHeight', {
    configurable: true,
    get: () => rows.length * ROW_H + 8,
  });
  Element.prototype.scrollTo = scrollTo as unknown as typeof Element.prototype.scrollTo;
});

afterEach(() => {
  cleanup();
  for (const [name, proto] of [
    ['offsetHeight', HTMLElement.prototype],
    ['offsetWidth', HTMLElement.prototype],
    ['clientHeight', Element.prototype],
    ['scrollHeight', Element.prototype],
  ] as const) {
    const descriptor = originals[name];
    if (descriptor) Object.defineProperty(proto, name, descriptor);
  }
  Element.prototype.scrollTo = originals.scrollTo;
});

/** 트리를 그리고 보일 줄을 요청한다 */
function show(reveal: FolderCommitTreeProps['reveal']) {
  const onRevealed = vi.fn();
  render(
    <FolderCommitTree
      rows={rows}
      busyRepos={new Set()}
      processing={new Set()}
      locked={false}
      onToggleCheck={() => {}}
      onToggleExpand={() => {}}
      onOpen={() => {}}
      menu={() => []}
      reveal={reveal}
      onRevealed={onRevealed}
    />,
  );
  return onRevealed;
}
/** 마지막으로 옮긴 스크롤 위치. 옮기지 않았으면 null */
const lastTop = () => (scrollTo.mock.lastCall?.[0] as { top: number } | undefined)?.top ?? null;

describe('Commit 트리의 줄 보이기 스크롤', () => {
  it('보는 파일의 줄이 화면 밖이면 보일 만큼만 스크롤한다', () => {
    const index = indexOf('f050.ts');
    const onRevealed = show({ index, seq: 1, follow: true });
    const top = lastTop();
    // 아래에 있는 줄은 화면 맨 아래에 걸친다 (맨 위로 끌어올리지 않는다)
    expect(top).not.toBeNull();
    expect(index * ROW_H + ROW_H).toBeLessThanOrEqual((top ?? 0) + VIEW_H);
    expect(index * ROW_H).toBeGreaterThan((top ?? 0) + VIEW_H / 2);
    expect(onRevealed).toHaveBeenCalledWith(1);
  });

  it('이미 보이는 줄이면 움직이지 않는다', () => {
    const onRevealed = show({ index: indexOf('f003.ts'), seq: 2, follow: true });
    expect(lastTop() ?? 0).toBe(0);
    expect(onRevealed).toHaveBeenCalledWith(2);
  });

  it('작업 띠의 저장소 줄 요청은 전처럼 그 줄을 맨 위에 둔다', () => {
    const index = indexOf('f050.ts');
    show({ index, seq: 3, follow: false });
    expect(Math.abs((lastTop() ?? 0) - index * ROW_H)).toBeLessThanOrEqual(8);
  });
});
