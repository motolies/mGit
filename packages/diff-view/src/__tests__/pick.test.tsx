// 줄 고르기 모드(`pick`): 체크·줄 번호의 토글, 변경 머리 줄 단추, 열 머리의 세 상태, 공통·문맥 줄, 커서 표시. 전부 고른 상태가
// 기본이라 토글·스크롤에 그대로인 행은 다시 그리지 않는다
import type { DiffDocument, DiffLine, FileDiff } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type DiffNavigation, DiffView, type DiffViewProps } from '../DiffView';
import { type DiffPick, type DiffPickHunk, type DiffPickSide, useStableHunks } from '../pick';
import type { DiffRow, LineRef } from '../rows';
import { lineKey } from '../selection';
import { flush, installLayoutStub, scroller } from './diff-layout-stub';

installLayoutStub();

const h = vi.hoisted(() => ({ pieces: 0 }));

// 줄 하나(한쪽)를 그릴 때마다 한 번 부르는 조각 합치기를 센다
vi.mock('../word-diff', async (orig) => {
  const mod = await orig<typeof import('../word-diff')>();
  return {
    ...mod,
    applyRanges: (...args: Parameters<typeof mod.applyRanges>) => {
      h.pieces += 1;
      return mod.applyRanges(...args);
    },
  };
});

const ref = (hunk: number, index: number, line: Partial<DiffLine>): LineRef => ({
  hunk,
  index,
  line: { kind: 'context', text: '', oldNo: null, newNo: null, noNewline: false, ...line },
});
const del = (hunk: number, index: number, no: number, text: string) =>
  ref(hunk, index, { kind: 'del', oldNo: no, text });
const add = (hunk: number, index: number, no: number, text: string) =>
  ref(hunk, index, { kind: 'add', newNo: no, text });
const oldLine = (no: number, text: string) => ref(-1, no - 1, { oldNo: no, text });
const newLine = (no: number, text: string) => ref(-2, no - 1, { newNo: no, text });
const split = (hunk: number, left: LineRef | null, right: LineRef | null): DiffRow => ({
  kind: 'split',
  hunk,
  left,
  right,
});
const head = (hunk: number): DiffRow => ({ kind: 'hunk', hunk, header: '' });

/** 문맥 1 · 변경 2행 · 공통 1 · 변경 1행(오른쪽만) · 문맥 1 */
const ROWS: DiffRow[] = [
  split(-1, oldLine(1, 'ctx'), newLine(1, 'ctx')),
  head(0),
  split(0, del(0, 0, 2, 'left a'), add(0, 2, 2, 'right a')),
  split(0, del(0, 1, 3, 'left b'), null),
  split(-1, oldLine(4, 'same'), newLine(3, 'same')),
  head(1),
  split(1, null, add(1, 0, 4, 'right c')),
  split(-1, oldLine(5, 'tail'), newLine(5, 'tail')),
];

/** 행에 있는 변경 줄로 diff 를 만든다 */
function diffOf(rows: readonly DiffRow[]): FileDiff {
  const hunks = rows.flatMap((row) => (row.kind === 'hunk' ? [row.hunk] : []));
  return {
    oldPath: 'a.txt',
    newPath: 'a.txt',
    change: { kind: 'modified' },
    binary: null,
    truncated: false,
    totalLines: rows.length,
    nonUtf8: false,
    hunks: hunks.map((hunk) => ({
      oldStart: 1,
      oldLines: 1,
      newStart: 1,
      newLines: 1,
      section: '',
      lines: rows
        .flatMap((row) => (row.kind === 'split' && row.hunk === hunk ? [row.left, row.right] : []))
        .filter((entry) => entry !== null)
        .sort((a, b) => a.index - b.index)
        .map((entry) => entry.line),
    })),
  };
}
const DIFF = diffOf(ROWS);
const DOCUMENT: DiffDocument = {
  diff: DIFF,
  revision: 'pick',
  limitReason: null,
  old: { path: 'a.txt', label: '', content: 'ctx\nleft a\nleft b\nsame\ntail\n', lineCount: 5 },
  new: { path: 'a.txt', label: '', content: 'ctx\nright a\nsame\nright c\ntail\n', lineCount: 5 },
};
const ALL = new Set(['0:0', '0:1', '0:2', '1:0']);
const COMMON = new Set([lineKey(-1, 3), lineKey(-2, 2)]);

