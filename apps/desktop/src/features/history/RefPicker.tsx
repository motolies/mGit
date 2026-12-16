// 비교 화면 기준(A)·대상(B) 칸의 ref 선택 칸 (F4, 명세 `plan/perf-responsiveness-ref-picker-명세.md`). 브라우저 기본
// `<datalist>` 를 대신한다: 닫힌 칸은 종류 아이콘 + 짧은 이름(가운데 말줄임, 전체 이름은 툴팁), 누르면 공용 `Popover` 안에
// 검색칸(combobox)과 목록(listbox)이 열린다. 일반 ref는 바로 확정하고, 분기점과 직접 입력한 커밋·식은 해당 줄을
// 골라 `verify` 로 확인한 뒤 확정한다.
//
// 사용 예 (ComparisonDoc — 끼워 넣기는 화면 레인이 한다):
//
//   <RefPicker
//     label={S.history.compareB}
//     value={request.b}                    // 전체 이름·'HEAD'·OID·식·짧은 이름·LOCAL 모두 받는다
//     refs={repo.refs}                     // RepoRefs (head·labels 만 읽는다, stash 는 목록에서 뺀다)
//     local={{ value: LOCAL, label: S.comparison.localContent, detail: S.comparison.includesDraft }}  // B 칸만
//     disabled={session === null}          // 세션 확보 중: 값은 보이고 열리지 않는다
//     invalid={failed?.side === 'b' ? failed.message : null}  // 적용한 값의 해석 실패 (테두리·아이콘·설명)
//     verify={(text) => client.resolveRevision(session, text).then(() => {})}  // 직접 입력 확인 (실패면 reject)
//     onCommit={pickB}                     // 고른 값 (ref 는 전체 이름). 지금 값과 같으면 부르지 않는다
//   />
import { Icon, isImeKey, Popover, type PopoverCloseReason, S } from '@mgit/ui';
import { type KeyboardEvent, memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import styles from './RefPicker.module.css';
import { KIND_ICON, kindWord, RefName, RefPickPanel, TYPED_KEY } from './RefPickPanel';
import {
  describeRef,
  type RefPickerLocal,
  type RefPickerRefs,
  refSections,
} from './ref-picker-model';

export interface RefPickerProps {
  /** 칸 이름 (`S.history.compareA`·`compareB`). 팝오버·검색칸·목록의 접근성 이름에도 쓴다 */
  label: string;
  /** 지금 값: 전체 이름·`HEAD`·OID·식·짧은 이름, 또는 `local.value` */
  value: string;
  /** ref 재료 (`RepoRefs` 를 그대로 넘기면 된다) */
  refs: RefPickerRefs;
  /** "현재 로컬 내용" 같은 특수 값을 목록 맨 위에 둔다 (대상 칸만) */
  local?: RefPickerLocal;
  /** 열리지 않게 한다 (포커스는 받는다). 세션을 확보하는 중일 때 */
  disabled?: boolean;
  /** 적용한 값을 해석하지 못한 까닭. 있으면 칸 테두리·아이콘으로 알리고 설명으로 잇는다 */
  invalid?: string | null;
  /** 분기점과 직접 입력한 값을 확인한다 (`resolveRevision`). 실패하면 reject 한다 */
  verify: (text: string) => Promise<void>;
  /** 값을 확정한다. 일반 ref는 고르는 즉시, 분기점과 직접 입력은 확인에 성공한 뒤 부른다. 지금 값과 같으면 부르지 않는다 */
  onCommit: (value: string) => void;
}

/**
 * ref 선택 칸. 닫힘: 클릭·Enter·Space·↑↓ 로 열고, 글자를 치면 그 글자로 검색하며 연다(한글 조합 키는 빈 검색어로 연다).
 * 열림: ↑↓ 는 양끝에서 멈추고, Home·End 는 검색어가 비었을 때만 목록 끝으로 간다. Enter·클릭으로 고르면 닫고 칸으로
 * 포커스를 돌린다. Esc 는 값을 그대로 두고 닫으며 칸으로 돌아가고, Tab·바깥 클릭은 고르지 않고 닫는다(Popover 규칙).
 * 활성 항목은 값으로 기억해 목록이 바뀌어도 같은 항목에 머문다
 */
// 받은 값이 같으면 다시 그리지 않는다 — 비교 화면이 파일을 옮길 때마다 머리의 두 칸을 다시 그리지 않게 (E-3)
export const RefPicker = memo(function RefPicker({
  label,
  value,
  refs,
  local,
  disabled = false,
  invalid = null,
  verify,
  onCommit,
}: RefPickerProps) {
  const t = S.comparison.refPicker;
  const invalidId = `${useId()}-invalid`;
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  // 열 때의 검색어와 활성 항목 (패널의 처음 상태)
  const [start, setStart] = useState<{ query: string; activeKey: string | null }>({
    query: '',
    activeKey: null,
  });
  // 같은 닫힘이 두 경로(바깥 클릭 + 포커스 이동)로 와도 한 번만 적용한다
  const openRef = useRef(false);
  // 연 직후 검색칸 글자를 어떻게 둘지 (전체 선택 / 끝에 커서)
  const caret = useRef<'all' | 'end' | null>(null);

  const localValue = local?.value;
  const localLabel = local?.label;
  const localDetail = local?.detail;
  const sections = useMemo(
    () =>
      refSections(
        refs,
        localValue === undefined
          ? undefined
          : { value: localValue, label: localLabel ?? '', detail: localDetail ?? '' },
        value,
      ),
    [refs, localValue, localLabel, localDetail, value],
  );
  const description = useMemo(() => describeRef(value, refs, local), [value, refs, local]);
  // 지금 값에 해당하는 목록 항목 (짧은 이름이면 git 이 쓰는 ref)
  const chosenKey = useMemo(() => {
    const options = sections.flatMap((section) => section.options);
    return (
      options.find((o) => o.value === value)?.value ??
      options.find((o) => o.value === (description.ambiguous ?? description.title))?.value ??
      null
    );
  }, [sections, value, description]);

  // 연 직후: 검색칸 글자를 고른다 (Popover 가 먼저 검색칸에 포커스를 준다)
  useEffect(() => {
    if (!open) return;
    const input = inputRef.current;
    if (input && caret.current === 'all') input.select();
    if (input && caret.current === 'end')
      input.setSelectionRange(input.value.length, input.value.length);
    caret.current = null;
  }, [open]);

  /** 연다. `typed` 를 주면 그 글자로 검색하며 열고(글자 치며 열기), 아니면 지금 값에 맞춰 연다 */
  const openWith = (typed?: string) => {
    if (disabled || openRef.current) return;
    openRef.current = true;
    if (typed !== undefined) {
      setStart({ query: typed, activeKey: null });
      caret.current = 'end';
    } else if (chosenKey !== null) {
      setStart({ query: '', activeKey: chosenKey });
    } else {
      // 해시·식·목록에 없는 이름: 검색칸에 채우고 전체 선택, 활성은 "입력한 값 사용" 줄
      setStart({ query: value, activeKey: TYPED_KEY });
      caret.current = 'all';
    }
    setOpen(true);
  };

  /** 닫는다. `restore` 면 칸으로 포커스를 돌린다 (고른 뒤·Esc). 패널이 사라져 진행 중인 확인의 결과도 버려진다 */
  const close = (restore: boolean) => {
    if (!openRef.current) return;
    openRef.current = false;
    setOpen(false);
    if (restore) trigger?.focus();
  };

  /** 고른 값을 확정하고 닫는다 (지금 값과 같으면 닫기만 한다) */
  const pick = (picked: string) => {
    if (!openRef.current) return;
    if (picked !== value) onCommit(picked);
    close(true);
  };

  /** 닫힌 칸의 키: 열기와 글자 치며 열기. 잠겼으면 아무것도 하지 않는다 */
  const onTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || open) return;
    if (isImeKey(e)) {
      openWith('');
      return;
    }
    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      openWith();
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // 맨 글자 전역 단축키가 함께 돌지 않게 막는다
      e.preventDefault();
      openWith(e.key);
    }
  };

  /** 팝오버의 닫기 요청: Esc 는 칸으로 돌아간다 (Tab 은 Popover 가 칸으로 돌리고, 바깥 클릭은 그 자리가 가져간다) */
  const onPopoverClose = (reason: PopoverCloseReason) => close(reason === 'escape');

  return (
    <>
      <button
        ref={setTrigger}
        type="button"
        className={styles.trigger}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={t.trigger(
          label,
          kindWord(description),
          description.detail ? `${description.name} ${description.detail}` : description.name,
        )}
        aria-disabled={disabled || undefined}
        aria-describedby={invalid ? invalidId : undefined}
        data-invalid={invalid ? 'true' : undefined}
        title={disabled ? S.history.loading : description.title}
        onClick={() => (openRef.current ? close(false) : openWith())}
        onKeyDown={onTriggerKeyDown}
      >
        <span className={styles.icon} data-tone={description.kind}>
          <Icon name={KIND_ICON[description.kind]} />
        </span>
        <RefName name={description.name} mono={description.mono} />
        {description.detail ? <span className={styles.detail}>{description.detail}</span> : null}
        {description.ambiguous ? (
          <span className={styles.warning}>
            <Icon name="warning" />
          </span>
        ) : null}
        {invalid ? (
          <span className={styles.errorIcon}>
            <Icon name="error" />
          </span>
        ) : null}
        <span className={styles.chevron}>
          <Icon name="chevronDown" />
        </span>
      </button>
      {invalid ? (
        <span id={invalidId} className={styles.srOnly}>
          {invalid}
        </span>
      ) : null}
      <Popover
        open={open}
        anchor={trigger}
        onClose={onPopoverClose}
        label={label}
        initialFocus={inputRef}
        className={styles.popover}
      >
        <RefPickPanel
          label={label}
          sections={sections}
          chosenKey={chosenKey}
          value={value}
          local={local}
          initialQuery={start.query}
          initialActive={start.activeKey}
          inputRef={inputRef}
          verify={verify}
          onPick={pick}
        />
      </Popover>
    </>
  );
});
