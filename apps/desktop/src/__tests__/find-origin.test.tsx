// ⌘⇧F 의 출발점: 트리에서 고른 폴더가 범위가 되고, 편집기·입력칸에서 고른 글자가 검색어가 된다.
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { createNullClient, type FsEntry } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOrigin, openFind, registerFindOrigin } from '../features/find/find-origin';
import { useFindWindow } from '../features/find/find-store';
import { ManagedProjectTree } from '../features/project/ManagedProjectTree';
import { flattenProjectTree } from '../features/project/project-tree-model';
import type { DirState } from '../store/file-tree';
import { createFolderStore } from '../store/folder-store';
import { clearSessionRegistry, registerFolder } from '../store/session-registry';
import { installDialogStub, tick } from './dialog-stub';

const SESSION = 1;
const conditions = () => useFindWindow.getState().panel(SESSION).conditions;

beforeAll(() => {
  installDialogStub();
  for (const [name, value] of [
    ['clientHeight', 600],
    ['clientWidth', 300],
  ] as const)
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
});
beforeEach(() => {
  useFindWindow.setState({ open: false, focusVersion: 0, panels: {} });
});
afterEach(() => {
  cleanup();
  clearSessionRegistry();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

/** 나열된 디렉터리 하나 */
const listed = (entries: [string, 'dir' | 'file'][]): DirState => ({
  load: {
    state: 'listed',
    entries: entries.map(
      ([name, kind]): FsEntry => ({
        name,
        kind,
        size: 0,
        mtimeMs: 0,
        openable: kind === 'file',
      }),
    ),
    total: entries.length,
    truncated: false,
    nonUtf8Names: 0,
  },
  pending: false,
  limit: null,
});

/** 폴더 탭의 트리: 저장소 api, 일반 폴더 src(파일 a.ts) */
function mountTree(selected: string | null) {
  registerFolder(
    SESSION,
    createFolderStore(
      {
        session: SESSION,
        path: '/w',
        repos: [{ path: '/w/api', kind: 'standalone' }],
      } as Parameters<typeof createFolderStore>[0],
      createNullClient(),
    ),
  );
  render(
    <ManagedProjectTree
      session={SESSION}
      root={{ name: 'w', detail: '/w' }}
      rows={flattenProjectTree(
        {
          '': listed([
            ['api', 'dir'],
            ['src', 'dir'],
            ['top.md', 'file'],
          ]),
          src: listed([['a.ts', 'file']]),
        },
        { '': true, src: true },
      )}
      selected={selected}
      selection={selected === null ? {} : { [selected]: true }}
      decorate={() => null}
      onSelect={vi.fn()}
      onToggle={vi.fn()}
      onOpenFile={vi.fn()}
      onLoadMore={vi.fn()}
      onRetry={vi.fn()}
      menu={() => []}
      onRefresh={vi.fn()}
      onFilesChanged={vi.fn()}
      busy={false}
    />,
  );
  return document.querySelector<HTMLElement>('[data-project-tree]') as HTMLElement;
}

describe('트리에서', () => {
  it.each([
    ['폴더', 'src', { area: 'directory', directory: 'src' }],
    ['저장소', 'api', { area: 'part', part: 'api' }],
    ['루트', '', { area: 'project' }],
    ['선택 없음', null, { area: 'project' }],
  ])('%s 를 고르고 열면 그 범위다', (_name, selected, expected) => {
    mountTree(selected).focus();
    openFind(SESSION);
    expect(conditions()).toMatchObject(expected);
    expect(useFindWindow.getState().open).toBe(true);
  });

  it('파일을 고르고 열면 범위는 그대로 두고 디렉터리 칸만 부모로 채운다', () => {
    useFindWindow.getState().setConditions(SESSION, { area: 'part', part: 'api', text: 'kept' });
    mountTree('src/a.ts').focus();
    openFind(SESSION);
    expect(conditions()).toMatchObject({ area: 'part', directory: 'src', text: 'kept' });
  });

  it('이미 열려 있어도 트리에서 다시 열면 범위만 바꾼다', () => {
    useFindWindow.getState().show(SESSION, { text: 'kept' });
    mountTree('src').focus();
    openFind(SESSION);
    expect(conditions()).toMatchObject({ area: 'directory', directory: 'src', text: 'kept' });
  });

  it('우클릭 메뉴의 폴더에서 찾기: 폴더는 그 폴더, 파일은 부모 폴더다', async () => {
    mountTree('src');
    const menu = async (path: string) => {
      const row = document.querySelector(`[data-project-path="${path}"]`) as HTMLElement;
      fireEvent.contextMenu(row);
      await tick();
      fireEvent.click(screen.getByRole('menuitem', { name: new RegExp(S.find.inFolder) }));
      await act(() => new Promise((done) => setTimeout(done, 5)));
    };
    await menu('src');
    expect(conditions()).toMatchObject({ area: 'directory', directory: 'src' });
    await menu('src/a.ts');
    expect(conditions()).toMatchObject({ area: 'directory', directory: 'src' });
    await menu('top.md');
    expect(conditions()).toMatchObject({ area: 'directory', directory: '' });
  });
});

describe('고른 글자', () => {
  it('입력칸의 한 줄 선택이 검색어가 된다. 여러 줄·빈 선택·비밀번호 칸은 지금 검색어를 지킨다', () => {
    useFindWindow.getState().setConditions(SESSION, { text: 'kept' });
    document.body.innerHTML = '<input type="text" value="hello world"><textarea>a\nb</textarea>';
    const input = document.querySelector('input') as HTMLInputElement;
    const area = document.querySelector('textarea') as HTMLTextAreaElement;
    input.focus();
    input.setSelectionRange(0, 0);
    openFind(SESSION);
    expect(conditions().text).toBe('kept');
    area.focus();
    area.setSelectionRange(0, 3);
    openFind(SESSION);
    expect(conditions().text).toBe('kept');
    input.focus();
    input.setSelectionRange(0, 5);
    openFind(SESSION);
    expect(conditions().text).toBe('hello');
    input.type = 'password';
    vi.spyOn(input, 'selectionStart', 'get').mockReturnValue(6);
    vi.spyOn(input, 'selectionEnd', 'get').mockReturnValue(11);
    openFind(SESSION);
    expect(conditions().text).toBe('hello');
  });

  it('편집기의 선택이 검색어가 되고 범위는 그대로다', () => {
    useFindWindow.getState().setConditions(SESSION, { area: 'directory', directory: 'src' });
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: 'const needle = 1;', selection: { anchor: 6, head: 12 } }),
    });
    view.focus();
    openFind(SESSION);
    expect(conditions()).toMatchObject({ area: 'directory', directory: 'src', text: 'needle' });
    view.destroy();
  });

  it('찾기 창 안에서 다시 실행하면 범위·검색어를 바꾸지 않는다', () => {
    useFindWindow.getState().setConditions(SESSION, { text: 'kept' });
    document.body.innerHTML = '<div data-find-window><input value="other"></div>';
    const input = document.querySelector('input') as HTMLInputElement;
    input.focus();
    input.setSelectionRange(0, 5);
    const version = useFindWindow.getState().focusVersion;
    openFind(SESSION);
    expect(conditions().text).toBe('kept');
    expect(useFindWindow.getState().focusVersion).toBe(version + 1);
  });
});

describe('출발점 등록', () => {
  it('가장 안쪽 것을 쓰고, 숨은 화면과 해제한 것은 쓰지 않는다', () => {
    document.body.innerHTML =
      '<div id="out"><div id="in"><b id="leaf"></b></div></div><div hidden><i id="gone"></i></div>';
    const el = (id: string) => document.getElementById(id) as HTMLElement;
    registerFindOrigin(el('out'), () => ({ directory: 'out' }));
    const off = registerFindOrigin(el('in'), () => ({ directory: 'in' }));
    registerFindOrigin(el('gone'), () => ({ directory: 'gone' }));
    expect(findOrigin(el('leaf'))).toEqual({ directory: 'in' });
    off();
    expect(findOrigin(el('leaf'))).toEqual({ directory: 'out' });
    expect(findOrigin(el('gone'))).toBeNull();
    expect(findOrigin(null)).toBeNull();
  });
});
