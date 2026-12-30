import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MermaidBlock } from '../features/workspace/markdown/MermaidBlock';
import { renderMermaid } from '../features/workspace/markdown/mermaid-renderer';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

vi.mock('../features/workspace/markdown/mermaid-renderer', () => ({ renderMermaid: vi.fn() }));
beforeEach(installDialogStub);
afterEach(() => {
  cleanup();
  removeDialogStub();
  vi.resetAllMocks();
});

/** 크게 보기 단추 */
const openButton = () => screen.getByRole('button', { name: S.markdown.openDiagram });

/** 열린 크게 보기 화면의 그림 주소 (닫혔으면 null) */
const viewing = () => document.querySelector('dialog[open] img')?.getAttribute('src') ?? null;

it('원문을 펼치지 않아도 Mermaid 코드를 복사하고 렌더링 실패 시에도 새 원문을 복사한다', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  try {
    const source = 'flowchart LR\n  A --> B';
    vi.mocked(renderMermaid).mockResolvedValueOnce('data:image/svg+xml,chart');
    const view = render(<MermaidBlock source={source} theme="light" />);
    await screen.findByRole('img');
    expect(view.container.querySelector('details')?.open).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: S.markdown.copyCode }));
    await screen.findByRole('button', { name: S.markdown.codeCopied });
    expect(writeText).toHaveBeenLastCalledWith(source);
    expect(viewing()).toBeNull();
    vi.mocked(renderMermaid).mockRejectedValueOnce(new Error('invalid diagram'));
    view.rerender(<MermaidBlock source="broken" theme="light" />);
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: S.markdown.copyCode }));
    await screen.findByRole('button', { name: S.markdown.codeCopied });
    expect(writeText).toHaveBeenLastCalledWith('broken');
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it('discards stale source and theme renders and displays only an image', async () => {
  const finish: Array<(value: string) => void> = [];
  vi.mocked(renderMermaid).mockImplementation(() => new Promise((resolve) => finish.push(resolve)));
  const view = render(<MermaidBlock source="old" theme="light" />);
  view.rerender(<MermaidBlock source="new" theme="light" />);
  await act(async () => finish[1]?.('data:image/svg+xml,new'));
  expect(screen.getByRole('img').getAttribute('src')).toBe('data:image/svg+xml,new');
  await act(async () => finish[0]?.('data:image/svg+xml,old'));
  expect(screen.getByRole('img').getAttribute('src')).toBe('data:image/svg+xml,new');
  view.rerender(<MermaidBlock source="new" theme="dark" />);
  expect(screen.queryByRole('img')).toBeNull();
  await act(async () => finish[2]?.('data:image/svg+xml,dark'));
  expect(screen.getByRole('img').getAttribute('src')).toBe('data:image/svg+xml,dark');
  expect(view.container.querySelector('svg')).toBeNull();
  expect(view.container.querySelector('code')?.textContent).toBe('new');
});

it('retains source on failure and recovers when source changes', async () => {
  vi.mocked(renderMermaid).mockRejectedValueOnce(new Error('invalid diagram'));
  const view = render(<MermaidBlock source="broken" theme="light" />);
  expect((await screen.findByRole('alert')).textContent).toContain('invalid diagram');
  expect(view.container.querySelector('details')?.open).toBe(true);
  expect(view.container.querySelector('code')?.textContent).toBe('broken');
  vi.mocked(renderMermaid).mockResolvedValueOnce('data:image/svg+xml,fixed');
  view.rerender(<MermaidBlock source="fixed" theme="light" />);
  await screen.findByRole('img');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('차트 폭은 배율을 곱한 상자 폭까지이고, 스크롤 상자에는 이미지만 있으며 원문 줄은 바깥 블록에 적는다', async () => {
  vi.mocked(renderMermaid).mockResolvedValue('data:image/svg+xml,chart');
  const view = render(
    <MermaidBlock source="chart" theme="light" lines={{ 'data-line': 3, 'data-end-line': 5 }} />,
  );
  const image = await screen.findByRole('img');
  expect([...(image.parentElement?.children ?? [])]).toEqual([image]);
  const block = view.container.firstElementChild as HTMLElement;
  expect([block.dataset.line, block.dataset.endLine]).toEqual(['3', '5']);
  expect(image.closest('[data-line]')).toBe(block);
  // jsdom 에는 CSS Modules 가 적용되지 않아 규칙을 원문에서 확인한다 (실제 폭은 WebKit 에서 잰다)
  const css = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      '../features/workspace/markdown/MermaidBlock.module.css',
    ),
    'utf8',
  );
  const rule = /\.block \.scroll img \{([^}]*)\}/.exec(css)?.[1] ?? '';
  expect(rule).toMatch(/max-width:\s*calc\(100% \* var\(--preview-zoom, 1\)\);/);
  expect(/\.scroll \{([^}]*)\}/.exec(css)?.[1]).toMatch(/overflow-x:\s*auto;/);
});

