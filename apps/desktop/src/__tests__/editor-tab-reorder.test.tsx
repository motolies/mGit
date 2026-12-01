import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCommand } from '../command-registry';
import { EditorArea } from '../features/workspace/EditorArea';
import {
  getEditorPreferences,
  normalizeEditorPreferences,
  setEditorPreferences,
} from '../store/editor-preferences';
import { docAfter, reorderDocs, stepDocs } from '../store/editor-tab-order';
import {
  editorTabsSnapshot,
  PREF_EDITOR_TABS,
  readSavedEditorTabs,
  restoreEditorTabs,
  writeSavedEditorTabs,
} from '../store/editor-tabs-persist';
import { remapGroupFileDocs } from '../store/path-remap';
import { removePref, writePref } from '../store/prefs';
import { movedSavedTabs } from '../store/root-prefs';
import {
  createWorkspaceStore,
  type EditorGroupId,
  fileViewDoc,
  isSessionDoc,
  OVERVIEW_DOC,
  type WorkspaceStore,
  worktreeDiffDoc,
} from '../store/workspace-store';

// 편집기 탭의 순서: 끌기·⌥⇧←→·메뉴·명령으로 옮기고, 고정 구역의 경계에서 멈추고, 재시작 뒤에도 남는다

/** 파일 문서 요청 */
const file = (path: string) => fileViewDoc({ path, name: path, repoPath: '/r', repoName: 'r' });
/** 문서 id 들 (파일은 경로만) */
const ids = (docs: readonly { id: string }[] | undefined) =>
  (docs ?? []).map((d) => d.id.replace(/^file:/, ''));
/** 파일 탭이 열린 워크스페이스 (앞의 `sticky` 개는 고정) */
function opened(paths: string[], sticky = 0, kind: 'repo' | 'folder' = 'repo'): WorkspaceStore {
  const ws = createWorkspaceStore(kind);
  for (const path of paths) ws.getState().openDoc(file(path), 'pinned');
  for (const path of paths.slice(0, sticky))
    ws.getState().setDocSticky(`file:${path}`, 'main', true);
  return ws;
}
/** 작업 트리 diff 문서 (세션 문서) */
const SESSION = worktreeDiffDoc({ repoPath: '/r', repoName: 'r', path: 'x', staged: false });

/** 편집기 탭 여러 줄 설정을 바꾼다 */
const setMultiRow = (multiRowTabs: boolean) =>
  act(() => setEditorPreferences({ ...getEditorPreferences(), multiRowTabs }));

beforeEach(() => writePref(PREF_EDITOR_TABS, {}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setMultiRow(true);
});

describe('순서 규칙 (순수 함수)', () => {
  const docs = [{ id: 'p', sticky: true }, { id: 'q', sticky: true }, { id: 'a' }, { id: 'b' }];
  const order = (next: readonly { id: string }[]) => next.map((d) => d.id).join('');

  it('탭 앞이나 끝으로 옮기고, 구역의 경계에서 멈춘다', () => {
    expect(order(reorderDocs(docs, 'b', 'a'))).toBe('pqba');
    expect(order(reorderDocs(docs, 'p', null))).toBe('qpab');
    expect(order(reorderDocs(docs, 'b', 'p'))).toBe('pqba');
  });

  it('바뀌지 않거나 목록에 없으면 받은 목록을 그대로 돌려준다', () => {
    for (const [id, before] of [
      ['a', 'a'],
      ['a', 'b'],
      ['b', null],
      ['a', 'p'],
      ['q', null],
      ['none', 'a'],
      ['a', 'none'],
      ['b', 'none'],
    ] as const) {
      expect(reorderDocs(docs, id, before), `${id} → ${before}`).toBe(docs);
    }
  });

  it('한 칸씩 옮기고 끝과 경계에서는 그대로다', () => {
    expect(order(stepDocs(docs, 'a', 1))).toBe('pqba');
    expect(order(stepDocs(docs, 'q', -1))).toBe('qpab');
    for (const [id, delta] of [
      ['p', -1],
      ['q', 1],
      ['a', -1],
      ['b', 1],
      ['none', 1],
    ] as const) {
      expect(stepDocs(docs, id, delta), `${id} ${delta}`).toBe(docs);
    }
    expect(docAfter(docs, 'q')).toBe('a');
    expect(docAfter(docs, 'b')).toBeNull();
  });
});

