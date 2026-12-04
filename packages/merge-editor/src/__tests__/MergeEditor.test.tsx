import { EditorView } from '@codemirror/view';
import type { ConflictDoc } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { blocksOf } from '../editor';
import { MergeEditor, type MergeEditorHandle } from '../MergeEditor';

const DOC: ConflictDoc = {
  eol: 'lf',
  trailingNewline: true,
  blocks: [
    { kind: 'clean', lines: ['a'] },
    {
      kind: 'conflict',
      ours: ['O'],
      base: ['B'],
      theirs: ['T'],
      labels: ['main', 'base', 'other'],
    },
    { kind: 'clean', lines: ['z'] },
  ],
};
const LABELS = { ours: 'main', base: 'base', theirs: 'other' };

beforeAll(() => {
  // jsdom 에 없는 레이아웃 API. CodeMirror 측정이 부른다
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

afterEach(cleanup);

/** 결과 편집기 뷰 (DOM 순서상 마지막) */
function resultView(container: HTMLElement): EditorView {
  const list = container.querySelectorAll<HTMLElement>('.cm-content');
  const view = EditorView.findFromDOM(list[list.length - 1] as HTMLElement);
  if (!view) {
    throw new Error('편집기 없음');
  }
  return view;
}

/** 미해결 블록을 ours 로 고른다 */
function pickOurs(view: EditorView): void {
  const btn = view.dom.querySelector<HTMLElement>('.cm-mg-pick-btn[data-kind="ours"]');
  fireEvent.click(btn as HTMLElement);
}

const flush = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

describe('MergeEditor 저장', () => {
  it('저장이 실패해도 편집기를 다시 만들지 않고 편집 내용을 남긴다', async () => {
    const onSave = vi.fn(async () => false);
    const { container } = render(
      <MergeEditor path="a.txt" doc={DOC} labels={LABELS} onSave={onSave} />,
    );
    const before = resultView(container);
    act(() => pickOurs(before));
    const edited = before.state.doc.toString();
    expect(edited).toBe('a\nO\nz');
    fireEvent.click(screen.getByText(S.conflict.saveDirty));
    await flush();
    expect(onSave).toHaveBeenCalledTimes(1);
    const after = resultView(container);
    expect(after).toBe(before);
    expect(after.state.doc.toString()).toBe(edited);
    expect(screen.getByText(S.conflict.saveDirty)).toBeTruthy();
  });

  it('저장 중에도 편집기가 그대로다', async () => {
    let done: (ok: boolean) => void = () => {};
    const onSave = vi.fn(() => new Promise<boolean>((resolve) => (done = resolve)));
    const { container } = render(
      <MergeEditor path="a.txt" doc={DOC} labels={LABELS} onSave={onSave} />,
    );
    const before = resultView(container);
    act(() => pickOurs(before));
    fireEvent.click(screen.getByText(S.conflict.saveDirty));
    await flush();
    expect(resultView(container)).toBe(before);
    done(false);
    await flush();
    expect(resultView(container)).toBe(before);
  });

  it('마커가 남아 있으면 막되 "그래도 저장" 으로 넘길 수 있다', async () => {
    const onSave = vi.fn(async () => true);
    render(<MergeEditor path="a.txt" doc={DOC} labels={LABELS} onSave={onSave} />);
    fireEvent.click(screen.getByText(S.conflict.save));
    await flush();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(S.conflict.saveAnyway));
    await flush();
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]).toEqual([
      expect.stringContaining('<<<<<<<'),
      { allowConflictMarkers: true },
    ]);
  });
});

