import { formatShortcut } from '@mgit/ui';
import { defaultShortcut } from '../command-keymap';
import { useAppStore } from '../store';

/**
 * 화면의 툴팁·메뉴도 실행과 같은 유효 키를 사용한다: 사용자 재지정, 없으면 전수 표의 기본 키 (R1 — 화면에 키 사본을 두지
 * 않는다). 재지정의 null 은 명시적 해제다
 */
export function useCommandShortcut(id: string): string | undefined {
  const override = useAppStore((s) => s.shortcutOverrides[id]);
  return override === undefined ? defaultShortcut(id) : (override ?? undefined);
}

/** 동작 이름에 실제 단축키가 있을 때만 덧붙인다. */
export function useCommandTitle(id: string, title: string): string {
  const key = useCommandShortcut(id);
  return key ? `${title} (${formatShortcut(key)})` : title;
}
