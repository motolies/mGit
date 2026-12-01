// 복사 화살표 모드(`copy`): 변경 단위마다 가운데 화살표만 두고(체크·stage 단추 없음) 블록/줄 고르기를 쓴다. 키보드는 ⌥→ 로 현재
// 변경을 복사한다
import type { DiffDocument, FileDiff } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type DiffCopy, type DiffNavigation, DiffView, type DiffViewProps } from '../DiffView';
import type { DiffPick } from '../pick';
import { flush, installLayoutStub, scroller } from './diff-layout-stub';

installLayoutStub();

const LABELS = { block: '이 변경 복사', line: '이 줄 복사' };

/** 문맥 하나를 사이에 둔 두 묶음: 2↔2 짝과 짝 없는 왼쪽 줄, 오른쪽에만 있는 줄 */
function diffOf(over: Partial<FileDiff> = {}): FileDiff {
  const line = (
    kind: 'context' | 'del' | 'add',
    no: [number | null, number | null],
    text: string,
  ) => ({
    kind,
    text,
    oldNo: no[0],
    newNo: no[1],
    noNewline: false,
  });
  return {
    oldPath: 'a.txt',
    newPath: 'a.txt',
    change: { kind: 'modified' },
    binary: null,
    truncated: false,
    totalLines: 7,
    nonUtf8: false,
    hunks: [
      {
        oldStart: 1,
        oldLines: 4,
        newStart: 1,
        newLines: 4,
        section: '',
        lines: [
          line('context', [1, 1], 'h'),
          line('del', [2, null], 'a1'),
          line('del', [3, null], 'a2'),
          line('add', [null, 2], 'b1'),
          line('context', [4, 3], 'm'),
          line('add', [null, 4], 'c1'),
        ],
      },
    ],
    ...over,
  };
}

const copyOf = (over: Partial<DiffCopy> = {}): DiffCopy => ({
  labels: LABELS,
  onCopy: vi.fn(async () => true),
  ...over,
});

async function open(copy: DiffCopy | undefined, over: Partial<DiffViewProps> = {}) {
  const ui = (more: Partial<DiffViewProps> = {}) => (
    <DiffView
      diff={diffOf()}
      path="a.txt"
      mode="split"
      fullFile={false}
      initialHeight={600}
      copy={copy}
      {...over}
      {...more}
    />
  );
  const view = render(ui());
  await flush();
  return { show: (more: Partial<DiffViewProps>) => view.rerender(ui(more)) };
}
const arrows = (name: string) => screen.queryAllByRole<HTMLButtonElement>('button', { name });
const rowOf = (el: Element) => Number(el.closest<HTMLElement>('[data-index]')?.dataset.index);
const byLine = () =>
  fireEvent.change(screen.getByRole('combobox', { name: S.diff.selectionUnit }), {
    target: { value: 'line' },
  });

