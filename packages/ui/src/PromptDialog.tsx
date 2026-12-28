import { Fragment, useId, useState } from 'react';
import { Button } from './Button';
import styles from './ConfirmDialog.module.css';
import { DialogItems } from './DialogItems';
import { isImeKey } from './keys';
import { S } from './strings';
import { textInputProps } from './text-input';
import { useNativeDialog } from './use-native-dialog';

/** 입력 필드 하나 */
export interface PromptField {
  key: string;
  label: string;
  type?: 'text' | 'textarea' | 'checkbox' | 'select' | 'password';
  placeholder?: string;
  initial?: string | boolean;
  required?: boolean;
  /** `select` 의 선택지 */
  options?: readonly { value: string; label: string }[];
  /**
   * `checkbox`: 끈 칸 (W19). 체크할 수 없고 늘 빈 칸이며, 확인 결과(`onConfirm` 의 값)에 들지 않는다. 왜 끄는지는
   * `note` 로 보인다
   */
  disabled?: boolean;
  /**
   * 칸 옆에 흐리게 붙는 보조 글자 (끈 칸의 사유 등). 그 칸의 설명(`aria-describedby`)이 된다. `checkbox` 는 글자 옆,
   * `select` 는 고르는 칸 아래에 보인다. 다른 칸에는 그리지 않는다
   */
  note?: string;
  /**
   * 필드 묶음의 제목 (W19). 같은 제목이 이어지는 필드를 제목이 있는 구획(`fieldset`)으로 묶는다 — 옵션 칸과 대상 목록을
   * 나눌 때. 없으면 묶지 않는다 (지금까지의 모양)
   */
  group?: string;
  /**
   * 입력을 실제로 쓸 값으로 다듬는 규칙 (글자 칸, 예: branch 이름 정규화). 주면 확인 결과에 다듬은 값을 넣고, 다듬은
   * 값이 입력(앞뒤 공백 제외)과 다를 때만 칸 아래에 `preview(다듬은 값)` 을 보인다. 없으면 입력 그대로 (지금까지의 동작)
   */
  normalize?: PromptNormalize;
  /**
   * 글자 칸의 제안 목록 (최근 입력 등). 칸에 붙은 네이티브 목록(`<datalist>`)으로 보여 입력하거나 고를 수 있다. 비었으면
   * 붙이지 않는다
   */
  suggestions?: readonly string[];
}

/** 입력 다듬기 규칙 (`PromptField.normalize`) */
export interface PromptNormalize {
  /** 입력 → 실제로 쓸 값 */
  apply: (value: string) => string;
  /** 다듬은 값의 미리보기 글자 (예: `만들 이름: feature-x`) */
  preview: (normalized: string) => string;
}

/**
 * 칸 아래에 보일 다듬은 값 미리보기. 규칙이 없거나, 다듬은 값이 비었거나, 입력에서 앞뒤 공백만 뺀 것과 같으면 null —
 * 끝에 공백을 막 친 순간마다 미리보기가 깜박이지 않게 한다 (앞뒤 공백은 늘 지워진다)
 */
export function normalizedPreview(field: PromptField, value: string | boolean | undefined) {
  if (!field.normalize || typeof value !== 'string') {
    return null;
  }
  const normalized = field.normalize.apply(value);
  return normalized === '' || normalized === value.trim()
    ? null
    : field.normalize.preview(normalized);
}

/** 여러 줄 칸(`textarea`)이 처음 열릴 때의 최소·최대 줄 수 */
const TEXTAREA_MIN_ROWS = 6;
const TEXTAREA_MAX_ROWS = 16;

/**
 * 여러 줄 칸의 처음 높이(줄 수). 처음 값의 줄 수에 입력할 여유 한 줄을 더해 최소~최대로 자른다 — commit 메시지를
 * 고칠 때 늘리지 않아도 전체가 보이게. 입력 중에는 다시 계산하지 않는다 (사용자가 손잡이로 정한 높이와 다투지 않게)
 */
export function textareaRows(initial: string | boolean | undefined): number {
  const lines = typeof initial === 'string' && initial !== '' ? initial.split('\n').length : 0;
  return Math.min(TEXTAREA_MAX_ROWS, Math.max(TEXTAREA_MIN_ROWS, lines + 1));
}

