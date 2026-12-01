import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureCommandTarget, resolveCommand } from '../command-registry';
import { EditorArea } from '../features/workspace/EditorArea';
import {
  EDITOR_TABS_LIMIT,
  editorTabsSnapshot,
  PREF_EDITOR_TABS,
  readSavedEditorTabs,
  restoreEditorTabs,
  writeSavedEditorTabs,
} from '../store/editor-tabs-persist';
import { type Notice, notifyHub } from '../store/notify';
import { remapGroupFileDocs } from '../store/path-remap';
import { writePref } from '../store/prefs';
import {
  commitDiffDoc,
  createWorkspaceStore,
  type EditorDoc,
  fileViewDoc,
  isSessionDoc,
  OVERVIEW_DOC,
  type WorkspaceStore,
  worktreeDiffDoc,
} from '../store/workspace-store';

// 편집기 탭 고정: 앞으로 모이고, 여러 탭 닫기·단축키 닫기에서 남고, 재시작 뒤에도 고정된 채 돌아온다

/** 파일 문서 요청 */
const file = (path: string) => fileViewDoc({ path, name: path, repoPath: '/r', repoName: 'r' });
/** 커밋 diff 문서 요청 */
const diff = (path: string) =>
  commitDiffDoc({
    repoPath: '/r',
    repoName: 'r',
    oid: 'a'.repeat(40),
    path,
    oldPath: null,
    merge: false,
  });
/** 문서 id 들 */
const ids = (docs: readonly { id: string }[] | undefined) => (docs ?? []).map((d) => d.id);
/** 고정한 문서 id 들 */
const stuck = (docs: readonly EditorDoc[] | undefined) => ids((docs ?? []).filter((d) => d.sticky));

/** 파일 탭 a·b·c 가 열린 저장소 워크스페이스 */
function opened(...paths: string[]): WorkspaceStore {
  const ws = createWorkspaceStore('repo');
  for (const path of paths) ws.getState().openDoc(file(path), 'pinned');
  return ws;
}

let notices: Notice[] = [];
let restoreHandler: ReturnType<typeof notifyHub.setHandler> = null;
beforeEach(() => {
  notices = [];
  restoreHandler = notifyHub.setHandler((notice) => notices.push(notice));
  writePref(PREF_EDITOR_TABS, {});
});
afterEach(() => {
  cleanup();
  notifyHub.setHandler(restoreHandler);
});

