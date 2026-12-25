import { flushSettings, hasPendingSettings } from '@mgit/storage';
import { flushEditorTabSaves } from './store/editor-tabs-persist';
import { guardFileEditorClose } from './store/file-editor-close';
import { fileEditors } from './store/file-editor-store';
import { FocusTier, onFocusRefresh } from './store/focus-refresh';
import { focusedWorkWindow } from './work-context';

/** 네이티브 창 닫기와 앱 종료는 저장 확인을 거친 뒤 창을 파괴하고, 업데이트 재시작은 같은 확인 뒤에 `restart` 를 부른다. */
export async function installFileEditorLifecycle(
  native: boolean,
  closeMain?: () => void,
  flushTabs?: () => Promise<void>,
  restart?: () => Promise<void>,
): Promise<void> {
  // 창으로 돌아오면(포커스 갱신 조율기, G4) 보이는 문서는 원문을 다시 읽고 — 표지 정밀도가 낮은 파일 시스템의 안전망이라 간격
  // 없이 매번 — 뒤 탭 문서는 표지로 검사한 뒤 보일 때 원문을 읽는다. 2초 주기는 파일 표지가 바뀐 것만 읽는다 (N6)
  onFocusRefresh({
    name: 'editor:shown',
    tier: FocusTier.visible,
    gapMs: 0,
    run: () => fileEditors.refreshShown(),
  });
  onFocusRefresh({
    name: 'editor:hidden',
    tier: FocusTier.rest,
    gapMs: 0,
    run: () => fileEditors.refreshHidden(),
  });
  window.setInterval(() => {
    if (focusedWorkWindow().document.visibilityState === 'visible') void fileEditors.refreshAll();
  }, 2000);
  window.addEventListener('beforeunload', (event) => {
    // 기다리던 편집기 탭 저장을 설정에 먼저 넣는다 (아래 확인이 설정 저장 대기를 함께 본다)
    flushEditorTabSaves();
    if (!fileEditors.hasDirty() && !hasPendingSettings()) return;
    event.preventDefault();
    event.returnValue = '';
  });
  if (!native) return;
  const [{ getCurrentWindow }, { listen }] = await Promise.all([
    import('@tauri-apps/api/window'),
    import('@tauri-apps/api/event'),
  ]);
  const current = getCurrentWindow();
  let closing = false;
  /** 저장 확인과 밀린 저장을 마친 뒤 `finish` 를 부른다. 중복 요청(종료·재시작)은 합치고 저장 실패·취소 시 창을 유지한다. */
  const guarded = async (finish: () => Promise<void>) => {
    if (closing) return;
    closing = true;
    try {
      if (await guardFileEditorClose()) {
        flushEditorTabSaves();
        await flushTabs?.();
        await flushSettings();
        await finish();
      }
    } catch (error) {
      window.dispatchEvent(new CustomEvent('mgit-settings-error', { detail: error }));
    } finally {
      closing = false;
    }
  };
  const requestClose = () => guarded(() => current.destroy());
  await current.onCloseRequested((event) => {
    event.preventDefault();
    if (closeMain) closeMain();
    else void requestClose();
  });
  window.addEventListener('mgit-quit', () => void requestClose());
  await listen('mgit-close-requested', () => void requestClose());
  if (restart) await listen('mgit-restart-requested', () => void guarded(restart));
}
