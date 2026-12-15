import { Annotation, Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { isPointerEvent } from '@mgit/ui';

/** 패널 전환의 선택 해제는 편집·탐색과 구분해 스크롤을 이끌지 않는다. */
export const clearPanelSelection = Annotation.define<boolean>();

/** 문서·실행 취소 이력을 바꾸지 않고 모든 선택 범위를 커서 하나로 접는다. */
export function collapseSelection(view: EditorView): void {
  if (view.state.selection.ranges.every((range) => range.empty)) return;
  view.dispatch({
    selection: { anchor: view.state.selection.main.head },
    annotations: [clearPanelSelection.of(true), Transaction.addToHistory.of(false)],
  });
}

/** 각 CodeMirror가 드래그를 계산하고, 새 패널 입력 시 나머지 선택만 해제한다. */
export function linkSelections(views: readonly EditorView[]): () => void {
  const off = new AbortController();
  for (const view of views) {
    const activate = (event: Event) => {
      if (isPointerEvent(event) && event.button > 0) return;
      for (const other of views) {
        if (other !== view) collapseSelection(other);
      }
    };
    view.dom.addEventListener('pointerdown', activate, { capture: true, signal: off.signal });
    view.dom.addEventListener('focusin', activate, { signal: off.signal });
  }
  return () => off.abort();
}