describe('탭 고정 규칙 (스토어)', () => {
  it('고정하면 먼저 고정한 탭 뒤로 모이고, 풀면 남은 고정 탭 바로 뒤로 간다', () => {
    const ws = opened('a', 'b', 'c');
    ws.getState().setDocSticky('file:c', 'main', true);
    ws.getState().setDocSticky('file:b', 'main', true);
    expect(ids(ws.getState().docs)).toEqual(['file:c', 'file:b', 'file:a']);
    ws.getState().setDocSticky('file:c', 'main', false);
    expect(ids(ws.getState().docs)).toEqual(['file:b', 'file:c', 'file:a']);
    expect(stuck(ws.getState().docs)).toEqual(['file:b']);
    // 보던 탭은 그대로다
    expect(ws.getState().activeDocId).toBe('file:c');
  });

  it('바뀌지 않으면 상태를 새로 만들지 않는다', () => {
    const ws = opened('a');
    const before = ws.getState().docs;
    ws.getState().setDocSticky('file:a', 'main', false);
    ws.getState().setDocSticky('file:none', 'main', true);
    ws.getState().setDocSticky('file:a', 'side', true);
    expect(ws.getState().docs).toBe(before);
  });

  it('미리보기 탭을 고정하면 일반 탭이 되어 다음 미리보기가 자리를 차지하지 않는다', () => {
    const ws = opened('a');
    ws.getState().openDoc(file('p'), 'preview');
    ws.getState().setDocSticky('file:p', 'main', true);
    ws.getState().openDoc(file('q'), 'preview');
    expect(ids(ws.getState().docs)).toEqual(['file:p', 'file:a', 'file:q']);
    expect(ws.getState().docs[0]).toMatchObject({ pinned: true, sticky: true });
  });

  it('다시 열어도, 목록에서 출처와 함께 다시 열어도 고정은 남는다', () => {
    const ws = opened('a');
    ws.getState().openDoc(diff('x'), 'preview');
    ws.getState().setDocSticky(diff('x').id, 'main', true);
    ws.getState().openDoc(
      { ...diff('x'), origin: { repoPath: '/r', files: [] } } as unknown as EditorDoc,
      'preview',
    );
    expect(stuck(ws.getState().docs)).toEqual([diff('x').id]);
  });

  it('세션 문서는 고정하지 않는다', () => {
    const ws = opened('a');
    const session = worktreeDiffDoc({ repoPath: '/r', repoName: 'r', path: 'x', staged: false });
    ws.getState().setSessionDocs([session]);
    ws.getState().setDocSticky(session.id, 'main', true);
    expect(stuck(ws.getState().sessionDocs)).toEqual([]);
    expect(ids(ws.getState().docs)).toEqual(['file:a']);
  });

  it('고정한 diff 탭에서 다른 파일로 가면 그 탭은 두고 새 탭으로 연다', () => {
    const ws = opened();
    ws.getState().openDoc(diff('x'), 'pinned');
    ws.getState().setDocSticky(diff('x').id, 'main', true);
    ws.getState().navigateDiffDoc(diff('x').id, diff('y'));
    expect(ids(ws.getState().docs)).toEqual([diff('x').id, diff('y').id]);
    expect(ws.getState().activeDocId).toBe(diff('y').id);
    // 새 탭은 고정하지 않았으므로 그 자리에서 바뀐다. 이미 열린 고정 탭으로 가면 고정이 남는다
    ws.getState().navigateDiffDoc(diff('y').id, diff('z'));
    expect(ids(ws.getState().docs)).toEqual([diff('x').id, diff('z').id]);
    ws.getState().navigateDiffDoc(diff('z').id, diff('x'));
    expect(stuck(ws.getState().docs)).toEqual([diff('x').id]);
  });

  it('경로를 옮겨도 고정과 순서가 남는다', () => {
    const ws = opened('a', 'b');
    ws.getState().setDocSticky('file:b', 'main', true);
    const moved = remapGroupFileDocs(ws.getState(), (doc) => ({
      ...doc,
      ...fileViewDoc({ path: `n/${doc.path}`, name: doc.name, repoPath: '/r', repoName: 'r' }),
      kind: 'file',
      pinned: true,
    }));
    expect(ids(moved.docs)).toEqual(['file:n/b', 'file:n/a']);
    expect(stuck(moved.docs)).toEqual(['file:n/b']);
  });
});

describe('단축키로 닫기', () => {
  it('고정한 탭은 닫지 않고 알리며, 처리한 것으로 답해 상단 탭 닫기로 넘어가지 않는다', () => {
    const ws = opened('a', 'b');
    ws.getState().setDocSticky('file:b', 'main', true);
    expect(ws.getState().closeFocusedDoc()).toBe(true);
    expect(ids(ws.getState().docs)).toEqual(['file:b', 'file:a']);
    expect(notices.map((n) => n.title)).toEqual([S.toolbar.pinnedCloseTitle]);
    // 메뉴의 "이 탭 닫기" 는 고정해도 닫는다
    ws.getState().closeDoc('file:b');
    expect(ids(ws.getState().docs)).toEqual(['file:a']);
    ws.getState().closeFocusedDoc();
    expect(ids(ws.getState().docs)).toEqual([]);
    expect(notices).toHaveLength(1);
  });

  it('오른쪽 그룹이 지금 그룹이면 그 그룹의 고정을 본다', () => {
    const ws = opened('a', 'b');
    ws.getState().setDocSticky('file:b', 'main', true);
    ws.getState().splitDoc('file:b', 'main');
    // 왼쪽에서만 고정했으므로 오른쪽은 닫힌다
    expect(ws.getState().closeFocusedDoc()).toBe(true);
    expect(ws.getState().split).toBeNull();
    expect(notices).toEqual([]);

    ws.getState().splitDoc('file:b', 'main');
    ws.getState().setDocSticky('file:b', 'side', true);
    ws.getState().closeFocusedDoc();
    expect(ids(ws.getState().split?.docs)).toEqual(['file:b']);
    expect(notices).toHaveLength(1);
  });
});

