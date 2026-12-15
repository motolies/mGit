// ⌘⇧F 의 출발점: 어디에서 눌렀는지에 따라 찾을 범위와 검색어를 정한다. 트리 같은 화면이 자기 요소에 출발점을 걸어 두면, 명령을
// 실행할 때 대상 요소의 조상에서 찾는다 (`command-registry` 와 같은 방식 — 숨은 탭의 것은 쓰지 않는다).

import { EditorView } from '@codemirror/view';
import type { SessionId } from '@mgit/ipc';
import { isInput, isTextArea } from '@mgit/ui';
import { commandTarget } from '../../command-registry';
import { type FindStart, useFindWindow } from './find-store';

const origins = new WeakMap<Element, () => FindStart>();

/** 화면의 출발점을 건다. 해제 함수를 준다 */
export function registerFindOrigin(element: Element, origin: () => FindStart): () => void {
  origins.set(element, origin);
  return () => {
    if (origins.get(element) === origin) origins.delete(element);
  };
}

/** 대상에서 고른 한 줄 글자. 여러 줄·빈 선택이면 undefined (지금 검색어를 지킨다) */
function selectedText(target: HTMLElement | null): string | undefined {
  let text = '';
  if (isInput(target) || isTextArea(target)) {
    // 비밀번호 칸의 글자는 가져오지 않는다
    if (isInput(target) && target.type === 'password') return undefined;
    text = target.value.slice(target.selectionStart ?? 0, target.selectionEnd ?? 0);
  } else {
    const dom = target?.closest<HTMLElement>('.cm-editor');
    const view = dom ? EditorView.findFromDOM(dom) : null;
    if (view) {
      const { from, to } = view.state.selection.main;
      text = view.state.sliceDoc(from, to);
    } else {
      // 선택은 대상이 그려진 창의 것을 본다 (분리한 창)
      const selection = target?.ownerDocument.getSelection();
      if (selection && target && selection.anchorNode && target.contains(selection.anchorNode))
        text = selection.toString();
    }
  }
  return text.trim() === '' || /[\r\n]/.test(text) ? undefined : text;
}

/** 대상의 조상에 걸린 출발점 */
export function findOrigin(target: HTMLElement | null): FindStart | null {
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el.closest('[inert], [hidden]')) continue;
    const origin = origins.get(el);
    if (origin) return origin();
  }
  return null;
}

/** 찾기 창을 연다. 트리에서 열면 고른 폴더가 범위가 되고, 편집기·입력칸에서 열면 고른 글자가 검색어가 된다 */
export function openFind(session: SessionId, start?: FindStart): void {
  const target = commandTarget();
  // 찾기 창 안에서 다시 누르면 검색칸으로만 돌아간다
  const inside = target?.closest('[data-find-window]') != null;
  const origin = start ?? (inside ? {} : findOrigin(target));
  const text = inside || origin ? undefined : selectedText(target);
  useFindWindow.getState().show(session, {
    ...origin,
    ...(text === undefined ? {} : { text }),
  });
}
