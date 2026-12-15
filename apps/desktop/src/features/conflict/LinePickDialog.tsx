import type { ConflictDoc, SideLabels } from '@mgit/ipc';
import { type ConflictOnly, conflictBlocks, type ResolutionKind } from '@mgit/merge-editor';
import { settingsStorage } from '@mgit/storage';
import {
  Button,
  formatShortcut,
  isElement,
  isImeKey,
  isPlainEscape,
  matchShortcut,
  S,
  ToolButton,
  ToolGroup,
} from '@mgit/ui';
import {
  type KeyboardEvent,
  type SyntheticEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels';
import { executeCommand } from '../../command-registry';
import { useCommandShortcut, useCommandTitle } from '../../components/use-command-shortcut';
import { useModal } from '../../components/use-modal';
import { diffArrival } from '../../store/diff-origin';
import { changeEditorZoom } from '../../store/editor-preferences';
import type { DiffViewOptions } from '../../store/session-store';
import { type DiffPaneHandle, DiffPaneView } from '../diff/DiffPaneView';
import styles from './LinePickDialog.module.css';
import { keepFocus, LinePickResult } from './LinePickResult';
import { type BlockPick, DEFAULT_PICK, isTouched, nextUnresolved } from './line-pick';
import { useDelayedStatus } from './use-delayed-status';
import { useLinePick } from './use-line-pick';
import { usePickCursor } from './use-pick-cursor';

/** 적용·적용하고 다음 (화면에 적는 키와 받는 키) */
const APPLY_KEY = 'mod+enter';
const APPLY_NEXT_KEY = 'mod+shift+enter';
/** 비교 본문에서 블록을 옮기는 키 */
const BLOCK_KEYS: Readonly<Record<string, 1 | -1>> = { '[': -1, ']': 1 };
/** 비교 | 결과 높이 분할의 저장 id (앱 전역 1벌) */
const LAYOUT_ID = 'line-pick';
const COMPARE_PANEL_ID = 'line-pick-compare';
const RESULT_PANEL_ID = 'line-pick-result';

export interface LinePickDialogProps {
  doc: ConflictDoc;
  /** 충돌 블록 순번 (0부터) */
  index: number;
  path: string;
  labels: SideLabels;
  /** 블록 분류의 이름 (CF-15) */
  kind: string | null;
  /** 세션의 보기 설정. 줄바꿈만 바꾼다 */
  options: DiffViewOptions;
  onOptionsChange: (patch: Partial<DiffViewOptions>) => void;
  /** 고른 줄을 적용한다. 적용하지 못했으면 false (창을 남긴다) */
  onApply: (lines: string[]) => boolean;
  onClose: () => void;
  /** 결과 칸에서 블록마다 지금 어떻게 풀었는지 */
  blockKinds: () => readonly { index: number; kind: ResolutionKind }[];
  /** 다른 블록을 고른다 (적용하지 않는다) */
  onMove: (index: number) => void;
  /** 앞서 블록마다 고른 것과, 그것을 기억시키는 동작 (창을 닫아도 남는다) */
  remembered: ReadonlyMap<number, BlockPick>;
  onRemember: (index: number, pick: BlockPick) => void;
}

/** 줄 단위 선택 (CF-14) */
export function LinePickDialog(props: LinePickDialogProps) {
  const block = conflictBlocks(props.doc)[props.index];
  return block ? <LinePickBody {...props} block={block} /> : null;
}

/** 블록의 해결 상태 이름 */
function stateLabel(kind: ResolutionKind): string {
  const t = S.assist.linePickState;
  return kind === 'bothOursFirst' || kind === 'bothTheirsFirst' ? t.both : t[kind];
}

/**
 * 줄 고르기 창: 위는 비교 본문(diff 화면과 같은 부품의 고르기 모드), 아래는 결과 미리보기. 모달이 떠 있으면 앱의 전역 키가 막히므로
 * 창이 키를 직접 받는다. 블록을 옮겨도 창은 그대로 두고, 블록마다 고른 것을 기억한다
 */
function LinePickBody({
  doc,
  index,
  path,
  labels,
  kind,
  options,
  onOptionsChange,
  onApply,
  onClose,
  blockKinds,
  onMove,
  remembered,
  onRemember,
  block,
}: LinePickDialogProps & { block: ConflictOnly }) {
  const t = S.assist;
  const dialog = useModal(true);
  const pane = useRef<DiffPaneHandle>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const [status, announce] = useDelayedStatus();
  const [picks, setPicks] = useState<ReadonlyMap<number, BlockPick>>(() => new Map(remembered));
  const value = picks.get(index) ?? DEFAULT_PICK;
  /** 이 블록에서 고른 것을 바꾸고 기억시킨다 */
  const remember = (next: BlockPick) => {
    setPicks((last) => new Map(last).set(index, next));
    onRemember(index, next);
  };
  /** 마지막으로 바꾼 쪽 (고른 수를 알릴 쪽) */
  const changedSide = useRef<'ours' | 'theirs'>('ours');
  const state = useLinePick({
    doc,
    index,
    block,
    path,
    labels,
    value,
    onChange: (next, side) => {
      changedSide.current = side;
      remember(next);
    },
  });
  const cursor = usePickCursor({ view: state.view, pick: state.pick, pane });
  // 이 블록에 들어왔을 때의 모습: 앞서 고른 것이 있었는지, 적용에 실패했는지 (블록을 옮기면 새로 잡는다)
  const [entry, setEntry] = useState({ index, restored: isTouched(value), failed: false });
  const { restored, failed } =
    entry.index === index ? entry : { restored: isTouched(value), failed: false };
  if (entry.index !== index) setEntry({ index, restored, failed });

  const kinds = blockKinds();
  const total = conflictBlocks(doc).length;
  const blockKind = kinds.find((at) => at.index === index)?.kind ?? 'unresolved';
  const position = t.linePickPosition(index + 1, total, stateLabel(blockKind));
  const closeKey = useCommandShortcut('repo.close');
  const closeTitle = useCommandTitle('repo.close', S.confirm.cancel);
  const nextKey = useCommandShortcut('diff.nextHunk');
  const previousKey = useCommandShortcut('diff.previousHunk');
  // 기본 키가 없다 — 사용자가 정했을 때만 블록 이동으로 받는다
  const nextFileKey = useCommandShortcut('diff.nextFile');
  const previousFileKey = useCommandShortcut('diff.previousFile');
  const zoomInKey = useCommandShortcut('editor.zoomIn');
  const zoomOutKey = useCommandShortcut('editor.zoomOut');
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    storage: settingsStorage,
    id: LAYOUT_ID,
  });
  // 블록을 옮기면 첫 변경으로 가고 본문이 포커스를 받는다
  // biome-ignore lint/correctness/useExhaustiveDependencies: 블록이 바뀐 것이 새 도착이다.
  const arrival = useMemo(() => diffArrival(1), [index]);

  // 처음 포커스: 비교 본문. 고를 것이 없으면(양쪽이 같으면) 적용
  const initial = useRef(state.identical);
  useEffect(() => {
    const body = dialog.current?.querySelector<HTMLElement>('[data-primary-focus="content"]');
    (initial.current ? applyButton.current : body)?.focus({ preventScroll: true });
  }, [dialog]);

  // 알림: 블록을 옮기면 자리와 상태, 고르면 바꾼 쪽의 고른 수와 결과 줄 수
  const said = useRef({ index, value });
  const { picked, total: pickable } = state.picked(changedSide.current);
  const result = state.lines.length;
  useEffect(() => {
    const before = said.current;
    said.current = { index, value };
    if (before.index !== index) announce(`${t.linePickTitle(index + 1)} · ${position}`);
    else if (before.value !== value)
      announce(t.linePickStatus(changedSide.current, picked, pickable, result));
  }, [index, value, position, picked, pickable, result, announce]);

  /** 적용한다. 적용하지 못했으면 알리고 false */
  const applyLines = (): boolean => {
    const applied = onApply(state.lines.map((line) => line.text));
    // 실패는 바로 읽히는 알림 하나만 남긴다
    if (!applied) announce('');
    setEntry({ index, restored, failed: !applied });
    return applied;
  };
  /** 적용하고 닫는다 */
  const apply = () => {
    if (applyLines()) onClose();
  };
  /** 적용하고 다음 미해결 블록으로. 남은 것이 없으면 닫는다 */
  const applyNext = () => {
    if (total < 2 || !applyLines()) return;
    const next = nextUnresolved(blockKinds(), index);
    if (next === null) onClose();
    else onMove(next);
  };
  /** 앞·뒤 블록으로. 끝에서 돌지 않는다 */
  const moveBlock = (direction: 1 | -1) => {
    const next = index + direction;
    if (next >= 0 && next < total) onMove(next);
  };
  /** Esc 와 닫기 요청: 찾기 줄이 열려 있으면 그것부터 (글자 전체 선택은 본문이 먼저 푼다) */
  const dismiss = () => {
    if (!pane.current?.closeFind()) onClose();
  };
  /** 다음/이전 변경은 비교 본문의 명령이다 (포커스가 본문 밖이어도). 커서가 따라간다 */
  const moveChange = (id: 'diff.nextHunk' | 'diff.previousHunk') => {
    executeCommand(id, dialog.current?.querySelector<HTMLElement>('[data-diff-pane]') ?? null);
    cursor.follow();
  };
  /** 조합을 끝내는 Esc 뒤에 오는 닫기 요청은 무시한다 */
  const imeEscape = useRef(false);

  /** 비교 본문의 키 (커서·고르기·블록 이동) */
  const handleBodyKey = (event: KeyboardEvent): boolean => {
    if (!isElement(event.target) || !event.target.closest('[role="grid"]')) return false;
    const direction = BLOCK_KEYS[event.key];
    if (direction && !(event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)) {
      moveBlock(direction);
      return true;
    }
    return cursor.handleKey(event);
  };
  /** 창의 키: 적용·닫기·변경과 블록 이동·배율, Esc, 찾기, 비교 본문의 키 차례로 하나만 처리한다 */
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    imeEscape.current = isImeKey(event) && event.key === 'Escape';
    if (isImeKey(event) || event.defaultPrevented) return;
    const commands: [string | undefined, () => void][] = [
      [APPLY_KEY, apply],
      [APPLY_NEXT_KEY, applyNext],
      [closeKey, onClose],
      [nextKey, () => moveChange('diff.nextHunk')],
      [previousKey, () => moveChange('diff.previousHunk')],
      [nextFileKey, () => moveBlock(1)],
      [previousFileKey, () => moveBlock(-1)],
      [zoomInKey, () => changeEditorZoom(1)],
      [zoomOutKey, () => changeEditorZoom(-1)],
    ];
    const command = commands.find(([key]) => key && matchShortcut(event, key));
    if (command) command[1]();
    else if (isPlainEscape(event)) dismiss();
    else if (pane.current?.handleFindKey(event)) return;
    else if (!handleBodyKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  /** 포커스를 잃어 키 없이 온 닫기 요청. 닫을지는 여기서 정한다 (기본 닫기를 막는다) */
  const onCancel = (event: SyntheticEvent) => {
    event.preventDefault();
    if (imeEscape.current) imeEscape.current = false;
    else dismiss();
  };

  const note = state.identical
    ? t.linePickIdentical
    : state.model.aligned
      ? undefined
      : t.linePickUnaligned;
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={onCancel}
      onKeyDown={onKeyDown}
      onPointerDown={cursor.hide}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: 누르기가 본문의 포커스를 옮기지 않게만 한다 */}
      <header className={styles.header} onMouseDown={keepFocus}>
        <h1 id={titleId} className={styles.title}>
          {t.linePickTitle(index + 1)}
        </h1>
        <span className={styles.path} title={path}>
          {path.split('/').pop()}
        </span>
        {kind ? <span className={styles.badge}>{kind}</span> : null}
        <span className={styles.spacer} />
        {total > 1 ? (
          <ToolGroup>
            <ToolButton
              icon="arrowLeft"
              label={t.linePickPrevBlock}
              title={`${t.linePickPrevBlock} ([)`}
              disabled={index === 0}
              onClick={() => moveBlock(-1)}
            />
            <span className={styles.position} data-testid="line-pick-position">
              {position}
            </span>
            <ToolButton
              icon="arrowRight"
              label={t.linePickNextBlock}
              title={`${t.linePickNextBlock} (])`}
              disabled={index === total - 1}
              onClick={() => moveBlock(1)}
            />
          </ToolGroup>
        ) : null}
        {failed ? (
          <span role="alert" className={styles.failed}>
            {t.linePickApplyFailed}
          </span>
        ) : null}
        <Button title={closeTitle} onClick={onClose}>
          {S.confirm.cancel}
        </Button>
        <Button
          ref={applyButton}
          variant={total > 1 ? 'secondary' : 'primary'}
          title={`${t.linePickApply} (${formatShortcut(APPLY_KEY)})`}
          onClick={apply}
        >
          {t.linePickApply}
        </Button>
        {total > 1 ? (
          <Button
            variant="primary"
            title={`${t.linePickApplyNext} (${formatShortcut(APPLY_NEXT_KEY)})`}
            onClick={applyNext}
          >
            {t.linePickApplyNext}
          </Button>
        ) : null}
      </header>
      {restored || blockKind !== 'unresolved' ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: 누르기가 본문의 포커스를 옮기지 않게만 한다
        <div className={styles.notices} onMouseDown={keepFocus}>
          {blockKind === 'unresolved' ? null : <span>{t.linePickOverwrite}</span>}
          {restored ? (
            <span className={styles.restored}>
              {t.linePickRestored}
              <Button
                size="compact"
                onClick={() => {
                  remember(DEFAULT_PICK);
                  setEntry({ index, restored: false, failed });
                }}
              >
                {t.linePickReset}
              </Button>
            </span>
          ) : null}
        </div>
      ) : null}
      <Group orientation="vertical" defaultLayout={defaultLayout} onLayoutChanged={onLayoutChanged}>
        <Panel
          id={COMPARE_PANEL_ID}
          defaultSize="65%"
          minSize="160px"
          style={{ overflow: 'hidden' }}
        >
          <div className={styles.panel}>
            <DiffPaneView
              path={path}
              areaLabel=""
              note={note}
              diff={state.view.diff}
              document={state.view.document}
              loading={false}
              error={null}
              mode="split"
              onModeChange={() => {}}
              options={options}
              onOptionsChange={onOptionsChange}
              onLoadFull={() => {}}
              arrival={arrival}
              pick={cursor.pick}
              handle={pane}
            />
          </div>
        </Panel>
        <Separator className={styles.separator} aria-label={t.linePickResize} />
        <Panel id={RESULT_PANEL_ID} defaultSize="35%" minSize="88px" style={{ overflow: 'hidden' }}>
          <LinePickResult
            key={index}
            state={state}
            path={path}
            baseLabel={labels.base}
            options={options}
          />
        </Panel>
      </Group>
      <div role="status" className={styles.status}>
        {status}
      </div>
    </dialog>
  );
}
