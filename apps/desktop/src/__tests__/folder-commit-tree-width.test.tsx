// Commit 트리의 가로 스크롤: 안쪽 상자의 최소 폭이 가장 긴 줄(화면 밖 줄 포함)만큼이고, 키로 옮겨도 가로 위치는 그대로다
import type { RepoChanges, RepoSummary, StatusEntry } from '@mgit/ipc';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearTreeWidthCache } from '../components/tree-width';
import { buildCommitRepos, commitTreeRows } from '../features/commit/commit-tree-model';
import { FolderCommitTree, type FolderCommitTreeProps } from '../features/commit/FolderCommitTree';

const REPO = '/f/web';
const NONE: ReadonlySet<string> = new Set();

/** 글자 하나를 10px 로 재는 canvas 흉내 */
beforeEach(() => {
  clearTreeWidthCache();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    font: '',
    measureText: (text: string) => ({ width: text.length * 10 }),
  } as unknown as CanvasRenderingContext2D);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  clearTreeWidthCache();
});

/** 트리를 그리고 안쪽 상자의 최소 폭을 돌려준다 */
function show(
  paths: string[],
  { branch = 'main', ...props }: Partial<FolderCommitTreeProps> & { branch?: string } = {},
) {
  const entries = paths.map(
    (path): StatusEntry => ({
      path,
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
      [
        {
          path: REPO,
          name: 'web',
          branch,
          entries,
          summary: { conflicted: 0 },
        } as unknown as RepoChanges,
      ],
      [{ path: REPO, name: 'web', branch, detached: false, color: 1 } as unknown as RepoSummary],
    ),
    NONE,
  );
  render(
    <FolderCommitTree
      rows={rows}
      busyRepos={NONE}
      processing={NONE}
      locked={false}
      onToggleCheck={() => {}}
      onToggleExpand={() => {}}
      onOpen={() => {}}
      menu={() => []}
      {...props}
    />,
  );
  const tree = screen.getByRole('tree');
  const width = () => Number.parseFloat((tree.firstElementChild as HTMLElement).style.minWidth);
  return { tree, rows, width };
}

describe('Commit 트리의 가로 폭', () => {
  it('파일 이름·압축한 폴더·branch 가운데 가장 긴 줄만큼 넓다', () => {
    const base = show(['a.ts']).width();
    expect(base).toBeGreaterThan(0);
    cleanup();
    const file = show([`${'f'.repeat(60)}.ts`]).width();
    expect(file).toBeGreaterThan(600);
    cleanup();
    const dir = show([`${'d'.repeat(40)}/${'e'.repeat(40)}/a.ts`]).width();
    expect(dir).toBeGreaterThan(810);
    cleanup();
    const branch = show(['a.ts'], { branch: 'b'.repeat(70) }).width();
    expect(branch).toBeGreaterThan(700);
  });

  it('줄 끝에 덧붙인 글자와 처리 중 글자도 폭에 든다', () => {
    const plain = show([`${'f'.repeat(60)}.ts`]).width();
    cleanup();
    const noted = show([`${'f'.repeat(60)}.ts`], { note: () => 'n'.repeat(20) }).width();
    expect(noted).toBeGreaterThanOrEqual(plain + 200);
    cleanup();
    const all = show([`${'f'.repeat(60)}.ts`]).rows;
    cleanup();
    const busy = show([`${'f'.repeat(60)}.ts`], {
      processing: new Set(all.map((r) => r.id)),
    }).width();
    expect(busy).toBeGreaterThan(plain);
  });

  it('화면 밖의 긴 줄도 잰다', () => {
    const many = Array.from({ length: 300 }, (_, i) => `f${String(i).padStart(3, '0')}.ts`);
    const { tree, width } = show([...many, `z${'z'.repeat(80)}.ts`]);
    expect(tree.querySelectorAll('[role="treeitem"]').length).toBeLessThan(300);
    expect(width()).toBeGreaterThan(800);
  });

  it('키로 옮겨도 가로 위치는 그대로다', () => {
    const { tree } = show(['a.ts', 'b.ts', `${'f'.repeat(60)}.ts`]);
    tree.scrollLeft = 120;
    for (const key of ['Home', 'ArrowDown', 'ArrowDown', 'End', 'ArrowUp']) {
      act(() => {
        fireEvent.keyDown(tree, { key });
      });
    }
    expect(tree.scrollLeft).toBe(120);
  });
});
