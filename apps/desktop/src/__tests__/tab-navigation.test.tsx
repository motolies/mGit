import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { TabListMenu, useRevealActiveTab } from '../components/tab-navigation';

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
