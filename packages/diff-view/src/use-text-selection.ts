import { isElement, isNode } from '@mgit/ui';
import { type RefObject, useLayoutEffect, useRef } from 'react';
import type { TextPosition } from './selection';

type Side = 'left' | 'right';
interface Position extends TextPosition {
  side: Side;
}
interface Endpoint {
  node: Node;
  offset: number;
}

/** 구문 강조 조각 안의 DOM 위치를 원문 행·UTF-16 위치로 바꾼다. */
function position(root: HTMLElement, node: Node | null, offset: number): Position | null {
  const element = isElement(node) ? node : node?.parentElement;
  const code = element?.closest<HTMLElement>('[data-side]');
  const text = code?.firstElementChild;
  const row = code?.closest<HTMLElement>('[data-index]');
  if (!node || !text || !row || !root.contains(text) || !text.contains(node)) return null;
  const range = root.ownerDocument.createRange();
  range.setStart(text, 0);
  range.setEnd(node, offset);
  return {
    side: code.dataset.side as Side,
    row: Number(row.dataset.index),
    offset: range.toString().length,
  };
}

/** 원문 위치의 텍스트 노드를 찾는다. 가상화로 사라진 행은 보이는 첫·마지막 행에만 표시한다. */
function endpoint(root: HTMLElement, at: Position): Endpoint | null {
  const codes = [...root.querySelectorAll<HTMLElement>(`[data-side="${at.side}"] > span`)];
  const text =
    codes.find(
      (code) => Number(code.closest<HTMLElement>('[data-index]')?.dataset.index) >= at.row,
    ) ?? codes.at(-1);
  if (!text) return null;
  const row = Number(text.closest<HTMLElement>('[data-index]')?.dataset.index);
  let offset = row > at.row ? 0 : row < at.row ? (text.textContent?.length ?? 0) : at.offset;
  const walker = root.ownerDocument.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const length = node.textContent?.length ?? 0;
    if (offset <= length) return { node, offset };
    offset -= length;
    node = walker.nextNode();
  }
  return { node: text, offset: text.childNodes.length };
}

/** 패널 밖 끝점은 같은 높이의 코드 가장자리로 보정한다. 빈 대응 행·헤더는 가까운 코드로 넘긴다. */
function boundary(
  root: HTMLElement,
  side: Side,
  node: Node | null,
  pointer: { x: number; y: number } | null,
): Position | null {
  const codes = [...root.querySelectorAll<HTMLElement>(`[data-side="${side}"] > span`)];
  if (!codes.length) return null;
  const element = isElement(node) ? node : node?.parentElement;
  const row = Number(element?.closest<HTMLElement>('[data-index]')?.dataset.index);
  const text = pointer
    ? codes.reduce((nearest, code) => {
        const distance = (item: HTMLElement) => {
          const rect = item.getBoundingClientRect();
          return Math.max(rect.top - pointer.y, 0, pointer.y - rect.bottom);
        };
        return distance(code) < distance(nearest) ? code : nearest;
      })
    : (codes.find(
        (code) => Number(code.closest<HTMLElement>('[data-index]')?.dataset.index) >= row,
      ) ?? codes[codes.length - 1]);
  if (!text) return null;
  const rect = text.getBoundingClientRect();
  const cell = text.parentElement?.getBoundingClientRect();
  if (pointer && cell && pointer.y >= rect.top && pointer.y <= rect.bottom) {
    // 줄바꿈·가로 스크롤 중에도 보이는 코드 가장자리의 실제 문자 위치를 쓴다.
    const caret = root.ownerDocument.caretRangeFromPoint?.(
      Math.max(cell.left + 1, Math.min(pointer.x, cell.right - 1)),
      pointer.y,
    );
    const at = caret ? position(root, caret.startContainer, caret.startOffset) : null;
    if (at?.side === side) return at;
  }
  const before = pointer
    ? pointer.y < rect.top || (pointer.y <= rect.bottom && pointer.x < rect.left)
    : side === 'right';
  return {
    side,
    row: Number(text.closest<HTMLElement>('[data-index]')?.dataset.index),
    offset: before ? 0 : (text.textContent?.length ?? 0),
  };
}

