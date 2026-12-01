// 비교 화면의 변경을 공유 편집 문서에 넣고 되돌린다. 로컬 글자를 바꾸는 곳이라 조회한 글자와 지금 글자가 같을 때만 넣고, 저장·
// 밖에서 바뀐 파일의 보호는 편집기의 자동 저장(revision 검사)에 맡긴다.
import { isolateHistory, undo } from '@codemirror/commands';
import type { EditorState } from '@codemirror/state';
import type { DiffDocument, LineSelection } from '@mgit/ipc';
import { type EditorFile, editorText, fileEditors } from '../../store/file-editor-store';
import { copyChange } from './copy-to-local';

/** 넣음 · 조회 뒤 로컬이 바뀜 · 지금 고칠 수 없음 · 바꿀 것이 없음 */
export type CopyResult = 'applied' | 'stale' | 'blocked' | 'same';

/** 지금 고치면 안 되는 문서인지 (파일 작업 중, 글자 조합 중, 저장 충돌·오류) */
function isBlocked(doc: EditorFile): boolean {
  return (
    !!doc.mutationLocked || doc.composing || doc.status === 'conflict' || doc.status === 'error'
  );
}

/** 공유 문서에 넣는다. 잠긴 문서는 조용히 거절하므로 글자가 바뀌었는지로 판단한다 (화면이 설정만 다시 구성할 수 있다) */
function put(doc: EditorFile, state: EditorState): boolean {
  fileEditors.update(doc, state);
  return doc.state.doc.eq(state.doc);
}

/** 변경 단위 하나를 로컬 문서에 넣는다. 앞뒤 편집과 섞이지 않는 실행 취소 한 단계다 */
export function applyCopy(
  doc: EditorFile,
  document: DiffDocument,
  selection: LineSelection,
): CopyResult {
  if (isBlocked(doc)) return 'blocked';
  const { content } = document.new;
  if (content == null || doc.state.doc.toString() !== editorText(content)) return 'stale';
  const changes = copyChange(document, selection);
  if (!changes) return 'same';
  const { state } = doc.state.update({
    changes,
    annotations: isolateHistory.of('full'),
    userEvent: 'input.copyToLocal',
  });
  return put(doc, state) ? 'applied' : 'blocked';
}

/**
 * 넣은 뒤 다른 편집이 없어 되돌릴 수 있는지. `sequence` 는 넣은 직후의 문서 차례다. 놓은 문서(별칭이 없음)는 저장할 곳이 없어
 * 되돌리지 않는다
 */
export function canUndoCopy(doc: EditorFile, sequence: number): boolean {
  return doc.sequence === sequence && doc.sources.size > 0 && !isBlocked(doc);
}

/** 넣은 것을 되돌린다 (그 실행 취소 단계 하나) */
export function undoCopy(doc: EditorFile, sequence: number): boolean {
  if (!canUndoCopy(doc, sequence)) return false;
  const before = doc.state.doc;
  undo({ state: doc.state, dispatch: (tr) => fileEditors.update(doc, tr.state) });
  return !doc.state.doc.eq(before);
}
