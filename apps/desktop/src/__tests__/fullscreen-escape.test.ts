import { afterEach, describe, expect, it } from 'vitest';
import { installFullscreenEscapeGuard } from '../fullscreen-escape';

/** 안쪽 칸에서 키 이벤트를 보내고 기본 동작이 막혔는지 본다 */
function prevented(type: string, init: KeyboardEventInit, from: EventTarget): boolean {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  from.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('installFullscreenEscapeGuard', () => {
  let uninstall: (() => void) | null = null;

  /** 화면에 입력란 하나를 두고 막이를 건다 */
  function setup(): HTMLInputElement {
    const input = document.createElement('input');
    document.body.append(input);
    uninstall = installFullscreenEscapeGuard();
    return input;
  }

  afterEach(() => {
    uninstall?.();
    uninstall = null;
    document.body.replaceChildren();
  });

  it('Esc 의 keypress 기본 동작을 막는다 (수정키가 붙어도)', () => {
    const input = setup();
    expect(prevented('keypress', { key: 'Escape' }, input)).toBe(true);
    expect(prevented('keypress', { key: 'Escape', shiftKey: true }, input)).toBe(true);
    expect(prevented('keypress', { key: 'Escape', repeat: true }, document.body)).toBe(true);
  });

  it('keydown 은 그대로 둔다 (대화상자 닫기와 화면의 Esc 처리기 몫)', () => {
    const input = setup();
    expect(prevented('keydown', { key: 'Escape' }, input)).toBe(false);
  });

  it('다른 키의 keypress 는 막지 않는다 (글자 입력, Enter 로 제출)', () => {
    const input = setup();
    expect(prevented('keypress', { key: 'a' }, input)).toBe(false);
    expect(prevented('keypress', { key: 'Enter' }, input)).toBe(false);
  });

  it('안쪽에서 전파를 멈춰도 막는다', () => {
    const input = setup();
    input.addEventListener('keypress', (event) => event.stopImmediatePropagation());
    expect(prevented('keypress', { key: 'Escape' }, input)).toBe(true);
  });

  it('해제하면 더 막지 않는다', () => {
    const input = setup();
    uninstall?.();
    expect(prevented('keypress', { key: 'Escape' }, input)).toBe(false);
  });
});
