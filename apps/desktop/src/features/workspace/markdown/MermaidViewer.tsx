import {
  Button,
  formatShortcut,
  isImeKey,
  matchShortcut,
  S,
  ToolButton,
  ToolGroup,
} from '@mgit/ui';
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useCommandShortcut, useCommandTitle } from '../../../components/use-command-shortcut';
import { useModal } from '../../../components/use-modal';
import { useWorkWindow } from '../../../work-context';
import styles from './MermaidViewer.module.css';
import {
  clampScale,
  fitScale,
  type Point,
  type Size,
  scalePercent,
  stepScale,
  type View,
  wheelScale,
  zoomAt,
} from './mermaid-view';

/** 방향키 한 번에 옮기는 거리 (px) */
const PAN_STEP = 60;

/** 쪽 단위 이동이 보이는 높이에서 차지하는 몫 */
const PAGE_RATIO = 0.9;

/** 배율 변경을 보조 기술에 알리기까지 기다리는 시간 (연속 확대는 마지막 값만) */
const ANNOUNCE_DELAY = 400;

/** 방향키가 옮기는 방향 [가로, 세로] */
const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** WebKit 트랙패드 핀치 이벤트 (표준 타입에 없다) */
interface GestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

/** 단추 툴팁: 맨 글자 키에 앱 명령의 유효 키가 있으면 함께 적는다 */
function keyTitle(label: string, key: string, shortcut: string | undefined): string {
  return `${label} (${shortcut ? `${key}, ${formatShortcut(shortcut)}` : key})`;
}

/**
 * 다이어그램 하나를 크게 보는 대화상자. 이미지의 px 크기를 바꾸고 스크롤로 움직인다(스크롤·관성은 브라우저 것). 본문의 CSS zoom
 * 을 물려받지 않도록 body 에 그린다. 배율과 위치는 열려 있는 동안만 남고, 이미지가 바뀌어도(테마·원문) 그대로 둔다
 */
