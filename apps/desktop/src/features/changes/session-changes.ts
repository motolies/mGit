import type { RepoChanges, RepoKind, RepoSummary } from '@mgit/ipc';
import { headBranchOf, type SessionState } from '../../store';

/** 저장소 요약을 만드는 데 쓰는 세션 상태 */
export interface SessionSummarySource {
  path: string;
  name: string;
  refs: SessionState['refs'];
  summary: SessionState['status']['summary'];
  entries: SessionState['status']['entries'];
  op: SessionState['op'];
}

/** 세션의 HEAD·상태를 폴더 탭의 저장소 요약 모양으로 (프로젝트 트리 루트 행의 장식, 변경 트리의 저장소 줄 공용) */
export function sessionRepoSummary(s: SessionSummarySource, kind: RepoKind): RepoSummary {
  const head = s.refs.head;
  return {
    path: s.path,
    name: s.name,
    kind,
    color: 0,
    branch: head.state === 'unborn' ? head.branch : headBranchOf(s.refs),
    detached: head.state === 'detached',
    changed: s.entries.length,
    conflicted: s.summary.conflicted,
    ahead: s.summary.ahead,
    behind: s.summary.behind,
    op: s.op?.kind ?? null,
    lastFetch: null,
    error: null,
  };
}

/** 세션의 변경을 폴더 변경 목록의 저장소 하나로. 변경이 없으면 빈 배열 (변경 트리의 입력) */
export function sessionChanges(s: SessionSummarySource): RepoChanges[] {
  if (s.entries.length === 0) {
    return [];
  }
  return [
    {
      path: s.path,
      name: s.name,
      branch: headBranchOf(s.refs),
      entries: [...s.entries],
      summary: s.summary,
    },
  ];
}
