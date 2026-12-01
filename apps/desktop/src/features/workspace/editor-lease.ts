// 탭을 열지 않고 공유 편집 문서를 잡고 놓는 규칙 (찾기 창 미리보기, 비교 화면의 로컬로 복사). 놓을 때 초안을 잃지 않게 한다:
// 저장을 마친 뒤에만 놓고, 저장하지 못하면 놓지 않고 `keep` 으로 화면에 남긴다.
import type { IpcClient, SessionId } from '@mgit/ipc';
import { type EditorFile, type EditorOpenResult, fileEditors } from '../../store/file-editor-store';
import { getWorkspaceStore } from '../../store/session-registry';
import { fileViewDocId } from '../../store/workspace-store';
import { afterSave } from './FileViewDoc';

/** 잡은 문서. 텍스트가 아니면 읽은 결과만 있고 놓을 것이 없다 */
export interface EditorLease {
  result: EditorOpenResult;
  /** 놓는다. 저장이 남았으면 마친 뒤다 */
  release: () => Promise<void>;
}

/** 파일 탭이 열려 있는지 (두 편집기 그룹 모두) */
function isOpenTab(session: SessionId, path: string): boolean {
  const state = getWorkspaceStore(session)?.getState();
  const id = fileViewDocId(path);
  return (
    !!state &&
    (state.docs.some((doc) => doc.id === id) ||
      (state.split?.docs.some((doc) => doc.id === id) ?? false))
  );
}

/** 잡은 문서를 놓는다. 이름이 바뀌었을 수 있으므로 처음 경로가 아니라 문서가 지금 가진 별칭을 본다 */
async function release(
  doc: EditorFile,
  session: SessionId,
  keep: (path: string) => void,
): Promise<void> {
  const paths = [...doc.sources.values()]
    .filter((source) => source.session === session)
    .map((source) => source.path);
  for (const path of paths) {
    // 탭이 열고 있거나 다시 잡았으면 그쪽이 놓는다
    const owned = () => fileEditors.isHeld(doc) || isOpenTab(session, path);
    if (owned()) continue;
    const saved = !doc.dirty && !doc.inflight ? true : await fileEditors.flush(session, path);
    if (owned()) continue;
    if (saved && !doc.dirty && !doc.inflight) fileEditors.release(session, path);
    else keep(path);
  }
}

/**
 * 파일을 열어 잡는다. 탭이 이미 연 문서면 그 문서를 함께 쓴다 — 훅이 탭의 것과 같은 일을 하므로(수정하면 열린 탭을 고정, 저장
 * 뒤 갱신) 나중에 어느 쪽이 남아도 같다. `keep` 은 저장하지 못한 초안을 그 경로의 탭으로 남긴다
 */
export async function leaseEditor(
  client: IpcClient,
  session: SessionId,
  path: string,
  keep: (path: string) => void,
): Promise<EditorLease> {
  const result = await fileEditors.open(client, session, path, {
    onDirty: () => getWorkspaceStore(session)?.getState().pinDoc(fileViewDocId(path)),
    onSaved: () => afterSave(session, path),
  });
  if (!('fileKey' in result)) return { result, release: async () => {} };
  const unhold = fileEditors.hold(result);
  let released = false;
  return {
    result,
    release: async () => {
      if (released) return;
      released = true;
      unhold();
      await release(result, session, keep);
    },
  };
}
