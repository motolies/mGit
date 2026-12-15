import { type DiffFindQuery, literalPattern, MAX_MATCHES } from '@mgit/diff-view';

/** 블록 경계에 넣는 글자. 입력칸으로 넣을 수 없는 비문자라 어떤 검색어와도 일치하지 않는다 */
const BOUNDARY = '￿';
/** 글이 따로 흐르는 요소. 이 요소가 바뀌는 곳을 넘는 일치는 없다 (표는 칸 사이 공백 노드가 없어 옆 칸 글자가 붙는다) */
const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, pre, td, th, blockquote, summary, dt, dd, div';
/** 문서 글이 아닌 것: 조작 단추, 불러오는 중·오류 문구, 닫혀 있어 보이지 않는 원문 */
const SKIPPED = 'button, summary, [role="status"], [role="alert"], details:not([open])';

/** 미리보기 본문의 글자 색인: 텍스트 노드를 이어 붙인 글과, 노드마다 그 글에서의 시작 위치 */
export interface PreviewTextIndex {
  text: string;
  /** 문서 순서대로 (시작 위치가 커지는 순서) */
  nodes: readonly { node: Text; start: number }[];
}

/** 일치 하나: 이어 붙인 글에서의 범위 (끝은 포함하지 않는다) */
export interface PreviewMatch {
  from: number;
  to: number;
}

export interface PreviewMatches {
  /** 위에서 아래로 */
  list: readonly PreviewMatch[];
  /** `MAX_MATCHES` 에서 끊었는지 */
  truncated: boolean;
}

export const NO_PREVIEW_MATCHES: PreviewMatches = { list: [], truncated: false };

/**
 * 본문의 글자 색인을 만든다. DOM 은 바꾸지 않는다. 문단 안의 줄바꿈은 화면에서 공백이라 같은 길이의 공백으로 바꾸고(위치는
 * 그대로다), 코드 블록의 줄바꿈은 둔다 — 검색어는 한 줄이라 코드의 줄을 넘는 일치는 없다
 */
export function previewTextIndex(root: Element): PreviewTextIndex {
  const nodes: { node: Text; start: number }[] = [];
  let text = '';
  let last: Element | null = null;
  const visit = (parent: Node, block: Element, code: boolean): void => {
    for (const child of parent.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const data = (child as Text).data;
        if (data === '') continue;
        if (last !== null && last !== block) text += BOUNDARY;
        last = block;
        nodes.push({ node: child as Text, start: text.length });
        text += code ? data : data.replaceAll('\n', ' ');
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const element = child as Element;
        if (element.matches(SKIPPED)) continue;
        visit(
          element,
          element.matches(BLOCKS) ? element : block,
          code || element.tagName === 'PRE',
        );
      }
    }
  };
  visit(root, root, false);
  return { text, nodes };
}

/** 색인에서 글자를 찾는다. 검색어가 비어 있으면 일치가 없다 */
export function findPreviewMatches(index: PreviewTextIndex, query: DiffFindQuery): PreviewMatches {
  if (query.text === '') return NO_PREVIEW_MATCHES;
  const list: PreviewMatch[] = [];
  for (const hit of index.text.matchAll(literalPattern(query))) {
    if (list.length >= MAX_MATCHES) return { list, truncated: true };
    list.push({ from: hit.index, to: hit.index + hit[0].length });
  }
  return { list, truncated: false };
}

/** 글자 위치가 든 노드 (시작 위치가 그 위치 이하인 마지막 노드) */
function nodeAt(index: PreviewTextIndex, position: number): { node: Text; start: number } {
  let low = 0;
  let high = index.nodes.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if ((index.nodes[middle]?.start ?? 0) <= position) low = middle;
    else high = middle - 1;
  }
  const found = index.nodes[low];
  if (!found) throw new RangeError('empty preview index');
  return found;
}

/** 일치의 DOM 범위. 끝은 마지막 글자가 든 노드에서 잰다 (다음 노드의 처음이 아니다) */
export function matchBounds(index: PreviewTextIndex, match: PreviewMatch): StaticRangeInit {
  const first = nodeAt(index, match.from);
  const final = nodeAt(index, match.to - 1);
  return {
    startContainer: first.node,
    startOffset: match.from - first.start,
    endContainer: final.node,
    endOffset: match.to - final.start,
  };
}

/** 칠할 이름 둘: 모든 일치와, 그 위에 덧칠하는 현재 항목 (`MarkdownPreview.module.css` 의 `::highlight()` 와 같은 이름) */
const HIGHLIGHT_ALL = 'mgit-find';
const HIGHLIGHT_CURRENT = 'mgit-find-current';

/** 미리보기 하나가 칠해 둔 범위 */
interface Painted {
  registry: HighlightRegistry;
  all: readonly AbstractRange[];
  current: AbstractRange | null;
}
const painted = new WeakMap<object, Painted>();

/** 칠할 곳. CSS Custom Highlight API 가 없으면(테스트 환경 등) null 이고 칠하기만 건너뛴다 */
function highlights(win: Window & typeof globalThis): HighlightRegistry | null {
  return win.CSS && win.Highlight && win.CSS.highlights ? win.CSS.highlights : null;
}

/** 이름의 공유 `Highlight`. 미리보기가 여럿이어도(편집기 그룹 둘) 이름마다 하나를 함께 쓴다 */
function shared(
  Highlight: typeof globalThis.Highlight,
  registry: HighlightRegistry,
  name: string,
  priority: number,
): Highlight {
  let highlight = registry.get(name);
  if (!highlight) {
    highlight = new Highlight();
    highlight.priority = priority;
    registry.set(name, highlight);
  }
  return highlight;
}

/** 이름에서 범위들을 빼고, 비면 이름도 지운다 */
function remove(registry: HighlightRegistry, name: string, ranges: Iterable<AbstractRange>): void {
  const highlight = registry.get(name);
  if (!highlight) return;
  for (const range of ranges) highlight.delete(range);
  if (highlight.size === 0) registry.delete(name);
}

/**
 * 미리보기(`owner`)의 일치 강조를 바꾼다. DOM 을 바꾸지 않고 범위만 등록한다. 다른 미리보기의 강조는 건드리지 않는다.
 * `all` 이 앞과 같은 배열이면 현재 항목만 바꾼다 (다음·이전 이동)
 */
export function paintMatches(
  owner: object,
  all: readonly AbstractRange[],
  current: AbstractRange | null,
): void {
  const before = painted.get(owner);
  const win = all[0]?.startContainer?.ownerDocument?.defaultView ?? window;
  const registry = all.length ? highlights(win) : before?.registry;
  if (!registry) return;
  if (before?.all !== all) {
    if (before) remove(before.registry, HIGHLIGHT_ALL, before.all);
    if (all.length > 0) {
      const highlight = shared(win.Highlight, registry, HIGHLIGHT_ALL, 0);
      for (const range of all) highlight.add(range);
    }
  }
  if (before?.current !== current) {
    if (before?.current) remove(before.registry, HIGHLIGHT_CURRENT, [before.current]);
    if (current) shared(win.Highlight, registry, HIGHLIGHT_CURRENT, 1).add(current);
  }
  if (all.length === 0 && current === null) painted.delete(owner);
  else painted.set(owner, { registry, all, current });
}

/** 미리보기의 강조를 모두 지운다 (찾기 줄을 닫거나 미리보기가 사라질 때) */
export function clearMatches(owner: object): void {
  paintMatches(owner, [], null);
}
