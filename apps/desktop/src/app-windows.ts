// 앱이 그리는 창들. 파일에서 찾기는 OS 창이 따로라 문서가 메인과 다르지만 같은 앱의 화면이다 — 키와 포커스를 함께 보고, 가려진
// 메인에서 늦어지는 타이머 대신 보이는 창의 것을 쓴다.

import { focusedWorkWindow } from './work-context';

/** 메인 밖의 창 하나 */
export interface Satellite {
  window: Window;
  /** 마지막 작업 창을 앞으로 가져온다 */
  raiseMain: () => void;
}

let satellite: Satellite | null = null;
let keyHandler: ((event: KeyboardEvent) => void) | null = null;

/** 메인 밖의 창을 알린다. 닫히면 null */
export function setSatellite(next: Satellite | null): void {
  satellite = next;
}

/** 지금 쓰는 문서: 다른 창에 포커스가 있으면 그 문서, 아니면 마지막 작업 창 */
export function focusedDocument(): Document {
  const other = satellite?.window;
  return other && !other.closed && other.document.hasFocus()
    ? other.document
    : focusedWorkWindow().document;
}

/** 타이머를 걸 창. 메인이 다른 창에 가려지면 웹뷰가 메인의 타이머를 늦추므로 보이는 창의 것을 쓴다 */
export function timerWindow(): Window {
  const other = satellite?.window;
  return other && !other.closed ? other : focusedWorkWindow();
}

/** 마지막 작업 창을 앞으로 가져온다 (다른 창이 없으면 아무것도 하지 않는다) */
export function raiseMain(): void {
  satellite?.raiseMain();
}

/** 앱 전역 키 처리기를 등록한다. 해제 함수를 준다 */
export function setAppKeyHandler(handler: (event: KeyboardEvent) => void): () => void {
  keyHandler = handler;
  return () => {
    if (keyHandler === handler) keyHandler = null;
  };
}

/** 다른 창에서 누른 키를 앱 전역 키 처리기에 넘긴다 */
export function sendAppKey(event: KeyboardEvent): void {
  keyHandler?.(event);
}

/** HTML 요소인지. 창마다 문서가 달라 다른 창의 요소에는 `instanceof HTMLElement` 가 맞지 않는다 */
export function isHtmlElement(value: unknown): value is HTMLElement {
  const node = value as Partial<Element> | null | undefined;
  return node?.nodeType === 1 && node.namespaceURI === 'http://www.w3.org/1999/xhtml';
}
