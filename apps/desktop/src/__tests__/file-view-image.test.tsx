// 파일 탭의 이미지 표시: 텍스트가 아닌 결과를 이미지로 한 번 읽어 보고, 이미지가 아니면 원래 안내로 떨어진다.
import { createNullClient, type FsEditableFile, type FsImage, type IpcClient } from '@mgit/ipc';
import { formatBytes, S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileViewDoc } from '../features/workspace/FileViewDoc';
import { useAppStore } from '../store';
import { markExplicitRefresh } from '../store/explicit-refresh';
import { fileEditors } from '../store/file-editor-store';
import { disposeWorkspace, registerWorkspace } from '../store/session-registry';
import { createWorkspaceStore } from '../store/workspace-store';
import { tick } from './dialog-stub';

// 지연 불러오는 묶음을 미리 받아 둔다 (첫 시험이 묶음 변환을 기다리지 않게)
beforeAll(async () => {
  await import('../features/workspace/image/ImageView');
});

const original = useAppStore.getState().openExternal;
let session = 8800;
beforeEach(() => {
  session += 1;
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(832);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(632);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  fileEditors.releaseSession(session);
  disposeWorkspace(session);
  useAppStore.setState({ openExternal: original });
});

const BINARY: FsEditableFile = { kind: 'binary', size: 68 };
const picture = (name: string): FsImage => ({
  kind: 'image',
  mime: 'image/png',
  dataUrl: `data:image/png;base64,${name}`,
  size: 68,
});

/** 그 경로의 파일 문서 */
function docOf(path: string) {
  return {
    kind: 'file' as const,
    id: `file:${path}`,
    path,
    name: path.split('/').pop() ?? path,
    repoPath: null,
    repoName: null,
  };
}

/** 이미지 읽기를 흉내 낸 클라이언트로 폴더 탭의 파일 문서를 그린다 */
async function mount(
  readImage: IpcClient['fsReadImageView'],
  { path = 'a.png', file = BINARY, stamp = () => null as string | null } = {},
) {
  const fsReadImageView = vi.fn(readImage);
  const fsReadEditableFile = vi.fn(async () => file);
  const client: IpcClient = {
    ...createNullClient(),
    fsReadEditableFile,
    fsReadImageView,
    fsFileStamps: async (_session, paths) => paths.map(stamp),
  };
  const openExternal = vi.fn(async () => true);
  registerWorkspace(session, createWorkspaceStore('folder'));
  act(() => {
    useAppStore.setState({
      client,
      openExternal,
      sessions: {
        [session]: { id: session, kind: 'folder', path: '/root', name: 'root', parent: null },
      },
      sessionOrder: [session],
      activeSessionId: session,
    });
  });
  const view = render(<FileViewDoc doc={docOf(path)} />);
  await tick();
  return {
    ...view,
    openExternal,
    fsReadImageView,
    show: async (next: string) => {
      view.rerender(<FileViewDoc doc={docOf(next)} />);
      await tick();
    },
  };
}

/** 보이는 그림의 주소 (없으면 null) */
const shownImage = () =>
  screen.queryByRole('img', { name: S.imageView.content })?.getAttribute('src');

/** 이미지의 고유 크기를 정해 불러온 것으로 만든다 (맞춤 50%) */
function load() {
  const image = screen.getByRole('img', { name: S.imageView.content });
  Object.defineProperty(image, 'naturalWidth', { value: 1600, configurable: true });
  Object.defineProperty(image, 'naturalHeight', { value: 600, configurable: true });
  fireEvent.load(image);
}
const percentButton = () => screen.getByRole('button', { name: /\(\d+%\)$/ });

