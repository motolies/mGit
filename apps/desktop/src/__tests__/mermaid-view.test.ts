import { describe, expect, it } from 'vitest';
import {
  clampScale,
  fitScale,
  scalePercent,
  stepScale,
  type View,
  wheelScale,
  zoomAt,
} from '../features/workspace/markdown/mermaid-view';

const VIEWPORT = { width: 800, height: 600 };

describe('맞춤 배율', () => {
  it('여백을 남기고 전체가 보이며, 작은 차트는 200% 까지만 키운다', () => {
    expect(fitScale({ width: 1536, height: 400 }, VIEWPORT)).toBe(0.5);
    expect(fitScale({ width: 100, height: 1136 }, VIEWPORT)).toBe(0.5);
    expect(fitScale({ width: 100, height: 50 }, VIEWPORT)).toBe(2);
    expect(fitScale({ width: 76_800, height: 10 }, VIEWPORT)).toBe(0.01);
  });

  it('보이는 영역이나 이미지의 크기를 모르면 100% 다', () => {
    expect(fitScale({ width: 100, height: 100 }, { width: 0, height: 0 })).toBe(1);
    expect(fitScale({ width: 0, height: 0 }, VIEWPORT)).toBe(1);
  });
});

describe('배율의 한도와 단계', () => {
  it('10~400% 이고, 맞춤이 10% 보다 작으면 맞춤이 하한이다', () => {
    expect(clampScale(9, 1)).toBe(4);
    expect(clampScale(0.01, 1)).toBe(0.1);
    expect(clampScale(0.01, 0.04)).toBe(0.04);
    expect(clampScale(0.06, 0.04)).toBe(0.06);
    expect(clampScale(1.3, 1)).toBe(1.3);
  });

  it('단추와 키는 가까운 단계로 간다', () => {
    expect(stepScale(1, 1)).toBe(1.25);
    expect(stepScale(1, -1)).toBe(0.75);
    expect(stepScale(0.57, 1)).toBe(0.75);
    expect(stepScale(0.57, -1)).toBe(0.5);
    expect(stepScale(4, 1)).toBe(4);
    expect(stepScale(0.1, -1)).toBe(0.05);
    expect(stepScale(0.06, 1)).toBe(0.1);
    // 계산 오차가 있는 배율은 같은 단계로 본다
    expect(stepScale(1.0000001, 1)).toBe(1.25);
    expect(stepScale(0.9999999, -1)).toBe(0.75);
  });

  it('휠은 위로 커지고 아래로 작아지며, 왕복하면 돌아오고 큰 값은 잘린다', () => {
    expect(wheelScale(1, -10, 0)).toBeGreaterThan(1);
    expect(wheelScale(1, 10, 0)).toBeLessThan(1);
    expect(wheelScale(wheelScale(1, -10, 0), 10, 0)).toBeCloseTo(1, 10);
    expect(wheelScale(1, -4000, 0)).toBe(wheelScale(1, -40, 0));
    expect(wheelScale(1, -1, 1)).toBe(wheelScale(1, -16, 0));
    expect(wheelScale(1, 1, 2)).toBe(wheelScale(1, 40, 0));
  });

  it('보이는 배율은 1% 이상의 정수다', () => {
    expect(scalePercent(0.574)).toBe(57);
    expect(scalePercent(0.0001)).toBe(1);
  });
});

describe('지점 기준 확대', () => {
  const image = { width: 1000, height: 1000 };
  /** 지점 아래의 이미지 좌표 (한 축) */
  const under = (scroll: number, point: number, size: number, viewport: number, scale: number) =>
    (scroll + point - Math.max(0, (viewport - size * scale) / 2)) / scale;

  it('넘치는 동안 지점 아래의 이미지 좌표가 그대로다', () => {
    const start: View = { scale: 1, left: 120, top: 210 };
    const point = { x: 333, y: 444 };
    let view = start;
    for (const scale of [1.3, 2.2, 4, 3.1, 1.7, 1]) {
      const next = zoomAt(view, scale, point, image, VIEWPORT);
      expect(under(next.left, point.x, 1000, 800, scale)).toBeCloseTo(
        under(view.left, point.x, 1000, 800, view.scale),
        6,
      );
      expect(under(next.top, point.y, 1000, 600, scale)).toBeCloseTo(
        under(view.top, point.y, 1000, 600, view.scale),
        6,
      );
      view = next;
    }
    // 소수 위치를 지니므로 왕복해도 오차가 쌓이지 않는다
    expect(view.left).toBeCloseTo(start.left, 6);
    expect(view.top).toBeCloseTo(start.top, 6);
  });

  it('가운데 놓인 작은 이미지는 남는 여백을 빼고 계산한다', () => {
    // 0.5 배(500px)는 800px 영역 가운데(앞 여백 150)에 있다. 지점 400 은 이미지 500 자리다
    const next = zoomAt({ scale: 0.5, left: 0, top: 0 }, 2, { x: 400, y: 300 }, image, VIEWPORT);
    expect(next).toEqual({ scale: 2, left: 600, top: 700 });
  });

  it('스크롤할 수 있는 범위로 자른다', () => {
    const small = zoomAt({ scale: 2, left: 1200, top: 1400 }, 0.5, { x: 0, y: 0 }, image, VIEWPORT);
    expect(small).toEqual({ scale: 0.5, left: 0, top: 0 });
    const corner = zoomAt(
      { scale: 1, left: 200, top: 400 },
      2,
      { x: 800, y: 600 },
      image,
      VIEWPORT,
    );
    expect(corner).toEqual({ scale: 2, left: 1200, top: 1400 });
  });
});