/** 지금 값이 확인할 수 없는 사유를 돌려주는 검증 함수. 확인할 수 있으면 null */
export type PromptValidate = (values: Readonly<Record<string, string | boolean>>) => string | null;

export interface PromptDialogProps {
  open: boolean;
  title: string;
  /** 제목 아래 설명 */
  message?: string;
  /** 영향 범위 목록 (tag 이름 등). 설명 아래에 20개까지 보이고 나머지는 "외 N개" (`ConfirmDialog` 와 같은 모양) */
  items?: readonly string[];
  expandableItems?: boolean;
  fields: readonly PromptField[];
  confirmLabel?: string;
  /**
   * 되돌릴 수 없는 작업이면 확인 단추를 빨갛게 하고, 체크 칸에서 Enter 를 눌러도 제출하지 않는다 — 칸을 고르다 실수로
   * 실행하지 않게. 기본은 false (지금까지의 동작)
   */
  danger?: boolean;
  /** 확인 외의 두 번째 선택지. 입력값 없이 바로 실행된다 */
  secondaryLabel?: string;
  onSecondary?: () => void;
  /**
   * 필드를 넘는 검증 (W19, 예: 대상 저장소를 하나 이상 체크). 사유를 돌려주면 확인 단추를 끄고 단추 옆에 사유를 보인다
   */
  validate?: PromptValidate;
  /**
   * 지금 값에 따른 경고 한 줄 (막지 않는다 — 예: tag 지울 곳에서 "다시 생길 수 있습니다"). 단추 줄 위에 보인다. 없으면
   * 그리지 않는다 (지금까지의 모양)
   */
  notice?: (values: Readonly<Record<string, string | boolean>>) => string | null;
  /** 여러 줄 칸이 없어도 폭을 넓게 정한다 (체크 줄이 긴 목록). 기본은 false — 여러 줄 칸이 있을 때만 넓다 */
  wide?: boolean;
  /**
   * 묶음 목록이 내용만큼 자라고 창 높이까지 쓴다 (대상이 많은 체크 목록). 창이 낮으면 목록만 스크롤하고 제목·설명·단추는
   * 남는다. 묶음이 있는 대화상자는 주지 않아도 늘 이렇게 그린다 — 목록이 창에 들어가는 만큼 다 보인다
   */
  tallList?: boolean;
  onConfirm: (values: Record<string, string | boolean>) => void;
  onCancel: () => void;
}

/** 필드 묶음 하나: 제목(묶지 않은 필드는 null)과 그 안의 필드 (전체 목록에서의 차례 포함) */
export interface PromptFieldSegment {
  group: string | null;
  fields: { field: PromptField; index: number }[];
}

/** 필드를 차례대로 묶는다: 같은 묶음 제목이 이어지는 필드를 한 묶음으로, 제목이 없는 필드는 하나씩 (순서 유지) */
export function promptSegments(fields: readonly PromptField[]): PromptFieldSegment[] {
  const segments: PromptFieldSegment[] = [];
  fields.forEach((field, index) => {
    const group = field.group ?? null;
    const last = segments[segments.length - 1];
    if (group !== null && last && last.group === group) {
      last.fields.push({ field, index });
    } else {
      segments.push({ group, fields: [{ field, index }] });
    }
  });
  return segments;
}

/**
 * 묶음의 전체 선택·해제가 바꿀 체크 칸의 키: 켜진(끄지 않은) 체크 칸만이다. 위험한 대화상자(`danger`, tag 지울 곳 등)나
 * 그런 칸이 2개 미만인 묶음은 빈 목록이다 — 단추를 그리지 않는다 (지울 곳을 한 번에 다 고르지 않게, 칸 하나는 그냥 누른다)
 */
export function groupToggleKeys(
  fields: readonly { field: PromptField }[],
  danger: boolean,
): string[] {
  if (danger) {
    return [];
  }
  const keys = fields
    .filter(({ field }) => field.type === 'checkbox' && !field.disabled)
    .map(({ field }) => field.key);
  return keys.length >= 2 ? keys : [];
}

