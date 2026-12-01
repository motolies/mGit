import type { RepoSummary } from '@mgit/ipc';
import { type ReactNode, useState } from 'react';
import { useAppStore } from '../../store';
import { RollbackDialog } from '../rollback/RollbackDialog';
import type { RollbackRequest } from '../rollback/rollback-model';
import type { FileActions, RollbackGroup } from './file-actions-menu';

/** 파일 동작을 실제로 거는 쪽 (탭마다 다르다: 저장소 탭은 그 탭의 세션, 폴더 탭은 저장소마다 가벼운 세션) */
export interface FileActionRunner {
  /**
   * 저장소 하나의 항목들을 HEAD 기준으로 되돌리고 끝날 때까지 기다린다 (알림·실패 사유는 세션이 낸다). `remove` 는 그중
   * 디스크에서도 지울 경로다
   */
  rollback(repoPath: string, paths: string[], remove: string[]): Promise<unknown>;
  /** 저장소의 `.gitignore` 에 패턴을 더하고 끝날 때까지 기다린다 */
  ignoreAdd(repoPath: string, patterns: string[]): Promise<unknown>;
  /** 쓰기가 끝난 뒤 (프로젝트 트리는 감시하지 않으므로 직접 다시 읽는다) */
  after(): void;
  /**
   * 저장소의 요약 (되돌리기 화면의 저장소 이름·branch·진행 중 작업). 진행 중 작업이 있으면 stage 된 파일은 되돌리기에서
   * 뺀다 (코어가 해결 결과를 보호해 거부한다). 아직 모르면 null
   */
  summaryOf(repoPath: string): RepoSummary | null;
}

/**
 * 파일 메뉴 동작 (`FileActions`)과 되돌리기 화면 (프로젝트 트리 두 탭·Commit 도구 창 두 탭 공용). `element` 를 트리에 둔다.
 * - Finder·터미널: 앱 스토어 `openExternal`·`openInTerminal` (중복 실행 방지·실패 사유 표시)
 * - 변경 되돌리기: 되돌리기 화면(`RollbackDialog`)에서 고른 파일을 저장소마다 차례로 실행 → `after`
 * - ignore: 실행 → `after` (untracked 표시가 바뀐다)
 */
export function useFileActions(run: FileActionRunner): {
  actions: FileActions;
  element: ReactNode;
} {
  const [asking, setAsking] = useState<readonly RollbackGroup[] | null>(null);
  const openExternal = useAppStore((s) => s.openExternal);
  const openInTerminal = useAppStore((s) => s.openInTerminal);
  /** 고른 파일을 저장소마다 차례로 되돌린다 (한 저장소가 실패해도 나머지는 한다 — 사유는 그 세션이 보인다) */
  const rollback = async (requests: readonly RollbackRequest[]) => {
    setAsking(null);
    for (const r of requests) {
      await run.rollback(r.repoPath, r.paths, r.remove);
    }
    run.after();
  };
  const actions: FileActions = {
    reveal: (abs) => void openExternal('reveal', abs),
    terminal: (abs) => void openInTerminal(abs),
    rollback: (groups) => setAsking(groups),
    ignore: (repoPath, patterns) => void run.ignoreAdd(repoPath, patterns).then(run.after),
  };
  return {
    actions,
    element:
      asking === null ? null : (
        <RollbackDialog
          groups={asking}
          summaryOf={run.summaryOf}
          onConfirm={(requests) => void rollback(requests)}
          onCancel={() => setAsking(null)}
        />
      ),
  };
}
