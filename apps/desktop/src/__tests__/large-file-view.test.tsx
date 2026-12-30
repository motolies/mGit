// 1 MiB 를 넘는 파일의 읽기 전용 뷰어: "너무 큼" 안내 자리에 뜨는지, 줄·찾기·줄 이동·다시 열기가 도는지 확인한다.
import {
  createNullClient,
  type FsEditableFile,
  type IpcClient,
  IpcClientError,
  type LargeFileOpen,
  type LargeHit,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileViewDoc } from '../features/workspace/FileViewDoc';
import { useAppStore } from '../store';
import { markExplicitRefresh } from '../store/explicit-refresh';
import { fileEditors } from '../store/file-editor-store';
import { disposeWorkspace, registerWorkspace } from '../store/session-registry';
import { createWorkspaceStore } from '../store/workspace-store';
import { tick } from './dialog-stub';

const TOO_LARGE: FsEditableFile = { kind: 'tooLarge', size: 30_000_000, limit: 1_048_576 };
const VIEWPORT = 400;

let session = 9100;
beforeEach(() => {
  session += 1;
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(VIEWPORT);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  fileEditors.releaseSession(session);
  disposeWorkspace(session);
});

/** 줄 `n`(0부터)의 글자. 100줄마다 `needle` 이 있다 */
const lineText = (tag: string, n: number) => `${tag} line ${n}${n % 100 === 50 ? ' needle' : ''}`;

interface FakeDisk {
  lines: number;
  tag: string;
  stamp: string;
  file: FsEditableFile;
  open: LargeFileOpen['kind'] | 'fail';
  /** 진행을 여는 응답보다 먼저 보낼지 */
  early: boolean;
}

/** 큰 파일 하나를 흉내 낸 클라이언트로 폴더 탭의 파일 문서를 그린다 */
async function mount(patch: Partial<FakeDisk> = {}, path = 'server.log') {
  const disk: FakeDisk = {
    lines: 1_000,
    tag: 'a',
    stamp: 's1',
    file: TOO_LARGE,
    open: 'opened',
    early: false,
    ...patch,
  };
  let handles = 0;
  let live = 0;
  const fsLargeOpen = vi.fn<IpcClient['fsLargeOpen']>(async (_s, _p, encoding, onProgress) => {
    if (disk.open === 'fail') throw new Error('io');
    if (disk.open === 'missing') return { kind: 'missing' };
    if (disk.open === 'binary') return { kind: 'binary', size: 30_000_000 };
    if (disk.open === 'unsupportedEncoding')
      return { kind: 'unsupportedEncoding', size: 30_000_000 };
    handles += 1;
    live += 1;
    const finish = () =>
      onProgress({ lines: disk.lines, bytes: 30_000_000, maxLineBytes: 20, done: true });
    if (disk.early) finish();
    else setTimeout(finish, 0);
    return {
      kind: 'opened',
      handle: handles,
      size: 30_000_000,
      encoding: encoding ?? 'utf8',
      guessed: false,
      bom: false,
      stamp: disk.stamp,
    };
  });
  const fsLargeFind = vi.fn<IpcClient['fsLargeFind']>(async (_h, _r, { text }, onHits) => {
    const hits: LargeHit[] = [];
    for (let line = 0; line < disk.lines; line += 1) {
      const start = lineText(disk.tag, line).indexOf(text);
      if (start !== -1)
        hits.push({ line, spans: [{ start, end: start + text.length }], hidden: 0 });
    }
    onHits(hits);
    return { kind: 'done', total: hits.length, truncated: false };
  });
  const fsLargeClose = vi.fn(async () => {
    live -= 1;
  });
  const fsReadImageView = vi.fn<IpcClient['fsReadImageView']>(async () => ({
    kind: 'unsupported',
  }));
  const client: IpcClient = {
    ...createNullClient(),
    fsReadEditableFile: async () => disk.file,
    fsReadImageView,
    fsFileStamps: async (_s, paths) => paths.map(() => disk.stamp),
    fsLargeOpen,
    fsLargeClose,
    fsLargeFind,
    fsLargeLines: async (_h, start, count) => ({
      kind: 'lines',
      start,
      lines: Array.from({ length: Math.min(count, disk.lines - start) }, (_, i) => ({
        text: lineText(disk.tag, start + i),
        restBytes: start + i === 1 ? 2_048 : 0,
      })),
    }),
  };
  registerWorkspace(session, createWorkspaceStore('folder'));
  act(() => {
    useAppStore.setState({
      client,
      sessions: {
        [session]: { id: session, kind: 'folder', path: '/root', name: 'root', parent: null },
      },
      sessionOrder: [session],
      activeSessionId: session,
    });
  });
  const docOf = (at: string) => ({
    kind: 'file' as const,
    id: `file:${at}`,
    path: at,
    name: at,
    repoPath: null,
    repoName: null,
  });
  const view = render(<FileViewDoc doc={docOf(path)} />);
  await tick();
  await tick();
  return {
    disk,
    fsLargeOpen,
    fsLargeClose,
    fsLargeFind,
    fsReadImageView,
    unmount: view.unmount,
    live: () => live,
    show: async (at: string) => {
      view.rerender(<FileViewDoc doc={docOf(at)} />);
      await tick();
      await tick();
    },
  };
}

