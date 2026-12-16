import {
  Button,
  formatShortcut,
  isImeKey,
  isPlainEscape,
  normalizeShortcut,
  S,
  shortcutFromEvent,
  textInputProps,
} from '@mgit/ui';
import { useEffect, useState } from 'react';
import type { Action } from '../../actions';
import { type CommandScope, shortcutsConflict } from '../../command-keymap';
import styles from './ShortcutsDialog.module.css';

/** 저장된 키와 분리한 초안으로 실제 적용 키를 계산한다. 없는 항목과 null을 구별한다. */
export function draftActions(
  actions: readonly Action[],
  draft: Record<string, string | null>,
): Action[] {
  return actions.map((action) => {
    const shortcut = Object.hasOwn(draft, action.id) ? draft[action.id] : action.defaultShortcut;
    const { shortcut: _previous, ...rest } = action;
    return shortcut ? { ...rest, shortcut } : rest;
  });
}

/** 함께 활성화되는 영역에서 같은 키를 쓰는 동작이 하나라도 있는지 (경고·저장 판단의 바탕) */
export function hasShortcutConflicts(actions: readonly Action[]): boolean {
  return conflictPairs(actions).size > 0;
}

/** 충돌하는 두 동작의 쌍을 열쇠(두 id 와 정규화한 키)로 모은다. 같은 두 동작이 다른 키로 겹치면 다른 충돌이다 */
function conflictPairs(actions: readonly Action[]): Set<string> {
  const pairs = new Set<string>();
  actions.forEach((action, index) => {
    for (const other of actions.slice(index + 1)) {
      if (shortcutsConflict(action, other)) {
        const ids = [action.id, other.id].sort().join(' ');
        pairs.add(`${ids} ${normalizeShortcut(action.shortcut ?? '')}`);
      }
    }
  });
  return pairs;
}

/**
 * 이번 편집으로 새로 생긴 충돌이 있는지 (S5 — 이것만 저장을 막는다). 이미 저장된 재지정과 새 기본값이 겹친 충돌(이어받은
 * 충돌)은 경고로만 보인다 — 사용자가 만들지 않은 충돌 때문에 언어 같은 일반 설정이나 다른 단축키를 저장하지 못하는 일이
 * 없게 한다. 겹친 키는 실행할 때 사용자 키가 먼저다 (`matchingAction`)
 */
export function hasNewShortcutConflicts(
  actions: readonly Action[],
  saved: Record<string, string | null>,
  draft: Record<string, string | null>,
): boolean {
  const inherited = conflictPairs(draftActions(actions, saved));
  return [...conflictPairs(draftActions(actions, draft))].some((pair) => !inherited.has(pair));
}

/** 적용 영역 이름 (명령 레지스트리의 영역과 하나씩 맞춘다 — 영역을 더하면 여기서 타입 오류가 난다, R6) */
const SCOPE_LABEL: Readonly<Record<CommandScope, () => string>> = {
  global: () => S.shortcuts.scopeGlobal,
  project: () => S.shortcuts.scopeProject,
  log: () => S.shortcuts.scopeLog,
  files: () => S.shortcuts.scopeFiles,
  diff: () => S.shortcuts.scopeDiff,
  commit: () => S.shortcuts.scopeCommit,
  branch: () => S.shortcuts.scopeBranch,
  editor: () => S.shortcuts.scopeEditor,
  history: () => S.shortcuts.scopeHistory,
};

/** 동작의 적용 영역 이름. 영역이 없으면 앱 전체다 */
function scopeLabel(scope: Action['scope']): string {
  return SCOPE_LABEL[scope ?? 'global']();
}

/** 기본 키의 출처 이름. 기본 키가 없는 동작은 출처를 보이지 않는다 */
function originLabel(origin: Action['origin']): string | null {
  return origin === 'intellij' ? 'IntelliJ' : origin === 'mgit' ? 'mGit' : null;
}

