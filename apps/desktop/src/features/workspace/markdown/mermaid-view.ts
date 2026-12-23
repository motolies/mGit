/** 가로·세로 크기 (px) */
export interface Size {
  width: number;
  height: number;
}

/** 뷰어가 보이는 상태: 배율(1 = 고유 크기)과 스크롤 위치 (px, 소수까지) */
export interface View {
  scale: number;
  left: number;
  top: number;
}

/** 보이는 영역 왼쪽 위를 기준으로 한 지점 (px) */
export interface Point {
  x: number;
  y: number;
}

/** 배율의 하한과 상한 */
export interface ScaleRange {
  min: number;
  max: number;
}

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 4;

/** 범위를 정하지 않았을 때의 10~400% */
const DEFAULT_RANGE: ScaleRange = { min: MIN_SCALE, max: MAX_SCALE };

/** 맞춤이 작은 차트를 키우는 한도 */
const FIT_MAX_SCALE = 2;

/** 맞춤에서 차트와 테두리 사이에 남기는 여백 (한쪽, px) */
const FIT_MARGIN = 16;

/** 단추·키가 오가는 배율. 범위의 상한을 넘는 단계는 쓰지 않는다 */
const STEPS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 8, 16, 32] as const;

/** 휠 한 번이 배율에 주는 몫. 휠 마우스의 큰 값은 잘라 한 칸에 너무 크게 바뀌지 않게 한다 */
const WHEEL_LIMIT = 40;
const WHEEL_DIVISOR = 150;

/** 줄·쪽 단위 휠 값을 px 로 바꾸는 크기 */
const LINE_PX = 16;
const PAGE_PX = 400;

/** 전체가 보이는 배율. 작은 이미지는 한도(없으면 200%)까지만 키운다 */
export function fitScale(image: Size, viewport: Size, max = FIT_MAX_SCALE): number {
  const scale = Math.min(
    (viewport.width - FIT_MARGIN * 2) / image.width,
    (viewport.height - FIT_MARGIN * 2) / image.height,
  );
  return Number.isFinite(scale) && scale > 0 ? Math.min(scale, max) : 1;
}

/** 범위(없으면 10~400%)로 자른다. 맞춤이 하한보다 작은 큰 이미지는 맞춤까지 줄일 수 있다 */
export function clampScale(scale: number, fit: number, range = DEFAULT_RANGE): number {
  return Math.min(range.max, Math.max(Math.min(fit, range.min), scale));
}

/** 한 축에서 이미지가 보이는 영역 가운데에 놓일 때의 앞 여백 (넘치면 0) */
function offset(image: number, viewport: number, scale: number): number {
  return Math.max(0, (viewport - image * scale) / 2);
}

/** 한 축의 스크롤 위치를 지점 아래의 이미지 좌표가 움직이지 않게 다시 정한다 */
function keepPoint(
  scroll: number,
  point: number,
  image: number,
  viewport: number,
  from: number,
  to: number,
): number {
  const at = (scroll + point - offset(image, viewport, from)) / from;
  const next = at * to + offset(image, viewport, to) - point;
  return Math.min(Math.max(0, image * to - viewport), Math.max(0, next));
}

/** 지점 아래를 그대로 두고 배율을 바꾼다 (스크롤 끝에서는 끝에 맞춘다) */
export function zoomAt(view: View, scale: number, point: Point, image: Size, viewport: Size): View {
  return {
    scale,
    left: keepPoint(view.left, point.x, image.width, viewport.width, view.scale, scale),
    top: keepPoint(view.top, point.y, image.height, viewport.height, view.scale, scale),
  };
}

/** 한 단계 크거나 작은 배율. 단계 밖이면 절반·최대로 간다 (자르기는 clampScale 이 한다) */
export function stepScale(scale: number, direction: 1 | -1, range = DEFAULT_RANGE): number {
  const steps = STEPS.filter((step) => step <= range.max);
  return direction > 0
    ? (steps.find((step) => step > scale * 1.001) ?? range.max)
    : (steps.findLast((step) => step < scale * 0.999) ?? scale / 2);
}

/** 확대 휠 한 번 뒤의 배율 (위로 굴리면 커진다) */
export function wheelScale(scale: number, deltaY: number, deltaMode: number): number {
  const pixels = deltaY * (deltaMode === 1 ? LINE_PX : deltaMode === 2 ? PAGE_PX : 1);
  return scale * Math.exp(-Math.min(WHEEL_LIMIT, Math.max(-WHEEL_LIMIT, pixels)) / WHEEL_DIVISOR);
}

/** 화면에 보이는 배율 (%) */
export function scalePercent(scale: number): number {
  return Math.max(1, Math.round(scale * 100));
}
