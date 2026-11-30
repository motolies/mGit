import { createNullClient } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MarkdownPreview,
  type PreviewControls,
} from '../features/workspace/markdown/MarkdownPreview';
import { localFilePath, markdownViewState } from '../features/workspace/markdown/preview-state';

// 크게 보기처럼 본문 밖(body)에 그린 포털도 둔다
vi.mock('../features/workspace/markdown/MermaidBlock', () => ({
  MermaidBlock: ({ source, theme }: { source: string; theme: string }) => (
    <div data-testid="mermaid" data-theme={theme}>
      {source}
      {createPortal(<div data-testid="portal" />, document.body)}
    </div>
  ),
}));
afterEach(cleanup);

/** 실제 세션 경로와 독립된 미리보기 상태를 준비한다. */
function fixture(text: string, path = 'docs/readme.md') {
  const client = {
    ...createNullClient(),
    fsReadImage: vi.fn(async () => ({
      kind: 'image' as const,
      mime: 'image/png',
      dataUrl: 'data:image/png;base64,AA==',
      size: 1,
    })),
    openUrl: vi.fn(async () => {}),
  };
  const props = {
    text,
    source: { client, session: 23, path },
    viewState: { mode: 'preview' as const, ratio: 50, scrollTop: 0 },
    refreshKey: '0',
  };
  return { client, props, ...render(<MarkdownPreview {...props} />) };
}

describe('Markdown paths and view state', () => {
  it('resolves Unicode, spaces and parent paths only inside the selected root', () => {
    expect(localFilePath('docs/guide/readme.md', '../이미지%20폴더/a.png')).toBe(
      'docs/이미지 폴더/a.png',
    );
    expect(localFilePath('docs/readme.md', '../a.svg')).toBe('a.svg');
    for (const path of [
      '../../a.png',
      '/a.png',
      'file:///a.png',
      'C:/a.png',
      '../.git/a.png',
      '%2e%2e/%2e%2e/a.png',
      '\\host\\a.png',
      'data:image/png,a',
      'https://a.test/a',
    ])
      expect(localFilePath('docs/readme.md', path)).toBeNull();
  });
  it('retains per-file view settings for the app lifetime', () => {
    const state = markdownViewState('preview-state-test');
    expect(state.mode).toBe('edit');
    state.mode = 'split';
    state.ratio = 64;
    state.scrollTop = 300;
    expect(markdownViewState('preview-state-test')).toEqual(state);
    expect(markdownViewState('another-preview-state-test').mode).toBe('edit');
  });
});

