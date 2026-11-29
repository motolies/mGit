import type { SessionId } from '@mgit/ipc';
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

/** 탭 줄에서 탭 요소를 찾는 선택자 */
const TAB = '[data-session-tab]';

/** 끌고 있는 탭과 놓일 자리. `line` 은 줄 안의 가로 위치(px), 옮길 자리가 없으면 null */
export interface TabDragState {
  id: SessionId;
  line: number | null;
}

export interface TabDragOptions {
  /** 탭들을 담은 가로 스크롤 줄 */
  row: RefObject<HTMLElement | null>;
  /** 함께 자리를 바꾸는 탭들 (자신 포함, 화면 순서). 비어 있으면 끌 수 없다 */
  peersOf: (id: SessionId) => readonly SessionId[];
  /** 그 탭과 하위 탭들 (한 덩어리로 움직인다) */
  blockOf: (id: SessionId) => readonly SessionId[];
  /** `before` 앞에 놓으려 할 때 실제로 놓일 자리 (구역 경계에서 멈춘 값). 옮겨지지 않으면 undefined */
  landing: (id: SessionId, before: SessionId | null) => SessionId | null | undefined;
  onDrop: (id: SessionId, before: SessionId | null) => void;
  onCancel: () => void;
}

/** 끌기의 진행 상태 (구독하지 않는 값) */
interface Dragging {
  id: SessionId;
  x: number;
  y: number;
  active: boolean;
  pointerId: number;
  before: SessionId | null | undefined;
}

/**
 * 탭 줄의 포인터 끌기. HTML5 끌기를 쓰지 않는다 — 앱은 파일을 끌어다 여는 네이티브 끌기 처리를 켜 두므로 웹 화면에
 * dragover·drop 이 오지 않을 수 있다. 끄는 동안 순서를 바꾸지 않고 놓일 자리만 알리며, Esc·포인터 취소·창 포커스 잃음·끌던
 * 탭이 닫힘은 취소다. 끌기가 끝난 뒤의 클릭은 탭을 바꾸지 않는다 (다음 누름에서 풀린다)
 */
export function useTabDrag(options: TabDragOptions) {
  const [state, setState] = useState<TabDragState | null>(null);
  const drag = useRef<Dragging | null>(null);
  const suppressClick = useRef(false);
  const latest = useRef(options);
  latest.current = options;
  const pointerX = useRef(0);

  /** 탭 요소 */
  const elementOf = useCallback(
    (id: SessionId) =>
      latest.current.row.current?.querySelector<HTMLElement>(
        `[data-session-tab="${id}"][data-movable]`,
      ) ?? null,
    [],
  );

  /** 한 덩어리(탭과 하위 탭들)의 화면 좌우. 요소가 없으면 null */
  const boundsOf = useCallback(
    (id: SessionId): { left: number; right: number } | null => {
      const boxes = latest.current
        .blockOf(id)
        .map((member) => elementOf(member)?.getBoundingClientRect())
        .filter((box) => box !== undefined);
      if (boxes.length === 0) return null;
      return {
        left: Math.min(...boxes.map((box) => box.left)),
        right: Math.max(...boxes.map((box) => box.right)),
      };
    },
    [elementOf],
  );

  /** 포인터 자리에서 놓일 자리와 삽입선을 다시 구한다 */
  const update = useCallback(() => {
    const at = drag.current;
    const row = latest.current.row.current;
    if (!at?.active || !row) return;
    const peers = latest.current.peersOf(at.id);
    const over = peers.find((peer) => {
      const bounds = boundsOf(peer);
      return bounds !== null && pointerX.current < (bounds.left + bounds.right) / 2;
    });
    // 자기 자리의 왼쪽 절반이면 제자리다 (자기 앞 = 제자리)
    at.before = over === at.id ? undefined : latest.current.landing(at.id, over ?? null);
    const line = (() => {
      if (at.before === undefined) return null;
      // 줄의 양 끝에서도 선이 잘리지 않게 안쪽으로 1px 들인다
      const last = peers.filter((peer) => peer !== at.id).at(-1) ?? at.id;
      const edge =
        at.before === null ? (boundsOf(last)?.right ?? 0) - 1 : boundsOf(at.before)?.left;
      return edge === undefined
        ? null
        : Math.max(1, edge - row.getBoundingClientRect().left + row.scrollLeft);
    })();
    setState((prev) =>
      prev && prev.id === at.id && prev.line === line ? prev : { id: at.id, line },
    );
  }, [boundsOf]);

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
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', cancel);
    const timer = setInterval(() => {
      const row = latest.current.row.current;
      if (!row) return;
      const box = row.getBoundingClientRect();
      if (pointerX.current < box.left + EDGE) row.scrollLeft -= EDGE_STEP;
      else if (pointerX.current > box.right - EDGE) row.scrollLeft += EDGE_STEP;
      else return;
      update();
    }, EDGE_INTERVAL);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', cancel);
      clearInterval(timer);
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
      const id = Number(target.closest<HTMLElement>(`${TAB}[data-movable]`)?.dataset.sessionTab);
      if (!Number.isInteger(id) || latest.current.peersOf(id).length < 2) return;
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
      pointerX.current = e.clientX;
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
      update();
    },
    onPointerUp(e: PointerEvent<HTMLElement>) {
      const at = drag.current;
      if (!at || e.pointerId !== at.pointerId) return;
      const { active, id, before } = at;
      finish();
      if (active && before !== undefined) latest.current.onDrop(id, before);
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
