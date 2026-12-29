import { Button, Popover, S, useElementWidth } from '@mgit/ui';
import { useRef, useState } from 'react';
import styles from './FolderExtra.module.css';

/** 개요 도구 줄 폭을 기준으로 부가 명령을 접고, 명령 실행 전 초점을 기준 단추로 돌린다. */
export function useBatchWidth() {
  const [measure, width] = useElementWidth();
  return { measure, compact: width > 0 && width < 1170 };
}

/** 좁은 개요의 추가 명령도 원래 동작과 비활성 조건을 그대로 사용한다. */
export function BatchCommands({
  compact,
  commands,
  disabled,
}: {
  compact: boolean;
  commands: [string, () => unknown][];
  disabled: boolean;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const label = S.dock.moreCommands;
  const buttons = commands.map(([text, execute]) => (
    <Button
      key={text}
      disabled={disabled}
      onClick={() => {
        if (compact) {
          setOpen(false);
          anchor.current?.focus();
        }
        void execute();
      }}
    >
      {text}
    </Button>
  ));
  if (!compact) return buttons;
  return (
    <>
      <Button ref={anchor} aria-expanded={open} onClick={() => setOpen(!open)}>
        {label} ▾
      </Button>
      <Popover
        open={open}
        anchor={anchor.current}
        label={label}
        onClose={(reason) => {
          setOpen(false);
          if (reason === 'escape') anchor.current?.focus();
        }}
      >
        <div className={styles.commands}>{buttons}</div>
      </Popover>
    </>
  );
}
