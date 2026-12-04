import { settingsStorage } from '@mgit/storage';
/** 사용자 설정 (localStorage). private 모드·차단 환경에서는 조용히 기본값을 쓴다 */
export function readPref<T>(key: string, fallback: T): T {
  try {
    const raw = settingsStorage.getItem(key);
    if (raw === null) {
      return fallback;
    }
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== typeof fallback) {
      return fallback;
    }
    // 배열은 그대로 돌려준다 (아래 객체 합치기를 거치면 `{0: …}` 객체가 된다). 모양이 다르면 기본값
    if (Array.isArray(fallback)) {
      return (Array.isArray(parsed) ? parsed : fallback) as T;
    }
    // 객체는 기본값의 키를 유지하고 저장된 값으로 덮는다 (새 필드가 생겨도 안전)
    if (typeof fallback === 'object' && fallback !== null && typeof parsed === 'object') {
      return { ...fallback, ...(parsed as object) } as T;
    }
    return parsed as T;
  } catch {
    return fallback;
  }
}

/** 설정 저장. 실패는 무시한다 */
export function writePref(key: string, value: unknown): void {
  try {
    settingsStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 무시
  }
}

/** 정수 설정의 허용 범위와 벗어났을 때 쓸 값. 저장값 검사·대화상자 검사·입력 칸의 min·max 가 같은 값을 쓴다 */
export interface IntRange {
  min: number;
  max: number;
  fallback: number;
}

/** 범위 안의 정수인지. 문자열·소수·NaN 은 아니다 */
export function isIntInRange(value: unknown, range: IntRange): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max
  );
}

/** 범위 안의 정수면 그대로, 아니면 범위의 기본값 */
export function intInRange(value: unknown, range: IntRange): number {
  return isIntInRange(value, range) ? value : range.fallback;
}

/** 설정을 지운다 (사라진 루트의 기록 등). 실패는 무시한다 */
export function removePref(key: string): void {
  try {
    settingsStorage.removeItem(key);
  } catch {
    // 무시
  }
}
