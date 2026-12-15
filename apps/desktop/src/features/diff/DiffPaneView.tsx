import {
  type DiffActions,
  type DiffArrival,
  type DiffCopy,
  type DiffEditTarget,
  type DiffMode,
  type DiffNavigation,
  type DiffPick,
  DiffView,
} from '@mgit/diff-view';
import type { DiffDocument, FileDiff, SubmodulePointerLog } from '@mgit/ipc';
import {
  Button,
  formatDateTime,
  formatShortcut,
  Icon,
  isImeKey,
  isNode,
  isPlainEscape,
  isPrimaryModifier,
  Popover,
  S,
  shortHash,
  ToolButton,
  ToolGroup,
} from '@mgit/ui';
import {
  type KeyboardEvent,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { registerCommand } from '../../command-registry';
import { EditorZoomControls, useEditorZoom } from '../../components/EditorZoom';
import { useRovingToolbar } from '../../components/roving';
import { useCommandTitle } from '../../components/use-command-shortcut';
import type { DiffViewOptions } from '../../store/session-store';
import { DiffFindBar } from './DiffFindBar';
import styles from './DiffPane.module.css';
import { selectedQuery, useDiffFind } from './use-diff-find';

/** 문자열 → 범위 안의 정수 */
function clampInt(text: string, min: number, max: number, fallback: number): number {
  const n = Number.parseInt(text, 10);
  if (Number.isNaN(n)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, n));
}

/** diff 보기 옵션 (DIFF-03). 공백 무시·문맥은 코어가, 줄바꿈·탭 폭은 뷰가 쓴다 */
export type DiffPaneOptions = DiffViewOptions;

export interface DiffFileNavigation {
  index: number;
  total: number;
  move(direction: 1 | -1): void;
}

/** diff 칸 밖(비교 탭의 파일 트리 등)에서 부르는 동작 */
export interface DiffPaneHandle {
  /** 찾기 키(⌘F·⌘G·F3)면 처리하고 true */
  handleFindKey(event: KeyboardEvent): boolean;
  /** 찾기 줄이 열려 있으면 닫고 true */
  closeFind(): boolean;
  /** 본문의 행을 보이게 한다. 이미 보이면 true */
  reveal(row: number): boolean;
  /** 한 화면씩 옮길 때의 행 수 */
  pageRows(): number;
}

export interface DiffPaneViewProps {
  fileNavigation?: DiffFileNavigation;
  arrival?: DiffArrival;
  /** 머리에 보일 경로 (구문 강조 언어도 이 경로로 고른다) */
  path: string;
  /** 머리 오른쪽의 영역 표시 (`commit a1b2c3d4`, `staged`, 범위 등) */
  areaLabel: string;
  /** 머리 아래 안내 한 줄 (머지 commit 의 비교 기준 등) */
  note?: string;
  diff: FileDiff | null;
  document?: DiffDocument | null;
  loading: boolean;
  error: string | null;
  /** 있으면 오류 줄에 "다시 시도" 를 둔다 */
  onRetry?: () => void;
  mode: DiffMode;
  onModeChange: (mode: DiffMode) => void;
  options: DiffPaneOptions;
  onOptionsChange: (patch: Partial<DiffPaneOptions>) => void;
  /** 잘린 diff 의 전체를 요청 ("전체 보기") */
  onLoadFull: () => void;
  /** 있으면 머리 왼쪽에 "← 그래프로" (저장소 탭의 가운데 diff 화면) */
  onBack?: () => void;
  /** 있으면 외부 diff 도구 버튼 (저장소 세션이 필요하다) */
  onDifftool?: () => void;
  /** 현재 디스크의 파일을 별도 편집 탭으로 연다. `at` 은 diff 에서 보던 줄이다 (새 파일 쪽 줄이 없으면 없다) */
  onEditCurrent?: (at?: DiffEditTarget) => void;
  /** 있으면 hunk·줄 단위 stage·되돌리기 (쓰기 동작). 읽기 전용 diff 는 주지 않는다 */
  actions?: DiffActions;
  /** 있으면 변경을 로컬로 복사하는 화살표를 둔다 (`actions` 와 함께 쓰지 않는다) */
  copy?: DiffCopy;
  /** 있으면 줄 고르기다 (`actions`·`copy` 와 함께 쓰지 않는다). 머리와 보기 설정(나란히·한 줄, 전체·문맥, 공백 무시, 보기 옵션)을 두지 않는다 */
  pick?: DiffPick;
  /** 서브모듈 포인터 diff 면 그 사이의 commit 목록 (SUB-04) */
  submoduleLog?: SubmodulePointerLog | null;
  /** 화면이 새로 마운트돼도 찾기 줄을 이어 쓸 객체 (같은 변경 목록·같은 비교 문서) */
  findKey?: object;
  handle?: Ref<DiffPaneHandle>;
}