describe('옮기기 (스토어)', () => {
  it('옮겨도 보던 탭과 다른 문서의 객체는 그대로다', () => {
    const ws = opened(['a', 'b', 'c']);
    const before = ws.getState().docs;
    expect(ws.getState().reorderDoc('file:c', 'main', 'file:a')).toBe(true);
    expect(ids(ws.getState().docs)).toEqual(['c', 'a', 'b']);
    expect(ws.getState().docs.every((doc) => before.includes(doc))).toBe(true);
    expect(ws.getState().activeDocId).toBe('file:c');
  });

  it('옮겨지지 않으면 상태를 새로 만들지 않는다', () => {
    const ws = opened(['a', 'b'], 1);
    ws.getState().setSessionDocs([SESSION]);
    const before = ws.getState();
    expect(before.reorderDoc('file:b', 'main', 'file:a')).toBe(false);
    expect(before.reorderDoc(SESSION.id, 'main', 'file:a')).toBe(false);
    expect(before.reorderDoc('file:a', 'main', SESSION.id)).toBe(false);
    expect(before.reorderDoc('file:a', 'side', null)).toBe(false);
    expect(ws.getState()).toBe(before);
  });

  it('옮긴 미리보기 탭은 일반 탭이 되고, 제자리면 미리보기로 남는다', () => {
    const ws = opened(['a', 'b']);
    ws.getState().openDoc(file('p'), 'preview');
    ws.getState().reorderDoc('file:p', 'main', null);
    expect(ws.getState().docs.at(-1)?.pinned).toBe(false);
    ws.getState().reorderDoc('file:p', 'main', 'file:a');
    ws.getState().openDoc(file('q'), 'preview');
    expect(ids(ws.getState().docs)).toEqual(['p', 'a', 'b', 'q']);
  });

  it('오른쪽 그룹은 그 그룹 안에서만 옮긴다', () => {
    const ws = opened(['a', 'b']);
    ws.getState().splitDoc('file:a', 'main');
    ws.getState().splitDoc('file:b', 'main');
    expect(ws.getState().reorderDoc('file:b', 'side', 'file:a')).toBe(true);
    expect(ids(ws.getState().split?.docs)).toEqual(['b', 'a']);
    expect(ids(ws.getState().docs)).toEqual(['a', 'b']);
  });

  it('여러 탭을 닫는 동안에는 옮기지 않는다', async () => {
    let allow: (ok: boolean) => void = () => {};
    const ws = createWorkspaceStore('repo', {
      beforeCloseFile: () => new Promise<boolean>((resolve) => (allow = resolve)),
    });
    for (const path of ['a', 'b']) ws.getState().openDoc(file(path), 'pinned');
    const closing = ws.getState().closeDocs(['file:a']);
    expect(ws.getState().reorderDoc('file:b', 'main', 'file:a')).toBe(false);
    allow(false);
    await closing;
    expect(ws.getState().reorderDoc('file:b', 'main', 'file:a')).toBe(true);
  });

  it('경로를 옮겨도 순서가 남는다', () => {
    const ws = opened(['a', 'b', 'c']);
    ws.getState().reorderDoc('file:c', 'main', 'file:a');
    const moved = remapGroupFileDocs(ws.getState(), (doc) => ({
      ...doc,
      ...fileViewDoc({ path: `n/${doc.path}`, name: doc.name, repoPath: '/r', repoName: 'r' }),
      kind: 'file',
      pinned: true,
    }));
    expect(ids(moved.docs)).toEqual(['n/c', 'n/a', 'n/b']);
  });
});