/** 필드의 처음 값. 끈 체크 칸은 초깃값과 상관없이 빈 칸이다 */
function initialValue(f: PromptField): string | boolean {
  if (f.type === 'checkbox' && f.disabled) {
    return false;
  }
  return f.initial ?? (f.type === 'checkbox' ? false : '');
}

/** 필드들의 처음 값 (열 때·열린 채 필드 내용이 바뀔 때 채운다) */
function initialValues(fields: readonly PromptField[]): Record<string, string | boolean> {
  return Object.fromEntries(fields.map((f) => [f.key, initialValue(f)]));
}

/**
 * 확인 결과로 넘길 값: 끈 칸의 값은 뺀다 (체크할 수 없던 것은 고른 것이 아니다). 다듬기 규칙(`normalize`)이 있는 글자
 * 칸은 다듬은 값을 넣는다
 */
export function promptResult(
  fields: readonly PromptField[],
  values: Readonly<Record<string, string | boolean>>,
): Record<string, string | boolean> {
  const off = new Set(fields.filter((f) => f.disabled).map((f) => f.key));
  const rules = new Map(fields.flatMap((f) => (f.normalize ? [[f.key, f.normalize]] : [])));
  return Object.fromEntries(
    Object.entries(values)
      .filter(([key]) => !off.has(key))
      .map(([key, value]) => {
        const rule = rules.get(key);
        return [key, rule && typeof value === 'string' ? rule.apply(value) : value];
      }),
  );
}

/**
 * 검증 함수: `keys` 의 체크 칸이 하나도 체크되지 않았으면 `reason` (대상 목록을 다 풀면 확인을 끈다 — 빈 대상이 "전부"로
 * 가지 않게)
 */
export function requireChecked(keys: readonly string[], reason: string): PromptValidate {
  return (values) => (keys.some((key) => values[key] === true) ? null : reason);
}