describe('MergeEditor 블록 버튼 줄', () => {
  it('고정 문구는 UI 문구 사전에서 넘긴 것이다 (편집기는 사전을 모른다)', () => {
    const { container } = render(
      <MergeEditor
        path="a.txt"
        doc={DOC}
        labels={LABELS}
        onSave={async () => false}
        onLinePick={() => {}}
      />,
    );
    const view = resultView(container);
    const text = (kind: string) =>
      view.dom.querySelector(`.cm-mg-pick-btn[data-kind="${kind}"]`)?.textContent;
    expect(text('bothOursFirst')).toBe(S.conflict.pickBoth);
    expect(text('bothTheirsFirst')).toBe(S.conflict.pickBothReversed);
    expect(text('linePick')).toBe(S.assist.linePick);
    act(() => pickOurs(view));
    expect(text('unresolved')).toBe(S.conflict.pickUndo);
  });
});

describe('MergeEditor 초안', () => {
  it('편집할 때마다 초안을 알리고, 초안으로 다시 열면 블록 상태까지 복원한다', async () => {
    const onDraftChange = vi.fn();
    const first = render(
      <MergeEditor
        path="a.txt"
        doc={DOC}
        labels={LABELS}
        onSave={async () => false}
        onDraftChange={onDraftChange}
      />,
    );
    act(() => pickOurs(resultView(first.container)));
    await flush();
    const draft = onDraftChange.mock.calls.at(-1)?.[0];
    expect(draft.text).toBe('a\nO\nz');
    expect(draft.ranges).toEqual([{ index: 0, from: 2, to: 3, kind: 'ours' }]);
    first.unmount();

    const second = render(
      <MergeEditor
        path="a.txt"
        doc={DOC}
        labels={LABELS}
        onSave={async () => false}
        initialDraft={draft}
      />,
    );
    const view = resultView(second.container);
    expect(view.state.doc.toString()).toBe('a\nO\nz');
    expect(blocksOf(view.state)).toEqual(draft.ranges);
    expect(screen.getByText(S.conflict.draftRestored)).toBeTruthy();
  });

  it('문서 객체가 새로 와도 진행 중인 초안을 잃지 않는다', async () => {
    const draft = { text: 'a\nMINE\nz', ranges: [] };
    const view = (doc: ConflictDoc) => (
      <MergeEditor
        path="a.txt"
        doc={doc}
        labels={LABELS}
        onSave={async () => false}
        initialDraft={draft}
      />
    );
    const { container, rerender } = render(view(DOC));
    rerender(view({ ...DOC }));
    await flush();
    expect(resultView(container).state.doc.toString()).toBe('a\nMINE\nz');
  });
});

