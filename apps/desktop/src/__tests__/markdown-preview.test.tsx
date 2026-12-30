import { createNullClient } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

it('마지막 줄 아래 여백은 미리보기 높이와 배율을 따르고 설정을 끄면 사라진다', () => {
  const { props, rerender } = fixture('마지막 문단');
  const region = screen.getByRole('region', { name: S.markdown.preview });
  Object.defineProperty(region, 'clientHeight', { value: 500 });
  region.style.lineHeight = '24px';
  region.style.paddingTop = '20px';
  rerender(<MarkdownPreview {...props} scrollPastEnd />);
  expect(region.style.paddingBottom).toBe('456px');
  rerender(<MarkdownPreview {...props} scrollPastEnd zoomPercent={150} />);
  expect(region.style.paddingBottom).toBe('444px');
  rerender(<MarkdownPreview {...props} scrollPastEnd={false} />);
  expect(region.style.paddingBottom).toBe('');
});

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
  it('각 블록의 코드만 들여쓰기와 줄바꿈을 보존해 복사한다', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const sql = 'SELECT 1\n  FROM t;  ';
      const sh = 'echo "$HOME"\n\n  pwd';
      const { container } = fixture(
        [
          '~~~sql',
          sql,
          '~~~',
          '',
          '~~~sh',
          sh,
          '~~~',
          '',
          '~~~',
          'plain',
          '~~~',
          '',
          '`inline`',
          '',
          '~~~mermaid',
          'graph LR',
          '~~~',
        ].join('\n'),
      );
      await waitFor(() => expect(container.querySelector('.tok-keyword')).toBeTruthy());
      const buttons = screen.getAllByRole('button', { name: S.markdown.copyCode });
      expect(buttons).toHaveLength(3);
      for (const [index, button] of buttons.entries()) {
        fireEvent.click(button);
        expect(writeText).toHaveBeenLastCalledWith([sql, sh, 'plain'][index]);
        await waitFor(() => expect(button.getAttribute('aria-label')).toBe(S.markdown.codeCopied));
      }
    } finally {
      if (previous) Object.defineProperty(navigator, 'clipboard', previous);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });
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

/** CSS Custom Highlight API 흉내: 이름마다 범위 집합 (jsdom 에는 없다) */
class FakeHighlight extends Set<AbstractRange> {
  priority = 0;
}
const bar = () => document.querySelector(`search[aria-label="${S.markdown.findBar}"]`);
const input = () => screen.getByRole('textbox', { name: S.diff.findQuery }) as HTMLInputElement;
const count = () => bar()?.querySelector('[aria-hidden]')?.textContent;
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });
const region = () => screen.getByRole('region', { name: S.markdown.preview });

