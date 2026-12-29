import { settingsStorage } from '@mgit/storage';
import { S } from '@mgit/ui';
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Group, Panel, Separator, useDefaultLayout, useGroupRef } from 'react-resizable-panels';
import { readPref, writePref } from '../../store/prefs';
import styles from './CommitDetailPane.module.css';

export interface CommitDetailPaneProps {
  fileCount?: number | undefined;
  range?: boolean;
  files: ReactNode;
  info: ReactNode;
  /** 바깥 컨테이너가 이미 git-detail 포커스 영역을 제공하면 중복하지 않는다. */
  focusArea?: boolean;
}

const MODE_KEY = 'mgit.gitDetailMode';
type Mode = 'files' | 'split' | 'info';
const DEFAULT = { 'gitdetail-files': 60, 'gitdetail-info': 40 };
const FILE_MIN = 120;
const INFO_MIN = 80;
const GRIP = 7;

/** 세로 공간이 부족한 경우에만 저장된 분할 모드를 일시적으로 대체한다. */
export function CommitDetailPane({
  files,
  info,
  fileCount,
  range,
  focusArea = false,
}: CommitDetailPaneProps) {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    storage: settingsStorage,
    id: 'git-detail',
  });
  const group = useGroupRef();
  const split = useRef(defaultLayout ?? DEFAULT);
  const body = useRef<HTMLDivElement>(null);
  const [short, setShort] = useState(false);
  const [preferred, setPreferred] = useState<Mode>(() => {
    const saved = readPref<string>(MODE_KEY, 'split');
    return saved === 'files' || saved === 'info' ? saved : 'split';
  });
  const mode =
    (short && preferred === 'split') || (info == null && preferred === 'info')
      ? 'files'
      : preferred;
  const t = S.detail;
  const options = [
    ['files', fileCount == null ? t.filesMode : t.fileCount(fileCount)],
    ['split', t.splitMode],
    ['info', range ? t.rangeMode : t.messageMode],
  ] as const;
  useLayoutEffect(() => {
    const node = body.current;
    if (!node) return;
    const measure = () => {
      if (node.clientHeight) setShort(node.clientHeight < FILE_MIN + INFO_MIN + GRIP);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const node = body.current;
    if (preferred !== 'info' || !node) return;
    const reveal = (event: Event) => {
      event.preventDefault();
      setPreferred('split');
      writePref(MODE_KEY, 'split');
    };
    node.addEventListener('mgit:focus-detail', reveal);
    return () => node.removeEventListener('mgit:focus-detail', reveal);
  }, [preferred]);
  useLayoutEffect(() => {
    // 패널의 최소·최대 크기가 갱신된 뒤 사용자가 정한 비율을 복원한다.
    if (mode !== 'split') return;
    const frame = requestAnimationFrame(() => group.current?.setLayout(split.current));
    return () => cancelAnimationFrame(frame);
  }, [mode, group]);

  return (
    <div
      className={styles.pane}
      tabIndex={focusArea ? -1 : undefined}
      data-panel={focusArea ? 'git-detail' : undefined}
    >
      <fieldset className={styles.bar} aria-label={t.detailTab}>
        {options.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            disabled={(short && value === 'split') || (info == null && value === 'info')}
            title={short && value === 'split' ? t.splitUnavailable : label}
            onClick={() => {
              setPreferred(value);
              writePref(MODE_KEY, value);
            }}
          >
            {label}
          </button>
        ))}
      </fieldset>
      <div ref={body} data-detail-body={mode} className={styles.body}>
        <Group
          orientation="vertical"
          groupRef={group}
          defaultLayout={defaultLayout}
          onLayoutChanged={(layout, meta) => {
            if (mode !== 'split' || !meta.isUserInteraction) return;
            split.current = meta.requestedLayout ?? layout;
            onLayoutChanged(layout, meta);
          }}
        >
          <Panel
            id="gitdetail-files"
            defaultSize="60%"
            maxSize={mode === 'info' ? '0%' : '100%'}
            minSize={mode === 'split' ? FILE_MIN : 0}
            style={{ overflow: 'hidden' }}
          >
            <div className={styles.files} inert={mode === 'info'} aria-hidden={mode === 'info'}>
              {files}
            </div>
          </Panel>
          <Separator
            className={styles.separator}
            aria-label={t.resize}
            title={t.resetSplit}
            disabled={mode !== 'split'}
            disableDoubleClick
            onDoubleClick={() => {
              split.current = DEFAULT;
              group.current?.setLayout(DEFAULT);
              onLayoutChanged(DEFAULT, { isUserInteraction: true });
            }}
          />
          <Panel
            id="gitdetail-info"
            defaultSize="40%"
            maxSize={mode === 'files' ? '0%' : '100%'}
            minSize={mode === 'split' ? INFO_MIN : 0}
            style={{ overflow: 'hidden' }}
          >
            <div className={styles.info} inert={mode === 'files'} aria-hidden={mode === 'files'}>
              {info}
            </div>
          </Panel>
        </Group>
      </div>
    </div>
  );
}

/** 로딩·오류·빈 상태를 분할 상단의 같은 자리와 여백으로 보여 준다. */
export function DetailFilesMessage({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <div className={styles.message} role={error ? 'alert' : undefined}>
      {children}
    </div>
  );
}
