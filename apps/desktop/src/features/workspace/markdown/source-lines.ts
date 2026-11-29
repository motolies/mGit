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
