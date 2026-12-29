import type { SessionId } from '@mgit/ipc';
import { useLayoutEffect, useSyncExternalStore } from 'react';
import { fileEditors } from './file-editor-store';
import {
  type MarkdownMode,
  markdownFolderMode,
  subscribeFolderModes,
} from './markdown-folder-modes';

interface TabMode {
  absolute?: string;
  mode: MarkdownMode;
  fixed: boolean;
}

const sessions = new Map<SessionId, Map<string, TabMode>>();
const listeners = new Set<() => void>();

/** 같은 세션에서 두 편집기 그룹이 열어 둔 파일은 선택을 공유한다. */
function remember(session: SessionId, path: string, value: TabMode) {
  let tabs = sessions.get(session);
  if (!tabs) {
    tabs = new Map();
    sessions.set(session, tabs);
  }
  tabs.set(path, value);
}

/** 파일을 직접 전환하거나 새로 만든 경우 마지막 탭을 닫을 때까지 유지한다. */
export function selectMarkdownMode(session: SessionId, path: string, mode: MarkdownMode) {
  remember(session, path, { mode, fixed: true });
  for (const notify of listeners) notify();
}

/** 탭 전환이나 화면 해제와 구분하여 실제 닫기에서만 선택을 잊는다. */
export function forgetMarkdownMode(session: SessionId, path?: string) {
  if (path === undefined) sessions.delete(session);
  else sessions.get(session)?.delete(path);
}

/** 화면에 없는 탭도 설정을 바꾼 시점에 수정 중이었다면 자동 저장 후에도 보기를 지킨다. */
subscribeFolderModes(() => {
  for (const [session, tabs] of sessions) {
    for (const [path, tab] of tabs) {
      if (tab.fixed || !tab.absolute) continue;
      const next = markdownFolderMode(tab.absolute);
      if (next === tab.mode) continue;
      const doc = fileEditors.get(session, path);
      if (doc && (doc.dirty || doc.inflight || doc.composing || doc.status !== 'saved'))
        tab.fixed = true;
      else tab.mode = next;
    }
  }
  for (const notify of listeners) notify();
});

/** 마크다운 탭의 실제 표시 모드만 구독한다. */
function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

/** 처음부터 상속한 모드로 열되 미리보기를 생략하는 큰 문서는 원문으로 연다. */
export function useMarkdownTabMode(
  source: { session: SessionId; path: string } | undefined,
  absolute: string | undefined,
  readable: boolean,
) {
  const session = source?.session;
  const path = source?.path;
  const mode = useSyncExternalStore(subscribe, (): MarkdownMode => {
    if (session === undefined || path === undefined) return 'edit';
    const tab = sessions.get(session)?.get(path);
    if (tab && (tab.fixed || tab.absolute === absolute)) return tab.mode;
    return absolute && readable ? markdownFolderMode(absolute) : 'edit';
  });
  useLayoutEffect(() => {
    if (session === undefined || path === undefined || sessions.get(session)?.get(path)?.fixed)
      return;
    remember(session, path, { absolute, mode, fixed: !readable });
  }, [session, path, absolute, mode, readable]);
  return mode;
}
