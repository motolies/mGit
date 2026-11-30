import { Button, Icon, isImeKey, S } from '@mgit/ui';
import { type Ref, useEffect, useState } from 'react';
import styles from './DiffFindBar.module.css';
import type { DiffFindState } from './use-diff-find';

/** 개수를 읽어 주기까지 기다리는 시간 (ms). 입력·연속 이동 중에는 마지막 것만 읽는다 */
const ANNOUNCE_DELAY_MS = 300;

/** diff 찾기 줄: 검색어 → `n / 전체` 이동. 모양은 로그의 찾기 줄(`GraphSearch`)과 맞춘다. Esc 는 diff 칸이 받는다 */
export function DiffFindBar({
  state,
  onChange,
  current,
  total,
  truncated,
  contextOnly,
  onStep,
  onClose,
  inputRef,
}: {
  state: DiffFindState;
  onChange: (patch: Partial<DiffFindState>) => void;
  /** 현재 일치의 차례 (1부터, 없으면 0) */
  current: number;
  total: number;
  truncated: boolean;
  /** 변경 주변만 보고 있어 접힌 줄은 찾지 않는지 */
  contextOnly: boolean;
  onStep: (direction: 1 | -1) => void;
  onClose: () => void;
  inputRef: Ref<HTMLInputElement>;
}) {
  const none = state.text !== '' && total === 0;
  const noneText = contextOnly ? S.diff.findNoneInContext : S.diff.findNone;
  const status = state.text === '' ? '' : none ? noneText : S.diff.findPosition(current, total);
  const [announced, setAnnounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setAnnounced(status), ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <search className={styles.bar} aria-label={S.diff.findBar}>
      <input
        ref={inputRef}
        type="text"
        className={styles.input}
        aria-label={S.diff.findQuery}
        placeholder={S.diff.findQuery}
        spellCheck={false}
        value={state.text}
        onChange={(e) => onChange({ text: e.target.value })}
        onKeyDown={(e) => {
          if (isImeKey(e) || e.key !== 'Enter') return;
          e.preventDefault();
          onStep(e.shiftKey ? -1 : 1);
        }}
      />
      <span className={styles.count} aria-hidden="true">
        {none ? noneText : S.search.count(current - 1, total)}
        {truncated ? ` ${S.search.truncated}` : ''}
      </span>
      <span role="status" className={styles.srOnly}>
        {announced}
      </span>
      <Button size="compact" disabled={total === 0} onClick={() => onStep(-1)}>
        {S.search.prev}
      </Button>
      <Button size="compact" disabled={total === 0} onClick={() => onStep(1)}>
        {S.search.next}
      </Button>
      <Button
        size="compact"
        variant={state.caseSensitive ? 'primary' : undefined}
        aria-label={S.find.matchCase}
        title={S.find.matchCase}
        aria-pressed={state.caseSensitive}
        onClick={() => onChange({ caseSensitive: !state.caseSensitive })}
      >
        <Icon name="caseSensitive" />
      </Button>
      <Button size="compact" onClick={onClose}>
        {S.search.close}
      </Button>
    </search>
  );
}
