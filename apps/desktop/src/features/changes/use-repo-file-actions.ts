import { useFileTree, useSession } from '../../store';
import { useFileActions } from '../project/use-file-actions';
import { sessionRepoSummary } from './session-changes';

/**
 * 저장소 탭의 파일 메뉴 동작 (Finder·터미널·변경 되돌리기·ignore — Project 트리·변경 트리 공용): 쓰기는 이 탭의 세션, 끝나면
 * 파일 트리를 다시 읽는다 (트리는 감시하지 않는다 — 상태 색은 세션의 상태 이벤트로 바뀐다)
 */
export function useRepoFileActions() {
  const s = useSession((st) => ({
    path: st.path,
    name: st.name,
    refs: st.refs,
    summary: st.status.summary,
    entries: st.status.entries,
    op: st.op,
    rollback: st.rollback,
    ignoreAdd: st.ignoreAdd,
  }));
  const reloadTree = useFileTree((t) => t.reload);
  return useFileActions({
    rollback: (_repo, paths, remove) => s.rollback(paths, remove),
    ignoreAdd: (_repo, patterns) => s.ignoreAdd(patterns),
    after: () => void reloadTree?.(),
    summaryOf: () => sessionRepoSummary(s, 'standalone'),
  });
}
