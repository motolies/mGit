import type { LineMark } from './source-lines';

interface Point {
  line: number;
  top: number;
}

/** 블록 경계 사이를 양방향으로 보간한다. 줄 안의 소수 부분을 남겨 큰 그림도 연속해서 움직인다. */
export function scrollMap(marks: LineMark[]) {
  const heights = new Map<number, number>([[1, 0]]);
  for (const { start, end, top, height } of marks) {
    heights.set(start, Math.max(top, heights.get(start) ?? 0));
    heights.set(end + 1, Math.max(top + height, heights.get(end + 1) ?? 0));
  }
  const points: Point[] = [];
  for (const [line, top] of [...heights].sort(([a], [b]) => a - b)) {
    points.push({ line, top: Math.max(points.at(-1)?.top ?? 0, top) });
  }

  /** 같은 좌표가 여럿이면 마지막 경계부터 잇는다. */
  function interpolate(value: number, from: keyof Point, to: keyof Point) {
    let low = 0;
    let high = points.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if ((points[mid]?.[from] ?? Infinity) <= value) low = mid + 1;
      else high = mid;
    }
    const a = points[low - 1];
    const b = points[low];
    if (!a) return b?.[to] ?? 0;
    if (!b) return a[to];
    return a[to] + ((b[to] - a[to]) * (value - a[from])) / (b[from] - a[from]);
  }
  const topAt = (line: number) => interpolate(line, 'line', 'top');
  return {
    lineAt: (top: number) => interpolate(top, 'top', 'line'),
    topAt,
    /** 줄이 든 블록이 화면에 걸쳤는지 본다. 블록 밖의 빈 줄은 앞뒤 블록 사이의 자리로 본다. */
    visible(line: number, top: number, bottom: number) {
      const spans = marks
        .filter((mark) => mark.start <= line && line <= mark.end)
        .map((mark) => [mark.top, mark.top + mark.height] as const);
      if (!spans.length) spans.push([topAt(line), topAt(line + 1)]);
      return spans.some(([from, to]) => from <= bottom && to >= top);
    },
  };
}

/** 인라인 장식은 제외한다. 다이어그램과 이미지는 바깥 블록의 원문 범위와 실제 높이를 쓴다. */
export function measureBlocks(body: HTMLElement) {
  const base = body.getBoundingClientRect();
  const marks: LineMark[] = [];
  for (const node of body.querySelectorAll<HTMLElement>('[data-line]')) {
    if (!node.matches('p,h1,h2,h3,h4,h5,h6,pre,li,tr,div,hr')) continue;
    const rect = node.getBoundingClientRect();
    if (rect.height)
      marks.push({
        start: Number(node.dataset.line),
        end: Number(node.dataset.endLine),
        top: rect.top - base.top,
        height: rect.height,
      });
  }
  return scrollMap(marks);
}
