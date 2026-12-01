import type { DiffPick, LineRef } from '@mgit/diff-view';
import { type KeyboardEvent, type RefObject, useMemo, useRef, useState } from 'react';
import type { DiffPaneHandle } from '../diff/DiffPaneView';
import {
  type CursorMove,
  cursorAt,
  cursorStops,
  moveCursor,
  type PickChoice,
  type PickCursor,
  type PickView,
} from './line-pick';

/** 커서를 옮기는 키 */
const MOVES: Readonly<Record<string, CursorMove>> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  PageUp: 'pageUp',
  PageDown: 'pageDown',
  Home: 'first',
  End: 'last',
};
/** 현재 변경을 한 번에 고르는 키 */
const CHOICES: Readonly<Record<string, PickChoice>> = {
  '1': 'ours',
  '2': 'theirs',
  '3': 'both',
  '0': 'none',
};

/** 커서 자리와 그 자리를 잡은 행 목록 (행이 바뀌면 다른 줄이므로 쓰지 않는다) */
interface Placed extends PickCursor {
  rows: DiffPick['rows'];
  /** 마지막 입력이 마우스라 그리지 않는다 */
  hidden: boolean;
}

/**
 * 비교 본문의 줄 커서. 마지막 입력이 키보드일 때만 보이고, 휠로는 움직이지 않는다. 처음 누른 키는 커서를 보이기만 한다 — 보지 않은
 * 줄을 바꾸지 않게. 커서나 현재 변경이 화면 밖이어도 먼저 보이기만 한다
 */
export function usePickCursor({
  view,
  pick,
  pane,
}: {
  view: PickView;
  pick: DiffPick;
  pane: RefObject<DiffPaneHandle | null>;
}) {
  const { rows } = view;
  const stops = useMemo(() => cursorStops(view), [view]);
  const [placed, setPlaced] = useState<Placed | null>(null);
  const cursor = placed?.rows === rows ? placed : null;
  /** 현재 변경이 된 행 (다음/이전 변경·찾기·커서) */
  const landed = useRef<{ rows: DiffPick['rows']; row: number } | null>(null);
  /** 커서를 놓는다 */
  const place = (at: PickCursor | null, hidden: boolean) =>
    setPlaced(at && { ...at, rows, hidden });
  /** 현재 변경의 첫 줄 (아직 없으면 처음부터) */
  const start = () => cursorAt(stops, landed.current?.rows === rows ? landed.current.row : 0);
  /** 행이 든 변경 (없으면 null) */
  const changeOf = (row: number): number | null => {
    const at = rows[row];
    return at?.kind === 'split' && at.hunk >= 0 ? at.hunk : null;
  };
  /** 커서가 있는 줄 */
  const refAt = ({ row, side }: PickCursor): LineRef | null => {
    const at = rows[row];
    return at?.kind === 'split' ? at[side] : null;
  };

  /** 커서의 줄을 뒤집는다. 공통 줄이면 아무 일도 하지 않는다 */
  const toggle = (shiftKey: boolean) => {
    if (!cursor || cursor.hidden) {
      place(cursor ?? start(), false);
      return;
    }
    const ref = refAt(cursor);
    if (pane.current?.reveal(cursor.row) && ref) pick.onToggle(ref, { shiftKey });
  };
  /** 현재 변경을 한 번에 고른다 */
  const choose = (key: PickChoice) => {
    const row = landed.current?.rows === rows ? landed.current.row : null;
    const change = row === null ? null : changeOf(row);
    if (row !== null && change !== null && pane.current?.reveal(row))
      pick.onHunkAction(change, key);
  };

  /** 본문의 키. 처리했으면 true */
  const handleKey = (event: KeyboardEvent): boolean => {
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    if (event.key === ' ') {
      toggle(event.shiftKey);
      return true;
    }
    if (event.shiftKey) return false;
    const move = MOVES[event.key];
    const choice = CHOICES[event.key];
    if (move)
      place(
        cursor ? moveCursor(stops, cursor, move, pane.current?.pageRows() ?? 1) : start(),
        false,
      );
    else if (choice) choose(choice);
    else return false;
    return true;
  };

  return {
    handleKey,
    /** 다음/이전 변경을 키로 옮긴 뒤: 커서를 그 변경의 첫 줄에 보인다 */
    follow: () => place(start(), false),
    /** 마우스를 눌렀다: 커서를 숨긴다 */
    hide: () => setPlaced((last) => (last && !last.hidden ? { ...last, hidden: true } : last)),
    /** 커서를 더한 비교 본문 */
    pick: {
      ...pick,
      cursor: cursor && { row: cursor.row, side: cursor.side, hidden: cursor.hidden },
      // 마우스로 고른 줄을 다음 키의 시작으로 삼는다
      onToggle: (ref, e) => {
        const row = rows.findIndex(
          (at) => at.kind === 'split' && (at.left === ref || at.right === ref),
        );
        if (row >= 0) place({ row, side: ref.line.kind === 'del' ? 'left' : 'right' }, true);
        pick.onToggle(ref, e);
      },
      onLand: (row) => {
        landed.current = { rows, row };
        // 커서와 다른 변경으로 옮겨 갔으면(단추·찾기) 커서를 새로 잡는다
        setPlaced((last) => {
          const same = last?.rows === rows && changeOf(last.row) === changeOf(row);
          return same ? last : null;
        });
      },
    } satisfies DiffPick,
  };
}
