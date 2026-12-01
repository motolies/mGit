// 일괄 push 거부와 합치고 다시 push(`BatchOp::PullPush`) 흉내 (코어 `folder_pull_push.rs`). 장면에서 갈라진 저장소
// (ahead·behind 둘 다 > 0)의 push 는 거부되고, 합치면 앞섬·뒤처짐이 0 이 된다. 장면에 없는 모양은 주입으로 만든다 —
// `globalThis.__mgitMockPushReject` (부를 때마다 읽는다. Playwright `page.evaluate` 나 개발 도구에서 켜고 끈다).

import type { BatchOp, PushRejected, RepoResult, RepoSummary, StatusEntry } from '../types';
import { mockReason } from './mock-l10n';
import type { MockFolderData } from './mock-workspace';

/**
 * 저장소 하나의 거부 주입: 뒤처지지 않은 저장소의 push 도 거부되고, 준 값이 거부 상태를 덮는다. `outcome` 은 합치고 다시
 * push 의 결과다 (없으면 성공). 예: `__mgitMockPushReject = { 'auth-service': { outcome: 'conflicts' } }`
 */
export interface MockPushReject extends Partial<Omit<PushRejected, 'branch' | 'upstream'>> {
  outcome?: MockPullPushOutcome;
}

/** 합치고 다시 push 의 실패 결과: 합치다 충돌 / 되돌리다 충돌 / 합쳤지만 서버가 막음 / 합쳤지만 원격에 새 커밋이 또 있어 거부 */
export type MockPullPushOutcome = 'conflicts' | 'restoreConflicts' | 'pushFailed' | 'rejected';

/** 저장소 이름의 주입 값 */
export function mockPushReject(name: string): MockPushReject | undefined {
  const raw = (globalThis as { __mgitMockPushReject?: Record<string, MockPushReject> })
    .__mgitMockPushReject;
  return raw?.[name];
}

/**
 * 거부된 push 의 저장소 상태 (코어 `rejected_push`). 로컬 병합 커밋은 장면에 없어, 앞선 커밋이 있으면 하나가 병합이라고
 * 친다 (리베이스 경고를 볼 수 있게)
 */
export function mockPushRejected(
  summary: RepoSummary,
  entries: readonly StatusEntry[],
  branch: string,
): PushRejected {
  const upstream = summary.upstream ?? `origin/${branch}`;
  const busy = !!summary.op || entries.some((e) => e.conflict);
  const elsewhere = (summary.pushTarget ?? upstream) !== upstream;
  const idle = ['unmodified', 'untracked', 'ignored'];
  const { outcome: _, ...given } = mockPushReject(summary.name) ?? {};
  return {
    branch,
    upstream: `refs/remotes/${upstream}`,
    blocked: busy ? mockReason.inProgress() : elsewhere ? mockReason.pushElsewhere() : null,
    mergeCommits: (summary.ahead ?? 0) > 0 ? 1 : 0,
    uncommitted: entries.some((e) => !idle.includes(e.index) || !idle.includes(e.worktree)),
    ...given,
  };
}

/** 합치고 다시 push 의 저장소 결과에서 성공과 다른 부분 (`outcome` 이 없으면 성공) */
export function mockPullPushResult(
  outcome: MockPullPushOutcome | undefined,
  rejected: PushRejected,
  stderr: string,
): Partial<RepoResult> {
  switch (outcome) {
    case 'conflicts':
      return { ok: false, integration: 'conflicts', message: mockReason.notPushed() };
    case 'restoreConflicts':
      return { ok: false, integration: 'restoreConflicts', message: mockReason.notPushedStashed() };
    case 'pushFailed':
      return { ok: false, integration: 'clean', message: stderr };
    case 'rejected':
      return { ok: false, integration: 'clean', message: stderr, pushRejected: rejected };
    case undefined:
      return { integration: 'clean' };
  }
}

/** 합치고 push 까지 끝난 저장소의 앞섬·뒤처짐을 0 으로 바꾼다 (다음 요약·브랜치 읽기에 보인다) */
export function applyMockPullPush(
  data: MockFolderData,
  op: BatchOp,
  results: readonly RepoResult[],
): void {
  if (op.kind !== 'pullPush') {
    return;
  }
  const done = new Set(results.filter((r) => r.ok && !r.skipped).map((r) => r.path));
  const branchOf = new Map(op.targets.map((t) => [t.path, t.branch]));
  data.folderSummaries = data.folderSummaries.map((s) => {
    if (!done.has(s.path)) {
      return s;
    }
    const { pushTarget: _, ...rest } = s;
    return { ...rest, ahead: 0, behind: 0 };
  });
  data.folderBranches = {
    ...data.folderBranches,
    branches: data.folderBranches.branches.map((b) =>
      b.remote
        ? b
        : {
            ...b,
            repos: b.repos.map((r) =>
              done.has(r.path) && branchOf.get(r.path) === b.name
                ? { ...r, ahead: 0, behind: 0 }
                : r,
            ),
          },
    ),
  };
}
