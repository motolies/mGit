// 편집기 탭의 순서 (고정, 이동). 상단 탭(`tab-order.ts`)과 같은 규칙이다 — 고정한 탭은 앞에 모이고, 옮기기는 고정한 구역과 일반
// 구역의 경계에서 멈춘다. 상단 탭의 함수는 부모·하위 탭 세트를 다루므로 나눠 쓰지 않는다. 스토어의 이동과 화면의 놓일 자리
// 미리 보기가 같은 함수를 써서 세로선이 보인 자리와 놓인 자리가 같다

/** 순서를 정하는 데 드는 문서의 값 */
export interface OrderedDoc {
  id: string;
  /** 사용자가 고정한 탭인지 */
  sticky?: boolean;
}

/** 고정한 탭을 앞으로 모은다 (각각의 순서는 그대로) */
export function stickyFirst<D extends OrderedDoc>(docs: readonly D[]): D[] {
  return [...docs.filter((d) => d.sticky), ...docs.filter((d) => !d.sticky)];
}

/**
 * 문서를 `before` 앞으로 옮긴 순서. `before` 가 null 이면 끝이다. 고정한 구역과 일반 구역의 경계에서 멈춘다. 목록에 없는
 * 문서이거나 바뀌지 않으면 받은 목록을 그대로 돌려준다
 */
export function reorderDocs<D extends OrderedDoc>(
  docs: readonly D[],
  id: string,
  before: string | null,
): readonly D[] {
  const moving = docs.find((d) => d.id === id);
  if (!moving || before === id) return docs;
  const rest = docs.filter((d) => d !== moving);
  const at = before === null ? rest.length : rest.findIndex((d) => d.id === before);
  if (at < 0) return docs;
  const next = stickyFirst([...rest.slice(0, at), moving, ...rest.slice(at)]);
  return next.every((d, i) => d === docs[i]) ? docs : next;
}

/** 순서에서 그 문서의 바로 뒤 문서. 마지막이면 null (`reorderDocs` 의 `before` 로 쓴다) */
export function docAfter(docs: readonly OrderedDoc[], id: string): string | null {
  return docs[docs.findIndex((d) => d.id === id) + 1]?.id ?? null;
}

/** 문서를 한 칸 옮긴 순서 (-1 = 왼쪽, 1 = 오른쪽). 끝이거나 구역의 경계면 받은 목록을 그대로 돌려준다 */
export function stepDocs<D extends OrderedDoc>(
  docs: readonly D[],
  id: string,
  delta: -1 | 1,
): readonly D[] {
  const index = docs.findIndex((d) => d.id === id);
  if (index < 0 || (delta === -1 && index === 0)) return docs;
  const before = delta === -1 ? docs[index - 1] : docs[index + 2];
  return reorderDocs(docs, id, before?.id ?? null);
}