describe('편집기 분할과 고정', () => {
  it('분할한 새 쪽은 고정하지 않고, 옮기면 고정이 따라간다', () => {
    const ws = opened('a', 'b', 'c');
    ws.getState().setDocSticky('file:b', 'main', true);
    ws.getState().splitDoc('file:b', 'main');
    expect(stuck(ws.getState().split?.docs)).toEqual([]);
    expect(stuck(ws.getState().docs)).toEqual(['file:b']);

    ws.getState().splitDoc('file:a', 'main');
    ws.getState().moveDoc('file:b', 'main');
    expect(ids(ws.getState().docs)).toEqual(['file:a', 'file:c']);
    expect(ids(ws.getState().split?.docs)).toEqual(['file:b', 'file:a']);
    expect(stuck(ws.getState().split?.docs)).toEqual(['file:b']);

    ws.getState().moveDoc('file:b', 'side');
    expect(ids(ws.getState().docs)).toEqual(['file:b', 'file:a', 'file:c']);
    expect(stuck(ws.getState().docs)).toEqual(['file:b']);
  });

  it('분할을 풀면 오른쪽의 고정이 왼쪽에 남는다', () => {
    const ws = opened('a', 'b');
    ws.getState().splitDoc('file:b', 'main');
    ws.getState().setDocSticky('file:b', 'side', true);
    ws.getState().unsplit();
    expect(ids(ws.getState().docs)).toEqual(['file:b', 'file:a']);
    expect(stuck(ws.getState().docs)).toEqual(['file:b']);
  });
});

describe('재시작 뒤 고정 복원', () => {
  it('두 그룹의 고정을 저장하고 고정한 채 같은 순서로 다시 연다', async () => {
    const ws = opened('a', 'b', 'c');
    ws.getState().setDocSticky('file:c', 'main', true);
    ws.getState().splitDoc('file:a', 'main');
    ws.getState().splitDoc('file:b', 'main');
    ws.getState().setDocSticky('file:b', 'side', true);
    writeSavedEditorTabs('/r', editorTabsSnapshot(ws.getState()));

    const saved = readSavedEditorTabs('/r');
    expect(saved?.files.map((f) => [f.path, f.sticky])).toEqual([
      ['c', true],
      ['a', undefined],
      ['b', undefined],
    ]);
    const again = createWorkspaceStore('folder');
    if (saved) await restoreEditorTabs(again, saved, async (paths) => new Set(paths));
    // 고정한 탭은 기본으로 열린 개요보다 앞이다
    expect(ids(again.getState().docs)).toEqual(['file:c', OVERVIEW_DOC.id, 'file:a', 'file:b']);
    expect(stuck(again.getState().docs)).toEqual(['file:c']);
    expect(ids(again.getState().split?.docs)).toEqual(['file:b', 'file:a']);
    expect(stuck(again.getState().split?.docs)).toEqual(['file:b']);
  });

  it('고정하지 않은 탭의 기록은 옛 모양 그대로이고, 틀린 고정 값은 버린다', () => {
    expect(editorTabsSnapshot(opened('a').getState()).files).toEqual([
      { path: 'a', repoPath: '/r', repoName: 'r' },
    ]);
    writePref(PREF_EDITOR_TABS, {
      '/r': {
        files: [
          { path: 'a', repoPath: null, repoName: null },
          { path: 'b', repoPath: null, repoName: null, sticky: 'yes' },
        ],
        active: null,
      },
    });
    expect(readSavedEditorTabs('/r')?.files).toEqual([
      { path: 'a', repoPath: null, repoName: null },
      { path: 'b', repoPath: null, repoName: null },
    ]);
  });

  it('상한을 넘으면 오래전에 본 탭이라도 고정한 탭을 남긴다', () => {
    const paths = Array.from({ length: EDITOR_TABS_LIMIT + 1 }, (_, i) => `f${i}`);
    const ws = opened(...paths);
    ws.getState().setDocSticky('file:f0', 'main', true);
    const kept = editorTabsSnapshot(ws.getState()).files.map((f) => f.path);
    expect(kept).toHaveLength(EDITOR_TABS_LIMIT);
    expect(kept[0]).toBe('f0');
    expect(kept).not.toContain('f1');
  });
});

