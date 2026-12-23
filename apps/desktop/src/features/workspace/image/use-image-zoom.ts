import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  clampScale,
  fitScale,
  type Point,
  type ScaleRange,
  type Size,
  scalePercent,
  stepScale,
  type View,
  wheelScale,
  zoomAt,
} from '../markdown/mermaid-view';

/** WebKit 트랙패드 핀치 이벤트 (표준 타입에 없다) */
interface GestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

/** 다시 열 때 되살릴 상태: 배율·스크롤과 맞춤을 따라가던 중인지 */
export interface ZoomState extends View {
  fitted: boolean;
}

export interface ImageZoomOptions {
  /** 스크롤 상자. 훅을 쓰는 컴포넌트가 처음 그릴 때부터 있어야 한다 (리스너를 한 번만 건다) */
  viewport: RefObject<HTMLElement | null>;
  /** px 크기를 바꿀 이미지 */
  image: RefObject<HTMLImageElement | null>;
  /** 이미지의 고유 크기. 아직 읽지 못했으면 null */
  natural: Size | null;
  /** 배율 범위 (없으면 10~400%) */
  range?: ScaleRange;
  /** 맞춤이 작은 이미지를 키우는 한도 (없으면 200%, 1 이면 키우지 않는다) */
  fitMax?: number;
  /** 고유 크기가 바뀔 때: `keep` 은 배율·스크롤을 두고(맞춤 중이면 다시 맞춘다), `fit` 은 맞춤으로 되돌린다 */
  onNaturalChange?: 'keep' | 'fit';
  /** 처음 놓을 상태 (마운트할 때만 본다). 없으면 맞춤이다 */
  initial?: ZoomState;
  /** 화면을 떠날 때의 상태를 받는다. 그림을 한 번도 놓지 못했으면 부르지 않는다 */
  onLeave?: (state: ZoomState) => void;
}

export interface ImageZoom {
  /** 적용한 배율 (1 = 고유 크기) */
  scale: number;
  /** 화면에 보일 배율 (%) */
  percent: number;
  /** 맞춤을 따라가는 중인지 */
  fitted: boolean;
  /** 사용자가 배율을 바꿨는지 (열 때와 창 크기에 따른 맞춤은 빼고 알릴 때 쓴다) */
  touched: RefObject<boolean>;
  /** 지점(없으면 가운데)을 그대로 두고 배율을 바꾼다 */
  zoomTo: (scale: number, point?: Point) => void;
  /** 한 단계 키우거나 줄인다 */
  step: (direction: 1 | -1) => void;
  /** 전체가 보이게 맞춘다 */
  fitView: () => void;
  /** 맞춤이면 지점을 기준으로 100% 로, 아니면 맞춤으로 간다 (더블클릭) */
  toggleFit: (point?: Point) => void;
  /** 화면 좌표를 보이는 영역 기준 지점으로 바꾼다 */
  pointOf: (event: { clientX: number; clientY: number }) => Point;
}

/**
 * 스크롤 상자 안 이미지의 확대·축소. 이미지의 px 크기를 바꾸고 스크롤로 위치를 맞추며, ⌘/Ctrl+휠과 핀치를 받는다.
 * 키·단추·더블클릭은 부르는 쪽이 돌려받은 함수에 잇는다
 */
