import {
  deleteMarkupBackward,
  insertNewlineContinueMarkupCommand,
} from '@codemirror/lang-markdown';
import {
  ChangeSet,
  EditorSelection,
  type Extension,
  Prec,
  type SelectionRange,
  type StateCommand,
  type Transaction,
} from '@codemirror/state';
import { keymap } from '@codemirror/view';

/** 빈 항목에서 Enter 를 누르면 항목 위에 빈 줄을 넣지 않고 늘 목록을 끝내게 한 라이브러리 명령 */
const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });

/** 줄바꿈 바로 뒤에 공백·인용 표시(`>`)만 있는 줄이 하나 더 끼어 있는 삽입 글. 1번 묶음이 끼어든 빈 줄이다 */
const BLANK_LINE = /^(\r?\n)([ \t>]*\r?\n)/;

/**
 * CodeMirror 는 설명 줄에서도 뒤 항목 번호를 먼저 올린다. 줄바꿈에 들여쓰기·인용만 붙으면
 * 그 줄바꿈만 취하고, 실제 항목 추가·삭제 때는 뒤 번호 변경까지 유지한다.
 * 항목 사이가 떨어진 목록에서 함께 삽입되는 빈 줄도 제거한다.
 */
function normalizeEnter(tr: Transaction): Transaction {
  let edit = tr;
  tr.changes.iterChanges((from, to, fromB, _toB, inserted) => {
    if (inserted.lines < 2) return;
    const text = inserted.toString();
    const insert = text.replace(BLANK_LINE, '$1');
    if (/^\n[ \t>]*$/.test(insert)) {
      edit = tr.startState.update({
        changes: { from, to, insert },
        selection: { anchor: from + insert.length },
        scrollIntoView: true,
        userEvent: 'input',
      });
    } else if (insert !== text) {
      const trim = ChangeSet.of(
        { from: fromB, to: fromB + text.length - insert.length },
        tr.newDoc.length,
      );
      edit = tr.startState.update({
        changes: tr.changes.compose(trim),
        selection: tr.newSelection.map(trim),
        scrollIntoView: true,
        userEvent: 'input',
      });
    }
  });
  return edit;
}

/** 한 커서에서 목록·인용을 이어 쓰거나 빈 항목을 끝낸다. */
const continueSingle: StateCommand = ({ state, dispatch }) =>
  continueMarkup({ state, dispatch: (tr) => dispatch(normalizeEnter(tr)) });

/**
 * 같은 목록의 여러 커서가 뒤 번호를 중복 치환하지 않도록 앞 커서의 결과에서 다음 번호를 계산한다.
 * 모든 커서를 처리한 뒤 한 번만 적용하고, 하나라도 처리하지 못하면 기본 Enter 명령에 맡긴다.
 */
export const continueMarkdownMarkup: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  if (state.selection.ranges.length === 1) return continueSingle({ state, dispatch });

  let current = state;
  let changes = ChangeSet.empty(state.doc.length);
  const ranges: SelectionRange[] = [];
  for (const range of state.selection.ranges) {
    const single = current.update({ selection: range.map(changes), filter: false }).state;
    const handled = continueSingle({
      state: single,
      dispatch: (tr) => {
        changes = changes.compose(tr.changes);
        ranges.push(tr.newSelection.main);
        current = tr.state;
      },
    });
    if (!handled) return false;
  }
  dispatch(
    state.update({
      changes,
      selection: EditorSelection.create(ranges, state.selection.mainIndex),
      scrollIntoView: true,
      userEvent: 'input',
    }),
  );
  return true;
};

/** 목록·인용 표시 바로 뒤의 Backspace: 표시 한 단계를 지운다. 읽기 전용이면 글을 바꾸지 않는다 */
export const deleteMarkdownMarkup: StateCommand = (target) =>
  !target.state.readOnly && deleteMarkupBackward(target);

/** Markdown 전용 키: Enter 는 목록·인용 이어쓰기, Backspace 는 표시 한 단계 지우기. 일반 편집 키보다 먼저 받는다 */
export const markdownInputKeymap: Extension = Prec.high(
  keymap.of([
    { key: 'Enter', run: continueMarkdownMarkup },
    { key: 'Backspace', run: deleteMarkdownMarkup },
  ]),
);