describe('순서의 저장과 복원', () => {
  /** 저장한 것을 새 워크스페이스에 되살린다 (`gone` 은 사라진 파일) */
  async function restarted(ws: WorkspaceStore, gone: string[] = []): Promise<WorkspaceStore> {
    writeSavedEditorTabs('/r', editorTabsSnapshot(ws.getState()));
    const again = createWorkspaceStore(ws.getState().rootKind);
    const saved = readSavedEditorTabs('/r');
    if (saved) {
      await restoreEditorTabs(
        again,
        saved,
        async (paths) => new Set(paths.filter((path) => !gone.includes(path))),
      );
    }
    return again;
  }
  const overview = OVERVIEW_DOC.id;

  it('옮긴 파일 탭의 순서가 남는다', async () => {
    const ws = opened(['a', 'b', 'c'], 1);
    ws.getState().reorderDoc('file:c', 'main', 'file:b');
    expect(ids((await restarted(ws)).getState().docs)).toEqual(['a', 'c', 'b']);
  });

  it('개요의 자리와 고정이 남는다', async () => {
    const ws = opened(['a', 'b'], 0, 'folder');
    ws.getState().reorderDoc(overview, 'main', null);
    expect(ids((await restarted(ws)).getState().docs)).toEqual(['a', 'b', overview]);

    const stuck = opened(['a', 'b'], 1, 'folder');
    stuck.getState().setDocSticky(overview, 'main', true);
    expect(ids(stuck.getState().docs)).toEqual(['a', overview, 'b']);
    const again = await restarted(stuck);
    expect(ids(again.getState().docs)).toEqual(['a', overview, 'b']);
    expect(again.getState().docs[1]).toMatchObject({ pinned: true, sticky: true });
    stuck.getState().reorderDoc(overview, 'main', 'file:a');
    expect(ids((await restarted(stuck)).getState().docs)).toEqual([overview, 'a', 'b']);
  });

  it('고정한 탭 사이와 일반 탭 사이의 개요 자리를 지킨다', async () => {
    const ws = opened(['p', 'q', 'a', 'b'], 2, 'folder');
    ws.getState().reorderDoc(overview, 'main', 'file:b');
    expect(ids((await restarted(ws)).getState().docs)).toEqual(['p', 'q', 'a', overview, 'b']);
    ws.getState().setDocSticky(overview, 'main', true);
    ws.getState().reorderDoc(overview, 'main', 'file:q');
    expect(ids((await restarted(ws)).getState().docs)).toEqual(['p', overview, 'q', 'a', 'b']);
  });

  it('사라진 파일이 있으면 남은 탭 사이의 같은 자리다. 파일이 모두 사라져도 고정은 남는다', async () => {
    const ws = opened(['a', 'b', 'c'], 0, 'folder');
    ws.getState().reorderDoc(overview, 'main', 'file:c');
    expect(ids((await restarted(ws, ['a'])).getState().docs)).toEqual(['b', overview, 'c']);
    expect(ids((await restarted(ws, ['c'])).getState().docs)).toEqual(['a', 'b', overview]);
    ws.getState().setDocSticky(overview, 'main', true);
    const alone = await restarted(ws, ['a', 'b', 'c']);
    expect(alone.getState().docs).toMatchObject([{ id: overview, sticky: true }]);
    expect(alone.getState().activeDocId).toBe(overview);
  });

  it('기본 자리의 개요와 닫은 개요는 저장하지 않는다 (예전 기록과 같은 모양)', () => {
    const ws = opened(['p', 'a'], 1, 'folder');
    expect(ids(ws.getState().docs)).toEqual(['p', overview, 'a']);
    expect(editorTabsSnapshot(ws.getState())).not.toHaveProperty('overview');
    ws.getState().reorderDoc(overview, 'main', null);
    expect(editorTabsSnapshot(ws.getState()).overview).toEqual({ at: 2 });
    ws.getState().closeDoc(overview);
    expect(editorTabsSnapshot(ws.getState())).not.toHaveProperty('overview');
  });

  it('미리보기 탭은 개요의 자리를 셀 때 빠진다', () => {
    const ws = opened(['a'], 0, 'folder');
    ws.getState().openDoc(file('p'), 'preview');
    ws.getState().reorderDoc(overview, 'main', null);
    expect(editorTabsSnapshot(ws.getState()).overview).toEqual({ at: 1 });
  });

  it('개요가 없는 예전 기록과 모양이 틀린 개요는 기본 자리로 읽는다', async () => {
    const tab = { path: 'a', repoPath: null, repoName: null };
    for (const bad of [
      undefined,
      null,
      1,
      {},
      { at: -1 },
      { at: 1.5 },
      { at: '1', sticky: true },
    ]) {
      writePref(PREF_EDITOR_TABS, { '/r': { files: [tab], active: null, overview: bad } });
      const saved = readSavedEditorTabs('/r');
      expect(saved, JSON.stringify(bad)).toEqual({ files: [tab], active: null });
      const ws = createWorkspaceStore('folder');
      if (saved) await restoreEditorTabs(ws, saved, async (paths) => new Set(paths));
      expect(ids(ws.getState().docs)).toEqual([overview, 'a']);
    }
  });

  it('닫힌 개요는 되살리지 않는다', () => {
    const ws = createWorkspaceStore('folder');
    ws.getState().closeDoc(overview);
    ws.getState().restoreDocs([file('a')], null, { at: 0, sticky: true });
    expect(ids(ws.getState().docs)).toEqual(['a']);
  });

  it('경로를 옮긴 기록의 개요는 남은 탭 사이의 같은 자리다', () => {
    const tab = (path: string) => ({ path, repoPath: null, repoName: null });
    const saved = {
      files: [tab('a'), tab('b'), tab('c')],
      active: null,
      overview: { at: 2, sticky: true },
      side: { files: [tab('s')], active: null },
    };
    const move = (path: string) => (path === 'a' ? null : `n/${path}`);
    expect(movedSavedTabs(saved, move)?.overview).toEqual({ at: 1, sticky: true });
    // 왼쪽이 비어 오른쪽이 왼쪽이 되어도 고정은 남는다
    expect(movedSavedTabs(saved, (path) => (path === 's' ? path : null))).toEqual({
      files: [tab('s')],
      active: null,
      overview: { at: 0, sticky: true },
    });
    expect(movedSavedTabs({ files: [tab('a')], active: null }, (path) => path)).toEqual({
      files: [tab('a')],
      active: null,
    });
  });
});

