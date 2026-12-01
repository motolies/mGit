// 찾기 창 미리보기가 공유 편집 문서를 잡는다 (규칙은 `workspace/editor-lease.ts`). 저장하지 못한 초안은 그 탭의 고정 탭으로 남긴다.
import type { IpcClient, SessionId } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { notifyHub } from '../../store/notify';
import { getWorkspaceStore } from '../../store/session-registry';
import { tabSpace } from '../../store/session-space';
import { fileViewDoc } from '../../store/workspace-store';
import { type EditorLease, leaseEditor } from '../workspace/editor-lease';

/** 잡은 문서 */
export type PreviewLease = EditorLease;

/** 저장하지 못한 초안을 고정 탭으로 남기고 알린다 */
function keepInTab(session: SessionId, root: string, path: string, repo: string | null): void {
  const workspace = getWorkspaceStore(session);
  if (!workspace) return;
  const repoPath = repo === null ? null : (tabSpace(session, root)?.toAbs(repo) ?? null);
  workspace.getState().openDoc(
    fileViewDoc({
      path,
      name: path.split('/').pop() ?? path,
      repoPath,
      repoName: repoPath?.split('/').pop() ?? null,
    }),
    'pinned',
  );
  notifyHub.notify({ kind: 'info', title: S.find.kept, message: S.find.keptMessage(path) });
}

/** 파일을 열어 잡는다 */
export function leasePreview(
  client: IpcClient,
  session: SessionId,
  root: string,
  path: string,
  repo: string | null,
): Promise<PreviewLease> {
  return leaseEditor(client, session, path, (at) => keepInTab(session, root, at, repo));
}