const viewer = () => screen.getByTestId('large-file-text');
/** 화면(위아래 여분 제외) 맨 윗줄의 번호 */
const topRow = () => Math.floor(viewer().scrollTop / 20) + 1;
/** 그 줄(1부터)의 글자. 그려지지 않았으면 undefined */
const row = (line: number) =>
  viewer().querySelector(`[data-line="${line}"]`)?.lastElementChild?.textContent;
/** 스크롤바로 옮긴 것처럼 스크롤한다 */
async function scrollTo(top: number) {
  viewer().scrollTop = top;
  fireEvent.scroll(viewer());
  await tick();
}
const mod = { metaKey: /Mac/.test(navigator.platform), ctrlKey: !/Mac/.test(navigator.platform) };
/** 찾기 디바운스를 지나 결과가 올 때까지 기다린다 */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 260)));

describe('대용량 파일 뷰어', () => {
  it('너무 큰 텍스트는 안내 대신 읽기 전용 뷰어로 열고, 떠나면 닫는다', async () => {
    const { live, unmount } = await mount();
    expect(screen.getByText(S.fileView.large.notice)).toBeTruthy();
    expect(screen.getByRole('button', { name: S.actions.openEditor })).toBeTruthy();
    expect(screen.queryByText(S.fileView.tooLarge('29 MB', '1.0 MB'))).toBeNull();
    expect(screen.getByRole('button', { name: S.fileEditor.encoding('UTF-8') })).toBeTruthy();
    expect(row(1)).toBe('a line 0');
    expect(row(2)).toBe(`a line 1${S.fileView.large.rest('2.0 KB')}`);
    expect(row(900)).toBeUndefined();
    await scrollTo(890 * 20);
    expect(row(900)).toBe('a line 899');
    expect(live()).toBe(1);
    unmount();
    await tick();
    expect(live()).toBe(0);
  });

  it('여는 응답보다 먼저 온 진행도 반영한다', async () => {
    await mount({ early: true, lines: 1 });
    expect(row(1)).toBe('a line 0');
    expect(screen.queryByText(S.fileView.large.indexing(0))).toBeNull();
  });

  it('다 찾기 전에는 "결과 없음" 대신 찾는 중임을 보이고 읽어 준다', async () => {
    const { fsLargeFind } = await mount();
    let finish = () => {};
    fsLargeFind.mockImplementation(
      (_h, _r, _p, onHits) =>
        new Promise((resolve) => {
          finish = () => {
            onHits([]);
            resolve({ kind: 'done', total: 0, truncated: false });
          };
        }),
    );
    fireEvent.keyDown(viewer(), { key: 'f', ...mod });
    const input = screen.getByRole('textbox', { name: S.diff.findQuery });
    fireEvent.change(input, { target: { value: 'zzz' } });
    // 보이는 글과 보조 기술이 읽는 글
    await waitFor(() => expect(screen.getAllByText(S.diff.findSearching)).toHaveLength(2));
    expect(screen.queryByText(S.diff.findNone)).toBeNull();
    await act(async () => finish());
    await waitFor(() => expect(screen.getAllByText(S.diff.findNone)).toHaveLength(2));
    expect(screen.queryByText(S.diff.findSearching)).toBeNull();
  });

  it('정규식 단추를 켜면 정규식으로 다시 찾고, 잘못된 정규식은 까닭을 보인다', async () => {
    const { fsLargeFind } = await mount();
    const original = fsLargeFind.getMockImplementation();
    const consoleError = vi.spyOn(console, 'error');
    fireEvent.keyDown(viewer(), { key: 'f', ...mod });
    const input = screen.getByRole('textbox', { name: S.diff.findQuery });
    const type = (value: string) => fireEvent.change(input, { target: { value } });
    type('needle');
    await settle();
    expect(fsLargeFind.mock.lastCall?.[2]).toMatchObject({ text: 'needle', regex: false });
    const toggle = screen.getByRole('button', { name: S.find.regex });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    await settle();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(fsLargeFind).toHaveBeenCalledTimes(2);
    expect(fsLargeFind.mock.lastCall?.[2]).toMatchObject({ text: 'needle', regex: true });
    expect(screen.getByText(S.search.count(-1, 10))).toBeTruthy();
    // 코어의 거부: 여러 줄이고 까닭은 마지막 줄이다
    fsLargeFind.mockRejectedValue(
      new IpcClientError({
        kind: 'internal',
        message: 'regex parse error:\n    (n\n    ^\nerror: unclosed group',
      }),
    );
    type('(n');
    fireEvent.keyDown(input, { key: 'Enter' });
    // 보이는 글과 보조 기술이 읽는 글
    await waitFor(() =>
      expect(screen.getAllByText(S.find.badPattern('unclosed group'))).toHaveLength(2),
    );
    expect(screen.queryByText(S.diff.findNone)).toBeNull();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(viewer().scrollTop).toBe(0);
    expect(viewer().querySelector('[data-current-match]')).toBeNull();
    // 고쳐 쓰면 안내가 사라지고 다시 찾는다
    if (original) fsLargeFind.mockImplementation(original);
    type('needle');
    await settle();
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(screen.getByText(S.search.count(-1, 10))).toBeTruthy();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('이미지 확장자는 대용량 뷰어로 열지 않는다', async () => {
    const { fsLargeOpen, fsReadImageView } = await mount({}, 'photo.png');
    expect(fsReadImageView).toHaveBeenCalled();
    expect(fsLargeOpen).not.toHaveBeenCalled();
    expect(screen.getByText(S.fileView.tooLarge('29 MB', '1.0 MB'))).toBeTruthy();
  });

  it.each([
    ['binary', () => S.fileView.binary('29 MB')],
    ['missing', () => S.fileView.missing],
    ['fail', () => S.fileView.tooLarge('29 MB', '1.0 MB')],
  ] as const)('열지 못하면 그 까닭의 안내를 보인다: %s', async (open, text) => {
    await mount({ open });
    expect(screen.getByText(text())).toBeTruthy();
    expect(screen.queryByTestId('large-file-text')).toBeNull();
  });

  it('읽지 못하는 인코딩은 인코딩을 고르게 하고, 고르면 그 인코딩으로 연다', async () => {
    const { disk, fsLargeOpen } = await mount({ open: 'unsupportedEncoding' });
    expect(screen.getByText(S.fileEditor.notUtf8Hint)).toBeTruthy();
    disk.open = 'opened';
    fireEvent.keyDown(
      screen.getByRole('button', { name: S.fileEditor.encoding(S.fileEditor.encodingPick) }),
      { key: 'Enter' },
    );
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'EUC-KR' }));
    await tick();
    await tick();
    expect(fsLargeOpen).toHaveBeenLastCalledWith(
      session,
      'server.log',
      'eucKr',
      expect.any(Function),
    );
    expect(row(1)).toBe('a line 0');
  });

  it('표지가 바뀌면 다시 열고 보던 줄을 지킨다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { disk, fsLargeOpen, live } = await mount();
    await scrollTo(500 * 20);
    act(() => vi.advanceTimersByTime(2000));
    await tick();
    expect(fsLargeOpen).toHaveBeenCalledTimes(1);
    Object.assign(disk, { stamp: 's2', tag: 'b', lines: 1_200 });
    act(() => vi.advanceTimersByTime(2000));
    await tick();
    await tick();
    expect(fsLargeOpen).toHaveBeenCalledTimes(2);
    expect(live()).toBe(1);
    expect(topRow()).toBe(501);
    expect(row(501)).toBe('b line 500');
  });

  it('명시적 새로고침은 다시 열고, 상한 아래로 줄었으면 편집기로 바꾼다', async () => {
    const { disk, fsLargeOpen } = await mount();
    act(() => markExplicitRefresh(session));
    await tick();
    expect(fsLargeOpen).toHaveBeenCalledTimes(2);
    expect(row(1)).toBe('a line 0');
    disk.file = { kind: 'binary', size: 10 };
    fsLargeOpen.mockResolvedValue({
      kind: 'opened',
      handle: 99,
      size: 10,
      encoding: 'utf8',
      guessed: false,
      bom: false,
      stamp: 's3',
    });
    act(() => markExplicitRefresh(session));
    await tick();
    await tick();
    expect(screen.getByText(S.fileView.binary('10 B'))).toBeTruthy();
  });

  it('탭을 떠났다 돌아오면 보던 줄로 돌아온다', async () => {
    const { show } = await mount();
    await scrollTo(300 * 20);
    await show('other.log');
    expect(topRow()).toBe(1);
    await show('server.log');
    expect(topRow()).toBe(301);
    expect(row(301)).toBe('a line 300');
  });

  it('이동 키로 줄·쪽·양 끝으로 옮긴다', async () => {
    await mount();
    const press = (key: string, init = {}) => fireEvent.keyDown(viewer(), { key, ...init });
    press('ArrowDown');
    expect(viewer().scrollTop).toBe(20);
    press('PageDown');
    expect(viewer().scrollTop).toBe(20 + VIEWPORT - 20);
    press('End');
    expect(viewer().scrollTop).toBe(1_000 * 20 - VIEWPORT);
    press('ArrowUp', mod);
    expect(viewer().scrollTop).toBe(0);
  });

  it('줄이 아주 많으면 휠은 픽셀만큼, 스크롤바는 비례로 움직인다', async () => {
    await mount({ lines: 5_000_000 });
    expect((viewer().firstElementChild as HTMLElement).style.height).toBe('8000000px');
    const shownTop = () =>
      [...viewer().querySelectorAll<HTMLElement>('[data-line]')].map((element) => ({
        line: Number(element.dataset.line),
        y:
          Number(/translateY\((-?[\d.]+)px\)/.exec(element.style.transform)?.[1]) -
          viewer().scrollTop,
      }));
    const lineAt = (y: number) => shownTop().find((item) => Math.abs(item.y - y) <= 1)?.line;
    fireEvent.wheel(viewer(), { deltaY: 100 });
    await tick();
    expect(lineAt(0)).toBe(6);
    await scrollTo(4_000_000 - VIEWPORT / 2);
    expect(lineAt(0)).toBeGreaterThan(2_499_900);
    expect(lineAt(0)).toBeLessThan(2_500_100);
    fireEvent.keyDown(viewer(), { key: 'End' });
    await tick();
    expect(lineAt(VIEWPORT - 20)).toBe(5_000_000);
    expect(row(5_000_000)).toBe('a line 4999999');
  });

  it('⌘F 로 찾고 보이는 곳부터 이동하며, 끝에서 돌아온다', async () => {
    const { fsLargeFind } = await mount();
    await scrollTo(300 * 20);
    fireEvent.keyDown(viewer(), { key: 'f', ...mod });
    const input = screen.getByRole('textbox', { name: S.diff.findQuery });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'nee' } });
    fireEvent.change(input, { target: { value: 'needle' } });
    // 결과가 오기 전에 누른 Enter 는 결과가 오면 옮긴다
    fireEvent.keyDown(input, { key: 'Enter' });
    await settle();
    expect(fsLargeFind).toHaveBeenCalledTimes(1);
    const mark = () => viewer().querySelector('[data-current-match]');
    expect(mark()?.textContent).toBe('needle');
    expect(mark()?.closest('[data-line]')?.getAttribute('data-line')).toBe('351');
    expect(screen.getByText(S.search.count(3, 10))).toBeTruthy();
    // 가운데로 온다
    expect(viewer().scrollTop).toBe(350 * 20 - (VIEWPORT - 20) / 2);
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    await tick();
    expect(mark()?.closest('[data-line]')?.getAttribute('data-line')).toBe('251');
    for (let i = 0; i < 3; i += 1) fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    await tick();
    expect(screen.getByText(S.search.count(9, 10))).toBeTruthy();
    expect(mark()?.closest('[data-line]')?.getAttribute('data-line')).toBe('951');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: S.diff.findQuery })).toBeNull();
    expect(mark()).toBeNull();
    expect(document.activeElement).toBe(viewer());
  });

  it('파일이 바뀌면 다시 찾고 현재 일치를 지킨다', async () => {
    const { disk, fsLargeFind } = await mount();
    fireEvent.keyDown(viewer(), { key: 'f', ...mod });
    const input = screen.getByRole('textbox', { name: S.diff.findQuery });
    fireEvent.change(input, { target: { value: 'needle' } });
    await settle();
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByText(S.search.count(1, 10))).toBeTruthy();
    disk.lines = 2_000;
    act(() => markExplicitRefresh(session));
    await settle();
    expect(fsLargeFind).toHaveBeenCalledTimes(2);
    expect(screen.getByText(S.search.count(1, 20))).toBeTruthy();
  });

  it('⌘⌥G 로 줄을 적어 옮긴다', async () => {
    await mount();
    // macOS 의 ⌥G 는 다른 글자로 온다
    fireEvent.keyDown(viewer(), { key: '©', code: 'KeyG', altKey: true, ...mod });
    const input = screen.getByRole('textbox', { name: S.fileEditor.findPanel.goToLine });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: '700' } });
    fireEvent.click(screen.getByRole('button', { name: S.fileEditor.findPanel.go }));
    await tick();
    expect(viewer().scrollTop).toBe(699 * 20 - (VIEWPORT - 20) / 2);
    expect(row(700)).toBe('a line 699');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(document.activeElement).toBe(viewer());
    fireEvent.keyDown(viewer(), { key: 'g', altKey: true, ...mod });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
