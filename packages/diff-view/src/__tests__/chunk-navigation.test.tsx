// 반응성 J: 다음/이전 변경은 `@@` 구간 머리 줄이 아니라 변경 덩어리(문맥이 아닌 행이 이어진 묶음) 단위로 옮겨 간다. 사용자의
// 그림처럼 한 구간 안에 덩어리가 둘이면 ① → ② 순으로 멈춘다. 덩어리는 화면 가운데에 보이고, 화면보다 길면 첫 행 위에 문맥 3줄을
// 남긴다. 옮겨 간 덩어리는 거터를 칠해 구분한다
import type { FileDiff, Hunk } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { type DiffNavigation, DiffView, nearestChunk } from '../DiffView';
import {
  batchResizeObserver,
  centered,
  diffOf,
  flush,
  hunk,
  installLayoutStub,
  scroller,
  settle,
  size,
  twoChunks,
} from './diff-layout-stub';

installLayoutStub();

/** 덩어리 첫 행 (`twoChunks` 의 설명과 같다) */
const STARTS = {
  'unified:full': [78, 84],
  'unified:context': [4, 10],
  'split:full': [78, 83],
  'split:context': [4, 9],
} as const;
/** 덩어리 마지막 행 (전체 파일) */
const ENDS = { 'unified:full': [79, 99], 'split:full': [78, 94] } as const;

/** 두 덩어리 문서를 열고 탐색 손잡이를 받는다 */
async function open(mode: 'unified' | 'split', fullFile: boolean, wrap = false) {
  const ready = vi.fn((_el: HTMLElement, _nav: DiffNavigation) => () => {});
  const { diff, document } = twoChunks();
  render(
    <DiffView
      diff={diff}
      document={document}
      path="a.txt"
      mode={mode}
      fullFile={fullFile}
      wrap={wrap}
      initialHeight={600}
      onNavigationReady={ready}
    />,
  );
  await flush();
  const nav = () => ready.mock.lastCall?.[1];
  const move = async (direction: 1 | -1) => {
    let moved: boolean | undefined;
    act(() => {
      moved = nav()?.moveHunk(direction);
    });
    await flush();
    return moved;
  };
  return { grid: scroller(), nav, move };
}

