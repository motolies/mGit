import { defaultKeymap, redo, undo } from '@codemirror/commands';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { ConflictDoc } from '@mgit/ipc';
import { beforeAll, describe, expect, it } from 'vitest';
import { blocksOf, createMergeState, languageFor, pickSpec, remainingCount } from '../editor';
import { editorKeymap } from '../keymap';

const DOC: ConflictDoc = {
  eol: 'lf',
  trailingNewline: true,
  blocks: [
    { kind: 'clean', lines: ['a'] },
    {
      kind: 'conflict',
      ours: ['O'],
      base: ['B'],
      theirs: ['T1', 'T2'],
      labels: ['main', 'base', 'other'],
    },
    { kind: 'clean', lines: ['c'] },
    { kind: 'conflict', ours: [], base: [], theirs: ['X'], labels: ['main', 'base', 'other'] },
  ],
};
const LABELS = { ours: 'main', base: 'base', theirs: 'other' };
const CFG = {
  doc: DOC,
  labels: LABELS,
  pickLabels: {
    both: 'both',
    bothReversed: 'both reversed',
    unresolved: 'undo',
    linePick: 'lines',
  },
};

/** 상태에 트랜잭션을 적용한 새 상태 */
function apply(state: EditorState, spec: TransactionSpec): EditorState {
  return state.update(spec).state;
}

/** undo/redo 를 뷰 없이 돌린다 */
function run(state: EditorState, cmd: typeof undo): EditorState {
  let next = state;
  cmd({ state, dispatch: (tr) => (next = tr.state) });
  return next;
}

describe('merge editor state', () => {
  it('블록 선택이 텍스트와 범위를 바꾸고, undo 한 번에 되돌아간다 (PoC-3)', () => {
    let state = createMergeState(CFG);
    expect(remainingCount(state)).toBe(2);
    const spec = pickSpec(state, DOC, 0, 'theirs');
    expect(spec).not.toBeNull();
    state = apply(state, spec ?? {});
    expect(state.doc.toString()).toBe(
      'a\nT1\nT2\nc\n<<<<<<< main\n||||||| base\n=======\nX\n>>>>>>> other',
    );
    expect(remainingCount(state)).toBe(1);
    const b0 = blocksOf(state).find((b) => b.index === 0);
    expect(b0 && state.doc.sliceString(b0.from, b0.to)).toBe('T1\nT2');

    state = run(state, undo);
    expect(remainingCount(state)).toBe(2);
    expect(state.doc.toString().startsWith('a\n<<<<<<< main\nO\n')).toBe(true);
    state = run(state, redo);
    expect(remainingCount(state)).toBe(1);
    expect(blocksOf(state).find((b) => b.index === 0)?.kind).toBe('theirs');
  });

  it('빈 쪽을 고르면 줄바꿈까지 정리되고, 다시 채우면 복원된다', () => {
    let state = createMergeState(CFG);
    state = apply(state, pickSpec(state, DOC, 1, 'ours') ?? {});
    expect(state.doc.toString()).toBe(
      'a\n<<<<<<< main\nO\n||||||| base\nB\n=======\nT1\nT2\n>>>>>>> other\nc',
    );
    const b1 = blocksOf(state).find((b) => b.index === 1);
    expect(b1).toMatchObject({ kind: 'ours', from: state.doc.length, to: state.doc.length });
    state = apply(state, pickSpec(state, DOC, 1, 'theirs') ?? {});
    expect(state.doc.toString().endsWith('c\nX')).toBe(true);
    expect(blocksOf(state).find((b) => b.index === 1)?.kind).toBe('theirs');
  });

  it('블록 앞에 글을 넣어도 범위가 따라오고, 블록 안을 고치면 custom 이 된다', () => {
    let state = createMergeState(CFG);
    state = apply(state, pickSpec(state, DOC, 0, 'ours') ?? {});
    const before = blocksOf(state).find((b) => b.index === 0);
    expect(before && state.doc.sliceString(before.from, before.to)).toBe('O');
    state = apply(state, { changes: { from: 0, insert: 'NEW\n' } });
    const after = blocksOf(state).find((b) => b.index === 0);
    expect(after && state.doc.sliceString(after.from, after.to)).toBe('O');
    expect(after?.kind).toBe('ours');
    state = apply(state, { changes: { from: after?.from ?? 0, insert: 'edited ' } });
    const edited = blocksOf(state).find((b) => b.index === 0);
    expect(edited?.kind).toBe('custom');
    expect(edited && state.doc.sliceString(edited.from, edited.to)).toBe('edited O');
    expect(remainingCount(state)).toBe(1);
  });

  it('두 블록에 걸친 선택을 지워도 예외 없이 적용되고 두 블록 모두 직접 편집이 된다', () => {
    let state = createMergeState(CFG);
    const text = state.doc.toString();
    const from = text.indexOf('O');
    const to = text.lastIndexOf('X');
    state = apply(state, { changes: { from, to, insert: 'MINE' } });
    expect(state.doc.toString()).toContain('MINE');
    expect(blocksOf(state).map((b) => b.kind)).toEqual(['custom', 'custom']);
  });

  it('문서 전체를 바꿔도 예외가 나지 않는다', () => {
    let state = createMergeState(CFG);
    state = apply(state, { changes: { from: 0, to: state.doc.length, insert: 'all new' } });
    expect(state.doc.toString()).toBe('all new');
  });

  it('이어서 편집 모드는 블록 추적 없이 텍스트만 든다', () => {
    const state = createMergeState(CFG, 'hand\nedited');
    expect(state.doc.toString()).toBe('hand\nedited');
    expect(blocksOf(state)).toEqual([]);
  });
});

