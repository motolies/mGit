import type { IpcClient, LargeHit, LargeLine } from '@mgit/ipc';
import {
  Button,
  formatBytes,
  isImeKey,
  isPlainEscape,
  isPrimaryModifier,
  S,
  textInputProps,
} from '@mgit/ui';
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useEditorZoom } from '../../../components/EditorZoom';
import { DiffFindBar } from '../../diff/DiffFindBar';
import fileStyles from '../FileView.module.css';
import styles from './LargeFileView.module.css';
import type { LargeSource } from './large-source';
import type { MatchPlace } from './match-index';
import {
  boxHeight,
  centerTop,
  clampTop,
  isScaled,
  type ScrollGeometry,
  scrollOfTop,
  topOfScroll,
  visibleRange,
} from './scroll-math';
import { useLargeFind } from './use-large-find';
import { largeViewState, saveLargeViewState } from './view-state';

/** 탭 폭 (칸) — `FileTextView` 와 같다 */
const TAB_WIDTH = 4;
/** 보이는 줄 위아래로 더 그리는 줄 수 */
const OVERSCAN = 20;
/** 한 줄에서 받는 최대 바이트 (코어 `LARGE_LINE_MAX_BYTES`). 가로 폭의 상한이다 */
const LINE_MAX_BYTES = 16 * 1024;

/** 머리줄의 파일 정보: 색인하는 동안의 진행, BOM, 크기 */
export function LargeFileInfo({
  source,
  size,
  bom,
}: {
  source: LargeSource;
  size: number;
  bom: boolean;
}) {
  useSyncExternalStore(source.subscribe, source.snapshot);
  return (
    <span className={styles.info}>
      {source.done ? null : (
        <span>{S.fileView.large.indexing(Math.floor(source.ratio * 100))}</span>
      )}
      {bom ? <span>{S.fileView.bom}</span> : null}
      <span>{formatBytes(size)}</span>
    </span>
  );
}

/** 줄 글자를 일치에서 나눠 강조한다. `current` 는 현재 일치가 그 줄의 몇 번째인지 (없으면 -1) */
function highlighted(text: string, hit: LargeHit, current: number): ReactNode[] {
  const parts: ReactNode[] = [];
  let from = 0;
  hit.spans.forEach(({ start, end }, i) => {
    if (start > from) parts.push(text.slice(from, start));
    parts.push(
      <span
        key={start}
        className={i === current ? styles.current : styles.match}
        data-current-match={i === current ? '' : undefined}
      >
        {text.slice(start, end)}
      </span>,
    );
    from = end;
  });
  parts.push(text.slice(from));
  return parts;
}

/** 줄의 본문: 글자(일치 강조)와 보내지 않은 뒤쪽의 크기. 받지 못한 줄은 비워 둔다 */
function LineText({
  line,
  hit,
  current,
}: {
  line: LargeLine | undefined;
  hit: LargeHit | undefined;
  current: number;
}) {
  if (!line) return null;
  const inRest = hit !== undefined && current >= hit.spans.length;
  return (
    <>
      {hit ? highlighted(line.text, hit, current) : line.text}
      {line.restBytes > 0 ? (
        <span
          className={`${styles.rest} ${inRest ? styles.current : ''}`}
          title={S.fileView.large.restTitle}
          data-current-match={inRest ? '' : undefined}
        >
          {S.fileView.large.rest(formatBytes(line.restBytes))}
        </span>
      ) : null}
    </>
  );
}

/** 스크롤 위치: 전체 높이 기준의 `top` 과 실제 `scrollTop`, 보이는 높이 */
interface Position {
  top: number;
  scroll: number;
  viewport: number;
}

/**
 * 읽기 전용 대용량 텍스트: 줄 번호, 고정폭, 가로·세로 스크롤, 찾기(⌘F), 줄 이동(⌘⌥G). 보이는 줄만 받아 React 텍스트 노드로
 * 그린다 (HTML 해석·구문 강조 없음). 줄이 아주 많으면 안쪽 상자의 높이를 묶고 위치를 비례로 옮긴다(`scroll-math.ts`) — 그때는
 * 휠을 직접 받아 실제 픽셀만큼 움직이고, 스크롤바를 끌면 비례로 움직인다
 */
