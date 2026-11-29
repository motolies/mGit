import { Icon, isImeKey, isPlainEscape, S } from '@mgit/ui';
import { type KeyboardEvent, useEffect, useRef } from 'react';
import { rovingIndex } from '../../components/roving';
import styles from './FindWindow.module.css';

/**
 * 최근 검색 단추와 목록. 목록은 검색칸 아래, 같은 문서 안에 그린다 — 찾기 창이 OS 창이면 메인 문서의 메뉴 층에 그릴 수 없다.
 * 열면 첫 항목에 포커스를 주고, ↑↓·Enter 로 고른다. Esc·Tab 이나 바깥으로 포커스가 나가면 닫는다
 */
export function QueryHistory({
  open,
  onOpenChange,
  queries,
  onPick,
  onReturn,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  queries: readonly string[];
  onPick: (text: string) => void;
  /** 닫고 검색칸으로 돌아갈 때 */
  onReturn: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const first = menu.current?.querySelector<HTMLElement>('[role="menuitem"]');
    (first ?? menu.current)?.focus();
  }, [open]);
  /** 바깥을 누르면 닫는다 */
  useEffect(() => {
    const doc = root.current?.ownerDocument;
    if (!open || !doc) return;
    const onDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) onOpenChange(false);
    };
    doc.addEventListener('pointerdown', onDown, true);
    return () => doc.removeEventListener('pointerdown', onDown, true);
  }, [open, onOpenChange]);
  /** 목록의 키 */
  const onKeyDown = (event: KeyboardEvent) => {
    if (isImeKey(event)) return;
    if (isPlainEscape(event) || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      onReturn();
      return;
    }
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = items.indexOf(event.target as HTMLElement);
    const next = rovingIndex(event.key, at, items.length, 'vertical', true);
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    items[next]?.focus();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 감싼 상자는 안의 포커스가 나간 것만 본다
    <div
      ref={root}
      className={styles.historyBox}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (open && next && !root.current?.contains(next)) onOpenChange(false);
      }}
    >
      <button
        type="button"
        className={styles.history}
        aria-label={S.find.history}
        aria-haspopup="menu"
        aria-expanded={open}
        title={S.find.history}
        onClick={() => onOpenChange(!open)}
      >
        <Icon name="search" />
        <Icon name="chevronDown" />
      </button>
      {open ? (
        <div
          ref={menu}
          role="menu"
          aria-label={S.find.history}
          tabIndex={-1}
          className={styles.historyMenu}
          onKeyDown={onKeyDown}
        >
          {queries.length === 0 ? (
            <div className={styles.historyEmpty}>{S.find.historyEmpty}</div>
          ) : (
            queries.map((text) => (
              <button
                key={text}
                type="button"
                role="menuitem"
                tabIndex={-1}
                title={text}
                onClick={() => {
                  onOpenChange(false);
                  onPick(text);
                  onReturn();
                }}
              >
                {text}
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
