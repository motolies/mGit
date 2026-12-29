import { Button, S, useNativeDialog } from '@mgit/ui';
import { useId, useState } from 'react';
import type { PushRow, PushTarget } from './FolderBatchBar';
import styles from './FolderPushDialog.module.css';

interface Row extends PushRow {
  name: string;
  branch: string;
  destination: string | null | undefined;
  target: PushTarget;
  initial: string | null | undefined;
  incoming: number;
  upstream: string | null | undefined;
  behind: number | null | undefined;
}
type Values = Record<string, string | boolean>;
interface Spec {
  rows: Row[];
  publishes: boolean;
  incoming: boolean;
  hidden: number;
  resolve: (result: Values | null) => void;
}

/** 모든 폴더 푸시 진입점에서 같은 목록과 승인 절차를 사용한다. */
export function usePushDialog() {
  const [spec, set] = useState<Spec | null>(null);
  return {
    open: (rows: Row[], publishes: boolean, incoming: boolean, hidden: number) =>
      new Promise<Values | null>((resolve) => set({ rows, publishes, incoming, hidden, resolve })),
    element: spec ? (
      <FolderPushDialog
        {...spec}
        resolve={(result) => {
          set(null);
          spec.resolve(result);
        }}
      />
    ) : null,
  };
}

/** 커밋 수는 실제 대상과 비교할 수 있을 때만 보여 준다. */
function status(row: Row) {
  const t = S.folder.batch;
  const target = row.target;
  if (target.kind === 'replace')
    return (
      <span className={styles.warn}>
        {t.pushReplace} · {target.upstream}
      </span>
    );
  if (target.kind === 'publish' || target.kind === 'choose')
    return <span className={styles.publish}>{t.pushPublish}</span>;
  if (target.kind === 'skip' && target.why === t.nothingToPush && !row.behind) return t.pushSynced;
  if (target.kind !== 'push' || !target.target || target.target !== row.upstream) return row.note;
  return (
    <>
      <span className={styles.out}>↑ {target.commits}</span>
      {row.incoming > 0 && <span className={styles.in}>↓ {row.incoming}</span>}
    </>
  );
}

/** 원격을 고른 행은 고른 대상으로, 아니면 기본 문구로 전체 경로를 만든다. */
function fullLabel(row: Row, remote: string) {
  return row.remote && remote
    ? S.folder.batch.pushDirection(row.name, row.branch, `${remote}/${row.branch}`)
    : row.label;
}

