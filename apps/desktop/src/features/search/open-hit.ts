// 검색 결과(파일에서 찾기·빠른 열기)의 파일을 열고 그 위치를 보인다.
import type { IpcClient, SessionId } from '@mgit/ipc';
import { getWorkspaceStore } from '../../store';
import { type EditorOpenResult, fileEditors } from '../../store/file-editor-store';
import { tabSpace } from '../../store/session-space';
import { fileViewDoc } from '../../store/workspace-store';

/** 열 위치: 공간 경로, 파일을 품은 저장소의 공간 경로(없으면 null), 줄·열(1부터) */
export interface HitTarget {
  path: string;
  repo: string | null;
  line: number;
  column: number;
}

/**
 * 파일을 고정 탭으로 열고 그 위치를 보인다. `focus` 면 편집기로 포커스를 옮긴다. 파일을 읽은 뒤 탭을 열기 직전에 `onRead` 를
 * 부른다 — 모달을 먼저 닫아 새 편집기의 포커스를 막는 native modal 상태를 푼다
 */
export async function openHit(
  client: IpcClient,
  session: SessionId,
  root: string,
  hit: HitTarget,
  { focus = true, onRead }: { focus?: boolean; onRead?: () => void } = {},
): Promise<EditorOpenResult> {
  const doc = await fileEditors.open(client, session, hit.path);
  onRead?.();
  // 결과의 저장소(탭 공간 경로 — 그룹은 `별칭/…`)를 절대 경로로. 공간을 모르면 저장소 없이 연다
  const repoPath = hit.repo == null ? null : (tabSpace(session, root)?.toAbs(hit.repo) ?? null);
  getWorkspaceStore(session)
    ?.getState()
    .openDoc(
      fileViewDoc({
        path: hit.path,
        name: hit.path.split('/').pop() ?? hit.path,
        repoPath,
        repoName: repoPath?.split('/').pop() ?? null,
      }),
      'pinned',
    );
  // 최근 파일 기록은 연 탭이 보이게 될 때 앱 스토어의 감시(`watchRecentFiles`)가 한다 (어느 길로 열었든 같게)
  if ('fileKey' in doc) {
    const line = doc.state.doc.line(Math.min(hit.line, doc.state.doc.lines));
    const pos = Math.min(line.to, line.from + hit.column - 1);
    doc.scrollTop = Math.max(0, (hit.line - 5) * 20);
    // 파일 열기가 비동기여도 해당 문서가 마운트될 때 정확한 편집기가 요청을 소비한다.
    fileEditors.reveal(doc, pos, focus ? { session, path: hit.path } : undefined);
  }
  return doc;
}
