import type {
  FsOperationDecision,
  FsOperationDecisionError,
  FsOperationItem,
  FsOperationPlan,
  IpcClient,
} from '@mgit/ipc';
import { Button, formatBytes, formatDateTime, isImeKey, useNativeDialog } from '@mgit/ui';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { baseName, isWithin } from '../../store/fs-path';
import styles from './FileConflictDialog.module.css';
import { projectEditStrings } from './project-edit-strings';

type Decisions = Record<string, FsOperationDecision>;
type Validation = {
  decisions: Decisions;
  errors: FsOperationDecisionError[];
  failure: string | null;
};

/** 서로 다른 원본이 같은 목적지를 가리켜도 형제 항목을 부모로 취급하지 않는다. */
function isChildOf(item: FsOperationItem, parent: FsOperationItem): boolean {
  return !!(
    parent.directory &&
    item.source &&
    parent.source &&
    item.source !== parent.source &&
    isWithin(item.source, parent.source) &&
    item.destination &&
    parent.destination &&
    item.destination !== parent.destination &&
    isWithin(item.destination, parent.destination)
  );
}

/** 복사·이동은 코어가 제안한 이름으로 시작하고 생성·개별 이름 변경의 기본 선택은 유지한다. */
function initialDecisions(plan: FsOperationPlan): Decisions {
  const transfer = plan.kind === 'copy' || plan.kind === 'move';
  return Object.fromEntries(
    plan.items
      .filter((item) => item.conflict !== 'none' && !item.error)
      .map<[string, FsOperationDecision]>((item) => [
        item.id,
        {
          itemId: item.id,
          action: transfer ? 'rename' : 'skip',
          name: item.suggestedName ?? '',
        },
      ]),
  );
}

/** 같은 항목은 새 이름 또는 건너뛰기만 허용한다. 병합은 폴더 충돌에만 쓴다. */
function permits(item: FsOperationItem, action: FsOperationDecision['action']): boolean {
  if (action === 'rename' || action === 'skip') return true;
  if (item.source !== null && item.source === item.destination) return false;
  return action === 'merge' ? item.conflict === 'directory' : item.conflict !== 'directory';
}