describe('다음/이전 변경은 변경 덩어리 단위 (J)', () => {
  it.each([
    ['unified', true],
    ['unified', false],
    ['split', true],
    ['split', false],
  ] as const)(
    '%s · 전체 파일 %s: 한 구간 안의 덩어리 ①·② 에 차례로 멈추고 "n / 전체" 도 덩어리 수다',
    async (mode, fullFile) => {
      const { nav, move } = await open(mode, fullFile);
      expect(nav()?.total).toBe(2);
      // 처음 열면 ① (머리 줄 `@@` 가 아니다)
      expect(nav()?.current).toBe(1);
      expect(nav()?.canMove(-1)).toBe(false);
      expect(await move(1)).toBe(true);
      expect(nav()?.current).toBe(2);
      expect(await move(1)).toBe(false);
      expect(await move(-1)).toBe(true);
      expect(nav()?.current).toBe(1);
      expect(await move(-1)).toBe(false);
    },
  );

  it.each([
    ['unified', 'unified:full'],
    ['split', 'split:full'],
  ] as const)(
    '%s 전체 파일: 덩어리를 가운데에 보이고, 줄은 다시 그리지 않는다',
    async (mode, key) => {
      const { grid, move } = await open(mode, true);
      const [first, second] = STARTS[key];
      const [firstEnd, secondEnd] = ENDS[key];
      expect(grid.scrollTop).toBe(centered(first, firstEnd));
      const records: MutationRecord[] = [];
      const observer = new MutationObserver((list) => records.push(...list));
      observer.observe(grid, { attributes: true, subtree: true, attributeFilter: ['data-cursor'] });
      await move(1);
      observer.disconnect();
      expect(grid.scrollTop).toBe(centered(second, secondEnd));
      expect(records).toEqual([]);
    },
  );

  it('줄바꿈을 켜도 같은 덩어리에 멈춘다', async () => {
    const { grid, nav, move } = await open('unified', true, true);
    expect(grid.scrollTop).toBe(centered(78, 79));
    await move(1);
    expect(grid.scrollTop).toBe(centered(84, 99));
    expect(nav()?.current).toBe(2);
  });

  it('오른쪽 변경 위치 띠도 덩어리마다 단추 하나이고 누르면 그 덩어리로 간다', async () => {
    const { grid, nav } = await open('split', true);
    const overview = screen.getByRole('navigation', { name: S.diff.changeOverview });
    const buttons = within(overview).getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[1]?.getAttribute('title')).toBe(S.diff.changePosition(2, 2));
    fireEvent.click(buttons[1] as Element);
    await flush();
    expect(grid.scrollTop).toBe(centered(83, 94));
    expect(nav()?.current).toBe(2);
  });

  it('보기 모드를 바꾸면 같은 차례의 덩어리로 돌아간다', async () => {
    const ready = vi.fn((_el: HTMLElement, _nav: DiffNavigation) => () => {});
    const { diff, document } = twoChunks();
    const view = (mode: 'unified' | 'split') => (
      <DiffView
        diff={diff}
        document={document}
        path="a.txt"
        mode={mode}
        initialHeight={600}
        onNavigationReady={ready}
      />
    );
    const { rerender } = render(view('unified'));
    await flush();
    act(() => {
      ready.mock.lastCall?.[1].moveHunk(1);
    });
    await flush();
    rerender(view('split'));
    await flush();
    expect(scroller().scrollTop).toBe(centered(83, 94));
    expect(ready.mock.lastCall?.[1].current).toBe(2);
  });
});

describe('긴 덩어리와 현재 덩어리 표시', () => {
  /** 문맥 `before` 줄 뒤에 `added` 줄이 더해진 파일 (앞뒤로 스크롤할 자리가 있다) */
  function added(before: number, count: number): FileDiff {
    const line = (kind: string, i: number) => ({
      kind,
      text: `${kind} ${i}`,
      oldNo: kind === 'add' ? null : i,
      newNo: i,
      noNewline: false,
    });
    const lines = [
      ...Array.from({ length: before }, (_, i) => line('context', i + 1)),
      ...Array.from({ length: count }, (_, i) => line('add', before + i + 1)),
      ...Array.from({ length: 100 }, (_, i) => line('context', before + count + i + 1)),
    ];
    return diffOf({ ...hunk(1, 0), lines } as unknown as Hunk);
  }
  const show = async (diff: FileDiff, wrap = false) => {
    render(
      <DiffView
        diff={diff}
        path="a.txt"
        mode="unified"
        fullFile={false}
        wrap={wrap}
        initialHeight={600}
      />,
    );
    await settle();
    return scroller();
  };
  const marked = (grid: HTMLElement) =>
    [...grid.querySelectorAll('[data-current-chunk]')].map((row) =>
      Number(row.getAttribute('data-index')),
    );

  it('위아래 3줄까지 들어오는 덩어리(24줄)는 가운데, 넘치면(25줄) 첫 행 위에 문맥 3줄', async () => {
    const fits = await show(added(60, 24));
    expect(fits.scrollTop).toBe(centered(61, 84));
    cleanup();
    const long = await show(added(60, 25));
    expect(long.scrollTop).toBe((61 - 3) * 20);
  });

  it('줄바꿈을 켠 긴 덩어리는 재기 전 어림이 작아도 첫 행이 보인다', async () => {
    batchResizeObserver();
    // 줄마다 세 줄로 접혀 24줄짜리 덩어리가 1,440px 이다 (어림은 480px 이라 들어오는 것으로 본다)
    size.rowHeight = 60;
    const grid = await show(added(60, 24), true);
    await settle();
    const first = grid.querySelector<HTMLElement>('[data-index="61"]');
    const top = Number(/translateY\(([-\d.]+)px\)/.exec(first?.style.transform ?? '')?.[1]);
    expect(top).toBeGreaterThanOrEqual(grid.scrollTop);
    expect(top).toBeLessThan(grid.scrollTop + 600);
  });

  it('옮겨 간 덩어리의 행만 표시하고, 옮기면 따라가며, 스크롤로는 바뀌지 않는다', async () => {
    const { grid, move } = await open('split', true);
    expect(marked(grid)).toEqual([78]);
    await move(1);
    expect(marked(grid)).toEqual([83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94]);
    act(() => {
      grid.scrollTop = 82 * 20;
      fireEvent.scroll(grid);
    });
    await flush();
    expect(marked(grid)).toEqual([83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94]);
    await move(-1);
    expect(marked(grid)).toEqual([78]);
  });

  it('변경이 없으면 표시하지 않고, 변경 위치 띠에는 현재 덩어리 표시가 하나다', async () => {
    const grid = await show(diffOf());
    expect(marked(grid)).toEqual([]);
    cleanup();
    const { move } = await open('unified', true);
    const strip = screen.getByRole('navigation', { name: S.diff.changeOverview });
    const current = () => strip.parentElement?.querySelectorAll<HTMLElement>('[data-current-mark]');
    expect(current()).toHaveLength(1);
    const before = current()?.[0]?.style.top;
    await move(1);
    expect(current()).toHaveLength(1);
    expect(current()?.[0]?.style.top).not.toBe(before);
  });
});

