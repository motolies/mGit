import type { WorkWindowBounds } from '@mgit/ipc';
import { createContext, useContext } from 'react';

/** WebKit이 보고하지 않는 네이티브 창의 바깥 영역(논리 좌표) */
export interface WorkWindow {
  bounds?: WorkWindowBounds;
  id: string;
  window: Window;
}
export const mainWorkWindow: WorkWindow = { id: 'main', window };
export const WorkContext = createContext(mainWorkWindow);
let focused = mainWorkWindow;
let preparing = false;

/** 현재 트리를 그리는 창 */
export function useWorkWindow() {
  return useContext(WorkContext);
}
/** 찾기 창에서 돌아갈 작업 창 */
export function focusedWorkWindow() {
  return focused.window;
}
/** 네이티브 포커스와 키 입력 대상을 맞춘다 */
export function setFocusedWorkWindow(next: WorkWindow) {
  focused = next;
}
/** 찾기 창이 작업 창 예약을 소비하지 않게 한다 */
export function isPreparingWorkWindow() {
  return preparing;
}
export function setPreparingWorkWindow(value: boolean) {
  preparing = value;
}
