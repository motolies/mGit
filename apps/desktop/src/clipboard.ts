import { S, writeClipboardText } from '@mgit/ui';
import { useCallback } from 'react';
import { useAppStore } from './store/app-store-instance';
import { useWorkWindow } from './work-context';

/** 경로나 선택한 본문을 오류 메시지에 노출하지 않는다. */
export function notifyCopyFailure() {
  useAppStore.getState().notice({ kind: 'error', title: S.textContext.copyFailed });
}

/** 메뉴가 닫히며 포커스가 바뀌어도 원래 작업 창에서 복사한다. */
export function useCopyText() {
  const { document } = useWorkWindow().window;
  return useCallback(
    (text: string) => {
      void writeClipboardText(document, text).catch(notifyCopyFailure);
    },
    [document],
  );
}