/** 스토어에 이은 탭 막대 */
function Bar({ ws, group = 'main' }: { ws: WorkspaceStore; group?: EditorGroupId }) {
  const state = useSyncExternalStore(ws.subscribe, ws.getState);
  return (
    <EditorArea
      docs={group === 'main' ? [...state.docs, ...state.sessionDocs] : (state.split?.docs ?? [])}
      activeId={group === 'main' ? state.activeDocId : (state.split?.activeDocId ?? null)}
      titleOf={(doc) => doc.id}
      renderDoc={(doc) => <input aria-label="본문" defaultValue={doc.id} />}
      onActivate={group === 'main' ? state.activateDoc : state.activateSideDoc}
      onClose={state.closeDoc}
      onPin={state.pinDoc}
      onSticky={(id, sticky) => state.setDocSticky(id, group, sticky)}
      canStick={(doc) => !isSessionDoc(doc)}
      onMove={(id, before) => state.reorderDoc(id, group, before)}
      canMove={(doc) => !isSessionDoc(doc)}
      empty={<p>빈 편집기</p>}
    />
  );
}

const tab = (path: string) => screen.getByRole('tab', { name: `file:${path}` });
const cell = (path: string) => tab(path).closest<HTMLElement>('[data-editor-doc]') as HTMLElement;
const names = () => ids(screen.getAllByRole('tab').map((t) => ({ id: t.textContent ?? '' })));
const status = () => document.querySelector('[aria-live="polite"]')?.textContent;