/**
 * diff 화면 (DIFF-01·02·03): 머리(경로·영역·보기 옵션) + diff. 스토어를 모르고 받은 값과 동작만 그린다 —
 * stage·되돌리기·외부 도구·서브모듈·"← 그래프로" 는 주어졌을 때만 그린다. 저장소 탭의 세션 diff 와
 * 폴더 탭의 읽기 전용 커밋 diff 탭이 함께 쓴다
 */
export function DiffPaneView({
  path,
  areaLabel,
  note,
  diff,
  document,
  loading,
  error,
  onRetry,
  mode,
  onModeChange,
  options,
  onOptionsChange,
  onLoadFull,
  onBack,
  onDifftool,
  onEditCurrent,
  actions,
  copy,
  pick,
  submoduleLog,
  fileNavigation,
  arrival,
  findKey,
  handle,
}: DiffPaneViewProps) {
  const tools = useRovingToolbar<HTMLDivElement>('horizontal');
  const paneRef = useRef<HTMLDivElement>(null);
  const zoom = useEditorZoom(paneRef);
  const ownedFocus = useRef(false);
  /** 파일 로딩으로 본문이 사라져도 탐색 영역의 포커스 소유권을 유지한다. 사용자 이동은 즉시 존중한다. */
  useEffect(() => {
    const track = (event: Event) => {
      ownedFocus.current = isNode(event.target) && !!paneRef.current?.contains(event.target);
    };
    // 포커스는 본문이 그려진 창의 문서에서 본다 (분리한 창)
    const doc = paneRef.current?.ownerDocument ?? window.document;
    ownedFocus.current = !!paneRef.current?.contains(doc.activeElement);
    doc.addEventListener('focusin', track);
    doc.addEventListener('pointerdown', track, true);
    return () => {
      doc.removeEventListener('focusin', track);
      doc.removeEventListener('pointerdown', track, true);
    };
  }, []);
  // 파일 전환으로 본문이 교체되면 소유했던 포커스만 컨테이너와 새 본문에 이어 준다.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!pane || !ownedFocus.current) return;
    const doc = pane.ownerDocument;
    if (doc.activeElement === doc.body) pane.focus({ preventScroll: true });
    if (
      !loading &&
      !error &&
      diff &&
      (diff.newPath ?? diff.oldPath) === path &&
      doc.activeElement === pane
    ) {
      pane
        .querySelector<HTMLElement>('[data-primary-focus="content"]')
        ?.focus({ preventScroll: true });
    }
  });
  const previousTitle = useCommandTitle('diff.previousHunk', S.diff.previousChange);
  const nextTitle = useCommandTitle('diff.nextHunk', S.diff.nextChange);
  const previousFileTitle = useCommandTitle('diff.previousFile', S.diff.previousFile);
  const nextFileTitle = useCommandTitle('diff.nextFile', S.diff.nextFile);
  const [navigation, setNavigation] = useState<DiffNavigation | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [optionsButton, setOptionsButton] = useState<HTMLButtonElement | null>(null);
  const [find, setFind] = useDiffFind(findKey);
  const findInput = useRef<HTMLInputElement>(null);
  /** 열 때마다 바뀐다: 찾기 줄이 그려진 뒤 칸에 포커스를 준다 */
  const [findFocus, setFindFocus] = useState(0);
  useEffect(() => {
    if (findFocus === 0) return;
    findInput.current?.focus();
    findInput.current?.select();
  }, [findFocus]);
  const query = useMemo(
    () => (find.open ? { text: find.text, caseSensitive: find.caseSensitive } : null),
    [find],
  );
  /** 찾기 줄을 열고(고른 글자가 있으면 검색어로 삼는다) 칸에 포커스를 준다 */
  const openFind = () => {
    const picked = paneRef.current ? selectedQuery(paneRef.current) : null;
    if (picked) navigation?.findFrom(picked.row);
    setFind(picked ? { open: true, text: picked.text } : { open: true });
    setFindFocus((n) => n + 1);
  };
  /** 찾기 줄을 닫는다. 포커스가 찾기 줄에 있었으면 위의 포커스 이어 주기가 본문으로 돌린다 */
  const closeFind = () => setFind({ open: false });
  // 닫힌 찾기 줄을 다시 열며 옮길 때: 그 글자의 일치를 찾은 다음에 옮긴다
  const [pendingStep, setPendingStep] = useState<1 | -1 | null>(null);
  useEffect(() => {
    if (pendingStep === null || navigation?.matchText !== find.text) return;
    setPendingStep(null);
    navigation.moveMatch(pendingStep);
  }, [pendingStep, navigation, find.text]);
  /** 다음/이전 일치. 닫혀 있으면 다시 열고, 검색어가 없으면 칸으로 포커스만 옮긴다 */
  const stepFind = (direction: 1 | -1) => {
    if (find.text === '') openFind();
    else if (find.open) navigation?.moveMatch(direction);
    else {
      setFind({ open: true });
      setPendingStep(direction);
    }
  };
  /**
   * 찾기 키. 앱의 ⌘F(로그 찾기)와 같은 키라 명령으로 두면 기본 키가 충돌한다 — 편집기의 ⌘F 처럼 이 칸이 먼저 받는 고정 키다.
   * ⌘G·F3 은 다음(⇧ 이면 이전)
   */
  const handleFindKey = (e: KeyboardEvent): boolean => {
    if (e.defaultPrevented || isImeKey(e) || e.altKey) return false;
    const primary = isPrimaryModifier(e) && !(e.metaKey && e.ctrlKey);
    const key = e.key.toLowerCase();
    if (primary && key === 'f' && !e.shiftKey) openFind();
    else if ((primary && key === 'g') || (key === 'f3' && !e.metaKey && !e.ctrlKey))
      stepFind(e.shiftKey ? -1 : 1);
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  useImperativeHandle(handle, () => ({
    handleFindKey,
    closeFind: () => {
      if (find.open) closeFind();
      return find.open;
    },
    reveal: (row) => navigation?.reveal(row) ?? true,
    pageRows: () => navigation?.pageRows() ?? 1,
  }));
  /** 팝업(보기 옵션)은 포털을 지나 여기로도 키가 오므로 이 칸 안의 것만 받는다. Esc 는 찾기 줄을 먼저 닫는다 */
  const onKeyDown = (e: KeyboardEvent) => {
    if (!paneRef.current?.contains(e.target as Node) || handleFindKey(e)) return;
    if (!find.open || e.defaultPrevented || isImeKey(e) || !isPlainEscape(e)) return;
    e.preventDefault();
    e.stopPropagation();
    closeFind();
  };
  /** 현재 변경 위치를 도구 모음에 반영하고 키보드 명령과 같은 이동 동작을 사용한다. */
  const onNavigationReady = useCallback((element: HTMLElement, next: DiffNavigation) => {
    setNavigation(next);
    void element;
    return () => setNavigation((current) => (current === next ? null : current));
  }, []);
  const hasFile = (direction: 1 | -1) =>
    !!fileNavigation &&
    (direction === 1 ? fileNavigation.index < fileNavigation.total - 1 : fileNavigation.index > 0);
  const canMove = (direction: 1 | -1) =>
    !loading &&
    !error &&
    !!diff &&
    (!!navigation?.canMove(direction) ||
      (hasFile(direction) && !(direction === 1 && diff.truncated)));
  /** 본문이 로딩 UI로 교체되는 동안에도 F7의 명령 영역 안에 포커스를 남긴다. */
  const moveFile = (direction: 1 | -1) => {
    if (loading || !hasFile(direction)) return;
    paneRef.current?.focus({ preventScroll: true });
    fileNavigation?.move(direction);
  };
  /** 잘린 마지막 변경은 전체 조회 안내에 머물며 파일 건너뛰기는 별도 파일 버튼으로만 한다. */
  const move = (direction: 1 | -1) => {
    if (!canMove(direction)) return;
    if (navigation?.moveHunk(direction)) return;
    if (hasFile(direction)) moveFile(direction);
  };
  // 포커스 복귀와 같은 커밋에 명령을 갱신해 이전 로딩 상태가 연속 F7을 삼키지 않게 한다.
  useLayoutEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const cleanups = (
      [
        ['diff.nextHunk', 1],
        ['diff.previousHunk', -1],
      ] as const
    ).map(([id, direction]) =>
      registerCommand(id, el, { enabled: () => canMove(direction), run: () => move(direction) }),
    );
    for (const [id, direction] of [
      ['diff.nextFile', 1],
      ['diff.previousFile', -1],
    ] as const)
      cleanups.push(
        registerCommand(id, el, {
          enabled: () => !loading && hasFile(direction),
          run: () => {
            if (!loading && hasFile(direction)) moveFile(direction);
          },
        }),
      );
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  });
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 칸 안의 조작 요소에서 올라온 찾기 키를 받는다
    <div ref={paneRef} className={styles.pane} data-diff-pane tabIndex={-1} onKeyDown={onKeyDown}>
      {pick ? null : (
        <header className={styles.header}>
          {onBack ? <Button onClick={onBack}>← {S.diff.back}</Button> : null}
          <span className={styles.path} title={path}>
            {path}
          </span>
          <span className={styles.area}>{areaLabel}</span>
          {fileNavigation && (
            <span className={styles.area}>
              {S.diff.filePosition(fileNavigation.index + 1, fileNavigation.total)}
            </span>
          )}
          {onDifftool ? <Button onClick={onDifftool}>{S.history.difftool}</Button> : null}
        </header>
      )}
      <div {...tools} className={styles.options} role="toolbar" aria-label={S.diff.viewToolbar}>
        <EditorZoomControls />
        {onEditCurrent ? (
          <ToolButton
            icon="edit"
            label={S.fileView.editCurrent}
            onClick={() => onEditCurrent(navigation?.editTarget() ?? undefined)}
          />
        ) : null}
        <ToolButton
          icon="search"
          label={S.diff.find}
          title={`${S.diff.find} (${formatShortcut('mod+f')})`}
          pressed={find.open}
          onClick={() => (find.open ? closeFind() : openFind())}
        />
        {pick ? (
          <ToolButton
            icon="wordWrap"
            label={S.diff.wrap}
            pressed={options.wrap}
            onClick={() => onOptionsChange({ wrap: !options.wrap })}
          />
        ) : (
          <>
            {/* 하나의 선택으로 읽히는 짝(나란히·한 줄, 전체·문맥)은 붙인 세그먼트다 */}
            <ToolGroup segmented>
              <Button
                size="compact"
                aria-label={S.diff.split}
                title={S.diff.split}
                aria-pressed={mode === 'split'}
                onClick={() => onModeChange('split')}
              >
                <Icon name="diffSplit" />
              </Button>
              <Button
                size="compact"
                aria-label={S.diff.unified}
                title={S.diff.unified}
                aria-pressed={mode === 'unified'}
                onClick={() => onModeChange('unified')}
              >
                <Icon name="diffUnified" />
              </Button>
            </ToolGroup>
            <ToolGroup segmented>
              <Button
                size="compact"
                aria-pressed={options.fullFile}
                onClick={() => onOptionsChange({ fullFile: true })}
              >
                {S.diff.fullFile}
              </Button>
              <Button
                size="compact"
                aria-pressed={!options.fullFile}
                onClick={() => onOptionsChange({ fullFile: false })}
              >
                {S.diff.contextOnly}
              </Button>
            </ToolGroup>
            <label className={styles.opt}>
              <input
                type="checkbox"
                checked={options.ignoreWhitespace}
                onChange={(e) => onOptionsChange({ ignoreWhitespace: e.target.checked })}
              />
              {S.diff.ignoreWhitespace}
            </label>
          </>
        )}
        {/* 이전·다음 이동은 서로 다른 명령이라 붙이지 않고 묶기만 한다 */}
        {fileNavigation && (
          <ToolGroup>
            <ToolButton
              icon="arrowLeft"
              label={S.diff.previousFile}
              title={previousFileTitle}
              disabled={loading || !hasFile(-1)}
              onClick={() => moveFile(-1)}
            />
            <ToolButton
              icon="arrowRight"
              label={S.diff.nextFile}
              title={nextFileTitle}
              disabled={loading || !hasFile(1)}
              onClick={() => moveFile(1)}
            />
          </ToolGroup>
        )}
        <ToolGroup>
          <ToolButton
            icon="arrowUp"
            label={S.diff.previousChange}
            title={previousTitle}
            disabled={!canMove(-1)}
            onClick={() => move(-1)}
          />
          <span aria-live="polite">
            {!diff ? 0 : (navigation?.current ?? 0)} / {!diff ? 0 : (navigation?.total ?? 0)}
          </span>
          <ToolButton
            icon="arrowDown"
            label={S.diff.nextChange}
            title={diff?.truncated && !navigation?.canMove(1) ? S.diff.loadFullFile : nextTitle}
            disabled={!canMove(1)}
            onClick={() => move(1)}
          />
        </ToolGroup>
        {pick ? null : (
          <ToolButton
            ref={setOptionsButton}
            icon="viewOptions"
            label={S.diff.viewOptions}
            aria-haspopup="dialog"
            aria-expanded={optionsOpen}
            onClick={() => setOptionsOpen((open) => !open)}
          />
        )}
      </div>
      {/* 도구 모음 밖에 둔다 — 안에 두면 포털을 지나온 화살표 키를 도구 모음의 단추 이동이 가로챈다 */}
      <Popover
        open={optionsOpen}
        anchor={optionsButton}
        label={S.diff.viewOptions}
        onClose={(reason) => {
          setOptionsOpen(false);
          if (reason === 'escape') optionsButton?.focus();
        }}
      >
        <div className={styles.optionPopup}>
          <label className={styles.opt}>
            <input
              type="checkbox"
              checked={options.wrap}
              onChange={(e) => onOptionsChange({ wrap: e.target.checked })}
            />
            {S.diff.wrap}
          </label>
          <label className={styles.opt}>
            <input
              type="checkbox"
              checked={options.horizontalSync}
              onChange={(e) => onOptionsChange({ horizontalSync: e.target.checked })}
            />
            {S.diff.horizontalSync}
          </label>
          <label className={styles.opt}>
            {S.diff.highlight}
            <select
              className={styles.select}
              value={options.highlightMode}
              onChange={(e) =>
                onOptionsChange({
                  highlightMode: e.target.value as DiffPaneOptions['highlightMode'],
                })
              }
            >
              <option value="character">{S.diff.highlightCharacter}</option>
              <option value="word">{S.diff.highlightWord}</option>
              <option value="line">{S.diff.highlightLine}</option>
            </select>
          </label>
          <label className={styles.opt}>
            {S.diff.context}
            <input
              type="number"
              className={styles.num}
              min={0}
              max={99}
              value={options.context}
              onChange={(e) => onOptionsChange({ context: clampInt(e.target.value, 0, 99, 3) })}
            />
          </label>
          <label className={styles.opt}>
            {S.diff.tabWidth}
            <select
              className={styles.num}
              value={options.tabWidth}
              onChange={(e) => onOptionsChange({ tabWidth: clampInt(e.target.value, 1, 16, 4) })}
            >
              {Array.from({ length: 16 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
      </Popover>
      {document?.limitReason ? (
        <div className={styles.note}>
          {document.limitReason === 'line-limit'
            ? S.diff.lineLimit(document.old.lineCount, document.new.lineCount)
            : document.limitReason === 'unsupported-file-type'
              ? S.diff.unsupportedFileType
              : document.limitReason === 'non-utf8'
                ? S.diff.nonUtf8
                : document.limitReason === 'binary'
                  ? S.diff.binaryTextUnavailable
                  : document.limitReason}
          {document.limitReason === 'line-limit' ? (
            <Button onClick={onLoadFull} disabled={loading}>
              {S.diff.loadFullFile}
            </Button>
          ) : null}
        </div>
      ) : null}
      {document &&
      !pick &&
      options.ignoreWhitespace &&
      !document.diff.hunks.length &&
      !document.limitReason ? (
        <div className={styles.note}>{S.diff.noWhitespaceChanges}</div>
      ) : null}
      {note ? <div className={styles.note}>{note}</div> : null}
      {error ? (
        <div className={styles.error}>
          {error}
          {onRetry ? <Button onClick={onRetry}>{S.diff.retry}</Button> : null}
        </div>
      ) : null}
      {submoduleLog ? (
        <div className={styles.submoduleLog}>
          <div className={styles.submoduleHead}>
            {S.submodule.pointerLog(submoduleLog.commits.length)}
            {submoduleLog.reversed ? ` ${S.submodule.pointerReversed}` : ''}
          </div>
          {submoduleLog.missing ? (
            <div className={styles.error}>{S.submodule.pointerMissing}</div>
          ) : (
            <ul className={styles.submoduleList}>
              {submoduleLog.commits.map((c) => (
                <li key={c.oid} className={styles.submoduleItem}>
                  <span className={styles.mono}>{shortHash(c.oid)}</span>
                  <span className={styles.submoduleSubject}>{c.subject}</span>
                  <span className={styles.muted}>
                    {c.author} · {formatDateTime(c.time ?? 0)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {find.open ? (
        <DiffFindBar
          state={find}
          onChange={setFind}
          current={navigation?.matchCurrent ?? 0}
          total={navigation?.matchTotal ?? 0}
          truncated={navigation?.matchTruncated ?? false}
          contextOnly={!pick && !options.fullFile}
          onStep={stepFind}
          onClose={closeFind}
          inputRef={findInput}
        />
      ) : null}
      <div className={styles.body}>
        <DiffView
          find={query}
          fontSize={zoom.fontSize}
          fontKey={zoom.fontKey}
          onNavigationReady={onNavigationReady}
          arrival={arrival}
          diff={diff}
          document={document}
          fullFile={options.fullFile}
          horizontalSync={options.horizontalSync}
          highlightMode={options.highlightMode}
          hideModeControls
          path={path}
          mode={mode}
          onModeChange={onModeChange}
          loading={loading}
          wrap={options.wrap}
          tabWidth={options.tabWidth}
          onLoadFull={onLoadFull}
          actions={actions}
          copy={copy}
          pick={pick}
        />
      </div>
    </div>
  );
}
