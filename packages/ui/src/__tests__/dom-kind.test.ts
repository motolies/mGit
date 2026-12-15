import { afterEach, describe, expect, it } from 'vitest';
import {
  isButton,
  isElement,
  isHTMLElement,
  isInput,
  isKeyboardEvent,
  isNode,
  isPointerEvent,
  isTextArea,
} from '../dom-kind';

afterEach(() => {
  document.body.replaceChildren();
});

/** 문서가 따로인 다른 창 (jsdom 의 iframe 은 생성자도 따로다 — 분리한 창과 같은 조건) */
function otherRealm(): Window & typeof globalThis {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const realm = frame.contentDocument?.defaultView;
  if (!realm) throw new Error('missing realm');
  expect(realm.Element).not.toBe(Element);
  return realm;
}

describe('다른 창의 노드', () => {
  it('요소·입력칸·textarea·button 을 그 창의 생성자로 가린다 (전역 생성자로는 아니라고 나온다)', () => {
    const realm = otherRealm();
    const doc = realm.document;
    const div = doc.createElement('div');
    const input = doc.createElement('input');
    const area = doc.createElement('textarea');
    const button = doc.createElement('button');

    expect([isNode(div), isElement(div), isHTMLElement(div)]).toEqual([true, true, true]);
    expect([div instanceof Node, div instanceof Element, div instanceof HTMLElement]).toEqual([
      false,
      false,
      false,
    ]);
    expect([isInput(input), input instanceof HTMLInputElement]).toEqual([true, false]);
    expect([isTextArea(area), area instanceof HTMLTextAreaElement]).toEqual([true, false]);
    expect([isButton(button), button instanceof HTMLButtonElement]).toEqual([true, false]);
    // 종류가 다르면 아니다
    expect([isInput(area), isTextArea(input), isButton(div), isInput(button)]).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it('텍스트 노드는 노드지만 요소가 아니고, SVG 요소는 요소지만 HTML 요소가 아니다', () => {
    const doc = otherRealm().document;
    const text = doc.createTextNode('글');
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    expect([isNode(text), isElement(text), text instanceof Node]).toEqual([true, false, false]);
    expect([isElement(svg), isHTMLElement(svg), svg instanceof Element]).toEqual([
      true,
      false,
      false,
    ]);
  });

  it('문서 노드는 자기 창으로 가린다', () => {
    const doc = otherRealm().document;
    expect([isNode(doc), isElement(doc), doc instanceof Node]).toEqual([true, false, false]);
  });
});

describe('다른 창의 이벤트', () => {
  it('view 가 있으면 그 창의 생성자로 가린다', () => {
    const realm = otherRealm();
    const key = new realm.KeyboardEvent('keydown', { view: realm });
    const pointer = new realm.PointerEvent('pointerdown', { view: realm });
    expect([isKeyboardEvent(key), key instanceof KeyboardEvent]).toEqual([true, false]);
    expect([isPointerEvent(pointer), pointer instanceof PointerEvent]).toEqual([true, false]);
    expect([isPointerEvent(key), isKeyboardEvent(pointer)]).toEqual([false, false]);
  });

  it('view 가 없으면 받은 요소(또는 창)가 속한 창의 생성자로 가린다', () => {
    const realm = otherRealm();
    const target = realm.document.createElement('div');
    realm.document.body.append(target);
    const seen: boolean[] = [];
    target.addEventListener('keydown', (event) => seen.push(isKeyboardEvent(event)));
    target.addEventListener('pointerdown', (event) => seen.push(isPointerEvent(event)));
    target.addEventListener('focus', (event) => seen.push(isKeyboardEvent(event)));
    realm.addEventListener('keyup', (event) => seen.push(isKeyboardEvent(event)));
    target.dispatchEvent(new realm.KeyboardEvent('keydown'));
    target.dispatchEvent(new realm.PointerEvent('pointerdown'));
    target.dispatchEvent(new realm.Event('focus'));
    realm.dispatchEvent(new realm.KeyboardEvent('keyup'));
    expect(seen).toEqual([true, true, false, true]);
  });
});

describe('이 창의 값과 노드가 아닌 값', () => {
  it('메인 문서의 노드·이벤트는 전역 생성자와 같은 답을 준다', () => {
    const input = document.createElement('input');
    const text = document.createTextNode('글');
    expect([isNode(input), isElement(input), isHTMLElement(input), isInput(input)]).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect([isTextArea(input), isButton(input)]).toEqual([false, false]);
    expect([isNode(text), isElement(text)]).toEqual([true, false]);
    expect([isNode(document), isElement(document)]).toEqual([true, false]);
    expect(isKeyboardEvent(new KeyboardEvent('keydown'))).toBe(true);
    expect(isPointerEvent(new PointerEvent('pointerdown'))).toBe(true);
    expect(isPointerEvent(new MouseEvent('mousedown'))).toBe(false);
  });

  it('창이 없는 문서의 노드는 이 창의 생성자로 가린다', () => {
    const detached = document.implementation.createHTMLDocument('');
    const div = detached.createElement('div');
    expect(detached.defaultView).toBeNull();
    expect(div instanceof HTMLElement).toBe(true);
    expect([isElement(div), isHTMLElement(div)]).toEqual([true, true]);
  });

  it('null·원시값·평범한 객체·노드를 흉내 낸 객체는 아니다', () => {
    const realm = otherRealm();
    const fakes: unknown[] = [
      null,
      undefined,
      1,
      'div',
      {},
      { nodeType: 1 },
      { nodeType: 1, ownerDocument: realm.document },
      { view: realm, key: 'a' },
      realm,
    ];
    for (const fake of fakes) {
      expect(
        [isNode, isElement, isHTMLElement, isInput, isTextArea, isButton].map((is) => is(fake)),
      ).toEqual([false, false, false, false, false, false]);
      expect([isKeyboardEvent(fake), isPointerEvent(fake)]).toEqual([false, false]);
    }
  });
});
