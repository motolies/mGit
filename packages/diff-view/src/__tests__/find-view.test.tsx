// diff 본문의 찾기: 강조, 다음/이전(가운데·순환), F7 과 함께 쓰는 기준, 보기 모드·파일 전환, 다시 그리는 줄의 수
import { act, fireEvent, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type DiffNavigation, DiffView, type DiffViewProps } from '../DiffView';
import type { DiffFindQuery } from '../find';
import {
  centered,
  diffOf,
  flush,
  hunk,
  installLayoutStub,
  scroller,
  twoChunks,
} from './diff-layout-stub';

const h = vi.hoisted(() => ({ pieces: 0 }));
// 줄 하나를 그릴 때마다 한 번 부르는 조각 합치기를 센다 (줄 컴포넌트가 다시 그려진 수)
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

installLayoutStub();
beforeEach(() => {
  h.pieces = 0;
});

const q = (text: string, caseSensitive = false): DiffFindQuery => ({ text, caseSensitive });

/** 두 덩어리 문서를 검색어와 함께 연다 */
async function open(find: DiffFindQuery | null, partial: Partial<DiffViewProps> = {}) {
  const ready = vi.fn((_el: HTMLElement, _nav: DiffNavigation) => () => {});
  const { diff, document } = twoChunks();
  const ui = (next: DiffFindQuery | null, more: Partial<DiffViewProps> = {}) => (
    <DiffView
      diff={diff}
      document={document}
      path="a.txt"
      mode="unified"
      initialHeight={600}
      onNavigationReady={ready}
      find={next}
      {...partial}
      {...more}
    />
  );
  const view = render(ui(find));
  await flush();
  const nav = () => {
    const last = ready.mock.lastCall?.[1];
    if (!last) throw new Error('탐색 손잡이가 없다');
    return last;
  };
  return {
    grid: scroller(),
    nav,
    count: () => [nav().matchCurrent, nav().matchTotal],
    step: async (direction: 1 | -1) => {
      let moved = false;
      act(() => {
        moved = nav().moveMatch(direction);
      });
      await flush();
      return moved;
    },
    show: async (next: DiffFindQuery | null, more: Partial<DiffViewProps> = {}) => {
      view.rerender(ui(next, more));
      await flush();
    },
  };
}
/** 현재 항목으로 그려진 [행, 쪽, 글자] (구문·단어 강조로 나뉜 조각은 이어 붙인다) */
const current = (grid: HTMLElement) => {
  const codes = new Map<Element, string>();
  for (const el of grid.querySelectorAll<HTMLElement>('[data-find="current"]')) {
    const code = el.closest('[data-side]');
    if (code) codes.set(code, (codes.get(code) ?? '') + el.textContent);
  }
  return [...codes].map(([code, text]) => [
    Number(code.closest('[data-index]')?.getAttribute('data-index')),
    code.getAttribute('data-side'),
    text,
  ]);
};
const others = (grid: HTMLElement) => grid.querySelectorAll('[data-find="other"]').length;

