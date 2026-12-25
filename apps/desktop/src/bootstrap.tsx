import { createTauriClient } from '@mgit/ipc';
import { installDialogTabCycle, installTextInputDefaults, isMac, S } from '@mgit/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { nativePopup } from './features/find/popup/native-platform';
import { findPopup } from './features/find/popup/popup-window';
import { installFileEditorLifecycle } from './file-editor-lifecycle';
import { dropBlocked, highlightProjectDrop, projectDropTarget, showDropHint } from './project-drop';
import { Root } from './Root';
import { isNativeRuntime } from './runtime';
import { mockRowCount, useAppStore } from './store';
import { fileEditors } from './store/file-editor-store';
import { applyTheme, resolveTheme, watchSystemTheme } from './store/theme';
import { closeShell, flushWindowLayout, focusShell, installWorkWindows } from './work-windows';

/**
 * 앱 진입점. 첫 렌더 전에 화면 언어를 정해 Rust 에 알리고(코어가 만드는 문구가 처음부터 그 언어로 오게), 테마를
 * 적용하고 git 버전을 읽은 뒤 React 루트를 마운트한다
 */
export async function bootstrap(): Promise<void> {
  const container = document.getElementById('root');
  if (!container) {
    throw new Error('#root element not found');
  }

  // 저장된 선호 → (system 이면 OS 로캘, 최대 1초·실패면 영어) → 문구·포맷·<html lang> 적용 → Rust 에 알림.
  // 언어를 알리기 전에 코어를 부르면 그 응답의 문구(.gitignore 템플릿 라벨 등)가 기본 언어로 오므로 bootstrap 보다 먼저 한다
  // 코드 글꼴은 함께 읽기 시작하고 첫 렌더 전에 기다린다 (편집기·터미널이 처음부터 맞는 글자 폭을 잰다, 최대 1초)
  const language = useAppStore.getState().initLanguage();
  const codeFont = useAppStore.getState().initCodeFont(language);
  await language;

  window.addEventListener('mgit-settings-error', (event) => {
    const error = (event as CustomEvent<unknown>).detail;
    useAppStore.getState().notice({
      kind: 'error',
      title: 'UI settings could not be saved',
      message: error instanceof Error ? error.message : String(error),
    });
  });

  // 대화상자의 Tab 이 창 밖(문서)이나 창 자신으로 빠지지 않고 안에서 돌게 한다
  installDialogTabCycle();
  installTextInputDefaults();

  // 시스템 테마 변경은 선호가 system 일 때만 반영한다 (리스너는 앱 수명 동안 1회 등록)
  watchSystemTheme((dark) => {
    if (useAppStore.getState().theme === 'system') {
      applyTheme(resolveTheme('system', dark));
    }
  });
  // 성능 기록기가 켜져 있으면(개발·테스트·목) 편집기 저장소의 알림 수를 주제별로 센다 (F1): `fileEditors` = 어느 문서든
  // 실제로 바뀐 알림(전체 주제), `fileEditors.marks` = 탭 표시가 바뀐 알림, `fileEditors.image` = 그림 재확인 신호(검사마다)
  const perf = window.__mgitPerf;
  perf?.watchStore('fileEditors', fileEditors.subscribe);
  perf?.watchStore('fileEditors.marks', fileEditors.subscribeMarks);
  perf?.watchStore('fileEditors.image', fileEditors.subscribeImages);
  const restore = isNativeRuntime()
    ? await installWorkWindows(createTauriClient(), () =>
        window.dispatchEvent(new Event('mgit-quit')),
      )
    : undefined;
  void useAppStore.getState().bootstrap(restore);
  await installFileEditorLifecycle(
    isNativeRuntime(),
    restore ? () => void closeShell('main') : undefined,
    async () => {
      await useAppStore.getState().flushTabs();
      flushWindowLayout();
    },
    () => useAppStore.getState().restartForUpdate(),
  );
  // 파일에서 찾기를 OS 창으로 연다. macOS 에서만 확인했으므로 다른 환경은 앱 안의 창으로 보인다
  if (isNativeRuntime() && isMac())
    void nativePopup(createTauriClient()).then(
      (platform) => findPopup.configure(platform),
      (cause: unknown) => console.error('find window', cause),
    );
  // 폴더·파일 드래그앤드롭으로 열기 (REPO-01). 목 모드는 Tauri API 가 없다
  if (mockRowCount() === 0) {
    void Promise.all([import('@tauri-apps/api/webview'), import('@tauri-apps/api/window')]).then(
      async ([{ getCurrentWebview }, { getCurrentWindow }]) => {
        const client = createTauriClient();
        // 이전 실행에서 남은 복구본과 처리 실패를 시작할 때 사용자에게 알린다. 코어는 요청받을 때 문구를 만들므로 위의
        // `await language`(Rust 에 언어를 알림, 실패해도 끝남) 뒤에 요청해야 화면 언어로 온다 (#4)
        for (const message of await client
          .fsRecoveryWarnings()
          .catch((error: unknown) => [error instanceof Error ? error.message : String(error)])) {
          useAppStore.getState().notice({ kind: 'error', title: S.textContext.recovery, message });
        }
        let dragEpoch = 0;
        await getCurrentWebview().onDragDropEvent(async (event) => {
          const epoch = ++dragEpoch;
          const payload = event.payload;
          if (payload.type === 'leave' || dropBlocked()) {
            highlightProjectDrop(null);
            showDropHint(null, false);
            return;
          }
          try {
            const scale = await getCurrentWindow().scaleFactor();
            if (payload.type !== 'drop' && epoch !== dragEpoch) return;
            const target = projectDropTarget(payload.position, scale);
            if (payload.type !== 'drop') {
              highlightProjectDrop(target);
              showDropHint(target, true);
              return;
            }
            highlightProjectDrop(null);
            showDropHint(null, false);
            focusShell('main');
            if (!target) {
              await useAppStore.getState().openPaths(payload.paths);
              return;
            }
            const grant = await client.fsRegisterDrop(payload.paths);
            window.dispatchEvent(
              new CustomEvent('mgit-project-import', {
                detail: { session: target.session, directory: target.directory, ...grant },
              }),
            );
          } catch (error) {
            highlightProjectDrop(null);
            showDropHint(null, false);
            useAppStore.getState().notice({
              kind: 'error',
              title: S.textContext.importError,
              message: error instanceof Error ? error.message : String(error),
            });
          }
        });
      },
    );
  }

  await codeFont;
  createRoot(container).render(
    <StrictMode>
      <Root />
    </StrictMode>,
  );
}