describe('파일 탭의 이미지', () => {
  it('바이너리가 이미지면 안내 대신 그림을 보이고 외부 앱 단추는 도구 줄에 둔다', async () => {
    const { openExternal, fsReadImageView } = await mount(async () => picture('one'));
    expect(shownImage()).toBe('data:image/png;base64,one');
    expect(fsReadImageView).toHaveBeenCalledTimes(1);
    expect(fsReadImageView).toHaveBeenCalledWith(session, 'a.png');
    expect(screen.queryByText(S.fileView.binary(formatBytes(68)))).toBeNull();
    expect(screen.queryByText(S.fileView.openOutside)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: S.actions.openEditor }));
    expect(openExternal).toHaveBeenCalledWith('editor', '/root/a.png');
  });

  it.each<[string, IpcClient['fsReadImageView']]>([
    ['이미지가 아니면', async () => ({ kind: 'unsupported' })],
    ['읽기가 거부되면', () => Promise.reject(new Error('no session'))],
  ])('%s 바이너리 안내를 그대로 보인다', async (_name, read) => {
    await mount(read);
    expect(screen.getByText(S.fileView.binary(formatBytes(68)))).toBeTruthy();
    expect(screen.getByText(S.fileView.openOutside)).toBeTruthy();
    expect(shownImage()).toBeUndefined();
  });

  it('이미지 결과의 너무 큼·없음·권한 없음은 그 안내로 보인다', async () => {
    const results: [FsImage, string][] = [
      [
        { kind: 'tooLarge', size: 40 * 1024 ** 2, limit: 32 * 1024 ** 2 },
        S.fileView.tooLarge('40 MB', '32 MB'),
      ],
      [{ kind: 'missing' }, S.fileView.missing],
      [{ kind: 'denied' }, S.fileView.denied],
    ];
    for (const [result, text] of results) {
      await mount(async () => result);
      expect(screen.getByText(text)).toBeTruthy();
      cleanup();
    }
  });

  it('1 MiB 를 넘어 너무 큼으로 끝난 파일은 확장자가 이미지일 때만 읽어 본다', async () => {
    const file: FsEditableFile = { kind: 'tooLarge', size: 3 * 1024 ** 2, limit: 1024 ** 2 };
    const photo = await mount(async () => picture('photo'), { path: 'photo.JPG', file });
    expect(shownImage()).toBe('data:image/png;base64,photo');
    photo.unmount();
    const log = await mount(async () => picture('log'), { path: 'server.log', file });
    expect(log.fsReadImageView).not.toHaveBeenCalled();
    expect(screen.getByText(S.fileView.tooLarge('3.0 MB', '1.0 MB'))).toBeTruthy();
  });

  it('경로가 바뀐 뒤 도착한 앞 파일의 그림은 버린다', async () => {
    const waiting = new Map<string, (image: FsImage) => void>();
    const { show } = await mount(
      (_session, path) => new Promise((resolve) => waiting.set(path, resolve)),
    );
    expect(screen.getByText(S.fileView.loading)).toBeTruthy();
    await show('b.png');
    await act(async () => waiting.get('b.png')?.(picture('b')));
    expect(shownImage()).toBe('data:image/png;base64,b');
    await act(async () => waiting.get('a.png')?.(picture('a')));
    expect(shownImage()).toBe('data:image/png;base64,b');
  });

  it('탭을 떠났다 돌아오면 배율이 돌아온다', async () => {
    const { show } = await mount(async (_session, path) => picture(path));
    load();
    fireEvent.click(percentButton());
    expect(percentButton().textContent).toBe('100%');
    await show('b.png');
    load();
    expect(percentButton().textContent).toBe('50%');
    await show('a.png');
    load();
    expect(percentButton().textContent).toBe('100%');
  });

  it('명시적 새로고침은 다시 읽고, 읽는 동안 앞의 그림과 배율을 둔다', async () => {
    let finish: ((image: FsImage) => void) | null = null;
    let reads = 0;
    await mount(
      () => {
        reads += 1;
        return reads === 1
          ? Promise.resolve(picture('one'))
          : new Promise((resolve) => {
              finish = resolve;
            });
      },
      { stamp: () => 'same' },
    );
    load();
    fireEvent.click(percentButton());
    act(() => markExplicitRefresh(session));
    await tick();
    expect(reads).toBe(2);
    expect(shownImage()).toBe('data:image/png;base64,one');
    await act(async () => finish?.(picture('two')));
    load();
    expect(shownImage()).toBe('data:image/png;base64,two');
    expect(percentButton().textContent).toBe('100%');
  });

  it('보이는 동안 표지가 바뀌면 다시 읽고, 그대로면 읽지 않는다', async () => {
    let stamp = 's1';
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { fsReadImageView } = await mount(async () => picture(stamp), { stamp: () => stamp });
    act(() => vi.advanceTimersByTime(2000));
    await tick();
    expect(fsReadImageView).toHaveBeenCalledTimes(1);
    stamp = 's2';
    act(() => vi.advanceTimersByTime(2000));
    await tick();
    expect(fsReadImageView).toHaveBeenCalledTimes(2);
    expect(shownImage()).toBe('data:image/png;base64,s2');
  });
});
