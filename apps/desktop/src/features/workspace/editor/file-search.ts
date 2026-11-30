import { search } from '@codemirror/search';
import { EditorView } from '@codemirror/view';

/** 파일 안 찾기. 다음·이전·바꾸기로 옮겨 간 항목은 세로 가운데에 보인다 (기본값은 화면 끝에 붙는다) */
export const fileSearch = search({
  top: true,
  scrollToMatch: (range) => EditorView.scrollIntoView(range, { y: 'center' }),
});
