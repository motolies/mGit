import type { RefLabel, RepoRefs } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import { pullCoversPush, upstreamRemote } from '../features/branch/push-rejected';

/** 원격 목록 */
const remotes = (...names: string[]): RepoRefs['remotes'] =>
  names.map((name) => ({ name, fetchUrl: '', pushUrl: null }));

/** 현재 branch 의 업스트림과 원격만 다른 ref */
const refs = (upstream: string | null, ...names: string[]): RepoRefs => ({
  head: { state: 'attached', branch: 'main', oid: 'a'.repeat(40) },
  labels: [
    { fullName: 'refs/heads/old', isCurrent: false, upstream: 'refs/remotes/fork/old' } as RefLabel,
    { fullName: 'refs/heads/main', isCurrent: true, upstream } as RefLabel,
  ],
  stashes: [],
  worktrees: [],
  remotes: remotes(...names),
});

describe('upstreamRemote', () => {
  it('이름에 / 가 있는 원격은 가장 긴 것을 고른다', () => {
    const names = remotes('team', 'team/fork', 'origin');
    expect(upstreamRemote(names, 'refs/remotes/origin/feature/login')).toBe('origin');
    expect(upstreamRemote(names, 'refs/remotes/team/fork/main')).toBe('team/fork');
    expect(upstreamRemote(names, 'refs/remotes/team/main')).toBe('team');
  });

  it('업스트림이 없거나 로컬 branch 이거나 모르는 원격이면 null', () => {
    const names = remotes('origin');
    expect(upstreamRemote(names, null)).toBeNull();
    expect(upstreamRemote(names, undefined)).toBeNull();
    expect(upstreamRemote(names, 'refs/heads/develop')).toBeNull();
    expect(upstreamRemote(names, 'refs/remotes/originals/main')).toBeNull();
  });
});

describe('pullCoversPush', () => {
  it('원격을 고르지 않았거나 업스트림의 원격을 골랐을 때만 pull 로 풀린다', () => {
    const r = refs('refs/remotes/origin/main', 'origin', 'fork');
    expect(pullCoversPush(r, { remote: null })).toBe(true);
    expect(pullCoversPush(r, { remote: 'origin' })).toBe(true);
    expect(pullCoversPush(r, { remote: 'fork' })).toBe(false);
  });

  it('이름이 겹치는 원격을 구분한다', () => {
    const r = refs('refs/remotes/team/fork/main', 'team', 'team/fork');
    expect(pullCoversPush(r, { remote: 'team/fork' })).toBe(true);
    expect(pullCoversPush(r, { remote: 'team' })).toBe(false);
  });

  it('업스트림이 없거나 로컬 branch 를 추적하면 풀리지 않는다', () => {
    expect(pullCoversPush(refs(null, 'origin'), { remote: null })).toBe(false);
    expect(pullCoversPush(refs('refs/heads/develop', 'origin'), { remote: null })).toBe(false);
  });
});
