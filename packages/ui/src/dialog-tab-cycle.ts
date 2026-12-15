import { isImeKey } from './keys';

/** Tab 이 멈출 수 있는 요소의 후보 */
const CANDIDATES =
  'button, input, select, textarea, summary, a[href], [tabindex], [contenteditable="true"]';

/** 라디오 묶음에서 Tab 이 멈추지 않는 칸인지 (같은 묶음의 다른 칸이 골라져 있다) */
function skippedRadio(el: HTMLElement, all: readonly HTMLElement[]): boolean {
  const Input = el.ownerDocument.defaultView?.HTMLInputElement ?? HTMLInputElement;
  if (!(el instanceof Input) || el.type !== 'radio' || el.checked || !el.name) {
    return false;
  }
  return all.some(
    (other) =>
      other instanceof Input &&
      other.type === 'radio' &&
      other.name === el.name &&
      other.form === el.form &&
      other.checked,
  );
}

/** 대화상자 안에서 Tab 이 멈추는 요소들 (문서 순서). 움직이는 tabindex 의 -1 항목, 꺼진 것, 보이지 않는 것은 뺀다 */
function tabStops(dialog: HTMLElement): HTMLElement[] {
  const all = [...dialog.querySelectorAll<HTMLElement>(CANDIDATES)].filter(
    (el) =>
      (el.tabIndex >= 0 || el.matches('[contenteditable="true"]:not([tabindex])')) &&
      !el.matches(':disabled') &&
      !el.closest('[hidden], [inert]') &&
      // jsdom 에는 checkVisibility 가 없다
      el.checkVisibility?.() !== false,
  );
  return all.filter((el) => !skippedRadio(el, all));
}

/** 지금 포커스를 가둔 대화상자들: 포커스가 안에 있으면 그것 하나, 문서(body)로 빠졌으면 나중에 그려진 것부터 */
function openDialogs(doc: Document): HTMLElement[] {
  const active = doc.activeElement;
  const own = active?.closest<HTMLElement>('dialog[open]');
  if (own) {
    return [own];
  }
  return active === null || active === doc.body
    ? [...doc.querySelectorAll<HTMLElement>('dialog[open]')].reverse()
    : [];
}

/**
 * 모달 `<dialog>` 의 Tab 을 안에서 돌린다 (순수한 키 처리). WebKit 은 마지막 조작 요소에서 Tab 을 누르면 문서(body)로
 * 빠졌다가 `<dialog>` 자신에 멈춘다 — 아무것도 할 수 없는 정지가 둘 생기고 창 전체가 포커스를 받는다. 끝에서 끝으로 넘는 때만
 * 처리하고 나머지 Tab 은 브라우저에 맡긴다. 이미 처리된 키(편집기의 들여쓰기 등)·한글 조합·수정키 조합은 건드리지 않는다
 */
export function cycleDialogTab(e: KeyboardEvent): void {
  if (e.key !== 'Tab' || e.defaultPrevented || isImeKey(e) || e.metaKey || e.ctrlKey || e.altKey) {
    return;
  }
  const doc = (e.target as Node | null)?.ownerDocument ?? document;
  const active = doc.activeElement;
  for (const dialog of openDialogs(doc)) {
    const stops = tabStops(dialog);
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (!first || !last) {
      continue;
    }
    const outside = active === null || active === doc.body;
    const leaves = e.shiftKey
      ? outside || active === dialog || active === first
      : outside || active === last;
    if (!leaves) {
      return;
    }
    const target = e.shiftKey ? last : first;
    target.focus();
    // 다른 모달 뒤에 깔린 창은 포커스를 받지 못한다 — 다음 후보로 넘어간다
    if (doc.activeElement === target) {
      e.preventDefault();
      return;
    }
  }
}

/** 문서 전체의 대화상자에 건다 (메인은 앱 수명 동안, 다른 창은 열린 동안). 푸는 함수를 돌려준다 */
export function installDialogTabCycle(doc: Document = document): () => void {
  doc.addEventListener('keydown', cycleDialogTab);
  return () => doc.removeEventListener('keydown', cycleDialogTab);
}
