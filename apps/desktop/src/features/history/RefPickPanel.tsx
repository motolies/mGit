// ref 고르기의 안쪽: 검색칸(combobox)과 목록(listbox), 직접 입력 확인. 비교 화면의 기준·대상 칸(`RefPicker` 의 팝오버)과
// 브랜치 비교 선택 창(`CompareBranchDialog`)이 함께 쓴다. 무엇을 보일지(`sections`)와 고른 뒤의 일(`onPick`)은 부르는 쪽이
// 정한다. 그려지는 동안이 곧 열려 있는 동안이다 — 사라지면 진행 중인 확인의 결과를 버린다.
import { Icon, type IconName, isImeKey, S, textInputProps } from '@mgit/ui';
import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useWorkWindow } from '../../work-context';
import styles from './RefPicker.module.css';
import {
  branchPointBase,
  filterRefSections,
  type RefDescription,
  type RefOption,
  type RefPickerLocal,
  type RefPickKind,
  type RefSection,
  splitRefName,
} from './ref-picker-model';

/** 종류별 아이콘 (모양이 종류를 전하고 색은 보조다) */
export const KIND_ICON: Record<RefPickKind, IconName> = {
  local: 'branch',
  remote: 'remote',
  tag: 'tag',
  head: 'head',
  commit: 'commit',
  expression: 'commit',
  workingTree: 'project',
};

/** "입력한 값 사용" 줄의 활성 키 (ref 값과 겹치지 않는다) */
export const TYPED_KEY = '\u0000typed';

/** 목록의 한 줄: ref 항목 또는 "입력한 값 사용" 줄 */
type Row =
  | { key: string; kind: 'option'; option: RefOption; section: string }
  | { key: typeof TYPED_KEY; kind: 'typed'; text: string };

/** 접근성 이름의 종류 글자. HEAD·현재 로컬 내용은 이름이 곧 종류라 비우고, 현재 브랜치는 로컬 브랜치다 */
export function kindWord(description: RefDescription): string {
  const kinds = S.comparison.refPicker.kind;
  if (description.kind === 'workingTree') return '';
  if (description.kind === 'head') return description.current ? kinds.local : '';
  return kinds[description.kind];
}

/** 목록용 이름 조각: `/` 마다 나눈다. 키는 이름 안의 글자 위치, `slash` 는 뒤에 `/` 가 붙는지 */
function nameSegments(name: string): { at: number; text: string; slash: boolean }[] {
  const out: { at: number; text: string; slash: boolean }[] = [];
  let at = 0;
  for (const text of name.split('/')) {
    out.push({ at, text, slash: at + text.length < name.length });
    at += text.length + 1;
  }
  return out;
}

/**
 * 이름. 닫힌 칸(`full` 아님)은 마지막 `/` 앞부분이 먼저 줄어드는 가운데 말줄임이고, 열린 목록(`full`)은 이름 전체를 보이며
 * 한 줄에 안 들어가면 `/` 뒤에서 줄을 바꾼다 (`<wbr>`). 해시·식은 고정폭
 */
export function RefName({
  name,
  mono,
  full = false,
}: {
  name: string;
  mono: boolean;
  full?: boolean;
}) {
  if (full) {
    return (
      <span className={styles.fullName} data-mono={mono ? 'true' : undefined}>
        {nameSegments(name).map((segment) => (
          <Fragment key={segment.at}>
            {segment.text}
            {segment.slash ? (
              <>
                /<wbr />
              </>
            ) : null}
          </Fragment>
        ))}
      </span>
    );
  }
  const { head, tail } = splitRefName(name);
  return (
    <span className={styles.name} data-mono={mono ? 'true' : undefined}>
      <span className={styles.nameHead}>{head}</span>
      {tail ? <span className={styles.nameTail}>{tail}</span> : null}
    </span>
  );
}

export interface RefPickPanelProps {
  /** 고르는 것의 이름 (검색칸·목록의 접근성 이름) */
  label: string;
  /** 보일 묶음과 순서 */
  sections: readonly RefSection[];
  /** 지금 값에 해당하는 항목 (체크 표시). 없으면 null */
  chosenKey?: string | null;
  /** 지금 값. 같은 글자를 직접 입력해 고르면 확인 없이 그대로 돌려준다 */
  value?: string;
  /** "현재 로컬 내용" 줄의 흐린 글자에 쓴다 (그 줄을 `sections` 에 넣었을 때) */
  local?: RefPickerLocal;
  /** 처음 검색어와 활성 항목. 활성 항목이 없으면 첫 줄이다 */
  initialQuery?: string;
  initialActive?: string | null;
  /** 검색칸. 언제 포커스를 줄지는 부르는 쪽이 정한다 */
  inputRef: RefObject<HTMLInputElement | null>;
  /** 직접 입력한 값을 확인한다 (`resolveRevision`). 실패하면 reject 한다 */
  verify: (text: string) => Promise<void>;
  /** 값을 골랐다. 목록 항목은 고르는 즉시, 직접 입력은 확인에 성공한 뒤 부른다. 닫는 것은 부르는 쪽 몫이다 */
  onPick: (value: string) => void;
}

