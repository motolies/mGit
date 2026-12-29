import { undo } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { loadLanguage } from '@mgit/diff-view';
import { act, fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fileEditors } from '../store/file-editor-store';
import { setupEditorHarness, type } from './editor-harness';

const { openEditor } = setupEditorHarness(9900);

const ENTER = { key: 'Enter', keyCode: 13 };
const SHIFT_ENTER = { ...ENTER, shiftKey: true };
const BACKSPACE = { key: 'Backspace', keyCode: 8 };
const TAB = { key: 'Tab', keyCode: 9 };
const SHIFT_TAB = { ...TAB, shiftKey: true };

/** 커서 자리를 `|` 로 적은 글에서 글과 커서 위치들을 나눈다. */
function parse(marked: string): { text: string; cursors: number[] } {
  const parts = marked.split('|');
  const cursors: number[] = [];
  let at = 0;
  for (const part of parts.slice(0, -1)) {
    at += part.length;
    cursors.push(at);
  }
  return { text: parts.join(''), cursors };
}

/** 편집기의 글에 커서 자리를 `|` 로 끼워 돌려준다. */
function marked(view: EditorView): string {
  const text = view.state.doc.toString();
  const heads = view.state.selection.ranges.map((r) => r.head).sort((a, b) => b - a);
  return heads.reduce((out, head) => `${out.slice(0, head)}|${out.slice(head)}`, text);
}

/** `|` 로 커서를 적은 글을 그 파일로 열고 언어가 붙기를 기다린다. */
async function open(source: string, path = 'a.md') {
  const { text, cursors } = parse(source);
  const editor = await openEditor(path, text);
  await act(async () => {
    await loadLanguage(path);
  });
  act(() =>
    editor.view.dispatch({
      selection: EditorSelection.create(cursors.map((at) => EditorSelection.cursor(at))),
    }),
  );
  editor.content.focus();
  return editor;
}

/** 글을 열어 키를 차례로 누른 결과를 `|` 표기로 돌려준다. */
async function press(source: string, ...keys: object[]): Promise<string> {
  const { view, content } = await open(source);
  for (const key of keys) fireEvent.keyDown(content, key);
  return marked(view);
}

