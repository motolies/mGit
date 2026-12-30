import type { BatchResult, BranchDeleteTarget, BranchDeletionResult } from '@mgit/ipc';
import { describe, expect, it, vi } from 'vitest';
import type { BranchDeleteDialogs } from '../features/branches/BranchDeleteDialog';
import {
  forceDeletionTargets,
  mergeDeletionRetry,
  runRemoteBranchDeleteFlow,
  singleDeletionResult,
} from '../features/branches/remote-branch-delete';

/** 다른 이름의 추적 로컬을 포함한 확인 스냅샷이다. */
function target(path = '/folder/repo'): BranchDeleteTarget {
  return {
    path,
    remote: 'origin',
    name: 'topic',
    remoteOid: 'a'.repeat(40),
    remoteUrl: '/remote.git',
    excluded: false,
    error: null,
    locals: [
      {
        name: 'local-topic',
        oid: 'b'.repeat(40),
        upstream: 'refs/remotes/origin/topic',
        checkedOut: null,
      },
      {
        name: 'active-topic',
        oid: 'c'.repeat(40),
        upstream: 'refs/remotes/origin/topic',
        checkedOut: '/other-worktree',
      },
    ],
  };
}

/** 단계 상태를 지정해 실제 IPC와 같은 결과를 만든다. */
function resultOf(
  t: BranchDeleteTarget,
  status: BranchDeletionResult['locals'][number]['status'] = 'deleted',
): BatchResult {
  return singleDeletionResult(t, {
    remote: { status: 'deleted', message: '' },
    locals: t.locals.map((local) => ({
      name: local.name,
      oid: local.oid,
      status: local.checkedOut ? 'checkedOut' : status,
      message: '',
    })),
  });
}

/** 확인 응답과 실행 횟수를 관측하는 흐름 의존성이다. */
function setup() {
  const t = target();
  // 처음 상태 그대로 확인한 응답: 모든 저장소를 고르고 로컬은 남긴다
  const review = vi.fn<BranchDeleteDialogs['review']>(async ({ targets }) => ({
    paths: targets.map((item) => item.path),
    deleteLocal: false,
  }));
  const confirmForce = vi.fn<BranchDeleteDialogs['force']>(async () => null);
  const inspect = vi.fn(async () => [t]);
  const execute = vi.fn(async (_targets: BranchDeleteTarget[], _deleteLocal: boolean) =>
    resultOf(t),
  );
  const force = vi.fn(async (_targets: BranchDeleteTarget[]) => resultOf(t));
  return {
    t,
    review,
    confirmForce,
    inspect,
    execute,
    force,
    flow: { dialogs: { review, force: confirmForce }, inspect, execute, force },
  };
}