const hunkOf = (n: number, over: Partial<DiffPickHunk> = {}): DiffPickHunk => ({
  title: `변경 ${n}/2`,
  count: '3/3줄',
  actions: [
    { key: 'ours', label: '왼쪽', title: '왼쪽만', pressed: false },
    { key: 'both', label: '둘 다', title: '양쪽', pressed: true },
  ],
  ...over,
});
const sideOf = (label: string, over: Partial<DiffPickSide> = {}): DiffPickSide => ({
  label,
  count: '2/2줄',
  state: 'all',
  toggleLabel: `${label} 모두`,
  scrollLabel: `${label} 가로`,
  onToggle: vi.fn(),
  ...over,
});

function pickOf(over: Partial<DiffPick> = {}): DiffPick {
  return {
    rows: ROWS,
    selected: ALL,
    common: COMMON,
    onToggle: vi.fn(),
    lineLabel: (line) =>
      line.line.kind === 'context'
        ? '공통 줄'
        : line.line.kind === 'del'
          ? `왼쪽 ${line.line.oldNo}줄`
          : `오른쪽 ${line.line.newNo}줄`,
    commonTitle: '결과에 한 번',
    hunks: [hunkOf(1), hunkOf(2, { badge: '공백만 다름', count: '1/1줄' })],
    onHunkAction: vi.fn(),
    sides: { left: sideOf('왼쪽'), right: sideOf('오른쪽') },
    ...over,
  };
}

/** 그리고, 같은 문서로 `pick` 만 바꿔 다시 그린다 */
async function open(pick: DiffPick, over: Partial<DiffViewProps> = {}) {
  const ui = (next: DiffPick, more: Partial<DiffViewProps> = {}) => (
    <DiffView
      diff={DIFF}
      document={DOCUMENT}
      path="a.txt"
      mode="split"
      initialHeight={600}
      pick={next}
      {...over}
      {...more}
    />
  );
  const view = render(ui(pick));
  await flush();
  return {
    show: async (next: DiffPick, more: Partial<DiffViewProps> = {}) => {
      view.rerender(ui(next, more));
      await flush();
    },
  };
}
const row = (index: number) => {
  const found = scroller().querySelector<HTMLElement>(`[data-index="${index}"]`);
  if (!found) throw new Error(`행 ${index} 이 없다`);
  return found;
};
const half = (index: number, side: 'left' | 'right') => {
  const found = row(index).querySelector<HTMLElement>(`[data-scroll-side="${side}"]`);
  if (!found) throw new Error(`행 ${index} 의 ${side} 가 없다`);
  return found;
};
const box = (name: string) => screen.getByRole<HTMLInputElement>('checkbox', { name });

