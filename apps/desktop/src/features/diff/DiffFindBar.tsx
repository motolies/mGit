import { formatShortcut, isImeKey, S, ToolButton, textInputProps } from '@mgit/ui';
import { type Ref, useEffect, useState } from 'react';
import styles from './DiffFindBar.module.css';
import type { DiffFindState } from './use-diff-find';

/** 개수를 읽어 주기까지 기다리는 시간 (ms). 입력·연속 이동 중에는 마지막 것만 읽는다 */
const ANNOUNCE_DELAY_MS = 300;

/**
 * 찾기 줄: 검색어 → `n / 전체` 이동. 모양은 로그의 찾기 줄(`GraphSearch`)과 맞춘다. Esc 는 이 줄을 둔 칸이 받는다. diff 와
 * Markdown 미리보기가 함께 쓰며, 미리보기는 `label` 로 줄의 이름만 바꾼다
 */
export function DiffFindBar({
  label = S.diff.findBar,
  state,
  onChange,
  current,
  total,
  truncated,
  searching = false,
  error = null,
  regex,
  contextOnly,
  onStep,
  onClose,
  inputRef,
}: {
  /** 찾기 줄의 이름 (보조 기술이 읽는다) */
  label?: string;
  state: DiffFindState;
  onChange: (patch: Partial<DiffFindState>) => void;
  /** 현재 일치의 차례 (1부터, 없으면 0) */
  current: number;
  total: number;
  truncated: boolean;
  /** 아직 다 찾지 않았는지 (큰 파일). 그동안에는 "결과 없음" 대신 찾는 중임을 보인다 */
  searching?: boolean;
  /** 찾지 못한 까닭 (잘못된 정규식 등). 있으면 개수 자리에 이 글을 보인다 */
  error?: string | null;
  /** 정규식 켜기/끄기. 주지 않으면 단추가 없다 (diff·미리보기는 글자 그대로만 찾는다) */
  regex?: { on: boolean; onToggle: () => void };
  /** 변경 주변만 보고 있어 접힌 줄은 찾지 않는지 */
  contextOnly: boolean;
  onStep: (direction: 1 | -1) => void;
  onClose: () => void;
  inputRef: Ref<HTMLInputElement>;
}) {
  const none = state.text !== '' && total === 0;
  const noneText = contextOnly ? S.diff.findNoneInContext : S.diff.findNone;
  const found = none ? noneText : S.diff.findPosition(current, total);
  const status =
    state.text === ''
      ? ''
      : (error ??
        (!searching ? found : none ? S.diff.findSearching : `${found} ${S.diff.findSearching}`));
  const [announced, setAnnounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setAnnounced(status), ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <search className={styles.bar} aria-label={label}>
      <input
        {...textInputProps}
        ref={inputRef}
        type="text"
        className={styles.input}
        aria-label={S.diff.findQuery}
        aria-invalid={error !== null || undefined}
        placeholder={S.diff.findQuery}
        value={state.text}
        onChange={(e) => onChange({ text: e.target.value })}
        onKeyDown={(e) => {
          if (isImeKey(e) || e.key !== 'Enter') return;
          e.preventDefault();
          onStep(e.shiftKey ? -1 : 1);
        }}
      />
      {error === null ? (
        <span className={styles.count} aria-hidden="true">
          {none
            ? searching
              ? S.diff.findSearching
              : noneText
            : S.search.count(current - 1, total)}
          {searching && !none ? ` ${S.diff.findSearching}` : ''}
          {truncated ? ` ${S.search.truncated}` : ''}
        </span>
      ) : (
        <span className={styles.error} aria-hidden="true" title={error}>
          {error}
        </span>
      )}
      <span role="status" className={styles.srOnly}>
        {announced}
      </span>
      {/* 찾기 키는 diff 칸이 직접 받는 고정 키다 (`DiffPaneView.handleFindKey`) */}
      <ToolButton
        icon="arrowUp"
        label={S.search.prev}
        title={`${S.search.prev} (${formatShortcut('mod+shift+g')})`}
        disabled={total === 0}
        onClick={() => onStep(-1)}
      />
      <ToolButton
        icon="arrowDown"
        label={S.search.next}
        title={`${S.search.next} (${formatShortcut('mod+g')})`}
        disabled={total === 0}
        onClick={() => onStep(1)}
      />
      <ToolButton
        icon="caseSensitive"
        label={S.find.matchCase}
        pressed={state.caseSensitive}
        onClick={() => onChange({ caseSensitive: !state.caseSensitive })}
      />
      {regex ? (
        <ToolButton icon="regex" label={S.find.regex} pressed={regex.on} onClick={regex.onToggle} />
      ) : null}
      <ToolButton
        icon="close"
        label={S.search.close}
        title={`${S.search.close} (${formatShortcut('escape')})`}
        onClick={onClose}
      />
    </search>
  );
}
