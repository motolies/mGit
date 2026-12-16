import { Icon, isImeKey, isPlainEscape, textInputProps } from '@mgit/ui';
import { useId, useRef, useState } from 'react';
import { rovingIndex } from '../../components/roving';
import styles from './FindWindow.module.css';

export interface SuggestInputProps {
  value: string;
  onChange: (value: string) => void;
  /** 입력에 맞는 후보. 비면 목록을 열지 않는다 */
  suggestions: readonly string[];
  /** 접근성 이름과 후보 목록의 이름 */
  label: string;
  listLabel: string;
  placeholder?: string;
  /** 잘못된 값이면 그 까닭 (`aria-invalid` 와 툴팁) */
  invalid?: string;
  disabled?: boolean;
  className?: string;
  /** 값을 확정했을 때 (후보를 고르거나 포커스가 나갔을 때 — 최근 값으로 기억한다) */
  onCommit?: (value: string) => void;
}

/**
 * 후보 목록이 달린 입력칸 (디렉터리·파일 마스크). 글자를 치거나 ↓·펼침 단추로 열고, ↑↓ 로 골라 Enter 로 넣는다. Esc 는 목록만
 * 닫는다. 조합 중인 키는 입력기 몫이다
 */
export function SuggestInput({
  value,
  onChange,
  suggestions,
  label,
  listLabel,
  placeholder,
  invalid,
  disabled,
  className,
  onCommit,
}: SuggestInputProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const shown = open && suggestions.length > 0;
  /** 후보를 넣고 목록을 닫는다 */
  const pick = (item: string) => {
    onChange(item);
    onCommit?.(item);
    setOpen(false);
    setActive(-1);
  };
  return (
    <div className={[styles.suggest, className ?? ''].filter(Boolean).join(' ')}>
      <input
        {...textInputProps}
        ref={input}
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={shown}
        aria-controls={listId}
        aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
        aria-invalid={invalid !== undefined || undefined}
        title={invalid}
        placeholder={placeholder}
        disabled={disabled}
        value={value}
        // 후보와 펼침 단추는 포커스를 가져가지 않으므로, 포커스가 나가면 칸을 떠난 것이다
        onBlur={() => {
          setOpen(false);
          onCommit?.(value);
        }}
        onChange={(event) => {
          onChange(event.target.value);
          setActive(-1);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (isImeKey(event)) return;
          if (shown && isPlainEscape(event)) {
            event.stopPropagation();
            setOpen(false);
            return;
          }
          if (event.key === 'ArrowDown' && !shown) {
            event.preventDefault();
            setOpen(true);
            return;
          }
          if (!shown || event.metaKey || event.ctrlKey || event.altKey) return;
          const item = suggestions[active];
          if (event.key === 'Enter' && item !== undefined) {
            event.preventDefault();
            event.stopPropagation();
            pick(item);
          } else if (event.key !== 'Home' && event.key !== 'End') {
            const next = rovingIndex(event.key, active, suggestions.length, 'vertical', false);
            if (next === null) return;
            event.preventDefault();
            setActive(next);
          }
        }}
      />
      <button
        type="button"
        className={styles.suggestButton}
        aria-label={listLabel}
        title={listLabel}
        tabIndex={-1}
        disabled={disabled || suggestions.length === 0}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          setOpen(!shown);
          input.current?.focus();
        }}
      >
        <Icon name="chevronDown" />
      </button>
      {shown ? (
        <div id={listId} role="listbox" aria-label={listLabel} className={styles.suggestions}>
          {suggestions.map((item, index) => (
            <div
              key={item}
              id={`${listId}-${index}`}
              role="option"
              tabIndex={-1}
              aria-selected={index === active}
              title={item}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(item)}
              onKeyDown={() => {}}
            >
              {item}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
