// 배율 스크롤 계산. 줄 수 × 줄 높이가 브라우저의 요소 높이 한계(WebKit 약 3,355만 px)를 넘을 수 있어 안쪽 상자의 높이를
// 상한으로 묶는다. 위치는 두 좌표로 다룬다 — `top` 은 파일 전체를 실제 높이로 펼쳤을 때 화면 위 끝의 위치(px), `scroll` 은
// 스크롤 영역의 `scrollTop`. 상한을 넘지 않으면 둘은 같은 값이다.

/** 안쪽 상자 높이의 상한 (px) */
export const MAX_BOX_HEIGHT = 8_000_000;

/** 스크롤 영역의 크기 */
export interface ScrollGeometry {
  lines: number;
  lineHeight: number;
  /** 보이는 높이 (px) */
  viewport: number;
}

/** 안쪽 상자의 높이 */
export function boxHeight(lines: number, lineHeight: number): number {
  return Math.min(lines * lineHeight, MAX_BOX_HEIGHT);
}

/** 높이가 상한에 묶여 스크롤 위치를 비례로 옮겨야 하는지 */
export function isScaled(lines: number, lineHeight: number): boolean {
  return lines * lineHeight > MAX_BOX_HEIGHT;
}

/** `top` 의 최댓값 (마지막 줄이 화면 아래 끝에 닿는 자리) */
export function maxTop({ lines, lineHeight, viewport }: ScrollGeometry): number {
  return Math.max(0, lines * lineHeight - viewport);
}

/** `scrollTop` 의 최댓값 */
function maxScroll({ lines, lineHeight, viewport }: ScrollGeometry): number {
  return Math.max(0, boxHeight(lines, lineHeight) - viewport);
}

/** `top` 을 범위 안으로 맞춘다 */
export function clampTop(top: number, geometry: ScrollGeometry): number {
  return Math.min(Math.max(top, 0), maxTop(geometry));
}

/** 전체 위치 → 스크롤 위치 */
export function scrollOfTop(top: number, geometry: ScrollGeometry): number {
  const at = clampTop(top, geometry);
  if (!isScaled(geometry.lines, geometry.lineHeight)) return at;
  return (at / maxTop(geometry)) * maxScroll(geometry);
}

/** 스크롤 위치 → 전체 위치. 브라우저가 스크롤 위치를 정수로 깎아도 맨 끝에서는 맨 끝 줄이 나온다 */
export function topOfScroll(scroll: number, geometry: ScrollGeometry): number {
  if (!isScaled(geometry.lines, geometry.lineHeight)) return clampTop(scroll, geometry);
  const max = maxScroll(geometry);
  if (scroll >= max - 1) return maxTop(geometry);
  return clampTop((scroll / max) * maxTop(geometry), geometry);
}

/** 그릴 줄 범위 (양 끝 포함, 줄이 없으면 last 가 first 보다 작다). 위아래로 `overscan` 줄을 더 그린다 */
export function visibleRange(
  top: number,
  { lines, lineHeight, viewport }: ScrollGeometry,
  overscan: number,
): { first: number; last: number } {
  return {
    first: Math.max(0, Math.min(Math.floor(top / lineHeight), lines) - overscan),
    last: Math.min(lines - 1, Math.ceil((top + viewport) / lineHeight) + overscan),
  };
}

/** 그 줄이 화면 세로 가운데에 오는 전체 위치 */
export function centerTop(line: number, geometry: ScrollGeometry): number {
  return clampTop(
    line * geometry.lineHeight - (geometry.viewport - geometry.lineHeight) / 2,
    geometry,
  );
}
