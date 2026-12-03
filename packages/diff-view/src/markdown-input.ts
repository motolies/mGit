import {
  deleteMarkupBackward,
  insertNewlineContinueMarkupCommand,
} from '@codemirror/lang-markdown';
import {
  type ChangeSpec,
  EditorSelection,
  type Extension,
  Prec,
  type StateCommand,
  type Transaction,
} from '@codemirror/state';
import { keymap } from '@codemirror/view';

/** 빈 항목에서 Enter 를 누르면 항목 위에 빈 줄을 넣지 않고 늘 목록을 끝내게 한 라이브러리 명령 */
const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });

/** 줄바꿈 바로 뒤에 공백·인용 표시(`>`)만 있는 줄이 하나 더 끼어 있는 삽입 글. 1번 묶음이 끼어든 빈 줄이다 */
const BLANK_LINE = /^(\r?\n)([ \t>]*\r?\n)/;

/**
 * 라이브러리는 첫 두 항목 사이가 떨어진 목록(느슨한 목록)에서 Enter 를 누르면 새 항목 앞에 빈 줄을 함께 넣는다.
 * 그 트랜잭션에서 끼어든 빈 줄만 뺀 트랜잭션을 다시 만든다. 번호 다시 매기기 같은 다른 변경은 그대로 둔다.
 * 빈 줄이 없으면 받은 트랜잭션을 그대로 돌려준다
 */
function withoutBlankLines(tr: Transaction): Transaction {
  const changes: ChangeSpec[] = [];
  /** 빈 줄을 뺀 자리: 원래 트랜잭션 결과 문서에서 빠진 글의 끝 위치와 길이 */
  const removed: { end: number; length: number }[] = [];
  tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    const text = inserted.toString();
    const blank = BLANK_LINE.exec(text);
    if (!blank) {
      changes.push({ from: fromA, to: toA, insert: inserted });
      return;
    }
    const [, lineBreak = '', line = ''] = blank;
    removed.push({ end: fromB + lineBreak.length + line.length, length: line.length });
    changes.push({ from: fromA, to: toA, insert: lineBreak + text.slice(blank[0].length) });
  });
  if (!removed.length) return tr;
  /** 원래 결과 문서의 위치를 빈 줄을 뺀 문서의 위치로 옮긴다. */
  const shift = (pos: number) =>
    pos - removed.reduce((sum, r) => (r.end <= pos ? sum + r.length : sum), 0);
  const ranges = tr.newSelection.ranges.map((range) => EditorSelection.cursor(shift(range.head)));
  return tr.startState.update({
    changes,
    selection: EditorSelection.create(ranges, tr.newSelection.mainIndex),
    scrollIntoView: true,
    userEvent: 'input',
  });
}

/**
 * Markdown 목록·인용 줄에서 Enter: 바로 아랫줄에 같은 표시를 잇고, 빈 항목이면 목록을 끝낸다(중첩이면 한 단계
 * 내어쓴다). 항목 사이가 떨어진 목록에서도 빈 줄을 끼우지 않는다. Markdown 문맥이 아니거나 읽기 전용이면 false 라
 * 다음 Enter 명령으로 넘어간다
 */
export const continueMarkdownMarkup: StateCommand = ({ state, dispatch }) =>
  !state.readOnly && continueMarkup({ state, dispatch: (tr) => dispatch(withoutBlankLines(tr)) });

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
