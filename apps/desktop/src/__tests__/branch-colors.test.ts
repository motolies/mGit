// @vitest-environment node
// 개요 표 브랜치 색의 칸 배정 (순수 함수): 같은 이름은 같은 칸, 기본 브랜치 두 이름은 주황색 공유, 한 번 준 칸은 지킨다.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { RepoSummary } from '@mgit/ipc';
import { textHash } from '@mgit/ui';
import { describe, expect, it } from 'vitest';
import { resolveColor, themeTokens } from '../../../../packages/ui/src/contrast';
import { repositoryLab } from '../../../../packages/ui/src/repository-colors';
import {
  assignBranchColors,
  BRANCH_COLOR_COUNT,
  BRANCH_DISTANCES,
  type BranchColors,
  coloredBranch,
} from '../store/branch-colors';

const NONE: BranchColors = new Map();

/** 저장소 루트 기준 경로의 CSS (이 파일은 `apps/desktop/src/__tests__/`) */
function css(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../../../${path}`, import.meta.url)), 'utf8');
}

/** 브랜치 하나를 켠 저장소의 요약 */
function repo(branch: string | null, extra: Partial<RepoSummary> = {}): RepoSummary {
  return {
    path: `/f/${branch ?? 'x'}`,
    name: branch ?? 'x',
    kind: 'standalone',
    color: 0,
    branch,
    detached: false,
    changed: 0,
    conflicted: 0,
    ahead: 0,
    behind: 0,
    op: null,
    lastFetch: null,
    error: null,
    ...extra,
  };
}

const repos = (...branches: string[]) => branches.map((b) => repo(b));
const entries = (colors: BranchColors) => [...colors].sort(([a], [b]) => (a < b ? -1 : 1));

/** 이름 개수만큼의 서로 다른 브랜치 */
const many = (n: number) => Array.from({ length: n }, (_, i) => `feat/topic-${i}`);

/** 선호 칸이 같은(해시가 겹치는) 브랜치 이름 n개. 이름순으로 앞선 것부터 */
function colliding(n: number): string[] {
  const names = Array.from({ length: 200 }, (_, i) => `feat/c-${String(i).padStart(3, '0')}`);
  const wanted = textHash(names[0] ?? '') % 5;
  return names.filter((name) => textHash(name) % 5 === wanted).slice(0, n);
}

describe('색을 받을 브랜치', () => {
  it('분리 HEAD·오류 줄·브랜치를 모르는 줄은 색이 없다', () => {
    expect(coloredBranch(repo('main'))).toBe('main');
    expect(coloredBranch(repo(null, { detached: true }))).toBeNull();
    expect(coloredBranch(repo('main', { error: '읽지 못함' }))).toBeNull();
    expect(coloredBranch(repo(null))).toBeNull();
    expect(
      assignBranchColors([repo(null, { detached: true }), repo('x', { error: 'e' })], NONE).size,
    ).toBe(0);
  });
});

describe('화면의 CSS 와 맞물리는 값', () => {
  it('칸 수는 tokens.css 의 브랜치 색 토큰 수와 같다', () => {
    const tokens = new Set(css('packages/ui/src/tokens.css').match(/--branch-color-\d+(?=:)/g));
    expect(tokens.size).toBe(BRANCH_COLOR_COUNT);
  });

  it('거리 표는 두 테마의 브랜치 색 중 더 작은 OKLab 거리를 쓴다', () => {
    const themes = Object.values(themeTokens(css('packages/ui/src/tokens.css')));
    const tables = themes.map((tokens) => {
      const colors = BRANCH_DISTANCES.map((_, i) =>
        repositoryLab(resolveColor(`--branch-color-${i}`, tokens)),
      );
      return colors.map((a) =>
        colors.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])),
      );
    });
    expect(BRANCH_DISTANCES).toEqual(
      BRANCH_DISTANCES.map((row, i) =>
        row.map((_, j) => Math.round(1000 * Math.min(...tables.map((t) => t[i]?.[j] ?? Infinity)))),
      ),
    );
  });

  // 대비는 ui 패키지의 contrast-table.test.ts 가 이 식(14%, 불투명)으로 계산한다
  it('앞섬/뒤처짐 칩의 배경은 방향 색 14% 를 배경에 불투명하게 섞는다', () => {
    const dashboard = css('apps/desktop/src/features/folder/Dashboard.module.css');
    for (const color of ['--vcs-outgoing', '--vcs-incoming']) {
      expect(dashboard).toContain(`color-mix(in srgb, var(${color}) 14%, var(--bg))`);
    }
  });
});

describe('색 칸 배정', () => {
  it('master와 main은 주황색 한 칸을 공유한다', () => {
    const colors = assignBranchColors(repos('main', 'master', 'master', 'main'), NONE);
    expect(entries(colors)).toEqual([
      ['main', 0],
      ['master', 0],
    ]);
  });

  it('master와 피처 두 개는 두 테마에서 모두 거리가 먼 색을 차례로 고른다', () => {
    const first = 'feature/example-search';
    const second = 'feature/example-order';
    const rows = repos('master', first, first, second);
    const colors = assignBranchColors(rows, NONE);
    expect(colors.get(first)).toBe(4);
    expect(colors.get(second)).toBe(1);
    const kept = assignBranchColors(
      rows,
      new Map([
        ['master', 0],
        [first, 6],
      ]),
    );
    expect(kept.get(first)).toBe(6);
    expect(kept.get(second)).toBe(5);
  });

  it('주요 브랜치가 뒤늦게 나타나도 빌려준 고정색을 되찾는다', () => {
    const before = assignBranchColors(repos(...many(8)), NONE);
    const colors = assignBranchColors(
      repos('staging', 'main', 'development', 'master', ...many(8)),
      before,
    );
    expect(['master', 'main', 'development', 'staging'].map((name) => colors.get(name))).toEqual([
      0, 0, 2, 3,
    ]);
    expect(colors.size).toBe(9);
    expect(new Set(colors.values()).size).toBe(8);
  });

  it.each([2, 3, 5, 8])('서로 다른 브랜치 %i개는 칸이 겹치지 않는다', (n) => {
    const colors = assignBranchColors(repos(...many(n)), NONE);
    expect(colors.size).toBe(n);
    expect(new Set(colors.values()).size).toBe(n);
    for (const slot of colors.values()) {
      expect(slot).toBeGreaterThanOrEqual(0);
      expect(slot).toBeLessThan(BRANCH_COLOR_COUNT);
    }
  });

  it('해시가 겹치는 이름끼리도 칸이 겹치지 않는다', () => {
    const colors = assignBranchColors(repos(...colliding(6)), NONE);
    expect(new Set(colors.values()).size).toBe(6);
  });

  it('줄 순서가 달라도 결과가 같다', () => {
    const names = ['master', ...colliding(3), ...many(3)];
    const forward = assignBranchColors(repos(...names), NONE);
    const backward = assignBranchColors(repos(...[...names].reverse()), NONE);
    expect(entries(backward)).toEqual(entries(forward));
  });

  it('브랜치가 늘거나 줄어도 남은 브랜치의 칸은 그대로다', () => {
    const base = ['master', ...many(3)];
    const before = assignBranchColors(repos(...base), NONE);
    const grown = assignBranchColors(repos(...base, 'main', 'hotfix/a', 'release/1'), before);
    for (const name of base) {
      expect(grown.get(name)).toBe(before.get(name));
    }
    const shrunk = assignBranchColors(repos('master', 'feat/topic-2'), grown);
    expect(shrunk.get('master')).toBe(0);
    expect(shrunk.get('feat/topic-2')).toBe(before.get('feat/topic-2'));
  });

  it('같은 칸을 바라는 이름이 나중에 나타나도 먼저 받은 이름이 칸을 지킨다', () => {
    const [early, late] = colliding(2) as [string, string];
    const before = assignBranchColors(repos(late), NONE);
    // 이름순으로도 저장소 수로도 앞서지만 나중에 온 이름은 다른 칸을 받는다
    const after = assignBranchColors(repos(late, early, early, early), before);
    expect(after.get(late)).toBe(before.get(late));
    expect(after.get(early)).not.toBe(after.get(late));
    // 밀려서 받은 칸도 다음 다시 읽기에서 지킨다 (먼저 온 이름이 사라져도 옮겨 가지 않는다)
    const alone = assignBranchColors(repos(early), after);
    expect(alone.get(early)).toBe(after.get(early));
  });

  it('사라졌던 브랜치가 돌아오면 그사이 칸이 비어 있는 한 같은 칸을 받는다', () => {
    const [first, second] = colliding(2) as [string, string];
    // second 는 바라던 칸을 first 에 내주고 다른 칸을 받았다
    const before = assignBranchColors(repos(first, second), NONE);
    const gone = assignBranchColors(repos('master'), before);
    const back = assignBranchColors(repos('master', second), gone);
    expect(back.get(second)).toBe(before.get(second));
  });

  it('사라진 브랜치의 칸은 다른 이름에 넘어갈 수 있고, 그래도 칸마다 이름은 하나다', () => {
    const full = assignBranchColors(repos(...many(8)), NONE);
    const next = assignBranchColors(repos('master', ...many(3)), full);
    expect(next.get('feat/topic-0')).toBe(full.get('feat/topic-0'));
    expect(next.has('master')).toBe(true);
    expect(new Set(next.values()).size).toBe(next.size);
    expect(next.size).toBeLessThanOrEqual(BRANCH_COLOR_COUNT);
  });

  it('칸보다 브랜치가 많으면 고정 이름과 저장소가 많은 이름부터 주고 나머지는 색이 없다', () => {
    const names = many(10);
    const list = [...repos('main', ...names), ...repos('feat/topic-9', 'feat/topic-8')];
    const colors = assignBranchColors(list, NONE);
    expect(colors.size).toBe(BRANCH_COLOR_COUNT);
    expect(colors.get('main')).toBe(0);
    expect(colors.has('feat/topic-9')).toBe(true);
    expect(colors.has('feat/topic-8')).toBe(true);
    expect(colors.has('feat/topic-7')).toBe(false);
  });

  it('넘칠 때도 이미 색이 있는 이름은 새 이름보다 먼저다', () => {
    const before = assignBranchColors(repos(...many(8)), NONE);
    const after = assignBranchColors(repos(...many(8), 'zz/new', 'zz/new', 'zz/new'), before);
    expect(after).toBe(before);
    expect(after.has('zz/new')).toBe(false);
  });

  it('바뀐 것이 없으면 이전 배정을 그대로 돌려준다', () => {
    const list = repos('master', ...many(4));
    const before = assignBranchColors(list, NONE);
    expect(assignBranchColors([...list].reverse(), before)).toBe(before);
    expect(assignBranchColors([], NONE)).toBe(NONE);
  });
});