describe('편집기 기본 키 묶음', () => {
  /** 줄 지우기는 글자 자리를 재는데 jsdom 에는 그것이 없다. 채우지 않으면 예외로 끝나 지우지 못한 것이 통과로 보인다 */
  beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  });

  /** 편집기에서 누른 키. 편집기가 처리했으면 기본 동작이 막혀 있다 */
  const press = (view: EditorView, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    view.contentDOM.dispatchEvent(event);
    return event.defaultPrevented;
  };
  /** ⌘⇧K. jsdom 은 macOS 가 아니므로 CodeMirror 의 Mod 는 Ctrl 이다 */
  const pushKey = { key: 'K', code: 'KeyK', keyCode: 75, ctrlKey: true, shiftKey: true };

  it.each([
    ['local.env', '# '],
    ['config/app.local.ENV', '# '],
    ['.env', '# '],
    ['dir/.env.local', '# '],
    ['.env.production', '# '],
    ['.env.js', '# '],
    ['file.properties', '# '],
    ['test.sql', '-- '],
    ['test.js', '// '],
    ['Main.java', '// '],
    ['test.xml', '<!-- '],
  ])('%s 에서 현재 줄과 여러 줄의 주석을 토글한다', async (path, prefix) => {
    const extension = await languageFor(path);
    const key = { key: '/', code: 'Slash', keyCode: 191, ctrlKey: true };
    for (const doc of ['<a/>', '<a/>\n<b/>']) {
      const state = EditorState.create({
        doc,
        selection: { anchor: 0, head: doc.includes('\n') ? doc.length : 0 },
        extensions: [extension ?? [], keymap.of(editorKeymap)],
      });
      const view = new EditorView({ state });
      try {
        expect(press(view, key)).toBe(true);
        expect(view.state.doc.toString()).toBe(
          path.endsWith('.xml')
            ? `<!-- ${doc} -->`
            : doc
                .split('\n')
                .map((line) => prefix + line)
                .join('\n'),
        );
        expect(press(view, key)).toBe(true);
        expect(view.state.doc.toString()).toBe(doc);
      } finally {
        view.destroy();
      }
    }
  });

  it.each(['<a/>\n<!-- old -->', '<a>bad--text</a>'])('XML 중첩·금지 주석 방지 %s', async (doc) => {
    const state = EditorState.create({
      doc,
      selection: { anchor: 0, head: doc.length },
      extensions: [(await languageFor('a.xml')) ?? [], keymap.of(editorKeymap)],
    });
    const view = new EditorView({ state });
    try {
      expect(press(view, { key: '/', code: 'Slash', keyCode: 191, ctrlKey: true })).toBe(true);
      expect(view.state.doc.toString()).toBe(doc);
    } finally {
      view.destroy();
    }
  });

  it.each([
    ['a.xml', '<!-- text -->'],
    ['a.sql', '/* text */'],
  ])('%s 선택 영역의 블록 주석을 토글한다', async (path, expected) => {
    const state = EditorState.create({
      doc: 'text',
      selection: { anchor: 0, head: 4 },
      extensions: [(await languageFor(path)) ?? [], keymap.of(editorKeymap)],
    });
    const view = new EditorView({ state });
    const key = { key: 'A', code: 'KeyA', keyCode: 65, altKey: true, shiftKey: true };
    try {
      expect(press(view, key)).toBe(true);
      expect(view.state.doc.toString()).toBe(expected);
      expect(press(view, key)).toBe(true);
      expect(view.state.doc.toString()).toBe('text');
    } finally {
      view.destroy();
    }
  });

  it('Markdown 은 항목 사이가 떨어진 목록에서도 Enter 로 바로 아랫줄에 잇는다', async () => {
    const language = await languageFor('a.md');
    const view = new EditorView({
      parent: document.body,
      doc: '- a\n\n- b',
      selection: { anchor: 8 },
      extensions: [language ?? [], keymap.of(editorKeymap)],
    });
    expect(press(view, { key: 'Enter', keyCode: 13 })).toBe(true);
    expect(view.state.doc.toString()).toBe('- a\n\n- b\n- ');
    view.destroy();
  });

  it('CodeMirror 기본 키에서 줄 지우기만 뺀다', () => {
    const removed = defaultKeymap.filter((binding) => !editorKeymap.includes(binding));
    expect(removed.map((binding) => binding.key)).toEqual(['Shift-Mod-k']);
    expect(editorKeymap).toHaveLength(defaultKeymap.length - 1);
  });

  it('병합 결과 편집기의 ⌘⇧K 는 글을 바꾸지 않고 처리되지 않은 채 올라간다', () => {
    const view = new EditorView({ parent: document.body, state: createMergeState(CFG) });
    const before = view.state.doc.toString();
    expect(press(view, pushKey)).toBe(false);
    expect(view.state.doc.toString()).toBe(before);
    // 나머지 기본 키는 그대로다
    expect(press(view, { key: 'a', code: 'KeyA', keyCode: 65, ctrlKey: true })).toBe(true);
    expect(view.state.selection.main.to).toBe(before.length);
    view.destroy();
  });

  it('거르지 않은 기본 키 묶음은 같은 키로 줄을 지운다 (위 확인이 헛돌지 않는다)', () => {
    const state = EditorState.create({
      doc: 'one\ntwo',
      extensions: keymap.of([...defaultKeymap]),
    });
    const view = new EditorView({ parent: document.body, state });
    expect(press(view, pushKey)).toBe(true);
    expect(view.state.doc.toString()).toBe('two');
    view.destroy();
  });
});
