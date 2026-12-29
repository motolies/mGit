import type { FsOperationRequest } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { executeCommand } from '../command-registry';
import {
  ManagedProjectTree,
  normalizeProjectPaths,
  validProjectName,
} from '../features/project/ManagedProjectTree';
import { projectEditStrings } from '../features/project/project-edit-strings';
import { filterProjectTree } from '../features/project/project-filter';
import { flattenProjectTree } from '../features/project/project-tree-model';
import { getFolderMode, setFolderMode } from '../store/markdown-folder-modes';
import { forgetMarkdownMode, useMarkdownTabMode } from '../store/markdown-tab-modes';
import { groupSpace } from '../store/root-space';
import { installDialogStub, tick } from './dialog-stub';

const prepare = vi.hoisted(() => vi.fn());
const execute = vi.hoisted(() => vi.fn());
vi.mock('../features/project/file-operation-coordinator', () => ({
  prepareFileOperation: prepare,
  executeFileOperation: execute,
}));
beforeAll(() => {
  installDialogStub();
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 300,
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** 실제 트리 행과 컨테이너 콜백으로 파일 관리 UI를 준비한다. */
function mount(
  overrides: Partial<Omit<ComponentProps<typeof ManagedProjectTree>, 'session'>> = {},
) {
  const props: Omit<ComponentProps<typeof ManagedProjectTree>, 'session'> = {
    root: { name: 'project', detail: '/w' },
    rows: flattenProjectTree(
      {
        '': {
          load: {
            state: 'listed',
            entries: [{ name: 'readme.md', kind: 'file', size: 0, mtimeMs: 0, openable: true }],
            total: 1,
            truncated: false,
            nonUtf8Names: 0,
          },
          pending: false,
          limit: null,
        },
      },
      { '': true },
    ),
    selected: 'readme.md',
    selection: { 'readme.md': true },
    decorate: () => null,
    onSelect: vi.fn(),
    onToggle: vi.fn(),
    onOpenFile: vi.fn(),
    onLoadMore: vi.fn(),
    onRetry: vi.fn(),
    menu: () => [],
    onRefresh: vi.fn(),
    onFilesChanged: vi.fn(),
    busy: false,
  };
  prepare.mockImplementation(async (_client, request: FsOperationRequest) => ({
    id: 'test',
    kind: request.kind,
    items: [],
  }));
  execute.mockResolvedValue({
    id: 'test',
    items: [
      {
        status: 'committed',
        source: null,
        destination: '/w/myFile.ts',
        directory: false,
        error: null,
      },
    ],
  });
  Object.assign(props, overrides);
  render(<ManagedProjectTree {...props} session={1} />);
  return props;
}

describe('Project 파일 관리', () => {
  it('상위 선택과 하위 선택을 한 번만 처리하며 형제 접두는 보존한다', () => {
    expect(normalizeProjectPaths(['src', 'src/a.ts', 'src-other/a.ts', 'src'])).toEqual([
      'src',
      'src-other/a.ts',
    ]);
  });
  it('한글 이름을 허용하고 경로 탈출과 Git 내부 이름을 막는다', () => {
    expect(validProjectName('새 파일.ts')).toBe(true);
    for (const name of ['', '..', '.', '../file', 'dir/file', '.git', '.GIT'])
      expect(validProjectName(name)).toBe(false);
  });
  it('인라인 새 파일 입력은 접근 가능하며 확정 후 고정 편집 탭을 연다', async () => {
    const props = mount();
    const t = projectEditStrings();
    fireEvent.click(screen.getByRole('button', { name: t.newFile }));
    await tick();
    const input = screen.getByRole('textbox', { name: t.name });
    expect(input.getAttribute('autocapitalize')).toBe('off');
    expect(input.getAttribute('autocorrect')).toBe('off');
    expect(input.getAttribute('writingsuggestions')).toBe('false');
    expect(input.closest('[aria-disabled="true"]')).toBeNull();
    fireEvent.change(input, { target: { value: 'myFile.ts' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' });
      await tick();
    });
    expect(prepare).toHaveBeenCalledWith(expect.anything(), {
      kind: 'createFile',
      sources: [],
      destination: { session: 1, path: 'myFile.ts' },
    });
    expect(props.onOpenFile).toHaveBeenCalledWith('myFile.ts', 'pinned');
    // 파일 작업 뒤의 다시 읽기는 머리의 새로고침(저장소를 다시 찾음)과 다른 콜백이다
    expect(props.onFilesChanged).toHaveBeenCalledTimes(1);
    expect(props.onRefresh).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: S.folder.refresh }));
    expect(props.onRefresh).toHaveBeenCalledTimes(1);
    expect(props.onFilesChanged).toHaveBeenCalledTimes(1);
  });
  it('새 폴더 이름의 대소문자를 보존한다', async () => {
    mount();
    const t = projectEditStrings();
    fireEvent.click(screen.getByRole('button', { name: t.newFolder }));
    await tick();
    const input = screen.getByRole('textbox', { name: t.name });
    fireEvent.change(input, { target: { value: 'myFolder' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    expect(prepare).toHaveBeenCalledWith(expect.anything(), {
      kind: 'createDirectory',
      sources: [],
      destination: { session: 1, path: 'myFolder' },
    });
  });

  it('잘못된 이름은 입력을 보존하며 Esc는 파일 작업 없이 취소한다', async () => {
    mount();
    const t = projectEditStrings();
    fireEvent.click(screen.getByRole('button', { name: t.newFolder }));
    await tick();
    const input = screen.getByRole('textbox', { name: t.name });
    fireEvent.change(input, { target: { value: '../outside' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    expect(screen.getByRole('alert').textContent).toBe(t.invalid);
    expect(prepare).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Escape' });
    await tick();
    expect(screen.queryByRole('textbox', { name: t.name })).toBeNull();
  });
});

describe('이름을 적는 중의 앱 단축키', () => {
  it('Push 키도 앱으로 가지 않고 적던 이름은 그대로다', async () => {
    mount();
    const t = projectEditStrings();
    fireEvent.click(screen.getByRole('button', { name: t.newFile }));
    await tick();
    const input = screen.getByRole('textbox', { name: t.name });
    fireEvent.change(input, { target: { value: 'new.txt' } });
    /** 앱 전역 처리기 자리(window)까지 온 키 */
    const reached = vi.fn();
    window.addEventListener('keydown', reached);
    try {
      fireEvent.keyDown(input, { key: 'K', ctrlKey: true, shiftKey: true });
      expect(reached).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: t.name })).toHaveProperty('value', 'new.txt');
    } finally {
      window.removeEventListener('keydown', reached);
    }
  });
});

describe('인라인 이름의 텍스트 메뉴', () => {
  it('우클릭 메뉴로 이동해도 입력을 유지하고 실제 바깥 클릭만 취소한다', async () => {
    mount();
    const t = projectEditStrings();
    fireEvent.click(screen.getByRole('button', { name: t.newFile }));
    await tick();
    const input = screen.getByRole('textbox', { name: t.name });
    fireEvent.change(input, { target: { value: 'draft.ts' } });
    fireEvent.contextMenu(input);
    await tick();
    const menu = screen.getByRole('menu');
    fireEvent.blur(input, { relatedTarget: menu });
    expect(document.body.contains(input)).toBe(true);
    fireEvent.pointerDown(menu);
    expect(document.body.contains(input)).toBe(true);
    fireEvent.keyDown(menu, { key: 'Escape' });
    await tick();
    fireEvent.pointerDown(document.body);
    await tick();
    expect(screen.queryByRole('textbox', { name: t.name })).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
  });
});

/** 삭제 확인과 비동기 처리 뒤 키보드 포커스를 유지한다. */
describe('삭제 후 트리 포커스', () => {
  it('삭제 완료 후 화살표 키를 곧바로 처리한다', async () => {
    const props = mount();
    const tree = screen.getByRole('tree');
    tree.focus();
    act(() => {
      executeCommand('project.trash', tree);
    });
    await tick();
    fireEvent.click(screen.getByRole('button', { name: S.confirm.ok }));
    await tick();
    expect(execute).toHaveBeenCalled();
    expect(document.activeElement).toBe(tree);
    fireEvent.keyDown(tree, { key: 'ArrowUp' });
    expect(props.onSelect).toHaveBeenCalledWith('');
  });
  it('삭제 취소 시 선택을 바꾸지 않고 트리로 복귀한다', async () => {
    const props = mount();
    const tree = screen.getByRole('tree');
    tree.focus();
    act(() => {
      executeCommand('project.trash', tree);
    });
    await tick();
    fireEvent.click(screen.getByRole('button', { name: S.confirm.cancel }));
    await tick();
    expect(execute).not.toHaveBeenCalled();
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(tree);
  });
  it('처리 중 다른 입력란으로 옮겼다면 포커스를 가져오지 않는다', async () => {
    mount();
    let finish: (() => void) | undefined;
    execute.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ id: 'test', items: [] });
        }),
    );
    const tree = screen.getByRole('tree');
    tree.focus();
    act(() => {
      executeCommand('project.trash', tree);
    });
    await tick();
    fireEvent.click(screen.getByRole('button', { name: S.confirm.ok }));
    await tick();
    const outside = document.createElement('input');
    document.body.append(outside);
    outside.focus();
    await act(async () => {
      finish?.();
      await tick();
    });
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
  it('그룹 맨 위(실제 디렉터리가 없는 루트)에는 새 파일을 만들지 않고 안내한다 (MR-13)', async () => {
    const props = mount();
    cleanup();
    const space = groupSpace({
      id: 'g1',
      members: [{ alias: 'api', path: '/w/api', state: 'present', kind: 'standalone' }],
    });
    render(<ManagedProjectTree {...props} selected={null} session={1} space={space} />);
    const t = projectEditStrings();
    fireEvent.click(screen.getByRole('button', { name: t.newFile }));
    await tick();
    expect(screen.queryByRole('textbox', { name: t.name })).toBeNull();
    expect(screen.getByRole('alert').textContent).toBe(S.group.topReadOnly);
    expect(prepare).not.toHaveBeenCalled();
  });
});

