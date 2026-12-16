import { expect, it } from 'vitest';
import { formatDocument } from '../features/workspace/editor/format-document';
import { formatterParser } from '../features/workspace/editor/formatter-language';

it.each([
  '.env',
  'a/.env.local',
  'a\\.env.production',
  '.env.development.local',
  '.env.example',
  '.env.sql',
  'local.env',
  'config/app.local.env',
  'production.ENV',
])('환경 파일 이름 우선 %s', (path) => {
  expect(formatterParser(path)).toBe('dotenv');
  expect(formatterParser('file.env.bak')).toBeNull();
  expect(formatterParser('.env/test.sql')).toBe('sql');
});

it.each([
  [
    '.env',
    `export APP = "mGit"\nURL = a=b # keep\nAPP = \nUSER = \${NAME}`,
    `export APP="mGit"\nURL=a=b # keep\nAPP=\nUSER=\${NAME}`,
  ],
  ['local.env', 'KEY = value', 'KEY=value'],
  ['.env.local', '# keep\nA = "abc\nB = 1\n"\nC =  2\n', '# keep\nA = "abc\nB = 1\n"\nC=2\n'],
  [
    'a.properties',
    'app.name : Hello World  \nkey = \\u1234\nkey = 2',
    'app.name=Hello World  \nkey=\\u1234\nkey=2',
  ],
  [
    'a.properties',
    '! A = 1\n# x : v\nk\\:x = 1\na b\nx = a\\\n b = 2',
    '! A = 1\n# x : v\nk\\:x = 1\na b\nx = a\\\n b = 2',
  ],
  [
    'a.xml',
    '<?xml version="1.0"?>\n<r>\n<x>\n <y/>\n</x>\n </r>',
    '<?xml version="1.0"?>\n<r>\n  <x>\n    <y/>\n  </x>\n</r>',
  ],
  [
    'mapper.xml',
    '<mapper>\n<select>select * from t\n<if test="a"> where a=1 </if>\n</select>\n</mapper>',
    '<mapper>\n  <select>select * from t\n<if test="a"> where a=1 </if>\n</select>\n</mapper>',
  ],
  [
    'a.sql',
    'select id,name from users where active=1 order by id;\n',
    'select\n  id,\n  name\nfrom\n  users\nwhere\n  active = 1\norder by\n  id;\n',
  ],
  ['a.js', 'const a=1;', 'const a = 1;\n'],
])('%s 구문과 값 보존 및 반복 실행', async (path, input, expected) => {
  expect(await formatDocument(input, path, 200)).toBe(expected);
  expect(await formatDocument(expected, path, 200)).toBe(expected);
});

it.each([
  '<x><a/></x>',
  '<x xml:space="preserve">\n<a/>\n</x>',
  '<x>\n<![CDATA[\n   code]]>\n</x>',
  '<!DOCTYPE x SYSTEM "local.dtd">\n<x>\n  <!-- a -->\n</x>',
])('XML 보존 %s', async (input) => {
  expect(await formatDocument(input, 'x.xml', 200)).toBe(input);
});
it.each([
  'garbage<a/>',
  '<a><!-- invalid--comment --></a>',
  '<a>',
  '<a></b>',
  '<a><b></a>',
  '<a/><b/>',
])('XML 구문 오류 %s', async (input) => {
  await expect(formatDocument(input, 'x.xml', 200)).rejects.toThrow();
});
it('SQL 주석, 문자열과 파라미터를 유지한다', async () => {
  const input =
    "with t as (select 'a  b' as x from foo) select x from t join bar on t.x=bar.x where x in (select y from z where id=:id);\n-- keep\nupdate foo set a=? where b=$1;";
  const output = await formatDocument(input, 'q.SQL', 80);
  for (const token of ["'a  b'", '-- keep', ':id', '?', '$1', 'join', 'update'])
    expect(output).toContain(token);
  expect(await formatDocument(output, 'q.SQL', 80)).toBe(output);
});
