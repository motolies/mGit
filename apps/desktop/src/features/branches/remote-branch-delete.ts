import type { BatchResult, BranchDeleteTarget, BranchDeletionResult, RepoResult } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { repoNameOf } from '../../store';
import type { BranchDeleteDialogs } from './BranchDeleteDialog';

export interface BranchDeleteFlow {
  dialogs: BranchDeleteDialogs;
  inspect(): Promise<BranchDeleteTarget[]>;
  execute(targets: BranchDeleteTarget[], deleteLocal: boolean): Promise<BatchResult | null>;
  force(targets: BranchDeleteTarget[]): Promise<BatchResult | null>;
}

/** 삭제 단계의 결과를 작업 기록과 알림에 같은 문구로 표시한다. */
export function branchDeletionLines(result: BranchDeletionResult): string[] {
  const t = S.branches.deletion;
  return [
    t.remoteResult(t.status[result.remote.status]),
    ...result.locals.map(
      (local) =>
        `${t.localResult(local.name, t.status[local.status])}${local.message ? ` — ${local.message}` : ''}`,
    ),
    ...(result.remote.message ? [result.remote.message] : []),
  ];
}

/** 단일 저장소 삭제도 일괄 결과와 같은 방식으로 보고한다. */
export function singleDeletionResult(
  target: BranchDeleteTarget,
  result: BranchDeletionResult,
): BatchResult {
  const ok =
    ['deleted', 'alreadyAbsent', 'notRun'].includes(result.remote.status) &&
    result.locals.every((step) => ['deleted', 'alreadyAbsent'].includes(step.status));
  return {
    label: S.branches.deletion.resultTitle,
    results: [
      {
        path: target.path,
        name: repoNameOf(target.path),
        ok,
        skipped: null,
        message: '',
        branchDeletion: result,
      },
    ],
    succeeded: ok ? 1 : 0,
    skipped: 0,
    failed: ok ? 0 : 1,
  };
}

/** 강제 재시도는 미병합으로 남은 원래 후보만 전달하고 확인 후 생긴 브랜치를 포함하지 않는다. */
export function forceDeletionTargets(
  targets: readonly BranchDeleteTarget[],
  result: BatchResult,
): BranchDeleteTarget[] {
  return targets.flatMap((target) => {
    const row = result.results.find((entry) => entry.path === target.path);
    if (
      !row?.branchDeletion ||
      !['deleted', 'alreadyAbsent'].includes(row.branchDeletion.remote.status)
    )
      return [];
    const pending = row.branchDeletion.locals.filter((local) => local.status === 'notMerged');
    const locals = target.locals.filter((local) =>
      pending.some((item) => item.name === local.name && item.oid === local.oid),
    );
    return locals.length ? [{ ...target, locals }] : [];
  });
}

/** 원격 단계의 성공은 유지하고 로컬 재시도의 결과만 합친다. */
export function mergeDeletionRetry(initial: BatchResult, retried: BatchResult): BatchResult {
  const results = initial.results.map((row): RepoResult => {
    const next = retried.results.find((entry) => entry.path === row.path);
    if (!next || !row.branchDeletion) return row;
    if (!next.branchDeletion)
      return { ...row, ok: false, message: next.message || next.skipped || row.message };
    const branchDeletion = {
      ...row.branchDeletion,
      locals: row.branchDeletion.locals.map((local) => {
        const updated = next.branchDeletion?.locals.find((item) => item.name === local.name);
        if (updated) return updated;
        const failure = next.branchDeletion?.remote;
        if (
          local.status === 'notMerged' &&
          failure &&
          ['failed', 'unknown', 'stale'].includes(failure.status)
        ) {
          return { ...local, status: failure.status, message: failure.message };
        }
        return local;
      }),
    };
    const ok =
      ['deleted', 'alreadyAbsent'].includes(branchDeletion.remote.status) &&
      branchDeletion.locals.every((step) => ['deleted', 'alreadyAbsent'].includes(step.status));
    return { ...row, ok, branchDeletion };
  });
  const skipped = results.filter((row) => row.skipped).length;
  const failed = results.filter((row) => !row.ok).length;
  return { ...initial, results, skipped, failed, succeeded: results.length - skipped - failed };
}

/**
 * 전체 대상을 한 번 확인하고 미병합 로컬만 최대 한 번 더 확인한다.
 * 체크를 푼 저장소만 실행에서 뺀다. 제외·오류 대상은 그대로 넘겨 결과에 건너뜀으로 남긴다
 */
export async function runRemoteBranchDeleteFlow(
  remote: string,
  name: string,
  flow: BranchDeleteFlow,
): Promise<BatchResult | null> {
  const t = S.branches.deletion;
  const targets = await flow.inspect();
  const eligible = targets.filter((target) => !target.excluded && !target.error);
  if (!eligible.length)
    throw new Error(
      [
        t.none,
        ...targets.flatMap((target) =>
          target.error ? [`${repoNameOf(target.path)}: ${target.error}`] : [],
        ),
      ].join('\n'),
    );
  const choice = await flow.dialogs.review({ remote, name, targets });
  if (!choice) return null;
  const chosen = targets.filter(
    (target) => target.excluded || target.error || choice.paths.includes(target.path),
  );
  const result = await flow.execute(chosen, choice.deleteLocal);
  if (!result || !choice.deleteLocal) return result;
  const pending = forceDeletionTargets(chosen, result);
  if (!pending.length) return result;
  const forced = await flow.dialogs.force({ targets: pending });
  if (!forced?.length) return result;
  const retried = await flow.force(forced);
  return retried ? mergeDeletionRetry(result, retried) : result;
}
