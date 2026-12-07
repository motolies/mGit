import { S } from '@mgit/ui';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { revealLabel } from '../features/project/file-actions-menu';
import { useEditorFileMenu } from '../features/workspace/use-current-file';
import { useAppStore } from '../store/app-store-instance';
import { clearFileSession, registerFilePath } from '../store/file-sessions';
import { fileViewDoc, worktreeDiffDoc } from '../store/workspace-store';

const original = useAppStore.getState();
const ID = 99001;

afterEach(() => {
  cleanup();
  clearFileSession(ID);
  useAppStore.setState(original, true);
});

/** 실제 경로를 여는 앱 동작을 감시하면서 탭 경로 공간만 준비한다. */
function setup(kind: 'repo' | 'folder' | 'files') {
  const openExternal = vi.fn(async () => true);
  const openInTerminal = vi.fn(async () => true);
  useAppStore.setState({
    sessions: {
      [ID]: {
        id: ID,
        kind,
        path: kind === 'files' ? `mgit-files:${ID}` : '/한글 project',
        name: 'project',
        parent: null,
      },
    },
    sessionOrder: [ID],
    activeSessionId: ID,
    openExternal,
    openInTerminal,
  });
  return { ...renderHook(useEditorFileMenu), openExternal, openInTerminal };
}

it.each(['repo', 'folder'] as const)(
  '%s 일반 파일 메뉴는 Finder를 중복하지 않고 뒤에 터미널을 붙인다',
  (kind) => {
    const { result, openExternal, openInTerminal } = setup(kind);
    const doc = {
      ...fileViewDoc({
        name: '같은 이름.ts',
        path: 'src/같은 이름.ts',
        repoPath: null,
        repoName: null,
      }),
      pinned: true,
    };
    const menu = result.current(doc);
    const open = menu.filter(
      (item) => item.label === revealLabel() || item.label === S.actions.openTerminal,
    );
    expect(open.map((item) => item.label)).toEqual([revealLabel(), S.actions.openTerminal]);
    open[0]?.onSelect?.();
    open[1]?.onSelect?.();
    expect(openExternal).toHaveBeenCalledWith('reveal', '/한글 project/src/같은 이름.ts');
    expect(openInTerminal).toHaveBeenCalledWith('/한글 project/src/같은 이름.ts');
  },
);

it('등록 경로가 없는 Files 문서는 두 동작과 내부 키 복사를 노출하지 않는다', () => {
  const { result } = setup('files');
  const doc = {
    ...fileViewDoc({ name: 'a.ts', path: 'opaque/a.ts', repoPath: null, repoName: null }),
    pinned: true,
  };
  expect(result.current(doc)).toEqual([]);
  registerFilePath(ID, 'opaque/a.ts', '/실제 폴더/a.ts');
  expect(result.current(doc).map((item) => item.label)).toEqual([
    revealLabel(),
    S.actions.openTerminal,
  ]);
});

it('diff 탭의 현재 파일 편집과 Finder 의미를 유지하며 터미널 항목은 추가하지 않는다', () => {
  const { result, openExternal } = setup('folder');
  const doc = {
    ...worktreeDiffDoc({
      repoPath: '/한글 project/repo',
      repoName: 'repo',
      path: 'old.ts',
      staged: false,
    }),
    pinned: true,
  };
  const menu = result.current(doc);
  expect(menu.some((item) => item.label === S.fileView.editCurrent)).toBe(true);
  expect(menu.some((item) => item.label === S.actions.openTerminal)).toBe(false);
  menu.find((item) => item.label === revealLabel())?.onSelect?.();
  expect(openExternal).toHaveBeenCalledWith('reveal', '/한글 project/repo/old.ts');
});