describe('복사 화살표', () => {
  it('블록마다 첫 행 가운데(오른쪽 칸)에 화살표 하나만 두고 체크와 stage 단추는 없다', async () => {
    const copy = copyOf();
    await open(copy);
    const found = arrows(LABELS.block);
    expect(found.map(rowOf)).toEqual([2, 5]);
    for (const el of found) {
      expect(el.closest('[data-scroll-side]')?.getAttribute('data-scroll-side')).toBe('right');
      expect(el.title).toBe(LABELS.block);
      // 화살표는 포커스 순서에 없다
      expect(el.tabIndex).toBe(-1);
    }
    expect(scroller().querySelector('input')).toBeNull();
    for (const text of [
      S.diff.stageSelectedChanges,
      S.diff.discardSelectedChanges,
      S.diff.clearSelection,
      S.diff.selectHunk,
    ])
      expect(screen.queryByText(text)).toBeNull();
    fireEvent.click(found[0] as HTMLElement);
    await flush();
    expect(copy.onCopy).toHaveBeenCalledExactlyOnceWith({ hunk: 0, lines: [1, 2, 3] });
    fireEvent.click(arrows(LABELS.block)[1] as HTMLElement);
    await flush();
    expect(copy.onCopy).toHaveBeenLastCalledWith({ hunk: 0, lines: [5] });
  });

  it('줄 단위를 고르면 줄마다 두고 그 줄(짝)만 복사한다', async () => {
    const copy = copyOf();
    await open(copy);
    byLine();
    const found = arrows(LABELS.line);
    expect(found.map(rowOf)).toEqual([2, 3, 5]);
    fireEvent.click(found[0] as HTMLElement);
    await flush();
    expect(copy.onCopy).toHaveBeenLastCalledWith({ hunk: 0, lines: [1, 3] });
    fireEvent.click(arrows(LABELS.line)[1] as HTMLElement);
    await flush();
    expect(copy.onCopy).toHaveBeenLastCalledWith({ hunk: 0, lines: [2] });
  });

  it('한 줄 보기에서도 변경마다 하나다', async () => {
    const copy = copyOf();
    await open(copy, { mode: 'unified' });
    expect(arrows(LABELS.block)).toHaveLength(2);
    expect(scroller().querySelector('input')).toBeNull();
    byLine();
    // 짝은 첫 줄에만
    expect(arrows(LABELS.line)).toHaveLength(3);
  });

  it('복사하는 동안과 읽는 중에는 누를 수 없다', async () => {
    let finish: (value: boolean) => void = () => {};
    const copy = copyOf({
      onCopy: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            finish = resolve;
          }),
      ),
    });
    const view = await open(copy);
    fireEvent.click(arrows(LABELS.block)[0] as HTMLElement);
    expect(arrows(LABELS.block).every((el) => el.disabled)).toBe(true);
    await act(async () => finish(true));
    expect(arrows(LABELS.block).some((el) => el.disabled)).toBe(false);
    view.show({ loading: true });
    expect(arrows(LABELS.block).every((el) => el.disabled)).toBe(true);
  });

  it('비 UTF-8·잘린 diff 에는 켜지 않는다', async () => {
    const view = await open(copyOf(), { diff: diffOf({ nonUtf8: true }) });
    expect(arrows(LABELS.block)).toHaveLength(0);
    view.show({ diff: diffOf({ truncated: true }) });
    expect(arrows(LABELS.block)).toHaveLength(0);
    expect(screen.queryByRole('combobox', { name: S.diff.selectionUnit })).toBeNull();
    view.show({ diff: diffOf() });
    expect(arrows(LABELS.block)).toHaveLength(2);
  });

  it('actions 보다 앞선다', async () => {
    const actions = {
      verb: 'stage' as const,
      onApplyHunk: async () => true,
      onApplyLines: async () => true,
      onDiscardLines: async () => true,
    };
    const view = await open(copyOf(), { actions });
    expect(arrows(LABELS.block)).toHaveLength(2);
    expect(screen.queryByText(S.diff.stageSelectedChanges)).toBeNull();
    expect(arrows(S.diff.restoreBlock)).toHaveLength(0);
    // 켜지 않는 diff 라고 actions 로 되돌아가지 않는다
    view.show({ diff: diffOf({ truncated: true }) });
    expect(arrows(S.diff.restoreBlock)).toHaveLength(0);
    expect(scroller().querySelector('input')).toBeNull();
  });

  it('pick 이 있으면 화살표도 ⌥→ 도 없다', async () => {
    const side = {
      label: '왼쪽',
      count: '',
      state: 'all' as const,
      toggleLabel: '모두',
      scrollLabel: '가로',
      onToggle: () => {},
    };
    const line = { kind: 'del' as const, text: 'a1', oldNo: 2, newNo: null, noNewline: false };
    const pick: DiffPick = {
      rows: [{ kind: 'split', hunk: 0, left: { hunk: 0, index: 1, line }, right: null }],
      selected: new Set(),
      common: new Set(),
      onToggle: () => {},
      lineLabel: () => '',
      hunks: [],
      onHunkAction: () => {},
      sides: { left: side, right: side },
    };
    const copy = copyOf();
    await open(copy, { pick });
    expect(scroller().querySelector('[data-current-chunk="true"]')).not.toBeNull();
    expect(arrows(LABELS.block)).toHaveLength(0);
    expect(screen.queryByRole('combobox', { name: S.diff.selectionUnit })).toBeNull();
    fireEvent.keyDown(scroller(), { key: 'ArrowRight', altKey: true });
    await flush();
    expect(copy.onCopy).not.toHaveBeenCalled();
  });

  it('화살표를 누르면 그 변경이 현재 변경이 된다 (다시 그린 뒤 그 자리를 이어 보인다)', async () => {
    await open(copyOf());
    const current = () =>
      [...scroller().querySelectorAll<HTMLElement>('[data-current-chunk="true"]')].map(rowOf);
    expect(current()).toEqual([2, 3]);
    fireEvent.click(arrows(LABELS.block)[1] as HTMLElement);
    await flush();
    expect(current()).toEqual([5]);
  });
});