describe('키보드·메뉴·명령으로 옮기기', () => {
  const alt = (el: HTMLElement, key: string) =>
    fireEvent.keyDown(el, { key, altKey: true, shiftKey: true });

  it('⌥⇧←→ 는 그 탭을 한 칸 옮기고 알리며 포커스를 남긴다', () => {
    const ws = opened(['a', 'b', 'c']);
    render(<Bar ws={ws} />);
    tab('c').focus();
    alt(tab('c'), 'ArrowLeft');
    expect(names()).toEqual(['a', 'c', 'b']);
    expect(status()).toBe(S.toolbar.tabMoved('file:c', 2, 3));
    expect(document.activeElement).toBe(tab('c'));
    alt(tab('c'), 'ArrowRight');
    alt(tab('c'), 'ArrowRight');
    expect(names()).toEqual(['a', 'b', 'c']);
    expect(status()).toBe(S.toolbar.tabMoveEdge);
    expect(ws.getState().activeDocId).toBe('file:c');
  });

  it('포커스가 있는 탭이 보던 탭이 아니어도 그 탭에 포커스가 남는다', () => {
    const ws = opened(['a', 'b', 'c']);
    render(<Bar ws={ws} />);
    tab('a').focus();
    alt(tab('a'), 'ArrowRight');
    expect(names()).toEqual(['b', 'a', 'c']);
    expect(document.activeElement).toBe(tab('a'));
    expect(ws.getState().activeDocId).toBe('file:c');
  });

  it('다른 수정키가 함께 눌렸으면 옮기지 않는다', () => {
    const ws = opened(['a', 'b']);
    render(<Bar ws={ws} />);
    for (const extra of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: false }]) {
      fireEvent.keyDown(tab('b'), { key: 'ArrowLeft', altKey: true, shiftKey: true, ...extra });
    }
    expect(names()).toEqual(['a', 'b']);
  });

  it('메뉴로 옮기고, 끝과 경계에서는 꺼진다. 본문의 포커스를 빼앗지 않는다', () => {
    const ws = opened(['p', 'a', 'b'], 1);
    render(<Bar ws={ws} />);
    const items = (path: string) => {
      fireEvent.contextMenu(tab(path));
      const found = [S.toolbar.moveTabLeft, S.toolbar.moveTabRight].map((label) =>
        screen.getByRole('menuitem', { name: label }),
      );
      return found.map((item) => [item, item.getAttribute('aria-disabled') === 'true'] as const);
    };
    const close = () => fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(items('p').map(([, off]) => off)).toEqual([true, true]);
    close();
    expect(items('a').map(([, off]) => off)).toEqual([true, false]);
    close();
    const [left, right] = items('b');
    expect([left?.[1], right?.[1]]).toEqual([false, true]);
    fireEvent.click(left?.[0] as HTMLElement);
    expect(names()).toEqual(['p', 'b', 'a']);
    expect(tab('b')).not.toBe(document.activeElement);
  });

  it('세션 문서는 까닭과 함께 꺼지고 키로도 옮기지 않는다', () => {
    const ws = opened(['a', 'b']);
    act(() => ws.getState().setSessionDocs([SESSION]));
    render(<Bar ws={ws} />);
    const session = screen.getByRole('tab', { name: SESSION.id });
    expect(session.closest('[data-editor-doc]')?.hasAttribute('data-movable')).toBe(false);
    alt(session, 'ArrowLeft');
    expect(status()).toBe('');
    fireEvent.contextMenu(session);
    for (const label of [S.toolbar.moveTabLeft, S.toolbar.moveTabRight]) {
      const item = screen.getByRole('menuitem', { name: label });
      expect(item.getAttribute('aria-disabled')).toBe('true');
      expect(item.getAttribute('title')).toBe(S.workspace.moveUnavailable);
    }
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    act(() => ws.getState().activateDoc(SESSION.id));
    const command = resolveCommand('editor.moveTabLeft', session);
    expect(command?.enabled()).toBe(false);
    expect(command?.reason?.()).toBe(S.workspace.moveUnavailable);
  });

  it('명령은 보던 탭을 옮기고, 끝에서는 까닭과 함께 꺼진다', () => {
    const ws = opened(['a', 'b']);
    render(<Bar ws={ws} />);
    const command = (id: string) => resolveCommand(id, tab('b'));
    expect(command('editor.moveTabRight')?.enabled()).toBe(false);
    expect(command('editor.moveTabRight')?.reason?.()).toBe(S.toolbar.tabMoveEdge);
    act(() => command('editor.moveTabLeft')?.run());
    expect(names()).toEqual(['b', 'a']);
    expect(command('editor.moveTabLeft')?.enabled()).toBe(false);
    expect(command('editor.moveTabRight')?.enabled()).toBe(true);
    expect(command('editor.moveTabRight')?.reason?.()).toBeUndefined();
  });
});

/**
 * jsdom 에는 배치가 없어 탭의 상자를 번호로 정한다: 폭 100·높이 29, 줄 사이 1px, 줄마다 `perRow` 개. 탭 줄은 (0, 0) 에서 시작하고
 * 다른 그룹(`[data-editor-group="side"]`)은 x 1000 부터다
 */
function layout(perRow: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const row = this.closest('[role="tablist"]');
    const at = row ? [...row.querySelectorAll('[data-editor-doc]')].indexOf(this) : -1;
    if (at >= 0) {
      return new DOMRect((at % perRow) * 100, Math.floor(at / perRow) * 30, 100, 29);
    }
    if (this.dataset.editorGroup === 'side') return new DOMRect(1000, 0, 1000, 800);
    return new DOMRect(0, 0, 1000, 800);
  });
}

