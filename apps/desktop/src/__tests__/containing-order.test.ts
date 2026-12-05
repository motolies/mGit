import type { ContainingBranch } from '@mgit/ipc';
import { describe, expect, it } from 'vitest';
import { isFavorite, NO_FAVORITE_OVERRIDES } from '../features/branches/branch-favorites';
import { orderContaining } from '../features/detail/containing-order';

/** 원격으로 보는 이름의 접두 (테스트 데이터의 원격들) */
const REMOTES = ['origin/', 'upstream/'];

/** 포함 브랜치 하나. `*` 로 시작하면 현재 브랜치, `origin/`·`upstream/` 으로 시작하면 원격 */
function branch(raw: string): ContainingBranch {
  const current = raw.startsWith('*');
  const shortName = current ? raw.slice(1) : raw;
  const remote = REMOTES.some((prefix) => shortName.startsWith(prefix));
  return {
    name: `refs/${remote ? 'remotes' : 'heads'}/${shortName}`,
    shortName,
    remote,
    current,
  };
}

/** 짧은 이름들을 늘어놓은 순서로 */
function order(
  raws: string[],
  favorite: (fullName: string) => boolean = (n) => isFavorite(NO_FAVORITE_OVERRIDES, n),
): string[] {
  return orderContaining(raws.map(branch), favorite).map((b) => b.shortName);
}

/** 사용자가 켠 즐겨찾기 + 기본 즐겨찾기 */
const starred =
  (...fullNames: string[]) =>
  (n: string) =>
    isFavorite({ on: fullNames, off: [] }, n);

describe('포함 브랜치 화면 순서 (CD-03)', () => {
  it('로컬 바로 뒤에 같은 이름의 원격을 붙이고 master 묶음을 맨 앞에 둔다 (스크린샷 사례)', () => {
    expect(order(['*master', 'development', 'origin/development', 'origin/master'])).toEqual([
      'master',
      'origin/master',
      'development',
      'origin/development',
    ]);
  });

  it('현재 브랜치가 기능 브랜치여도 main·master → 즐겨찾기(이름순) → 현재 → 나머지 로컬 → 원격만 있는 것', () => {
    const got = order(
      [
        '*feature/x',
        'alpha',
        'development',
        'master',
        'staging',
        'origin/development',
        'origin/feature/x',
        'origin/master',
        'origin/staging',
        'origin/zeta',
      ],
      starred('refs/heads/staging', 'refs/heads/development'),
    );
    expect(got).toEqual([
      'master',
      'origin/master',
      'development',
      'origin/development',
      'staging',
      'origin/staging',
      'feature/x',
      'origin/feature/x',
      'alpha',
      'origin/zeta',
    ]);
  });

  it('원격에만 있는 master 도 맨 앞이다 (로컬이 없거나 아직 받지 않았을 때)', () => {
    expect(order(['*feature/x', 'origin/feature/x', 'origin/master', 'origin/beta'])).toEqual([
      'origin/master',
      'feature/x',
      'origin/feature/x',
      'origin/beta',
    ]);
  });

  it('main 과 master 가 함께 있으면 main 이 먼저다', () => {
    expect(order(['master', 'origin/main', 'main', 'origin/master'])).toEqual([
      'main',
      'origin/main',
      'master',
      'origin/master',
    ]);
  });

  it('같은 이름이 원격 여럿에 있으면 origin 을 먼저, 그다음 원격 이름순으로 붙인다', () => {
    expect(order(['upstream/main', 'origin/main', 'main'])).toEqual([
      'main',
      'origin/main',
      'upstream/main',
    ]);
  });

  it('원격 전체 이름만 즐겨찾기여도 그 묶음(로컬 포함)이 함께 올라온다', () => {
    expect(
      order(['alpha', 'staging', 'origin/staging'], starred('refs/remotes/origin/staging')),
    ).toEqual(['staging', 'origin/staging', 'alpha']);
  });

  it('master 의 기본 즐겨찾기를 꺼도 master 는 HEAD 바로 뒤에 온다', () => {
    const offMaster = (n: string) =>
      isFavorite({ on: [], off: ['refs/heads/master', 'refs/remotes/origin/master'] }, n);
    expect(order(['alpha', 'master', 'origin/master'], offMaster)).toEqual([
      'master',
      'origin/master',
      'alpha',
    ]);
  });

  it('짝이 비면 비어 있는 그대로 둔다: 푸시 전 master, 로컬이 뒤처진 development', () => {
    expect(order(['master', 'origin/development'])).toEqual(['master', 'origin/development']);
  });

  it('입력 배열은 바꾸지 않는다', () => {
    const input = ['origin/master', 'master'].map(branch);
    const before = [...input];
    orderContaining(input, () => false);
    expect(input).toEqual(before);
  });
});