describe('현재 파일 편집이 편집기에서 보일 줄 (editTarget)', () => {
  it.each(['unified', 'split'] as const)(
    '%s: 옮겨 간 덩어리가 보이면 그 첫 줄을 가운데, 스크롤해 벗어나면 화면 맨 위 줄을 맨 위에 둔다',
    async (mode) => {
      const { grid, nav, move } = await open(mode, true);
      // 처음 열면 ① 의 첫 행(옛 78 → 새 78)
      expect(nav()?.editTarget()).toEqual({ line: 78, align: 'center' });
      // F7 로 ② (옛 83~94 → 새 83~86): 첫 행이 지운 줄이어도 새 파일의 그 자리 줄이다
      await move(1);
      expect(nav()?.editTarget()).toEqual({ line: 83, align: 'center' });
      // 덩어리가 아직 화면 안이면 조금 스크롤해도 그대로다
      act(() => {
        grid.scrollTop += 100;
        fireEvent.scroll(grid);
      });
      await flush();
      expect(nav()?.editTarget()).toEqual({ line: 83, align: 'center' });
      // 200행이 맨 위가 되도록 스크롤하면 그 행의 새 줄이 편집기 맨 위로 간다 (덩어리 뒤 행 100 = 새 87번 줄)
      const top = mode === 'unified' ? 200 : 195;
      act(() => {
        grid.scrollTop = top * 20;
        fireEvent.scroll(grid);
      });
      await flush();
      expect(nav()?.editTarget()).toEqual({ line: 187, align: 'start' });
    },
  );

  it('스크롤해도 탐색 손잡이를 다시 등록하지 않는다 (누를 때 계산한다)', async () => {
    const ready = vi.fn((_el: HTMLElement, _nav: DiffNavigation) => () => {});
    const { diff, document } = twoChunks();
    render(
      <DiffView
        diff={diff}
        document={document}
        path="a.txt"
        mode="unified"
        fullFile
        initialHeight={600}
        onNavigationReady={ready}
      />,
    );
    await flush();
    const calls = ready.mock.calls.length;
    const grid = scroller();
    // 맨 위를 80행(① 바로 뒤 문맥, 새 79번 줄)으로: ①(78행)은 벗어났지만 덩어리 차례는 그대로다
    act(() => {
      grid.scrollTop = 80 * 20;
      fireEvent.scroll(grid);
    });
    await settle();
    expect(ready.mock.calls.length).toBe(calls);
    expect(ready.mock.lastCall?.[1].editTarget()).toEqual({ line: 79, align: 'start' });
  });
});

