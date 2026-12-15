import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { App } from './App';
import { TextContextMenu } from './components/TextContextMenu';
import { FileEditorCloseDialog } from './features/workspace/FileEditorCloseDialog';
import { useAppStore } from './store';
import { attachFocusRefresh } from './store/focus-refresh';
import { WorkContext, type WorkWindow } from './work-context';
import { focusShell, useShells } from './work-windows';

/**
 * 화면 언어를 key 로 앱을 그리는 루트 (다국어 L3). 언어가 바뀌면 앱 트리를 다시 마운트해 모든 문구를 새 사전으로 그린다.
 * 스토어(세션·commit 메시지·충돌 초안 등)는 React 밖이라 그대로고, 컴포넌트 안의 상태만 처음으로 돌아간다
 */
function Shell({ work }: { work: WorkWindow }) {
  const focused = useAppStore((s) => s.focusedWindow === work.id);
  useEffect(() => {
    const focus = () => focusShell(work.id);
    const w = work.window;
    const detach = w === window ? undefined : attachFocusRefresh(w);
    w.addEventListener('focus', focus);
    w.addEventListener('pointerdown', focus, true);
    return () => {
      detach?.();
      w.removeEventListener('focus', focus);
      w.removeEventListener('pointerdown', focus, true);
    };
  }, [work]);
  const uiLocale = useAppStore((s) => s.uiLocale);
  return (
    <TextContextMenu>
      <App key={uiLocale} />
      {focused ? <FileEditorCloseDialog /> : null}
    </TextContextMenu>
  );
}

/** 작업 창별 화면을 그리되 앱 초기화와 세션은 공유한다 */
export function Root() {
  const shells = useShells();
  return (
    <>
      {shells.map((work) => {
        const content = (
          <WorkContext.Provider key={work.id} value={work}>
            <Shell work={work} />
          </WorkContext.Provider>
        );
        return work.container ? createPortal(content, work.container, work.id) : content;
      })}
    </>
  );
}