/** 압축 행의 실제 작업 대상이 마지막 폴더인 장면을 준비한다. */
function mountCompact() {
  const rows = filterProjectTree(
    { dirs: {}, files: ['src/main/java/A.java'], changed: null },
    [],
  ).rows;
  return mount({
    rows,
    compactFolders: true,
    selected: 'src/main/java',
    selection: { 'src/main/java': true },
  });
}

describe('압축 폴더의 파일 작업', () => {
  it('새 파일은 마지막 폴더 안에 만들고 편집 중 부모 행은 독립적으로 표시한다', async () => {
    mountCompact();
    expect(screen.getByText('src/main/java')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: projectEditStrings().newFile }));
    await tick();
    expect(screen.getByText('java')).toBeTruthy();
    const input = screen.getByRole('textbox', { name: projectEditStrings().name });
    fireEvent.change(input, { target: { value: 'New.java' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    expect(prepare).toHaveBeenCalledWith(expect.anything(), {
      kind: 'createFile',
      sources: [],
      destination: { session: 1, path: 'src/main/java/New.java' },
    });
  });
  it('이름 변경은 마지막 이름만 편집하고 마지막 폴더 경로로 요청한다', async () => {
    mountCompact();
    const tree = screen.getByRole('tree', { name: S.project.tree });
    act(() => {
      tree.focus();
      executeCommand('project.rename', tree);
    });
    await tick();
    const input = screen.getByRole('textbox', { name: projectEditStrings().name });
    expect(input).toHaveProperty('value', 'java');
    fireEvent.change(input, { target: { value: 'readMe.md' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    expect(prepare).toHaveBeenCalledWith(expect.anything(), {
      kind: 'rename',
      sources: [{ kind: 'session', session: 1, path: 'src/main/java' }],
      destination: { session: 1, path: 'src/main/readMe.md' },
    });
  });
});

describe('폴더별 마크다운 보기 방식', () => {
  const m = S.markdown;
  /** 키보드로 보기 방식 하위 메뉴를 연다. */
  async function openModes(label: string) {
    fireEvent.contextMenu(screen.getByText(label));
    fireEvent.keyDown(await screen.findByText(m.folderMode), { key: 'ArrowRight' });
    await tick();
  }

  it('압축 행에서는 마지막 폴더에만 지정한다', async () => {
    mountCompact();
    await openModes('src/main/java');
    expect(screen.getByText(`✓ ${m.inheritMode(m.edit)}`)).toBeTruthy();
    expect(screen.getByText(m.resetModes(0)).hasAttribute('aria-disabled')).toBe(true);
    fireEvent.click(screen.getByText(m.preview));
    await tick();
    expect(getFolderMode('/w/src/main/java').own).toBe('preview');
    expect(getFolderMode('/w/src/main').own).toBeNull();
    setFolderMode('/w/src/main/java', null);
  });

  it('루트에서 경로와 하위 설정 개수를 확인한 뒤 예외만 초기화한다', async () => {
    mount();
    setFolderMode('/w', 'split');
    setFolderMode('/w/docs', 'preview');
    await openModes('project');
    expect(screen.getByText(`✓ ${m.split}`)).toBeTruthy();
    fireEvent.click(screen.getByText(m.resetModes(1)));
    await tick();
    expect(screen.getByRole('dialog').textContent).toContain('/w');
    expect(getFolderMode('/w/docs').own).toBe('preview');
    fireEvent.click(screen.getByRole('button', { name: S.confirm.ok }));
    await tick();
    expect(getFolderMode('/w/docs')).toMatchObject({ own: null, inherited: 'split' });
    setFolderMode('/w', null);
  });

  it('새 마크다운 파일은 폴더 기본값이 미리보기여도 편집으로 연다', async () => {
    const props = mount();
    setFolderMode('/w', 'preview');
    const t = projectEditStrings();
    fireEvent.click(screen.getByRole('button', { name: t.newFile }));
    await tick();
    const input = screen.getByRole('textbox', { name: t.name });
    fireEvent.change(input, { target: { value: 'new.md' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await tick();
    expect(props.onOpenFile).toHaveBeenCalledWith('new.md', 'pinned');
    const hook = renderHook(() =>
      useMarkdownTabMode({ session: 1, path: 'new.md' }, '/w/new.md', true),
    );
    expect(hook.result.current).toBe('edit');
    hook.unmount();
    forgetMarkdownMode(1, 'new.md');
    setFolderMode('/w', null);
  });

  it('상하위 폴더 다중 선택을 파일 작업용으로 합쳐도 보기 방식 메뉴는 숨긴다', async () => {
    mount({
      rows: filterProjectTree({ dirs: {}, files: ['src/main/a.ts'], changed: null }, []).rows,
      selected: 'src',
      selection: { src: true, 'src/main': true },
    });
    fireEvent.contextMenu(screen.getByText('src'));
    await screen.findByRole('menu');
    expect(screen.queryByText(m.folderMode)).toBeNull();
  });

  it('가상 그룹 최상위에는 보기 방식 메뉴가 없다', async () => {
    mount({ space: groupSpace({ id: 'g1', members: [] }) });
    fireEvent.contextMenu(screen.getByText('project'));
    await screen.findByRole('menu');
    expect(screen.queryByText(m.folderMode)).toBeNull();
  });

  it('파일에는 보기 방식 메뉴가 없다', async () => {
    mount();
    fireEvent.contextMenu(screen.getByText('readme.md'));
    await screen.findByRole('menu');
    expect(screen.queryByText(m.folderMode)).toBeNull();
  });
});
