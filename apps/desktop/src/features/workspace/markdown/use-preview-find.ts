import { isImeKey, isPlainEscape, isPrimaryModifier } from '@mgit/ui';
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import type { DiffFindState } from '../../diff/use-diff-find';
import {
  clearMatches,
  findPreviewMatches,
  matchBounds,
  type PreviewMatch,
  type PreviewTextIndex,
  paintMatches,
  previewTextIndex,
} from './preview-find';

const CLOSED: DiffFindState = { open: false, text: '', caseSensitive: false };
/** 고른 글자를 검색어로 삼는 길이의 상한 (diff 찾기와 같다) */
const MAX_PICKED = 100;

/** 찾기 줄에 보이는 수: 전체, 현재 항목의 차례(1부터, 없으면 0), 상한에서 끊었는지 */
interface FindSummary {
  total: number;
  current: number;
  truncated: boolean;
}
const NONE: FindSummary = { total: 0, current: 0, truncated: false };

/** 마지막으로 찾은 결과. 범위는 일치와 같은 순서다 */
interface Found {
  index: PreviewTextIndex | null;
  list: readonly PreviewMatch[];
  ranges: readonly AbstractRange[];
}
const NOTHING: Found = { index: null, list: [], ranges: [] };

/** 본문 좌표(본문 위 끝에서 잰 세로 거리, 본문 rect 단위)로 스크롤을 다루는 길. 확대(CSS zoom) 좌표 차이를 숨긴다 */
export interface PreviewScroll {
  /** 지금 보이는 화면 위 끝의 본문 좌표 */
  viewTop(): number;
  /** 본문 좌표가 화면 세로 가운데에 오게 스크롤한다 */
  center(top: number): void;
}

/** 본문에서 한 줄로 고른 글자 (검색어로 삼는다). 없거나 길거나 본문 밖에 걸치면 null */
function pickedQuery(body: HTMLElement | null): string | null {
  const selection = body?.ownerDocument.getSelection();
  const text = selection?.toString() ?? '';
  if (!body || !selection || text.trim() === '' || text.length > MAX_PICKED || text.includes('\n'))
    return null;
  return body.contains(selection.anchorNode) && body.contains(selection.focusNode) ? text : null;
}

/** 일치의 화면 위치. 잴 수 없는 환경이면 null (그러면 스크롤만 건너뛴다) */
function rectOf(index: PreviewTextIndex, match: PreviewMatch): DOMRect | null {
  const bounds = matchBounds(index, match);
  const range = (bounds.startContainer.ownerDocument ?? document).createRange();
  range.setStart(bounds.startContainer, bounds.startOffset);
  range.setEnd(bounds.endContainer, bounds.endOffset);
  return typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null;
}

/**
 * Markdown 미리보기 안의 찾기. diff 찾기와 같게 입력하는 동안에는 강조와 개수만 바꾸고, 다음·이전으로 옮길 때만 그 항목을
 * 가운데로 스크롤한다. 강조는 DOM 을 바꾸지 않는 범위 등록이라(`paintMatches`) 본문을 다시 그리는 React 와 부딪히지 않는다.
 * 본문이 바뀌면(초안 다시 그리기·코드 토큰화 완료·원문 펼치기) 다시 찾는다
 */