describe('충돌 블록 사이 이동', () => {
  /** 충돌 블록 셋이 있는 문서 */
  const THREE: ConflictDoc = {
    eol: 'lf',
    trailingNewline: true,
    blocks: [1, 2, 3].flatMap((n) => [
      { kind: 'clean' as const, lines: [`c${n}`] },
      {
        kind: 'conflict' as const,
        ours: [`O${n}`],
        base: [`B${n}`],
        theirs: [`T${n}`],
        labels: ['main', 'base', 'other'],
      },
    ]),
  };

  /** 편집기를 열고 결과 뷰·명령 손잡이와, 커서가 있는 블록 번호(블록 시작이 아니면 null)를 준다 */
  function open(initialText?: string) {
    const handle = createRef<MergeEditorHandle>();
    const { container } = render(
      <MergeEditor
        path="a.txt"
        doc={THREE}
        labels={LABELS}
        initialText={initialText}
        onSave={async () => true}
        handle={handle}
        nextTitle="다음 (F7)"
      />,
    );
    const view = resultView(container);
    const at = () => {
      const { head } = view.state.selection.main;
      return blocksOf(view.state).find((b) => b.from === head)?.index ?? null;
    };
    /** 손잡이로 옮기고 도착한 블록 번호 */
    const move = (direction: 1 | -1) => {
      let moved = false;
      act(() => {
        moved = handle.current?.moveBlock(direction) ?? false;
      });
      return moved ? at() : null;
    };
    return { view, at, move };
  }

  it('차례로 옮기고 끝에서 반대쪽으로 돌며, 결과 칸에 포커스를 준다', () => {
    const { view, move } = open();
    expect([move(1), move(1), move(1), move(1)]).toEqual([0, 1, 2, 0]);
    expect([move(-1), move(-1)]).toEqual([2, 1]);
    expect(document.activeElement).toBe(view.contentDOM);
  });

  it('미해결 블록이 남아 있으면 해결한 블록은 건너뛴다', () => {
    const { view, move } = open();
    act(() => pickOurs(view));
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    expect([move(1), move(1), move(1)]).toEqual([1, 2, 1]);
    expect([move(-1), move(-1)]).toEqual([2, 1]);
  });

  it('도구 모음 단추도 같은 곳으로 옮기되 포커스는 옮기지 않고, 툴팁은 받은 것을 쓴다', () => {
    const { view, at } = open();
    act(() => pickOurs(view));
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    const next = screen.getByRole('button', { name: S.conflict.next });
    expect(next.title).toBe('다음 (F7)');
    act(() => next.focus());
    fireEvent.click(next);
    expect(at()).toBe(1);
    expect(document.activeElement).toBe(next);
  });

  it('F8 은 받지 않는다', () => {
    const { view, at } = open();
    fireEvent.keyDown(view.contentDOM, { key: 'F8', code: 'F8', keyCode: 119 });
    expect(at()).toBeNull();
  });

  it('남은 충돌 없이 마커만 남은 저장은 막되 커서를 옮기지 않는다', async () => {
    const { view } = open();
    act(() => fireEvent.click(screen.getByRole('button', { name: S.conflict.allOurs })));
    const end = view.state.doc.length;
    act(() =>
      view.dispatch({ changes: { from: end, insert: '\n>>>>>>> x' }, selection: { anchor: 0 } }),
    );
    fireEvent.click(screen.getByRole('button', { name: S.conflict.saveDirty }));
    await flush();
    expect(screen.getByRole('button', { name: S.conflict.saveAnyway })).toBeTruthy();
    expect(view.state.selection.main.head).toBe(0);
  });

  it('모두 풀었으면 모든 블록 사이를 옮긴다', () => {
    const { view, move } = open();
    act(() => fireEvent.click(screen.getByRole('button', { name: S.conflict.allOurs })));
    act(() => view.dispatch({ selection: { anchor: 0 } }));
    expect(screen.getByText(S.conflict.remaining(0))).toBeTruthy();
    expect([move(1), move(1), move(1)]).toEqual([0, 1, 2]);
  });

  it('이어서 편집(블록 추적 없음)은 남은 충돌 마커로 옮긴다', () => {
    const text =
      'a\n<<<<<<< main\nx\n=======\ny\n>>>>>>> other\nb\n<<<<<<< main\np\n=======\nq\n>>>>>>> o';
    const { view, move } = open(text);
    const line = () => view.state.doc.lineAt(view.state.selection.main.head).number;
    const lines = [1, 1, 1].map(() => {
      move(1);
      return line();
    });
    expect(lines).toEqual([2, 8, 2]);
  });

  it('옮길 곳이 없으면 아무것도 하지 않는다', () => {
    const { view, move } = open('다 풀었다');
    expect(move(1)).toBeNull();
    expect(document.activeElement).not.toBe(view.contentDOM);
  });
});

it('배율 변경은 모든 열을 재측정하고 편집 내용과 실행 취소 기록을 보존한다', () => {
  const onSave = vi.fn(async () => true);
  const { container, rerender } = render(
    <MergeEditor path="a.txt" doc={DOC} labels={LABELS} onSave={onSave} />,
  );
  const before = resultView(container);
  act(() => pickOurs(before));
  const state = before.state;
  const measure = vi.spyOn(before, 'requestMeasure');
  rerender(<MergeEditor path="a.txt" doc={DOC} labels={LABELS} onSave={onSave} fontSize={24} />);
  expect(resultView(container)).toBe(before);
  expect(before.state).toBe(state);
  expect(before.state.doc.toString()).toBe('a\nO\nz');
  expect(measure).toHaveBeenCalled();
  expect(
    (container.firstElementChild as HTMLElement).style.getPropertyValue('--merge-font-size'),
  ).toBe('24px');
});

