import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import {
  TabListMenu,
  useRevealActiveTab,
  useWheelToHorizontal,
} from '../components/tab-navigation';

/** 탭 선택과 가로 노출만 분리해서 검사한다. */
function Fixture({ active }: { active: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useRevealActiveTab(ref, active);
  return (
    <>
      <button type="button">outside</button>
      <div ref={ref} data-testid="viewport">
        <button type="button" role="tab" aria-selected={active === 'a'}>
          a
        </button>
        <button type="button" role="tab" aria-selected={active === 'b'}>
          b
        </button>
      </div>
    </>
  );
}
/** 제목 앞에 핀이 있는 탭 칸. 자리(`position`)만 바뀌어도 다시 드러내는지 본다 */
function CellFixture({ position }: { position: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useRevealActiveTab(ref, 'a', position);
  return (
    <div ref={ref} data-testid="viewport">
      <div data-cell>
        <button type="button">pin</button>
        <button type="button" role="tab" aria-selected>
          a
        </button>
      </div>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('외부 명령으로 활성 탭이 바뀌면 가로로 드러내며 본문 포커스는 유지한다', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const left = this.textContent === 'b' ? 240 : 0;
    return {
      left,
      right: left + 100,
      top: 0,
      bottom: 30,
      width: 100,
      height: 30,
      x: left,
      y: 0,
      toJSON: () => ({}),
    };
  });
  const { rerender } = render(<Fixture active="a" />);
  const origin = screen.getByText('outside');
  origin.focus();
  rerender(<Fixture active="b" />);
  expect(screen.getByTestId('viewport').scrollLeft).toBe(240);
  expect(document.activeElement).toBe(origin);
});

it('제목이 아니라 탭 칸 전체를 드러내고, 활성 탭의 자리만 바뀌어도 다시 드러낸다', () => {
  let cellLeft = 0;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    // 줄 0~100, 칸 폭 60, 제목은 칸 안에서 30 뒤
    const left = this.matches('[data-cell]')
      ? cellLeft
      : this.matches('button')
        ? cellLeft + 30
        : 0;
    const width = this.matches('[data-cell]') ? 60 : this.matches('button') ? 30 : 100;
    return new DOMRect(left, 0, width, 30);
  });
  const { rerender } = render(<CellFixture position={3} />);
  const viewport = screen.getByTestId('viewport');
  viewport.scrollLeft = 200;
  cellLeft = -200;
  rerender(<CellFixture position={0} />);
  expect(viewport.scrollLeft).toBe(0);
});

/** 여러 줄로 넘기는 탭 줄 */
function RowsFixture({ vertical }: { vertical: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useRevealActiveTab(ref, 'a', 0, vertical);
  return (
    <div ref={ref} data-testid="viewport">
      <button type="button" role="tab" aria-selected>
        a
      </button>
    </div>
  );
}

it('여러 줄이면 넘친 세로도 드러내고, 한 줄이면 세로를 건드리지 않는다', () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.matches('button') ? new DOMRect(0, 90, 50, 29) : new DOMRect(0, 0, 100, 60);
  });
  const { rerender } = render(<RowsFixture vertical={false} />);
  expect(screen.getByTestId('viewport').scrollTop).toBe(0);
  rerender(<RowsFixture vertical />);
  expect(screen.getByTestId('viewport').scrollTop).toBe(59);
});

/** 세로 휠을 가로 이동으로 바꾸는 줄 */
function WheelFixture() {
  const ref = useRef<HTMLDivElement>(null);
  useWheelToHorizontal(ref, true);
  return <div ref={ref} data-testid="viewport" />;
}

it('넘친 줄에서 세로 휠만 가로 이동으로 바꾸고, 가로 휠·수정키·넘치지 않은 줄은 건드리지 않는다', () => {
  const { unmount } = render(<WheelFixture />);
  const box = screen.getByTestId('viewport');
  let width = 500;
  Object.defineProperties(box, { scrollWidth: { get: () => width }, clientWidth: { value: 100 } });
  /** 휠 한 번 → [막았는지, 가로 자리] */
  const wheel = (init: WheelEventInit) => {
    box.scrollLeft = 50;
    const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });
    box.dispatchEvent(event);
    return [event.defaultPrevented, box.scrollLeft];
  };
  expect(wheel({ deltaY: 20 })).toEqual([true, 70]);
  expect(wheel({ deltaY: -20 })).toEqual([true, 30]);
  expect(wheel({ deltaY: 20, deltaX: 5 })).toEqual([true, 70]);
  expect(wheel({ deltaY: 2, deltaMode: WheelEvent.DOM_DELTA_LINE })).toEqual([true, 82]);
  expect(wheel({ deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_PAGE })).toEqual([true, 150]);
  expect(wheel({ deltaX: 20 })).toEqual([false, 50]);
  expect(wheel({ deltaY: 5, deltaX: 20 })).toEqual([false, 50]);
  for (const key of ['shiftKey', 'ctrlKey', 'metaKey', 'altKey']) {
    expect(wheel({ deltaY: 20, [key]: true }), key).toEqual([false, 50]);
  }
  width = 100;
  expect(wheel({ deltaY: 20 })).toEqual([false, 50]);
  width = 500;
  unmount();
  expect(wheel({ deltaY: 20 })).toEqual([false, 50]);
});

it('열린 탭 메뉴에는 생략되지 않은 제목이 있고 선택한 문서로 이동한다', async () => {
  const select = vi.fn();
  render(
    <TabListMenu
      label="All tabs"
      items={[
        { id: 'a', title: 'first / full path' },
        { id: 'b', title: 'second / full path' },
      ]}
      active="a"
      select={select}
    />,
  );
  fireEvent.keyDown(screen.getByRole('button', { name: 'All tabs' }), { key: 'ArrowDown' });
  const target = await screen.findByRole('menuitemradio', { name: 'second / full path' });
  fireEvent.click(target);
  expect(select).toHaveBeenCalledWith('b');
});