describe('원격 브랜치 삭제 확인 흐름', () => {
  it('제외 대상까지 창에 넘기고, 실행에도 그대로 넘겨 결과에 건너뜀으로 남긴다', async () => {
    const f = setup();
    const excluded = { ...target('/folder/excluded'), excluded: true };
    const broken = { ...target('/folder/broken'), error: 'no access' };
    f.inspect.mockResolvedValue([f.t, excluded, broken]);
    f.review.mockResolvedValue({ paths: [f.t.path], deleteLocal: false });
    await runRemoteBranchDeleteFlow('origin', 'topic', f.flow);
    expect(f.review).toHaveBeenCalledWith({
      remote: 'origin',
      name: 'topic',
      targets: [f.t, excluded, broken],
    });
    expect(f.execute).toHaveBeenCalledWith([f.t, excluded, broken], false);
    expect(f.confirmForce).not.toHaveBeenCalled();
  });

  it('체크를 푼 저장소는 실행 대상에서 빠진다', async () => {
    const f = setup();
    const other = target('/folder/other');
    f.inspect.mockResolvedValue([f.t, other]);
    f.review.mockResolvedValue({ paths: [other.path], deleteLocal: true });
    await runRemoteBranchDeleteFlow('origin', 'topic', f.flow);
    expect(f.execute).toHaveBeenCalledWith([other], true);
  });

  it('지울 수 있는 저장소가 없으면 창을 띄우지 않고 저장소별 오류를 던진다', async () => {
    const f = setup();
    f.inspect.mockResolvedValue([{ ...f.t, error: 'no access' }]);
    await expect(runRemoteBranchDeleteFlow('origin', 'topic', f.flow)).rejects.toThrow(
      'repo: no access',
    );
    expect(f.review).not.toHaveBeenCalled();
  });

  it('최초 확인을 취소하면 원격과 로컬 모두 실행하지 않는다', async () => {
    const f = setup();
    f.review.mockResolvedValue(null);
    expect(await runRemoteBranchDeleteFlow('origin', 'topic', f.flow)).toBeNull();
    expect(f.execute).not.toHaveBeenCalled();
    expect(f.force).not.toHaveBeenCalled();
  });

  it('원격 실패 저장소와 checkout 로컬을 강제 재시도에 포함하지 않는다', () => {
    const t = target();
    const other = target('/folder/other');
    const a = resultOf(t, 'notMerged');
    const b = resultOf(other, 'notMerged');
    const failed = b.results[0];
    if (failed?.branchDeletion) failed.branchDeletion.remote.status = 'failed';
    expect(
      forceDeletionTargets([t, other], { ...a, results: [...a.results, ...b.results] }),
    ).toEqual([{ ...t, locals: [t.locals[0]] }]);
  });

  it('미병합 로컬만 한 번 더 확인하고 승인 시 로컬 단계만 재시도한다', async () => {
    const f = setup();
    f.review.mockResolvedValue({ paths: [f.t.path], deleteLocal: true });
    f.confirmForce.mockImplementation(async ({ targets }) => [...targets]);
    f.execute.mockResolvedValue(resultOf(f.t, 'notMerged'));
    const retried = {
      remote: { status: 'notRun' as const, message: '' },
      locals: [
        {
          name: 'local-topic',
          oid: f.t.locals[0]?.oid ?? '',
          status: 'deleted' as const,
          message: '',
        },
      ],
    };
    f.force.mockResolvedValue(singleDeletionResult(f.t, retried));
    const result = await runRemoteBranchDeleteFlow('origin', 'topic', f.flow);
    expect(f.confirmForce).toHaveBeenCalledTimes(1);
    expect(f.force).toHaveBeenCalledWith([{ ...f.t, locals: [f.t.locals[0]] }]);
    expect(f.execute).toHaveBeenCalledTimes(1);
    expect(result?.results[0]?.branchDeletion?.remote.status).toBe('deleted');
    expect(result?.results[0]?.branchDeletion?.locals[0]?.status).toBe('deleted');
  });

  it('강제 삭제는 고른 행만 넘긴다', async () => {
    const f = setup();
    const other = target('/folder/other');
    f.inspect.mockResolvedValue([f.t, other]);
    f.review.mockResolvedValue({ paths: [f.t.path, other.path], deleteLocal: true });
    const a = resultOf(f.t, 'notMerged');
    const b = resultOf(other, 'notMerged');
    f.execute.mockResolvedValue({ ...a, results: [...a.results, ...b.results] });
    const picked = { ...other, locals: other.locals.slice(0, 1) };
    f.confirmForce.mockResolvedValue([picked]);
    f.force.mockResolvedValue(resultOf(picked));
    const result = await runRemoteBranchDeleteFlow('origin', 'topic', f.flow);
    expect(f.confirmForce).toHaveBeenCalledWith({
      targets: [{ ...f.t, locals: f.t.locals.slice(0, 1) }, picked],
    });
    expect(f.force).toHaveBeenCalledWith([picked]);
    expect(result?.results.map((row) => row.branchDeletion?.locals[0]?.status)).toEqual([
      'notMerged',
      'deleted',
    ]);
  });

  it('강제 확인 취소는 원격 성공과 로컬 보존을 그대로 보고한다', async () => {
    const f = setup();
    f.review.mockResolvedValue({ paths: [f.t.path], deleteLocal: true });
    const initial = resultOf(f.t, 'notMerged');
    f.execute.mockResolvedValue(initial);
    expect(await runRemoteBranchDeleteFlow('origin', 'topic', f.flow)).toBe(initial);
    expect(f.force).not.toHaveBeenCalled();
  });

  it('요청한 로컬 단계가 실행되지 않았다면 전체 성공으로 표시하지 않는다', () => {
    const result = singleDeletionResult(target(), {
      remote: { status: 'deleted', message: '' },
      locals: [
        { name: 'local-topic', oid: 'b'.repeat(40), status: 'notRun', message: 'cancelled' },
      ],
    });
    expect(result.failed).toBe(1);
    expect(result.succeeded).toBe(0);
  });

  it('강제 요청의 전체 검증 실패도 최초 원격 성공을 잃지 않고 로컬 오류로 남긴다', () => {
    const t = target();
    const initial = resultOf(t, 'notMerged');
    const retry = singleDeletionResult(t, {
      remote: { status: 'stale', message: 'push URL changed' },
      locals: [],
    });
    const result = mergeDeletionRetry(initial, retry);
    expect(result.results[0]?.branchDeletion?.remote.status).toBe('deleted');
    expect(result.results[0]?.branchDeletion?.locals[0]).toMatchObject({
      status: 'stale',
      message: 'push URL changed',
    });
    expect(result.failed).toBe(1);
  });
});