export function MermaidViewer({ url, onClose }: { url: string; onClose: () => void }) {
  const { document } = useWorkWindow().window;
  const dialog = useModal(true);
  const viewport = useRef<HTMLElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const titleId = useId();
  const closeKey = useCommandShortcut('repo.close');
  const closeTitle = useCommandTitle('repo.close', S.markdown.viewerClose);
  const zoomInKey = useCommandShortcut('editor.zoomIn');
  const zoomOutKey = useCommandShortcut('editor.zoomOut');
  const [natural, setNatural] = useState<Size | null>(null);
  const [scale, setScale] = useState(1);
  const [status, setStatus] = useState('');
  const [dragging, setDragging] = useState(false);
  /** 적용한 상태. 스크롤의 소수를 함께 지녀 연속 확대에서 반올림 오차가 쌓이지 않게 한다 */
  const view = useRef<View>({ scale: 1, left: 0, top: 0 });
  /** 맞춤을 따라가는 중인지 (배율을 직접 바꾸면 끈다) */
  const fitted = useRef(true);
  /** 사용자가 배율을 바꿨는지 (열 때와 창 크기에 따른 맞춤은 알리지 않는다) */
  const touched = useRef(false);
  const size = useRef<Size | null>(null);
  size.current = natural;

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
    if (natural) apply({ scale: fitScale(natural, viewportSize()), left: 0, top: 0 });
  };
  /** 지점(없으면 가운데)을 그대로 두고 배율을 바꾼다 */
  const zoomTo = (target: number, point?: Point) => {
    const natural = size.current;
    if (!natural) return;
    const box = viewportSize();
    const at = point ?? { x: box.width / 2, y: box.height / 2 };
    fitted.current = false;
    touched.current = true;
    apply(zoomAt(current(), clampScale(target, fitScale(natural, box)), at, natural, box));
  };
  const fitView = () => {
    fitted.current = true;
    touched.current = true;
    place();
  };
  const step = (direction: 1 | -1) => zoomTo(stepScale(view.current.scale, direction));
  /** 화면 좌표를 보이는 영역 기준 지점으로 바꾼다 */
  const pointOf = (event: { clientX: number; clientY: number }): Point => {
    const box = viewport.current?.getBoundingClientRect();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  };
  const actions = useRef({ apply, current, place, zoomTo, pointOf });
  actions.current = { apply, current, place, zoomTo, pointOf };

  // 열리면 보이는 영역이 키를 받는다 (대화상자를 연 다음이라야 포커스할 수 있다)
  useEffect(() => {
    viewport.current?.focus({ preventScroll: true });
  }, []);

  // 처음에는 맞추고, 이미지가 바뀌면 배율·위치를 둔 채 새 크기를 적용한다
  useLayoutEffect(() => {
    if (!natural) return;
    if (fitted.current) actions.current.place();
    else actions.current.apply(actions.current.current());
  }, [natural]);

  // 창 크기가 바뀌면 맞춤만 따라간다
  useEffect(() => {
    const box = viewport.current;
    if (!box) return;
    const observer = new ResizeObserver(() => {
      if (fitted.current) actions.current.place();
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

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
  }, []);

  // 사용자가 바꾼 배율이 멈추면 한 번 알린다
  const percent = scalePercent(scale);
  useEffect(() => {
    if (!touched.current) return;
    const timer = setTimeout(() => setStatus(S.markdown.viewerStatus(percent)), ANNOUNCE_DELAY);
    return () => clearTimeout(timer);
  }, [percent]);

  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget;
    const at = pointOf(event);
    // 스크롤 막대를 누른 것은 브라우저 몫이다
    if (event.button !== 0 || at.x >= box.clientWidth || at.y >= box.clientHeight) return;
    box.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, left: box.scrollLeft, top: box.scrollTop };
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const start = drag.current;
    if (!start) return;
    event.currentTarget.scrollLeft = start.left + start.x - event.clientX;
    event.currentTarget.scrollTop = start.top + start.y - event.clientY;
  };
  const endDrag = () => {
    drag.current = null;
    setDragging(false);
  };

  /** 맨 글자 키와 앱의 닫기·확대·축소 키를 받는다. 그 밖의 수정키 조합은 아무 일도 하지 않는다 */
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (isImeKey(event)) return;
    const commands: [string | undefined, () => void][] = [
      [closeKey, onClose],
      [zoomInKey, () => step(1)],
      [zoomOutKey, () => step(-1)],
    ];
    const command = commands.find(([key]) => key && matchShortcut(event, key));
    if (command) {
      event.preventDefault();
      event.stopPropagation();
      command[1]();
      return;
    }
    const box = viewport.current;
    if (!box || event.metaKey || event.ctrlKey || event.altKey) return;
    const arrow = ARROWS[event.key];
    if (arrow) box.scrollBy(arrow[0] * PAN_STEP, arrow[1] * PAN_STEP);
    else if (event.key === 'PageUp') box.scrollBy(0, -box.clientHeight * PAGE_RATIO);
    else if (event.key === 'PageDown') box.scrollBy(0, box.clientHeight * PAGE_RATIO);
    else if (event.key === '+' || event.key === '=') step(1);
    else if (event.key === '-' || event.key === '_') step(-1);
    else if (event.key === '0') fitView();
    else if (event.key === '1') zoomTo(1);
    else return;
    event.preventDefault();
  };

  return createPortal(
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onKeyDown={onKeyDown}
      // 단추·머리줄·바탕을 눌러도 포커스가 보이는 영역에 남아 키가 계속 든다 (WebKit 은 단추에 포커스를 주지 않아 잃는다)
      onMouseDown={(event) => {
        if (!viewport.current?.contains(event.target as Node)) event.preventDefault();
      }}
      // 포털의 우클릭이 편집기의 공용 메뉴로 올라가 빈 메뉴가 열리지 않게 한다
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <header className={styles.header}>
        <h1 id={titleId} className={styles.title}>
          {S.markdown.diagram}
        </h1>
        <ToolGroup segmented label={S.markdown.viewerZoom}>
          <Button
            size="compact"
            title={keyTitle(S.fileEditor.zoomOut, '−', zoomOutKey)}
            aria-label={S.fileEditor.zoomOut}
            onClick={() => step(-1)}
          >
            −
          </Button>
          <Button
            size="compact"
            className={styles.percent}
            title={`${S.markdown.viewerActual} (1)`}
            aria-label={`${S.markdown.viewerActual} (${percent}%)`}
            onClick={() => zoomTo(1)}
          >
            {percent}%
          </Button>
          <Button
            size="compact"
            title={keyTitle(S.fileEditor.zoomIn, '+', zoomInKey)}
            aria-label={S.fileEditor.zoomIn}
            onClick={() => step(1)}
          >
            +
          </Button>
        </ToolGroup>
        <Button size="compact" title={`${S.markdown.viewerFit} (0)`} onClick={fitView}>
          {S.markdown.viewerFit}
        </Button>
        <ToolButton
          icon="close"
          label={S.markdown.viewerClose}
          title={closeTitle}
          onClick={onClose}
        />
      </header>
      <section
        ref={viewport}
        className={styles.viewport}
        aria-label={S.markdown.diagram}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 방향키로 움직이는 스크롤 영역이다.
        tabIndex={0}
        data-dragging={dragging || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onDoubleClick={(event) => {
          if (fitted.current) zoomTo(1, pointOf(event));
          else fitView();
        }}
      >
        <img
          ref={image}
          src={url}
          alt={S.markdown.diagram}
          draggable={false}
          data-ready={natural ? '' : undefined}
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            if (naturalWidth > 0 && naturalHeight > 0)
              setNatural((last) =>
                last?.width === naturalWidth && last.height === naturalHeight
                  ? last
                  : { width: naturalWidth, height: naturalHeight },
              );
          }}
        />
      </section>
      <div role="status" className={styles.status}>
        {status}
      </div>
    </dialog>,
    document.body,
  );
}
