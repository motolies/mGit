import type { BatchResult, BranchTip } from '@mgit/ipc';

/** 강제 삭제를 확인할 저장소 한 줄: 확인 창에 보일 이름과, 실행할 때 넘길 경로·그때 커밋 */
export interface UnmergedTip extends BranchTip {
  name: string;
}

/** 로컬 브랜치 일괄 안전 삭제가 병합되지 않아 남긴 저장소와 그때 커밋 (결과 순서) */
export function notMergedTips(result: BatchResult): UnmergedTip[] {
  return result.results.flatMap((row) =>
    !row.ok && row.notMerged ? [{ path: row.path, name: row.name, oid: row.notMerged }] : [],
  );
}

/**
 * 강제 삭제 결과로 안전 삭제 결과의 같은 저장소 줄을 바꾸고 다시 센다 (코어 `BatchResult::tally` 와 같은 규칙: 취소 →
 * 건너뜀 → 실패 → 나머지는 성공). 라벨은 안전 삭제의 것을 그대로 둬 알림을 한 번만 띄운다
 */
export function mergeForcedDeletion(initial: BatchResult, forced: BatchResult): BatchResult {
  const results = initial.results.map(
    (row) => forced.results.find((next) => next.path === row.path) ?? row,
  );
  const cancelled = results.filter((row) => row.cancelled === true).length;
  const skipped = results.filter((row) => row.skipped && row.cancelled !== true).length;
  const failed = results.filter((row) => !row.ok).length;
  return {
    label: initial.label,
    results,
    succeeded: results.length - skipped - failed - cancelled,
    skipped,
    failed,
    ...(cancelled > 0 ? { cancelled } : {}),
  };
}
