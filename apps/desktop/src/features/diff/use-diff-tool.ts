import { useEffect } from 'react';
import { useFolder, useSession } from '../../store';

/**
 * 그 저장소에 외부 비교 도구(`diff.tool`)가 설정돼 있는지 (DIFF-07). 폴더 탭은 저장소 세션을 만들지 않고 폴더 API 로 읽고,
 * 저장소 탭은 그 탭의 세션이 읽어 둔 값을 본다. 아직 읽지 못했으면 거짓이다
 */
export function useHasDiffTool(repoPath: string | null): boolean {
  const session = useSession((st) => st.diffTool);
  const folder = useFolder((st) => ({
    name: repoPath === null ? null : (st.diffTools[repoPath] ?? null),
    load: st.loadDiffTool,
  }));
  const load = folder?.load;
  useEffect(() => {
    if (repoPath !== null) {
      load?.(repoPath);
    }
  }, [load, repoPath]);
  return (folder ? folder.name : session) !== null;
}
