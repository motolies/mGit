// 찾기 창 미리보기의 편집 화면. 공유 문서(`EditorFile`)의 원문을 함께 고치지만 상태는 따로 둔다 — 결과를 훑어도 같은 파일을 연
// 탭의 커서·스크롤이 움직이지 않고, 일치 강조가 탭에 새지 않는다. 실행 취소 기록은 공유 문서의 것 하나만 쓴다.
import { indentWithTab, redo, undo } from '@codemirror/commands';
import { indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { searchKeymap } from '@codemirror/search';
import {
  Annotation,
  Compartment,
  EditorState,
  type Extension,
  type StateCommand,
  StateEffect,
  StateField,
  type Text,
  Transaction,
} from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { codeHighlighter, loadLanguage } from '@mgit/diff-view';
import type { WorkspaceSearchHit } from '@mgit/ipc';
import { editorKeymap } from '@mgit/merge-editor';
import { S } from '@mgit/ui';
import { getEditorPreferences } from '../../store/editor-preferences';
import { type EditorFile, fileEditors } from '../../store/file-editor-store';
import { documentIndent } from '../workspace/editor/document-indent';
import { editingAssist } from '../workspace/editor/editing-assist';
import { fileSearch } from '../workspace/editor/file-search';
import { panelTheme } from '../workspace/editor/panel-theme';
import { searchPhrases } from '../workspace/editor/phrases';
import { editorTheme } from '../workspace/editor/theme';
import { canHighlight } from '../workspace/FileView';

/** 원문 안의 범위 */
interface Range {
  from: number;
  to: number;
}

/** 공유 문서에서 온 변경 (되돌려 보내지 않는다) */
const fromShared = Annotation.define<boolean>();

/** 일치 강조를 바꾼다 */
const setMatches = StateEffect.define<{ all: Range[]; current: Range | null }>();

const matchMark = Decoration.mark({ class: 'cm-find-match' });
const currentMark = Decoration.mark({ class: 'cm-find-match cm-find-match-current' });

/** 일치 강조. 편집하면 함께 옮긴다 */
const matchField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    let next = value.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setMatches)) continue;
      const { all, current } = effect.value;
      next = Decoration.set(
        all
          .filter((range) => range.to > range.from)
          .map((range) =>
            (current && range.from === current.from && range.to === current.to
              ? currentMark
              : matchMark
            ).range(range.from, range.to),
          ),
        true,
      );
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** 일치 강조의 모양 */
const matchTheme = EditorView.theme({
  '.cm-find-match': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 30%, transparent)',
    borderRadius: '2px',
  },
  '.cm-find-match-current': { outline: '1px solid var(--accent-text)' },
});

/** 결과 줄의 일치를 원문 범위로 바꾼다. 원문이 그사이 짧아졌으면 안에 드는 것만 준다 */
export function matchRanges(doc: Text, hits: readonly WorkspaceSearchHit[]): Range[] {
  return hits.flatMap((hit) => {
    if (hit.line > doc.lines) return [];
    const line = doc.line(hit.line);
    const base = line.from + hit.textStart;
    return hit.matches
      .map((m) => ({ from: base + m.start, to: base + m.end }))
      .filter((range) => range.to <= line.to);
  });
}

/** 두 원문의 차이: 앞뒤의 같은 부분을 뺀 가운데. 같으면 null */
export function textChange(
  before: string,
  after: string,
): { from: number; to: number; insert: string } | null {
  if (before === after) return null;
  const limit = Math.min(before.length, after.length);
  let start = 0;
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start++;
  let end = 0;
  while (
    end < limit - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  )
    end++;
  return {
    from: start,
    to: before.length - end,
    insert: after.slice(start, after.length - end),
  };
}

export interface PreviewActions {
  /** 편집 화면에 포커스가 들고 나감 */
  onFocus: (focused: boolean) => void;
  /** Esc */
  onEscape: () => void;
  /** 커서 위치(줄·열, 1부터)로 편집기에서 열기 (⌘↵) */
  onOpen: (line: number, column: number) => void;
}

/** 공유 문서 하나의 편집 화면 */
export class PreviewEditor {
  readonly view: EditorView;
  private readonly doc: EditorFile;
  private readonly language = new Compartment();
  private readonly editable = new Compartment();
  private readonly unsubscribe: () => void;
  private readonly unwatch: () => void;
  /** 마지막으로 맞춘 공유 원문 */
  private text: Text;
  private locked: boolean;
  private live = true;
  /** 실행 취소처럼 바뀐 곳으로 커서를 옮길 동기화 */
  private follow = false;

  constructor(parent: HTMLElement, doc: EditorFile, path: string, actions: PreviewActions) {
    this.doc = doc;
    this.text = doc.state.doc;
    this.locked = doc.mutationLocked === true;
    this.view = new EditorView({
      parent,
      state: EditorState.create({ doc: doc.state.doc, extensions: this.extensions(actions) }),
      dispatchTransactions: (transactions, view) => this.dispatch(transactions, view),
    });
    this.unwatch = watchOtherWindow(this.view);
    this.unsubscribe = fileEditors.subscribeDoc(doc, () => this.sync());
    if (canHighlight(doc.state.doc.lines, doc.state.doc.length))
      void loadLanguage(path).then(
        (support) => {
          if (this.live)
            this.view.dispatch({ effects: this.language.reconfigure(support?.extension ?? []) });
        },
        () => {},
      );
  }

