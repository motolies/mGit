import type { EditorView } from '@codemirror/view';
import { replaceState } from './keep-scroll';

/**
 * 코드 글꼴이 바뀐 뒤 글자 폭·커서·선택 표시를 새 글꼴로 다시 잰다. 보이지 않는 편집기는 재지 못하므로 아무것도 하지 않고
 * false 를 돌려준다.
 *
 * CodeMirror 는 줄 높이가 그대로면 글자 폭만 바뀐 것을 알아채지 못해, 같은 상태로 화면을 다시 만든다 (문서·실행 취소·접기·찾기
 * 조건은 상태에 있어 그대로다)
 */
export function refreshFontMetrics(view: EditorView): boolean {
  return view.scrollDOM.clientHeight > 0 && replaceState(view, view.state);
}