describe('끌어 옮기기', () => {
  const at = (x: number, y = 15) => ({ pointerId: 1, clientX: x, clientY: y });
  const down = (el: HTMLElement, x: number, y?: number) =>
    fireEvent.pointerDown(el, { button: 0, buttons: 1, ...at(x, y) });
  const moveTo = (el: HTMLElement, x: number, y?: number) =>
    fireEvent.pointerMove(el, { buttons: 1, ...at(x, y) });
  const up = (el: HTMLElement, x: number, y?: number) => fireEvent.pointerUp(el, at(x, y));
  /** 삽입선의 자리 [left, top, height]. 없으면 null */
  const line = () => {
    const style = document.querySelector<HTMLElement>('[data-drop-line]')?.style;
    return style ? [style.left, style.top, style.height].map((v) => Number.parseFloat(v)) : null;
  };
  /** 탭을 끌어 놓는다 */
  const dragTo = (path: string, x: number, y?: number) => {
    const el = cell(path);
    const box = el.getBoundingClientRect();
    down(el, box.left + 50, box.top + 15);
    moveTo(el, x, y);
    const shown = line();
    up(el, x, y);
    return shown;
  };

  it('놓을 자리를 보이고 놓으면 옮긴다. 보던 탭·본문 포커스·스크롤은 그대로고 끝난 뒤의 클릭은 먹지 않는다', () => {
    layout(10);
    const ws = opened(['a', 'b', 'c']);
    render(<Bar ws={ws} />);
    const body = screen.getByLabelText('본문');
    body.focus();
    const row = screen.getByRole('tablist');
    row.scrollLeft = 7;
    expect(dragTo('a', 290)).toEqual([306, 0, 29]);
    expect(names()).toEqual(['b', 'c', 'a']);
    expect(row.scrollLeft).toBe(7);
    expect(document.activeElement).toBe(body);
    expect(status()).toBe(S.toolbar.tabMoved('file:a', 3, 3));
    fireEvent.click(tab('b'));
    expect(ws.getState().activeDocId).toBe('file:c');
    down(cell('b'), 50);
    up(cell('b'), 50);
    fireEvent.click(tab('b'));
    expect(ws.getState().activeDocId).toBe('file:b');
  });

  it('누르며 탭이 가져간 포커스를 끌기가 시작되면 되돌린다 (옮기지 않아도, 취소해도)', () => {
    layout(10);
    const ws = opened(['a', 'b', 'c']);
    render(<Bar ws={ws} />);
    const body = screen.getByLabelText('본문');
    /** 실제 브라우저처럼 누르면 탭이 포커스를 가져간다 */
    const press = (path: string, x: number) => {
      down(cell(path), x);
      tab(path).focus();
    };
    for (const origin of [body, tab('c')]) {
      origin.focus();
      press('a', 50);
      expect(document.activeElement).toBe(tab('a'));
      moveTo(cell('a'), 60);
      expect(document.activeElement).toBe(origin);
      up(cell('a'), 60);
      expect(document.activeElement).toBe(origin);
    }
    (document.activeElement as HTMLElement).blur();
    press('b', 150);
    moveTo(cell('b'), 10);
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    up(cell('b'), 10);
    // 끌지 않은 누름은 그대로 탭이 포커스를 갖는다
    body.focus();
    press('a', 50);
    up(cell('a'), 50);
    expect(document.activeElement).toBe(tab('a'));
    expect(names()).toEqual(['a', 'b', 'c']);
  });

  it('6px 전은 끌기가 아니고, 핀·닫기 단추와 세션 문서에서는 시작하지 않는다', () => {
    layout(10);
    const ws = opened(['a', 'b', 'c'], 1);
    act(() => ws.getState().setSessionDocs([SESSION]));
    render(<Bar ws={ws} />);
    const started = () => document.querySelector('[data-dragging="true"]') !== null;
    down(cell('b'), 150);
    moveTo(cell('b'), 154);
    expect(started()).toBe(false);
    up(cell('b'), 154);
    for (const el of [
      screen.getByRole('button', { name: `${S.toolbar.unpinTab}: file:a` }),
      screen.getByRole('button', { name: S.workspace.closeTab('file:c') }),
      screen.getByRole('tab', { name: SESSION.id }),
    ]) {
      down(el, 150);
      moveTo(el, 20);
      expect(started()).toBe(false);
      up(el, 20);
    }
    expect(names().slice(0, 3)).toEqual(['a', 'b', 'c']);
  });

  it('고정 구역의 경계에서 멈추고, 옮겨지지 않으면 놓일 자리가 없다', () => {
    layout(10);
    const ws = opened(['p', 'a', 'b'], 1);
    render(<Bar ws={ws} />);
    expect(dragTo('p', 290)).toBeNull();
    expect(dragTo('a', 10)).toBeNull();
    expect(dragTo('a', 160)).toBeNull();
    // 고정한 탭 앞으로 끌면 일반 구역의 맨 앞이다
    expect(dragTo('b', 10)).toEqual([100, 0, 29]);
    expect(names()).toEqual(['p', 'b', 'a']);
  });

  it('세션 문서 뒤로 끌어도 저장한 문서의 끝이다', () => {
    layout(10);
    const ws = opened(['a', 'b']);
    act(() => ws.getState().setSessionDocs([SESSION]));
    render(<Bar ws={ws} />);
    expect(dragTo('a', 290)).toEqual([199, 0, 29]);
    expect(names()).toEqual(['b', 'a', SESSION.id]);
  });

  it('Esc 는 취소하고 알린다', () => {
    layout(10);
    const ws = opened(['a', 'b']);
    render(<Bar ws={ws} />);
    down(cell('b'), 150);
    moveTo(cell('b'), 10);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(line()).toBeNull();
    up(cell('b'), 10);
    expect(names()).toEqual(['a', 'b']);
    expect(status()).toBe(S.toolbar.tabMoveCanceled);
  });

  it('id 에 따옴표·괄호·역슬래시가 든 파일도 옮긴다', () => {
    layout(10);
    const odd = 'x"]\\\'[y';
    const ws = opened(['a', odd]);
    render(<Bar ws={ws} />);
    dragTo(odd, 10);
    expect(names()).toEqual([odd, 'a']);
  });

  it('다른 그룹 위에서 놓으면 옮기지 않는다', () => {
    layout(10);
    const ws = opened(['a', 'b']);
    render(
      <>
        <div data-editor-group="main">
          <Bar ws={ws} />
        </div>
        <div data-editor-group="side" />
      </>,
    );
    expect(dragTo('a', 1200)).toBeNull();
    expect(names()).toEqual(['a', 'b']);
    // 자기 그룹 안의 빈 자리는 끝이다
    expect(dragTo('a', 900)).toEqual([199, 0, 29]);
    expect(names()).toEqual(['b', 'a']);
  });

  it('여러 줄: 포인터의 높이로 줄을 고르고 그 줄에 선을 보인다', () => {
    layout(3);
    const ws = opened(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    render(<Bar ws={ws} />);
    // 셋째 줄의 g 를 첫 줄 b 앞으로
    expect(dragTo('g', 110, 15)).toEqual([100, 0, 29]);
    expect(names()).toEqual(['a', 'g', 'b', 'c', 'd', 'e', 'f']);
    // 첫 줄의 a 를 둘째 줄 d 뒤(e 앞)로
    expect(dragTo('a', 210, 45)).toEqual([200, 30, 29]);
    expect(names()).toEqual(['g', 'b', 'c', 'd', 'a', 'e', 'f']);
  });

  it('여러 줄: 줄의 끝에 놓으면 다음 줄 첫 탭 앞이고 선은 놓은 줄의 끝에 보인다', () => {
    layout(3);
    const ws = opened(['a', 'b', 'c', 'd', 'e']);
    render(<Bar ws={ws} />);
    expect(dragTo('a', 500, 15)).toEqual([299, 0, 29]);
    expect(names()).toEqual(['b', 'c', 'a', 'd', 'e']);
    // 줄의 끝 탭을 제 줄 끝에, 다음 줄의 첫 탭을 앞줄 끝에 놓으면 제자리다
    expect(dragTo('a', 500, 15)).toBeNull();
    expect(dragTo('d', 500, 15)).toBeNull();
    // 마지막 줄 아래는 마지막 줄이다
    expect(dragTo('b', 500, 400)).toEqual([199, 30, 29]);
    expect(names()).toEqual(['c', 'a', 'd', 'e', 'b']);
  });
});

describe('옮긴 뒤의 스크롤 (한 줄)', () => {
  beforeEach(() => setMultiRow(false));

  /** 탭 줄(0~300)을 `scroll` 만큼 넘긴 배치. 탭 폭은 100 */
  function scrolled() {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const row = this.closest<HTMLElement>('[role="tablist"]');
      const index = row ? [...row.querySelectorAll('[data-editor-doc]')].indexOf(this) : -1;
      if (index >= 0) return new DOMRect(index * 100 - (row?.scrollLeft ?? 0), 0, 100, 29);
      return new DOMRect(0, 0, 300, 30);
    });
  }
  const paths = ['a', 'b', 'c', 'd', 'e', 'f'];

  it('다른 탭을 보던 탭 너머로 끌어도 스크롤이 보던 탭으로 튀지 않는다', () => {
    scrolled();
    const ws = opened(paths);
    ws.getState().activateDoc('file:a');
    render(<Bar ws={ws} />);
    const row = screen.getByRole('tablist');
    // 보던 a 를 화면 밖에 두고, a 의 번호가 바뀌게 d(0~100)를 a 앞으로 끈다. 옮긴 뒤에도 a 는 화면 밖이다
    row.scrollLeft = 300;
    fireEvent.pointerDown(cell('d'), { button: 0, buttons: 1, pointerId: 1, clientX: 50 });
    fireEvent.pointerMove(cell('d'), { buttons: 1, pointerId: 1, clientX: -290 });
    fireEvent.pointerUp(cell('d'), { pointerId: 1, clientX: -290 });
    expect(names()).toEqual(['d', 'a', 'b', 'c', 'e', 'f']);
    expect(row.scrollLeft).toBe(300);
  });

  it('키로 옮긴 탭은 보이게 한다', () => {
    scrolled();
    const ws = opened(paths);
    ws.getState().activateDoc('file:c');
    render(<Bar ws={ws} />);
    const row = screen.getByRole('tablist');
    row.scrollLeft = 0;
    fireEvent.keyDown(tab('c'), { key: 'ArrowRight', altKey: true, shiftKey: true });
    expect(names()).toEqual(['a', 'b', 'd', 'c', 'e', 'f']);
    expect(row.scrollLeft).toBe(100);
  });

  it('고정으로 보던 탭의 자리가 바뀌면 옮긴 뒤에도 다시 보이게 한다', () => {
    scrolled();
    const ws = opened(paths);
    ws.getState().activateDoc('file:f');
    render(<Bar ws={ws} />);
    fireEvent.keyDown(tab('f'), { key: 'ArrowLeft', altKey: true, shiftKey: true });
    const row = screen.getByRole('tablist');
    row.scrollLeft = 300;
    act(() => ws.getState().setDocSticky('file:f', 'main', true));
    expect(row.scrollLeft).toBe(0);
  });
});

