// 되돌리기 화면: 체크 트리·결과 글자·요약·지우기 칸·취소/되돌리기
import type { OpKind, RepoSummary, StatusEntry } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rollbackGroups } from '../features/project/file-actions-menu';
import { RollbackDialog } from '../features/rollback/RollbackDialog';
import { installDialogStub, removeDialogStub } from './dialog-stub';

beforeAll(() => {
  // 가상 스크롤이라 모든 줄이 그려지도록 높게 잡는다
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 3000 });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 1200 });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { get: () => 3000 });
});
beforeEach(() => installDialogStub());
afterEach(() => {
  cleanup();
  removeDialogStub();
});

const REPO = '/w/api';

/** status 항목 하나 */
function entry(
  path: string,
  index: StatusEntry['index'],
  worktree: StatusEntry['worktree'],
): StatusEntry {
  return {
    path,
    origPath: null,
    index,
    worktree,
    submodule: null,
    conflict: null,
    renameScore: null,
  };
}

const ENTRIES = [
  entry('src/a.ts', 'unmodified', 'modified'),
  entry('src/new.ts', 'added', 'unmodified'),
  entry('src/memo.txt', 'unmodified', 'untracked'),
];

/** 화면을 띄운다 */
function open(entries: StatusEntry[] = ENTRIES, path = '', op: OpKind | null = null) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  render(
    <RollbackDialog
      groups={rollbackGroups([{ repoPath: REPO, path }], () => entries)}
      summaryOf={(path) =>
        ({ path, name: 'api', branch: 'main', detached: false, color: 1, op }) as RepoSummary
      }
      onConfirm={onConfirm}
      onCancel={onCancel}
    />,
  );
  const dialog = within(screen.getByRole('dialog', { name: S.rollback.titleOf('api') }));
  const tree = dialog.getByRole('tree', { name: S.rollback.tree });
  /** 그 이름의 줄 */
  const row = (name: string, nth = 0) => {
    const found = within(tree)
      .getAllByRole('treeitem')
      .filter((r) => [...r.querySelectorAll('span')].some((s) => s.textContent === name))[nth];
    if (!found) throw new Error(`줄 없음: ${name}`);
    return found;
  };
  return {
    onConfirm,
    onCancel,
    dialog,
    tree,
    row,
    check: (name: string, nth = 0) => row(name, nth).getAttribute('aria-checked'),
    click: (el: HTMLElement) => act(() => fireEvent.click(el)),
    /** 그 이름의 줄의 체크 상자를 누른다 */
    pick: (name: string) =>
      act(() => fireEvent.click(row(name).querySelector('[data-check]') as HTMLElement)),
    confirm: () => dialog.getByRole('button', { name: S.rollback.confirm }) as HTMLButtonElement,
    counts: () => dialog.getByRole('status').textContent,
  };
}

/** 결과별 수의 글자 */
const counts = (restored: number, kept: number, removed: number) =>
  S.rollback.restored(restored) + S.rollback.kept(kept) + S.rollback.removed(removed);

describe('되돌리기 화면', () => {
  it('아무것도 고르지 않은 채 연다. 처음 포커스는 취소, 고를 때까지 되돌릴 수 없다', () => {
    const d = open();
    expect(document.activeElement).toBe(d.dialog.getByRole('button', { name: S.confirm.cancel }));
    expect(d.check(S.rollback.tracked)).toBe('false');
    expect(d.check(S.rollback.untracked)).toBe('false');
    expect(d.confirm().disabled).toBe(true);
    expect(d.counts()).toBe(S.rollback.pick);
    expect(d.dialog.queryByRole('checkbox', { name: S.rollback.removeAdded })).toBeNull();
  });

  it('묶음을 고르면 결과 글자·요약을 보이고, 되돌리면 고른 추적 파일만, 지울 것 없이 넘긴다', () => {
    const d = open();
    d.pick(S.rollback.tracked);
    expect(d.check(S.rollback.tracked)).toBe('true');
    expect(d.check(S.rollback.untracked)).toBe('false');
    expect(d.row('a.ts').textContent).toContain(S.rollback.effect.restore);
    expect(d.row('new.ts').textContent).toContain(S.rollback.effect.unstage);
    expect(d.row('memo.txt').textContent).toContain(S.rollback.effect.remove);
    expect(d.counts()).toBe(counts(1, 1, 0));
    d.click(d.confirm());
    expect(d.onConfirm).toHaveBeenCalledWith([
      { repoPath: REPO, paths: ['src/a.ts', 'src/new.ts'], remove: [] },
    ]);
  });

  it('추가 파일을 디스크에서도 지우기를 켜면 그 줄의 글자·요약·지울 경로가 바뀐다', () => {
    const d = open();
    d.pick(S.rollback.tracked);
    d.click(d.dialog.getByRole('checkbox', { name: S.rollback.removeAdded }));
    expect(d.row('new.ts').textContent).toContain(S.rollback.effect.remove);
    expect(d.counts()).toBe(counts(1, 0, 1));
    d.click(d.confirm());
    expect(d.onConfirm.mock.lastCall?.[0][0].remove).toEqual(['src/new.ts']);
  });

  it('상자·파일 클릭·Space 로 체크를 뒤집는다. untracked 를 체크하면 지울 경로에 든다', () => {
    const d = open();
    d.pick(S.rollback.tracked);
    d.pick('memo.txt');
    expect(d.check('memo.txt')).toBe('true');
    d.click(d.row('new.ts'));
    expect(d.check('new.ts')).toBe('false');
    expect(d.check(S.rollback.tracked)).toBe('mixed');
    // 체크한 추가 파일이 없으면 지우기 칸도 없다
    expect(d.dialog.queryByRole('checkbox', { name: S.rollback.removeAdded })).toBeNull();
    act(() => fireEvent.keyDown(d.tree, { key: ' ' }));
    expect(d.check('new.ts')).toBe('true');
    d.click(d.confirm());
    expect(d.onConfirm).toHaveBeenCalledWith([
      {
        repoPath: REPO,
        paths: ['src/a.ts', 'src/new.ts', 'src/memo.txt'],
        remove: ['src/memo.txt'],
      },
    ]);
  });

  it('체크가 하나도 없으면 되돌릴 수 없다. 취소·Esc 는 부르지 않고 닫는다', () => {
    const d = open(ENTRIES, 'src/memo.txt');
    expect(d.check('memo.txt')).toBe('true');
    d.click(d.row('memo.txt'));
    expect(d.confirm().disabled).toBe(true);
    act(() => fireEvent.submit(d.confirm().form as HTMLFormElement));
    expect(d.onConfirm).not.toHaveBeenCalled();
    d.click(d.dialog.getByRole('button', { name: S.confirm.cancel }));
    expect(d.onCancel).toHaveBeenCalledTimes(1);
  });

  it('뺀 파일의 사유를 보인다: 진행 중 작업의 stage 된 파일, 하위 저장소', () => {
    const d = open([...ENTRIES, entry('lib/', 'unmodified', 'untracked')], '', 'merge');
    expect(d.dialog.getByText(S.rollback.excludedStaged(1))).toBeTruthy();
    expect(d.dialog.getByText(S.rollback.excludedNested(1))).toBeTruthy();
    expect(() => d.row('new.ts')).toThrow();
  });

  it('파일 명령(diff·stage·되돌리기)의 영역이 아니다 — 되돌리기 화면이 겹쳐 열리지 않게', () => {
    const d = open();
    expect(d.tree.hasAttribute('data-command-scope')).toBe(false);
  });
});