/** 긴 이름은 행을 늘리지 않고, 포커스한 행의 전체 경로를 표 아래 한 줄에서 확인한다. */
function FolderPushDialog({ rows, publishes, incoming, hidden, resolve }: Spec) {
  const { ref, dialogProps } = useNativeDialog(true, () => resolve(null));
  const id = useId();
  const t = S.folder.batch;
  const [values, set] = useState<Values>(() =>
    Object.fromEntries(
      rows.flatMap((r) => [
        [r.path, !r.disabled],
        [`remote:${r.path}`, r.initial ?? ''],
      ]),
    ),
  );
  const [approved, approve] = useState(false);
  const [focused, focus] = useState<string | null>(null);
  const detail = rows.find((r) => r.path === focused);
  const enabled = rows.filter((r) => !r.disabled);
  const selected = enabled.filter((r) => values[r.path]);
  const changes = selected.filter((r) => r.change);
  const valid = selected.length > 0 && (!changes.length || approved);
  const update = (patch: Values) => {
    approve(false);
    set({ ...values, ...patch });
  };
  const all = (checked: boolean) =>
    update(Object.fromEntries(enabled.map((r) => [r.path, checked])));

  return (
    <dialog
      ref={ref}
      {...dialogProps}
      aria-labelledby={id}
      data-size="wide"
      data-list="tall"
      className={styles.dialog}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) resolve(values);
        }}
      >
        <header>
          <h2 id={id}>{t.pushTitle}</h2>
          <span aria-live="polite">
            {t.pushCount(selected.length, rows.length)}
            {hidden > 0 ? ` · ${t.hidden(hidden)}` : null}
          </span>
          {enabled.length > 1 && (
            <>
              <button type="button" onClick={() => all(true)}>
                {S.selection.all}
              </button>
              <button type="button" onClick={() => all(false)}>
                {S.selection.none}
              </button>
            </>
          )}
        </header>
        <p className={styles.info}>
          {!enabled.length
            ? t.pushNone
            : [publishes && t.pushPublishNote, incoming && t.pushIncomingNote]
                .filter(Boolean)
                .join(' ')}
        </p>
        <div className={styles.scroll}>
          <fieldset aria-label={t.repoGroup(rows.length)}>
            <table>
              <colgroup>
                <col style={{ width: '18%' }} />
                <col style={{ width: '27%' }} />
                <col style={{ width: 24 }} />
                <col style={{ width: '31%' }} />
                <col />
              </colgroup>
              <thead>
                <tr>
                  <th>{t.pushRepo}</th>
                  <th>{t.pushLocal}</th>
                  <th />
                  <th>{t.pushDestination}</th>
                  <th>{t.pushStatus}</th>
                </tr>
              </thead>
              <tbody
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) focus(null);
                }}
              >
                {rows.map((r, i) => {
                  const noteId = `${id}-note-${i}`;
                  const remoteKey = `remote:${r.path}`;
                  const remote = String(values[remoteKey] ?? '');
                  const toggle = () => {
                    if (!r.disabled) update({ [r.path]: !values[r.path] });
                  };
                  const full = fullLabel(r, remote);
                  return (
                    <tr
                      key={r.path}
                      data-disabled={r.disabled}
                      data-checked={!!values[r.path]}
                      onFocus={() => focus(r.path)}
                    >
                      <td title={r.name}>
                        <label>
                          <input
                            id={`${noteId}-box`}
                            type="checkbox"
                            checked={!!values[r.path]}
                            disabled={r.disabled}
                            onChange={toggle}
                            aria-label={full}
                            aria-describedby={noteId}
                          />
                          <span className={styles.repo}>{r.name}</span>
                          <span className={styles.sr}>
                            {r.label.slice(r.name.length)}
                            <span id={noteId}>{r.note}</span>
                          </span>
                        </label>
                      </td>
                      <td title={r.branch}>
                        <label htmlFor={`${noteId}-box`}>{r.branch || '—'}</label>
                      </td>
                      <td>
                        <label htmlFor={`${noteId}-box`}>
                          {r.destination || remote ? '→' : ''}
                        </label>
                      </td>
                      <td title={r.destination ?? full}>
                        {r.remote ? (
                          <>
                            <select
                              aria-label={t.pushRemote(r.name)}
                              aria-describedby={`${id}-remote`}
                              value={remote}
                              onChange={(e) => update({ [remoteKey]: e.target.value })}
                            >
                              <option value="">{t.pushRemoteNone}</option>
                              {r.remote.options.map((o) => (
                                <option key={o}>{o}</option>
                              ))}
                            </select>
                            {remote && `/${r.branch}`}
                          </>
                        ) : (
                          <label htmlFor={`${noteId}-box`}>{r.destination ?? '—'}</label>
                        )}
                      </td>
                      <td title={r.note}>
                        <label htmlFor={`${noteId}-box`}>{status(r)}</label>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </fieldset>
        </div>
        <p aria-hidden="true" className={styles.detail}>
          {detail &&
            `${fullLabel(detail, String(values[`remote:${detail.path}`] ?? ''))} · ${detail.note}`}
        </p>
        {rows.some((r) => r.remote) && (
          <span id={`${id}-remote`} className={styles.info}>
            {t.pushRemoteNote}
          </span>
        )}

        <footer>
          {changes.length > 0 && (
            <label className={styles.warn}>
              <input
                type="checkbox"
                checked={approved}
                onChange={(e) => approve(e.target.checked)}
              />
              {t.pushApprove(changes.length)}
            </label>
          )}
          {!selected.length && enabled.length > 0 && <span role="status">{t.noneChecked}</span>}
          <Button type="button" onClick={() => resolve(null)}>
            {S.confirm.cancel}
          </Button>
          <Button type="submit" variant="primary" disabled={!valid}>
            {S.remote.push} <span aria-hidden="true">({selected.length})</span>
          </Button>
        </footer>
      </form>
    </dialog>
  );
}