describe('편집기 탭 여러 줄 (설정)', () => {
  it('앱을 켰을 때 저장값이 없거나 예전 설정이면 여러 줄이고, 끈 값은 그대로다', async () => {
    const KEY = 'mgit.editor.preferences';
    /** 저장된 설정으로 앱을 새로 켰을 때의 값 (모듈을 다시 읽는다) */
    const started = async (saved: object | null) => {
      if (saved) writePref(KEY, saved);
      else removePref(KEY);
      vi.resetModules();
      return (await import('../store/editor-preferences')).getEditorPreferences().multiRowTabs;
    };
    const { multiRowTabs: _rows, ...legacy } = getEditorPreferences();
    try {
      expect(await started(null)).toBe(true);
      expect(await started(legacy)).toBe(true);
      expect(await started({ ...legacy, multiRowTabs: false })).toBe(false);
    } finally {
      removePref(KEY);
    }
    expect(normalizeEditorPreferences(legacy).multiRowTabs).toBe(true);
    expect(normalizeEditorPreferences({ ...legacy, multiRowTabs: false }).multiRowTabs).toBe(false);
  });

  it('설정을 바꾸면 열린 탭 줄에 바로 적용되고, 한 줄일 때만 휠을 가로 이동으로 바꾼다', () => {
    const ws = opened(['a', 'b']);
    render(<Bar ws={ws} />);
    const row = screen.getByRole('tablist');
    const area = () => row.closest('[data-multirow="true"]');
    Object.defineProperties(row, {
      scrollWidth: { value: 500, configurable: true },
      clientWidth: { value: 100, configurable: true },
    });
    expect(area()).not.toBeNull();
    fireEvent.wheel(row, { deltaY: 30 });
    expect(row.scrollLeft).toBe(0);
    setMultiRow(false);
    expect(area()).toBeNull();
    fireEvent.wheel(row, { deltaY: 30 });
    expect(row.scrollLeft).toBe(30);
    setMultiRow(true);
    expect(area()).not.toBeNull();
    fireEvent.wheel(row, { deltaY: 30 });
    expect(row.scrollLeft).toBe(30);
  });

  it('한 줄이면 탭이 없다가 생겨도 휠이 듣는다', () => {
    setMultiRow(false);
    const ws = createWorkspaceStore('repo');
    render(<Bar ws={ws} />);
    expect(screen.getByText('빈 편집기')).toBeTruthy();
    act(() => ws.getState().openDoc(file('a'), 'pinned'));
    const row = screen.getByRole('tablist');
    Object.defineProperties(row, { scrollWidth: { value: 500 }, clientWidth: { value: 100 } });
    fireEvent.wheel(row, { deltaY: 10 });
    expect(row.scrollLeft).toBe(10);
  });
});
