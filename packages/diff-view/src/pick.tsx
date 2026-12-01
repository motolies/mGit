import { memo, useMemo, useRef } from 'react';
import styles from './DiffView.module.css';
import type { DiffRow, LineRef } from './rows';
import { lineKey } from './selection';

/** 변경 머리 줄의 단추 */
interface DiffPickAction {
  key: string;
  label: string;
  title?: string;
  pressed: boolean;
}

/** 변경 머리 줄. 행의 hunk 번호가 차례다 */
export interface DiffPickHunk {
  title: string;
  badge?: string;
  count: string;
  actions: readonly DiffPickAction[];
}

/** 열 머리 (한쪽) */
export interface DiffPickSide {
  label: string;
  /** 이름이 잘릴 때의 전체 이름 */
  title?: string;
  count: string;
  /** 그쪽 줄을 모두·일부·하나도 고르지 않음 */
  state: 'all' | 'some' | 'none';
  /** 모두 고르기 체크의 이름 */
  toggleLabel: string;
  /** 고를 줄이 없으면 체크를 끈다 */
  disabled?: boolean;
  /** 이쪽에 줄이 없을 때의 안내 */
  note?: string;
  /** 가로 막대의 이름 */
  scrollLabel: string;
  /** 모두 고르거나(true) 모두 뺀다 */
  onToggle(value: boolean): void;
}

/**
 * 줄 고르기 (나란히 보기만). 선택은 호출자가 갖는다. 콜백은 늘 마지막에 받은 것을 부르므로 새로 만들어 넘겨도 행을 다시 그리지
 * 않지만, `rows` 는 선택과 따로 만들어 같은 객체를 넘겨야 한다
 */
export interface DiffPick {
  /** 그릴 행. 변경마다 앞에 hunk 머리 행을 둔다 (변경 덩어리의 경계) */
  rows: DiffRow[];
  /** 고른 줄 (`lineKey`) */
  selected: ReadonlySet<string>;
  /** 문맥 줄 가운데 양쪽 공통 줄 (`lineKey`) */
  common: ReadonlySet<string>;
  onToggle(ref: LineRef, e: { shiftKey: boolean }): void;
  /** 체크(고르는 줄)와 = 표시(공통 줄)의 이름 */
  lineLabel(ref: LineRef): string;
  /** = 표시의 툴팁 (없으면 이름) */
  commonTitle?: string;
  hunks: readonly DiffPickHunk[];
  onHunkAction(hunk: number, key: string): void;
  sides: { left: DiffPickSide; right: DiffPickSide };
  /** 커서. 옮겨 가면 그 행을 보이고 그 변경을 현재 변경으로 삼는다. `hidden` 이면 그리거나 스크롤하지 않는다 */
  cursor?: { row: number; side: 'left' | 'right'; hidden?: boolean } | null;
  /** 다음/이전 변경·찾기(커서를 따라온 것 포함)로 현재 변경이 된 행을 알린다 */
  onLand?(row: number): void;
}

/** 줄의 상태. 블록 밖 문맥과 빈 자리는 없다 */
export type PickMark = 'on' | 'off' | 'common';

/** 그 줄의 상태 (행에는 이 값만 넘겨, 선택이 바뀌어도 그대로인 행은 다시 그리지 않는다) */
export function pickMark(pick: DiffPick, ref: LineRef | null): PickMark | undefined {
  if (!ref) return undefined;
  const key = lineKey(ref.hunk, ref.index);
  if (ref.line.kind === 'context') return pick.common.has(key) ? 'common' : undefined;
  return pick.selected.has(key) ? 'on' : 'off';
}

/** 머리 줄에 보이는 값이 같은지 */
function sameHunk(a: DiffPickHunk, b: DiffPickHunk): boolean {
  return (
    a.title === b.title &&
    a.badge === b.badge &&
    a.count === b.count &&
    a.actions.length === b.actions.length &&
    a.actions.every((action, i) => {
      const other = b.actions[i];
      return (
        action.key === other?.key &&
        action.label === other.label &&
        action.title === other.title &&
        action.pressed === other.pressed
      );
    })
  );
}

/** 값이 그대로인 변경 머리는 앞에 받은 객체를 이어 쓴다 — 줄 하나를 바꿔도 다른 머리 줄은 다시 그리지 않는다 */
export function useStableHunks(
  hunks: readonly DiffPickHunk[] | undefined,
): readonly DiffPickHunk[] {
  const last = useRef<readonly DiffPickHunk[]>([]);
  return useMemo(() => {
    last.current = (hunks ?? []).map((hunk, i) => {
      const before = last.current[i];
      return before && sameHunk(before, hunk) ? before : hunk;
    });
    return last.current;
  }, [hunks]);
}

/** 행이 부르는 동작. 참조가 바뀌지 않는다 */
export interface PickHandlers {
  onToggle(ref: LineRef, e: { shiftKey: boolean }): void;
  lineLabel(ref: LineRef): string;
  commonTitle(ref: LineRef): string;
  onHunkAction(hunk: number, key: string): void;
  /** 포커스를 본문에 둔다 (행의 체크·단추를 눌러도 본문이 키를 받게) */
  focusBody(): void;
  /** 커서가 가리킬 칸의 id */
  cellId(row: number, side: 'left' | 'right'): string;
}

/** 누르기의 기본 동작(포커스 이동·Shift 글자 선택 확장)을 막고 본문에 포커스를 둔다. 클릭은 그대로 온다 */
export function keepBodyFocus(handlers: PickHandlers) {
  return (event: React.MouseEvent) => {
    event.preventDefault();
    handlers.focusBody();
  };
}

/** 변경 머리 줄: 제목·배지, 한 번에 고르는 단추, 고른 수 */
export const PickHunkRow = memo(function PickHunkRow({
  hunk,
  index,
  handlers,
}: {
  hunk: DiffPickHunk;
  index: number;
  handlers: PickHandlers;
}) {
  return (
    <div className={`${styles.hunk} ${styles.pickHunk}`}>
      <span className={styles.pickTitle} title={hunk.title}>
        {hunk.title}
      </span>
      {hunk.badge ? <span className={styles.pickBadge}>{hunk.badge}</span> : null}
      <span className={styles.pickActions}>
        {hunk.actions.map((action) => (
          <button
            key={action.key}
            type="button"
            tabIndex={-1}
            title={action.title}
            aria-pressed={action.pressed}
            onMouseDown={keepBodyFocus(handlers)}
            onClick={() => handlers.onHunkAction(index, action.key)}
          >
            {action.label}
          </button>
        ))}
      </span>
      <span className={styles.pickCount}>{hunk.count}</span>
    </div>
  );
});

/** 열 머리 줄: 쪽마다 모두 고르기 체크(세 상태)·이름·고른 수 */
export function PickSides({ sides }: { sides: DiffPick['sides'] }) {
  return (
    <div className={styles.pickSides}>
      {(['left', 'right'] as const).map((position) => {
        const side = sides[position];
        return (
          <div key={position} className={styles.pickSide}>
            <input
              type="checkbox"
              ref={(el) => {
                if (el) el.indeterminate = side.state === 'some';
              }}
              checked={side.state === 'all'}
              disabled={side.disabled}
              aria-label={side.toggleLabel}
              title={side.toggleLabel}
              onChange={() => side.onToggle(side.state !== 'all')}
            />
            <span className={styles.pickSideLabel} title={side.title ?? side.label}>
              {side.label}
            </span>
            {side.note ? <span className={styles.pickNote}>{side.note}</span> : null}
            <span className={styles.pickCount}>{side.count}</span>
          </div>
        );
      })}
    </div>
  );
}
