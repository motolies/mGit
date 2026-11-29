// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 포커스 링 가드: 링은 조작 요소(단추·입력·링크)에만 그린다. 전역 규칙(`packages/ui/src/tokens.css`)이 허용 목록이라 새 영역은
// 저절로 조용하므로, 컴포넌트 모듈이 영역·목록에 파란 테두리를 다시 그리는 것만 잡는다. 목록 안의 위치는 행 배경으로 알린다.
// `:focus-within` 은 안쪽 입력칸의 표시라 보지 않는다.

/** 저장소 루트 (이 파일은 `apps/desktop/src/__tests__/`) */
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** 링을 그리지 않는 영역·행: 파일 이름 → 클래스들. 같은 이름(`.row` 등)이 다른 파일에서는 단추일 수 있어 파일마다 적는다 */
const QUIET: ReadonlyMap<string, readonly string[]> = new Map([
  ['BranchTree.module.css', ['tree', 'row']],
  ['ChangedFilesTree.module.css', ['tree', 'row']],
  ['CommandLogPanel.module.css', ['panel', 'row']],
  ['CommitDetailPane.module.css', ['pane']],
  ['Dashboard.module.css', ['row']],
  ['DiffView.module.css', ['scroller', 'horizontal']],
  ['FileList.module.css', ['list', 'file']],
  ['FileView.module.css', ['scroller']],
  ['FolderCommitTree.module.css', ['tree', 'row']],
  ['GitLogSplit.module.css', ['branches', 'graph']],
  ['GraphView.module.css', ['wrapper', 'scroller']],
  ['PrList.module.css', ['list', 'row']],
  ['ProjectTree.module.css', ['tree', 'row']],
  ['RepoGitLog.module.css', ['detail']],
  ['StashTab.module.css', ['list', 'row']],
  ['TagsDoc.module.css', ['list', 'row']],
  ['WorkspaceShell.module.css', ['area']],
  ['history.module.css', ['blame', 'dialog']],
  ['ConfirmDialog.module.css', ['dialog']],
]);

/** CSS 규칙 하나 */
interface Rule {
  /** 저장소 루트 기준 경로 */
  path: string;
  /** 쉼표로 나눈 선택자 하나 */
  selector: string;
  body: string;
}

/** 폴더 아래의 CSS 모듈 전부 */
function cssModules(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist') {
      return [];
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return cssModules(path);
    }
    return entry.name.endsWith('.module.css') ? [path] : [];
  });
}

/** 괄호(`:is(…)`) 밖의 쉼표로 선택자 목록을 나눈다 */
function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of list) {
    depth += ch === '(' ? 1 : ch === ')' ? -1 : 0;
    if (ch === ',' && depth === 0) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  return [...out, current.trim()].filter(Boolean);
}

/** 주석을 뺀 CSS 의 (가장 안쪽) 규칙들 */
function rulesOf(path: string): Rule[] {
  const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const shown = relative(ROOT, path).split(sep).join('/');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, list = '', body = '']) =>
    splitSelectors(list).map((selector) => ({ path: shown, selector, body })),
  );
}

/** 규칙이 포커스 상태(`:focus`·`:focus-visible`)에 걸리는지 */
const onFocus = (selector: string) => /:focus(?:-visible)?(?![\w-])/.test(selector);

/** 선택자가 마지막으로 가리키는 요소에 그 클래스가 있는지 */
const targets = (selector: string, name: string) =>
  new RegExp(`\\.${name}(?![\\w-])[^\\s>+~]*$`).test(selector);

/** 네 변을 두르는 테두리를 그리는지 (`outline: none` 은 끄는 것이라 아니다) */
const drawsRing = (body: string) =>
  /outline:\s*(?!none)[^;]+/.test(body) || /box-shadow:\s*(?:inset\s+)?0 0 0 /.test(body);

const rules = [join(ROOT, 'apps/desktop/src'), join(ROOT, 'packages')]
  .flatMap(cssModules)
  .flatMap(rulesOf);

/** 실패 때 보일 이름 */
const shown = (rule: Rule) => `${rule.path}: ${rule.selector}`;

describe('포커스 링은 조작 요소에만', () => {
  it('영역·목록·행은 포커스를 받아도 테두리를 그리지 않는다', () => {
    const found = rules.filter((rule) => {
      const names = QUIET.get(rule.path.slice(rule.path.lastIndexOf('/') + 1)) ?? [];
      return (
        onFocus(rule.selector) &&
        names.some((name) => targets(rule.selector, name)) &&
        drawsRing(rule.body)
      );
    });
    expect(found.map(shown)).toEqual([]);
  });

  it('목록의 커서 행은 테두리가 아니라 배경으로 그린다', () => {
    const cursor = rules.filter((rule) => rule.selector.includes('data-cursor'));
    expect(cursor.filter((rule) => drawsRing(rule.body)).map(shown)).toEqual([]);
    // 커서를 그리는 네 목록이 배경을 준다 (규칙이 통째로 사라지면 키보드 위치가 보이지 않는다)
    const painted = cursor.filter((rule) => /background:/.test(rule.body)).map((rule) => rule.path);
    expect(painted.map((path) => path.slice(path.lastIndexOf('/') + 1)).sort()).toEqual([
      'BranchTree.module.css',
      'PrList.module.css',
      'StashTab.module.css',
      'TagsDoc.module.css',
    ]);
  });

  it('행이 직접 포커스를 받는 목록은 배경으로 위치를 알린다', () => {
    for (const [file, name] of [
      ['CommandLogPanel.module.css', 'row'],
      ['Dashboard.module.css', 'row'],
      ['FileList.module.css', 'file'],
    ] as const) {
      const painted = rules.some(
        (rule) =>
          rule.path.endsWith(`/${file}`) &&
          onFocus(rule.selector) &&
          targets(rule.selector, name) &&
          /background:/.test(rule.body),
      );
      expect(painted, file).toBe(true);
    }
  });

  it('포커스 때 안쪽 테두리(box-shadow)로 영역을 두르는 규칙이 없다', () => {
    const found = rules.filter(
      (rule) => onFocus(rule.selector) && /box-shadow:\s*inset 0 0 0 /.test(rule.body),
    );
    expect(found.map(shown)).toEqual([]);
  });
});