/** 충돌 결정을 한 창에서 검증하고, 최종 확인 뒤에만 실행 경로로 넘긴다. */
export function FileConflictDialog({
  client,
  plan,
  onResolve,
}: {
  client: Pick<IpcClient, 'fsValidateOperationDecisions'>;
  plan: FsOperationPlan;
  onResolve: (decisions: FsOperationDecision[] | null) => void;
}) {
  const t = projectEditStrings();
  const titleId = useId();
  const [decisions, setDecisions] = useState<Decisions>(() => initialDecisions(plan));
  const [validation, setValidation] = useState<Validation | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const generation = useRef(0);
  const closed = useRef(false);
  const composing = useRef(false);
  const firstInputRef = useRef<HTMLInputElement>(null);
  const conflicts = useMemo(
    () => plan.items.filter((item) => item.conflict !== 'none' && !item.error),
    [plan],
  );
  const active = useMemo(
    () =>
      conflicts.filter(
        (item) =>
          !conflicts.some(
            (parent) => isChildOf(item, parent) && decisions[parent.id]?.action !== 'merge',
          ),
      ),
    [conflicts, decisions],
  );
  const choices = useMemo(
    () =>
      active.flatMap((item) => {
        const decision = decisions[item.id];
        return decision ? [decision] : [];
      }),
    [active, decisions],
  );
  const currentValidation = validation?.decisions === decisions ? validation : null;
  const pending = currentValidation === null;
  const errors = new Map(currentValidation?.errors.map((error) => [error.itemId, error.message]));
  const activeIds = new Set(active.map((item) => item.id));
  const otherErrors = [...errors].filter(([itemId]) => !activeIds.has(itemId));
  const overwriteCount = choices.filter((choice) => choice.action === 'overwrite').length;
  const valid = !pending && !currentValidation.failure && errors.size === 0;
  const transfer = plan.kind === 'copy' || plan.kind === 'move';
  const renameLabel = transfer ? (plan.kind === 'move' ? t.moveNewName : t.copyNewName) : t.newName;
  const confirmLabel = plan.kind === 'copy' ? t.copy : plan.kind === 'move' ? t.move : t.apply;
  const firstInput = active.find((item) => decisions[item.id]?.action === 'rename')?.id;

  /** 취소 뒤 늦게 끝난 검증이 실행을 다시 시작하지 않게 먼저 닫힘을 표시한다. */
  const cancel = () => {
    if (closed.current) return;
    closed.current = true;
    generation.current += 1;
    onResolve(null);
  };
  const { ref, dialogProps } = useNativeDialog(true, cancel);

  // React autoFocus는 닫힌 dialog에서 먼저 실행되므로 네이티브 모달을 연 뒤 입력칸에 초점을 준다.
  useEffect(() => {
    if (ref.current?.open) firstInputRef.current?.focus();
  }, [ref]);

  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  // 입력 때 세대를 먼저 바꿔 효과 정리 전 도착하는 이전 응답도 버린다.
  useEffect(() => {
    let live = true;
    const expected = generation.current;
    const timer = setTimeout(() => {
      if (!live || closed.current || generation.current !== expected) return;
      void client.fsValidateOperationDecisions(plan.id, choices).then(
        (errors) => {
          if (live && !closed.current && generation.current === expected)
            setValidation({ decisions, errors, failure: null });
        },
        (error: unknown) => {
          if (live && !closed.current && generation.current === expected)
            setValidation({
              decisions,
              errors: [],
              failure: error instanceof Error ? error.message : String(error),
            });
        },
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [client, plan.id, choices, decisions]);

  /** 처리 방식과 이름은 최신 상태에서 바꾸며 진행 중인 이전 검증은 즉시 무효화한다. */
  const change = (itemId: string, value: Partial<FsOperationDecision>) => {
    generation.current += 1;
    setDecisions((previous) => {
      const current = previous[itemId];
      return current ? { ...previous, [itemId]: { ...current, ...value, itemId } } : previous;
    });
  };

  /** 현재 보이는 같은 유형에 처리 방식만 적용하고 이름은 각 항목의 코어 제안을 사용한다. */
  const applyTo = (items: FsOperationItem[], action: FsOperationDecision['action']) => {
    generation.current += 1;
    setDecisions((previous) => ({
      ...previous,
      ...Object.fromEntries(
        items.map((item) => [
          item.id,
          {
            itemId: item.id,
            action,
            name:
              action === 'rename' ? (item.suggestedName ?? '') : (previous[item.id]?.name ?? null),
          },
        ]),
      ),
    }));
  };

  /** 마지막 검증도 파일을 변경하지 않는다. 오류는 창에 남기고 실행 요청은 한 번만 전달한다. */
  const submit = async () => {
    if (!valid || submittingRef.current || closed.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    const expected = ++generation.current;
    try {
      const errors = await client.fsValidateOperationDecisions(plan.id, choices);
      if (closed.current || generation.current !== expected) return;
      setValidation({ decisions, errors, failure: null });
      if (errors.length === 0) {
        closed.current = true;
        onResolve(choices);
      }
    } catch (error) {
      if (!closed.current && generation.current === expected)
        setValidation({
          decisions,
          errors: [],
          failure: error instanceof Error ? error.message : String(error),
        });
    } finally {
      submittingRef.current = false;
      if (!closed.current) setSubmitting(false);
    }
  };

  return (
    <dialog ref={ref} {...dialogProps} className={styles.dialog} aria-labelledby={titleId}>
      <form
        method="dialog"
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={(event) => {
          if (
            event.key === 'Enter' &&
            (composing.current ||
              isImeKey(event) ||
              (overwriteCount > 0 && !(event.target instanceof HTMLButtonElement)))
          )
            event.preventDefault();
        }}
      >
        <header className={styles.header}>
          <h1 id={titleId} className={styles.title}>
            {t.conflicts}
          </h1>
        </header>
        <div className={styles.conflicts}>
          {active.map((item) => {
            const value = decisions[item.id];
            if (!value) return null;
            const id = `${titleId}-${item.id}`;
            const error = errors.get(item.id);
            const others = active.filter(
              (other) =>
                other.conflict === item.conflict &&
                other.directory === item.directory &&
                permits(other, value.action),
            );
            const hiddenCount =
              value.action === 'skip' || value.action === 'rename'
                ? conflicts.filter((other) => isChildOf(other, item)).length
                : 0;
            const replaceAction = item.conflict === 'directory' ? 'merge' : 'overwrite';
            return (
              <section key={item.id} className={styles.conflict}>
                <h2 id={`${id}-title`} className={styles.filename}>
                  {baseName(item.destination ?? item.source ?? '')}
                </h2>
                <dl className={styles.details}>
                  <div>
                    <dt>{t.source}</dt>
                    <dd>
                      <span className={styles.path}>{item.source ?? '—'}</span>
                      <span className={styles.metadata}>
                        {formatBytes(item.sourceSize)} ·{' '}
                        {item.sourceMtimeMs == null
                          ? '—'
                          : formatDateTime(item.sourceMtimeMs / 1000)}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>{t.destination}</dt>
                    <dd>
                      <span className={styles.path}>{item.destination ?? '—'}</span>
                      <span className={styles.metadata}>
                        {formatBytes(item.destinationSize)} ·{' '}
                        {item.destinationMtimeMs == null
                          ? '—'
                          : formatDateTime(item.destinationMtimeMs / 1000)}
                      </span>
                    </dd>
                  </div>
                </dl>
                <fieldset
                  className={styles.choices}
                  aria-labelledby={`${id}-title`}
                  disabled={submitting}
                >
                  <label className={styles.choice} htmlFor={`${id}-rename`}>
                    <input
                      id={`${id}-rename`}
                      type="radio"
                      name={`${id}-action`}
                      checked={value.action === 'rename'}
                      onChange={() => change(item.id, { action: 'rename' })}
                    />
                    <span>{renameLabel}</span>
                    {transfer ? (
                      <span className={styles.recommended}>— {t.recommended}</span>
                    ) : null}
                  </label>
                  {value.action === 'rename' ? (
                    <div className={styles.field}>
                      <label htmlFor={`${id}-name`}>{t.newName}</label>
                      <input
                        id={`${id}-name`}
                        className={styles.input}
                        ref={item.id === firstInput ? firstInputRef : undefined}
                        autoComplete="off"
                        spellCheck={false}
                        value={value.name ?? ''}
                        aria-invalid={!!error}
                        aria-describedby={error ? `${id}-error` : undefined}
                        onChange={(event) => change(item.id, { name: event.target.value })}
                      />
                      {error ? (
                        <p id={`${id}-error`} className={styles.error} role="alert">
                          {error}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {permits(item, replaceAction) ? (
                    <>
                      <label className={styles.choice} htmlFor={`${id}-replace`}>
                        <input
                          id={`${id}-replace`}
                          type="radio"
                          name={`${id}-action`}
                          checked={value.action === replaceAction}
                          aria-describedby={item.conflict === 'type' ? `${id}-impact` : undefined}
                          onChange={() => change(item.id, { action: replaceAction })}
                        />
                        <span>
                          {item.conflict === 'type'
                            ? t.replaceExisting
                            : item.conflict === 'directory'
                              ? t.merge
                              : t.overwrite}
                        </span>
                      </label>
                      {item.conflict === 'type' ? (
                        <p id={`${id}-impact`} className={styles.note}>
                          {t.replaceType}
                        </p>
                      ) : null}
                    </>
                  ) : null}
                  <label className={styles.choice} htmlFor={`${id}-skip`}>
                    <input
                      id={`${id}-skip`}
                      type="radio"
                      name={`${id}-action`}
                      checked={value.action === 'skip'}
                      onChange={() => change(item.id, { action: 'skip' })}
                    />
                    <span>{t.skip}</span>
                  </label>
                  {value.action !== 'rename' && error ? (
                    <p className={styles.error} role="alert">
                      {error}
                    </p>
                  ) : null}
                </fieldset>
                {hiddenCount > 0 ? (
                  <p className={styles.note}>
                    {value.action === 'skip'
                      ? t.childrenSkipped(hiddenCount)
                      : t.childrenRenamed(hiddenCount)}
                  </p>
                ) : null}
                {others.length > 1 ? (
                  <Button
                    size="compact"
                    disabled={submitting}
                    className={styles.bulk}
                    onClick={() => applyTo(others, value.action)}
                  >
                    {t.applySameType(others.length)}
                  </Button>
                ) : null}
              </section>
            );
          })}
        </div>
        <footer className={styles.footer}>
          <div className={styles.status} aria-live="polite">
            {overwriteCount > 0 ? (
              <p className={styles.warning}>{t.overwriteCount(overwriteCount)}</p>
            ) : null}
            {pending || submitting ? <p>{t.validating}</p> : null}
            {otherErrors.map(([itemId, message]) => (
              <p key={itemId} className={styles.error} role="alert">
                {message}
              </p>
            ))}
            {currentValidation?.failure ? (
              <p className={styles.error} role="alert">
                {currentValidation.failure}
              </p>
            ) : null}
          </div>
          <div className={styles.actions}>
            <Button onClick={cancel}>{t.cancel}</Button>
            <Button
              type="submit"
              variant="primary"
              className={overwriteCount > 0 ? styles.danger : undefined}
              disabled={!valid || submitting}
            >
              {confirmLabel}
            </Button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}
