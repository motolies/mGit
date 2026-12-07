import type { SessionId } from '@mgit/ipc';
import { create } from 'zustand';
import { type EditorFile, fileEditors } from './file-editor-store';
import { fileSessionSpace } from './file-sessions';

export interface FileCloseTarget {
  session: SessionId;
  path?: string;
}

type CloseChoice = 'retry' | 'discard' | 'cancel';

interface FileCloseState {
  pending: { manual?: boolean; paths: string[]; resolve: (choice: CloseChoice) => void } | null;
  choose: (choice: CloseChoice) => void;
}

/** 파일 저장 실패의 닫기 확인을 앱 수명 동안 유지한다. */
export const useFileCloseStore = create<FileCloseState>((set, get) => ({
  pending: null,
  choose(choice) {
    const pending = get().pending;
    set({ pending: null });
    pending?.resolve(choice);
  },
}));

/** 파일 전용 세션의 내부 키는 닫기 대화상자에 실제 경로로 표시한다. */
function closePath(doc: EditorFile): string {
  for (const source of doc.sources?.values() ?? []) {
    const absolute = fileSessionSpace(source.session)?.toAbs(source.path);
    if (absolute) return absolute;
  }
  return doc.sources?.values().next().value?.path ?? doc.path;
}

let closing = false;

/** 닫을 범위의 저장을 완료하고, 실패하면 재시도·폐기·취소를 기다린다. */
export async function guardFileEditorClose(targets?: readonly FileCloseTarget[]): Promise<boolean> {
  if (closing) return false;
  closing = true;
  const scopes = targets ?? [{ session: undefined, path: undefined }];
  try {
    let explicit = false;
    for (;;) {
      let saved = true;
      for (const scope of scopes) {
        if (
          !(await (explicit
            ? fileEditors.flush(scope.session, scope.path, true)
            : fileEditors.flush(scope.session, scope.path)))
        )
          saved = false;
      }
      if (saved) {
        if (scopes.some((scope) => fileEditors.hasDirty(scope.session, scope.path))) continue;
        return true;
      }
      const paths = [
        ...new Set(
          scopes.flatMap((scope) =>
            fileEditors
              .documents(scope.session, scope.path)
              .filter((doc) => doc.dirty)
              .map(closePath),
          ),
        ),
      ];
      const manual = scopes.some((scope) =>
        fileEditors
          .documents(scope.session, scope.path)
          .some(
            (doc) =>
              doc.dirty &&
              doc.saveMode === 'manual' &&
              doc.status !== 'error' &&
              doc.status !== 'conflict',
          ),
      );
      const choice = await new Promise<CloseChoice>((resolve) => {
        useFileCloseStore.setState({ pending: { paths, resolve, manual } });
      });
      explicit = choice === 'retry';
      if (choice === 'cancel') return false;
      if (choice === 'discard') {
        for (const scope of scopes) await fileEditors.discard(scope.session, scope.path);
        return true;
      }
    }
  } finally {
    closing = false;
  }
}
