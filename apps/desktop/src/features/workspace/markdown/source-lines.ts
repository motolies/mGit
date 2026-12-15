import { isElement } from '@mgit/ui';

/** 원문 줄 범위를 나타내는 속성 (미리보기 동기화가 읽는다) */
export interface LineAttributes {
  'data-line'?: number;
  'data-end-line'?: number;
}

/** 파서가 남긴 원문 위치 */
interface SourcePosition {
  start: { line: number };
  end: { line: number };
}

/** hast 노드 중 이 플러그인이 보는 부분 */
interface HtmlNode {
  type: string;
  properties?: Record<string, unknown>;
  children?: HtmlNode[];
  position?: SourcePosition;
}

/** 요소의 원문 줄 범위와 화면 위치 */
export interface LineMark {
  start: number;
  end: number;
  top: number;
  height: number;
}

/** 원문 위치를 요소 속성으로 바꾼다. 직접 그리는 요소(제목·코드)가 쓴다 */
export function lineAttributes(position: SourcePosition | undefined): LineAttributes {
  return position ? { 'data-line': position.start.line, 'data-end-line': position.end.line } : {};
}

/** 위치가 있는 모든 요소에 원문 줄 범위를 적는 rehype 플러그인 */
export function rehypeSourceLines() {
  return (tree: HtmlNode): void => {
    const visit = (node: HtmlNode): void => {
      if (node.type === 'element' && node.position) {
        node.properties = { ...node.properties, ...lineAttributes(node.position) };
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

/** 누른 글자 위치: 노드와 그 안의 오프셋 (브라우저의 caret 조회 결과) */
export interface CaretPlace {
  node: Node;
  offset: number;
}

/** 다른 블록을 담는 요소. 자식 사이에 구조용 줄바꿈이 있어 글자 위치로 줄을 셀 수 없다 */
const CONTAINERS = 'ul, ol, blockquote, table, thead, tbody, tr, div';

/**
 * 미리보기에서 누른 자리의 원문 줄(1부터). `element` 는 누른 자리의 가장 안쪽 `[data-line]` 요소다. 기본은 그 요소의 시작
 * 줄이고, 여러 줄 요소는 누른 글자 위치까지의 줄바꿈 수를 더해 누른 줄까지 간다 — 코드 블록과, 누른 글자가 그 요소에 바로
 * 속한 글일 때(여러 줄 문단)만이다. 다른 블록을 담는 요소(목록·인용·표·다이어그램 블록)는 시작 줄을 쓴다. 펜스 코드 블록은
 * 펜스 줄만큼 한 줄 더한다. 줄 정보가 없으면 null
 */
export function sourceLineAt(element: HTMLElement, caret: CaretPlace | null): number | null {
  const start = Number(element.dataset.line);
  if (!Number.isInteger(start) || start < 1) return null;
  const last = Math.max(start, Number(element.dataset.endLine) || start);
  if (!caret || last === start || !element.contains(caret.node)) return start;
  const code = element.tagName === 'PRE';
  const from = isElement(caret.node) ? caret.node : caret.node.parentElement;
  if (!code && (element.matches(CONTAINERS) || from?.closest('[data-line]') !== element))
    return start;
  const range = element.ownerDocument.createRange();
  range.setStart(element, 0);
  range.setEnd(caret.node, caret.offset);
  const before = range.toString().split('\n').length - 1;
  // 펜스 코드 블록의 줄 범위는 펜스 줄을 포함해 내용 줄 수보다 길다. 들여쓴 코드 블록은 같다
  const fence = code && last - start + 1 > (element.textContent ?? '').split('\n').length ? 1 : 0;
  return Math.max(start, Math.min(last, start + fence + before));
}

/**
 * 원문 줄의 미리보기 위치. 요소마다 (시작 줄, 위)와 (끝 다음 줄, 아래)를 점으로 놓고 앞뒤 점 사이를 줄 비율로 잇는다 —
 * 여러 줄 문단·코드의 중간 줄, 블록 사이 빈 줄, 중첩 목록을 같은 식으로 다룬다. 같은 줄의 점은 더 안쪽(아래)을 쓴다.
 * 문서 밖의 줄은 처음과 끝에 맞추고, 점이 없으면 null 이다
 */
export function previewLineTop(marks: readonly LineMark[], line: number): number | null {
  let before: { line: number; top: number } | null = null;
  let after: { line: number; top: number } | null = null;
  for (const mark of marks) {
    for (const point of [
      { line: mark.start, top: mark.top },
      { line: mark.end + 1, top: mark.top + mark.height },
    ]) {
      if (point.line <= line) {
        if (
          !before ||
          point.line > before.line ||
          (point.line === before.line && point.top > before.top)
        )
          before = point;
      } else if (
        !after ||
        point.line < after.line ||
        (point.line === after.line && point.top < after.top)
      )
        after = point;
    }
  }
  if (!before) return after?.top ?? null;
  if (!after || after.top <= before.top) return before.top;
  const ratio = (line - before.line) / (after.line - before.line);
  return before.top + (after.top - before.top) * ratio;
}
