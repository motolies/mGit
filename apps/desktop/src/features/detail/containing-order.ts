// 커밋을 포함하는 브랜치 줄(CD-03)의 화면 순서. 코어는 "현재 → 로컬 → 원격(각각 이름순)" 으로 주고, 화면은 이 함수로
// 로컬과 같은 이름의 원격을 나란히 붙이고 main·master·즐겨찾기를 앞으로 당긴다 — 배포 브랜치(master·staging·development)까지
// 병합·푸시됐는지를 한눈에 보게. 짝이 비면(`master` 뒤에 `origin/master` 가 없으면) 그 자체가 "아직 푸시 전" 신호다.

import type { ContainingBranch } from '@mgit/ipc';
import { DEFAULT_FAVORITE_BRANCHES } from '../branches/branch-favorites';

/** 원격 쪽 우선 이름. 같은 묶음의 원격 가운데 맨 앞에 둔다 */
const PRIMARY_REMOTE = 'origin';

/** 로컬 브랜치와 같은 이름의 원격 브랜치들 */
interface Group {
  /** 묶음 열쇠: 로컬 이름, 원격이면 원격 이름을 뗀 브랜치 이름 */
  key: string;
  local: ContainingBranch | null;
  remotes: ContainingBranch[];
}

/**
 * 원격 브랜치의 짧은 이름을 (원격 이름, 브랜치 이름)으로 나눈다: `origin/feature/x` → `['origin', 'feature/x']`.
 * 원격 이름은 첫 `/` 까지로 본다 — 기본 즐겨찾기 판정(`isDefaultFavorite`)과 같은 규칙이다
 */
function splitRemote(shortName: string): [string, string] {
  const slash = shortName.indexOf('/');
  return slash > 0 ? [shortName.slice(0, slash), shortName.slice(slash + 1)] : ['', shortName];
}

/** 브랜치가 들어갈 묶음의 열쇠 */
function groupKey(branch: ContainingBranch): string {
  return branch.remote ? splitRemote(branch.shortName)[1] : branch.shortName;
}

/**
 * 묶음의 단계 (작을수록 앞): main·master(즐겨찾기를 껐어도 고정, 원격만 있어도) → 즐겨찾기가 하나라도 든 묶음 →
 * 현재 브랜치 → 로컬이 있는 나머지 → 원격만 있는 나머지
 */
function tierOf(group: Group, isFavorite: (fullName: string) => boolean): number {
  const fixed = DEFAULT_FAVORITE_BRANCHES.indexOf(group.key);
  if (fixed >= 0) {
    return fixed;
  }
  const base = DEFAULT_FAVORITE_BRANCHES.length;
  const members = group.local ? [group.local, ...group.remotes] : group.remotes;
  if (members.some((branch) => isFavorite(branch.name))) {
    return base;
  }
  if (group.local?.current) {
    return base + 1;
  }
  return group.local ? base + 2 : base + 3;
}

/** 같은 묶음의 원격 순서: `origin` 먼저, 그다음 원격 이름순 */
function compareRemotes(a: ContainingBranch, b: ContainingBranch): number {
  const [remoteA] = splitRemote(a.shortName);
  const [remoteB] = splitRemote(b.shortName);
  return (
    Number(remoteB === PRIMARY_REMOTE) - Number(remoteA === PRIMARY_REMOTE) ||
    remoteA.localeCompare(remoteB)
  );
}

/**
 * 포함 브랜치를 화면 순서로 늘어놓은 새 배열 (입력은 그대로 둔다). 같은 이름의 로컬·원격을 한 묶음으로 모아
 * 로컬 → 원격(`origin` 먼저) 순으로 붙이고, 묶음은 `tierOf` 단계 → 이름순이다.
 * `isFavorite` 는 전체 ref 이름(`refs/heads/x`, `refs/remotes/origin/x`)으로 즐겨찾기인지 답한다
 */
export function orderContaining(
  branches: readonly ContainingBranch[],
  isFavorite: (fullName: string) => boolean,
): ContainingBranch[] {
  const groups = new Map<string, Group>();
  for (const branch of branches) {
    const key = groupKey(branch);
    let group = groups.get(key);
    if (!group) {
      group = { key, local: null, remotes: [] };
      groups.set(key, group);
    }
    if (branch.remote) {
      group.remotes.push(branch);
    } else {
      group.local = branch;
    }
  }
  const ranked = [...groups.values()].map((group) => ({ group, tier: tierOf(group, isFavorite) }));
  ranked.sort((a, b) => a.tier - b.tier || a.group.key.localeCompare(b.group.key));
  return ranked.flatMap(({ group }) => {
    const remotes = [...group.remotes].sort(compareRemotes);
    return group.local ? [group.local, ...remotes] : remotes;
  });
}
