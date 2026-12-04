import { describe, expect, it } from 'vitest';
import { intInRange, isIntInRange, readPref, writePref } from '../store/prefs';

describe('사용자 설정 읽기', () => {
  it('배열은 배열로 돌려주고, 모양이 다르면 기본값을 쓴다', () => {
    writePref('test.prefs.array', ['b.ts', 'a.ts']);
    expect(readPref<string[]>('test.prefs.array', [])).toEqual(['b.ts', 'a.ts']);
    writePref('test.prefs.array', { 0: 'x' });
    expect(readPref<string[]>('test.prefs.array', [])).toEqual([]);
  });

  it('객체는 기본값의 키를 유지하고 저장된 값으로 덮는다', () => {
    writePref('test.prefs.object', { b: 2 });
    expect(readPref('test.prefs.object', { a: 1, b: 0 })).toEqual({ a: 1, b: 2 });
  });
});

describe('정수 설정의 범위', () => {
  const range = { min: 8, max: 32, fallback: 12 };

  it('양 끝을 포함해 범위 안의 정수만 받는다 (소수·NaN·문자열·빈 값은 아니다)', () => {
    expect([8, 20, 32].map((value) => isIntInRange(value, range))).toEqual([true, true, true]);
    expect(
      [7, 33, 12.5, Number.NaN, '12', null, undefined].map((value) => isIntInRange(value, range)),
    ).toEqual([false, false, false, false, false, false, false]);
  });

  it('범위 안이면 그대로, 벗어나면 범위의 기본값으로 읽는다', () => {
    expect(intInRange(16, range)).toBe(16);
    expect(intInRange(40, range)).toBe(12);
    expect(intInRange('16', range)).toBe(12);
    expect(intInRange(undefined, range)).toBe(12);
  });
});
