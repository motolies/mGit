import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { settingsStorage } from '@mgit/storage';
import { fireEvent } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HANGUL_GUARD_DIAG_KEY, hangulGuard } from '../features/workspace/editor/hangul-guard';

let view: EditorView | null = null;

beforeAll(() => {
  // jsdom 에는 글자 측정 API 가 없다 (CodeMirror 가 DOM 변경 뒤 잰다)
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

/** 지킴이만 붙인 편집기를 만든다 */
function editor(text: string): EditorView {
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: text, extensions: [hangulGuard()] }),
  });
  return view;
}

/** 조합 방식의 음절 입력: 음절을 넣고 그 음절을 선택한 채로 둔다 (영상에서 본 상태) */
function compose(target: EditorView, at: number, syllable: string) {
  target.dispatch({
    changes: { from: at, insert: syllable },
    selection: EditorSelection.range(at, at + syllable.length),
    userEvent: 'input.type.compose',
  });
}

/** 선택된 한 글자를 다른 글로 바꾸는 입력 (CodeMirror 가 DOM 에서 읽어 만드는 변경과 같다) */
function replaceSelected(target: EditorView, text: string) {
  const { from, to } = target.state.selection.main;
  target.dispatch({ changes: { from, to, insert: text }, userEvent: 'input.type' });
}

afterEach(() => {
  view?.destroy();
  view = null;
  settingsStorage.removeItem(HANGUL_GUARD_DIAG_KEY);
});

describe('한글 음절 지킴이', () => {
  it('방금 넣은 음절이 선택된 채 마침표가 음절을 대신하면 음절을 남기고 뒤에 넣는다', () => {
    const target = editor('있');
    compose(target, 1, '어');
    replaceSelected(target, '.');
    expect(target.state.doc.toString()).toBe('있어.');
    expect(target.state.selection.main).toMatchObject({ from: 3, to: 3 });
  });

  it('브라우저가 DOM 에서 음절을 마침표로 바꿔 버려도 화면과 문서에 음절이 남는다', async () => {
    const target = editor('있');
    target.focus();
    compose(target, 1, '어');
    const line = target.contentDOM.querySelector('.cm-line') as HTMLElement;
    const node = line.firstChild as Text;
    expect(node.nodeValue).toBe('있어');
    // 선택된 음절을 마침표가 대신한 DOM (WebKit 이 한 일)
    node.nodeValue = '있.';
    document.getSelection()?.collapse(node, 2);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(target.state.doc.toString()).toBe('있어.');
    expect(line.textContent).toBe('있어.');
    expect(target.state.selection.main.head).toBe(3);
  });

  it('그 일이 생기면 직전 이벤트 순서를 설정 저장소에 남긴다', () => {
    const target = editor('있');
    fireEvent.keyDown(target.contentDOM, { key: 'ㅓ', keyCode: 229 });
    compose(target, 1, '어');
    fireEvent.keyDown(target.contentDOM, { key: '.', keyCode: 190 });
    replaceSelected(target, '.');
    const stored = JSON.parse(settingsStorage.getItem(HANGUL_GUARD_DIAG_KEY) ?? '[]');
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ typed: '.', tail: '있어.' });
    expect(stored[0].events.map((e: { key: string }) => e.key)).toEqual(['ㅓ', '.']);
  });

  it('쉼표·물음표·공백도 같다', () => {
    for (const mark of [',', '?', ' ']) {
      const target = editor('있');
      compose(target, 1, '어');
      replaceSelected(target, mark);
      expect(target.state.doc.toString()).toBe(`있어${mark}`);
      target.destroy();
    }
    view = null;
  });

  it('한글로 바꾸는 입력(다음 자모)과 한자 변환은 그대로 둔다', () => {
    const target = editor('있');
    compose(target, 1, '어');
    replaceSelected(target, '없');
    expect(target.state.doc.toString()).toBe('있없');
    target.dispatch({ selection: EditorSelection.range(1, 2) });
    replaceSelected(target, '無');
    expect(target.state.doc.toString()).toBe('있無');
  });

  it('이동 키로 직접 고른 선택은 건드리지 않는다', () => {
    const target = editor('있');
    compose(target, 1, '어');
    fireEvent.keyDown(target.contentDOM, { key: 'ArrowLeft', keyCode: 37, shiftKey: true });
    target.dispatch({ selection: EditorSelection.range(1, 2) });
    replaceSelected(target, '.');
    expect(target.state.doc.toString()).toBe('있.');
  });

  it('선택이 음절과 다르거나 음절 뒤에 다른 편집이 있었으면 건드리지 않는다', () => {
    const target = editor('가있');
    compose(target, 2, '어');
    target.dispatch({ selection: EditorSelection.range(1, 3) });
    replaceSelected(target, '.');
    expect(target.state.doc.toString()).toBe('가.');
    const other = editor('있');
    compose(other, 1, '어');
    other.dispatch({ changes: { from: 0, insert: 'x' }, userEvent: 'input.paste' });
    other.dispatch({ selection: EditorSelection.range(2, 3) });
    replaceSelected(other, '.');
    expect(other.state.doc.toString()).toBe('x있.');
    target.destroy();
  });
});
