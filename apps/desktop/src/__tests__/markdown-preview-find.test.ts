import { MAX_MATCHES } from '@mgit/diff-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearMatches,
  findPreviewMatches,
  matchBounds,
  type PreviewMatch,
  type PreviewTextIndex,
  paintMatches,
  previewTextIndex,
} from '../features/workspace/markdown/preview-find';

afterEach(() => vi.unstubAllGlobals());

/** HTML 로 미리보기 본문을 만든다 */
function body(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

/** 본문에서 글자를 찾는다 */
function find(html: string, text: string, caseSensitive = false) {
  const index = previewTextIndex(body(html));
  return { index, ...findPreviewMatches(index, { text, caseSensitive }) };
}

/** 일치가 가리키는 DOM 의 글자 */
function textOf(index: PreviewTextIndex, match: PreviewMatch | undefined): string {
  if (!match) throw new Error('missing match');
  const bounds = matchBounds(index, match);
  const range = document.createRange();
  range.setStart(bounds.startContainer, bounds.startOffset);
  range.setEnd(bounds.endContainer, bounds.endOffset);
  return range.toString();
}

describe('미리보기 글자 색인', () => {
  it('인라인 요소의 경계를 넘는 일치를 찾는다', () => {
    const { index, list } = find('<p>foo <strong>bar</strong> baz</p>', 'foo bar');
    expect(list).toHaveLength(1);
    expect(textOf(index, list[0])).toBe('foo bar');
    const bounds = matchBounds(index, list[0] as PreviewMatch);
    expect(bounds.startContainer.parentElement?.tagName).toBe('P');
    expect(bounds.endContainer.parentElement?.tagName).toBe('STRONG');
  });
  it('문단·목록 항목·표 칸을 넘는 일치는 없다', () => {
    expect(find('<p>ab</p><p>cd</p>', 'bc').list).toHaveLength(0);
    expect(find('<ul><li>ab</li><li>cd</li></ul>', 'bc').list).toHaveLength(0);
    // 표는 칸 사이에 공백 노드가 없어 경계를 넣지 않으면 옆 칸 글자가 붙는다
    expect(find('<table><tr><td>ab</td><td>cd</td></tr></table>', 'bc').list).toHaveLength(0);
    expect(find('<table><tr><td>ab</td><td>cd</td></tr></table>', 'cd').list).toHaveLength(1);
  });
  it('문단 안의 줄바꿈은 공백으로 찾고, 코드 블록의 줄은 넘지 않는다', () => {
    const { index, list } = find('<p>foo\nbar</p>', 'foo bar');
    expect(list).toHaveLength(1);
    expect(textOf(index, list[0])).toBe('foo\nbar');
    expect(find('<pre><code>foo\nbar</code></pre>', 'foo bar').list).toHaveLength(0);
    expect(find('<pre><code>foo\nbar</code></pre>', 'bar').list).toHaveLength(1);
  });
  it('블록 사이의 구조용 줄바꿈을 지나 이어지지 않는다', () => {
    expect(find('<p>foo</p>\n<p>bar</p>', 'foo bar').list).toHaveLength(0);
  });
  it('닫힌 원문·단추·상태 문구는 찾지 않고, 펼친 원문은 찾는다', () => {
    const details = (open: string) =>
      `<details${open}><summary>원문 보기</summary><pre><code>graph TD</code></pre></details>`;
    expect(find(details(''), 'graph').list).toHaveLength(0);
    expect(find(details(' open'), 'graph').list).toHaveLength(1);
    expect(find(details(' open'), '원문').list).toHaveLength(0);
    expect(find('<p>본문</p><button>크게 보기</button>', '보기').list).toHaveLength(0);
    expect(find('<span role="status">불러오는 중</span>', '불러').list).toHaveLength(0);
    expect(find('<div role="alert">오류</div>', '오류').list).toHaveLength(0);
  });
  it('대소문자는 고를 때만 가린다', () => {
    expect(find('<p>Foo foo FOO</p>', 'foo').list).toHaveLength(3);
    expect(find('<p>Foo foo FOO</p>', 'foo', true).list).toHaveLength(1);
  });
  it('정규식 기호를 글자 그대로 찾는다', () => {
    const { index, list } = find('<p>a.b axb (c)</p>', 'a.b');
    expect(list).toHaveLength(1);
    expect(textOf(index, list[0])).toBe('a.b');
    expect(find('<p>a.b axb (c)</p>', '(c)').list).toHaveLength(1);
  });
  it('일치의 끝은 마지막 글자가 든 노드에서 잰다', () => {
    const { index, list } = find('<p>ab<em>cd</em></p>', 'ab');
    const bounds = matchBounds(index, list[0] as PreviewMatch);
    expect(bounds.endContainer).toBe(bounds.startContainer);
    expect(bounds.endOffset).toBe(2);
    const next = find('<p>ab<em>cd</em></p>', 'cd');
    const second = matchBounds(next.index, next.list[0] as PreviewMatch);
    expect(second.startContainer.parentElement?.tagName).toBe('EM');
    expect(second.startOffset).toBe(0);
  });
  it('일치가 많으면 상한에서 끊고 알린다', () => {
    const result = find(`<p>${'a'.repeat(MAX_MATCHES + 1)}</p>`, 'a');
    expect(result.list).toHaveLength(MAX_MATCHES);
    expect(result.truncated).toBe(true);
    expect(find('<p>aaa</p>', 'a').truncated).toBe(false);
  });
  it('검색어가 비면 일치가 없다', () => {
    expect(find('<p>abc</p>', '').list).toHaveLength(0);
  });
});

describe('일치 강조 등록', () => {
  /** CSS Custom Highlight API 흉내: 이름마다 범위 집합 */
  class FakeHighlight extends Set<AbstractRange> {
    priority = 0;
  }
  function stub() {
    const registry = new Map<string, FakeHighlight>();
    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', { highlights: registry });
    return registry;
  }
  const range = () => new StaticRange(matchBounds(...one('<p>abc</p>', 'b')));
  /** 일치 하나의 (색인, 일치) */
  function one(html: string, text: string): [PreviewTextIndex, PreviewMatch] {
    const { index, list } = find(html, text);
    return [index, list[0] as PreviewMatch];
  }

  it('미리보기마다 자기 범위만 넣고 빼며, 현재 항목은 더 높은 차례로 덧칠한다', () => {
    const registry = stub();
    const first = {};
    const second = {};
    const [a, b, c] = [range(), range(), range()];
    paintMatches(first, [a, b], a);
    paintMatches(second, [c], null);
    expect([...(registry.get('mgit-find') ?? [])]).toEqual([a, b, c]);
    expect([...(registry.get('mgit-find-current') ?? [])]).toEqual([a]);
    expect(registry.get('mgit-find-current')?.priority).toBeGreaterThan(
      registry.get('mgit-find')?.priority ?? 0,
    );
    clearMatches(first);
    expect([...(registry.get('mgit-find') ?? [])]).toEqual([c]);
    expect(registry.has('mgit-find-current')).toBe(false);
    clearMatches(second);
    expect(registry.size).toBe(0);
  });
  it('같은 일치 목록이면 현재 항목만 바꾼다', () => {
    const registry = stub();
    const owner = {};
    const all = [range(), range()];
    paintMatches(owner, all, all[0] ?? null);
    const add = vi.spyOn(registry.get('mgit-find') as FakeHighlight, 'add');
    paintMatches(owner, all, all[1] ?? null);
    expect(add).not.toHaveBeenCalled();
    expect([...(registry.get('mgit-find-current') ?? [])]).toEqual([all[1]]);
  });
  it('API 가 없으면 아무 일도 하지 않는다', () => {
    expect(() => paintMatches({}, [range()], null)).not.toThrow();
    expect(() => clearMatches({})).not.toThrow();
  });
});