describe('패널별 텍스트 선택', () => {
  /** 네 패널의 실제 CodeMirror 뷰를 표시 순서대로 찾는다. */
  function panes(container: HTMLElement) {
    return [...container.querySelectorAll<HTMLElement>('.cm-editor')].map(
      (element) => EditorView.findFromDOM(element) as EditorView,
    );
  }

  it('읽기 전용 패널도 포커스·전체 선택을 지원하고 다음 패널은 이전 범위만 접는다', () => {
    const onDraftChange = vi.fn();
    const { container } = render(
      <MergeEditor
        path="a.txt"
        doc={DOC}
        labels={LABELS}
        onSave={async () => true}
        onDraftChange={onDraftChange}
      />,
    );
    const views = panes(container);
    for (const [index, view] of views.entries()) {
      act(() => view.focus());
      // jsdom의 CodeMirror 플랫폼 판정은 Ctrl을 기본 수정키로 사용한다.
      fireEvent.keyDown(view.contentDOM, { key: 'a', code: 'KeyA', ctrlKey: true });
      expect(view.state.selection.main.from).toBe(0);
      expect(view.state.selection.main.to).toBe(view.state.doc.length);
      if (index < 3) expect(view.contentDOM.tabIndex).toBe(0);
      for (const other of views.slice(0, index))
        expect(other.state.selection.main.empty).toBe(true);
    }
    expect(onDraftChange).not.toHaveBeenCalled();
    expect(screen.queryByText(S.conflict.saveDirty)).toBeNull();
  });

  it('선택을 접어도 결과의 실행 취소·초안·스크롤 주도권을 바꾸지 않는다', () => {
    const onDraftChange = vi.fn();
    const { container } = render(
      <MergeEditor
        path="a.txt"
        doc={DOC}
        labels={LABELS}
        onSave={async () => true}
        onDraftChange={onDraftChange}
      />,
    );
    const [ours, , , result] = panes(container) as [EditorView, EditorView, EditorView, EditorView];
    act(() => {
      pickOurs(result);
      result.dispatch({ selection: { anchor: 0, head: result.state.doc.length } });
    });
    const count = onDraftChange.mock.calls.length;
    fireEvent.pointerDown(ours.contentDOM, { button: 0 });
    expect(result.state.selection.main.empty).toBe(true);
    expect(result.state.doc.toString()).toBe('a\nO\nz');
    expect(onDraftChange).toHaveBeenCalledTimes(count);
    // 옆 칸을 클릭한 뒤 결과 칸에서 난 보정 스크롤은 다른 칸을 끌고 가지 않는다.
    result.scrollDOM.scrollTop = 50;
    fireEvent.scroll(result.scrollDOM);
    expect(ours.scrollDOM.scrollTop).toBe(0);
    act(() => result.focus());
    fireEvent.keyDown(result.contentDOM, { key: 'z', code: 'KeyZ', ctrlKey: true });
    expect(result.state.doc.toString()).toContain('<<<<<<<');
  });

  it('base를 숨겼다가 표시해도 선택을 되살리지 않고 뷰와 결과 편집은 보존한다', () => {
    const { container } = render(
      <MergeEditor path="a.txt" doc={DOC} labels={LABELS} onSave={async () => true} />,
    );
    const [, base, , result] = panes(container) as [EditorView, EditorView, EditorView, EditorView];
    act(() => {
      pickOurs(result);
      base.focus();
      base.dispatch({ selection: { anchor: 0, head: base.state.doc.length } });
    });
    fireEvent.click(screen.getByRole('checkbox', { name: S.conflict.hideBase }));
    expect(base.state.selection.main.empty).toBe(true);
    expect(result.state.doc.toString()).toBe('a\nO\nz');
    fireEvent.click(screen.getByRole('checkbox', { name: S.conflict.hideBase }));
    expect(panes(container)[1]).toBe(base);
    expect(base.state.selection.main.empty).toBe(true);
  });
});
