import { settingsStorage } from '@mgit/storage';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TreeViewOptions } from '../components/TreeViewOptions';
import {
  getCompactFolders,
  setCompactFolders,
  type TreeViewKind,
  useCompactFolders,
} from '../store/tree-view-preferences';
import { tick } from './dialog-stub';

const kinds: readonly TreeViewKind[] = [
  'project',
  'commit',
  'comparison',
  'commitDetail',
  'stash',
  'rollback',
];
afterEach(() => {
  cleanup();
  for (const kind of kinds) setCompactFolders(kind, true);
});

/** 같은 종류의 설정을 구독하는 화면을 흉내 낸다. */
function Value({ kind, name }: { kind: TreeViewKind; name: string }) {
  const on = useCompactFolders(kind);
  return <output aria-label={name}>{String(on)}</output>;
}

describe('파일 트리 보기 옵션', () => {
  it('기본은 모두 켜지고 같은 종류 화면만 즉시 갱신하며 저장값을 다시 읽는다', async () => {
    expect(kinds.every(getCompactFolders)).toBe(true);
    render(
      <>
        <Value kind="project" name="첫 Project" />
        <Value kind="project" name="둘째 Project" />
        <Value kind="comparison" name="비교" />
      </>,
    );
    act(() => setCompactFolders('project', false));
    expect(screen.getByLabelText('첫 Project').textContent).toBe('false');
    expect(screen.getByLabelText('둘째 Project').textContent).toBe('false');
    expect(screen.getByLabelText('비교').textContent).toBe('true');
    expect(JSON.parse(settingsStorage.getItem('mgit.tree.compactFolders') ?? '{}').project).toBe(
      false,
    );
    vi.resetModules();
    const restored = await import('../store/tree-view-preferences');
    expect(restored.getCompactFolders('project')).toBe(false);
    expect(restored.getCompactFolders('comparison')).toBe(true);
  });

  it('네이티브 dialog 안에 메뉴를 포털하고 키보드로 열어 마우스로 체크를 바꾼다', async () => {
    render(
      <dialog open aria-label="되돌리기">
        <TreeViewOptions kind="rollback" />
      </dialog>,
    );
    const dialog = screen.getByRole('dialog');
    const button = within(dialog).getByRole('button', { name: S.treeView.options });
    fireEvent.keyDown(button, { key: 'Enter' });
    await tick();
    const menu = within(dialog).getByRole('menu');
    const check = within(menu).getByRole('menuitemcheckbox', { name: S.treeView.compactFolders });
    expect(check.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(check);
    await tick();
    expect(getCompactFolders('rollback')).toBe(false);
    expect(check.getAttribute('aria-checked')).toBe('false');
    fireEvent.keyDown(check, { key: 'Enter' });
    await tick();
    expect(getCompactFolders('rollback')).toBe(true);
    fireEvent.keyDown(check, { key: 'Escape' });
    await tick();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });
});