describe('Markdown preview', () => {
  it('renders GFM, SQL on first load, Mermaid and safe text without executing HTML', async () => {
    const { container } = fixture(
      '# Heading\n\n~~gone~~ **strong**\n\n- [x] done\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n```sql\nSELECT \'value\'; -- comment\n```\n\n```mermaid\nflowchart LR\nA --> B\n```\n\n<script>alert(1)</script>\n<div onclick="boom()">unsafe</div>',
    );
    expect(screen.getByRole('heading', { name: 'Heading' }).id).toBe('heading');
    expect(screen.getByRole('table')).toBeTruthy();
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('mermaid').textContent).toContain('A --> B');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('[onclick]')).toBeNull();
    await waitFor(() =>
      expect(container.querySelector('.tok-keyword')?.textContent).toContain('SELECT'),
    );
    expect(container.querySelector('.tok-string')?.textContent).toContain('value');
    expect(container.querySelector('.tok-comment')?.textContent).toContain('comment');
  });
  it('deduplicates local images, uses displayed session/path, and invalidates on refresh/focus/reentry', async () => {
    const { client, props, rerender, unmount } = fixture('![first](../a.png) ![second](../a.png)');
    await screen.findByAltText('first');
    expect(client.fsReadImage).toHaveBeenCalledTimes(1);
    expect(client.fsReadImage).toHaveBeenCalledWith(23, 'a.png');
    rerender(<MarkdownPreview {...props} refreshKey="1" />);
    await waitFor(() => expect(client.fsReadImage).toHaveBeenCalledTimes(2));
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(client.fsReadImage).toHaveBeenCalledTimes(3));
    unmount();
    render(<MarkdownPreview {...props} />);
    await waitFor(() => expect(client.fsReadImage).toHaveBeenCalledTimes(4));
  });
  it('다시 확인 신호(checkKey)에는 보이는 그림의 표지만 묻고, 표지가 바뀐 그림만 다시 읽으며 본문은 다시 그리지 않는다', async () => {
    const stamps: Record<string, string> = { 'a.png': 's1', 'b.png': 't1' };
    const client = {
      ...createNullClient(),
      fsReadImage: vi.fn(async (_session: number, path: string) => ({
        kind: 'image' as const,
        mime: 'image/png',
        dataUrl: `data:image/png;base64,${path}`,
        size: 1,
      })),
      fsFileStamps: vi.fn(async (_session: number, paths: string[]) =>
        paths.map((path) => stamps[path] ?? null),
      ),
    };
    const props = {
      text: '![a](../a.png) ![b](../b.png)\n\n```mermaid\nflowchart LR\nA --> B\n```',
      source: { client, session: 23, path: 'docs/readme.md' },
      viewState: { mode: 'preview' as const, ratio: 50, scrollTop: 0 },
      refreshKey: '0',
      checkKey: 0,
    };
    const { rerender } = render(<MarkdownPreview {...props} />);
    await screen.findByAltText('a');
    await screen.findByAltText('b');
    expect(client.fsReadImage).toHaveBeenCalledTimes(2);
    const mermaid = screen.getByTestId('mermaid');
    // 표지가 그대로면 다시 읽지 않고, 본문(Mermaid 포함)도 그대로다
    rerender(<MarkdownPreview {...props} checkKey={1} />);
    await waitFor(() =>
      expect(client.fsFileStamps).toHaveBeenLastCalledWith(23, ['a.png', 'b.png']),
    );
    await act(async () => {});
    expect(client.fsReadImage).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('mermaid')).toBe(mermaid);
    // b 만 바뀌면 b 만 다시 읽는다
    stamps['b.png'] = 't2';
    rerender(<MarkdownPreview {...props} checkKey={2} />);
    await waitFor(() => expect(client.fsReadImage).toHaveBeenCalledTimes(3));
    expect(client.fsReadImage).toHaveBeenLastCalledWith(23, 'b.png');
    await screen.findByAltText('b');
    expect(screen.getByTestId('mermaid')).toBe(mermaid);
  });
  it('reports forbidden paths and remote failures without invoking local reads', async () => {
    const { client } = fixture('![bad](../../secret.png)\n\n![remote](https://example.test/a.png)');
    expect(screen.getByText(`bad: ${S.markdown.imagePath}`)).toBeTruthy();
    const remote = screen.getByAltText('remote');
    expect(remote.getAttribute('loading')).toBe('lazy');
    expect(remote.getAttribute('referrerpolicy')).toBe('no-referrer');
    fireEvent.error(remote);
    expect(screen.getByText(`remote: ${S.markdown.imageFailed}`)).toBeTruthy();
    expect(client.fsReadImage).not.toHaveBeenCalled();
  });
  it('opens HTTP links via IPC, keeps anchors local and disables document links without an opener', () => {
    const { client, container } = fixture(
      '# 한국어 Title\n\n[web](https://example.test) [local](other.md) [here](#한국어-title) [bad](javascript:alert(1))',
    );
    fireEvent.click(screen.getByRole('link', { name: 'web' }));
    expect(client.openUrl).toHaveBeenCalledWith('https://example.test');
    expect(screen.queryByRole('link', { name: 'local' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull();
    const heading = container.querySelector('h1');
    if (!heading) throw new Error('missing heading');
    const scroll = vi.fn();
    heading.scrollIntoView = scroll;
    fireEvent.click(screen.getByRole('link', { name: 'here' }));
    expect(scroll).toHaveBeenCalled();
    expect(client.openUrl).toHaveBeenCalledTimes(1);
  });
  it('루트 안 로컬 파일 링크는 문서 기준 경로로 열고, 공백 경로도 같으며 앱 화면을 이동시키지 않는다', () => {
    const { props, rerender, client } = fixture('');
    const onOpenPath = vi.fn();
    rerender(
      <MarkdownPreview
        {...props}
        onOpenPath={onOpenPath}
        text={
          '- [공백](./종무식 프로그램 퀴즈쇼.md)\n- [표준](../a%20b.md#조각)\n- [폴더](sub/c.txt)'
        }
      />,
    );
    const spaced = screen.getByRole('link', { name: '공백' });
    expect(spaced.title).toBe('docs/종무식 프로그램 퀴즈쇼.md');
    // 기본 동작을 막아야 웹뷰가 그 주소로 이동하지 않는다
    expect(fireEvent.click(spaced)).toBe(false);
    fireEvent.click(screen.getByRole('link', { name: '표준' }));
    fireEvent.click(screen.getByRole('link', { name: '폴더' }));
    expect(onOpenPath.mock.calls).toEqual([
      ['docs/종무식 프로그램 퀴즈쇼.md'],
      ['a b.md'],
      ['docs/sub/c.txt'],
    ]);
    expect(client.openUrl).not.toHaveBeenCalled();
  });
  it('루트 밖·절대 경로·.git·스킴 링크는 열지 않는다', () => {
    const { props, rerender } = fixture('');
    rerender(
      <MarkdownPreview
        {...props}
        onOpenPath={vi.fn()}
        text={
          '[a](../../x.md) [b](/x.md) [c](../.git/config) [d](javascript:alert(1)) [e](file:///x.md) [f](../../a b.md)'
        }
      />,
    );
    expect(screen.queryAllByRole('link').filter((link) => link.hasAttribute('href'))).toEqual([]);
    expect(screen.getByText('a').title).toBe(S.markdown.localLink);
  });
  it('열기 함수가 렌더마다 새로 와도 본문을 다시 마운트하지 않고 마지막 함수를 부른다', () => {
    const { props, rerender } = fixture('');
    const text = '[문서](a.md)\n\n```mermaid\nflowchart LR\nA --> B\n```';
    const first = vi.fn();
    const second = vi.fn();
    rerender(<MarkdownPreview {...props} text={text} onOpenPath={first} />);
    const mermaid = screen.getByTestId('mermaid');
    const link = screen.getByRole('link', { name: '문서' });
    rerender(<MarkdownPreview {...props} text={text} onOpenPath={second} />);
    expect(screen.getByTestId('mermaid')).toBe(mermaid);
    expect(screen.getByRole('link', { name: '문서' })).toBe(link);
    fireEvent.click(link);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('docs/a.md');
  });
  it('제목·문단·목록·표·코드에 원문 줄 범위를 적는다', () => {
    const { container } = fixture(
      '# 제목\n\n문단\n둘째 줄\n\n- 항목\n\n| A |\n| - |\n| 1 |\n\n```text\n코드\n```',
    );
    const range = (selector: string) => {
      const element = container.querySelector<HTMLElement>(selector);
      return [element?.dataset.line, element?.dataset.endLine];
    };
    expect(range('h1')).toEqual(['1', '1']);
    expect(range('p')).toEqual(['3', '4']);
    expect(range('li')).toEqual(['6', '6']);
    expect(range('tbody tr')).toEqual(['10', '10']);
    expect(range('pre')).toEqual(['12', '14']);
  });
  it('revealLine 은 그 줄을 세로 가운데로 옮기고 저장된 자리 복원보다 앞선다', () => {
    const controls = { current: null as PreviewControls | null };
    const { props, rerender, container } = fixture('');
    const viewState = { ...props.viewState, scrollTop: 300 };
    rerender(
      <MarkdownPreview
        {...props}
        viewState={viewState}
        controls={controls}
        text={'# 첫 줄\n\n둘째 문단'}
      />,
    );
    const region = screen.getByRole('region', { name: S.markdown.preview });
    // jsdom 에는 배치가 없어 크기를 정해 준다: 본문 1000px, 보이는 높이 200px, 문단은 본문의 600px 자리
    Object.defineProperty(region, 'scrollHeight', { value: 1000 });
    Object.defineProperty(region, 'clientHeight', { value: 200 });
    const rect = (top: number, height: number) => () => ({ top, height }) as DOMRect;
    (region.firstElementChild as HTMLElement).getBoundingClientRect = rect(0, 1000);
    for (const [selector, top] of [
      ['h1', 0],
      ['p', 600],
    ] as const) {
      const element = container.querySelector(selector);
      if (!element) throw new Error(`missing ${selector}`);
      element.getBoundingClientRect = rect(top, 40);
    }
    act(() => controls.current?.revealLine(3));
    fireEvent.scroll(region);
    expect(region.scrollTop).toBe(500);
    expect(viewState.scrollTop).toBe(500);
  });
  it('keeps the saved scroll position through asynchronous layout until the user scrolls', () => {
    const { props, rerender } = fixture('# Position');
    const viewState = { ...props.viewState, scrollTop: 300 };
    rerender(<MarkdownPreview {...props} viewState={viewState} />);
    const region = screen.getByRole('region', { name: S.markdown.preview });
    expect(region.scrollTop).toBe(300);
    region.scrollTop = 20;
    fireEvent.scroll(region);
    expect(region.scrollTop).toBe(300);
    expect(viewState.scrollTop).toBe(300);
    fireEvent.wheel(region);
    region.scrollTop = 80;
    fireEvent.scroll(region);
    expect(viewState.scrollTop).toBe(80);
  });
  it('does not render truncated oversized documents', () => {
    const { rerender, props } = fixture(`# hidden\n${'x'.repeat(128 * 1024)}`);
    expect(screen.getByText(S.markdown.tooLarge)).toBeTruthy();
    expect(screen.queryByRole('heading')).toBeNull();
    rerender(<MarkdownPreview {...props} text={`# hidden\n${'\n'.repeat(5000)}`} />);
    expect(screen.queryByRole('heading')).toBeNull();
  });
  it('discards a late image response after switching context', async () => {
    let resolve!: (value: { kind: 'image'; mime: string; dataUrl: string; size: number }) => void;
    const client = {
      ...createNullClient(),
      fsReadImage: vi.fn(
        () =>
          new Promise<Parameters<typeof resolve>[0]>((done) => {
            resolve = done;
          }),
      ),
    };
    const props = {
      text: '![old](a.png)',
      source: { client, session: 1, path: 'one/readme.md' },
      viewState: { mode: 'preview' as const, ratio: 50, scrollTop: 0 },
      refreshKey: '0',
    };
    const { rerender } = render(<MarkdownPreview {...props} />);
    // 그림은 표지를 적은 뒤 읽는다 (읽기 요청이 나간 다음에 그 응답을 잡는다)
    await waitFor(() => expect(client.fsReadImage).toHaveBeenCalledTimes(1));
    const old = resolve;
    rerender(
      <MarkdownPreview {...props} source={{ ...props.source, session: 2 }} text="![new](b.png)" />,
    );
    await act(async () =>
      old({ kind: 'image', mime: 'image/png', dataUrl: 'data:image/png;base64,OLD', size: 3 }),
    );
    expect(screen.queryByAltText('old')).toBeNull();
    expect(document.querySelector('img[src$="OLD"]')).toBeNull();
  });
});

it('배율 변경은 본문과 Mermaid DOM을 보존하고 같은 읽기 위치를 유지한다', async () => {
  const { props, rerender, client } = fixture(
    '# Heading\n\n![image](../a.png)\n\n```mermaid\nflowchart LR\nA --> B\n```',
  );
  const image = await screen.findByAltText('image');
  const mermaid = screen.getByTestId('mermaid');
  const preview = screen.getByRole('region', { name: S.markdown.preview });
  fireEvent.wheel(preview);
  preview.scrollTop = 120;
  fireEvent.scroll(preview);
  rerender(<MarkdownPreview {...props} zoomPercent={150} />);
  expect(screen.getByTestId('mermaid')).toBe(mermaid);
  expect(screen.getByAltText('image')).toBe(image);
  expect(client.fsReadImage).toHaveBeenCalledTimes(1);
  expect((preview.firstElementChild as HTMLElement).style.zoom).toBe('1.5');
  expect(preview.scrollTop).toBe(180);
  rerender(<MarkdownPreview {...props} zoomPercent={100} />);
  expect(preview.scrollTop).toBe(120);
});

it('테마·포커스·새로고침이 바뀌어도 Mermaid 블록을 다시 마운트하지 않고 테마만 넘긴다', async () => {
  const { props, rerender } = fixture('```mermaid\nflowchart LR\nA --> B\n```');
  const mermaid = screen.getByTestId('mermaid');
  expect(mermaid.dataset.theme).toBe('light');
  try {
    document.documentElement.dataset.theme = 'dark';
    await waitFor(() => expect(screen.getByTestId('mermaid').dataset.theme).toBe('dark'));
    expect(screen.getByTestId('mermaid')).toBe(mermaid);
  } finally {
    delete document.documentElement.dataset.theme;
  }
  await waitFor(() => expect(screen.getByTestId('mermaid').dataset.theme).toBe('light'));
  fireEvent(window, new Event('focus'));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(screen.getByTestId('mermaid')).toBe(mermaid);
  rerender(<MarkdownPreview {...props} refreshKey="1" />);
  expect(screen.getByTestId('mermaid')).toBe(mermaid);
});

it('본문에 배율을 CSS 변수로도 적는다 (다이어그램 폭이 배율을 따른다)', () => {
  const { props, rerender } = fixture('# Heading');
  const body = screen.getByRole('region', { name: S.markdown.preview })
    .firstElementChild as HTMLElement;
  expect(body.style.getPropertyValue('--preview-zoom')).toBe('1');
  rerender(<MarkdownPreview {...props} zoomPercent={175} />);
  expect(body.style.zoom).toBe('1.75');
  expect(body.style.getPropertyValue('--preview-zoom')).toBe('1.75');
});

it('본문 밖 포털의 휠·누르기·키는 저장된 자리 복원을 그만두게 하지 않는다', () => {
  const { props, rerender } = fixture('');
  const viewState = { ...props.viewState, scrollTop: 300 };
  rerender(
    <MarkdownPreview {...props} viewState={viewState} text={'```mermaid\nflowchart LR\n```'} />,
  );
  const region = screen.getByRole('region', { name: S.markdown.preview });
  const portal = screen.getByTestId('portal');
  expect(region.contains(portal)).toBe(false);
  fireEvent.wheel(portal);
  fireEvent.pointerDown(portal);
  fireEvent.keyDown(portal, { key: 'ArrowDown' });
  region.scrollTop = 20;
  fireEvent.scroll(region);
  expect(region.scrollTop).toBe(300);
  fireEvent.keyDown(screen.getByTestId('mermaid'), { key: 'ArrowDown' });
  region.scrollTop = 80;
  fireEvent.scroll(region);
  expect(viewState.scrollTop).toBe(80);
});