describe('Markdown 목록·인용 이어쓰기', () => {
  it.each([
    ['불릿 -', '- a|', '- a\n- |'],
    ['불릿 *', '* a|', '* a\n* |'],
    ['불릿 +', '+ a|', '+ a\n+ |'],
    ['번호 목록은 뒤 항목 번호를 다시 매긴다', '1. a|\n2. b', '1. a\n2. |\n3. b'],
    ['체크박스는 빈 칸으로 잇는다', '- [x] a|', '- [x] a\n- [ ] |'],
    ['인용', '> a|', '> a\n> |'],
    ['중첩 목록', '- a\n  - b|', '- a\n  - b\n  - |'],
    ['항목 가운데에서 누르면 뒤 글이 새 항목이 된다', '- a|b', '- a\n- |b'],
  ])('%s', async (_name, source, expected) => {
    expect(await press(source, ENTER)).toBe(expected);
  });

  it.each([
    '1. a\n   설명\n   상세|\n2. b\n3. c',
    '1. a\n2. b\n   • 설명|\n3. c',
    '1. a\n   설명|\n\n2. b\n\n3. c',
    '1. a\n   1. b\n      설명|\n   2. c\n2. d',
    '> 8) a\n>    설명|\n> 9) b\n> 10) c',
    '1. a\n   설명|\n2. b\n   상세|\n3. c',
  ])('설명 줄에서는 들여쓰기와 인용만 이어간다 (%s)', async (source) => {
    const expected = source.replace(/^([ >]*)(.*)\|/gm, '$1$2\n$1|');
    expect(await press(source, ENTER)).toBe(expected);
  });

  it.each([
    ['1. a\n   설명|\n2. b|\n3. c', '1. a\n   설명\n   |\n2. b\n3. |\n4. c'],
    ['8. a|\n9. b\n10. c', '8. a\n9. |\n10. b\n11. c'],
    ['1. a\n2. |\n3. c', '1. a\n|\n2. c'],
    ['1. a\n   - b|\n2. c', '1. a\n   - b\n   - |\n2. c'],
    ['1. a\n   - b\n   - |\n2. c', '1. a\n   - b\n2. |\n3. c'],
  ])('항목이 바뀐 목록에서만 번호를 조정한다 (%s)', async (source, expected) => {
    expect(await press(source, ENTER)).toBe(expected);
  });

  it('여러 커서에서 추가한 번호를 순서대로 매기고 한 번에 되돌린다', async () => {
    const source = '1. a|\n2. b|\n3. c';
    const { view, content } = await open(source);
    fireEvent.keyDown(content, ENTER);
    expect(marked(view)).toBe('1. a\n2. |\n3. b\n4. |\n5. c');
    act(() => void undo(view));
    expect(marked(view)).toBe(source);
  });

  it('설명을 여러 줄 이어 써도 뒤 번호를 유지한다', async () => {
    const { view, content } = await open('1. a\n   설명|\n2. b\n3. c');
    fireEvent.keyDown(content, ENTER);
    act(() => void type(view, '추가'));
    fireEvent.keyDown(content, ENTER);
    expect(marked(view)).toBe('1. a\n   설명\n   추가\n   |\n2. b\n3. c');
  });

  it.each([
    ['항목 사이가 떨어진 불릿 목록', '- a\n\n- b|', '- a\n\n- b\n- |'],
    ['항목 사이가 떨어진 번호 목록', '1. a\n\n2. b|', '1. a\n\n2. b\n3. |'],
    ['떨어진 목록의 가운데 항목', '- a\n\n- b|\n\n- c', '- a\n\n- b\n- |\n\n- c'],
    ['인용 안의 떨어진 목록', '> - a\n>\n> - b|', '> - a\n>\n> - b\n> - |'],
    ['떨어진 목록 안의 중첩 목록', '- a\n\n- b\n  - c|', '- a\n\n- b\n  - c\n  - |'],
  ])('%s에서도 빈 줄 없이 바로 아랫줄에 잇는다', async (_name, source, expected) => {
    expect(await press(source, ENTER)).toBe(expected);
  });

  it.each([
    ['첫 항목', '- |', '|'],
    ['둘째 항목', '- a\n- |', '- a\n|'],
    ['셋째 항목', '- a\n- b\n- |', '- a\n- b\n|'],
    ['번호 목록', '1. a\n2. |', '1. a\n|'],
    ['체크박스', '- [ ] a\n- [ ] |', '- [ ] a\n|'],
    ['중첩 항목은 한 단계 내어쓴다', '- a\n  - |', '- a\n- |'],
  ])('빈 항목(%s)에서 Enter 는 목록을 끝낸다', async (_name, source, expected) => {
    expect(await press(source, ENTER)).toBe(expected);
  });

  it('연달아 입력해도 매번 바로 아랫줄에 불릿이 생긴다', async () => {
    const { view, content } = await open('|');
    for (const word of ['- a', 'b', 'c']) {
      for (const char of word) act(() => void type(view, char));
      fireEvent.keyDown(content, ENTER);
    }
    expect(marked(view)).toBe('- a\n- b\n- c\n- |');
    fireEvent.keyDown(content, ENTER);
    expect(marked(view)).toBe('- a\n- b\n- c\n|');
  });

  it('커서가 여럿이면 줄마다 잇는다', async () => {
    expect(await press('- a|\n\n- b|', ENTER)).toBe('- a\n- |\n\n- b\n- |');
  });

  it('코드 펜스 안에서는 마커를 붙이지 않는다', async () => {
    expect(await press('```\n- a|\n```', ENTER)).toBe('```\n- a\n|\n```');
  });

  it('Shift-Enter 는 마커 없이 줄만 바꾼다', async () => {
    expect(await press('- a|', SHIFT_ENTER)).toBe('- a\n|');
  });

  it('구조 변경 잠금(읽기 전용) 중에는 Enter·Backspace 가 글을 바꾸지 않는다', async () => {
    const { view, content, doc } = await open('- a\n- |');
    act(() => fileEditors.lockMutation([doc], true));
    fireEvent.keyDown(content, ENTER);
    fireEvent.keyDown(content, BACKSPACE);
    expect(marked(view)).toBe('- a\n- |');
  });

  it('Backspace 는 마커를 공백으로 바꾸고, 한 번 더 누르면 지운다', async () => {
    const { view, content } = await open('- a\n- |');
    fireEvent.keyDown(content, BACKSPACE);
    expect(marked(view)).toBe('- a\n  |');
    fireEvent.keyDown(content, BACKSPACE);
    expect(marked(view)).toBe('- a\n|');
  });

  it('Tab·Shift-Tab 은 목록 줄을 들여쓰고 내어쓴다', async () => {
    const { view, content } = await open('- a\n- b|');
    fireEvent.keyDown(content, TAB);
    expect(marked(view)).toBe('- a\n  - b|');
    fireEvent.keyDown(content, SHIFT_TAB);
    expect(marked(view)).toBe('- a\n- b|');
  });
});

describe('Markdown 백틱 닫기', () => {
  it('백틱을 쌍으로 닫고, 닫는 백틱은 덮어쓴다', async () => {
    const { view } = await open('|');
    act(() => void type(view, '`'));
    expect(marked(view)).toBe('`|`');
    act(() => void type(view, 'a'));
    act(() => void type(view, '`'));
    expect(marked(view)).toBe('`a`|');
  });

  it('백틱 세 번은 코드 펜스 여는 줄이 된다', async () => {
    const { view } = await open('|');
    for (let i = 0; i < 3; i++) act(() => void type(view, '`'));
    expect(marked(view)).toBe('```|');
  });
});
