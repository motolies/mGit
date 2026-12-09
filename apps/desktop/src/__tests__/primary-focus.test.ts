import { afterEach, expect, it, vi } from 'vitest';
import { focusIn, focusTargetIn } from '../actions';

afterEach(() => {
  document.body.replaceChildren();
});

it('영역 진입은 툴바보다 본문을 우선하고 숨은 본문과 비활성 폴백을 건너뛴다', () => {
  const panel = document.createElement('section');
  panel.innerHTML =
    '<div role="tabpanel"><button tabindex="0">tools</button><div data-primary-focus tabindex="0">body</div><div hidden><div class="cm-content" tabindex="0">hidden editor</div></div></div>';
  document.body.append(panel);
  const body = panel.querySelector<HTMLElement>('[data-primary-focus]');
  if (!body) throw new Error('Missing test body');
  expect(focusTargetIn(panel)).toBe(body);
  body.hidden = true;
  const button = panel.querySelector('button');
  if (!button) throw new Error('Missing test button');
  expect(focusTargetIn(panel)).toBe(button);
  button.disabled = true;
  expect(focusTargetIn(panel)).toBe(panel);
});

it('편집기 본문에 포커스를 줄 때는 스크롤을 막고 다른 대상은 그대로 둔다', () => {
  const panel = document.createElement('section');
  panel.innerHTML =
    '<div role="tabpanel"><div class="cm-content" contenteditable="true" tabindex="0">editor</div></div>';
  document.body.append(panel);
  const content = panel.querySelector<HTMLElement>('.cm-content');
  if (!content) throw new Error('Missing test editor');
  const editorFocus = vi.spyOn(content, 'focus');
  focusIn(panel);
  expect(editorFocus).toHaveBeenCalledWith({ preventScroll: true });

  panel.innerHTML = '<div role="tabpanel"><div data-primary-focus tabindex="0">tree</div></div>';
  const tree = panel.querySelector<HTMLElement>('[data-primary-focus]');
  if (!tree) throw new Error('Missing test tree');
  const treeFocus = vi.spyOn(tree, 'focus');
  focusIn(panel);
  expect(treeFocus).toHaveBeenCalledWith({ preventScroll: false });
});
