import { useSyncExternalStore } from 'react';
import { type IntRange, intInRange, readPref, writePref } from './prefs';

const KEY = 'mgit.terminal.fontSize';
/** 터미널 글자 크기의 범위 (px) */
export const TERMINAL_FONT_SIZE: IntRange = { min: 8, max: 32, fallback: 12 };
let fontSize = intInRange(readPref(KEY, TERMINAL_FONT_SIZE.fallback), TERMINAL_FONT_SIZE);
const listeners = new Set<() => void>();

/** 터미널 글자 크기를 읽는다. */
export function getTerminalFontSize(): number {
  return fontSize;
}

/** 열린 터미널에 변경을 전달하고 재시작 후에도 기억한다. 범위를 벗어난 값은 기본값으로 바꾼다. */
export function setTerminalFontSize(next: number): void {
  const normalized = intInRange(next, TERMINAL_FONT_SIZE);
  if (normalized === fontSize) return;
  fontSize = normalized;
  writePref(KEY, fontSize);
  for (const listener of listeners) listener();
}

/** 구독 함수를 안정적으로 유지해 설정과 무관한 렌더에서 구독을 다시 만들지 않는다. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 터미널 글자 크기가 바뀔 때만 화면을 다시 그린다. 편집기 설정과 따로 두어 편집기 배율(⌘+/-)은 터미널에 닿지 않는다. */
export function useTerminalFontSize(): number {
  return useSyncExternalStore(subscribe, getTerminalFontSize);
}
