import type { RepoSummary } from '@mgit/ipc';
import { S } from '@mgit/ui';
import type { CSSProperties } from 'react';
import { type BranchColors, coloredBranch } from '../../store/branch-colors';
import { lacksUpstream } from '../../store/folder-store';
import styles from './Dashboard.module.css';

/**
 * 개요 표의 브랜치 칸. 같은 브랜치는 같은 색 점으로 표시한다 — 이름이 늘 함께 있어 색만으로 구분하지 않는다. 색 칸이 모자라 색을 받지
 * 못한 브랜치는 본문색, 분리 HEAD 는 브랜치가 아니므로 흐린 글자, 오류 줄은 줄의 위험색을 그대로 쓴다
 */
export function BranchCell({ summary, colors }: { summary: RepoSummary; colors: BranchColors }) {
  if (summary.detached) {
    return <td className={styles.muted}>{S.status.detached}</td>;
  }
  const name = coloredBranch(summary);
  if (name === null) {
    return <td>{summary.branch ?? ''}</td>;
  }
  const slot = colors.get(name);
  return (
    <td>
      <span
        className={styles.branch}
        title={name}
        data-branch-color={slot}
        style={
          slot === undefined
            ? undefined
            : ({ '--branch-color': `var(--branch-color-${slot})` } as CSSProperties)
        }
      >
        {name}
      </span>
    </td>
  );
}

/** 앞섬/뒤처짐 칸의 툴팁: 업스트림 기준으로 보낼·받을 커밋 수. 업스트림 이름을 모르면 일반 이름으로 적는다 */
function syncTitle(summary: RepoSummary, ahead: number, behind: number): string {
  const t = S.folder.sync;
  const upstream = summary.upstream ?? t.upstream;
  if (ahead > 0 && behind > 0) {
    return t.diverged(upstream, ahead, behind);
  }
  if (ahead > 0) {
    return t.compared(upstream, t.toPush(ahead));
  }
  return behind > 0 ? t.compared(upstream, t.toPull(behind)) : t.even(upstream);
}

/**
 * 개요 표의 앞섬/뒤처짐 칸. 0 은 비우고 0 이 아닌 쪽만 칩으로 그려 할 일이 있는 줄이 눈에 띄게 한다. 보낼 것(초록)은 늘 왼쪽,
 * 받을 것(파랑)은 늘 오른쪽이라 줄끼리 자리가 맞고, 갈라진 줄은 칩이 둘이다. 업스트림이 없거나 사라진 줄은 글자로 적는다 —
 * 사라진 업스트림의 앞섬 0 은 동기 상태라는 뜻이 아니므로 수보다 먼저 본다
 */
export function SyncCell({ summary }: { summary: RepoSummary }) {
  if (summary.upstreamGone) {
    return (
      <td className={styles.muted} title={S.folder.batch.upstreamGone}>
        {S.sidebar.gone}
      </td>
    );
  }
  if (lacksUpstream(summary)) {
    return <td className={styles.muted}>{S.sidebar.noUpstream}</td>;
  }
  if (summary.ahead === null || summary.ahead === undefined) {
    return <td />;
  }
  const ahead = summary.ahead;
  const behind = summary.behind ?? 0;
  return (
    <td className={styles.num} title={syncTitle(summary, ahead, behind)}>
      {ahead > 0 || behind > 0 ? (
        <span className={styles.sync}>
          {ahead > 0 ? (
            <span
              className={styles.chip}
              data-dir="outgoing"
              role="img"
              aria-label={S.folder.sync.toPush(ahead)}
            >
              {S.status.ahead(ahead)}
            </span>
          ) : null}
          {behind > 0 ? (
            <span
              className={styles.chip}
              data-dir="incoming"
              role="img"
              aria-label={S.folder.sync.toPull(behind)}
            >
              {S.status.behind(behind)}
            </span>
          ) : null}
        </span>
      ) : null}
    </td>
  );
}