describe('미리보기에서 찾기', () => {
  let registry = new Map<string, FakeHighlight>();
  /** 일치가 든 문단·제목의 화면 위치 (jsdom 에는 배치가 없다) */
  let tops = new WeakMap<Element, number>();
  beforeEach(() => {
    registry = new Map();
    tops = new WeakMap();
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', { highlights: registry });
    Range.prototype.getBoundingClientRect = function (this: Range) {
      const block = this.startContainer.parentElement?.closest('p, h1, pre');
      const top = (block && tops.get(block)) ?? 0;
      return { top, bottom: top + 20, left: 0, right: 10, width: 10, height: 20 } as DOMRect;
    };
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.getSelection()?.removeAllRanges();
    Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect');
  });

  /** 미리보기를 그리고 찾기 줄을 연다 */
  function open(text: string, extra: Partial<ComponentProps<typeof MarkdownPreview>> = {}) {
    const controls = { current: null as PreviewControls | null };
    const { props, rerender, container } = fixture('');
    const show = (more: Partial<ComponentProps<typeof MarkdownPreview>> = {}) =>
      rerender(<MarkdownPreview {...props} {...extra} text={text} {...more} controls={controls} />);
    show();
    act(() => controls.current?.openFind());
    return { props, show, container, controls };
  }
  /** 본문 1000px, 보이는 높이 200px, 문단은 100·500·900px 자리 */
  function layout(container: HTMLElement) {
    Object.defineProperty(region(), 'scrollHeight', { value: 1000 });
    Object.defineProperty(region(), 'clientHeight', { value: 200 });
    (region().firstElementChild as HTMLElement).getBoundingClientRect = () =>
      ({ top: 0, height: 1000 }) as DOMRect;
    [...container.querySelectorAll('p')].forEach((element, i) => {
      tops.set(element, 100 + i * 400);
    });
  }
  const three = 'foo 하나\n\nfoo 둘\n\nfoo 셋';

  it('찾기 줄을 열면 칸에 포커스가 가고, 입력하는 동안에는 개수와 강조만 바뀐다', () => {
    const { container } = open(three);
    layout(container);
    expect(bar()).not.toBeNull();
    expect(document.activeElement).toBe(input());
    type('foo');
    expect(count()).toBe('0 / 3');
    expect(registry.get('mgit-find')?.size).toBe(3);
    expect(registry.has('mgit-find-current')).toBe(false);
    expect(region().scrollTop).toBe(0);
    type('없는 글');
    expect(count()).toBe(S.diff.findNone);
    expect(registry.size).toBe(0);
  });
  it('인라인 요소에 걸친 글자도 찾고 대소문자는 단추로 가린다', () => {
    open('Foo **bar** foo');
    type('foo bar');
    expect(count()).toBe('0 / 1');
    type('foo');
    expect(count()).toBe('0 / 2');
    expect(screen.queryByRole('button', { name: S.find.regex })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: S.find.matchCase }));
    expect(count()).toBe('0 / 1');
  });
  it('Enter·⌘G·F3 은 다음, ⇧ 는 이전 일치를 가운데로 옮기고 끝에서 돌아온다', () => {
    const { container } = open(three);
    layout(container);
    type('foo');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(count()).toBe('1 / 3');
    expect(registry.get('mgit-find-current')?.size).toBe(1);
    // 일치의 가운데(110) 가 보이는 높이(200)의 가운데에 온다
    expect(region().scrollTop).toBe(10);
    expect(fireEvent.keyDown(region(), { key: 'g', ctrlKey: true })).toBe(false);
    expect(count()).toBe('2 / 3');
    expect(region().scrollTop).toBe(410);
    fireEvent.keyDown(region(), { key: 'F3' });
    expect(count()).toBe('3 / 3');
    expect(region().scrollTop).toBe(810);
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(count()).toBe('1 / 3');
    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true });
    expect(count()).toBe('3 / 3');
    fireEvent.keyDown(region(), { key: 'g', ctrlKey: true, shiftKey: true });
    expect(count()).toBe('2 / 3');
    expect(registry.get('mgit-find')?.size).toBe(3);
  });
  it('현재 항목이 없으면 지금 보이는 곳에서 이어 간다', () => {
    const { container } = open(three);
    layout(container);
    fireEvent.wheel(region());
    region().scrollTop = 400;
    type('foo');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(count()).toBe('2 / 3');
    // 검색어가 바뀌면 현재 항목이 없어지고, 이전은 보이는 곳 바로 위의 일치다
    type('FOO');
    expect(count()).toBe('0 / 3');
    region().scrollTop = 400;
    fireEvent.keyDown(input(), { key: 'Enter', shiftKey: true });
    expect(count()).toBe('1 / 3');
  });
  it('Esc 는 찾기 줄을 닫고 강조를 지우며 포커스를 본문으로 돌린다', () => {
    open(three);
    type('foo');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(fireEvent.keyDown(input(), { key: 'Escape' })).toBe(false);
    expect(bar()).toBeNull();
    expect(registry.size).toBe(0);
    expect(document.activeElement).toBe(region());
    // 닫힌 뒤의 Esc 는 이 칸 것이 아니다 (탭 닫기 등 앱의 몫)
    expect(fireEvent.keyDown(region(), { key: 'Escape' })).toBe(true);
  });
  it('닫은 뒤의 ⌘G 는 찾기 줄을 다시 열고 그 글자로 옮긴다', () => {
    const { container } = open(three);
    layout(container);
    type('foo');
    fireEvent.keyDown(input(), { key: 'Escape' });
    fireEvent.keyDown(region(), { key: 'g', ctrlKey: true });
    expect(bar()).not.toBeNull();
    expect(input().value).toBe('foo');
    expect(count()).toBe('1 / 3');
  });
  it('본문에서 한 줄로 고른 글자를 검색어로 삼는다', () => {
    const { controls, container } = open('foo **bar** foo');
    fireEvent.keyDown(input(), { key: 'Escape' });
    const range = document.createRange();
    range.selectNodeContents(container.querySelector('strong') as HTMLElement);
    // 선택은 범위 하나만 갖는다 — 남은 것을 비우고 넣는다
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    expect(window.getSelection()?.toString()).toBe('bar');
    act(() => controls.current?.openFind());
    expect(input().value).toBe('bar');
    expect(count()).toBe('0 / 1');
  });
  it('본문이 바뀌면 다시 찾고, 같은 자리의 현재 항목은 지킨다', async () => {
    const { show, container } = open('foo 하나\n\nfoo 둘');
    layout(container);
    type('foo');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(count()).toBe('1 / 2');
    show({ text: three });
    await waitFor(() => expect(count()).toBe('1 / 3'));
    expect(registry.get('mgit-find')?.size).toBe(3);
    expect(registry.get('mgit-find-current')?.size).toBe(1);
    show({ text: '바뀐 글\n\nfoo 둘' });
    await waitFor(() => expect(count()).toBe('0 / 1'));
    expect(registry.has('mgit-find-current')).toBe(false);
  });
  it('펼친 원문만 찾는다 (여닫으면 다시 찾는다)', async () => {
    open(three);
    type('foo');
    const details = document.createElement('details');
    details.innerHTML = '<summary>원문</summary><pre><code>foo</code></pre>';
    region().firstElementChild?.append(details);
    await waitFor(() => expect(registry.get('mgit-find')?.size).toBe(3));
    expect(count()).toBe('0 / 3');
    details.setAttribute('open', '');
    await waitFor(() => expect(count()).toBe('0 / 4'));
    details.removeAttribute('open');
    await waitFor(() => expect(count()).toBe('0 / 3'));
  });
  it('문서가 바뀌면 찾기 줄을 닫는다', () => {
    const { show, props } = open(three);
    type('foo');
    show({ viewState: { ...props.viewState } });
    expect(bar()).toBeNull();
    expect(registry.size).toBe(0);
  });
  it('미리보기가 사라지면 강조를 지운다', () => {
    open(three);
    type('foo');
    expect(registry.get('mgit-find')?.size).toBe(3);
    cleanup();
    expect(registry.size).toBe(0);
  });
  it('큰 문서는 본문이 없어 찾기 줄을 열지 않는다', () => {
    open(`# 큰 문서\n${'x'.repeat(128 * 1024)}`);
    expect(bar()).toBeNull();
    expect(fireEvent.keyDown(region(), { key: 'g', ctrlKey: true })).toBe(true);
    expect(bar()).toBeNull();
  });
  it('포털로 뜬 대화상자의 키는 찾기 줄을 움직이지 않는다', () => {
    const { container } = open(`${three}\n\n\`\`\`mermaid\ngraph\n\`\`\``);
    layout(container);
    type('foo');
    const portal = screen.getByTestId('portal');
    expect(fireEvent.keyDown(portal, { key: 'Escape' })).toBe(true);
    expect(fireEvent.keyDown(portal, { key: 'g', ctrlKey: true })).toBe(true);
    expect(bar()).not.toBeNull();
    expect(count()).toBe('0 / 3');
  });
  it('한글 조합 중의 Enter·Esc 는 옮기거나 닫지 않는다', () => {
    open(three);
    type('foo');
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
    expect(count()).toBe('0 / 3');
    fireEvent.keyDown(input(), { key: 'Escape', isComposing: true });
    expect(bar()).not.toBeNull();
  });
});

