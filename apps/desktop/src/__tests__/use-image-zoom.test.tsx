import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type ImageZoom,
  type ImageZoomOptions,
  useImageZoom,
} from '../features/workspace/image/use-image-zoom';
import { clampScale, fitScale, stepScale } from '../features/workspace/markdown/mermaid-view';

const WIDE = { min: 0.1, max: 32 };

/** jsdom 에는 배치가 없다. 보이는 영역 832×632, 이미지 1600×600 (맞춤 50%) */
const NATURAL = { width: 1600, height: 600 };
beforeEach(() => {
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(832);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(632);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Props = Omit<ImageZoomOptions, 'viewport' | 'image'>;

/** 훅을 쓰는 가장 작은 뷰어. 그릴 때마다 돌려받은 값을 밖에 알린다 */
function Viewer({ onZoom, ...props }: Props & { onZoom: (zoom: ImageZoom) => void }) {
  const viewport = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  onZoom(useImageZoom({ viewport, image, ...props }));
  return (
    <div ref={viewport} data-testid="viewport">
      <img ref={image} alt="견본" />
    </div>
  );
}

/** 뷰어를 그리고 훅의 마지막 값과 조작을 돌려준다 */
function setup(initial: Props) {
  const latest: { current: ImageZoom | null } = { current: null };
  const onZoom = (zoom: ImageZoom) => {
    latest.current = zoom;
  };
  const { rerender } = render(<Viewer {...initial} onZoom={onZoom} />);
  const zoom = () => latest.current as ImageZoom;
  return {
    zoom,
    run: (action: (zoom: ImageZoom) => void) => act(() => action(zoom())),
    update: (props: Props) => rerender(<Viewer {...props} onZoom={onZoom} />),
    viewport: screen.getByTestId('viewport'),
    image: screen.getByRole('img'),
  };
}

describe('배율 범위 인자', () => {
  it('넓은 범위에서는 4 배 위의 단계로 이어지고 상한에서 멈춘다', () => {
    expect([3, 4, 8, 16, 32].map((scale) => stepScale(scale, 1, WIDE))).toEqual([4, 8, 16, 32, 32]);
    expect([32, 16, 8, 4].map((scale) => stepScale(scale, -1, WIDE))).toEqual([16, 8, 4, 3]);
    expect(stepScale(8, 1, { min: 0.1, max: 10 })).toBe(10);
    expect(clampScale(100, 1, WIDE)).toBe(32);
    expect(clampScale(0.01, 1, WIDE)).toBe(0.1);
  });

  it('범위를 주지 않으면 4 배 위의 단계를 쓰지 않는다', () => {
    expect(stepScale(4, 1)).toBe(4);
    expect(stepScale(9, 1)).toBe(4);
    expect(stepScale(9, -1)).toBe(4);
    expect(stepScale(4, -1)).toBe(3);
  });

  it('맞춤 한도가 1 이면 작은 이미지를 키우지 않는다', () => {
    const viewport = { width: 832, height: 632 };
    expect(fitScale({ width: 16, height: 16 }, viewport, 1)).toBe(1);
    expect(fitScale(NATURAL, viewport, 1)).toBe(0.5);
  });
});

describe('이미지 확대 훅', () => {
  it('넓은 범위에서 단계 확대가 3200% 까지 가고, 범위 밖 값은 잘린다', () => {
    const { zoom, run, image } = setup({ natural: NATURAL, range: WIDE });
    run((it) => it.zoomTo(4));
    run((it) => it.step(1));
    expect(zoom().percent).toBe(800);
    for (let i = 0; i < 5; i += 1) run((it) => it.step(1));
    expect(zoom().scale).toBe(32);
    expect(image.style.width).toBe('51200px');
    run((it) => it.zoomTo(100));
    expect(zoom().scale).toBe(32);
    run((it) => it.zoomTo(0.001));
    expect(zoom().scale).toBe(0.1);
  });

  it('휠과 핀치도 넓은 범위를 따른다', () => {
    const { zoom, run, viewport } = setup({ natural: NATURAL, range: WIDE });
    run((it) => it.zoomTo(4));
    fireEvent.wheel(viewport, { deltaY: -40, ctrlKey: true });
    expect(zoom().scale).toBeGreaterThan(4);
    run((it) => it.zoomTo(4));
    const gesture = (type: string, scale: number) =>
      fireEvent(
        viewport,
        Object.assign(new Event(type, { cancelable: true }), { scale, clientX: 0, clientY: 0 }),
      );
    gesture('gesturestart', 1);
    gesture('gesturechange', 3);
    gesture('gestureend', 3);
    expect(zoom().scale).toBe(12);
  });

  it('맞춤과 100% 를 오가고, 100% 는 누른 지점을 지킨다', () => {
    const { zoom, run, viewport } = setup({ natural: NATURAL });
    expect([zoom().percent, zoom().fitted, zoom().touched.current]).toEqual([50, true, false]);
    // 맞춤에서 지점 616 은 이미지 1200 자리다 (앞 여백 16)
    run((it) => it.toggleFit({ x: 616, y: 316 }));
    expect([zoom().percent, zoom().fitted, zoom().touched.current]).toEqual([100, false, true]);
    expect(viewport.scrollLeft).toBe(1200 - 616);
    run((it) => it.toggleFit());
    expect([zoom().percent, zoom().fitted, viewport.scrollLeft]).toEqual([50, true, 0]);
  });

  it('작은 이미지는 맞춤 한도에 따라 100% 로 둔다', () => {
    const { zoom } = setup({ natural: { width: 16, height: 16 }, fitMax: 1 });
    expect([zoom().percent, zoom().fitted]).toEqual([100, true]);
  });

  it('고유 크기를 알기 전에는 배율을 바꾸지 않고, 알게 되면 맞춘다', () => {
    const { zoom, run, update } = setup({ natural: null });
    run((it) => it.zoomTo(3));
    expect([zoom().scale, zoom().fitted]).toEqual([1, true]);
    update({ natural: NATURAL });
    expect(zoom().percent).toBe(50);
  });

  it('고유 크기가 바뀌어도 기본은 배율과 스크롤을 지킨다', () => {
    const { zoom, run, update, viewport, image } = setup({ natural: NATURAL });
    run((it) => it.zoomTo(1.25));
    viewport.scrollLeft = 210;
    viewport.scrollTop = 90;
    // 다시 읽는 동안 크기를 모르는 때가 있어도 이어진다
    update({ natural: null });
    update({ natural: { width: 1800, height: 700 } });
    expect([zoom().percent, zoom().fitted]).toEqual([125, false]);
    expect(image.style.width).toBe('2250px');
    expect([viewport.scrollLeft, viewport.scrollTop]).toEqual([210, 90]);
  });

  it('`fit` 이면 고유 크기가 바뀔 때 맞춤으로 되돌리고, 같은 크기의 새 객체는 무시한다', () => {
    const { zoom, run, update } = setup({ natural: NATURAL, onNaturalChange: 'fit' });
    run((it) => it.zoomTo(2));
    update({ natural: { ...NATURAL }, onNaturalChange: 'fit' });
    expect([zoom().percent, zoom().fitted]).toEqual([200, false]);
    update({ natural: { width: 3200, height: 600 }, onNaturalChange: 'fit' });
    expect([zoom().percent, zoom().fitted]).toEqual([25, true]);
  });
});
