import { cleanup, render } from '@testing-library/react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { afterEach, describe, expect, it } from 'vitest';
import { remarkLocalLinks } from '../features/workspace/markdown/local-links';

afterEach(cleanup);

/** 미리보기와 같은 플러그인 차례로 그린다. */
function draw(text: string) {
  return render(
    <ReactMarkdown skipHtml remarkPlugins={[remarkGfm, remarkLocalLinks]}>
      {text}
    </ReactMarkdown>,
  ).container;
}

/** 그린 링크의 [글자, 디코드한 주소] 목록 */
function links(text: string) {
  return [...draw(text).querySelectorAll('a')].map((a) => [
    a.textContent,
    decodeURIComponent(a.getAttribute('href') ?? ''),
  ]);
}

describe('공백이 든 로컬 경로 링크', () => {
  it('목록 안의 공백 경로를 링크로 그린다 (신고된 원문)', () => {
    expect(links('- [종무식 23일, 아이디어](./종무식 프로그램 델레오 홈쇼핑 퀴즈쇼.md)')).toEqual([
      ['종무식 23일, 아이디어', './종무식 프로그램 델레오 홈쇼핑 퀴즈쇼.md'],
    ]);
  });
  it('여러 개·인용·표·여러 줄 문단·제목에서도 그린다', () => {
    expect(links('앞 [가](./a b.md) 사이 [나](c d.txt) 뒤')).toEqual([
      ['가', './a b.md'],
      ['나', 'c d.txt'],
    ]);
    cleanup();
    expect(links('> 인용\n> [가](../a b.md)\n\n| 표 |\n| - |\n| [나](./c d.md) |')).toEqual([
      ['가', '../a b.md'],
      ['나', './c d.md'],
    ]);
    cleanup();
    expect(links('## [가](./a b.md)\n\n첫 줄\n둘째 [나](./c d.md)')).toEqual([
      ['가', './a b.md'],
      ['나', './c d.md'],
    ]);
  });
  it('괄호가 든 이름, 조각, 제목을 받는다', () => {
    expect(links('[가](./a (1) b.md) [나](./c d.md#제목 하나)')).toEqual([
      ['가', './a (1) b.md'],
      ['나', './c d.md#제목 하나'],
    ]);
    cleanup();
    const link = draw('[가](./a b.md "설명 글")').querySelector('a');
    expect(link?.getAttribute('title')).toBe('설명 글');
    expect(decodeURIComponent(link?.getAttribute('href') ?? '')).toBe('./a b.md');
  });
  it('주소로 바뀐 글자가 같은 문단에 있어도 그린다', () => {
    expect(links('문의 me@example.test 참고 [가](./a b.md)')).toContainEqual(['가', './a b.md']);
  });
  it('공백 경로 그림도 그린다', () => {
    const image = draw('![그림](./이미지 폴더/a b.png)').querySelector('img');
    expect(image?.getAttribute('alt')).toBe('그림');
    expect(decodeURIComponent(image?.getAttribute('src') ?? '')).toBe('./이미지 폴더/a b.png');
  });
  it('코드·이스케이프·일반 글·외부 주소·절대 경로는 그대로 둔다', () => {
    for (const text of [
      '`[가](./a b.md)`',
      '```\n[가](./a b.md)\n```',
      '\\[가](./a b.md)',
      '[가\\](./a b.md)',
      '[10/29](설명 문장)',
      '[가](/a b.md)',
      '[가](C:/a b.md)',
      '[가](javascript: b.md)',
      '[](./a b.md)',
      '[가] (./a b.md)',
    ]) {
      expect(links(text), text).toEqual([]);
      cleanup();
    }
    // 이스케이프한 것만 빼고 뒤의 링크는 그린다
    expect(links('\\[가](./a b.md) [가](./a b.md)')).toEqual([['가', './a b.md']]);
  });
  it('표준 링크는 바꾸지 않고 링크 안에 링크를 넣지 않는다', () => {
    expect(links('[가](./a%20b.md) [나](<./c d.md>) [다](https://example.test)')).toEqual([
      ['가', './a b.md'],
      ['나', './c d.md'],
      ['다', 'https://example.test'],
    ]);
  });
});
