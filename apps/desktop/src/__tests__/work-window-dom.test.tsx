import { Popover } from '@mgit/ui';
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { focusedDocument } from '../app-windows';
import { isModalOpen } from '../global-keys';
import { mainWorkWindow, setFocusedWorkWindow } from '../work-context';

/** 별도 문서가 있는 작업 창을 흉내 낸다 */
function otherWindow() {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const other = frame.contentWindow;
  if (!other) throw new Error('missing window');
  setFocusedWorkWindow({ id: 'work-test', window: other });
  return other;
}

afterEach(() => {
  cleanup();
  setFocusedWorkWindow(mainWorkWindow);
  document.body.replaceChildren();
});

it('포커스 창의 대화상자만 단축키를 막는다', () => {
  const other = otherWindow();
  document.body.appendChild(document.createElement('dialog')).setAttribute('open', '');
  expect(focusedDocument()).toBe(other.document);
  expect(isModalOpen()).toBe(false);
  const dialog = other.document.createElement('dialog');
  dialog.setAttribute('open', '');
  other.document.body.append(dialog);
  expect(isModalOpen()).toBe(true);
});

it('팝오버는 기준 단추와 같은 창에 열린다', () => {
  const other = otherWindow();
  const button = other.document.createElement('button');
  other.document.body.append(button);
  render(
    <Popover open anchor={button} label="목록" onClose={() => {}}>
      내용
    </Popover>,
  );
  expect(other.document.querySelector('[role="dialog"]')?.textContent).toBe('내용');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
