import { useSyncExternalStore } from 'react';
import { type IntRange, intInRange, readPref, writePref } from './prefs';

export interface EditorPreferences {
  zoomPercent: number;
  /** 배율 100% 일 때의 글자 크기 (px). 저장값이 없던 예전 설정은 12 로 읽는다 */
  fontSize: number;
  currentBlame: boolean;
  allBlame: boolean;
  changeMarkers: boolean;
  printWidth: number;
  formatOnSave: boolean;
  /** 괄호·따옴표 자동 닫기. 저장값이 없던 예전 설정도 켜짐으로 읽는다 */
  autoCloseBrackets: boolean;
  /** 마지막 줄 아래로도 스크롤해 파일 끝을 화면 위쪽에 둘 수 있게 한다. 저장값이 없던 예전 설정도 켜짐으로 읽는다 */
  scrollPastEnd: boolean;
  markdownScrollSync: boolean;
  /** 넘친 편집기 탭을 여러 줄로 보일지. 끄면 한 줄이고 가로로 스크롤한다. 저장값이 없던 예전 설정도 켜짐으로 읽는다 */
  multiRowTabs: boolean;
  /** 전체 줄 수정 이력 칸의 너비 (px). 칸 경계를 끌어 바꾼다. 저장값이 없던 예전 설정은 220 으로 읽는다 */
  blameWidth: number;
}
/** 나중에 더해 저장값·입력에 없을 수 있는 항목 */
type LaterPreference =
  | 'zoomPercent'
  | 'fontSize'
  | 'autoCloseBrackets'
  | 'scrollPastEnd'
  | 'markdownScrollSync'
  | 'multiRowTabs'
  | 'blameWidth';
/** 설정 입력: 배율과 나중에 더한 선택 항목은 빠져도 된다(지금 값·기본값을 유지) */
export type EditorPreferencesInput = Omit<EditorPreferences, LaterPreference> &
  Partial<Pick<EditorPreferences, LaterPreference>>;
/** 포맷터 목표 줄 길이의 범위 */
export const PRINT_WIDTH: IntRange = { min: 40, max: 1000, fallback: 200 };
/** 편집기 글자 크기의 범위 (px) */
export const EDITOR_FONT_SIZE: IntRange = { min: 8, max: 32, fallback: 12 };
/** 전체 줄 수정 이력 칸 너비의 범위 (px) */
export const BLAME_WIDTH: IntRange = { min: 80, max: 800, fallback: 220 };
const defaults: EditorPreferences = {
  zoomPercent: 100,
  fontSize: EDITOR_FONT_SIZE.fallback,
  currentBlame: true,
  allBlame: false,
  changeMarkers: true,
  printWidth: PRINT_WIDTH.fallback,
  formatOnSave: false,
  autoCloseBrackets: true,
  scrollPastEnd: true,
  markdownScrollSync: true,
  multiRowTabs: true,
  blameWidth: BLAME_WIDTH.fallback,
};
export const ZOOM_STEPS: readonly number[] = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200];
let value = { ...defaults, ...readPref('mgit.editor.preferences', defaults) };
const listeners = new Set<() => void>();
/** 저장된 설정은 유효한 범위로 정규화한다. */
export function normalizeEditorPreferences(next: EditorPreferencesInput): EditorPreferences {
  return {
    zoomPercent: ZOOM_STEPS.includes(next.zoomPercent ?? 100) ? (next.zoomPercent ?? 100) : 100,
    fontSize: intInRange(next.fontSize, EDITOR_FONT_SIZE),
    currentBlame: next.currentBlame === true,
    allBlame: next.allBlame === true,
    changeMarkers: next.changeMarkers === true,
    formatOnSave: next.formatOnSave === true,
    autoCloseBrackets: next.autoCloseBrackets !== false,
    markdownScrollSync: next.markdownScrollSync !== false,
    scrollPastEnd: next.scrollPastEnd !== false,
    multiRowTabs: next.multiRowTabs !== false,
    printWidth: intInRange(next.printWidth, PRINT_WIDTH),
    blameWidth: intInRange(next.blameWidth, BLAME_WIDTH),
  };
}
value = normalizeEditorPreferences(value);
/** 설정 변경을 모든 열린 편집기에 전달한다. */
export function setEditorPreferences(next: EditorPreferencesInput): void {
  value = normalizeEditorPreferences({ ...value, ...next });
  writePref('mgit.editor.preferences', value);
  for (const listener of listeners) listener();
}
export const getEditorPreferences = () => value;
/** 전역 기본값을 구독하며 파일별 임시 선택은 편집기에서 유지한다. */
export function useEditorPreferences(): EditorPreferences {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, getEditorPreferences);
}

/** 전체 줄 수정 이력 칸의 너비를 저장한다. 범위 밖의 값은 가까운 끝으로 맞추고 소수는 반올림한다 */
export function setBlameWidth(width: number): void {
  const blameWidth = Math.round(Math.max(BLAME_WIDTH.min, Math.min(BLAME_WIDTH.max, width)));
  setEditorPreferences({ ...value, blameWidth });
}

/** 공통 배율을 한 단계 이동하거나 기본 크기로 복원한다. */
export function changeEditorZoom(direction: -1 | 0 | 1): void {
  const index = ZOOM_STEPS.indexOf(value.zoomPercent);
  const zoomPercent =
    direction === 0
      ? 100
      : (ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, index + direction))] ?? 100);
  setEditorPreferences({ ...value, zoomPercent });
}
