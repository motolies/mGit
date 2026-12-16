// @vitest-environment node
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('모든 창의 텍스트 클립보드는 소유 문서를 받는 공통 함수를 거친다', () => {
  const cwd = fileURLToPath(new URL('../../../../', import.meta.url));
  const files = globSync(
    [
      'apps/desktop/src/**/*.ts',
      'apps/desktop/src/**/*.tsx',
      'packages/*/src/**/*.ts',
      'packages/*/src/**/*.tsx',
    ],
    { cwd },
  );
  expect(
    files.filter(
      (path) =>
        !path.includes('__tests__') &&
        /\bnavigator\s*\??\.\s*clipboard\b/.test(readFileSync(join(cwd, path), 'utf8')),
    ),
  ).toEqual(['packages/ui/src/clipboard.ts']);
});