  /**
   * 편집기와 같은 편집 보조·찾기에, 공유 문서로 이어지는 저장·실행 취소를 둔다. 선택한 글자와 같은 글자의 강조는 두지 않는다 —
   * 고른 일치를 선택해 두므로 일치 강조를 덮는다
   */
  private extensions(actions: PreviewActions): Extension {
    const { doc } = this;
    /** 공유 문서의 기록으로 실행 취소·다시 실행하고 바뀐 곳을 보인다 */
    const shared = (command: StateCommand) => () => {
      this.follow = true;
      command({ state: doc.state, dispatch: (tr) => fileEditors.update(doc, tr.state) });
      this.follow = false;
      return true;
    };
    return [
      editorTheme,
      panelTheme,
      matchTheme,
      this.editable.of(lockedState(this.locked)),
      lineNumbers(),
      drawSelection(),
      highlightActiveLine(),
      indentOnInput(),
      fileSearch,
      EditorState.phrases.of(searchPhrases()),
      syntaxHighlighting(codeHighlighter),
      this.language.of([]),
      editingAssist({
        autoCloseBrackets: getEditorPreferences().autoCloseBrackets,
        readOnly: this.locked,
        indentUnit: documentIndent(doc),
      }),
      matchField,
      EditorView.contentAttributes.of({ 'aria-label': S.find.previewEdit, spellcheck: 'false' }),
      keymap.of([
        {
          key: 'Mod-s',
          run: () => {
            void fileEditors.save(doc);
            return true;
          },
        },
        {
          key: 'Mod-Enter',
          run: (view) => {
            const { head } = view.state.selection.main;
            const line = view.state.doc.lineAt(head);
            actions.onOpen(line.number, head - line.from + 1);
            return true;
          },
        },
        { key: 'Mod-z', run: shared(undo) },
        { key: 'Mod-y', mac: 'Mod-Shift-z', run: shared(redo) },
        { key: 'Mod-Shift-z', run: shared(redo) },
        ...searchKeymap,
        {
          key: 'Escape',
          run: () => {
            actions.onEscape();
            return true;
          },
        },
        ...editorKeymap,
        indentWithTab,
      ]),
      EditorView.domEventHandlers({
        compositionstart: () => {
          fileEditors.composition(doc, true);
          return false;
        },
        compositionend: () => {
          fileEditors.composition(doc, false);
          return false;
        },
        focus: () => {
          actions.onFocus(true);
          return false;
        },
        blur: () => {
          actions.onFocus(false);
          return false;
        },
      }),
    ];
  }

  /** 화면을 바꾸고, 여기서 고친 것이면 공유 문서에도 같은 변경을 한다 */
  private dispatch(transactions: readonly Transaction[], view: EditorView): void {
    // 구조 변경 중의 늦은 입력은 받지 않는다 (공유 문서도 받지 않는다)
    const edits = transactions.filter((tr) => tr.docChanged && !tr.annotation(fromShared));
    if (edits.length > 0 && this.doc.mutationLocked) return;
    view.update(transactions);
    for (const tr of edits) {
      const userEvent = tr.annotation(Transaction.userEvent);
      const { state } = this.doc.state.update({
        changes: tr.changes,
        ...(userEvent === undefined ? {} : { userEvent }),
      });
      this.text = state.doc;
      fileEditors.update(this.doc, state);
    }
  }

  /** 공유 문서가 다른 곳에서 바뀌었으면 차이만 넣고, 잠금이 바뀌었으면 편집을 막거나 연다 */
  private sync(): void {
    if (!this.live) return;
    const locked = this.doc.mutationLocked === true;
    if (locked !== this.locked) {
      this.locked = locked;
      this.view.dispatch({ effects: this.editable.reconfigure(lockedState(locked)) });
    }
    const next = this.doc.state.doc;
    if (next === this.text) return;
    this.text = next;
    const changes = textChange(this.view.state.doc.toString(), next.toString());
    if (!changes) return;
    this.view.dispatch({
      changes,
      annotations: [fromShared.of(true), Transaction.addToHistory.of(false)],
      ...(this.follow
        ? { selection: { anchor: changes.from + changes.insert.length }, scrollIntoView: true }
        : {}),
    });
  }

  /** 이 파일의 일치를 강조하고 고른 줄의 첫 일치를 가운데에 보인다 */
  show(hits: readonly WorkspaceSearchHit[], hit: WorkspaceSearchHit): void {
    const { doc } = this.view.state;
    const [current = null] = matchRanges(doc, [hit]);
    const line = doc.line(Math.min(hit.line, doc.lines));
    const target = current ?? { from: line.from, to: line.from };
    this.view.dispatch({
      effects: [
        setMatches.of({ all: matchRanges(doc, hits), current }),
        EditorView.scrollIntoView(target.from, { y: 'center' }),
      ],
      selection: { anchor: target.from, head: target.to },
    });
  }

  destroy(): void {
    this.live = false;
    this.unsubscribe();
    this.unwatch();
    if (this.doc.composing) fileEditors.composition(this.doc, false);
    this.view.destroy();
  }
}

/**
 * 다른 창(찾기 창의 OS 창)의 편집 화면은 크기·스크롤이 바뀔 때 직접 다시 재게 한다 — CodeMirror 의 관찰자는 메인 창의 것이라
 * 다른 창의 요소를 보지 못할 수 있다
 */
function watchOtherWindow(view: EditorView): () => void {
  const other = view.dom.ownerDocument.defaultView;
  if (!other || other === window) return () => {};
  const measure = () => view.requestMeasure();
  const observer = new other.ResizeObserver(measure);
  observer.observe(view.dom);
  view.scrollDOM.addEventListener('scroll', measure);
  return () => {
    observer.disconnect();
    view.scrollDOM.removeEventListener('scroll', measure);
  };
}

/** 잠긴 동안(파일 구조 변경) 읽기 전용 */
function lockedState(locked: boolean): Extension {
  return [EditorState.readOnly.of(locked), EditorView.editable.of(!locked)];
}
