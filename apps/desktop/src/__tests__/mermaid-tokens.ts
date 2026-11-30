import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { themeTokens } from '../../../../packages/ui/src/contrast';
import {
  type MermaidColors,
  type MermaidTheme,
  mermaidColors,
} from '../features/workspace/markdown/mermaid-palette';

const tokens = themeTokens(
  readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../../../../packages/ui/src/tokens.css'),
    'utf8',
  ),
);

/** 실제 토큰(`tokens.css`)을 문서에 적용해 다이어그램이 쓰는 색을 읽는다. 문서는 되돌려 둔다 */
export function tokenColors(theme: MermaidTheme): MermaidColors {
  const style = document.documentElement.style;
  const names = [...tokens[theme].keys()];
  for (const name of names) style.setProperty(name, tokens[theme].get(name) ?? '');
  try {
    return mermaidColors(theme);
  } finally {
    for (const name of names) style.removeProperty(name);
  }
}