/** 브라우저 선택과 원문 위치를 함께 유지하며 한 번에 시작한 패널 하나만 선택한다. */
export function useTextSelection(rootRef: RefObject<HTMLDivElement | null>, key: string) {
  const side = useRef<Side>('right');
  const saved = useRef<{ anchor: Position; focus: Position } | null>(null);
  const dragging = useRef(false);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const frame = useRef<number | null>(null);

  /** 선택 표시를 제한할 패널은 React 재렌더 전에 즉시 고정한다. */
  const lock = (next: Side) => {
    side.current = next;
    if (rootRef.current) rootRef.current.dataset.selectionSide = next;
  };

  /** 이 비교창 소유의 선택만 정리한다. 다른 입력 칸의 선택은 건드리지 않는다. */
  const reset = () => {
    if (frame.current !== null)
      rootRef.current?.ownerDocument.defaultView?.cancelAnimationFrame(frame.current);
    frame.current = null;
    const selection = rootRef.current?.ownerDocument.getSelection();
    if (selection?.anchorNode && rootRef.current?.contains(selection.anchorNode))
      selection.removeAllRanges();
    saved.current = null;
    dragging.current = false;
    pointer.current = null;
    if (rootRef.current) delete rootRef.current.dataset.selectionSide;
  };

  /** 기본 드래그를 유지하며 다른 패널의 이전 선택·Shift 기준점만 지운다. */
  const begin = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button > 0) return;
    const code = isElement(event.target) ? event.target.closest<HTMLElement>('[data-side]') : null;
    if (!code) {
      reset();
      return;
    }
    const next = code.dataset.side as Side;
    if (frame.current !== null)
      rootRef.current?.ownerDocument.defaultView?.cancelAnimationFrame(frame.current);
    frame.current = null;
    if (next !== side.current) rootRef.current?.ownerDocument.getSelection()?.removeAllRanges();
    saved.current = null;
    lock(next);
    dragging.current = true;
    pointer.current = null;
  };

  /** 범위를 원문에서 읽고, 반대 패널이나 부속 텍스트로 나간 끝점은 코드로 돌려놓는다. */
  const read = () => {
    const root = rootRef.current;
    const selection = rootRef.current?.ownerDocument.getSelection();
    if (!root || !selection) return null;
    if (!dragging.current && saved.current) {
      const a = endpoint(root, saved.current.anchor);
      const f = endpoint(root, saved.current.focus);
      // 화면 밖 원문 범위를 보이는 행에 투영해 둔 경우 복사 기준을 그 행으로 줄이지 않는다.
      if (
        a &&
        f &&
        selection.anchorNode === a.node &&
        selection.anchorOffset === a.offset &&
        selection.focusNode === f.node &&
        selection.focusOffset === f.offset
      )
        return saved.current;
    }
    const nativeAnchor = position(root, selection.anchorNode, selection.anchorOffset);
    const anchor = dragging.current && saved.current ? saved.current.anchor : nativeAnchor;
    if (!anchor) {
      if (!selection.isCollapsed) saved.current = null;
      return saved.current;
    }
    if (selection.isCollapsed && !dragging.current) {
      saved.current = null;
      return null;
    }
    const focus = position(root, selection.focusNode, selection.focusOffset);
    const point = dragging.current ? pointer.current : null;
    const over = point
      ? root.ownerDocument.elementFromPoint?.(point.x, point.y)?.closest<HTMLElement>('[data-side]')
      : null;
    const outside = point !== null && over?.dataset.side !== anchor.side;
    const clamped =
      !outside && focus?.side === anchor.side
        ? focus
        : boundary(root, anchor.side, selection.focusNode, pointer.current);
    if (!clamped) return null;
    lock(anchor.side);
    saved.current = { anchor, focus: clamped };
    if (
      focus?.side !== anchor.side ||
      focus.row !== clamped.row ||
      focus.offset !== clamped.offset
    ) {
      const a = endpoint(root, anchor);
      const f = endpoint(root, clamped);
      if (a && f) selection.setBaseAndExtent(a.node, a.offset, f.node, f.offset);
    }
    return saved.current;
  };
  const handlers = useRef({ read, reset });
  handlers.current = { read, reset };

  useLayoutEffect(() => {
    void key;
    const document = rootRef.current?.ownerDocument;
    const window = document?.defaultView;
    if (!document || !window) return;
    handlers.current.reset();
    /** 패널을 벗어난 포인터 위치는 브라우저 선택 변경 시 경계 계산에 쓴다. */
    const move = (event: PointerEvent) => {
      if (!dragging.current) return;
      pointer.current = { x: event.clientX, y: event.clientY };
      if (frame.current === null)
        frame.current = window.requestAnimationFrame(() => {
          frame.current = null;
          handlers.current.read();
        });
    };
    /** 마우스를 놓은 뒤에도 패널 잠금과 선택은 복사할 때까지 남긴다. */
    const end = () => {
      if (!dragging.current) return;
      handlers.current.read();
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      // WebKit의 mouseup 기본 선택 갱신 뒤에도 마지막 패널 경계를 유지한다.
      frame.current = window.requestAnimationFrame(() => {
        frame.current = null;
        handlers.current.read();
        dragging.current = false;
        pointer.current = null;
      });
    };
    const change = () => handlers.current.read();
    /** 다른 본문에서 새 선택을 시작하면 이전 패널의 원문 범위도 버린다. */
    const outsideStart = (event: PointerEvent) => {
      if (event.button === 0 && isNode(event.target) && !rootRef.current?.contains(event.target))
        handlers.current.reset();
    };
    document.addEventListener('selectionchange', change);
    document.addEventListener('pointerdown', outsideStart, true);
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
    window.addEventListener('blur', end);
    return () => {
      document.removeEventListener('selectionchange', change);
      document.removeEventListener('pointerdown', outsideStart, true);
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', end);
      document.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', end);
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
      frame.current = null;
      handlers.current.reset();
    };
  }, [key, rootRef]);

  return { side, begin, read, lock, reset };
}