export function LargeFileView({
  client,
  source,
  viewKey,
}: {
  client: IpcClient;
  source: LargeSource;
  /** 보던 자리를 기억할 이름 */
  viewKey: string;
}) {
  useSyncExternalStore(source.subscribe, source.snapshot);
  const frameRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const { fontSize, lineHeight } = useEditorZoom(scrollRef);
  const { lines } = source;
  const [position, setPosition] = useState<Position>({ top: 0, scroll: 0, viewport: 0 });
  /** 렌더를 기다리지 않는 최신 위치 (이벤트가 이어서 올 때) */
  const at = useRef(position);
  /** 마지막으로 놓은 줄 높이. 아직 놓지 않았으면 null */
  const placedHeight = useRef<number | null>(null);
  /** 화면 가운데로 옮기려는 줄. 아직 색인하지 않은 줄이면 거기까지 셀 때를 기다린다 */
  const goal = useRef<number | null>(null);
  /** 현재 일치를 가로로도 보여야 하는지 (그 줄을 그린 다음에 한다) */
  const revealMatch = useRef(false);

  /** 사용자가 직접 움직였다. 기다리던 줄 이동을 그만둔다 */
  const release = useCallback(() => {
    goal.current = null;
    revealMatch.current = false;
  }, []);

  const geometry = useCallback(
    (): ScrollGeometry => ({
      lines,
      lineHeight,
      viewport: scrollRef.current?.clientHeight ?? 0,
    }),
    [lines, lineHeight],
  );
  const place = useCallback((next: Position) => {
    at.current = next;
    setPosition((previous) =>
      previous.top === next.top &&
      previous.scroll === next.scroll &&
      previous.viewport === next.viewport
        ? previous
        : next,
    );
  }, []);

  /** 전체 위치로 옮긴다. 배율 스크롤이 아니면 브라우저가 받아들인 스크롤 위치가 곧 전체 위치다 */
  const moveTo = useCallback(
    (top: number) => {
      const element = scrollRef.current;
      if (!element) return;
      const shape = geometry();
      const scroll = scrollOfTop(top, shape);
      // 같은 자리면 쓰지 않는다 (쓰면 WebKit 의 관성 스크롤이 끊긴다)
      if (Math.abs(element.scrollTop - scroll) >= 1) element.scrollTop = scroll;
      place({
        top: isScaled(shape.lines, shape.lineHeight) ? clampTop(top, shape) : element.scrollTop,
        scroll: element.scrollTop,
        viewport: shape.viewport,
      });
    },
    [geometry, place],
  );

  /** 그 줄을 화면 가운데에 보인다. 아직 세지 않은 줄이면 세는 대로 옮긴다 */
  const revealLine = useCallback(
    (line: number) => {
      if (line >= source.lines && !source.done) {
        goal.current = line;
        return;
      }
      goal.current = null;
      moveTo(centerTop(Math.min(line, source.lines - 1), geometry()));
    },
    [source, moveTo, geometry],
  );

  const done = source.done;
  // 줄 수·줄 높이가 바뀌면 보던 맨 윗줄을 지켜 다시 놓는다. 처음에는 떠날 때의 자리로 간다
  useLayoutEffect(() => {
    const before = placedHeight.current;
    placedHeight.current = lineHeight;
    const element = scrollRef.current;
    if (!element) return;
    if (before === null) moveTo((largeViewState(viewKey)?.line ?? 0) * lineHeight);
    else if (before !== lineHeight) moveTo((at.current.top / before) * lineHeight);
    else if (isScaled(lines, lineHeight)) moveTo(at.current.top);
    if (goal.current !== null && (goal.current < lines || done)) revealLine(goal.current);
  }, [lines, lineHeight, done, moveTo, revealLine, viewKey]);

  // 창·칸의 크기가 바뀌면 보이는 줄 수를 다시 센다
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const Observer = element.ownerDocument.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(() => moveTo(at.current.top));
    observer.observe(element);
    return () => observer.disconnect();
  }, [moveTo]);

  // 떠날 때 보던 자리를 적는다
  useEffect(
    () => () => {
      if (placedHeight.current !== null)
        saveLargeViewState(viewKey, {
          line: at.current.top / placedHeight.current,
          lines: source.lines,
        });
    },
    [viewKey, source],
  );

  // 배율 스크롤에서는 휠을 직접 받아 실제 픽셀만큼 움직인다. 브라우저에 맡기면 1px 이 여러 줄이 된다
  const scaled = isScaled(lines, lineHeight);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element || !scaled) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) return;
      event.preventDefault();
      release();
      // 1 은 줄 단위, 2 는 쪽 단위다
      const unit = [1, lineHeight, element.clientHeight][event.deltaMode] ?? 1;
      if (event.deltaX !== 0) element.scrollLeft += event.deltaX * unit;
      if (event.deltaY !== 0) moveTo(at.current.top + event.deltaY * unit);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [scaled, lineHeight, moveTo, release]);

  /** 브라우저가 스크롤했다 (스크롤바·휠). 우리가 옮긴 자리면 그대로 둔다 */
  const onScroll = () => {
    const element = scrollRef.current;
    if (!element || Math.abs(element.scrollTop - at.current.scroll) < 1) return;
    release();
    const shape = geometry();
    place({
      top: isScaled(lines, lineHeight) ? topOfScroll(element.scrollTop, shape) : element.scrollTop,
      scroll: element.scrollTop,
      viewport: shape.viewport,
    });
  };

  const { first, last } = visibleRange(
    position.top,
    { lines, lineHeight, viewport: position.viewport },
    OVERSCAN,
  );
  useEffect(() => source.want(first, last), [source, first, last]);

  const finder = useLargeFind({
    client,
    source,
    scroller: scrollRef,
    topLine: () => Math.ceil(at.current.top / lineHeight),
    reveal: (match: MatchPlace) => {
      revealMatch.current = true;
      revealLine(match.line);
    },
  });
  const { found } = finder;
  const current = found.index.locate(found.current);

  // 옮긴 일치가 그려지면 가로로도 보이게 한다 (줄을 받는 동안에는 다음 렌더를 기다린다)
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!revealMatch.current || !element) return;
    const mark = element.querySelector<HTMLElement>('[data-current-match]');
    if (!mark) return;
    revealMatch.current = false;
    const box = element.getBoundingClientRect();
    const rect = mark.getBoundingClientRect();
    const gutter = mark.closest('[data-line]')?.firstElementChild?.getBoundingClientRect().width;
    if (rect.left < box.left + (gutter ?? 0) || rect.right > box.left + element.clientWidth)
      element.scrollLeft += rect.left + rect.width / 2 - (box.left + element.clientWidth / 2);
  });

  const [goto, setGoto] = useState<string | null>(null);
  const gotoInput = useRef<HTMLInputElement>(null);
  /** 줄 이동 칸을 연다. 이미 열려 있으면 포커스만 준다 */
  const openGoto = () => {
    setGoto((text) => text ?? '');
    gotoInput.current?.focus();
    gotoInput.current?.select();
  };
  const closeGoto = () => {
    setGoto(null);
    scrollRef.current?.focus({ preventScroll: true });
  };
  /** 적은 줄로 옮기고 닫는다. 숫자가 아니면 그대로 둔다 */
  const submitGoto = () => {
    const line = Number((goto ?? '').replace(/[\s,]/g, ''));
    if (!Number.isInteger(line) || line < 1) return;
    closeGoto();
    revealLine(line - 1);
  };

  /** 이 칸의 고정 키: ⌘F 찾기, ⌘G·F3 다음(⇧ 이면 이전), ⌘⌥G 줄 이동, Esc 닫기 (편집기·diff 와 같다) */
  const onFrameKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!frameRef.current?.contains(event.target as Node)) return;
    if (event.defaultPrevented || isImeKey(event)) return;
    const primary = isPrimaryModifier(event) && !(event.metaKey && event.ctrlKey);
    const key = event.key.toLowerCase();
    // macOS 의 ⌥G 는 다른 글자를 내므로 자판의 자리로 본다
    if (event.altKey) {
      if (!primary || event.shiftKey || (event.code !== 'KeyG' && key !== 'g')) return;
      openGoto();
    } else if (primary && key === 'f' && !event.shiftKey) finder.openFind();
    else if ((primary && key === 'g') || (key === 'f3' && !event.metaKey && !event.ctrlKey))
      finder.stepFind(event.shiftKey ? -1 : 1);
    else if (isPlainEscape(event) && goto !== null) closeGoto();
    else if (isPlainEscape(event) && finder.find.open) finder.closeFind();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  /** 본문의 이동 키. 배율 스크롤에서도 줄·쪽 단위가 맞도록 브라우저에 맡기지 않는다 */
  const onScrollerKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget || event.defaultPrevented || isImeKey(event)) return;
    if (event.altKey || (event.shiftKey && event.key !== ' ')) return;
    const modified = event.metaKey || event.ctrlKey;
    const primary = isPrimaryModifier(event);
    const { top } = at.current;
    // 한 쪽을 넘길 때 앞쪽의 한 줄을 남긴다
    const page = Math.max(lineHeight, event.currentTarget.clientHeight - lineHeight);
    const end = lines * lineHeight;
    let next: number;
    if (event.key === 'Home' || (event.key === 'ArrowUp' && primary)) next = 0;
    else if (event.key === 'End' || (event.key === 'ArrowDown' && primary)) next = end;
    else if (modified) return;
    else if (event.key === 'ArrowUp') next = top - lineHeight;
    else if (event.key === 'ArrowDown') next = top + lineHeight;
    else if (event.key === 'PageUp' || (event.key === ' ' && event.shiftKey)) next = top - page;
    else if (event.key === 'PageDown' || event.key === ' ') next = top + page;
    else return;
    event.preventDefault();
    event.stopPropagation();
    release();
    moveTo(next);
  };

  const digits = Math.max(2, String(lines).length);
  const columns = Math.min(source.maxLineBytes, LINE_MAX_BYTES);
  /** 전체 위치와 스크롤 위치의 차이. 배율 스크롤이 아니면 0 이다 */
  const shift = position.scroll - position.top;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 찾기 줄과 본문이 함께 쓰는 키(찾기·줄 이동·닫기)를 한곳에서 받는다.
    <div ref={frameRef} className={styles.frame} onKeyDown={onFrameKeyDown}>
      {finder.find.open ? (
        <DiffFindBar
          label={S.fileView.large.findBar}
          state={finder.find}
          onChange={finder.change}
          current={found.current + 1}
          total={found.index.total}
          truncated={found.truncated}
          searching={found.searching}
          error={found.error}
          regex={{ on: finder.regex, onToggle: finder.toggleRegex }}
          contextOnly={false}
          onStep={finder.step}
          onClose={finder.closeFind}
          inputRef={finder.input}
        />
      ) : null}
      {goto === null ? null : (
        <form
          className={styles.goto}
          onSubmit={(event) => {
            event.preventDefault();
            submitGoto();
          }}
        >
          <label>
            {S.fileEditor.findPanel.goToLine}{' '}
            <input
              {...textInputProps}
              ref={gotoInput}
              // biome-ignore lint/a11y/noAutofocus: 단축키로 연 한 칸짜리 입력이라 곧바로 적게 한다.
              autoFocus
              type="text"
              inputMode="numeric"
              value={goto}
              onChange={(event) => setGoto(event.target.value)}
            />
          </label>
          <Button size="compact" type="submit">
            {S.fileEditor.findPanel.go}
          </Button>
        </form>
      )}
      <section
        ref={scrollRef}
        className={`${fileStyles.scroller} ${scaled ? styles.scroller : ''}`}
        aria-label={S.fileView.content}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 스크롤 영역은 키보드 스크롤을 위해 포커스를 받는다
        tabIndex={0}
        data-testid="large-file-text"
        style={
          {
            tabSize: TAB_WIDTH,
            '--file-font-size': `${fontSize}px`,
            '--file-line-height': `${lineHeight}px`,
          } as CSSProperties
        }
        onScroll={onScroll}
        onKeyDown={onScrollerKeyDown}
      >
        <div
          className={`${fileStyles.inner} ${scaled ? styles.scaledInner : ''}`}
          style={{
            height: boxHeight(lines, lineHeight),
            width: `calc(${digits + columns}ch + var(--file-gutter-pad))`,
          }}
        >
          {Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => first + i).map(
            (line) => (
              <div
                key={line}
                className={fileStyles.line}
                data-line={line + 1}
                style={{
                  height: lineHeight,
                  transform: `translateY(${Math.round(shift + line * lineHeight)}px)`,
                }}
              >
                <span className={fileStyles.no} style={{ width: `${digits}ch` }}>
                  {line + 1}
                </span>
                <span className={fileStyles.code}>
                  <LineText
                    line={source.line(line)}
                    hit={found.index.hitAt(line)}
                    current={current?.line === line ? current.at : -1}
                  />
                </span>
              </div>
            ),
          )}
        </div>
      </section>
    </div>
  );
}
