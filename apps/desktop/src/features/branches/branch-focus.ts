// 폴더 탭 branch 트리 더블클릭·Enter 의 저장소 범위: checkout 하지 않고 로그를 그 branch 만으로 거르면서, 그 branch 가 있는
// 저장소로 좁힌다 (ref 범위는 그 branch 하나라 여기서 정할 것이 없다).

import type { FolderBranch } from '@mgit/ipc';

/**
 * 폴더 탭 더블클릭의 저장소 범위: 그 branch 가 있는 저장소(폴더 저장소 목록의 순서). 모든 저장소에 있거나 목록에서 하나도
 * 찾지 못하면 좁히지 않는다(빈 목록 = 전부) — 범위 칩이 "전부"와 같은 것을 따로 보이지 않게
 */
export function folderFocusScope(
  branch: FolderBranch,
  repos: readonly { path: string }[],
): string[] {
  const has = new Set(branch.repos.map((r) => r.path));
  const scope = repos.filter((r) => has.has(r.path)).map((r) => r.path);
  return scope.length === repos.length ? [] : scope;
}
