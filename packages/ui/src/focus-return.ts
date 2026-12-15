import { isHTMLElement } from './dom-kind';

/**
 * 출발 요소가 사라지면 같은 묶음의 다음 항목·이전 항목·영역 순서로 복귀한다. 출발 단추가 남아 있는데 꺼졌으면(명령이 도는
 * 중) 옆의 다른 동작으로 넘기지 않고 묶음에 둔다 — 움직이는 tabindex 묶음은 다시 켜질 때 그 단추로 돌려준다
 */
export function captureFocusReturn(originOverride?: HTMLElement | null): () => void {
  const origin =
    originOverride === undefined
      ? isHTMLElement(document.activeElement)
        ? document.activeElement
        : null
      : originOverride;
  const area =
    origin?.closest<HTMLElement>(
      '[role="tree"], [role="tablist"], [data-panel], [role="toolbar"]',
    ) ?? null;
  const items = area
    ? [
        ...area.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [tabindex], input, textarea, select',
        ),
      ]
    : [];
  const index = origin ? items.indexOf(origin) : -1;
  const fallback =
    index >= 0 ? items.slice(index + 1).concat(items.slice(0, index).reverse()) : items;
  return () => {
    const available = (el: HTMLElement) =>
      el.isConnected && !el.closest('[inert], [hidden]') && !el.matches(':disabled');
    const group = area && available(area) ? area : null;
    const switchedOff = origin?.isConnected && origin.matches(':disabled');
    const target =
      origin && available(origin)
        ? origin
        : switchedOff && group
          ? group
          : (fallback.find(available) ?? group);
    if (target) {
      if (!target.matches('button, input, textarea, select, a[href], [tabindex]'))
        target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
  };
}