describe('줄 고르기: 줄', () => {
  it('체크를 누르면 그 줄을 알리고, Shift 여부를 함께 알린다 (선택은 호출자가 갖는다)', async () => {
    const pick = pickOf({ selected: new Set(['0:0', '1:0']) });
    await open(pick);
    expect(box('왼쪽 2줄').checked).toBe(true);
    expect(box('왼쪽 3줄').checked).toBe(false);
    fireEvent.click(box('왼쪽 3줄'));
    expect(pick.onToggle).toHaveBeenCalledTimes(1);
    expect(vi.mocked(pick.onToggle).mock.lastCall?.[0]).toMatchObject({ hunk: 0, index: 1 });
    expect(vi.mocked(pick.onToggle).mock.lastCall?.[1].shiftKey).toBe(false);
    fireEvent.click(box('오른쪽 4줄'), { shiftKey: true });
    expect(vi.mocked(pick.onToggle).mock.lastCall?.[0]).toMatchObject({ hunk: 1, index: 0 });
    expect(vi.mocked(pick.onToggle).mock.lastCall?.[1].shiftKey).toBe(true);
    // 받은 선택이 그대로면 체크도 그대로다
    expect(box('왼쪽 3줄').checked).toBe(false);
  });

  it('줄 번호 칸도 토글이고 코드 글자는 아니다', async () => {
    const pick = pickOf();
    await open(pick);
    fireEvent.click(within(half(2, 'right')).getByText('2'), { shiftKey: true });
    expect(pick.onToggle).toHaveBeenCalledTimes(1);
    expect(vi.mocked(pick.onToggle).mock.lastCall?.[0]).toMatchObject({ hunk: 0, index: 2 });
    expect(vi.mocked(pick.onToggle).mock.lastCall?.[1].shiftKey).toBe(true);
    const code = half(2, 'right').querySelector('[data-side="right"]');
    expect(code?.textContent).toBe('right a');
    fireEvent.click(code as Element);
    expect(pick.onToggle).toHaveBeenCalledTimes(1);
  });

  it('체크를 눌러도 포커스는 본문에 있다', async () => {
    await open(pickOf());
    expect(fireEvent.mouseDown(box('왼쪽 2줄'))).toBe(false);
    expect(document.activeElement).toBe(scroller());
  });

  it('공통·문맥 줄과 빈 자리에는 체크가 없고, 공통은 = 로 보인다', async () => {
    await open(pickOf());
    expect(scroller().querySelectorAll('input[type="checkbox"]')).toHaveLength(4);
    for (const index of [0, 4, 7]) expect(row(index).querySelector('input')).toBeNull();
    for (const side of ['left', 'right'] as const) {
      const mark = within(half(4, side)).getByText('=');
      expect(mark.getAttribute('aria-label')).toBe('공통 줄');
      expect(mark.getAttribute('title')).toBe('결과에 한 번');
      expect(half(4, side).dataset.pick).toBe('common');
      expect(within(half(0, side)).queryByText('=')).toBeNull();
      expect(half(0, side).dataset.pick).toBe('context');
    }
    // 빈 자리: 번호도 체크도 없다
    expect(half(3, 'right').textContent).toBe('');
    expect(half(3, 'right').dataset.kind).toBe('empty');
    expect(half(6, 'left').textContent).toBe('');
    // 줄 번호는 파일 기준이다
    expect(half(4, 'left').textContent).toContain('4');
    expect(half(4, 'right').textContent).toContain('3');
  });

  it('고른 줄과 뺀 줄을 쪽마다 구분하고, 고른 줄 테두리는 두지 않는다', async () => {
    await open(pickOf({ selected: new Set(['0:0']) }));
    expect(half(2, 'left').dataset.pick).toBe('on');
    expect(half(2, 'right').dataset.pick).toBe('off');
    expect(scroller().querySelector('[data-selected]')).toBeNull();
    // 추가·삭제 배경을 쓰지 않는다
    expect(scroller().querySelector('[data-kind="add"], [data-kind="del"]')).toBeNull();
  });
});

describe('줄 고르기: 변경 머리 줄', () => {
  it('제목·배지·개수와 단추를 보이고, 누르면 변경 번호와 단추를 알린다', async () => {
    const pick = pickOf();
    await open(pick);
    const second = within(row(5));
    expect(second.getByText('변경 2/2')).toBeTruthy();
    expect(second.getByText('공백만 다름')).toBeTruthy();
    expect(second.getByText('1/1줄')).toBeTruthy();
    expect(within(row(1)).queryByText('공백만 다름')).toBeNull();
    const both = second.getByRole('button', { name: '둘 다' });
    expect(both.getAttribute('aria-pressed')).toBe('true');
    expect(both.getAttribute('title')).toBe('양쪽');
    const ours = second.getByRole('button', { name: '왼쪽' });
    expect(ours.getAttribute('aria-pressed')).toBe('false');
    // 본문은 Tab 진입점 하나다
    expect(ours.tabIndex).toBe(-1);
    fireEvent.click(ours);
    expect(pick.onHunkAction).toHaveBeenCalledExactlyOnceWith(1, 'ours');
  });

  it('누른 상태가 바뀌면 그 머리 줄에 보인다', async () => {
    const view = await open(pickOf());
    const pressed = hunkOf(1, {
      count: '2/3줄',
      actions: [
        { key: 'ours', label: '왼쪽', pressed: true },
        { key: 'both', label: '둘 다', pressed: false },
      ],
    });
    await view.show(pickOf({ hunks: [pressed, hunkOf(2)] }));
    const first = within(row(1));
    expect(first.getByRole('button', { name: '왼쪽' }).getAttribute('aria-pressed')).toBe('true');
    expect(first.getByText('2/3줄')).toBeTruthy();
  });

  it('옮겨 간 변경의 머리 줄도 현재 변경으로 표시한다', async () => {
    const ready = vi.fn((_el: HTMLElement, _nav: DiffNavigation) => () => {});
    await open(pickOf(), { onNavigationReady: ready });
    const nav = () => ready.mock.lastCall?.[1];
    expect(nav()?.total).toBe(2);
    const current = () =>
      [...scroller().querySelectorAll<HTMLElement>('[data-current-chunk="true"]')].map((el) =>
        Number(el.dataset.index),
      );
    expect(current()).toEqual([1, 2, 3]);
    act(() => {
      nav()?.moveHunk(1);
    });
    await flush();
    expect(current()).toEqual([5, 6]);
  });
});