export function useImageZoom({
  viewport,
  image,
  natural,
  range,
  fitMax,
  onNaturalChange = 'keep',
  initial,
  onLeave,
}: ImageZoomOptions): ImageZoom {
  const [scale, setScale] = useState(initial?.scale ?? 1);
  const [fitted, setFitted] = useState(initial?.fitted ?? true);
  /** 적용한 상태. 스크롤의 소수를 함께 지녀 연속 확대에서 반올림 오차가 쌓이지 않게 한다 */
  const view = useRef<View>({
    scale: initial?.scale ?? 1,
    left: initial?.left ?? 0,
    top: initial?.top ?? 0,
  });
  /** 맞춤을 따라가는 중인지 (배율을 직접 바꾸면 끈다). 리스너가 그리기를 기다리지 않고 읽는다 */
  const following = useRef(initial?.fitted ?? true);
  /** 그림을 한 번이라도 놓았는지 (그 전에는 스크롤 상자의 위치가 뜻이 없다) */
  const placed = useRef(false);
  const touched = useRef(false);
  const size = useRef<Size | null>(null);
  size.current = natural;

  /** 맞춤을 따라갈지 정한다 */
  const follow = (next: boolean) => {
    following.current = next;
    setFitted(next);
  };
  /** 보이는 영역의 크기 */
  const viewportSize = (): Size => ({
    width: viewport.current?.clientWidth ?? 0,
    height: viewport.current?.clientHeight ?? 0,
  });
  /** 지금 상태. 사용자가 스크롤했으면 그 위치, 아니면 적용한 소수 위치다 */
  const current = (): View => {
    const box = viewport.current;
    const { left, top } = view.current;
    if (!box) return view.current;
    return {
      scale: view.current.scale,
      left: Math.abs(box.scrollLeft - left) <= 1 ? left : box.scrollLeft,
      top: Math.abs(box.scrollTop - top) <= 1 ? top : box.scrollTop,
    };
  };
  /** 이미지 크기와 스크롤을 한 번에 적용한다. 화면 상태(표시 배율)도 맞춘다 */
  const apply = (next: View) => {
    const box = viewport.current;
    const img = image.current;
    const natural = size.current;
    if (!box || !img || !natural) return;
    view.current = next;
    img.style.width = `${natural.width * next.scale}px`;
    img.style.height = `${natural.height * next.scale}px`;
    box.scrollLeft = next.left;
    box.scrollTop = next.top;
    setScale(next.scale);
  };
  /** 전체가 보이게 놓는다 */
  const place = () => {
    const natural = size.current;
    if (natural) apply({ scale: fitScale(natural, viewportSize(), fitMax), left: 0, top: 0 });
  };
  const zoomTo = (target: number, point?: Point) => {
    const natural = size.current;
    if (!natural) return;
    const box = viewportSize();
    const at = point ?? { x: box.width / 2, y: box.height / 2 };
    follow(false);
    touched.current = true;
    const next = clampScale(target, fitScale(natural, box, fitMax), range);
    apply(zoomAt(current(), next, at, natural, box));
  };
  const fitView = () => {
    follow(true);
    touched.current = true;
    place();
  };
  const step = (direction: 1 | -1) => zoomTo(stepScale(view.current.scale, direction, range));
  const toggleFit = (point?: Point) => {
    if (following.current) zoomTo(1, point);
    else fitView();
  };
  const pointOf = (event: { clientX: number; clientY: number }): Point => {
    const box = viewport.current?.getBoundingClientRect();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  };
  /** 고유 크기가 바뀐 뒤 고른 방식대로 다시 놓는다 */
  const resize = () => {
    const first = !placed.current;
    placed.current = true;
    if (!first && onNaturalChange === 'fit') follow(true);
    if (following.current) place();
    else apply(first ? view.current : current());
  };
  /** 떠날 때의 상태를 알린다 */
  const leave = () => {
    if (placed.current) onLeave?.({ ...current(), fitted: following.current });
  };
  const actions = useRef({ place, zoomTo, pointOf, resize, leave });
  actions.current = { place, zoomTo, pointOf, resize, leave };

  // 처음에는 맞추고, 그 뒤로는 고유 크기의 값이 바뀔 때만 다시 놓는다 (같은 크기의 새 객체는 무시한다)
  const width = natural?.width;
  const height = natural?.height;
  useLayoutEffect(() => {
    if (width !== undefined && height !== undefined) actions.current.resize();
  }, [width, height]);

  // 배치 단계의 정리는 요소를 떼기 전에 돌아 스크롤 위치를 아직 읽을 수 있다
  useLayoutEffect(() => () => actions.current.leave(), []);

  // 창 크기가 바뀌면 맞춤만 따라간다
  useEffect(() => {
    const box = viewport.current;
    if (!box) return;
    const observer = new ResizeObserver(() => {
      if (following.current) actions.current.place();
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [viewport]);

  // 확대 휠과 핀치는 기본 동작(스크롤·페이지 확대)을 막아야 해서 passive 가 아닌 리스너로 받는다. 핀치는 WebKit 의 gesture 나
  // Ctrl+휠로 온다 — 함께 오면 두 번 적용되므로 gesture 중의 휠은 무시한다
  useEffect(() => {
    const box = viewport.current;
    if (!box) return;
    let pinch: number | null = null;
    const onWheel = (event: WheelEvent) => {
      if (pinch === null && !event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (pinch === null)
        actions.current.zoomTo(
          wheelScale(view.current.scale, event.deltaY, event.deltaMode),
          actions.current.pointOf(event),
        );
    };
    const onGesture = (event: Event) => {
      event.preventDefault();
      if (event.type === 'gesturestart') pinch = view.current.scale;
      else if (event.type === 'gestureend') pinch = null;
      else if (pinch !== null) {
        const gesture = event as GestureEvent;
        actions.current.zoomTo(pinch * gesture.scale, actions.current.pointOf(gesture));
      }
    };
    const gestures = ['gesturestart', 'gesturechange', 'gestureend'];
    box.addEventListener('wheel', onWheel, { passive: false });
    for (const type of gestures) box.addEventListener(type, onGesture, { passive: false });
    return () => {
      box.removeEventListener('wheel', onWheel);
      for (const type of gestures) box.removeEventListener(type, onGesture);
    };
  }, [viewport]);

  return {
    scale,
    percent: scalePercent(scale),
    fitted,
    touched,
    zoomTo,
    step,
    fitView,
    toggleFit,
    pointOf,
  };
}
