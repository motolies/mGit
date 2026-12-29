import { useEffect } from 'react';
import { useWorkspace } from '../../store';
import { type CommitRow, fileRowId, repoRowId, withFileExpanded } from './commit-tree-model';
import type { FolderCommitTreeProps } from './FolderCommitTree';

/**
 * Commit 도구 창 변경 트리에 보이라고 한 줄 (폴더 탭·저장소 탭 공용): 작업 띠의 "충돌 해결"이면 첫 충돌 파일(모르면 저장소 줄), 보는 diff 파일이
 * 바뀌었으면 그 파일 줄. 파일이 접힌 줄 안에 있으면 요청마다 한 번 조상을 편다 — 그 뒤 사용자가 접은 것은 다시 펴지 않는다.
 * 줄이 아직 없으면(변경 목록을 읽는 중, 조상을 펴는 중) 생길 때까지 기다린다
 */
export function useCommitReveal(
  rows: readonly CommitRow[],
): Pick<FolderCommitTreeProps, 'reveal' | 'onRevealed'> {
  const ws = useWorkspace((w) => ({
    pending: w.commitReveal,
    ack: w.ackCommitReveal,
    collapsed: w.commitCollapsed,
    setCollapsed: w.setCommitCollapsed,
  }));
  const pending = ws?.pending ?? null;
  const collapsedIds = ws?.collapsed;
  const setCollapsed = ws?.setCollapsed;
  const pendingSeq = pending?.seq ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 요청(seq)마다 한 번만 돌린다 — 접힌 목록이 바뀌어도 다시 돌지 않는다
  useEffect(() => {
    if (pending === null || pending.path === null) {
      return;
    }
    const before = collapsedIds ?? [];
    const next = withFileExpanded(before, pending.repoPath, pending.path);
    if (next !== before) {
      setCollapsed?.(next);
    }
  }, [pendingSeq, setCollapsed]);
  const pendingId =
    pending === null
      ? null
      : pending.path === null
        ? repoRowId(pending.repoPath)
        : fileRowId(pending.repoPath, pending.path);
  const index = pendingId === null ? -1 : rows.findIndex((r) => r.id === pendingId);
  return {
    reveal:
      pending !== null && index >= 0
        ? {
            index,
            seq: pending.seq,
            follow: pending.path !== null && !pending.focus,
            focus: pending.focus,
          }
        : null,
    onRevealed: ws?.ack,
  };
}
