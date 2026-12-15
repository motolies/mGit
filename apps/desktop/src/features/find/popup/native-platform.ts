// 찾기 창을 Tauri 의 OS 창으로 연다. 창은 `window.open` 요청을 받은 Rust(`find_window.rs`)가 메인 창 위에 만든다.
import type { IpcClient } from '@mgit/ipc';
import { isPreparingWorkWindow } from '../../../work-context';
import type { PopupPlatform } from './popup-window';

/** 창이 사라졌다는 알림을 기다리는 시간 */
const CLOSE_WAIT_MS = 1500;

/** 쓸 수 있는 클라이언트의 일부 */
type Client = Pick<
  IpcClient,
  'findWindowShow' | 'findWindowClose' | 'findWindowRestack' | 'mainWindowFocus'
>;

/** 네이티브 창. 새로 고치기 전에 열려 있던 창은 없앤다 */
export async function nativePopup(client: Client): Promise<PopupPlatform> {
  const { listen } = await import('@tauri-apps/api/event');
  const report = (cause: unknown) => console.error('find window', cause);
  let closedByUser: () => void = () => {};
  let blurred: () => void = () => {};
  let closing: (() => void) | null = null;
  await listen('mgit-find-window-closed', () => {
    if (closing) closing();
    else closedByUser();
  });
  await listen('mgit-find-window-blurred', () => blurred());
  const close = async () => {
    const gone = new Promise<void>((resolve) => {
      closing = resolve;
      setTimeout(resolve, CLOSE_WAIT_MS);
    });
    try {
      if (await client.findWindowClose()) await gone;
    } catch (cause) {
      report(cause);
    }
    closing = null;
  };
  await close();
  // 찾기 창을 쓰는 중에 메인을 최소화하면 포커스가 바뀌지 않아, 메인이 보이는지가 바뀐 것도 알린다
  document.addEventListener('visibilitychange', () => {
    void client.findWindowRestack().catch(report);
  });
  return {
    // 이름을 붙이지 않는다: 막 닫은 같은 이름의 창을 웹뷰가 되돌려 주면 사라진 창에 그리게 된다
    open: () => (isPreparingWorkWindow() ? null : window.open('about:blank', '_blank', 'popup')),
    show: () => void client.findWindowShow().catch(report),
    close,
    raiseMain: () => void client.mainWindowFocus().catch(report),
    onClosed: (listener) => {
      closedByUser = listener;
    },
    onBlurred: (listener) => {
      blurred = listener;
    },
  };
}
