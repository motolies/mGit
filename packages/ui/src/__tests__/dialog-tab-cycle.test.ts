import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDialogTabCycle } from '../dialog-tab-cycle';

let uninstall = () => {};

beforeEach(() => {
  uninstall = installDialogTabCycle();
});

afterEach(() => {
  uninstall();
  document.body.replaceChildren();
});

/** 화면을 그린다 */
function show(html: string): void {
  document.body.innerHTML = html;
}

/** id 로 찾는다 */
function at(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`#${id}`);
  }
  return el;
}

/** 지금 포커스에서 Tab 을 누르고, 앱이 처리했으면 true 를 준다 (아니면 브라우저 몫) */
function tab(init: KeyboardEventInit = {}): boolean {
  const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true, ...init });
  (document.activeElement ?? document.body).dispatchEvent(e);
  return e.defaultPrevented;
}

const PUSH = `
  <button id="outside">밖</button>
  <dialog id="dialog" open tabindex="-1">
    <input id="check" type="checkbox">
    <select id="remote"></select>
    <button id="cancel">취소</button>
    <button id="ok">push</button>
  </dialog>`;

describe('대화상자의 Tab 순환', () => {
  it('마지막 요소의 Tab 은 첫 요소로, 첫 요소의 ⇧Tab 은 마지막 요소로 간다', () => {
    show(PUSH);
    at('ok').focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(at('check'));
    expect(tab({ shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(at('ok'));
  });

  it('다른 창의 문서에도 걸 수 있고 그 문서의 대화상자만 본다', () => {
    show(PUSH);
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const doc = frame.contentDocument;
    if (!doc) throw new Error('no document');
    const off = installDialogTabCycle(doc);
    doc.body.innerHTML = '<dialog open><button id="a">a</button><button id="b">b</button></dialog>';
    const [a, b] = [...doc.querySelectorAll('button')];
    b?.focus();
    const e = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    b?.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(doc.activeElement).toBe(a);
    off();
    b?.focus();
    const after = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    b?.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it('가운데의 Tab 은 브라우저에 맡긴다', () => {
    show(PUSH);
    at('remote').focus();
    expect(tab()).toBe(false);
    expect(tab({ shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(at('remote'));
  });

  it('문서로 빠진 포커스는 창 안으로 돌아온다', () => {
    show(PUSH);
    expect(document.activeElement).toBe(document.body);
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(at('check'));
    at('check').blur();
    expect(tab({ shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(at('ok'));
  });

  it('창 자신이 포커스를 쥐었으면 ⇧Tab 은 마지막 요소로 가고 Tab 은 브라우저에 맡긴다', () => {
    show(PUSH);
    at('dialog').focus();
    expect(tab()).toBe(false);
    expect(tab({ shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(at('ok'));
  });

  it('꺼진 것·움직이는 tabindex 의 나머지 항목·숨은 것·inert 는 끝으로 보지 않는다', () => {
    show(`<dialog open>
      <button id="off" disabled>꺼짐</button>
      <button id="roving" tabindex="-1">막대의 다른 항목</button>
      <button id="first">처음</button>
      <button id="last">끝</button>
      <fieldset disabled><input id="inner"></fieldset>
      <div hidden><button id="hidden">숨음</button></div>
      <div inert><button id="inert">막힘</button></div>
    </dialog>`);
    at('last').focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(at('first'));
    expect(tab({ shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(at('last'));
  });

  it('라디오 묶음은 골라진 칸이 정지다', () => {
    show(`<dialog open>
      <input id="a" type="radio" name="g"><input id="b" type="radio" name="g" checked>
      <button id="ok">확인</button>
    </dialog>`);
    at('ok').focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(at('b'));
    expect(tab({ shiftKey: true })).toBe(true);
    expect(document.activeElement).toBe(at('ok'));
  });

  it('한글 조합 중이거나 수정키가 붙은 Tab, 이미 처리된 Tab 은 건드리지 않는다', () => {
    show(PUSH);
    at('ok').focus();
    expect(tab({ isComposing: true })).toBe(false);
    expect(tab({ ctrlKey: true })).toBe(false);
    expect(tab({ altKey: true })).toBe(false);
    expect(tab({ metaKey: true })).toBe(false);
    const handled = vi.fn((e: Event) => e.preventDefault());
    at('ok').addEventListener('keydown', handled);
    tab();
    expect(handled).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(at('ok'));
  });

  it('겹친 창에서는 포커스가 든 안쪽 창에서 돈다', () => {
    show(`<dialog open><button id="outer">바깥</button>
      <dialog open><button id="in1">1</button><button id="in2">2</button></dialog>
    </dialog>`);
    at('in2').focus();
    expect(tab()).toBe(true);
    expect(document.activeElement).toBe(at('in1'));
  });

  it('창 밖의 포커스와 닫힌 창은 건드리지 않는다', () => {
    show(PUSH);
    at('outside').focus();
    expect(tab()).toBe(false);
    show('<dialog><button id="closed">닫힘</button></dialog>');
    expect(tab()).toBe(false);
  });

  it('조작 요소가 없는 창에서는 아무것도 하지 않는다', () => {
    show('<dialog open><p>내용</p></dialog>');
    expect(tab()).toBe(false);
  });
});
