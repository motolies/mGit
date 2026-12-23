import type { ZoomState } from './use-image-zoom';

const views = new Map<string, ZoomState>();

/** 화면을 떠난 그림의 배율·위치. 실행 중에만 보관하므로 앱을 다시 켜면 맞춤으로 시작한다 */
export function imageViewState(key: string): ZoomState | undefined {
  return views.get(key);
}

/** 화면을 떠날 때의 배율·위치를 적어 둔다 */
export function saveImageViewState(key: string, state: ZoomState): void {
  views.set(key, state);
}
