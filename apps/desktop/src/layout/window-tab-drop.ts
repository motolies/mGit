/** 작업 창 안에서의 좌표는 CSS 픽셀이다. 화면 좌표도 같은 논리 단위이므로 배율을 다시 곱하지 않는다. */
import type { WorkWindow } from '../work-context';
export interface WindowDrop {
  destination: WorkWindow | null;
  before: number | null;
  line?: { left: number; top: number; height: number };
  x: number;
  y: number;
}

/** macOS에서 Tauri 창 크기는 제목 표시줄을 포함하고 웹뷰 높이는 콘텐츠만 포함한다 */
export function contentTop({ window: w, bounds: b }: WorkWindow) {
  return (b?.y ?? w.screenY) + Math.max(0, (b?.height ?? w.outerHeight) - w.innerHeight);
}

/** 포인터 아래 맨 앞 창의 윗줄을 찾는다. 창 본문·제목 표시줄은 취소, 모든 작업 창 밖은 새 창이다. */
export function windowTabDrop(
  windows: readonly WorkWindow[],
  screenX: number,
  screenY: number,
  pinned: boolean,
): WindowDrop | null {
  for (const destination of windows) {
    const w = destination.window;
    if (w.closed || w.document.visibilityState === 'hidden') continue;
    const b = destination.bounds;
    const outerY = screenY - (b?.y ?? w.screenY);
    const x = screenX - (b?.x ?? w.screenX);
    if (
      x < 0 ||
      x >= (b?.width ?? w.outerWidth) ||
      outerY < 0 ||
      outerY >= (b?.height ?? w.outerHeight)
    )
      continue;
    const y = screenY - contentTop(destination);
    const row = w.document.querySelector('[data-tab-row="top"] [role="tablist"]');
    const rect = row?.getBoundingClientRect();
    if (!row || !rect || x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom)
      return null;

    // 고정한 탭은 고정 구역 끝까지만, 다른 탭은 그 뒤로만 움직인다.
    const tabs = [...row.querySelectorAll<HTMLElement>('[data-session-tab]')];
    const firstNormal = tabs.findIndex((t) => t.dataset.pinned !== 'true');
    const boundary = firstNormal < 0 ? tabs.length : firstNormal;
    const at = tabs.findIndex((t) => {
      const box = t.getBoundingClientRect();
      return x < box.left + box.width / 2;
    });
    const wanted = at < 0 ? tabs.length : at;
    const next = tabs[pinned ? Math.min(wanted, boundary) : Math.max(wanted, boundary)];
    const edge = next?.getBoundingClientRect().left ?? rect.right;
    return {
      destination,
      x,
      y,
      before: next ? Number(next.dataset.sessionTab) : null,
      line: {
        left: Math.max(rect.left, Math.min(rect.right - 2, edge)),
        top: rect.top,
        height: rect.height,
      },
    };
  }
  return { destination: null, before: null, x: screenX, y: screenY };
}