/** 스토어의 왼쪽 그룹을 그리는 탭 막대 */
function Bar({ ws, onCloseMany }: { ws: WorkspaceStore; onCloseMany?: () => Promise<boolean> }) {
  const state = useSyncExternalStore(ws.subscribe, ws.getState);
  return (
    <EditorArea
      docs={[...state.docs, ...state.sessionDocs]}
      activeId={state.activeDocId}
      titleOf={(doc) => doc.id}
      renderDoc={(doc) => <div>내용 {doc.id}</div>}
      onActivate={state.activateDoc}
      onClose={state.closeDoc}
      onCloseMany={onCloseMany}
      onCloseByKey={(id) => state.closeDocByKey(id, 'main')}
      onPin={state.pinDoc}
      onSticky={(id, sticky) => state.setDocSticky(id, 'main', sticky)}
      canStick={(doc) => !isSessionDoc(doc)}
      empty={null}
    />
  );
}

describe('편집기 탭 막대의 고정', () => {
  const tab = (name: string) => screen.getByRole('tab', { name });
  const names = () => screen.getAllByRole('tab').map((t) => t.textContent);
  /** 탭 메뉴를 열고 항목을 찾는다 */
  const menuItem = (name: string, label: string) => {
    fireEvent.contextMenu(tab(name));
    return screen.getByRole('menuitem', { name: new RegExp(`^${label}`) });
  };
  const pinButton = (name: string) =>
    screen.queryByRole('button', { name: `${S.toolbar.unpinTab}: ${name}` });
  const closeButton = (name: string) =>
    screen.queryByRole('button', { name: S.workspace.closeTab(name) });
  const status = () => document.querySelector('[aria-live="polite"]')?.textContent;

  it('일반 탭의 메뉴에서 고정하면 앞으로 가고 닫기 대신 핀이 보인다. 핀을 누르면 풀린다', () => {
    render(<Bar ws={opened('a', 'b')} />);
    expect(pinButton('file:b')).toBeNull();
    fireEvent.click(menuItem('file:b', S.toolbar.pinTab));
    expect(names()).toEqual(['file:b', 'file:a']);
    expect(closeButton('file:b')).toBeNull();
    expect(closeButton('file:a')).not.toBeNull();
    expect(tab('file:b').getAttribute('aria-description')).toBe(S.toolbar.pinnedState);
    expect(status()).toBe(S.toolbar.tabPinned('file:b'));

    fireEvent.click(pinButton('file:b') as HTMLElement);
    expect(pinButton('file:b')).toBeNull();
    expect(closeButton('file:b')).not.toBeNull();
    expect(tab('file:b').getAttribute('aria-description')).toBeNull();
    expect(status()).toBe(S.toolbar.tabUnpinned('file:b'));
  });

  it('고정한 탭의 메뉴는 고정 해제이고, 미리보기 유지는 미리보기 탭에만 있다', () => {
    const ws = opened('a');
    ws.getState().openDoc(file('p'), 'preview');
    ws.getState().setDocSticky('file:a', 'main', true);
    render(<Bar ws={ws} />);
    fireEvent.contextMenu(tab('file:a'));
    expect(screen.queryByRole('menuitem', { name: new RegExp(S.actions.pin) })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: S.toolbar.unpinTab }));
    expect(stuck(ws.getState().docs)).toEqual([]);
    expect(menuItem('file:p', S.actions.pin)).toBeTruthy();
  });

  it('여러 탭 닫기는 고정한 탭을 남긴다', () => {
    const ws = opened('a', 'b', 'c');
    ws.getState().setDocSticky('file:c', 'main', true);
    const onCloseMany = vi.fn(async (_ids?: readonly string[]) => true);
    const { unmount } = render(<Bar ws={ws} onCloseMany={onCloseMany} />);
    fireEvent.click(menuItem('file:a', S.toolbar.closeOtherTabs));
    expect(onCloseMany).toHaveBeenLastCalledWith(['file:b']);
    unmount();

    const all = render(<Bar ws={ws} onCloseMany={onCloseMany} />);
    fireEvent.contextMenu(tab('file:a'));
    expect(screen.queryByRole('menuitem', { name: S.toolbar.closeAllTabs })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: S.toolbar.closeAllUnpinned }));
    expect(onCloseMany).toHaveBeenLastCalledWith(['file:a', 'file:b']);
    all.unmount();

    ws.getState().setDocSticky('file:a', 'main', true);
    render(<Bar ws={ws} onCloseMany={onCloseMany} />);
    // 고정한 탭에서 오른쪽 닫기: 사이의 고정 탭(a)은 남는다
    fireEvent.click(menuItem('file:c', S.workspace.closeRightTabs));
    expect(onCloseMany).toHaveBeenLastCalledWith(['file:b']);
  });

  it('모두 고정했으면 여러 탭 닫기가 꺼진다', () => {
    const ws = opened('a', 'b');
    for (const id of ['file:a', 'file:b']) ws.getState().setDocSticky(id, 'main', true);
    render(<Bar ws={ws} onCloseMany={async () => true} />);
    for (const label of [
      S.toolbar.closeOtherTabs,
      S.workspace.closeRightTabs,
      S.toolbar.closeAllUnpinned,
    ]) {
      if (!screen.queryByRole('menu')) fireEvent.contextMenu(tab('file:a'));
      expect(screen.getByRole('menuitem', { name: label }).getAttribute('aria-disabled')).toBe(
        'true',
      );
    }
  });

  it('Delete 는 고정한 탭을 닫지 않고 알리며, 그 뒤 다시 그려도 포커스를 가져오지 않는다', () => {
    const ws = opened('a', 'b');
    ws.getState().setDocSticky('file:b', 'main', true);
    render(
      <>
        <Bar ws={ws} />
        <input aria-label="다른 칸" />
      </>,
    );
    tab('file:b').focus();
    fireEvent.keyDown(tab('file:b'), { key: 'Delete' });
    expect(names()).toEqual(['file:b', 'file:a']);
    expect(notices.map((n) => n.title)).toEqual([S.toolbar.pinnedCloseTitle]);

    const other = screen.getByLabelText('다른 칸');
    other.focus();
    act(() => ws.getState().openDoc(file('c'), 'preview'));
    expect(document.activeElement).toBe(other);
  });

  it('핀을 눌러 탭이 자리를 옮겨도 탭 막대의 포커스가 보던 탭에 남는다', () => {
    const ws = opened('a', 'b');
    ws.getState().setDocSticky('file:a', 'main', true);
    ws.getState().setDocSticky('file:b', 'main', true);
    render(<Bar ws={ws} />);
    const pin = pinButton('file:a') as HTMLElement;
    pin.focus();
    fireEvent.click(pin);
    expect(names()).toEqual(['file:b', 'file:a']);
    expect(document.activeElement).toBe(tab('file:b'));
  });

  it('세션 문서는 까닭과 함께 꺼져 있고, 명령도 꺼진다', () => {
    const ws = opened('a');
    const session = worktreeDiffDoc({ repoPath: '/r', repoName: 'r', path: 'x', staged: false });
    ws.getState().setSessionDocs([session]);
    render(<Bar ws={ws} />);
    const item = menuItem(session.id, S.toolbar.pinTab);
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.getAttribute('title')).toBe(S.workspace.pinUnavailable);
    fireEvent.keyDown(item, { key: 'Escape' });

    act(() => ws.getState().activateDoc(session.id));
    const handler = resolveCommand('editor.toggleTabPin', tab(session.id));
    expect(handler?.enabled()).toBe(false);
    expect(handler?.reason?.()).toBe(S.workspace.pinUnavailable);
  });

  it('명령은 보던 탭을 고정하고 다시 실행하면 푼다', () => {
    const ws = opened('a', 'b');
    render(<Bar ws={ws} />);
    tab('file:b').focus();
    captureCommandTarget();
    const run = () => act(() => resolveCommand('editor.toggleTabPin', tab('file:b'))?.run());
    run();
    expect(stuck(ws.getState().docs)).toEqual(['file:b']);
    run();
    expect(stuck(ws.getState().docs)).toEqual([]);
  });
});
