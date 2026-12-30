import { settingsStorage } from '@mgit/storage';
import { S } from '@mgit/ui';
import type { ReactNode, Ref } from 'react';
import {
  Group,
  Panel,
  type PanelImperativeHandle,
  Separator,
  useDefaultLayout,
} from 'react-resizable-panels';
import styles from './CommitToolSplit.module.css';

/** 변경 목록 | 커밋 영역 세로 분할의 저장 id (앱 전역 1벌). localStorage 키는 `react-resizable-panels:commit-tool` */
export const COMMIT_SPLIT_LAYOUT_ID = 'commit-tool';
/** 위 칸(변경 목록)·아래 칸(커밋 영역)의 패널 id. 저장된 배치의 키이자 DOM id 다 */
export const COMMIT_CHANGES_PANEL_ID = 'commit-changes';
export const COMMIT_MESSAGE_PANEL_ID = 'commit-message';
/**
 * 커밋 영역의 기본 크기와 최소 크기. 기본 33% 는 1400×900 에서 지금까지의 커밋 영역 높이(약 135px)다. 최소 123px 은
 * 메시지 한 줄 + 대상 한 줄 + 커밋되지 않을 저장소 한 줄 + amend 체크 한 줄(19px) + 단추 한 줄이 들어가는 높이 —
 * 960×600 에서 작업 띠가 두 줄 떠 있어도 단추가 보이고 변경 목록에 세 줄 넘게 남는다
 */
const COMMIT_MESSAGE_DEFAULT = '33%';
const COMMIT_CHANGES_DEFAULT = '67%';
const COMMIT_MESSAGE_MIN = '123px';
/** 변경 목록의 최소 크기 (두 줄) */
const COMMIT_CHANGES_MIN = '52px';

export interface CommitToolSplitProps {
  /** 위 칸: 변경 목록 (트리나 안내) */
  changes: ReactNode;
  /** 아래 칸: 커밋 영역 */
  commit: ReactNode;
  /** 단일 저장소는 본문 및 옵션 단추로도 아래 칸을 펼친다. */
  repoPanel?: {
    ref: Ref<PanelImperativeHandle | null>;
    onResize: (height: number) => void;
  };
}

/** 단일 저장소는 요약과 본문이 분리돼 있어 폴더와 다른 초기 높이와 저장 키를 쓴다. */
export function CommitToolSplit({ changes, commit, repoPanel }: CommitToolSplitProps) {
  const repo = !!repoPanel;
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    storage: settingsStorage,
    id: repo ? 'repo-commit-tool' : COMMIT_SPLIT_LAYOUT_ID,
  });
  return (
    <Group orientation="vertical" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged}>
      <Panel
        id={COMMIT_CHANGES_PANEL_ID}
        defaultSize={repo ? '46%' : COMMIT_CHANGES_DEFAULT}
        minSize={repo ? '64px' : COMMIT_CHANGES_MIN}
        style={{ overflow: 'hidden' }}
      >
        <div className={styles.split}>{changes}</div>
      </Panel>
      <Separator className={styles.separator} aria-label={S.commitTool.resize} />
      <Panel
        id={COMMIT_MESSAGE_PANEL_ID}
        panelRef={repoPanel?.ref}
        onResize={repoPanel ? (size) => repoPanel.onResize(size.inPixels) : undefined}
        defaultSize={repo ? '54%' : COMMIT_MESSAGE_DEFAULT}
        minSize={repo ? '96px' : COMMIT_MESSAGE_MIN}
        style={{ overflow: 'hidden' }}
      >
        <div className={styles.split}>{commit}</div>
      </Panel>
    </Group>
  );
}
