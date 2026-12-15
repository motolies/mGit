// 찾기 창의 자리: 머리줄을 끌어 옮기고 가장자리를 끌어 크기를 바꾼다. 놓을 때 저장하고, 화면이 작아지면 안으로 맞춘다.
import { type PointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useWorkWindow } from '../../work-context';
import {
  clampFrame,
  defaultFrame,
  type FindFrame,
  type ResizeEdge,
  resizeFrame,
} from './find-query';

/** 지금 화면 크기 */
const viewport = (window: Window) => ({ width: window.innerWidth, height: window.innerHeight });

/** 끌기를 시작하지 않는 것 (머리줄 안의 조작 요소) */
const CONTROLS = 'button, input, select, label, a, [role="listbox"]';

export interface WindowFrame {
  frame: FindFrame;
  /** 머리줄에 건다 (옮기기) */
  onMoveStart: (event: PointerEvent<HTMLElement>) => void;
  /** 손잡이에 건다 (크기 바꾸기) */
  onResizeStart: (edge: ResizeEdge, event: PointerEvent<HTMLElement>) => void;
}

/** 저장한 자리에서 시작한다. 끄는 동안에는 화면에만 보이고 놓을 때 `onChange` 를 부른다 (취소되면 되돌린다) */
export function useWindowFrame(
  saved: FindFrame | null,
  onChange: (frame: FindFrame) => void,
): WindowFrame {
  const { window } = useWorkWindow();
  const [size, setSize] = useState(() => viewport(window));
  const [drag, setDrag] = useState<FindFrame | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => {
    const onResize = () => setSize(viewport(window));
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      stop.current?.();
    };
  }, [window]);
  const frame = clampFrame(drag ?? saved ?? defaultFrame(size), size);

  /** 포인터를 따라 `next` 가 주는 자리를 보인다 */
  const follow = useCallback(
    (
      event: PointerEvent<HTMLElement>,
      from: FindFrame,
      next: (dx: number, dy: number) => FindFrame,
    ) => {
      if (event.button !== 0) return;
      event.preventDefault();
      stop.current?.();
      const { pointerId, clientX, clientY } = event;
      let last = from;
      const move = (e: globalThis.PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        last = clampFrame(next(e.clientX - clientX, e.clientY - clientY), viewport(window));
        setDrag(last);
      };
      const end = (e: globalThis.PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        const done = e.type === 'pointerup' && last !== from;
        stop.current?.();
        if (done) onChange(last);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      stop.current = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        stop.current = null;
        setDrag(null);
      };
    },
    [onChange, window],
  );

  return {
    frame,
    onMoveStart: (event) => {
      if ((event.target as Element).closest(CONTROLS)) return;
      follow(event, frame, (dx, dy) => ({ ...frame, x: frame.x + dx, y: frame.y + dy }));
    },
    onResizeStart: (edge, event) =>
      follow(event, frame, (dx, dy) => resizeFrame(frame, edge, dx, dy)),
  };
}
