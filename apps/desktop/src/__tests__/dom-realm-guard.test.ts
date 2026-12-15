// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 창 경계 가드: 분리한 창은 메인 창이 포털로 다른 창의 문서에 그린다. 그 창의 요소·이벤트는 그 창의 생성자로 만들어지므로,
// 메인 창 전역 생성자로 종류를 가리면 분리한 창에서만 언제나 아니라고 나온다 (변경 파일을 눌러도 diff 가 열리지 않던 결함).
// 비테스트 소스에서 전역 DOM 생성자로 종류를 가리는 식을 찾아, `@mgit/ui` 의 판별 함수(`isElement` 등)를 쓰게 한다.

/** 저장소 루트 (이 파일은 `apps/desktop/src/__tests__/`) */
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** 전역 DOM 생성자로 종류를 가리는 식 */
const GLOBAL_KIND_CHECK =
  /instanceof (Element|HTMLElement|Node|HTML\w+Element|SVGElement|Text|MouseEvent|KeyboardEvent|PointerEvent)\b/;

/** 써도 되는 파일 (저장소 루트 기준 경로 → 사유) */
const EXEMPT_FILES: ReadonlyMap<string, string> = new Map([
  ['packages/ui/src/dom-kind.ts', '창마다 생성자를 골라 쓰는 판별 함수 자신'],
]);

/** 저장소 루트 기준 `/` 구분 경로 */
function repoPath(file: string): string {
  return relative(ROOT, file).split(sep).join('/');
}

/** 검사에서 빼는 파일인지: 테스트·테스트 도우미와 판별 함수 파일 */
function isExempt(path: string): boolean {
  return (
    path.split('/').includes('__tests__') ||
    /\.test\.[cm]?[jt]sx?$/.test(path) ||
    EXEMPT_FILES.has(path)
  );
}

/** 디렉터리 아래의 TS/JS 소스를 모두 모은다 */
function collectSources(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') collectSources(full, out);
    } else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
      out.push(full);
    }
  }
}

/** 검사할 소스 파일 (저장소 루트 기준 경로): `apps/desktop/src/**`, `packages/<이름>/src/**` 에서 제외 대상을 뺀 것 */
function guardedSources(): string[] {
  const roots = [join(ROOT, 'apps/desktop/src')];
  for (const pkg of readdirSync(join(ROOT, 'packages'), { withFileTypes: true })) {
    const src = join(ROOT, 'packages', pkg.name, 'src');
    if (pkg.isDirectory() && existsSync(src)) roots.push(src);
  }
  const files: string[] = [];
  for (const root of roots) collectSources(root, files);
  return files.map(repoPath).filter((path) => !isExempt(path));
}

describe('창 경계 가드', () => {
  it('제외 목록의 파일이 실제로 있다 (목록이 낡지 않게)', () => {
    for (const path of EXEMPT_FILES.keys()) {
      expect(existsSync(join(ROOT, path)), path).toBe(true);
    }
  });

  it('검사 대상에 앱과 모든 화면 패키지의 소스가 들어 있다', () => {
    const files = guardedSources();
    expect(files.length).toBeGreaterThan(100);
    for (const path of [
      'apps/desktop/src/features/detail/ChangedFilesTree.tsx',
      'packages/diff-view/src/DiffView.tsx',
      'packages/merge-editor/src/selection.ts',
      'packages/ui/src/focus-return.ts',
    ]) {
      expect(files).toContain(path);
    }
    expect(files).not.toContain('packages/ui/src/dom-kind.ts');
  });

  it('식이 전역 생성자 검사를 잡고, 창을 고른 생성자는 잡지 않는다', () => {
    expect(GLOBAL_KIND_CHECK.test('target instanceof Element')).toBe(true);
    expect(GLOBAL_KIND_CHECK.test('!(x instanceof HTMLInputElement)')).toBe(true);
    expect(GLOBAL_KIND_CHECK.test('event instanceof KeyboardEvent')).toBe(true);
    expect(GLOBAL_KIND_CHECK.test('error instanceof Error')).toBe(false);
    expect(GLOBAL_KIND_CHECK.test('value instanceof ctor')).toBe(false);
  });

  it('비테스트 소스가 전역 DOM 생성자로 종류를 가리지 않는다', () => {
    const hits: string[] = [];
    for (const path of guardedSources()) {
      const lines = readFileSync(join(ROOT, path), 'utf8').split('\n');
      for (const [index, line] of lines.entries()) {
        if (GLOBAL_KIND_CHECK.test(line)) hits.push(`${path}:${index + 1}: ${line.trim()}`);
      }
    }
    expect(
      hits,
      '분리한 창의 요소·이벤트는 그 창의 생성자로 만들어져 전역 생성자 검사가 언제나 거짓이다. ' +
        "`import { isElement, isHTMLElement, isNode, isInput, isTextArea, isButton, isKeyboardEvent, isPointerEvent } from '@mgit/ui'` 를 쓴다 " +
        '(주석에 걸렸으면 주석의 표현을 바꾼다)',
    ).toEqual([]);
  });
});