describe('변경 위치 띠는 누른 높이에 가장 가까운 덩어리로 간다 (L-1)', () => {
  it('가운데가 가장 가까운 표시를 고르고, 같으면 앞 덩어리다', () => {
    // 300행 문서의 10·12·14행 (띠 100px → 표시 가운데 5.83·6.5·7.17px — 표시 높이 5px 보다 촘촘하다)
    expect(nearestChunk([10, 12, 14], 300, 100, 5.8)).toBe(10);
    expect(nearestChunk([10, 12, 14], 300, 100, 6.5)).toBe(12);
    expect(nearestChunk([10, 12, 14], 300, 100, 7.2)).toBe(14);
    expect(nearestChunk([10, 12, 14], 300, 100, 0)).toBe(10);
    expect(nearestChunk([10, 12, 14], 300, 100, 100)).toBe(14);
    expect(nearestChunk([0, 30], 300, 100, (0 + 10) / 2 + 2.5)).toBe(0);
    expect(nearestChunk([], 300, 100, 50)).toBeUndefined();
  });

  /** 띠를 `height` px 로 보이게 하고 그 높이를 누른다 (jsdom 은 배치가 없다) */
  function stripOf(height: number) {
    const nav = screen.getByRole('navigation', { name: S.diff.changeOverview });
    nav.getBoundingClientRect = () =>
      ({ top: 100, bottom: 100 + height, height, left: 0, right: 12, width: 12 }) as DOMRect;
    return {
      nav,
      press: async (y: number) => {
        fireEvent.click(nav, { clientY: 100 + y, detail: 1 });
        await flush();
      },
    };
  }

  it('촘촘해 표시가 겹쳐도 각 덩어리 표시의 가운데를 누르면 그 덩어리로 간다', async () => {
    // 구간 40개 (머리·문맥·삭제·추가 4행씩, 덩어리 첫 행 2·6·10…, 160행) → 띠 100px 에서 표시 간격 2.5px
    const ready = vi.fn((_el: HTMLElement, _nav: DiffNavigation) => () => {});
    const hunks = Array.from({ length: 40 }, (_, i) => hunk(1 + i * 10, 1));
    render(
      <DiffView
        diff={diffOf(...hunks)}
        path="a.txt"
        mode="unified"
        fullFile={false}
        initialHeight={600}
        onNavigationReady={ready}
      />,
    );
    await flush();
    const { press } = stripOf(100);
    for (const ordinal of [2, 3, 20, 40, 1]) {
      const row = 2 + (ordinal - 1) * 4;
      await press((row / 160) * 100 + 2.5);
      expect(ready.mock.lastCall?.[1].current).toBe(ordinal);
    }
  });

  it('성긴 문서는 전과 같고, 표시 사이 빈 곳은 가까운 쪽, 키보드로 누른 단추는 그 단추의 덩어리로 간다', async () => {
    const { nav, move } = await open('unified', false);
    // 변경 주변 29행, 덩어리 4·10 → 띠 100px 에서 가운데 16.3·37px
    const { press } = stripOf(100);
    await press(37);
    expect(nav()?.current).toBe(2);
    await press(16);
    expect(nav()?.current).toBe(1);
    await press(25);
    expect(nav()?.current).toBe(1);
    await press(32);
    expect(nav()?.current).toBe(2);
    // 키보드(Enter·Space 의 click 은 detail 0)는 누른 높이와 상관없이 그 단추의 덩어리
    const buttons = within(
      screen.getByRole('navigation', { name: S.diff.changeOverview }),
    ).getAllByRole('button');
    fireEvent.click(buttons[0] as Element, { detail: 0, clientY: 137 });
    await flush();
    expect(nav()?.current).toBe(1);
    expect(await move(1)).toBe(true);
    expect(nav()?.current).toBe(2);
  });
});
