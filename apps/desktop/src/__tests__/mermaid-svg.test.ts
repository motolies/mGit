import { describe, expect, it, vi } from 'vitest';
import { finishMermaidSvg } from '../features/workspace/markdown/mermaid-svg';
import { tokenColors } from './mermaid-tokens';

const colors = tokenColors('dark');

/** 다듬은 결과의 루트 요소 */
function finish(svg: string): Element {
  return new DOMParser().parseFromString(finishMermaidSvg(svg, colors), 'image/svg+xml')
    .documentElement;
}

/** 루트 속성만 바꿔 만든 SVG */
const svg = (attributes: string, body = '') =>
  `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`;

describe('Mermaid SVG 고유 크기', () => {
  it('viewBox 의 폭·높이를 px 크기로 적고 max-width 만 지운다', () => {
    const root = finish(
      svg('width="100%" style="max-width: 660px; color: red;" viewBox="-50 -10 660 708.25"'),
    );
    expect(root.getAttribute('width')).toBe('660');
    expect(root.getAttribute('height')).toBe('708.25');
    expect(root.getAttribute('style')).not.toContain('max-width');
    expect(root.getAttribute('style')).toContain('color: red');
    expect(root.getAttribute('viewBox')).toBe('-50 -10 660 708.25');
  });

  it('남은 style 이 없으면 속성도 지우고, 이미 있는 높이는 viewBox 에 맞춘다 (journey)', () => {
    const root = finish(
      svg('width="100%" height="565" style="max-width: 900px;" viewBox="0,-25,900,540"'),
    );
    expect(root.hasAttribute('style')).toBe(false);
    expect(root.getAttribute('height')).toBe('540');
  });

  it.each([
    ['viewBox 없음', svg('width="100%"')],
    ['값 부족', svg('viewBox="0 0 100"')],
    ['숫자 아님', svg('viewBox="0 0 NaN 100"')],
    ['무한', svg('viewBox="0 0 Infinity 100"')],
    ['0 폭', svg('viewBox="0 0 0 100"')],
    ['음수 높이', svg('viewBox="0 0 100 -1"')],
    ['XML 오류', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><g></svg>'],
    ['SVG 아님', '<html xmlns="http://www.w3.org/1999/xhtml"/>'],
    ['빈 문자열', ''],
  ])('%s 이면 받은 문자열을 그대로 돌려준다', (_name, source) => {
    expect(finishMermaidSvg(source, colors)).toBe(source);
  });

  it('다듬다 실패해도 그림을 잃지 않는다', () => {
    const serialize = vi
      .spyOn(XMLSerializer.prototype, 'serializeToString')
      .mockImplementation(() => {
        throw new Error('serialize');
      });
    const source = svg('viewBox="0 0 10 10"');
    expect(finishMermaidSvg(source, colors)).toBe(source);
    serialize.mockRestore();
  });
});

describe('Mermaid SVG 색 보정', () => {
  /** 노드 하나짜리 flowchart */
  const node = (shape: string, text = '<text>글자</text>', type = 'flowchart-v2', style = '') =>
    finish(
      svg(
        `aria-roledescription="${type}" viewBox="0 0 10 10"`,
        `<style>${style}</style><g class="node k">${shape}<g class="label">${text}</g></g>`,
      ),
    );
  const textStyle = (root: Element) => root.querySelector('text')?.getAttribute('style') ?? null;

  it('반투명한 면이 겹치면 차례로 섞은 바탕으로 글자를 고른다', () => {
    // 다크 바탕에 흰색 50% 한 겹은 중간 회색(검은 글자), 검정 50% 는 더 어두워져 기본 글자가 읽힌다
    expect(textStyle(node('<rect fill="#ffffff80"/>'))).toContain('fill');
    expect(textStyle(node('<rect fill="#00000080"/>'))).toBeNull();
    const circles =
      '<g class="label-container"><circle fill="#ffffff80"/><circle fill="#ffffff80"/></g>';
    expect(textStyle(node(circles))).toContain('fill');
    // 윤곽(fill="none")은 스타일이 채움을 덮어써도 면이 아니다
    expect(
      textStyle(node('<g><path fill="none" style="fill:#ffffff !important"/></g>')),
    ).toBeNull();
  });

  it('classDef 규칙은 속성과 인라인을 이기고, 인라인 !important 는 규칙을 이긴다', () => {
    const rule = '#m .k rect{fill:#ffeeee!important;stroke:#c00!important;}';
    const label = '<text>글자</text>';
    expect(textStyle(node('<rect fill="#111111"/>', label, 'flowchart-v2', rule))).toContain(
      'fill',
    );
    expect(
      textStyle(node('<rect style="fill:#111111 !important"/>', label, 'flowchart-v2', rule)),
    ).toBeNull();
    expect(textStyle(node('<rect fill="#111111"/>'))).toBeNull();
  });

  it('해석하지 못한 채움과 노드 바탕을 모르는 다이어그램은 건드리지 않는다', () => {
    const black = '<text style="fill:#000">글자</text>';
    for (const fill of ['oklch(0.9 0.1 100)', 'var(--x)', 'url(#g)', 'currentColor'])
      expect(textStyle(node(`<rect fill="${fill}"/>`, black))).toBe('fill:#000');
    expect(textStyle(node('<rect/>', black, 'mindmap'))).toBe('fill:#000');
    // 기본 바탕(--bg-panel)을 아는 다이어그램은 검은 글자를 밝게 옮긴다
    expect(textStyle(node('<rect/>', black))).toContain('!important');
    // 글자색을 읽지 못하면 그대로다
    const unknown = '<text style="fill:var(--c)">글자</text>';
    expect(textStyle(node('<rect fill="#ffffff"/>', unknown))).toBe('fill:var(--c)');
  });

  it('영역의 불투명도(opacity)는 두고, 채움의 불투명도만 1 로 적는다', () => {
    const root = finish(
      svg(
        'viewBox="0 0 10 10"',
        '<g class="cluster"><rect fill="#ffffff" fill-opacity="0.8" opacity="0.9"/></g>',
      ),
    );
    const rect = root.querySelector('rect');
    expect(rect?.getAttribute('style')).toContain('fill-opacity: 1 !important');
    expect(rect?.getAttribute('opacity')).toBe('0.9');
  });

  it('앱 색을 읽지 못하면 크기만 적는다', () => {
    const source = svg('viewBox="0 0 10 10"', '<rect class="rect" fill="#ffffff"/>');
    const out = finishMermaidSvg(source, { ...colors, foreground: 'oklch(0.9 0 0)' });
    expect(out).toContain('width="10"');
    expect(out).not.toContain('!important');
  });
});
