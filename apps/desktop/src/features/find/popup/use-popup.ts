import { useEffect, useSyncExternalStore } from 'react';
import { findPopup, type PopupState } from './popup-window';

/** `visible` 에 맞춰 찾기 창의 OS 창을 여닫고 지금 상태를 준다. 사용자가 창을 닫으면 `onLost` 를 부른다 */
export function usePopup(visible: boolean, onLost: () => void): PopupState {
  const state = useSyncExternalStore(findPopup.subscribe, findPopup.getState);
  // 다시 마운트(언어 변경 등)에는 창을 그대로 두므로 정리에서 닫지 않는다
  useEffect(() => {
    if (visible) findPopup.open();
    else findPopup.close();
  }, [visible]);
  useEffect(() => findPopup.onLost(onLost), [onLost]);
  return state;
}