export function usePreviewFind({
  frame,
  host,
  content,
  resetKey,
  enabled,
  scroll,
}: {
  /** 찾기 줄과 본문을 함께 감싼 칸. 이 안의 키만 받는다 (포털로 뜬 대화상자의 키는 받지 않는다) */
  frame: RefObject<HTMLElement | null>;
  /** 스크롤하는 본문 칸. 찾기 줄을 닫으면 포커스를 받는다 */
  host: RefObject<HTMLElement | null>;
  /** 글이 그려진 요소 */
  content: RefObject<HTMLElement | null>;
  /** 문서가 바뀌면 달라지는 값. 달라지면 찾기 줄을 닫는다 */
  resetKey: object;
  /** 본문에 원문이 그려져 있는지 (큰 문서는 미리보기를 생략한다) */
  enabled: boolean;
  scroll: PreviewScroll;
}) {
  const [find, setFind] = useState(CLOSED);
  const [owner, setOwner] = useState(resetKey);
  if (owner !== resetKey) {
    setOwner(resetKey);
    setFind(CLOSED);
  }
  const [summary, setSummary] = useState(NONE);
  const input = useRef<HTMLInputElement>(null);
  /** 열 때마다 바뀐다: 찾기 줄이 그려진 뒤 칸에 포커스를 준다 */
  const [focusTick, setFocusTick] = useState(0);
  /** 강조를 등록할 때 이 미리보기를 가리키는 이름 */
  const token = useRef({}).current;
  const query = useRef(find);
  query.current = find;
  const scrolling = useRef(scroll);
  scrolling.current = scroll;
  const found = useRef(NOTHING);
  /** 본문의 글자 색인. 본문이 바뀌면 비운다 */
  const index = useRef<PreviewTextIndex | null>(null);
  /** 현재 항목의 시작 위치 (이어 붙인 글 기준). 다시 찾아도 같은 자리의 일치를 가리킨다 */
  const currentFrom = useRef<number | null>(null);
  /** 닫힌 찾기 줄을 다시 열며 옮길 방향: 그 글자의 일치를 찾은 다음에 옮긴다 */
  const pendingStep = useRef<1 | -1 | null>(null);
  const active = enabled && find.open && find.text !== '';

  /** 지금 본문에서 다시 찾아 강조와 개수를 맞춘다. 현재 항목은 같은 자리에 일치가 남아 있을 때만 지킨다 */
  const refresh = useCallback(() => {
    const body = content.current;
    if (!body) return;
    index.current ??= previewTextIndex(body);
    const text = index.current;
    const { list, truncated } = findPreviewMatches(text, query.current);
    const StaticRange = body.ownerDocument.defaultView?.StaticRange ?? globalThis.StaticRange;
    const ranges = list.map((match) => new StaticRange(matchBounds(text, match)));
    const at =
      currentFrom.current === null
        ? -1
        : list.findIndex((match) => match.from === currentFrom.current);
    if (at === -1) currentFrom.current = null;
    found.current = { index: text, list, ranges };
    paintMatches(token, ranges, ranges[at] ?? null);
    setSummary({ total: list.length, current: at + 1, truncated });
  }, [content, token]);

  /** 다음(1)·이전(-1) 일치로 옮겨 가운데에 보인다. 현재 항목이 없으면 지금 보이는 곳에서 이어 가고, 끝에서는 돌아온다 */
  const step = useCallback(
    (direction: 1 | -1) => {
      // 본문이 바뀐 직후면 예전 노드를 재지 않게 먼저 다시 찾는다
      if (index.current === null) refresh();
      const { index: text, list, ranges } = found.current;
      const body = content.current;
      if (!text || !body || list.length === 0) return;
      const base = body.getBoundingClientRect();
      const at =
        currentFrom.current === null
          ? -1
          : list.findIndex((match) => match.from === currentFrom.current);
      let next: number;
      if (at !== -1) next = (at + direction + list.length) % list.length;
      else {
        // 화면 위 끝을 지난 첫 일치 (일치는 위에서 아래 순서라 반씩 좁힌다)
        const viewTop = scrolling.current.viewTop();
        let low = 0;
        let high = list.length;
        while (low < high) {
          const middle = (low + high) >> 1;
          const match = list[middle];
          const rect = match ? rectOf(text, match) : null;
          if (!rect) {
            low = 0;
            break;
          }
          if (rect.bottom - base.top <= viewTop) low = middle + 1;
          else high = middle;
        }
        next = (direction === 1 ? low : low - 1 + list.length) % list.length;
      }
      const match = list[next];
      if (!match) return;
      currentFrom.current = match.from;
      paintMatches(token, ranges, ranges[next] ?? null);
      setSummary((previous) => ({ ...previous, current: next + 1 }));
      const rect = rectOf(text, match);
      if (!rect) return;
      scrolling.current.center(rect.top - base.top + rect.height / 2);
      // 가로로 넘치는 코드 블록·표 안이면 그 칸도 옮긴다. 확대 좌표와 요소 좌표의 비는 칸 자신의 폭으로 잰다
      const box = matchBounds(text, match).startContainer.parentElement?.closest<HTMLElement>(
        'pre, table',
      );
      if (!box || !body.contains(box) || box.scrollWidth <= box.clientWidth) return;
      const outer = box.getBoundingClientRect();
      if (rect.left >= outer.left && rect.right <= outer.right) return;
      const scale = box.offsetWidth > 0 && outer.width > 0 ? outer.width / box.offsetWidth : 1;
      box.scrollLeft += (rect.left + rect.width / 2 - (outer.left + outer.width / 2)) / scale;
    },
    [content, refresh, token],
  );

  // 본문이 바뀌면 색인을 버리고 다음 프레임에 한 번 다시 찾는다. 찾는 동안에만 지켜본다
  useEffect(() => {
    const body = content.current;
    if (!active || !body) return;
    index.current = null;
    const win = body.ownerDocument.defaultView ?? window;
    let frameId = 0;
    const observer = new MutationObserver(() => {
      index.current = null;
      if (frameId !== 0) return;
      frameId = win.requestAnimationFrame(() => {
        frameId = 0;
        refresh();
      });
    });
    // details 는 여닫을 때 open 속성만 바뀐다 (펼친 원문은 찾고 닫은 원문은 뺀다)
    observer.observe(body, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
    return () => {
      observer.disconnect();
      if (frameId !== 0) win.cancelAnimationFrame(frameId);
    };
  }, [active, content, refresh]);

  // 검색어·대소문자가 바뀌면 다시 찾는다. 현재 항목은 없어지고 강조와 개수만 바뀐다 (스크롤하지 않는다)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 검색어와 대소문자는 다시 찾을 때의 신호다 (값은 query 로 읽는다).
  useEffect(() => {
    currentFrom.current = null;
    if (!active) {
      found.current = NOTHING;
      pendingStep.current = null;
      clearMatches(token);
      setSummary(NONE);
      return;
    }
    refresh();
    const pending = pendingStep.current;
    pendingStep.current = null;
    if (pending !== null) step(pending);
  }, [active, find.text, find.caseSensitive, refresh, step, token]);

  // 미리보기가 사라지면 등록한 강조를 지운다
  useEffect(() => () => clearMatches(token), [token]);

  useEffect(() => {
    if (focusTick === 0) return;
    input.current?.focus();
    input.current?.select();
  }, [focusTick]);

  const update = useCallback(
    (patch: Partial<DiffFindState>) => setFind((previous) => ({ ...previous, ...patch })),
    [],
  );
  /** 찾기 줄을 열고(본문에서 고른 글자가 있으면 검색어로 삼는다) 칸에 포커스를 준다 */
  const openFind = () => {
    if (!enabled) return;
    const picked = pickedQuery(content.current);
    update(picked === null ? { open: true } : { open: true, text: picked });
    setFocusTick((n) => n + 1);
  };
  /** 찾기 줄을 닫는다. 포커스가 이 칸 안(찾기 줄)에 있었으면 본문으로 돌린다 */
  const closeFind = () => {
    const inside = frame.current?.contains(frame.current.ownerDocument.activeElement) ?? false;
    update({ open: false });
    if (inside) host.current?.focus({ preventScroll: true });
  };
  /** 다음·이전 키. 닫혀 있으면 다시 열고, 검색어가 없으면 칸으로 포커스만 옮긴다 */
  const stepFind = (direction: 1 | -1) => {
    if (find.text === '') openFind();
    else if (find.open) step(direction);
    else {
      pendingStep.current = direction;
      update({ open: true });
    }
  };
  /**
   * 이 칸의 찾기 키: ⌘G·F3 은 다음(⇧ 이면 이전), Esc 는 찾기 줄 닫기. ⌘F 는 편집기 칸(`FileEditor`)이 먼저 받아 어느 쪽에서
   * 찾을지 정한다. 포털로 뜬 대화상자(다이어그램 크게 보기)의 키는 이 칸 것이 아니다
   */
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!frame.current?.contains(event.target as Node)) return;
    if (event.defaultPrevented || isImeKey(event) || event.altKey) return;
    const primary = isPrimaryModifier(event) && !(event.metaKey && event.ctrlKey);
    const key = event.key.toLowerCase();
    if (enabled && ((primary && key === 'g') || (key === 'f3' && !event.metaKey && !event.ctrlKey)))
      stepFind(event.shiftKey ? -1 : 1);
    else if (find.open && isPlainEscape(event)) closeFind();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return { find, update, summary, input, openFind, closeFind, step, onKeyDown };
}
