// 줄 고르기의 결과·기준 미리보기: 줄마다 출처와 원본 줄 번호, 최소 변경으로 보던 자리 유지, 읽기 전용이지만 키보드로 스크롤
import { EditorView } from '@codemirror/view';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type PreviewLine, ResultPreview } from '../ResultPreview';

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
afterEach(cleanup);

const line = (text: string, no: number, source?: PreviewLine['source']): PreviewLine => ({
  text,
  no,
  source,
});
const LINES = [line('o1', 5, 'ours'), line('same', 6, 'common'), line('t1', 9, 'theirs')];

function open(lines: readonly PreviewLine[], over: object = {}) {
  const ui = (next: readonly PreviewLine[], more: object = {}) => (
    <ResultPreview lines={next} path="a.txt" label="결과" {...over} {...more} />
  );
  const { container, rerender, unmount } = render(ui(lines));
  const view = () => {
    const found = EditorView.findFromDOM(container.querySelector('.cm-editor') as HTMLElement);
    if (!found) throw new Error('편집기 없음');
    return found;
  };
  return {
    container,
    view,
    show: (next: readonly PreviewLine[], more?: object) => rerender(ui(next, more)),
    unmount,
  };
}
/** 거터에 보이는 글자 (줄마다 `출처 번호`) */
const gutter = (container: HTMLElement) =>
  [...container.querySelectorAll('.cm-mg-source')].map((el) =>
    [...el.children].map((part) => part.textContent).join(' '),
  );

describe('ResultPreview', () => {
  it('줄과 출처(← → =)·원본 줄 번호를 보인다', () => {
    const { container, view } = open(LINES);
    expect(view().state.doc.toString()).toBe('o1\nsame\nt1');
    expect(gutter(container)).toEqual(['← 5', '= 6', '→ 9']);
    // 출처는 글자로도 구분한다
    expect(container.querySelector('.cm-mg-from-ours')).not.toBeNull();
    expect(container.querySelector('.cm-mg-from-theirs')).not.toBeNull();
  });

  it('출처가 없으면(기준) 번호만 보인다', () => {
    const { container } = open([line('b1', 3), line('b2', 4)]);
    expect(gutter(container)).toEqual([' 3', ' 4']);
    expect(container.querySelector('[class*="cm-mg-from-"]')).toBeNull();
  });

  it('줄이 없으면 빈 글자이고 번호도 없다', () => {
    const { container, view } = open([]);
    expect(view().state.doc.toString()).toBe('');
    expect(gutter(container)).toEqual([]);
  });

  it('읽기 전용이고, 포커스를 받아 키보드로 스크롤할 수 있다', () => {
    const { view } = open(LINES);
    expect(view().state.readOnly).toBe(true);
    const content = view().contentDOM;
    expect(content.getAttribute('contenteditable')).toBe('false');
    expect(content.tabIndex).toBe(0);
    expect(content.getAttribute('aria-label')).toBe('결과');
    expect(content.getAttribute('aria-readonly')).toBe('true');
  });

  it('줄이 바뀌면 같은 화면에서 바뀐 곳만 바꾼다 (보던 자리·고른 글자가 남는다)', () => {
    const { container, view, show } = open(LINES);
    const before = view();
    before.scrollDOM.scrollTop = 120;
    // 마지막 줄을 골라 둔다
    before.dispatch({ selection: { anchor: 8, head: 10 } });
    show([
      line('o1', 5, 'ours'),
      line('o2', 6, 'ours'),
      line('same', 7, 'common'),
      line('t1', 9, 'theirs'),
    ]);
    expect(view()).toBe(before);
    expect(before.scrollDOM.scrollTop).toBe(120);
    expect(before.state.doc.toString()).toBe('o1\no2\nsame\nt1');
    const { from, to } = before.state.selection.main;
    expect(before.state.sliceDoc(from, to)).toBe('t1');
    expect(gutter(container)).toEqual(['← 5', '← 6', '= 7', '→ 9']);
  });

  it('글자가 그대로고 출처만 바뀌어도 거터가 따라온다', () => {
    const { container, show } = open([line('x', 1, 'ours')]);
    show([line('x', 2, 'theirs')]);
    expect(gutter(container)).toEqual(['→ 2']);
  });

  it('줄바꿈·탭 폭·글자 크기를 바꿔도 화면을 새로 만들지 않는다', () => {
    const { container, view, show } = open(LINES);
    const before = view();
    const wrapping = () => before.contentDOM.classList.contains('cm-lineWrapping');
    expect(wrapping()).toBe(false);
    show(LINES, { wrap: true, tabWidth: 8, fontSize: 18 });
    expect(view()).toBe(before);
    expect(wrapping()).toBe(true);
    expect(before.state.tabSize).toBe(8);
    expect(
      (container.firstElementChild as HTMLElement).style.getPropertyValue('--merge-font-size'),
    ).toBe('18px');
  });

  it('언어는 나중에 붙고, 그 전에 사라져도 탈이 없다', async () => {
    const { container, unmount } = open([line('const a = 1;', 1, 'ours')], { path: 'a.ts' });
    await waitFor(() => expect(container.querySelector('[class*="tok-"]')).not.toBeNull());
    unmount();
    open([line('const a = 1;', 1, 'ours')], { path: 'b.py' }).unmount();
  });
});