describe('⌥→ 로 현재 변경 복사', () => {
  const press = (init: object = {}) =>
    fireEvent.keyDown(scroller(), { key: 'ArrowRight', altKey: true, ...init });

  it('옮겨 간 변경(블록)을 복사하고, 다른 수정키나 그냥 → 는 아니다', async () => {
    const copy = copyOf();
    const ready = vi.fn((_el: HTMLElement, _nav: DiffNavigation) => () => {});
    await open(copy, { onNavigationReady: ready });
    // 처음 열면 첫 변경이 현재 변경이다
    expect(press()).toBe(false);
    await flush();
    expect(copy.onCopy).toHaveBeenCalledExactlyOnceWith({ hunk: 0, lines: [1, 2, 3] });
    act(() => {
      ready.mock.lastCall?.[1].moveHunk(1);
    });
    await flush();
    // 줄 단위를 골랐어도 현재 변경 전체다
    byLine();
    press();
    await flush();
    expect(copy.onCopy).toHaveBeenLastCalledWith({ hunk: 0, lines: [5] });
    press({ altKey: false });
    press({ shiftKey: true });
    press({ metaKey: true });
    press({ ctrlKey: true });
    fireEvent.keyDown(scroller(), { key: 'ArrowLeft', altKey: true });
    await flush();
    expect(copy.onCopy).toHaveBeenCalledTimes(2);
  });

  it('현재 변경이 화면 밖이면 복사하지 않고 먼저 보인다', async () => {
    const lines = Array.from({ length: 200 }, (_, n) => `line ${n}`);
    const diff: FileDiff = {
      ...diffOf(),
      hunks: [
        {
          oldStart: 1,
          oldLines: 201,
          newStart: 1,
          newLines: 201,
          section: '',
          lines: [
            { kind: 'del', text: 'a', oldNo: 1, newNo: null, noNewline: false },
            { kind: 'add', text: 'b', oldNo: null, newNo: 1, noNewline: false },
            ...lines.map((text, n) => ({
              kind: 'context' as const,
              text,
              oldNo: n + 2,
              newNo: n + 2,
              noNewline: false,
            })),
          ],
        },
      ],
    };
    const copy = copyOf();
    await open(copy, { diff });
    const grid = scroller();
    act(() => {
      grid.scrollTop = 2000;
      fireEvent.scroll(grid);
    });
    await flush();
    press();
    await flush();
    expect(copy.onCopy).not.toHaveBeenCalled();
    expect(grid.scrollTop).toBe(0);
    press();
    await flush();
    expect(copy.onCopy).toHaveBeenCalledExactlyOnceWith({ hunk: 0, lines: [0, 1] });
  });

  it('복사 모드가 아니거나 현재 변경이 없으면 가로채지 않는다', async () => {
    const view = await open(undefined);
    expect(press()).toBe(true);
    const copy = copyOf();
    view.show({ copy, diff: diffOf({ hunks: [] }), document: null as DiffDocument | null });
    await flush();
    press();
    await flush();
    expect(copy.onCopy).not.toHaveBeenCalled();
  });
});
