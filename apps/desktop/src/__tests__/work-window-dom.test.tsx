import type { ChangedFile } from '@mgit/ipc';
import { Popover } from '@mgit/ui';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { focusedDocument } from '../app-windows';
import { ChangedFilesTree } from '../features/detail/ChangedFilesTree';
import { isModalOpen } from '../global-keys';
import { useAppStore } from '../store';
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

it('분리한 창에 그린 변경 파일 트리도 클릭은 미리보기, 더블클릭은 열기다', () => {
  const other = otherWindow();
  const realm = other.document.defaultView;
  if (!realm) throw new Error('missing realm');
  // 창이 따로라 그 창의 요소는 메인 창의 생성자로 만든 것이 아니다 (분리 창과 같은 조건)
  expect(realm.Element).not.toBe(Element);
  // 가상 스크롤이 보이는 높이를 알도록 그 창의 프로토타입에 준다 (jsdom 은 배치를 계산하지 않는다)
  Object.defineProperty(realm.HTMLElement.prototype, 'clientHeight', { get: () => 600 });
  Object.defineProperty(realm.HTMLElement.prototype, 'clientWidth', { get: () => 300 });
  const host = other.document.createElement('div');
  other.document.body.append(host);
  const files: ChangedFile[] = ['one.ts', 'two.ts'].map((path) => ({
    path,
    oldPath: null,
    change: { kind: 'modified' },
  }));
  const onPreview = vi.fn();
  const onOpen = vi.fn();
  render(
    createPortal(
      <ChangedFilesTree
        files={files}
        root={{ name: 'api' }}
        onPreview={onPreview}
        onOpen={onOpen}
        menu={() => []}
      />,
      host,
    ),
  );
  const row = [...host.querySelectorAll('[role="treeitem"]')].find((el) =>
    [...el.querySelectorAll('span')].some((span) => span.textContent === 'two.ts'),
  );
  if (!row) throw new Error('missing row');
  expect(row instanceof Element).toBe(false);
  fireEvent.click(row);
  expect(onPreview).toHaveBeenCalledWith(files[1]);
  fireEvent.doubleClick(row);
  expect(onOpen).toHaveBeenCalledWith(files[1]);
});

it('분리 창을 보고 있으면 OS 알림을 중복해서 보내지 않는다', () => {
  const other = otherWindow();
  const notify = vi.spyOn(useAppStore.getState().client, 'notify').mockResolvedValue(undefined);
  const focus = vi.spyOn(other.document, 'hasFocus').mockReturnValue(true);
  Object.defineProperty(other.document, 'hidden', { value: false });
  const notice = { os: true, kind: 'info' as const, title: 'test' };
  try {
    useAppStore.getState().notice(notice);
    expect(notify).not.toHaveBeenCalled();
    focus.mockReturnValue(false);
    useAppStore.getState().notice(notice);
    expect(notify).toHaveBeenCalledOnce();
  } finally {
    notify.mockRestore();
    focus.mockRestore();
    useAppStore.setState({ toasts: [] });
  }
});
