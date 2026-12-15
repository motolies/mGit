// 빠른 열기 창의 너비: 좌우 가장자리 손잡이를 끌어 바꾸고 놓을 때 저장한다. 손잡이를 더블클릭하면 기본 너비로 돌아간다.
import { type PointerEvent, useCallback, useEffect, useRef, useState } from 'react';
import { readPref, removePref, writePref } from '../../store/prefs';
import { useWorkWindow } from '../../work-context';

/** 저장 키. 값은 `{ width: number }` */
export const PREF_QUICK_OPEN = 'mgit.quickOpen';
/** 가장 좁은 너비(px) */
const MIN_DIALOG_WIDTH = 480;
/** 화면 너비에 대한 가장 넓은 비율. CSS 의 `max-width: 90vw` 와 같다 */
const MAX_RATIO = 0.9;

/** 손잡이 자리: 왼쪽(w)·오른쪽(e) 가장자리 */
export type WidthEdge = 'w' | 'e';

export interface DialogWidth {
  /** 그릴 너비(px). null 이면 CSS 의 기본 너비 */
  width: number | null;
  /** 손잡이에 건다 (너비 바꾸기) */
  onResizeStart: (edge: WidthEdge, event: PointerEvent<HTMLElement>) => void;
  /** 손잡이 더블클릭에 건다: 저장한 너비를 지우고 기본 너비로 돌아간다 */
  onReset: () => void;
}

/** 저장한 너비. 모양이 다르거나 유한한 수가 아니면 null(기본 너비) */
function loadWidth(): number | null {
  const { width } = readPref<{ width: unknown }>(PREF_QUICK_OPEN, { width: null });
  return typeof width === 'number' && Number.isFinite(width) ? width : null;
}

/** 최소 너비 이상, 화면 너비의 90% 이하로 맞춘다. 화면이 최소보다 좁으면 화면에 맞춘다 */
function clampWidth(width: number, viewport: number): number {
  return Math.min(Math.max(width, MIN_DIALOG_WIDTH), Math.floor(viewport * MAX_RATIO));
}

/**
 * 가운데 정렬된 창(모달 `<dialog>`)의 너비. 저장한 너비에서 시작하고, 끄는 동안에는 화면에만 보이며 놓을 때 저장한다
 * (취소되면 되돌린다). 창은 가운데에 있으므로 가장자리를 dx 끌면 너비는 2·dx 바뀌어 양쪽이 대칭으로 움직인다.
 * 손잡이는 창의 바로 아래 자식이어야 한다 (기본 너비에서 끌기 시작할 때 부모의 너비를 잰다)
 */
export function useDialogWidth(): DialogWidth {
  const { window } = useWorkWindow();
  const [saved, setSaved] = useState(loadWidth);
  const [drag, setDrag] = useState<number | null>(null);
  const [viewport, setViewport] = useState(() => window.innerWidth);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      stop.current?.();
    };
  }, [window]);
  const current = drag ?? saved;
  const width = current === null ? null : clampWidth(current, viewport);

  /** 왼쪽 단추로 누르면 포인터를 따라 너비를 바꾼다. 입력칸의 포커스는 그대로 둔다 */
  const onResizeStart = useCallback(
    (edge: WidthEdge, event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      stop.current?.();
      const { pointerId, clientX } = event;
      const box = event.currentTarget.parentElement;
      const from = width ?? clampWidth(box?.getBoundingClientRect().width ?? 0, window.innerWidth);
      const sign = edge === 'e' ? 2 : -2;
      let last = from;
      const move = (e: globalThis.PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        last = clampWidth(Math.round(from + sign * (e.clientX - clientX)), window.innerWidth);
        setDrag(last);
      };
      const end = (e: globalThis.PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        if (e.type === 'pointerup' && last !== from) {
          writePref(PREF_QUICK_OPEN, { width: last });
          setSaved(last);
        }
        stop.current?.();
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
    [width, window],
  );

  /** 저장한 너비를 지우고 CSS 기본 너비로 돌아간다 */
  const onReset = useCallback(() => {
    stop.current?.();
    removePref(PREF_QUICK_OPEN);
    setSaved(null);
  }, []);

  return { width, onResizeStart, onReset };
}