describe('줄 고르기: 열 머리', () => {
  it.each([
    ['all', true, false, false],
    ['some', false, true, true],
    ['none', false, false, true],
  ] as const)('상태 %s', async (state, checked, indeterminate, next) => {
    const left = sideOf('왼쪽', { state, count: '1/2줄', title: 'remotes/origin/x' });
    await open(pickOf({ sides: { left, right: sideOf('오른쪽') } }));
    const input = box('왼쪽 모두');
    expect([input.checked, input.indeterminate]).toEqual([checked, indeterminate]);
    expect(screen.getByText('1/2줄')).toBeTruthy();
    expect(screen.getByTitle('remotes/origin/x').textContent).toBe('왼쪽');
    fireEvent.click(input);
    expect(left.onToggle).toHaveBeenCalledExactlyOnceWith(next);
  });

  it('한쪽에 줄이 없으면 체크를 끄고 안내를 보이며 열은 남는다', async () => {
    const left = sideOf('왼쪽', { state: 'none', disabled: true, note: '이쪽 줄이 없습니다.' });
    await open(pickOf({ sides: { left, right: sideOf('오른쪽') } }));
    expect(box('왼쪽 모두').disabled).toBe(true);
    expect(screen.getByText('이쪽 줄이 없습니다.')).toBeTruthy();
    expect(half(2, 'left')).toBeTruthy();
  });

  it('가로 막대의 이름도 받은 것을 쓴다', async () => {
    await open(pickOf());
    expect(screen.getByRole('region', { name: '왼쪽 가로' })).toBeTruthy();
    expect(screen.getByRole('region', { name: '오른쪽 가로' })).toBeTruthy();
  });
});

describe('줄 고르기: 보기', () => {
  it('늘 나란히 보기이고 일반 도구 줄·열 이름·스테이지 동작을 두지 않는다', async () => {
    await open(pickOf(), {
      mode: 'unified',
      actions: {
        verb: 'stage',
        onApplyHunk: async () => true,
        onApplyLines: async () => true,
      },
    });
    expect(half(2, 'left')).toBeTruthy();
    expect(screen.getByRole('separator', { name: S.diff.splitWidth })).toBeTruthy();
    expect(screen.queryByText(S.diff.change({ kind: 'modified' }))).toBeNull();
    expect(screen.queryByText(S.diff.unified)).toBeNull();
    expect(screen.queryByText('· a.txt')).toBeNull();
    expect(screen.queryByText(S.diff.applyHunk(S.diff.stage))).toBeNull();
    expect(screen.queryByText(S.diff.clearSelection)).toBeNull();
  });

  it('받은 행에서 찾고, ⌘A 로 보이는 한쪽만 복사한다', async () => {
    await open(pickOf(), { find: { text: 'RIGHT', caseSensitive: false } });
    const found = [...scroller().querySelectorAll('[data-find]')].map((el) =>
      Number(el.closest<HTMLElement>('[data-index]')?.dataset.index),
    );
    expect([...new Set(found)]).toEqual([2, 6]);
    fireEvent.pointerDown(half(2, 'left').querySelector('[data-side]') as Element);
    fireEvent.keyDown(scroller(), { key: 'a', ctrlKey: true });
    const setData = vi.fn();
    fireEvent.copy(scroller(), { clipboardData: { setData } });
    expect(setData).toHaveBeenCalledWith('text/plain', 'ctx\nleft a\nleft b\nsame\ntail');
  });

  it('커서를 받은 칸에만 표시하고 본문이 그 칸을 가리킨다', async () => {
    const view = await open(pickOf());
    expect(scroller().hasAttribute('aria-activedescendant')).toBe(false);
    await view.show(pickOf({ cursor: { row: 2, side: 'right' } }));
    const cells = scroller().querySelectorAll('[data-pick-cursor]');
    expect([...cells]).toEqual([half(2, 'right')]);
    expect(half(2, 'right').id).not.toBe('');
    expect(scroller().getAttribute('aria-activedescendant')).toBe(half(2, 'right').id);
    await view.show(pickOf({ cursor: null }));
    expect(scroller().querySelector('[data-pick-cursor]')).toBeNull();
    expect(scroller().hasAttribute('aria-activedescendant')).toBe(false);
    // 그려지지 않은 행은 가리키지 않는다
    await view.show(pickOf({ cursor: { row: 999, side: 'left' } }));
    expect(scroller().hasAttribute('aria-activedescendant')).toBe(false);
  });
});

