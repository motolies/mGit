import type { HeadState } from '@mgit/ipc';

/** 같은 브랜치에 새 커밋이 생겼는지 판별한다. 업스트림이 있으면 pull·reset으로 앞선 수가 늘지 않은 경우를 제외한다. */
export function localHeadAdvanced(
  before: HeadState | null | undefined,
  after: HeadState | null | undefined,
  ahead: (branch: string) => readonly [number | null | undefined, number | null | undefined],
): boolean {
  if (
    !before ||
    !after ||
    after.state === 'unborn' ||
    before.state === 'detached' ||
    after.state === 'detached' ||
    before.branch !== after.branch
  ) {
    return false;
  }
  if (before.state === 'unborn') return true;
  if (before.oid === after.oid) return false;
  const [oldCount, newCount] = ahead(after.branch);
  return oldCount == null || newCount == null || newCount > oldCount;
}
