import { Button, repositoryColor, S, useNativeDialog } from '@mgit/ui';
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import styles from './RepoTableDialog.module.css';

/** 해당하는 값이 없는 칸 */
export const EMPTY_CELL = '—';

/** 저장소 열 뒤에 붙는 열 */
interface Column {
  title: string;
  /** 없으면 남는 폭을 쓴다 */
  width?: number | string;
  /** 넘치는 글자를 자르지 않고 줄을 바꾼다 (사유처럼 다 읽어야 하는 열) */
  wrap?: boolean;
}

export interface RepoTableRow {
  key: string;
  path: string;
  name: string;
  /** 저장소 색 번호. 색이 없는 저장소 탭에서는 비운다 */
  color?: number;
  disabled: boolean;
  /** 체크 칸의 이름: 눈으로 읽는 내용을 한 줄로 이은 것 */
  label: string;
  /** `columns` 와 같은 순서 */
  cells: readonly string[];
}

/** 끄지 않은 행을 모두 고른 상태 */
export function enabledKeys(rows: readonly RepoTableRow[]): ReadonlySet<string> {
  return new Set(rows.filter((row) => !row.disabled).map((row) => row.key));
}

/** 대화상자를 하나 띄우고 응답을 기다린다. 응답하면 닫힌다. `element` 를 화면에 두어야 뜬다 */
export function useDialogSlot() {
  const [element, setElement] = useState<ReactNode>(null);
  const open = useCallback(
    <T,>(render: (done: (value: T) => void) => ReactNode) =>
      new Promise<T>((resolve) => {
        setElement(
          render((value) => {
            setElement(null);
            resolve(value);
          }),
        );
      }),
    [],
  );
  return { open, element };
}

/**
 * 위험한 작업의 대상을 저장소 표에서 고르게 하는 창. 고른 행은 부모가 갖는다.
 * 되돌리기 어려운 작업이라 열면 취소 단추에 포커스를 둔다. 행이 하나면 고를 것이 없어 체크 칸을 숨기므로,
 * 부모는 끄지 않은 그 행을 고른 상태로 넘긴다
 */
export function RepoTableDialog({
  title,
  subtitle,
  description,
  columns,
  rows,
  checked,
  onCheck,
  noneNote,
  confirmLabel,
  children,
  onConfirm,
  onCancel,
}: {
  title: string;
  /** 대상 이름 (브랜치) */
  subtitle?: string;
  description?: string;
  columns: readonly Column[];
  rows: readonly RepoTableRow[];
  checked: ReadonlySet<string>;
  onCheck: (keys: ReadonlySet<string>) => void;
  /** 고른 행이 없을 때의 안내 */
  noneNote?: string;
  confirmLabel: string;
  /** 표와 단추 줄 사이의 추가 선택지 */
  children?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { ref, dialogProps } = useNativeDialog(true, onCancel);
  const id = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const t = S.branches.deletion;
  const enabled = enabledKeys(rows);
  const pickable = rows.length > 1;

  // `showModal` 이 첫 조작 요소에 준 포커스를 옮기도록 대화상자 훅보다 뒤에 둔다
  useEffect(() => cancelRef.current?.focus(), []);

  /** 한 행의 체크를 뒤집는다. */
  const toggle = (key: string) => {
    const next = new Set(checked);
    if (!next.delete(key)) next.add(key);
    onCheck(next);
  };

  return (
    <dialog
      ref={ref}
      {...dialogProps}
      className={styles.dialog}
      aria-labelledby={id}
      aria-describedby={`${id}-about`}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (checked.size) onConfirm();
        }}
      >
        <header>
          <h2 id={id}>{title}</h2>
          {pickable && <span aria-live="polite">{t.selected(checked.size, rows.length)}</span>}
          {enabled.size > 1 && (
            <>
              <button type="button" onClick={() => onCheck(enabled)}>
                {S.selection.all}
              </button>
              <button type="button" onClick={() => onCheck(new Set())}>
                {S.selection.none}
              </button>
            </>
          )}
        </header>
        <div id={`${id}-about`} className={styles.about}>
          {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
          {description && <p className={styles.message}>{description}</p>}
        </div>
        <div className={styles.scroll}>
          <table aria-labelledby={id}>
            <colgroup>
              {pickable && <col style={{ width: 32 }} />}
              <col />
              {columns.map((column) => (
                <col key={column.title} style={{ width: column.width }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                {pickable && <th />}
                <th>{t.repoColumn}</th>
                {columns.map((column) => (
                  <th key={column.title}>{column.title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const boxId = `${id}-row-${index}`;
                /** 칸 어디를 눌러도 체크가 바뀌게 감싼다. 체크 칸이 없으면 글자만 둔다. */
                const cell = (content: ReactNode) =>
                  pickable ? <label htmlFor={boxId}>{content}</label> : content;
                return (
                  <tr
                    key={row.key}
                    data-disabled={row.disabled}
                    data-checked={checked.has(row.key)}
                  >
                    {pickable && (
                      <td>
                        <input
                          id={boxId}
                          type="checkbox"
                          checked={checked.has(row.key)}
                          disabled={row.disabled}
                          onChange={() => toggle(row.key)}
                          aria-label={row.label}
                        />
                      </td>
                    )}
                    <td title={row.path} className={styles.repo}>
                      {cell(
                        <>
                          {row.color !== undefined && (
                            <span
                              className={styles.swatch}
                              style={
                                { '--repo-color': repositoryColor(row.color) } as CSSProperties
                              }
                            />
                          )}
                          {row.name}
                        </>,
                      )}
                    </td>
                    {columns.map((column, at) => (
                      <td
                        key={column.title}
                        title={column.wrap ? undefined : row.cells[at]}
                        className={column.wrap ? styles.wrap : undefined}
                      >
                        {cell(row.cells[at])}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {children}
        <footer>
          {!checked.size && <span role="status">{noneNote ?? t.noneSelected}</span>}
          <Button ref={cancelRef} type="button" onClick={onCancel}>
            {S.confirm.cancel}
          </Button>
          <Button
            type="submit"
            variant="primary"
            className={styles.danger}
            disabled={!checked.size}
          >
            {confirmLabel}
            {pickable && <span aria-hidden="true"> ({checked.size})</span>}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
