// 폴더 탭을 같은 경로의 저장소 탭으로 바꿀 때 옮기는 것: 편집기의 파일 문서와 상단 탭의 자리. 순서와 실패 처리는 앱 스토어의
// `reopenFolderAsRepo` 가 정한다.

import type { SessionId } from '@mgit/ipc';
import type { AppStore } from './app-store';
import { groupTabOrder } from './tab-order';
import { owner } from './window-state';
import type { EditorDoc, EditorTabs, RestoredDoc, WorkspaceStore } from './workspace-store';

/** 그룹 하나의 파일 문서와 보던 문서를 다시 열 요청으로 바꾼다. 일반 폴더의 파일이라 저장소는 새 탭의 저장소가 된다 */
function fileDocs(
  tabs: Pick<EditorTabs, 'docs' | 'activeDocId'>,
  repo: { path: string; name: string },
): { docs: RestoredDoc[]; active: string | null } {
  const docs = tabs.docs.flatMap((doc: EditorDoc): RestoredDoc[] => {
    if (doc.kind !== 'file') return [];
    const { pinned: _pinned, ...request } = doc;
    return [{ ...request, repoPath: repo.path, repoName: repo.name }];
  });
  const active = docs.some((doc) => doc.id === tabs.activeDocId) ? tabs.activeDocId : null;
  return { docs, active };
}

/**
 * 폴더 탭에 열린 파일 문서(분할 포함)를 저장소 탭에 같은 상대 경로로 다시 연다. 루트가 같아 경로는 그대로다. 미리보기 탭도
 * 옮기며 일반 탭이 된다. 저장소에 묶인 문서(diff·비교 등)는 옮기지 않는다
 */
export function carryFileDocs(
  from: WorkspaceStore,
  to: WorkspaceStore,
  repo: { path: string; name: string },
): void {
  const before = from.getState();
  const main = fileDocs(before, repo);
  if (main.docs.length > 0) to.getState().restoreDocs(main.docs, main.active);
  const side = before.split ? fileDocs(before.split, repo) : null;
  if (!side || side.docs.length === 0) return;
  to.getState().restoreSplit(side.docs, side.active, before.splitRatio);
  to.getState().focusGroup(before.focusedGroup);
}

/**
 * 저장소 탭이 폴더 탭을 대신하게 하는 상태 변경: 하위 탭을 넘겨받고, 폴더 탭을 보고 있던 창은 저장소 탭을 본다. 새로 연
 * 탭(`isNew`)이면 폴더 탭의 자리·창·고정도 물려받고, 전부터 열려 있던 탭은 제자리에 둔다. 폴더 탭은 이 뒤에 닫는다
 */
export function repoTakesOver(
  s: AppStore,
  folder: SessionId,
  repo: SessionId,
  isNew: boolean,
): Partial<AppStore> {
  const sessions = Object.fromEntries(
    Object.entries(s.sessions).map(([id, meta]) => [
      id,
      meta.parent === folder && meta.id !== repo ? { ...meta, parent: repo } : meta,
    ]),
  );
  const swap = (id: SessionId | null) => (id === folder ? repo : id);
  const tabPinned =
    isNew && s.tabPinned.has(folder) ? new Set([...s.tabPinned, repo]) : s.tabPinned;
  const order = isNew
    ? s.sessionOrder
        .filter((id) => id !== repo)
        .flatMap((id) => (id === folder ? [repo, id] : [id]))
    : s.sessionOrder;
  const sameWindow = isNew || owner(s, folder) === owner(s, repo);
  return {
    sessions,
    tabPinned,
    sessionOrder: groupTabOrder(order, sessions, tabPinned),
    ...(isNew ? { rootWindows: { ...s.rootWindows, [repo]: owner(s, folder) } } : {}),
    // 다른 창에 이미 열려 있던 탭은 그 창에 두고, 여기서는 폴더 탭을 닫을 때 이웃 탭으로 간다
    ...(sameWindow
      ? {
          activeSessionId: swap(s.activeSessionId),
          homeReturnSessionId: swap(s.homeReturnSessionId),
          backgroundWindows: Object.fromEntries(
            Object.entries(s.backgroundWindows).map(([key, view]) => [
              key,
              {
                ...view,
                activeSessionId: swap(view.activeSessionId),
                homeReturnSessionId: swap(view.homeReturnSessionId),
              },
            ]),
          ),
        }
      : {}),
  };
}
