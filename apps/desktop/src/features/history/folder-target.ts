import { useActiveTab, useFolder, useWorkspace } from '../../store';
import { baseName } from '../../store/fs-path';

/** 폴더 탭에서 연 브랜치 비교 대화상자의 대상 저장소 (W13) */
export interface FolderDialogTarget {
  /** 대상 저장소 이름 (대화상자 머리의 보조 글자) */
  repoName: string;
}

/**
 * 활성 폴더 탭의 대화상자 대상. 범위 세션은 활성 저장소의 숨은 세션이므로 대상 저장소 = 활성 저장소다.
 * 저장소 탭이거나 활성 저장소가 없으면 null (대화상자는 저장소 탭의 모양·동작 그대로다)
 */
export function useFolderDialogTarget(): FolderDialogTarget | null {
  const folderTab = useActiveTab()?.kind === 'folder';
  const ws = useWorkspace((w) => ({ activeRepo: w.activeRepo }));
  const f = useFolder((st) => ({ summaries: st.summaries }));
  const repoPath = ws?.activeRepo ?? null;
  if (!folderTab || !ws || !f || repoPath === null) {
    return null;
  }
  const repoName = f.summaries.find((s) => s.path === repoPath)?.name ?? baseName(repoPath);
  return { repoName };
}
