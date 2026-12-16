import type { Plugin } from 'prettier';
import { format } from 'prettier/standalone';
import { formatterParser } from './formatter-language';

/** 필요한 문법만 불러오며 모든 코드는 앱 번들에서 읽는다. */
async function pluginsFor(parser: string): Promise<Plugin[]> {
  switch (parser) {
    case 'babel':
      return [await import('prettier/plugins/babel'), await import('prettier/plugins/estree')];
    case 'typescript':
      return [await import('prettier/plugins/typescript'), await import('prettier/plugins/estree')];
    case 'json':
    case 'jsonc':
      return [await import('prettier/plugins/babel'), await import('prettier/plugins/estree')];
    case 'html':
      return [await import('prettier/plugins/html')];
    case 'css':
    case 'scss':
    case 'less':
      return [await import('prettier/plugins/postcss')];
    case 'markdown':
      return [await import('prettier/plugins/markdown')];
    case 'yaml':
      return [await import('prettier/plugins/yaml')];
    case 'java': {
      const { Parser } = await import('web-tree-sitter');
      const wasm = (await import('web-tree-sitter/web-tree-sitter.wasm?url')).default;
      await Parser.init({ locateFile: () => wasm });
      return [(await import('prettier-plugin-java')).default];
    }
    default:
      return [];
  }
}
/** 포맷 엔진은 요청한 파일 종류에 따라 작업자 안에서만 불러온다. */
export async function formatDocument(
  text: string,
  path: string,
  printWidth: number,
): Promise<string> {
  const parser = formatterParser(path);
  if (!parser) throw new Error('Unsupported file type');
  if (parser === 'dotenv' || parser === 'properties') {
    const { formatSettings } = await import('./format-settings');
    return formatSettings(text, parser);
  }
  if (parser === 'xml') return (await import('./format-xml')).formatXml(text);
  if (parser === 'sql') {
    const { sql, formatDialect } = await import('sql-formatter');
    if (!text.trim()) return text;
    const result = formatDialect(text, {
      dialect: sql,
      tabWidth: 2,
      keywordCase: 'preserve',
      expressionWidth: printWidth,
      paramTypes: { named: [':'], numbered: ['$'] },
    });
    return result + (text.endsWith('\n') ? '\n' : '');
  }
  return format(text, {
    parser,
    plugins: await pluginsFor(parser),
    printWidth,
    endOfLine: 'lf',
    embeddedLanguageFormatting: 'off',
  });
}