describe('diff 찾기', () => {
  it('찾기가 닫혀 있으면 강조하지 않고, 입력 중에는 강조와 개수만 바뀐다', async () => {
    const { grid, show, count, nav, step } = await open(null);
    const top = grid.scrollTop;
    expect([count(), others(grid)]).toEqual([[0, 0], 0]);
    expect(await step(1)).toBe(false);
    await show(q('line 7'));
    // line 7, 70~79(78 은 바뀐 줄이라 옛 줄 하나)와 170~179, 270~279 … 는 세지 않는다 — 글자가 'line 7' 로 시작하는 줄
    expect(nav().matchTotal).toBe(11);
    expect(nav().matchCurrent).toBe(0);
    expect(others(grid)).toBeGreaterThan(0);
    expect(grid.scrollTop).toBe(top);
    await show(q(''));
    expect([nav().matchTotal, others(grid)]).toEqual([0, 0]);
  });

  it('다음/이전은 항목을 가운데로 옮기고 하나만 현재로 표시하며 끝에서 돌아간다', async () => {
    const { grid, step, count } = await open(q('line 200'));
    expect(await step(1)).toBe(true);
    const row = current(grid)[0]?.[0] as number;
    expect(current(grid)).toEqual([[row, 'right', 'line 200']]);
    expect(grid.scrollTop).toBe(centered(row));
    expect(count()).toEqual([1, 1]);
    // 하나뿐이면 돌아가도 같은 항목이다
    expect(await step(1)).toBe(true);
    expect(count()).toEqual([1, 1]);
    expect(await step(-1)).toBe(true);
    expect(current(grid)).toEqual([[row, 'right', 'line 200']]);
  });

  it('첫 이동은 옮겨 간 변경부터 이어지고, 끝을 지나면 처음으로 간다', async () => {
    const { grid, step, count } = await open(q('new'));
    // 'new 78'(79행)과 'new A'~'new D'(96~99행). 열 때 첫 덩어리(78행)에 있다
    expect(await step(1)).toBe(true);
    expect([count(), current(grid)]).toEqual([[1, 5], [[79, 'right', 'new']]]);
    for (let n = 2; n <= 5; n += 1) {
      await step(1);
      expect(count()).toEqual([n, 5]);
    }
    await step(1);
    expect(count()).toEqual([1, 5]);
    await step(-1);
    expect(count()).toEqual([5, 5]);
  });

  it('찾기와 다음 변경은 기준을 함께 쓴다', async () => {
    const { grid, step, nav } = await open(q('line 200'));
    await step(1);
    // 문맥 줄로 갔으므로 표시한 덩어리가 없다
    expect(grid.querySelectorAll('[data-current-chunk]')).toHaveLength(0);
    expect(nav().canMove(1)).toBe(false);
    act(() => {
      nav().moveHunk(-1);
    });
    await flush();
    expect(nav().current).toBe(2);
    expect(grid.querySelectorAll('[data-current-chunk]').length).toBeGreaterThan(0);
  });

  it('한 행에 여럿이면 차례로 옮기고, 고른 글자의 행에서 시작할 수 있다', async () => {
    const { grid, step, count, nav } = await open(q('n'), { mode: 'split' });
    act(() => {
      grid.scrollTop = 0;
      fireEvent.scroll(grid);
    });
    await flush();
    act(() => nav().findFrom(0));
    await step(1);
    // 'line 1' 의 n 하나 → 다음 줄
    expect(current(grid).map(([row, side]) => [row, side])).toEqual([
      [0, 'left'],
      [0, 'right'],
    ]);
    expect(count()[0]).toBe(1);
    await step(1);
    expect(current(grid)[0]?.[0]).toBe(1);
  });

  it('보기 모드를 바꿔도 같은 항목이 현재이고 전체 수가 같으며 그 항목을 다시 보인다', async () => {
    const { step, show, count } = await open(q('new'));
    for (let n = 0; n < 3; n += 1) await step(1);
    expect(count()).toEqual([3, 5]);
    await show(q('new'), { mode: 'split' });
    expect(count()).toEqual([3, 5]);
    expect(current(scroller()).map(([, side, text]) => [side, text])).toEqual([['right', 'new']]);
    // 변경 덩어리에서 먼 문맥 줄이어도 그 항목을 다시 가운데에 보인다 (첫 변경으로 돌아가지 않는다)
    await show(q('line 250'));
    await step(1);
    await show(q('line 250'), { mode: 'split' });
    const row = current(scroller())[0]?.[0] as number;
    expect(current(scroller())).toEqual([
      [row, 'left', 'line 250'],
      [row, 'right', 'line 250'],
    ]);
    expect(scroller().scrollTop).toBe(centered(row));
  });

  it('검색어가 바뀌어 그 자리가 일치하지 않으면 현재 항목이 없고, 다음은 그 근처에서 이어진다', async () => {
    const { step, show, count } = await open(q('new'));
    await step(1);
    await show(q('line'));
    expect(count()[0]).toBe(0);
    await show(q('new A'));
    expect(count()).toEqual([0, 1]);
    await step(1);
    expect(count()).toEqual([1, 1]);
  });

  it('파일을 옮기면 검색어는 남고 현재 항목만 없어진다', async () => {
    const { grid, step, show, count } = await open(q('line 1'));
    act(() => {
      grid.scrollTop = 0;
      fireEvent.scroll(grid);
    });
    await flush();
    await step(1);
    // 1행의 'line 1' — 옮겨 갈 파일에도 같은 자리에 있다
    expect(count()[0]).toBe(1);
    const other = diffOf(hunk(1, 5));
    await show(q('line 1'), {
      diff: { ...other, oldPath: 'b.txt', newPath: 'b.txt' },
      document: null,
      path: 'b.txt',
    });
    expect(count()).toEqual([0, 1]);
  });

  it('다음을 눌러도 앞 항목과 새 항목의 줄만 다시 그린다', async () => {
    const { step } = await open(q('new'));
    await step(1);
    await step(1);
    h.pieces = 0;
    await step(1);
    // 화면에 있던 두 줄(앞·새 항목)만. 새로 들어온 행도 없을 만큼 가깝다
    expect(h.pieces).toBeLessThanOrEqual(3);
  });

  it('찾지 않을 때와 이동하지 않을 때는 탐색 등록을 다시 하지 않는다', async () => {
    const { show, nav } = await open(q('new'));
    const before = nav();
    await show(q('new'));
    expect(nav()).toBe(before);
  });
});
