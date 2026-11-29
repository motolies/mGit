import type { EditorFile } from '../../../store/file-editor-store';
import { indentUnitFor } from './indentation';

/** 문서마다 들여쓰기 추정을 한 번만 한다. 원문 교체(generation)나 이름 변경(path) 뒤에만 다시 훑는다. */
const indentCache = new WeakMap<EditorFile, { generation: number; path: string; unit: string }>();

/** 공유 문서의 들여쓰기 단위. 입력 중에는 바꾸지 않아 Tab 의 동작이 타이핑 도중 달라지지 않는다. */
export function documentIndent(doc: EditorFile): string {
  const cached = indentCache.get(doc);
  if (cached && cached.generation === doc.generation && cached.path === doc.path)
    return cached.unit;
  const unit = indentUnitFor(doc.path, doc.state.doc.toString());
  indentCache.set(doc, { generation: doc.generation, path: doc.path, unit });
  return unit;
}
