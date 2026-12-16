import type { CliTool } from '@mgit/ipc';
import { Button, S } from '@mgit/ui';
import { useEffect, useId, useState } from 'react';
import { useCopyText } from '../../clipboard';
import { describeError, useAppStore } from '../../store';
import styles from './CliToolField.module.css';
import dialogStyles from './ShortcutsDialog.module.css';

/** 상태를 알리는 글 */
function statusText(tool: CliTool): string {
  switch (tool.state) {
    case 'installed':
      return S.cliTool.installed(tool.path ?? '');
    case 'conflict':
      return S.cliTool.conflict(tool.path ?? '');
    case 'manual':
      return S.cliTool.manual;
    default:
      return S.cliTool.usage;
  }
}

/**
 * 설정 창의 "터미널용 mgit 명령" 줄. 단추를 누르면 바로 설치한다 — 파일을 만드는 일이라 설정의 저장·취소와 무관하다.
 * 설치할 수 없는 실행(개발 실행 등)에서는 줄이 없다
 */
export function CliToolField() {
  const copyText = useCopyText();
  const tool = useAppStore((s) => s.cliTool);
  const load = useAppStore((s) => s.loadCliTool);
  const install = useAppStore((s) => s.installCliTool);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labelId = useId();
  useEffect(() => {
    void load();
  }, [load]);
  if (!tool || tool.state === 'unavailable') {
    return null;
  }

  /** 설치한다. 실패 사유는 줄 안에 보인다 */
  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      await install();
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setRunning(false);
    }
  };
  const { command } = tool;
  return (
    // biome-ignore lint/a11y/useSemanticElements: fieldset 은 격자 배치를 받지 않는다. 이름 붙은 묶음이면 된다
    <div role="group" aria-labelledby={labelId} className={dialogStyles.field}>
      <span id={labelId}>{S.cliTool.label}</span>
      <div className={styles.body}>
        <p role="status" className={styles.status}>
          {statusText(tool)}
        </p>
        {command !== null ? <code className={styles.command}>{command}</code> : null}
        {error !== null ? (
          <p role="alert" className={dialogStyles.error}>
            {S.cliTool.failed}: {error}
          </p>
        ) : null}
        <div className={styles.buttons}>
          {command !== null ? (
            <Button onClick={() => copyText(command)}>{S.cliTool.copyCommand}</Button>
          ) : null}
          {tool.state !== 'installed' ? (
            <Button disabled={running} onClick={() => void run()}>
              {S.cliTool.install}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
