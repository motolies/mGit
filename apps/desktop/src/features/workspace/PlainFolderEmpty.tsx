import { formatShortcut, S } from '@mgit/ui';
import { useCommandShortcut } from '../../components/use-command-shortcut';
import styles from './EditorArea.module.css';
import type { PlainFolderAction } from './use-plain-folder-action';

/** 일반 폴더 탭에 열린 문서가 없을 때의 에디터 공간: 지금 상태와 파일을 여는 길, 저장소로 만들거나 다시 여는 단추를 보인다 */
export function PlainFolderEmpty({ action }: { action: PlainFolderAction }) {
  const quickOpen = useCommandShortcut('workspace.quickOpen');
  return (
    <div className={styles.empty}>
      <div className={styles.emptyTitle}>{action.notice}</div>
      <div>{S.folder.plain.hint}</div>
      {quickOpen === undefined ? null : (
        <dl className={styles.hints}>
          <div className={styles.hint}>
            <dt>{S.workspaceSearch.quickOpen}</dt>
            <dd>{formatShortcut(quickOpen)}</dd>
          </div>
        </dl>
      )}
      <button type="button" className={styles.link} onClick={action.run}>
        {action.label}
      </button>
    </div>
  );
}