describe('미리보기 우클릭 메뉴', () => {
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    vi.restoreAllMocks();
  });
  const text = '# 제목\n\n첫 문단\n\n둘째 문단 [링크](https://a.test)';
  /** 이동 함수를 준 미리보기 */
  function menu(source = text) {
    const onRevealSource = vi.fn();
    const { props, rerender } = fixture('');
    rerender(<MarkdownPreview {...props} text={source} onRevealSource={onRevealSource} />);
    return onRevealSource;
  }
  const item = () => screen.queryByRole('menuitem', { name: S.markdown.revealSource });

  it('누른 자리의 원문 줄로 편집기를 옮기는 항목을 낸다 (링크 위에서도)', () => {
    const onRevealSource = menu();
    fireEvent.contextMenu(screen.getByText('첫 문단'));
    fireEvent.click(item() as HTMLElement);
    expect(onRevealSource).toHaveBeenCalledWith(3);
    fireEvent.contextMenu(screen.getByRole('link', { name: '링크' }));
    fireEvent.click(item() as HTMLElement);
    expect(onRevealSource).toHaveBeenLastCalledWith(5);
    fireEvent.contextMenu(screen.getByRole('heading', { name: '제목' }));
    fireEvent.click(item() as HTMLElement);
    expect(onRevealSource).toHaveBeenLastCalledWith(1);
  });
  it('이동 함수가 없으면 항목이 없고 기본 메뉴도 막는다', () => {
    fixture(text);
    expect(fireEvent.contextMenu(screen.getByText('첫 문단'))).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });
  it('고른 글자가 있으면 복사를 함께 낸다', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    menu();
    const paragraph = screen.getByText('첫 문단');
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.addRange(range);
    fireEvent.contextMenu(paragraph);
    expect(item()).not.toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: S.textContext.copy }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('첫 문단'));
  });
  it('큰 문서의 안내 문구에는 이동 항목이 없다', () => {
    menu(`# 큰 문서\n${'x'.repeat(128 * 1024)}`);
    expect(fireEvent.contextMenu(screen.getByText(S.markdown.tooLarge))).toBe(false);
    expect(item()).toBeNull();
  });
  it('찾기 줄의 입력칸은 이 메뉴의 영역이 아니다', () => {
    const controls = { current: null as PreviewControls | null };
    const { props, rerender } = fixture('');
    rerender(
      <MarkdownPreview {...props} text={text} onRevealSource={vi.fn()} controls={controls} />,
    );
    act(() => controls.current?.openFind());
    expect(input().closest('[data-context-area]')).toBeNull();
    expect(region().closest('[data-context-area]')).not.toBeNull();
  });
});