describe('줄 고르기: 커서', () => {
  /** 변경 셋이 떨어져 있는 긴 문서: 머리 0·101·202, 변경 1·102·203, 나머지 공통 */
  const LONG: DiffRow[] = [];
  for (let n = 0; n < 3; n += 1) {
    const base = n * 100;
    LONG.push(
      head(n),
      split(n, del(n, 0, base + 1, `left ${n}`), add(n, 1, base + 1, `right ${n}`)),
    );
    for (let k = 2; k <= 100; k += 1)
      LONG.push(split(-1, oldLine(base + k, `c${base + k}`), newLine(base + k, `c${base + k}`)));
  }
  const long = (over: Partial<DiffPick> = {}) =>
    pickOf({
      rows: LONG,
      selected: new Set(['0:0', '0:1', '1:0', '1:1', '2:0', '2:1']),
      common: new Set(),
      hunks: [hunkOf(1), hunkOf(2), hunkOf(3)],
      ...over,
    });
  const longView = async (over: Partial<DiffPick> = {}) => {
    const ready = vi.fn((_el: HTMLElement, _nav: DiffNavigation) => () => {});
    const pick = long(over);
    const view = await open(pick, {
      diff: diffOf(LONG),
      document: null,
      onNavigationReady: ready,
    });
    const nav = () => {
      const found = ready.mock.lastCall?.[1];
      if (!found) throw new Error('탐색이 없다');
      return found;
    };
    return { ...view, nav, pick };
  };
  const current = () =>
    [...scroller().querySelectorAll<HTMLElement>('[data-current-chunk="true"]')].map((el) =>
      Number(el.dataset.index),
    );
  const scrollTo = async (top: number) => {
    act(() => {
      scroller().scrollTop = top;
      fireEvent.scroll(scroller());
    });
    await flush();
  };

  it('커서가 화면 밖으로 옮겨 가면 그만큼만 스크롤하고, 그 변경이 현재 변경이 된다', async () => {
    const { show, nav } = await longView();
    expect(current()).toEqual([0, 1]);
    const before = scroller().scrollTop;
    await show(long({ cursor: { row: 10, side: 'left' } }));
    // 보이는 행이면 스크롤하지 않는다. 공통 줄이면 현재 변경은 그대로다
    expect(scroller().scrollTop).toBe(before);
    expect(current()).toEqual([0, 1]);
    await show(long({ cursor: { row: 102, side: 'right' } }));
    expect(scroller().scrollTop).toBe(102 * 20 + 20 - 600);
    expect(current()).toEqual([101, 102]);
    expect(nav().current).toBe(2);
    await show(long({ cursor: { row: 40, side: 'left' } }));
    expect(scroller().scrollTop).toBe(40 * 20);
  });

  it('숨긴 커서는 그리지도 스크롤하지도 않지만 그 변경을 현재 변경으로 삼는다', async () => {
    const { show } = await longView();
    await show(long({ cursor: { row: 203, side: 'left', hidden: true } }));
    expect(scroller().scrollTop).toBe(0);
    await scrollTo(1800);
    await show(long({ cursor: { row: 102, side: 'left', hidden: true } }));
    expect(scroller().scrollTop).toBe(1800);
    expect(scroller().querySelector('[data-pick-cursor]')).toBeNull();
    expect(scroller().hasAttribute('aria-activedescendant')).toBe(false);
    expect(current()).toEqual([101, 102]);
  });

  it('휠·스크롤은 커서를 옮기지도 DOM 을 바꾸지도 않는다', async () => {
    const cursor = { row: 3, side: 'left' as const };
    const { pick } = await longView({ cursor });
    await scrollTo(0);
    expect(half(3, 'left').dataset.pickCursor).toBe('true');
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((list) => records.push(...list));
    observer.observe(scroller(), { attributes: true, subtree: true });
    vi.mocked(pick.onToggle).mockClear();
    for (const top of [10, 20, 30, 40]) {
      fireEvent.wheel(scroller(), { deltaY: 10 });
      await scrollTo(top);
    }
    observer.disconnect();
    expect(records).toEqual([]);
    expect(half(3, 'left').dataset.pickCursor).toBe('true');
    expect(scroller().getAttribute('aria-activedescendant')).toBe(half(3, 'left').id);
    expect(pick.onToggle).not.toHaveBeenCalled();
  });

  it('행을 보이게 하며 이미 보였는지 알린다, 한 화면의 행 수를 안다', async () => {
    const { nav } = await longView();
    await scrollTo(0);
    let shown: boolean | undefined;
    act(() => {
      shown = nav().reveal(5);
    });
    await flush();
    expect(shown).toBe(true);
    expect(scroller().scrollTop).toBe(0);
    act(() => {
      shown = nav().reveal(150);
    });
    await flush();
    expect(shown).toBe(false);
    expect(scroller().scrollTop).toBe(150 * 20 + 20 - 600);
    expect(nav().pageRows()).toBe(29);
  });

  it('다음/이전 변경·찾기로 옮겨 가면 그 행을 알린다', async () => {
    const onLand = vi.fn();
    const { nav } = await longView({ onLand });
    expect(onLand).toHaveBeenLastCalledWith(1);
    act(() => {
      nav().moveHunk(1);
    });
    await flush();
    expect(onLand).toHaveBeenLastCalledWith(102);
  });
});

