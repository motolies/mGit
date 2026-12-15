import {
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

/** 끌기로 보는 최소 이동 거리 (px). 그보다 적으면 클릭이다 */
const THRESHOLD = 6;
/** 줄 가장자리에서 스크롤하는 폭·한 번에 넘기는 거리(px)와 간격(ms) (Project 트리의 끌기와 같은 값) */
const EDGE = 24;
const EDGE_STEP = 18;
const EDGE_INTERVAL = 60;

/** 탭 줄에서 옮길 수 있는 탭 요소를 찾는 선택자 */
const TAB = '[data-movable]';

/** 삽입선의 자리 (px, 줄 안의 좌표). 줄이 여럿이면 놓일 줄의 위와 높이다 */
export interface TabDropLine {
  left: number;
  top: number;
  height: number;
}

/** 끌고 있는 탭과 놓일 자리. 옮길 자리가 없으면 `line` 이 null */
export interface TabDragState<K> {
  id: K;
  line: TabDropLine | null;
}

export interface TabDragOptions<K> {
  /** 탭들을 담은 줄 (가로로 스크롤하거나 여러 줄로 넘긴다) */
  row: RefObject<HTMLElement | null>;
  /** 탭 요소(`data-movable`)의 열쇠. 탭이 아니면 null */
  keyOf: (element: HTMLElement) => K | null;
  /** 함께 자리를 바꾸는 탭들 (자신 포함, 화면 순서). 비어 있으면 끌 수 없다 */
  peersOf: (id: K) => readonly K[];
  /** 그 탭과 하위 탭들 (한 덩어리로 움직인다) */
  blockOf: (id: K) => readonly K[];
  /** `before` 앞에 놓으려 할 때 실제로 놓일 자리 (구역 경계에서 멈춘 값). 옮겨지지 않으면 undefined */
  landing: (id: K, before: K | null) => K | null | undefined;
  /** 포인터의 자리(화면 좌표)에 놓을 수 있는지. 없으면 어디서나 놓는다 */
  accepts?: (x: number, y: number) => boolean;
  /** 윗줄의 창 간 이동만 사용한다. 탭이 하나여도 창 밖으로 끌 수 있다 */
  outside?: {
    enabled: (id: K) => boolean;
    preview: (id: K, e: PointerEvent<HTMLElement>) => void;
    drop: (id: K, e: PointerEvent<HTMLElement>) => void;
  };
  onDrop: (id: K, before: K | null) => void;
  onCancel: () => void;
}

/** 끌기의 진행 상태 (구독하지 않는 값) */
interface Dragging<K> {
  id: K;
  x: number;
  y: number;
  active: boolean;
  pointerId: number;
  before: K | null | undefined;
}

/** 한 덩어리(탭과 하위 탭들)의 화면 상자 */
interface Bounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** 화면의 줄 하나와 거기 놓인 덩어리들 (화면 순서) */
interface Line<K> {
  bottom: number;
  blocks: { id: K; bounds: Bounds }[];
}

/** 덩어리들을 화면의 줄로 나눈다: 앞 덩어리보다 아래에서 시작하면 새 줄이다 */
function linesOf<K>(blocks: readonly { id: K; bounds: Bounds }[]): Line<K>[] {
  const lines: Line<K>[] = [];
  for (const block of blocks) {
    const line = lines.at(-1);
    if (line && block.bounds.top < line.bottom) {
      line.blocks.push(block);
      line.bottom = Math.max(line.bottom, block.bounds.bottom);
    } else lines.push({ bottom: block.bounds.bottom, blocks: [block] });
  }
  return lines;
}

/**
 * 탭 줄의 포인터 끌기. HTML5 끌기를 쓰지 않는다 — 앱은 파일을 끌어다 여는 네이티브 끌기 처리를 켜 두므로 웹 화면에
 * dragover·drop 이 오지 않을 수 있다. 끄는 동안 순서를 바꾸지 않고 놓일 자리만 알리며, Esc·포인터 취소·창 포커스 잃음·끌던
 * 탭이 닫힘은 취소다. 끌기가 끝난 뒤의 클릭은 탭을 바꾸지 않는다 (다음 누름에서 풀린다). 탭이 여러 줄이면 포인터의 높이로
 * 줄을 고르고 그 줄 안에서 가로 자리를 본다
 */
export function useTabDrag<K extends string | number>(options: TabDragOptions<K>) {
  const [state, setState] = useState<TabDragState<K> | null>(null);
  const drag = useRef<Dragging<K> | null>(null);
  const suppressClick = useRef(false);
  const latest = useRef(options);
  latest.current = options;
  const pointer = useRef({ x: 0, y: 0 });

  /** 함께 자리를 바꾸는 덩어리들의 화면 상자 (화면 순서). 요소가 없는 덩어리는 뺀다 */
  const blocksOf = useCallback((id: K) => {
    const { row, keyOf, peersOf, blockOf } = latest.current;
    const boxes = new Map<K, DOMRect>();
    for (const element of row.current?.querySelectorAll<HTMLElement>(TAB) ?? []) {
      const key = keyOf(element);
      if (key !== null) boxes.set(key, element.getBoundingClientRect());
    }
    return peersOf(id).flatMap((peer) => {
      const members = blockOf(peer).flatMap((member) => boxes.get(member) ?? []);
      if (members.length === 0) return [];
      return [
        {
          id: peer,
          bounds: {
            left: Math.min(...members.map((box) => box.left)),
            right: Math.max(...members.map((box) => box.right)),
            top: Math.min(...members.map((box) => box.top)),
            bottom: Math.max(...members.map((box) => box.bottom)),
          },
        },
      ];
    });
  }, []);

  /** 포인터 자리에서 놓일 자리와 삽입선을 다시 구한다 */
  const update = useCallback(() => {
    const at = drag.current;
    const row = latest.current.row.current;
    if (!at?.active || !row) return;
    const { x, y } = pointer.current;
    const blocks = blocksOf(at.id);
    const lines = linesOf(blocks);
    // 줄 위·아래로 벗어났으면 첫 줄·끝 줄이다 (줄이 하나면 높이를 보지 않는다)
    const lineAt = Math.max(
      0,
      lines.findIndex((line, i) => y < line.bottom || i === lines.length - 1),
    );
    const over = lines[lineAt]?.blocks.find(
      ({ bounds }) => x < (bounds.left + bounds.right) / 2,
    )?.id;
    // 줄의 끝을 지났으면 다음 줄의 첫 탭 앞이다 (끝 줄이면 맨 끝)
    const wanted = over ?? lines[lineAt + 1]?.blocks[0]?.id ?? null;
    const accepted = latest.current.accepts?.(x, y) ?? true;
    // 자기 자리의 왼쪽 절반이면 제자리다 (자기 앞 = 제자리)
    at.before = accepted && wanted !== at.id ? latest.current.landing(at.id, wanted) : undefined;
    const line = ((): TabDropLine | null => {
      if (at.before === undefined) return null;
      // 줄의 끝에 놓으면 놓은 줄의 끝에, 경계에서 멈췄거나 탭 앞이면 그 탭 앞에, 맨 끝이면 마지막 탭 뒤에 그린다. 줄의 양
      // 끝에서도 선이 잘리지 않게 안쪽으로 1px 들인다
      const rowEnd =
        over === undefined && at.before === wanted ? lines[lineAt]?.blocks.at(-1) : undefined;
      const last = blocks.filter((block) => block.id !== at.id).at(-1) ?? blocks.at(-1);
      const after = rowEnd ?? (at.before === null ? last : undefined);
      const target = after ?? blocks.find((block) => block.id === at.before);
      if (!target) return null;
      const box = row.getBoundingClientRect();
      const edge = after ? target.bounds.right - 1 : target.bounds.left;
      return {
        left: Math.max(1, edge - box.left + row.scrollLeft),
        top: target.bounds.top - box.top + row.scrollTop,
        height: target.bounds.bottom - target.bounds.top,
      };
    })();
    setState((prev) =>
      prev &&
      prev.id === at.id &&
      prev.line?.left === line?.left &&
      prev.line?.top === line?.top &&
      prev.line?.height === line?.height
        ? prev
        : { id: at.id, line },
    );
  }, [blocksOf]);

  /** 끌기를 끝낸다 (놓기·취소 공통 정리) */
  const finish = useCallback(() => {
    drag.current = null;
    setState(null);
  }, []);

  /** 끌던 것을 버리고 알린다 */
  const cancel = useCallback(() => {
    const active = drag.current?.active ?? false;
    finish();
    if (active) latest.current.onCancel();
  }, [finish]);

  const dragging = state !== null;
  // 끄는 동안만: Esc 취소(전역 Esc 가 문서를 닫지 않게 먼저 받는다), 창 포커스를 잃으면 취소, 가장자리 스크롤
  useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    };
    const owner = latest.current.row.current?.ownerDocument.defaultView ?? window;
    owner.addEventListener('keydown', onKey, true);
    owner.addEventListener('blur', cancel);
    const timer = owner.setInterval(() => {
      const row = latest.current.row.current;
      if (!row) return;
      const box = row.getBoundingClientRect();
      const { x, y } = pointer.current;
      if (latest.current.outside && !latest.current.accepts?.(x, y)) return;
      const before = { left: row.scrollLeft, top: row.scrollTop };
      if (x < box.left + EDGE) row.scrollLeft -= EDGE_STEP;
      else if (x > box.right - EDGE) row.scrollLeft += EDGE_STEP;
      // 여러 줄이 세로로 넘칠 때만 (줄 하나는 높이가 가장자리 폭보다 좁아 늘 가장자리다)
      if (box.height > EDGE * 2 && row.scrollHeight > row.clientHeight) {
        if (y < box.top + EDGE) row.scrollTop -= EDGE_STEP;
        else if (y > box.bottom - EDGE) row.scrollTop += EDGE_STEP;
      }
      if (row.scrollLeft !== before.left || row.scrollTop !== before.top) update();
    }, EDGE_INTERVAL);
    return () => {
      owner.removeEventListener('keydown', onKey, true);
      owner.removeEventListener('blur', cancel);
      owner.clearInterval(timer);
    };
  }, [dragging, cancel, update]);

  // 끌던 탭이 닫히거나 옮길 수 없게 되면 취소한다
  const gone = state !== null && !options.peersOf(state.id).includes(state.id);
  useEffect(() => {
    if (gone) cancel();
  }, [gone, cancel]);

  const handlers = {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      suppressClick.current = false;
      // 터치는 줄 스크롤이고, Ctrl+클릭은 macOS 의 우클릭이다
      if (e.button !== 0 || e.ctrlKey || e.pointerType === 'touch') return;
      const target = e.target as HTMLElement;
      if (target.closest('[data-tab-action]')) return;
      const tab = target.closest<HTMLElement>(TAB);
      const id = tab ? latest.current.keyOf(tab) : null;
      if (id === null) return;
      const count = latest.current.peersOf(id).length;
      if (!count || (count === 1 && !latest.current.outside?.enabled(id))) return;
      // 첫 이동 이벤트부터 줄 바깥이어도 놓치지 않게 누른 요소에서 받는다. 클릭 대상은 그대로 둔다.
      if (latest.current.outside?.enabled(id)) target.setPointerCapture?.(e.pointerId);
      drag.current = {
        id,
        x: e.clientX,
        y: e.clientY,
        active: false,
        pointerId: e.pointerId,
        before: undefined,
      };
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const at = drag.current;
      if (!at || e.pointerId !== at.pointerId) return;
      pointer.current = { x: e.clientX, y: e.clientY };
      if (!at.active) {
        // 단추를 뗀 것을 놓쳤으면(창 밖) 끌기를 시작하지 않는다
        if (e.buttons === 0) {
          drag.current = null;
          return;
        }
        if (Math.hypot(e.clientX - at.x, e.clientY - at.y) < THRESHOLD) return;
        at.active = true;
        suppressClick.current = true;
        latest.current.row.current?.setPointerCapture?.(e.pointerId);
      }
      latest.current.outside?.preview(at.id, e);
      update();
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      const at = drag.current;
      if (!at || e.pointerId !== at.pointerId) return;
      const { active, id, before } = at;
      finish();
      if (!active) return;
      const { outside, accepts } = latest.current;
      if (outside && !accepts?.(e.clientX, e.clientY)) {
        if (outside.enabled(id)) outside.drop(id, e);
        else latest.current.onCancel();
      } else if (before !== undefined) latest.current.onDrop(id, before);
    },
    onPointerCancel: cancel,
    onClickCapture(e: MouseEvent<HTMLElement>) {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
  return { state, handlers };
}
