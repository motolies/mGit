import { Icon, isImeKey } from '@mgit/ui';
import { type KeyboardEvent, type RefObject, useEffect, useLayoutEffect } from 'react';
import { DropdownMenu } from './DropdownMenu';
import { hasModifier, rovingIndex } from './roving';
import styles from './tab-navigation.module.css';

/** 모든 탭 줄에서 수정키·IME를 보호하며 같은 방향키 규칙을 사용한다. */
export function tabNavigationIndex(
  event: KeyboardEvent,
  index: number,
  count: number,
): number | null {
  return isImeKey(event) || hasModifier(event)
    ? null
    : rovingIndex(event.key, index, count, 'horizontal');
}

/** 탭 줄에서 그 탭 칸이 온전히 보이게 스크롤한다. 세로는 여러 줄로 넘기는 탭 줄에서만 본다 */
export function revealTabCell(box: HTMLElement, cell: HTMLElement, vertical = false): void {
  const bounds = box.getBoundingClientRect();
  const item = cell.getBoundingClientRect();
  if (item.left < bounds.left) box.scrollLeft += item.left - bounds.left;
  else if (item.right > bounds.right) box.scrollLeft += item.right - bounds.right;
  if (!vertical) return;
  if (item.top < bounds.top) box.scrollTop += item.top - bounds.top;
  else if (item.bottom > bounds.bottom) box.scrollTop += item.bottom - bounds.bottom;
}

/**
 * 활성 탭이나 그 자리(`position`)가 바뀌면 포커스를 빼앗지 않고 가시 영역 안으로만 이동한다. `vertical` 이면 여러 줄로 넘기는
 * 탭 줄이라 세로도 본다
 */
export function useRevealActiveTab(
  ref: RefObject<HTMLElement | null>,
  active: string | number | null,
  position?: number,
  vertical = false,
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: 자리는 다시 보일 때를 알리는 신호다
  useLayoutEffect(() => {
    const box = ref.current;
    const tab = box?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (active === null || !box || !tab) return;
    // 닫기·핀 단추까지 보이게 제목이 아니라 탭 칸 전체(탭 줄의 바로 아래 요소)를 본다
    let cell = tab;
    while (cell.parentElement && cell.parentElement !== box) cell = cell.parentElement;
    const reveal = () => revealTabCell(box, cell, vertical);
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(box);
    return () => observer.disconnect();
  }, [ref, active, position, vertical]);
}

/** 휠의 줄 단위(`deltaMode` 1)를 px 로 바꿀 때 쓰는 줄 높이 */
const WHEEL_LINE = 16;

/**
 * 가로로 넘친 탭 줄에서 세로 휠을 가로 이동으로 바꾼다 (스크롤바를 숨긴 줄을 휠로 넘긴다). 가로 휠·트랙패드의 가로 이동과
 * 수정키를 누른 휠은 건드리지 않는다. 기본 동작을 막아야 해서 passive 가 아닌 리스너로 받는다. `mounted` 는 줄이 그려졌는지다
 */
export function useWheelToHorizontal(ref: RefObject<HTMLElement | null>, mounted: boolean): void {
  useEffect(() => {
    const box = ref.current;
    if (!mounted || !box) return;
    const onWheel = (event: WheelEvent) => {
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      if (box.scrollWidth <= box.clientWidth) return;
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? WHEEL_LINE
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? box.clientWidth
            : 1;
      event.preventDefault();
      box.scrollLeft += event.deltaY * unit;
    };
    box.addEventListener('wheel', onWheel, { passive: false });
    return () => box.removeEventListener('wheel', onWheel);
  }, [ref, mounted]);
}

/** 긴 탭 줄에서도 전체 제목을 보고 선택할 수 있는 공통 목록 메뉴다. */
export function TabListMenu({
  label,
  items,
  active,
  select,
}: {
  label: string;
  items: readonly { id: string; title: string }[];
  active: string | null;
  select: (id: string) => void;
}) {
  if (items.length < 2) return null;
  return (
    <DropdownMenu
      trigger={
        <button type="button" aria-label={label} title={label} className={styles.menuTrigger}>
          <Icon name="chevronDown" />
        </button>
      }
      items={[
        {
          kind: 'radio',
          value: active ?? '',
          onChange: select,
          options: items.map(({ id, title }) => ({ value: id, label: title })),
          closeOnSelect: true,
        },
      ]}
    />
  );
}
