import { EditorView } from '@codemirror/view';
import { createNullClient, type FsEditableFile } from '@mgit/ipc';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';
import { FileEditor } from '../features/workspace/FileEditor';
import { getEditorPreferences, setEditorPreferences } from '../store/editor-preferences';
import { type EditorFile, fileEditors } from '../store/file-editor-store';

/**
 * 실제 파일 편집기를 여는 테스트 도우미를 만든다. 테스트마다 새 세션을 쓰고 끝나면 문서·설정을 되돌린다.
 * `firstSession` 은 테스트 파일마다 겹치지 않는 세션 번호의 시작이다
 */
export function setupEditorHarness(firstSession: number) {
  const original = getEditorPreferences();
  let session = firstSession;
  let opened: EditorFile | null = null;
  beforeEach(() => {
    session++;
    setEditorPreferences({ ...original, autoCloseBrackets: true });
  });
  afterEach(async () => {
    cleanup();
    if (opened) fileEditors.lockMutation([opened], false);
    opened = null;
    await fileEditors.discard(session);
    fileEditors.releaseSession(session);
    setEditorPreferences(original);
  });

  /** 주어진 내용의 공유 문서를 열어 실제 파일 편집기로 그리고 그 CodeMirror 화면을 돌려준다. */
  async function openEditor(path: string, text: string) {
    const client = {
      ...createNullClient(),
      fsSaveFile: vi.fn(async () => ({ kind: 'saved' as const, revision: '2' })),
      fsReadEditableFile: async (): Promise<FsEditableFile> => ({
        kind: 'text',
        text,
        size: text.length,
        bom: false,
        lineEnding: 'lf',
        fileKey: `assist-${session}-${path}`,
        revision: '1',
      }),
    };
    const doc = (await fileEditors.open(client, session, path)) as EditorFile;
    opened = doc;
    render(<FileEditor doc={doc} source={{ client, session, path }} />);
    const root = screen.getByTestId('file-editor').querySelector('.cm-editor') as HTMLElement;
    const view = EditorView.findFromDOM(root);
    if (!view) throw new Error('Missing editor view');
    return { doc, view, content: view.contentDOM };
  }

  return { openEditor };
}

/** CodeMirror 가 DOM 입력을 읽었을 때와 같은 경로로 글자를 넣는다(입력 처리기 → 없으면 기본 삽입). */
export function type(view: EditorView, text: string): boolean {
  const { from, to } = view.state.selection.main;
  const insert = () =>
    view.state.update({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length },
      userEvent: 'input.type',
    });
  const handled = view.state
    .facet(EditorView.inputHandler)
    .some((handler) => handler(view, from, to, text, insert));
  if (!handled) view.dispatch(insert());
  return handled;
}
