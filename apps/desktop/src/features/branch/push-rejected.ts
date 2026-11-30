import type { PushSpec, RepoRefs } from '@mgit/ipc';

/**
 * 업스트림 ref(`refs/remotes/origin/main`)의 원격 이름. 원격 이름에 `/` 가 있을 수 있어 등록된 원격 중 가장 긴 것을
 * 고른다. 업스트림이 없거나 원격 추적 branch 가 아니면 null
 */
export function upstreamRemote(
  remotes: RepoRefs['remotes'],
  upstream: string | null | undefined,
): string | null {
  const prefix = 'refs/remotes/';
  if (!upstream?.startsWith(prefix)) {
    return null;
  }
  const short = upstream.slice(prefix.length);
  const names = remotes.map((r) => r.name).filter((name) => short.startsWith(`${name}/`));
  return names.sort((a, b) => b.length - a.length)[0] ?? null;
}

/**
 * 거부된 push 를 pull 로 풀 수 있는지 (RM-04): pull 은 현재 branch 의 업스트림만 당기므로, push 가 간 원격이 업스트림의
 * 원격이어야 한다. 원격을 고르지 않은 push 는 업스트림의 원격으로 간다
 */
export function pullCoversPush(refs: RepoRefs, spec: Pick<PushSpec, 'remote'>): boolean {
  const upstream = refs.labels.find((l) => l.isCurrent)?.upstream;
  const remote = upstreamRemote(refs.remotes, upstream);
  return remote !== null && (spec.remote ?? remote) === remote;
}
