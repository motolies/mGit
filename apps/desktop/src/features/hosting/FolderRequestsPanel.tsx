import { Button, S } from '@mgit/ui';
import { type KeyboardEvent, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { hasModifier, rovingIndex } from '../../components/roving';
import { getFolderStore, repoNameOf, useAppStore } from '../../store';
import { type FolderStore, selectedRepoPathsIn } from '../../store/folder-store';
import styles from './FolderRequestsPanel.module.css';
import { requestsFor } from './folder-requests';
import badgeStyles from './PrList.module.css';
import { openPr, type PrBadge, prBadges, prNumberLabel } from './pr-tool';

/** 단일 저장소와 같은 배지를 사용하고 호스팅에서 제공하지 않는 상태는 빈칸으로 구분한다. */
function Badges({ badges, status }: { badges: PrBadge[]; status: 'review' | 'checks' }) {
  return (
    <div className={styles.badges}>
      {!badges.some((badge) => badge.kind === status) && '—'}
      {badges.map((badge) => (
        <span
          key={badge.kind}
          className={badgeStyles.badge}
          data-tone={badge.tone ?? undefined}
          title={badge.title}
        >
          {badge.text}
        </span>
      ))}
    </div>
  );
}

/** 폴더와 그룹이 공유하는 수동 PR/MR 조회 화면이다. */
function Requests({ folder }: { folder: FolderStore }) {
  const t = S.dock.requests;
  const client = useAppStore((s) => s.client);
  const openUrl = useAppStore((s) => s.openUrl);
  const repos = useStore(folder, (s) => s.repos);
  const space = useStore(folder, (s) => s.space);
  const selection = useStore(folder.getState().fileTree, (s) => s.selection);
  const selected = selectedRepoPathsIn(space, repos, selection);
  const paths = selected.length ? selected : repos.map((r) => r.path);
  const { loading, targets, rows, issues, refresh } = useStore(requestsFor(folder));
  const currentPaths = new Set(paths);
  const changed =
    targets && (targets.length !== paths.length || targets.some((p) => !currentPaths.has(p)));
  const [cursor, setCursor] = useState(0);
  const table = useRef<HTMLTableElement>(null);
  const disconnected = issues.filter((i) => i.kind === 'disconnected').length;
  const unsupported = issues.filter((i) => i.kind === 'unsupported').length;

  /** 한 행만 Tab 정지점으로 두고 수정키가 없는 이동과 Enter만 처리한다. */
  const move = (e: KeyboardEvent<HTMLTableRowElement>, index: number) => {
    if (hasModifier(e)) return;
    const row = rows[index];
    if (e.key === 'Enter' && row) {
      e.preventDefault();
      openPr(row.pr, { openUrl });
      return;
    }
    const next = rovingIndex(e.key, index, rows.length, 'vertical', false);
    if (next !== null) {
      e.preventDefault();
      table.current?.tBodies[0]?.rows[next]?.focus();
    }
  };
  return (
    <div className={styles.panel}>
      <div className={styles.bar}>
        <strong>{t.targets(paths.length)}</strong>
        <span>{t.limit}</span>
        <Button
          size="compact"
          disabled={paths.length === 0 || (loading && !changed)}
          onClick={() => {
            setCursor(0);
            void refresh(client, paths);
          }}
        >
          {t.refresh}
        </Button>
      </div>
      <div role="status">
        {changed && <div className={styles.changed}>{t.changed(targets.length)}</div>}
        {loading
          ? t.loading
          : targets &&
            t.summary(
              rows.length,
              disconnected,
              unsupported,
              issues.length - disconnected - unsupported,
            )}
      </div>
      {issues.length > 0 && (
        <details>
          <summary>{t.details}</summary>
          {issues.map((i) => (
            <div key={i.path}>
              {i.path} · {i.kind === 'failed' ? i.error : t[i.kind]}
            </div>
          ))}
        </details>
      )}
      {rows.length > 0 && (
        <div className={styles.scroll}>
          <table className={styles.table} ref={table} aria-label={S.dock.tabs.requests}>
            <thead>
              <tr>
                <th>{t.repo}</th>
                <th>{t.number}</th>
                <th>{t.title}</th>
                <th>{t.author}</th>
                <th>{t.review}</th>
                <th>{t.checks}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ key, path, pr }, index) => {
                const badges = prBadges(pr);
                return (
                  <tr
                    key={key}
                    tabIndex={index === Math.min(cursor, rows.length - 1) ? 0 : -1}
                    onFocus={() => setCursor(index)}
                    onKeyDown={(e) => move(e, index)}
                    onDoubleClick={() => openPr(pr, { openUrl })}
                  >
                    <td title={path}>{repoNameOf(path)}</td>
                    <td>{prNumberLabel(pr)}</td>
                    <td title={pr.title}>{pr.title}</td>
                    <td title={pr.author}>{pr.author || '—'}</td>
                    <td>
                      <Badges status="review" badges={badges.filter((b) => b.kind !== 'checks')} />
                    </td>
                    <td>
                      <Badges status="checks" badges={badges.filter((b) => b.kind === 'checks')} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** 탭이 바뀌면 새 폴더의 결과와 키보드 커서를 사용한다. */
export function FolderRequestsPanel() {
  const id = useAppStore((s) => s.activeSessionId);
  const folder = id === null ? undefined : getFolderStore(id);
  return folder ? <Requests key={id} folder={folder} /> : null;
}
