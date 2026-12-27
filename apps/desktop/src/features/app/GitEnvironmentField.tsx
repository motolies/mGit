import { Button, S } from '@mgit/ui';
import { useCopyText } from '../../clipboard';
import { useAppStore } from '../../store';
import styles from './CliToolField.module.css';
import dialogStyles from './ShortcutsDialog.module.css';

/** 시작할 때 확인한 Git 버전과 실행 경로 또는 실패 사유를 그대로 복사한다. */
export function GitEnvironmentField() {
  const version = useAppStore((s) => s.gitVersion);
  const path = useAppStore((s) => s.gitPath);
  const error = useAppStore((s) => s.gitError);
  const copyText = useCopyText();
  const t = S.settings;
  const info =
    error !== null
      ? `${t.gitFailed}: ${error}`
      : `${t.gitVersion}: ${version ?? '—'}\n${t.gitPath}: ${path ?? '—'}`;
  return (
    <div className={dialogStyles.field}>
      <span>{t.gitEnvironment}</span>
      <div className={styles.body}>
        {error !== null ? (
          <div role="alert" className={dialogStyles.error}>
            {info}
          </div>
        ) : (
          <code className={styles.command} style={{ whiteSpace: 'pre-wrap' }}>
            {info}
          </code>
        )}
        <Button
          disabled={!version && error === null}
          onClick={() => copyText(`${t.gitEnvironment}\n${info}`)}
        >
          {t.gitCopy}
        </Button>
      </div>
    </div>
  );
}