/**
 * ref 고르기의 검색칸과 목록. ↑↓ 는 양끝에서 멈추고, Home·End 는 검색어가 비었을 때만 목록 끝으로 간다. Enter·클릭으로
 * 고르고, 목록에 없는 커밋·식은 "입력한 값 사용" 줄을 골라 `verify` 로 확인한 뒤 고른다(실패하면 열어 둔 채 오류). 활성
 * 항목은 값으로 기억해 목록이 바뀌어도 같은 항목에 머문다
 */
export function RefPickPanel({
  label,
  sections,
  chosenKey = null,
  value,
  local,
  initialQuery = '',
  initialActive = null,
  inputRef,
  verify,
  onPick,
}: RefPickPanelProps) {
  const { document } = useWorkWindow().window;
  const t = S.comparison.refPicker;
  const baseId = useId();
  const listId = `${baseId}-list`;
  const errorId = `${baseId}-error`;
  const [query, setQuery] = useState(initialQuery);
  const [activeKey, setActiveKey] = useState<string | null>(initialActive);
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // 확인의 차례. 고쳐 쓰거나 패널이 사라지면 올려서 늦게 온 결과를 버린다
  const verifyToken = useRef(0);
  const filtered = useMemo(() => filterRefSections(sections, query), [sections, query]);
  const rows = useMemo<Row[]>(() => {
    const typed: Row[] = filtered.typed
      ? [{ key: TYPED_KEY, kind: 'typed', text: filtered.typed.text }]
      : [];
    const options: Row[] = filtered.sections.flatMap((section) =>
      section.options.map((option) => ({
        key: option.value,
        kind: 'option' as const,
        option,
        section: section.id,
      })),
    );
    return filtered.typed?.first ? [...typed, ...options] : [...options, ...typed];
  }, [filtered]);
  const activeIndex = Math.max(
    0,
    rows.findIndex((row) => row.key === activeKey),
  );
  const active = rows[activeIndex] ?? null;
  const rowId = (index: number) => `${baseId}-row-${index}`;

  // 처음 그린 뒤 활성 항목이 보이게 한다
  // biome-ignore lint/correctness/useExhaustiveDependencies: 처음 한 번만 본다
  useEffect(() => {
    document.getElementById(rowId(activeIndex))?.scrollIntoView?.({ block: 'nearest' });
    return () => {
      verifyToken.current += 1;
    };
  }, []);

  /** 줄 하나를 고른다: 일반 ref 는 바로, 분기점과 직접 입력은 확인한 뒤 (실패면 열어 둔 채 오류를 보인다) */
  const pick = (row: Row | null) => {
    if (!row || checking) return;
    if (row.kind === 'option' && !branchPointBase(row.option.value)) {
      onPick(row.option.value);
      return;
    }
    const text = row.kind === 'option' ? row.option.value : row.text;
    if (text === value) {
      onPick(text);
      return;
    }
    const token = verifyToken.current + 1;
    verifyToken.current = token;
    setChecking(true);
    setFailed(null);
    verify(text).then(
      () => {
        if (token === verifyToken.current) onPick(text);
      },
      () => {
        if (token !== verifyToken.current) return;
        setChecking(false);
        setFailed(text);
      },
    );
  };

  /** 활성 줄을 옮기고 보이게 한다 (양끝에서 멈춘다) */
  const move = (index: number) => {
    const next = Math.max(0, Math.min(index, rows.length - 1));
    const row = rows[next];
    if (!row) return;
    setActiveKey(row.key);
    document.getElementById(rowId(next))?.scrollIntoView?.({ block: 'nearest' });
  };

  /** 검색칸의 키 (한글 조합 중의 Enter·↑↓ 는 입력기 몫이다). Esc·Tab 은 감싼 창이 맡는다 */
  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isImeKey(e)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      move(activeIndex + (e.key === 'ArrowDown' ? 1 : -1));
    } else if ((e.key === 'Home' || e.key === 'End') && query === '') {
      e.preventDefault();
      move(e.key === 'Home' ? 0 : rows.length - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      pick(active);
    }
  };

  /** 옵션에 포커스가 간 경우(클릭 등)의 Enter·Space: 그 줄을 고른다. 평소 포커스는 검색칸에 있다 */
  const onOptionKeyDown = (e: KeyboardEvent<HTMLDivElement>, row: Row) => {
    if ((e.key === 'Enter' || e.key === ' ') && !isImeKey(e)) {
      e.preventDefault();
      pick(row);
    }
  };

  /** 줄 하나를 그린다 */
  const renderRow = (row: Row, index: number) => {
    const isActive = index === activeIndex;
    if (row.kind === 'typed') {
      return (
        <div
          key={row.key}
          id={rowId(index)}
          role="option"
          tabIndex={-1}
          aria-selected={isActive}
          aria-label={t.typedValue(row.text)}
          className={styles.option}
          data-active={isActive ? 'true' : 'false'}
          title={t.typedTitle(row.text)}
          onMouseDown={(e) => e.preventDefault()}
          onMouseEnter={() => setActiveKey(row.key)}
          onClick={() => pick(row)}
          onKeyDown={(e) => onOptionKeyDown(e, row)}
        >
          <span className={styles.check} />
          <span className={styles.icon} data-tone="commit">
            <Icon name="commit" />
          </span>
          <span className={styles.typed}>
            {t.typedValue('')}
            <span className={styles.mono}>{row.text}</span>
          </span>
          <span className={styles.aside}>{t.typedAside}</span>
        </div>
      );
    }
    const d = row.option.description;
    const chosen = row.key === chosenKey;
    const aside = d.current ? t.current : d.kind === 'workingTree' ? local?.detail : d.detail;
    return (
      <div
        key={row.key}
        id={rowId(index)}
        role="option"
        tabIndex={-1}
        aria-selected={isActive}
        aria-label={t.option(d.name, kindWord(d), d.current, chosen)}
        className={styles.option}
        data-active={isActive ? 'true' : 'false'}
        data-current={d.current ? 'true' : undefined}
        title={d.title}
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setActiveKey(row.key)}
        onClick={() => pick(row)}
        onKeyDown={(e) => onOptionKeyDown(e, row)}
      >
        <span className={styles.check}>{chosen ? <Icon name="checkMark" /> : null}</span>
        <span className={styles.icon} data-tone={d.kind}>
          <Icon name={KIND_ICON[d.kind]} />
        </span>
        <RefName name={d.name} mono={d.mono} full />
        {aside ? <span className={styles.aside}>{aside}</span> : null}
      </div>
    );
  };

  // 목록: 머리 없는 특수 줄, 묶음(머리 + 항목), "입력한 값 사용" 줄을 순서대로 그린다
  const listBody: ReactNode[] = [];
  let index = 0;
  if (filtered.typed?.first && rows[0]?.kind === 'typed') {
    listBody.push(renderRow(rows[0], index));
    index += 1;
  }
  for (const section of filtered.sections) {
    const items = section.options.map(() => {
      const row = rows[index];
      const node = row ? renderRow(row, index) : null;
      index += 1;
      return node;
    });
    if (section.title === null) {
      listBody.push(...items);
      continue;
    }
    const headId = `${baseId}-group-${section.id}`;
    listBody.push(
      // biome-ignore lint/a11y/useSemanticElements: listbox 안의 옵션 묶음은 ARIA group 이어야 한다 (fieldset 은 listbox 의 자식이 될 수 없다)
      <div key={section.id} role="group" aria-labelledby={headId}>
        <div id={headId} className={styles.section}>
          {section.title}
        </div>
        {items}
      </div>,
    );
  }
  const last = rows[index];
  if (last?.kind === 'typed') listBody.push(renderRow(last, index));

  const hasRefs = sections.some(
    (section) => section.id !== 'special' && section.options.length > 0,
  );
  const emptyText =
    query.trim() !== '' && filtered.sections.length === 0
      ? t.noMatch
      : query.trim() === '' && !hasRefs
        ? t.noRefs
        : null;

  return (
    <div className={styles.panel}>
      <div className={styles.searchRow}>
        <Icon name="search" />
        <input
          {...textInputProps}
          ref={inputRef}
          className={styles.searchInput}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active ? rowId(activeIndex) : undefined}
          aria-label={t.search(label)}
          aria-invalid={failed !== null || undefined}
          aria-describedby={failed !== null ? errorId : undefined}
          placeholder={t.placeholder}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveKey(null);
            // 고쳐 쓰면 지난 오류와 진행 중인 확인을 버린다
            verifyToken.current += 1;
            setChecking(false);
            setFailed(null);
          }}
          onKeyDown={onInputKeyDown}
        />
      </div>
      {checking ? (
        <div className={styles.status} role="status">
          {t.checking}
        </div>
      ) : null}
      {failed !== null ? (
        <div id={errorId} className={styles.error} role="alert">
          <Icon name="error" />
          {branchPointBase(failed) ? t.branchPointNotFound : t.notFound(failed)}
        </div>
      ) : null}
      <div id={listId} className={styles.list} role="listbox" aria-label={label}>
        {listBody}
      </div>
      {emptyText ? <div className={styles.none}>{emptyText}</div> : null}
      {filtered.hidden > 0 ? <div className={styles.note}>{t.more(filtered.hidden)}</div> : null}
    </div>
  );
}
