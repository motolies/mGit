// 일반 폴더 탭(저장소가 하나도 없는 스캔 폴더)의 판정. 이 조건이 참인 동안 git 화면(개요·동기화 단추·Commit 도구 창·Git
// 도구 창)과 git 동작을 숨기거나 끈다. 판정은 폴더 스토어의 `isPlainFolder` 한곳에만 둔다.

import type { SessionId } from '@mgit/ipc';
import { useCallback, useSyncExternalStore } from 'react';
import { getFolderStore, useFolder } from '../../store';
import { type DockState, dockHidden } from '../../store/app-store';
import { isPlainFolder } from '../../store/folder-store';

export { isPlainFolder };

/** 활성 탭이 일반 폴더 탭인지 구독한다. 폴더 탭이 아니면 거짓이다 */
export function usePlainFolder(): boolean {
  return useFolder(isPlainFolder) ?? false;
}

/** 그 탭이 일반 폴더 탭인지 구독한다 (활성 탭이 아니어도 된다 — 상단 탭 줄의 아이콘). 폴더 탭이 아니면 거짓이다 */
export function usePlainFolderOf(id: SessionId): boolean {
  const store = getFolderStore(id);
  const subscribe = useCallback(
    (onChange: () => void) => store?.subscribe(onChange) ?? (() => {}),
    [store],
  );
  return useSyncExternalStore(
    subscribe,
    () => store !== undefined && isPlainFolder(store.getState()),
  );
}

/** 그 탭이 지금 일반 폴더 탭인지 (구독하지 않는다). 폴더 탭이 아니면 거짓이다 */
export function isPlainFolderTab(id: SessionId | null): boolean {
  const folder = id === null ? undefined : getFolderStore(id)?.getState();
  return folder !== undefined && isPlainFolder(folder);
}

/**
 * 일반 폴더 탭에 그릴 아래 도구 창: Git 도구 창의 탭(로그·작업 기록·콘솔)은 모두 git 전용이라 쓸 탭이 없으므로 숨긴
 * 것처럼 그리고, 터미널은 그대로 둔다. 저장된 상태는 건드리지 않아 저장소가 생기면 보던 탭이 다시 보인다
 */
export function plainFolderDock(dock: DockState, plain: boolean): DockState {
  return plain && dock.tool === 'git' ? dockHidden(dock) : dock;
}