it('크게 보기는 그리는 중에는 열리지 않고, 단추·더블클릭으로 열려 닫으면 단추로 포커스를 돌린다', async () => {
  let finish!: (url: string) => void;
  vi.mocked(renderMermaid).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<MermaidBlock source="chart" theme="light" />);
  expect(openButton().getAttribute('aria-disabled')).toBe('true');
  fireEvent.click(openButton());
  expect(viewing()).toBeNull();
  await act(async () => finish('data:image/svg+xml,chart'));
  expect(openButton().hasAttribute('aria-disabled')).toBe(false);
  fireEvent.click(openButton());
  expect(viewing()).toBe('data:image/svg+xml,chart');
  expect(document.querySelector('svg')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: S.markdown.viewerClose }));
  await tick();
  expect(viewing()).toBeNull();
  expect(document.activeElement).toBe(openButton());
  // 더블클릭은 단추 밖에서 열지만 포커스는 단추로 돌아간다
  openButton().blur();
  fireEvent.doubleClick(screen.getByRole('img'));
  expect(viewing()).toBe('data:image/svg+xml,chart');
  fireEvent.click(screen.getByRole('button', { name: S.markdown.viewerClose }));
  await tick();
  expect(document.activeElement).toBe(openButton());
});

it('열린 채 다시 그리는 동안 앞 그림을 보이고, 그리지 못하거나 블록이 사라지면 닫힌다', async () => {
  const finish: { done: (url: string) => void; fail: (error: Error) => void }[] = [];
  vi.mocked(renderMermaid).mockImplementation(
    () => new Promise((done, fail) => finish.push({ done, fail })),
  );
  const view = render(<MermaidBlock source="one" theme="light" />);
  await act(async () => finish[0]?.done('data:image/svg+xml,light'));
  fireEvent.click(openButton());
  view.rerender(<MermaidBlock source="one" theme="dark" />);
  expect(viewing()).toBe('data:image/svg+xml,light');
  const dialog = document.querySelector('dialog[open]');
  await act(async () => finish[1]?.done('data:image/svg+xml,dark'));
  expect(viewing()).toBe('data:image/svg+xml,dark');
  expect(document.querySelector('dialog[open]')).toBe(dialog);
  view.rerender(<MermaidBlock source="broken" theme="dark" />);
  await act(async () => finish[2]?.fail(new Error('invalid')));
  expect(viewing()).toBeNull();
  // 오류인 동안에는 단추가 없고, 고쳐도 저절로 다시 열리지 않는다
  expect(screen.queryByRole('button', { name: S.markdown.openDiagram })).toBeNull();
  view.rerender(<MermaidBlock source="fixed" theme="dark" />);
  await act(async () => finish[3]?.done('data:image/svg+xml,fixed'));
  expect(viewing()).toBeNull();
  fireEvent.click(openButton());
  expect(viewing()).toBe('data:image/svg+xml,fixed');
  view.unmount();
  expect(viewing()).toBeNull();
});