/** 통합 설정 안의 단축키 편집기. 명시적으로 기록 중인 단추만 키를 받아 초안을 바꾼다. */
export function ShortcutSettings({
  actions,
  draft,
  onChange,
  active,
}: {
  actions: readonly Action[];
  draft: Record<string, string | null>;
  onChange: (draft: Record<string, string | null>) => void;
  active: boolean;
}) {
  const [query, setQuery] = useState('');
  const [recording, setRecording] = useState<string | null>(null);
  useEffect(() => {
    if (!active) setRecording(null);
  }, [active]);
  const t = S.shortcuts;
  const effective = draftActions(actions, draft);
  const search = query.trim().toLocaleLowerCase();
  const filtered = effective.filter((action) =>
    [
      action.title,
      action.shortcut ?? '',
      action.shortcut ? formatShortcut(action.shortcut) : '',
      S.palette.groups[action.group],
    ]
      .join(' ')
      .toLocaleLowerCase()
      .includes(search),
  );
  const groups = Object.keys(S.palette.groups) as Action['group'][];
  return (
    <div className={styles.shortcutPanel}>
      <p className={styles.hint}>{t.hint}</p>
      <div className={styles.header}>
        <input
          {...textInputProps}
          type="search"
          className={styles.search}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={t.search}
          placeholder={t.search}
        />
        <Button
          onClick={() => {
            setRecording(null);
            onChange({});
          }}
        >
          {t.resetAll}
        </Button>
      </div>
      <div className={styles.list}>
        {groups.map((group) => {
          const items = filtered.filter((action) => action.group === group);
          return items.length ? (
            <section key={group} aria-label={S.palette.groups[group]}>
              <h3 className={styles.group}>{S.palette.groups[group]}</h3>
              <ul className={styles.groupList}>
                {items.map((action) => {
                  const overridden = Object.hasOwn(draft, action.id);
                  const conflicts = effective.filter(
                    (other) => other.id !== action.id && shortcutsConflict(action, other),
                  );
                  const capturing = recording === action.id;
                  const origin = originLabel(action.origin);
                  return (
                    <li
                      key={action.id}
                      className={styles.item}
                      data-conflict={conflicts.length > 0}
                    >
                      <div className={styles.description}>
                        <span className={styles.name}>{action.title}</span>
                        <small className={styles.hint}>
                          {scopeLabel(action.scope)} · {origin ? `${origin} · ` : ''}
                          {draft[action.id] === null
                            ? t.disabled
                            : overridden
                              ? t.custom
                              : t.default}
                        </small>
                        {conflicts.length ? (
                          <small className={styles.error}>
                            {t.conflict(conflicts.map((other) => other.title).join(', '))}
                          </small>
                        ) : null}
                      </div>
                      <kbd className={styles.key}>
                        {action.shortcut ? formatShortcut(action.shortcut) : t.none}
                      </kbd>
                      <Button
                        aria-label={`${action.title}: ${t.change}`}
                        aria-pressed={capturing}
                        data-key-recording={capturing || undefined}
                        onClick={(event) => {
                          // WebKit(macOS 앱)은 단추를 눌러도 포커스를 주지 않는다. 포커스가 없으면 키가 이 단추에 오지 않아
                          // 아무 키도 기록되지 않고, Esc 는 기록 취소가 아니라 설정 창을 닫는다
                          event.currentTarget.focus();
                          setRecording(capturing ? null : action.id);
                        }}
                        onBlur={() => setRecording(null)}
                        onKeyDown={(event) => {
                          if (!capturing) return;
                          if (event.key === 'Tab') {
                            setRecording(null);
                            return;
                          }
                          event.preventDefault();
                          event.stopPropagation();
                          // 맨 Esc 는 기록 취소, 수정키가 붙은 Esc(⇧Esc 등)는 키로 기록한다
                          if (isPlainEscape(event)) {
                            setRecording(null);
                            return;
                          }
                          if (isImeKey(event)) return;
                          const shortcut = shortcutFromEvent(event);
                          if (shortcut) {
                            onChange({ ...draft, [action.id]: shortcut });
                            setRecording(null);
                          }
                        }}
                      >
                        {capturing ? t.recording : t.change}
                      </Button>
                      <Button
                        aria-label={`${action.title}: ${t.clear}`}
                        onClick={() => onChange({ ...draft, [action.id]: null })}
                      >
                        {t.clear}
                      </Button>
                      <Button
                        aria-label={`${action.title}: ${t.reset}`}
                        disabled={!overridden}
                        onClick={() => {
                          const next = { ...draft };
                          delete next[action.id];
                          onChange(next);
                        }}
                      >
                        {t.reset}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null;
        })}
      </div>
    </div>
  );
}
