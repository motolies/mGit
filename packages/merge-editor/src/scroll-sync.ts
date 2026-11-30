import type { EditorView } from '@codemirror/view';

/** 함께 스크롤하는 칸 하나 */
export interface SyncPane {
  view: EditorView;
  /** 충돌 블록이 시작하는 줄 번호 (1부터, 문서 순서). 블록을 모르면 빈 배열 */
  anchors: () => readonly number[];
}

/** 칸 묶음의 스크롤 연결 */
export interface ScrollSync {
  /** 이 칸이 나머지를 이끌게 한다 (코드로 칸을 옮기기 전에 부른다) */
  lead: (view: EditorView) => void;
  /** 연결을 끊는다 */
  destroy: () => void;
}

/** 이 입력이 온 칸을 사용자가 움직이는 칸으로 본다 (휠·스크롤 막대와 선택 끌기·키) */
const LEAD_EVENTS = ['wheel', 'pointerdown', 'keydown'] as const;

/**
 * 원본 칸의 위치 `top` 을 대상 칸의 위치로 옮긴다. `srcYs`·`dstYs` 는 `[0, ...블록 시작 위치, 문서 높이]` 이고, 같은 순번의 구간끼리
 * 비례로 맞춘다. 블록 수가 다르면(이어서 편집은 결과 칸의 블록을 모른다) 문서 전체를 한 구간으로 본다
 */
export function mapScrollTop(
  top: number,
  srcYs: readonly number[],
  dstYs: readonly number[],
): number {
  if (srcYs.length !== dstYs.length) {
    return mapScrollTop(top, [0, srcYs.at(-1) ?? 0], [0, dstYs.at(-1) ?? 0]);
  }
  let i = 0;
  while (i + 1 < srcYs.length - 1 && (srcYs[i + 1] ?? 0) <= top) {
    i++;
  }
  const s0 = srcYs[i] ?? 0;
  const s1 = srcYs[i + 1] ?? s0;
  const d0 = dstYs[i] ?? 0;
  const d1 = dstYs[i + 1] ?? d0;
  return s1 > s0 ? d0 + ((top - s0) / (s1 - s0)) * (d1 - d0) : d0;
}

/** 칸의 `[0, ...블록 시작 위치, 문서 높이]` */
function anchorYs({ view, anchors }: SyncPane): number[] {
  const { doc } = view.state;
  return [
    0,
    ...anchors().map((n) => view.lineBlockAt(doc.line(Math.min(n, doc.lines)).from).top),
    view.contentHeight,
  ];
}

/**
 * 칸들을 블록에 맞춰 함께 스크롤한다. **사용자가 움직인 칸만** 나머지를 이끈다: 따라 움직인 칸에도 `scroll` 이벤트가 나중에
 * 오는데, 그 칸이 문서 끝에 걸렸으면 되돌려 옮긴 위치가 사용자가 간 곳보다 위라서 이끄는 칸을 도로 끌어올린다. 줄 높이 보정이나
 * 칸 크기 변경으로 생긴 이벤트도 같은 이유로 무시한다
 */
export function linkScroll(panes: readonly SyncPane[], first: EditorView): ScrollSync {
  let leader = first;
  // 이끄는 칸의 마지막 위치. 세로 위치가 그대로인 이벤트(가로 스크롤)를 거른다
  let leaderTop = first.scrollDOM.scrollTop;
  /** 이끄는 칸을 바꾼다. 지금 위치를 기준으로 삼아, 누르기만 해서는 다른 칸이 움직이지 않는다 */
  const lead = (view: EditorView) => {
    if (view === leader) {
      return;
    }
    leader = view;
    leaderTop = view.scrollDOM.scrollTop;
  };
  /** 이끄는 칸이 움직였으면 나머지를 맞춘다 */
  const follow = (src: SyncPane) => {
    const top = src.view.scrollDOM.scrollTop;
    if (src.view !== leader || top === leaderTop) {
      return;
    }
    leaderTop = top;
    const srcYs = anchorYs(src);
    for (const pane of panes) {
      if (pane !== src) {
        pane.view.scrollDOM.scrollTop = mapScrollTop(top, srcYs, anchorYs(pane));
      }
    }
  };
  const off = new AbortController();
  const options = { passive: true, signal: off.signal };
  for (const pane of panes) {
    const { dom, scrollDOM } = pane.view;
    for (const type of LEAD_EVENTS) {
      // 편집기가 키를 처리하며 전파를 막아도 놓치지 않게 먼저 받는다
      dom.addEventListener(type, () => lead(pane.view), { ...options, capture: true });
    }
    scrollDOM.addEventListener('scroll', () => follow(pane), options);
  }
  return { lead, destroy: () => off.abort() };
}
