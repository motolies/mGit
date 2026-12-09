import type { BatchResult, RepoResult } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import { mergeForcedDeletion, notMergedTips } from '../features/folder/local-branch-delete';

const OID_A = 'a'.repeat(40);
const OID_B = 'b'.repeat(40);

/** 저장소 한 줄 */
const row = (name: string, extra: Partial<RepoResult> = {}): RepoResult => ({
  path: `/work/${name}`,
  name,
  ok: true,
  skipped: null,
  message: '',
  ...extra,
});

/** 안전 삭제 결과: api 성공, web·docs 미병합, ops 는 checkout 보호로 실패, tmp 는 브랜치 없음으로 건너뜀 */
const SAFE: BatchResult = {
  label: 'Delete local branch: done',
  results: [
    row('api'),
    row('web', { ok: false, message: 'not fully merged', notMerged: OID_A }),
    row('docs', { ok: false, message: 'not fully merged', notMerged: OID_B }),
    row('ops', { ok: false, message: 'used by worktree' }),
    row('tmp', { skipped: 'No such branch' }),
  ],
  succeeded: 1,
  skipped: 1,
  failed: 3,
};

describe('notMergedTips', () => {
  it('미병합으로 남은 저장소만 그때 커밋과 함께 결과 순서로 고른다', () => {
    expect(notMergedTips(SAFE)).toEqual([
      { path: '/work/web', name: 'web', oid: OID_A },
      { path: '/work/docs', name: 'docs', oid: OID_B },
    ]);
  });

  it('성공한 줄에 남은 값은 대상이 아니다', () => {
    const result = { ...SAFE, results: [row('api', { notMerged: OID_A })] };
    expect(notMergedTips(result)).toEqual([]);
  });
});

describe('mergeForcedDeletion', () => {
  it('강제 삭제한 저장소 줄만 바꾸고 안전 삭제의 라벨로 다시 센다', () => {
    const forced: BatchResult = {
      label: 'Force delete local branch: done',
      results: [
        row('web'),
        row('docs', { ok: false, message: 'Branch or commit changed after confirmation.' }),
      ],
      succeeded: 1,
      skipped: 0,
      failed: 1,
    };
    const merged = mergeForcedDeletion(SAFE, forced);
    expect(merged.label).toBe(SAFE.label);
    expect(merged.results.map((r) => [r.name, r.ok, r.message])).toEqual([
      ['api', true, ''],
      ['web', true, ''],
      ['docs', false, 'Branch or commit changed after confirmation.'],
      ['ops', false, 'used by worktree'],
      ['tmp', true, ''],
    ]);
    expect([merged.succeeded, merged.skipped, merged.failed]).toEqual([2, 1, 2]);
    expect(merged.cancelled).toBeUndefined();
  });

  it('강제 삭제 중 취소된 저장소는 건너뜀·실패와 따로 센다', () => {
    const forced: BatchResult = {
      label: 'Force delete local branch: done',
      results: [row('web'), row('docs', { skipped: 'Cancelled', cancelled: true })],
      succeeded: 1,
      skipped: 0,
      failed: 0,
      cancelled: 1,
    };
    const merged = mergeForcedDeletion(SAFE, forced);
    expect([merged.succeeded, merged.skipped, merged.failed, merged.cancelled]).toEqual([
      2, 1, 1, 1,
    ]);
  });
});