/** 이름·메시지 등을 입력받는 대화상자. `ConfirmDialog` 와 같은 네이티브 `<dialog>` */
export function PromptDialog({
  open,
  title,
  message,
  items,
  expandableItems,
  fields,
  confirmLabel,
  danger = false,
  secondaryLabel,
  onSecondary,
  validate,
  notice,
  wide = false,
  tallList = false,
  onConfirm,
  onCancel,
}: PromptDialogProps) {
  const { ref, dialogProps } = useNativeDialog(open, onCancel);
  const titleId = useId();
  const messageId = useId();
  // 호출자가 인라인 배열을 넘겨도 입력 중에 값이 지워지지 않게 내용으로 비교한다
  const fieldsKey = JSON.stringify(fields.map((f) => [f.key, f.type, f.initial, f.disabled]));
  // 열 때와 열린 채 필드 내용이 바뀔 때 처음 값으로 되돌린다. 효과가 아니라 렌더 중에 맞춰(React 는 이 렌더를 버리고
  // 곧바로 다시 그린다) 열린 첫 화면부터 처음 값이 보인다 — 효과에서 채우면 빈 값으로 열린 화면이 한 번 그려진다.
  // 닫을 때는 값을 그대로 두고 표지만 바꾼다
  const resetKey = open ? fieldsKey : null;
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    open ? initialValues(fields) : {},
  );
  const [valuesFor, setValuesFor] = useState<string | null>(resetKey);
  if (valuesFor !== resetKey) {
    setValuesFor(resetKey);
    if (open) {
      setValues(initialValues(fields));
    }
  }

  const filled = fields.every((f) => {
    if (!f.required || f.type === 'checkbox') {
      return true;
    }
    const v = values[f.key];
    return typeof v === 'string' && v.trim() !== '';
  });
  const invalid = validate ? validate(values) : null;
  const valid = filled && invalid === null;
  const warning = notice ? notice(values) : null;
  // 여러 줄 칸이 있거나 부르는 쪽이 정하면 대화상자 폭을 넓게 정한다 (아니면 내용 폭에 맞추는 지금 모양)
  const sizedWide = wide || fields.some((f) => f.type === 'textarea');

  /** 묶음의 켜진 체크 칸(`keys`)을 모두 체크하거나 모두 푼다. 끈 칸은 건드리지 않는다 (늘 빈 칸) */
  const setGroup = (keys: readonly string[], checked: boolean) =>
    setValues((prev) => ({ ...prev, ...Object.fromEntries(keys.map((k) => [k, checked])) }));

  /**
   * 묶음 제목 줄 오른쪽의 체크한 수와 전체 선택·해제 단추 (legend 밖 — 묶음의 이름에 섞이지 않게). 바꿀 칸이 없으면 그리지 않는다.
   * `type="button"` 이라 제출하지 않는다
   */
  const renderGroupTools = (segment: PromptFieldSegment) => {
    const keys = groupToggleKeys(segment.fields, danger);
    const boxes = segment.fields.filter(({ field }) => field.type === 'checkbox');
    // 체크 칸이 2개 이상이면 지금 체크한 수를 보인다 (스크롤에 가린 칸까지 센다). 단추가 없는 묶음에도 보인다
    const count =
      boxes.length >= 2 ? boxes.filter(({ field }) => values[field.key] === true).length : null;
    if (keys.length === 0 && count === null) {
      return null;
    }
    return (
      <div className={styles.groupTools}>
        {count !== null ? (
          <span className={styles.groupCount} aria-live="polite">
            {S.selection.checked(count)}
          </span>
        ) : null}
        {keys.length === 0 ? null : (
          <>
            <button type="button" className={styles.groupTool} onClick={() => setGroup(keys, true)}>
              {S.selection.all}
            </button>
            <button
              type="button"
              className={styles.groupTool}
              onClick={() => setGroup(keys, false)}
            >
              {S.selection.none}
            </button>
          </>
        )}
      </div>
    );
  };

  /** 필드 하나 (`index` 는 전체 목록에서의 차례 — 첫 입력 칸이 포커스를 받는다) */
  const renderField = (f: PromptField, index: number) => {
    const id = `pf-${f.key}`;
    const noteId = `${id}-note`;
    const previewId = `${id}-preview`;
    const listId = `${id}-suggestions`;
    const suggestions = f.suggestions ?? [];
    // 다듬은 값 미리보기 (글자 칸만). 입력 칸의 설명이 되고, 칸의 이름에 섞이지 않게 label 밖 바로 아래에 둔다
    const preview =
      f.type === undefined || f.type === 'text' ? normalizedPreview(f, values[f.key]) : null;
    return (
      <Fragment key={f.key}>
        <label
          className={styles.field}
          htmlFor={id}
          data-disabled={f.disabled ? 'true' : undefined}
        >
          {f.type === 'checkbox' ? (
            <span className={styles.checkRow}>
              <input
                id={id}
                type="checkbox"
                disabled={f.disabled}
                aria-describedby={f.note ? noteId : undefined}
                checked={!f.disabled && values[f.key] === true}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.checked })}
                onKeyDown={(e) => {
                  // 위험한 대화상자: 체크 칸의 Enter 는 폼 제출(암묵적 제출)로 가지 않는다. keydown 을 막으면 제출을
                  // 일으키는 keypress 가 나오지 않는다. 칸 토글은 Space, 실행은 확인 단추로만 한다
                  if (danger && e.key === 'Enter') {
                    e.preventDefault();
                  }
                }}
              />
              {/* 글자와 보조 글자를 한 흐름에 두어, 길면 칸 오른쪽에서 줄을 바꾼다 (사이의 `wbr` 은 줄 바꿀 자리) */}
              <span className={styles.checkText}>
                {f.note ? (
                  <>
                    <span className={styles.checkLabel}>{f.label}</span>
                    <wbr />
                    <span id={noteId} className={styles.note}>
                      {f.note}
                    </span>
                  </>
                ) : (
                  f.label
                )}
              </span>
            </span>
          ) : (
            <>
              <span className={styles.label}>{f.label}</span>
              {f.type === 'select' ? (
                <select
                  id={id}
                  className={styles.input}
                  aria-describedby={f.note ? noteId : undefined}
                  value={typeof values[f.key] === 'string' ? (values[f.key] as string) : ''}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                >
                  {(f.options ?? []).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : f.type === 'textarea' ? (
                <textarea
                  {...textInputProps}
                  id={id}
                  className={`${styles.input} ${styles.textarea}`}
                  rows={textareaRows(f.initial)}
                  placeholder={f.placeholder}
                  value={typeof values[f.key] === 'string' ? (values[f.key] as string) : ''}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                />
              ) : (
                <input
                  {...textInputProps}
                  id={id}
                  type={f.type === 'password' ? 'password' : 'text'}
                  className={styles.input}
                  // biome-ignore lint/a11y/noAutofocus: 대화상자의 첫 입력 칸이다 (필드를 함수로 그려 린트가 <dialog> 조상을 보지 못한다)
                  autoFocus={index === 0}
                  list={suggestions.length > 0 && f.type !== 'password' ? listId : undefined}
                  placeholder={f.placeholder}
                  aria-describedby={preview ? previewId : undefined}
                  value={typeof values[f.key] === 'string' ? (values[f.key] as string) : ''}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                  onKeyDown={(e) => {
                    // 한글 조합 중 Enter 는 제출로 보지 않는다 (PoC-4)
                    if (e.key === 'Enter' && isImeKey(e)) {
                      e.preventDefault();
                    }
                  }}
                />
              )}
            </>
          )}
        </label>
        {/* 글자 칸의 제안 목록 (네이티브 자동 완성 목록) */}
        {suggestions.length > 0 && (f.type === undefined || f.type === 'text') ? (
          <datalist id={listId}>
            {suggestions.map((item) => (
              <option key={item} value={item} />
            ))}
          </datalist>
        ) : null}
        {/* 고르는 칸의 보조 글자: 칸의 이름에 섞이지 않게 label 밖 바로 아래에 두고 설명으로 잇는다 */}
        {f.type === 'select' && f.note ? (
          <span id={noteId} className={styles.fieldNote}>
            {f.note}
          </span>
        ) : null}
        {preview ? (
          <span id={previewId} className={styles.preview} data-role="normalized-preview">
            {preview}
          </span>
        ) : null}
      </Fragment>
    );
  };

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      data-size={sizedWide ? 'wide' : undefined}
      data-list={tallList || fields.some((f) => f.group != null) ? 'tall' : undefined}
      // 제목이 대화상자의 이름, 설명이 설명이 된다 (W19 ③)
      aria-labelledby={titleId}
      aria-describedby={message ? messageId : undefined}
      {...dialogProps}
    >
      <form
        method="dialog"
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) {
            onConfirm(promptResult(fields, values));
          }
        }}
      >
        <h2 id={titleId} className={styles.title}>
          {title}
        </h2>
        {message ? (
          <p id={messageId} className={styles.message}>
            {message}
          </p>
        ) : null}
        <DialogItems items={items} expandable={expandableItems} />
        {promptSegments(fields).flatMap((segment) =>
          segment.group === null
            ? segment.fields.map(({ field, index }) => renderField(field, index))
            : [
                <fieldset key={`group:${segment.fields[0]?.field.key}`} className={styles.group}>
                  <legend className={styles.groupTitle}>{segment.group}</legend>
                  {renderGroupTools(segment)}
                  <div className={styles.groupBody}>
                    {segment.fields.map(({ field, index }) => renderField(field, index))}
                  </div>
                </fieldset>,
              ],
        )}
        {warning ? (
          <p className={styles.notice} role="status">
            {warning}
          </p>
        ) : null}
        <div className={styles.actions}>
          {invalid !== null ? (
            <span className={styles.invalid} role="status">
              {invalid}
            </span>
          ) : null}
          <Button type="button" onClick={onCancel}>
            {S.confirm.cancel}
          </Button>
          {secondaryLabel && onSecondary ? (
            <Button type="button" onClick={onSecondary}>
              {secondaryLabel}
            </Button>
          ) : null}
          <Button
            type="submit"
            variant="primary"
            className={danger ? styles.danger : undefined}
            disabled={!valid}
          >
            {confirmLabel ?? S.confirm.ok}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
