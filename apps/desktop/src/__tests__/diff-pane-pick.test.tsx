// 줄 고르기 모드의 diff 칸: 보기 설정 대신 줄바꿈만 두고, 찾기(⌘F)·다음/이전 변경(F7)은 일반 diff 와 같다. 실제 모델이 만든 행으로 본다
import type { DiffPick, DiffPickSide } from '@mgit/diff-view';
import type { ConflictBlock, ConflictDoc } from '@mgit/ipc';
import { conflictBlocks } from '@mgit/merge-editor';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { executeCommand } from '../command-registry';
import {
  alignBlock,
  buildPickModel,
  buildPickView,
  NO_EDITS,
  refId,
  selectedKeys,
} from '../features/conflict/line-pick';
import { DiffPaneView, type DiffPaneViewProps } from '../features/diff/DiffPaneView';
import { DEFAULT_DIFF_OPTIONS } from '../store/session-store';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get: () => 600,
  });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get: () => 800,
  });
});
afterEach(cleanup);

const side = (label: string): DiffPickSide => ({
  label,
  count: '',
  state: 'all',
  toggleLabel: `${label} 모두`,
  scrollLabel: `${label} 가로`,
  onToggle: vi.fn(),
});

/** 공통 줄 사이에 변경이 둘인 블록을 줄 고르기로 그린다 */
function mount(partial: Partial<DiffPaneViewProps> = {}, ours = ['a', 'o1', 'b', 'o2']) {
  const doc = {
    blocks: [
      { kind: 'clean', lines: ['머리'] },
      {
        kind: 'conflict',
        ours,
        theirs: ['a', 't1', 'b', 't2'],
        base: ['a', 'b'],
        labels: ['', '', ''],
      },
    ] as ConflictBlock[],
    eol: 'lf',
    trailingNewline: true,
  } as ConflictDoc;
  const block = conflictBlocks(doc)[0];
  if (!block) throw new Error('블록이 없다');
  const model = buildPickModel(alignBlock(block), true);
  const view = buildPickView(doc, 0, model, 'a.ts');
  const onToggle = vi.fn();
  const pick: DiffPick = {
    rows: view.rows,
    common: view.common,
    selected: selectedKeys(model, NO_EDITS),
    onToggle: (ref, e) => onToggle(refId(model, ref), e.shiftKey),
    lineLabel: (ref) => refId(model, ref) ?? '공통 줄',
    hunks: model.changes.map((change) => ({
      title: `변경 ${change.index + 1}`,
      count: '',
      actions: [],
    })),
    onHunkAction: vi.fn(),
    sides: { left: side('왼쪽'), right: side('오른쪽') },
  };
  const onOptionsChange = vi.fn();
  render(
    <DiffPaneView
      path="a.ts"
      areaLabel="충돌 블록"
      diff={view.diff}
      document={view.document}
      loading={false}
      error={null}
      mode="unified"
      onModeChange={vi.fn()}
      options={{ ...DEFAULT_DIFF_OPTIONS }}
      onOptionsChange={onOptionsChange}
      onLoadFull={vi.fn()}
      pick={pick}
      {...partial}
    />,
  );
  return { onOptionsChange, onToggle };
}
const body = () => screen.getByTestId('diff-scroller');
const button = (name: string) => screen.queryByRole('button', { name });
const position = () =>
  button(S.diff.nextChange)?.parentElement?.querySelector('[aria-live]')?.textContent;

describe('줄 고르기의 diff 칸', () => {
  it('머리·보기 모드·전체/문맥·공백 무시·보기 옵션을 두지 않고 배율·찾기·줄바꿈·변경 이동은 둔다', () => {
    mount();
    expect(screen.queryByText('충돌 블록')).toBeNull();
    expect(screen.queryByTitle('a.ts')).toBeNull();
    for (const name of [
      S.diff.split,
      S.diff.unified,
      S.diff.fullFile,
      S.diff.contextOnly,
      S.diff.viewOptions,
    ])
      expect(button(name), name).toBeNull();
    expect(screen.queryByLabelText(S.diff.ignoreWhitespace)).toBeNull();
    for (const name of [S.diff.find, S.diff.wrap, S.diff.previousChange, S.diff.nextChange])
      expect(button(name), name).not.toBeNull();
    // 고르는 행이 그려진다
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'o1' }).checked).toBe(true);
    expect(screen.getByRole('checkbox', { name: '왼쪽 모두' })).toBeTruthy();
  });

  it('줄바꿈 단추는 지금 상태를 보이고 바꾼 값을 알린다', () => {
    const { onOptionsChange } = mount();
    expect(button(S.diff.wrap)?.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button(S.diff.wrap) as HTMLElement);
    expect(onOptionsChange).toHaveBeenCalledExactlyOnceWith({ wrap: true });
    cleanup();
    const on = mount({ options: { ...DEFAULT_DIFF_OPTIONS, wrap: true } });
    expect(button(S.diff.wrap)?.getAttribute('aria-pressed')).toBe('true');
    expect(body().dataset.wrap).toBe('true');
    fireEvent.click(button(S.diff.wrap) as HTMLElement);
    expect(on.onOptionsChange).toHaveBeenCalledExactlyOnceWith({ wrap: false });
  });

  it('체크는 모델의 줄을 가리킨다', () => {
    const { onToggle } = mount();
    fireEvent.click(screen.getByRole('checkbox', { name: 't3' }), { shiftKey: true });
    expect(onToggle).toHaveBeenCalledExactlyOnceWith('t3', true);
  });

  it('⌘F 로 찾기 줄을 열고, 저장된 "변경 주변" 설정과 상관없이 없다고만 알린다', () => {
    mount({ options: { ...DEFAULT_DIFF_OPTIONS, fullFile: false } });
    fireEvent.keyDown(body(), { key: 'f', ctrlKey: true });
    const input = screen.getByRole('textbox', { name: S.diff.findQuery });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: 'o2' } });
    expect(body().querySelectorAll('[data-find]').length).toBeGreaterThan(0);
    fireEvent.change(input, { target: { value: '없는 글자' } });
    expect(screen.queryByText(S.diff.findNoneInContext)).toBeNull();
    expect(screen.getByText(S.diff.findNone)).toBeTruthy();
  });

  it('다음/이전 변경(F7)이 변경 사이를 옮긴다', () => {
    mount();
    expect(position()).toBe('1 / 2');
    body().focus();
    act(() => {
      executeCommand('diff.nextHunk', body());
    });
    expect(position()).toBe('2 / 2');
    act(() => {
      executeCommand('diff.previousHunk', body());
    });
    expect(position()).toBe('1 / 2');
  });

  it('양쪽이 같아 변경이 없어도, 저장된 공백 무시 설정의 안내를 보이지 않는다', () => {
    mount({ options: { ...DEFAULT_DIFF_OPTIONS, ignoreWhitespace: true } }, ['a', 't1', 'b', 't2']);
    expect(position()).toBe('0 / 0');
    expect(screen.queryByText(S.diff.noWhitespaceChanges)).toBeNull();
    expect(screen.getAllByRole('img', { name: '공통 줄' })).toHaveLength(8);
  });
});
