// 편집기 화면을 다시 만들 때 보던 자리 지키기: 바뀐 문서에서 같은 글의 위치, 트랜잭션 없이 상태 바꾸기, 숨은 편집기
import { EditorState, Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  focusKeepingScroll,
  mapPosition,
  replaceState,
  restoreScroll,
} from '../features/workspace/editor/keep-scroll';

const heightOf = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight');
let view: EditorView | null = null;

/** 높이가 `height` 인 편집기 */
function editor(height: number, text: string) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Object.defineProperty(Element.prototype, 'clientHeight', {
    configurable: true,
    get: () => height,
  });
  const dispatched = vi.fn();
  view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc: text }),
    dispatchTransactions: dispatched,
  });
  return { view, dispatched };
}

afterEach(() => {
  view?.destroy();
  view = null;
  if (heightOf) Object.defineProperty(Element.prototype, 'clientHeight', heightOf);
});

describe('바뀐 문서에서 같은 글의 위치', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `line ${i}`);
  const before = Text.of(lines);
  /** 그 글이 있는 줄의 시작 */
  const startOf = (doc: Text, text: string) => {
    for (let n = 1; n <= doc.lines; n++) if (doc.line(n).text === text) return doc.line(n).from;
    return -1;
  };
  const pos = startOf(before, 'line 20');

  it('뒤가 바뀌었으면 그대로다', () => {
    const after = Text.of([...lines.slice(0, 30), 'new', ...lines.slice(30)]);
    expect(mapPosition(before, after, pos)).toBe(pos);
    expect(mapPosition(before, before, pos)).toBe(pos);
  });

  it('앞에 줄이 늘거나 줄면 같은 글을 따라간다', () => {
    const added = Text.of(['new 1', 'new 2', ...lines]);
    expect(mapPosition(before, added, pos)).toBe(startOf(added, 'line 20'));
    const removed = Text.of(lines.slice(5));
    expect(mapPosition(before, removed, pos)).toBe(startOf(removed, 'line 20'));
  });

  it('앞뒤가 모두 바뀌었으면 같은 줄 번호로 보고, 문서가 짧아졌으면 마지막 줄이다', () => {
    const both = Text.of(['new', ...lines, 'tail']);
    expect(mapPosition(before, both, pos)).toBe(both.line(21).from);
    expect(mapPosition(before, Text.of(['x', 'y']), pos)).toBe(2);
    expect(mapPosition(before, Text.empty, pos)).toBe(0);
  });

  it('맨 위를 보고 있으면 앞에 줄이 늘어도 맨 위다', () => {
    expect(mapPosition(before, Text.of(['new', ...lines]), 0)).toBe(0);
  });
});

describe('상태 바꾸기', () => {
  it('트랜잭션을 보내지 않고 받은 상태 객체를 그대로 보인다 (공유 문서가 옛 상태가 되지 않게)', () => {
    const { view, dispatched } = editor(600, 'a\nb\nc');
    const next = EditorState.create({ doc: 'x\na\nb\nc' });
    expect(replaceState(view, next)).toBe(true);
    expect(view.state).toBe(next);
    expect(dispatched).not.toHaveBeenCalled();
  });

  it('숨은 편집기는 상태만 바꾸고, 스크롤은 되돌리지 못했다고 알린다', () => {
    const { view } = editor(0, 'a\nb');
    const next = EditorState.create({ doc: 'c' });
    expect(replaceState(view, next)).toBe(false);
    expect(view.state).toBe(next);
    view.scrollDOM.scrollTop = 0;
    expect(restoreScroll(view, { top: 300, left: 20 })).toBe(false);
    expect(view.scrollDOM.scrollTop).toBe(0);
  });

  it('보이는 편집기의 스크롤을 정한다', () => {
    const { view } = editor(600, 'a\nb');
    expect(restoreScroll(view, { top: 300, left: 20 })).toBe(true);
    expect([view.scrollDOM.scrollTop, view.scrollDOM.scrollLeft]).toEqual([300, 20]);
  });
});

describe('누를 때 포커스 주기', () => {
  it('포커스를 주다가 브라우저가 옮긴 스크롤을 되돌린다', () => {
    const { view } = editor(200, 'a\nb\nc');
    view.scrollDOM.scrollTop = 120;
    const focus = vi.spyOn(view.contentDOM, 'focus').mockImplementation(() => {
      view.scrollDOM.scrollTop = 0;
    });
    focusKeepingScroll(view);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(view.scrollDOM.scrollTop).toBe(120);
  });
  it('이미 포커스가 있으면 건드리지 않는다', () => {
    const { view } = editor(200, 'a');
    view.focus();
    const focus = vi.spyOn(view.contentDOM, 'focus');
    focusKeepingScroll(view);
    expect(focus).not.toHaveBeenCalled();
  });
});
