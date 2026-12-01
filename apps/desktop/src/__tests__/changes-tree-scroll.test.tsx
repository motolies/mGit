import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRovingToolbar } from '../components/roving';
import { revealTreeRowVertically } from '../components/tree-width';

// 옆으로 스크롤하는 트리의 공용 부품: 키 이동이 가로 위치를 건드리지 않는 것을 지킨다.

/** 세로 자리만 있는 상자 */
const box = (top: number, height: number) => new DOMRect(0, top, 100, height);

/** `focus()` 호출마다 요소와 받은 인자를 적는다 (실제 포커스도 준다) */
function spyFocus() {
  const calls: [string, FocusOptions | undefined][] = [];
  const real = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions,
  ) {
    calls.push([this.dataset.path ?? this.textContent?.trim() ?? '', options]);
    real.call(this, options);
  });
  return calls;
}

/** 단추 둘짜리 묶음 */
function Group({ focus }: { focus?: (el: HTMLElement) => void }) {
  const roving = useRovingToolbar<HTMLDivElement>('horizontal', focus ? { focus } : {});
  return (
    <div role="toolbar" ref={roving.ref} onFocus={roving.onFocus} onKeyDown={roving.onKeyDown}>
      <button type="button">a</button>
      <button type="button">b</button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('움직이는 tabindex 의 포커스 방법 (useRovingToolbar.focus)', () => {
  it('주지 않으면 전처럼 인자 없이 focus() 하고, 주면 그 방법만 쓴다', () => {
    const calls = spyFocus();
    render(<Group />);
    screen.getByText('a').focus();
    calls.length = 0;
    fireEvent.keyDown(screen.getByText('a'), { key: 'ArrowRight' });
    expect(calls).toEqual([['b', undefined]]);
    cleanup();
    const focus = vi.fn();
    render(<Group focus={focus} />);
    screen.getByText('a').focus();
    calls.length = 0;
    fireEvent.keyDown(screen.getByText('a'), { key: 'ArrowRight' });
    expect(focus.mock.calls).toEqual([[screen.getByText('b')]]);
    expect(calls).toEqual([]);
  });
});

describe('행을 세로로만 보이게 하기 (revealTreeRowVertically)', () => {
  /** 위 100·높이 200 인 영역과 그 안의 행 */
  function place(rowTop: number) {
    const area = document.createElement('div');
    const row = document.createElement('div');
    area.getBoundingClientRect = () => box(100, 200);
    row.getBoundingClientRect = () => box(rowTop, 22);
    area.scrollTop = 500;
    area.scrollLeft = 70;
    return { area, row };
  }

  it('가리는 높이를 주지 않으면 전과 같다: 보이면 그대로, 위·아래로 나가면 그 끝에 맞춘다. 가로는 건드리지 않는다', () => {
    for (const [top, scrollTop] of [
      [100, 500],
      [278, 500],
      [90, 490],
      [290, 512],
    ] as const) {
      const { area, row } = place(top);
      revealTreeRowVertically(area, row);
      expect([area.scrollTop, area.scrollLeft]).toEqual([scrollTop, 70]);
    }
  });

  it('위에 붙은 머리와 아래 가로 스크롤바에 가린 행도 드러낸다', () => {
    for (const [top, scrollTop] of [
      [130, 500],
      [120, 490],
      [264, 501],
      [262, 500],
    ] as const) {
      const { area, row } = place(top);
      revealTreeRowVertically(area, row, { top: 30, bottom: 15 });
      expect([area.scrollTop, area.scrollLeft]).toEqual([scrollTop, 70]);
    }
  });
});
