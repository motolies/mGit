import type { EditorState, Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { isInput } from '@mgit/ui';

// 편집기 화면을 다시 만들어도 보던 자리를 지킨다. 새로 만든 화면(생성·setState)은 줄 높이를 어림값(14px)으로 시작하고, CodeMirror 는
// 첫 측정이 끝날 때 그 차이만큼 스크롤을 옮긴다. 그래서 측정 전에 스크롤을 정하면 실제 줄 높이 비율(20/14)만큼 밀린다. 여기서는
// 측정을 먼저 끝내고 스크롤을 정한다 — 모두 화면을 그리기 전이라 깜빡이지 않는다.

/** 미뤄 둔 측정을 지금 끝낸다 (공개 API 가운데 높이로 줄을 찾는 것이 그렇게 한다) */
function settle(view: EditorView): void {
  view.requestMeasure();
  view.lineBlockAtHeight(0);
}

/** 편집기에서 보던 자리 */
export interface ScrollPlace {
  top: number;
  left: number;
  /** 맨 위에 보이던 줄과 그 줄에서 내려온 거리. 있으면 `top` 대신 이 줄로 간다 (문서가 바뀌면 같은 줄의 높이가 달라진다) */
  line?: { from: number; offset: number };
}

/** 글자 크기 변경 직전에 보이는 커서 줄을 기준으로 삼고, 커서가 화면 밖이면 맨 위 줄을 지킨다. */
export function resizeEditorFont(host: HTMLElement, view: EditorView | null, size: number): void {
  const value = `${size}px`;
  if (host.style.getPropertyValue('--editor-font-size') === value) return;
  if (!view?.scrollDOM.clientHeight) {
    host.style.setProperty('--editor-font-size', value);
    view?.requestMeasure();
    return;
  }

  const { scrollTop: top, scrollLeft: left, clientHeight } = view.scrollDOM;
  const head = view.state.selection.main.head;
  const cursor = view.coordsAtPos(head);
  const box = view.scrollDOM.getBoundingClientRect();
  const visible = cursor && cursor.bottom > box.top && cursor.top < box.top + clientHeight;
  const block = visible
    ? view.lineBlockAt(head)
    : view.lineBlockAtHeight(top - view.documentPadding.top);
  const line = { from: block.from, offset: top - block.top };

  host.style.setProperty('--editor-font-size', value);
  restoreScroll(view, { top, left, line });
  // 자동 줄바꿈으로 같은 줄 안에서 커서가 이동한 만큼만 보정한다.
  if (visible && view.lineWrapping) {
    const next = view.coordsAtPos(head);
    if (next) view.scrollDOM.scrollTop += next.top - cursor.top;
  }
}

/** 보던 자리로 스크롤한다. 보이지 않는 편집기는 재지 못하므로 아무것도 하지 않고 false */
export function restoreScroll(view: EditorView, place: ScrollPlace): boolean {
  const { scrollDOM } = view;
  if (scrollDOM.clientHeight === 0) return false;
  settle(view);
  scrollDOM.scrollTop = place.line ? topOf(view, place.line) : place.top;
  // 그 자리의 줄들을 그린 다음이라야 가로로 그만큼 스크롤할 수 있다
  settle(view);
  scrollDOM.scrollLeft = place.left;
  return true;
}

/**
 * 포커스가 없는 편집기를 누를 때 보던 자리를 지키며 포커스를 준다. WebKit 26 부터 `focus({ preventScroll })` 이 듣지 않아 커서가
 * 화면 밖이면 그쪽으로 스크롤한다. 그러면 누른 채인 마우스 밑의 글자가 바뀌어 누른 자리부터 거기까지가 선택된다. CodeMirror 는
 * Safari 판 번호로 이 보정을 켜는데 앱의 웹뷰에는 판 번호가 없어, CodeMirror 가 포커스를 주기 전에 여기서 먼저 한다
 */
export function focusKeepingScroll(view: EditorView): void {
  if (view.hasFocus) return;
  const places: { node: Element; top: number; left: number }[] = [];
  for (let node: Element | null = view.contentDOM; node; node = node.parentElement)
    places.push({ node, top: node.scrollTop, left: node.scrollLeft });
  view.contentDOM.focus({ preventScroll: true });
  for (const { node, top, left } of places) {
    if (node.scrollTop !== top) node.scrollTop = top;
    if (node.scrollLeft !== left) node.scrollLeft = left;
  }
}

/** 줄이 맨 위에 오는 스크롤 값 */
function topOf(view: EditorView, line: { from: number; offset: number }): number {
  const block = view.lineBlockAt(Math.min(line.from, view.state.doc.length));
  return block.top + Math.min(line.offset, block.height);
}

/**
 * 화면의 상태를 통째로 바꾸고, 보던 줄이 같은 자리에 오게 스크롤을 되돌린다(앞에 줄이 늘거나 줄어도 같은 글을 본다). 보이지 않는
 * 편집기는 상태만 바꾸고 false — 보일 때 `restoreScroll` 로 되돌린다.
 *
 * 트랜잭션은 보내지 않는다 — 공유 문서의 상태 객체가 바뀌면 같은 파일을 연 다른 편집기가 옛 상태가 된다
 */
export function replaceState(view: EditorView, state: EditorState): boolean {
  const field = panelField(view);
  if (view.scrollDOM.clientHeight === 0) {
    view.setState(state);
    return false;
  }
  const { scrollTop: top, scrollLeft: left } = view.scrollDOM;
  const block = view.lineBlockAtHeight(top);
  const from = mapPosition(view.state.doc, state.doc, block.from);
  view.setState(state);
  if (field) restorePanelField(view, field);
  restoreScroll(view, { top, left, line: { from, offset: top - block.top } });
  return true;
}

/**
 * 문서가 바뀐 뒤 같은 글의 위치. 바뀐 곳이 뒤면 그대로, 앞이면 길이가 달라진 만큼 옮기고, 앞뒤가 모두 바뀌었으면 같은 줄 번호로
 * 본다. 편집 전후 문서는 바뀌지 않은 부분을 나눠 쓰므로 견주는 비용이 작고, 밖에서 다시 읽은 문서만 글자를 모두 견준다
 */
export function mapPosition(before: Text, after: Text, pos: number): number {
  if (pos <= after.length && before.slice(0, pos).eq(after.slice(0, pos))) return pos;
  const shifted = pos + after.length - before.length;
  if (shifted >= 0 && before.slice(pos).eq(after.slice(shifted))) return shifted;
  return after.line(Math.min(before.lineAt(pos).number, after.lines)).from;
}

/** 지금 쓰고 있는 찾기·줄 이동 패널의 입력칸 */
function panelField(view: EditorView): HTMLInputElement | null {
  // 편집기가 그려진 창의 포커스를 본다 (분리한 창)
  const active = view.dom.ownerDocument.activeElement;
  return isInput(active) && view.dom.contains(active) && active.name ? active : null;
}

/** 패널은 DOM 이 새로 만들어진다. 쓰던 입력칸의 포커스와 선택을 같은 이름의 새 칸으로 옮긴다 */
function restorePanelField(view: EditorView, field: HTMLInputElement): void {
  const next = [...view.dom.querySelectorAll<HTMLInputElement>('.cm-panels input')].find(
    (input) => input.name === field.name,
  );
  if (!next) return;
  next.focus();
  if (next.type === 'text' || next.type === 'search') {
    next.setSelectionRange(field.selectionStart, field.selectionEnd);
  }
}
