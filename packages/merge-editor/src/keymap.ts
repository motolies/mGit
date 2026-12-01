import { defaultKeymap, deleteLine } from '@codemirror/commands';
import type { KeyBinding } from '@codemirror/view';

/**
 * 앱의 모든 글자 편집기(파일 편집기·찾기 창 미리보기·병합 결과)가 쓰는 CodeMirror 기본 키 묶음. 줄 지우기(⌘⇧K)는 뺀다 — 그
 * 키는 편집기가 처리하지 않고 앱 단축키(Push)로 넘어가며(받을지는 앱이 정한다), Push 를 다른 키로 재지정해도 줄을 지우지
 * 않는다. 앱이 이 패키지에 기대므로 여기에 둔다
 */
export const editorKeymap: readonly KeyBinding[] = defaultKeymap.filter(
  (binding) => binding.run !== deleteLine,
);
