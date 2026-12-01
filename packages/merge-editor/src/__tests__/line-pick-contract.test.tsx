// 줄 고르기 창이 쓰는 편집기 계약: 블록 단추는 번호만 알리고, 적용은 손잡이가 지금 결과 칸에 하며 적용했는지 돌려준다
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import type { ConflictDoc } from '@mgit/ipc';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyCustom, createMergeState } from '../editor';
import { MergeEditor, type MergeEditorHandle } from '../MergeEditor';

const CONFLICT = { kind: 'conflict', labels: ['main', 'base', 'other'] } as const;
const DOC = {
  eol: 'lf',
  trailingNewline: true,
  blocks: [
    { kind: 'clean', lines: ['a'] },
    { ...CONFLICT, ours: ['O1'], base: ['B1'], theirs: ['T1'] },
    { kind: 'clean', lines: ['b'] },
    { ...CONFLICT, ours: ['O2'], base: [], theirs: ['T2'] },
  ],
} as unknown as ConflictDoc;
const LABELS = { ours: 'main', base: 'base', theirs: 'other' };

beforeAll(() => {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
afterEach(cleanup);

function open(over: Partial<React.ComponentProps<typeof MergeEditor>> = {}) {
  const handle = createRef<MergeEditorHandle>();
  const { container, unmount } = render(
    <MergeEditor
      path="a.txt"
      doc={DOC}
      labels={LABELS}
      onSave={async () => false}
      handle={handle}
      {...over}
    />,
  );
  const list = container.querySelectorAll<HTMLElement>('.cm-content');
  const view = EditorView.findFromDOM(list[list.length - 1] as HTMLElement);
  if (!view) throw new Error('편집기 없음');
  return { handle, view, unmount };
}

describe('줄 고르기 계약', () => {
  it('블록 단추는 그 블록의 번호만 알린다', () => {
    const onLinePick = vi.fn();
    const { view } = open({ onLinePick });
    const buttons = view.dom.querySelectorAll<HTMLElement>('.cm-mg-pick-btn[data-kind="linePick"]');
    fireEvent.click(buttons[1] as HTMLElement);
    expect(onLinePick.mock.calls).toEqual([[1]]);
  });

  it('적용하면 그 블록이 고른 줄이 되고 true, 되돌리기는 한 단계다', () => {
    const { handle, view } = open();
    const before = view.state.doc.toString();
    let applied: boolean | undefined;
    act(() => {
      applied = handle.current?.applyLines(0, ['x\r', 'y']);
    });
    expect(applied).toBe(true);
    expect(view.state.doc.toString().startsWith('a\nx\ny\nb\n')).toBe(true);
    expect(handle.current?.blockKinds()).toEqual([
      { index: 0, kind: 'custom' },
      { index: 1, kind: 'unresolved' },
    ]);
    act(() => {
      undo(view);
    });
    expect(view.state.doc.toString()).toBe(before);
    expect(handle.current?.blockKinds()[0]).toEqual({ index: 0, kind: 'unresolved' });
  });

  it('없는 블록이면 아무것도 바꾸지 않고 false', () => {
    const { handle, view } = open();
    const before = view.state.doc.toString();
    expect(handle.current?.applyLines(7, ['x'])).toBe(false);
    expect(view.state.doc.toString()).toBe(before);
  });

  it('블록을 추적하지 않는 편집(이어서)에서는 false 이고 블록이 없다', () => {
    const { handle, view } = open({ initialText: 'a\n손으로 고침\n' });
    expect(handle.current?.applyLines(0, ['x'])).toBe(false);
    expect(handle.current?.blockKinds()).toEqual([]);
    expect(view.state.doc.toString()).toBe('a\n손으로 고침\n');
  });

  it('편집기가 새로 열려도 손잡이는 지금 결과 칸에 적용한다', () => {
    const handle = createRef<MergeEditorHandle>();
    const ui = (doc: ConflictDoc) => (
      <MergeEditor
        path="a.txt"
        doc={doc}
        labels={LABELS}
        onSave={async () => false}
        handle={handle}
      />
    );
    const { container, rerender } = render(ui(DOC));
    rerender(ui({ ...DOC, blocks: [...DOC.blocks] }));
    act(() => {
      expect(handle.current?.applyLines(1, ['새 줄'])).toBe(true);
    });
    const list = container.querySelectorAll<HTMLElement>('.cm-content');
    const view = EditorView.findFromDOM(list[list.length - 1] as HTMLElement);
    expect(view?.state.doc.toString().endsWith('b\n새 줄')).toBe(true);
  });

  it('applyCustom 은 적용했는지 돌려준다', () => {
    const state = createMergeState({
      doc: DOC,
      labels: LABELS,
      pickLabels: { both: '', bothReversed: '', unresolved: '', linePick: '' },
    });
    const view = new EditorView({ state });
    expect(applyCustom(view, 5, ['x'])).toBe(false);
    expect(applyCustom(view, 0, [])).toBe(true);
    expect(applyCustom(new EditorView({ doc: '설정 없음' }), 0, ['x'])).toBe(false);
  });
});