describe('줄 고르기: 다시 그리기', () => {
  it('토글하면 바뀐 쪽의 줄만 다시 그린다 (콜백·머리 줄 객체가 새것이어도)', async () => {
    const view = await open(pickOf());
    expect(h.pieces).toBeGreaterThan(0);
    h.pieces = 0;
    // 양쪽이 다 있는 행에서 왼쪽만 뺀다
    const selected = () => new Set([...ALL].filter((key) => key !== '0:0'));
    await view.show(pickOf({ selected: selected() }));
    expect(box('왼쪽 2줄').checked).toBe(false);
    expect(box('오른쪽 2줄').checked).toBe(true);
    expect(h.pieces).toBe(1);
    h.pieces = 0;
    await view.show(pickOf({ selected: selected() }));
    expect(h.pieces).toBe(0);
    await view.show(pickOf({ selected: selected(), cursor: { row: 2, side: 'right' } }));
    expect(h.pieces).toBe(1);
  });

  it('새로 받은 콜백을 부른다 (행을 다시 그리지 않아도)', async () => {
    const view = await open(pickOf());
    const next = pickOf();
    h.pieces = 0;
    await view.show(next);
    expect(h.pieces).toBe(0);
    fireEvent.click(box('왼쪽 2줄'));
    expect(next.onToggle).toHaveBeenCalledTimes(1);
    fireEvent.click(within(row(1)).getByRole('button', { name: '왼쪽' }));
    expect(next.onHunkAction).toHaveBeenCalledExactlyOnceWith(0, 'ours');
  });

  it('값이 그대로인 변경 머리는 앞 객체를 이어 쓴다', () => {
    const { result, rerender } = renderHook(({ hunks }) => useStableHunks(hunks), {
      initialProps: { hunks: [hunkOf(1), hunkOf(2)] },
    });
    const [first, second] = result.current;
    rerender({ hunks: [hunkOf(1), hunkOf(2, { count: '0/3줄' })] });
    expect(result.current[0]).toBe(first);
    expect(result.current[1]).not.toBe(second);
    expect(result.current[1]?.count).toBe('0/3줄');
  });

  it('스크롤하면 새로 들어온 행만 그리고 기존 행의 DOM 은 그대로다', async () => {
    const rows: DiffRow[] = [head(0)];
    for (let n = 0; n < 400; n += 1)
      rows.push(split(0, del(0, n, n + 1, `left ${n}`), add(0, 400 + n, n + 1, `right ${n}`)));
    const diff = diffOf(rows);
    const selected = new Set(Array.from({ length: 800 }, (_, n) => `0:${n}`));
    await open(pickOf({ rows, selected, common: new Set(), hunks: [hunkOf(1)] }), {
      diff,
      document: null,
    });
    const grid = scroller();
    const scrollTo = async (top: number) => {
      act(() => {
        grid.scrollTop = top;
        fireEvent.scroll(grid);
      });
      await flush();
    };
    await scrollTo(0);
    const drawn = new Set([...grid.querySelectorAll('[data-index]')]);
    const records: MutationRecord[] = [];
    const observer = new MutationObserver((list) => records.push(...list));
    observer.observe(grid, { attributes: true, childList: true, subtree: true });
    h.pieces = 0;
    for (let step = 1; step <= 7; step += 1) await scrollTo(step * 30);
    observer.disconnect();
    expect(records.filter((record) => record.type === 'attributes')).toEqual([]);
    const added = [...grid.querySelectorAll('[data-index]')].filter((el) => !drawn.has(el));
    expect(added.length).toBeGreaterThan(0);
    // 새 행마다 양쪽 한 번씩만
    expect(h.pieces).toBe(added.length * 2);
  });
});
