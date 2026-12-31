import { historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands';
import { indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { highlightSelectionMatches, openSearchPanel, searchKeymap } from '@codemirror/search';
import { EditorState, type Extension } from '@codemirror/state';
import {
  scrollPastEnd as allowScrollPastEnd,
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { codeHighlighter } from '@mgit/diff-view';
import type { FsEncoding, HeadState, SessionId } from '@mgit/ipc';
import { editorKeymap, languageFor } from '@mgit/merge-editor';
import {
  Button,
  ConfirmDialog,
  formatShortcut,
  Icon,
  type IconName,
  S,
  ToolButton,
  ToolGroup,
} from '@mgit/ui';
import {
  type ComponentProps,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { registerCommand } from '../../command-registry';
import { EditorZoomControls, useEditorZoom } from '../../components/EditorZoom';
import { useRovingToolbar } from '../../components/roving';
import { isModalOpen } from '../../global-keys';
import { useAppStore } from '../../store';
import {
  getEditorPreferences,
  setBlameWidth,
  setEditorPreferences,
  useEditorPreferences,
} from '../../store/editor-preferences';
import { type EditorFile, fileEditors } from '../../store/file-editor-store';
import { selectMarkdownMode, useMarkdownTabMode } from '../../store/markdown-tab-modes';
import { getFolderStore, getSessionStore } from '../../store/session-registry';
import { useEditorDoc, useEditorImageEpoch } from '../../store/use-file-editors';
import { openFileComparison } from '../history/comparison';
import { EncodingMenu, encodingName } from './EncodingMenu';
import {
  annotationExtension,
  type ChangePreview,
  type GitBase,
  setGitBase,
} from './editor/annotations';
import { documentIndent } from './editor/document-indent';
import { editingAssist } from './editor/editing-assist';
import { editorContextItems } from './editor/editor-context';
import { fileSearch } from './editor/file-search';
import { refreshFontMetrics } from './editor/font-metrics';
import { formatText } from './editor/formatter';
import { formatterParser } from './editor/formatter-language';
import {
  focusKeepingScroll,
  replaceState,
  resizeEditorFont,
  restoreScroll,
  type ScrollPlace,
} from './editor/keep-scroll';
import { panelTheme } from './editor/panel-theme';
import { searchPhrases } from './editor/phrases';
import { editorTheme } from './editor/theme';
import styles from './FileEditor.module.css';
import { canHighlight, FileLoading, type FileViewRepoTools } from './FileView';
import {
  MarkdownPreview,
  type PreviewControls,
  type PreviewSource,
} from './markdown/MarkdownPreview';
import { type MarkdownMode, markdownViewState, previewKind } from './markdown/preview-state';
import { useScrollSync } from './markdown/use-scroll-sync';

/** SVG 를 미리 볼 때만 불러온다 (편집기 초기 묶음에 넣지 않는다) */
const SvgPreview = lazy(() =>
  import('./image/SvgPreview').then((module) => ({ default: module.SvgPreview })),
);

/** HEAD 가 가리키는 곳을 비교할 값 (branch·commit). refs 를 다시 읽어 객체가 새로 와도 같은 곳이면 같다 */
export function headKeyOf(head: HeadState | null | undefined): string {
  if (!head) return '';
  switch (head.state) {
    case 'attached':
      return `attached:${head.branch}:${head.oid}`;
    case 'detached':
      return `detached:${head.oid}`;
    case 'unborn':
      return `unborn:${head.branch}`;
  }
}

/** 문서에 적어 둔 보던 자리 */
function savedPlace(doc: EditorFile): ScrollPlace {
  return { top: doc.scrollTop, left: doc.scrollLeft };
}

/** 보기 모드 단추의 아이콘 */
const MODE_ICON: Record<MarkdownMode, IconName> = {
  edit: 'edit',
  preview: 'preview',
  split: 'splitView',
};

/** 위 줄에 보일 들여쓰기 이름 (`탭`·`공백 2칸`) */
function indentLabel(unit: string): string {
  return unit.startsWith('\t') ? S.fileEditor.indentTabs : S.fileEditor.indentSpaces(unit.length);
}

/**
 * 일반 파일 편집기 확장. 저장과 조합 이벤트는 문서 저장소에 전달한다. 편집 보조(`editingAssist`)의 키 묶음은
 * 기본 keymap 보다 앞에 둔다(Backspace 의 괄호 쌍 지우기가 먼저). `scrollPastEnd` 가 켜져 있으면 본문 아래에 편집기 높이만큼
 * 여백을 두어 마지막 줄도 화면 맨 위까지 올릴 수 있다 (파일 편집기만, 찾기 창 미리보기·병합·diff 는 그대로)
 */
function extensions(
  doc: EditorFile,
  autoCloseBrackets: boolean,
  scrollPastEnd: boolean,
): Extension {
  const readOnly = doc.mutationLocked === true;
  return [
    editorTheme,
    panelTheme,
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    lineNumbers(),
    drawSelection(),
    highlightActiveLine(),
    indentOnInput(),
    fileSearch,
    EditorState.phrases.of(searchPhrases()),
    highlightSelectionMatches(),
    syntaxHighlighting(codeHighlighter),
    editingAssist({ autoCloseBrackets, readOnly, indentUnit: documentIndent(doc) }),
    EditorView.contentAttributes.of({ 'aria-label': S.fileEditor.content, spellcheck: 'false' }),
    keymap.of([
      {
        key: 'Mod-s',
        run: () => {
          void (doc.explicitSave?.() ?? fileEditors.save(doc));
          return true;
        },
      },
      ...editorKeymap,
      ...historyKeymap,
      ...searchKeymap,
      indentWithTab,
    ]),
    EditorView.domEventHandlers({
      compositionstart: () => {
        fileEditors.composition(doc, true);
        return false;
      },
      compositionend: () => {
        fileEditors.composition(doc, false);
        return false;
      },
      keydown: (event) => {
        // 앱의 Git 실행 취소나 전역 찾기가 텍스트 편집 명령을 가로채지 않게 한다.
        if (
          (event.ctrlKey || event.metaKey) &&
          !event.altKey &&
          ['z', 'y', 's', 'f', 'h'].includes(event.key.toLowerCase()) &&
          // ⌘⇧F 는 파일에서 찾기다 (이 파일 안의 찾기는 ⌘F)
          !(event.shiftKey && event.key.toLowerCase() === 'f')
        )
          event.stopPropagation();
        return false;
      },
      // 분할 보기의 미리보기 동기화는 커서 줄을 쓴다. 우클릭은 커서를 옮기지 않으므로 누른 줄을 현재 줄로 삼는다. 선택 안을
      // 누르면 복사할 선택을, 조합 중이면 조합을 지킨다. 공용 메뉴는 이 뒤에 선택을 읽는다. SVG 의 그림에는 맞출 줄이 없다
      contextmenu: (event, view) => {
        if (
          doc.composing ||
          previewKind(doc.path) === 'svg' ||
          view.dom.parentElement?.dataset.markdownMode !== 'split'
        )
          return false;
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
        const inside = (range: { from: number; to: number; empty: boolean }) =>
          !range.empty && pos !== null && pos >= range.from && pos <= range.to;
        if (pos !== null && !view.state.selection.ranges.some(inside))
          view.dispatch({ selection: { anchor: pos }, userEvent: 'select.pointer' });
        return false;
      },
      // CodeMirror 의 마우스 처리보다 먼저 돈다 (확장의 처리기가 앞이다)
      mousedown: (_event, view) => {
        focusKeepingScroll(view);
        return false;
      },
      scroll: (_event, view) => {
        if (view.scrollDOM.clientHeight > 0) {
          doc.scrollTop = view.scrollDOM.scrollTop;
          doc.scrollLeft = view.scrollDOM.scrollLeft;
        }
        return false;
      },
    }),
    doc.wrap ? EditorView.lineWrapping : [],
    scrollPastEnd ? allowScrollPastEnd() : [],
  ];
}

/**
 * 문서의 그림 재확인 신호(`imageEpoch`)를 받아 미리보기에 넘긴다. 검사마다(2초) 오르므로 편집기 전체가 아니라 미리보기만
 * 다시 그린다 (F1)
 */
function DocMarkdownPreview({
  doc,
  ...props
}: { doc: EditorFile } & Omit<ComponentProps<typeof MarkdownPreview>, 'checkKey'>) {
  const checkKey = useEditorImageEpoch(doc);
  return <MarkdownPreview {...props} checkKey={checkKey} />;
}

/** 탭이 사라져도 남는 EditorState를 표시하며 디스크 충돌은 명시적 확인 후 해결한다. */
export function FileEditor({
  doc,
  absolutePath,
  plainTextOnly = false,
  repoTools,
  repoPath,
  source,
  refreshEpoch = 0,
  onEncoding,
  onOpenPath,
}: {
  doc: EditorFile;
  absolutePath?: string;
  plainTextOnly?: boolean;
  repoPath?: string | null;
  source?: PreviewSource;
  refreshEpoch?: number;
  repoTools?: FileViewRepoTools | null;
  /** 머리줄 인코딩 단추에서 고른 인코딩으로 다시 연다 (R2). 주지 않으면 인코딩은 글자로만 보인다 */
  onEncoding?: (encoding: FsEncoding | null) => void;
  /** 미리보기의 로컬 파일 링크를 연다 (탭의 루트 기준 경로) */
  onOpenPath?: (path: string) => void;
}) {
  const editTools = useRovingToolbar<HTMLDivElement>('horizontal');
  const viewTools = useRovingToolbar<HTMLDivElement>('horizontal');
  const historyTools = useRovingToolbar<HTMLDivElement>('horizontal');
  // 이 문서가 바뀔 때만 다시 그린다 — 다른 문서의 입력·저장, 바뀐 것 없는 검사에는 깨지 않는다 (F1)
  useEditorDoc(doc);
  const host = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  // 숨은 동안 화면을 다시 만들어 되돌리지 못한 자리. 보일 때 한 번 되돌린다
  const pendingScroll = useRef<ScrollPlace | null>(null);
  /**
   * 화면을 공유 상태에 맞춘다: 편집기 설정까지 다시 구성한 상태를 한 번에 보이고 보던 자리를 지킨다. 원문을 다시 읽은 문서는
   * 설정이 빈 상태라, 상태를 맞추는 곳은 모두 이 함수를 써야 줄 번호·단축키·스크롤이 사라지지 않는다. 숨은 편집기는 마지막으로
   * 보이던 자리를 적어 둔다
   */
  const syncState = (view: EditorView) => {
    if (view.state === doc.state) return;
    const { autoCloseBrackets, scrollPastEnd } = getEditorPreferences();
    const { state } = doc.state.update({
      effects: doc.controls.reconfigure(extensions(doc, autoCloseBrackets, scrollPastEnd)),
    });
    fileEditors.update(doc, state);
    if (!replaceState(view, state)) pendingScroll.current ??= savedPlace(doc);
  };
  /** 적어 둔 자리가 있고 이제 보이면 되돌린다 */
  const restorePending = () => {
    const view = viewRef.current;
    const place = pendingScroll.current;
    if (view && place && restoreScroll(view, place)) pendingScroll.current = null;
  };
  const restorePendingRef = useRef(restorePending);
  restorePendingRef.current = restorePending;
  const zoom = useEditorZoom(paneRef);
  useLayoutEffect(() => {
    if (host.current) resizeEditorFont(host.current, viewRef.current, zoom.fontSize);
  }, [zoom.fontSize]);
  const [confirm, setConfirm] = useState<'reload' | 'overwrite' | null>(null);
  const preferences = useEditorPreferences();
  const [overrides, setOverrides] = useState<Partial<typeof preferences>>({});
  const prefs = { ...preferences, ...overrides };
  const [formatting, setFormatting] = useState(false);
  const [formatError, setFormatError] = useState<string | null>(null);
  const [gitSession, setGitSession] = useState<SessionId | null>(null);
  // HEAD 가 바뀐 횟수 (commit·checkout·reset 등). blame·HEAD 원문은 이때만 다시 조회한다 (N6)
  const [headEpoch, setHeadEpoch] = useState(0);
  // 조회가 필요해진 횟수와 마지막으로 결과를 넣은 횟수. 둘이 다르면 입력이 멈춘 뒤 조회한다
  const [queryEpoch, setQueryEpoch] = useState(0);
  // 처음에는 같은 값이라 조회하지 않는다 — 저장소 세션이 정해져 차례가 오를 때 첫 조회를 한 번 한다
  const [loadedEpoch, setLoadedEpoch] = useState(0);
  const [changePreview, setChangePreview] = useState<ChangePreview | null>(null);
  const formatBusy = useRef(false);
  const canFormat = formatterParser(source?.path ?? doc.path) !== null;
  /** 현재 초안에만 포맷 결과를 적용하며 저장 큐와 실행 취소를 공유한다. */
  const format = async (): Promise<boolean> => {
    if (
      !canFormat ||
      formatBusy.current ||
      doc.composing ||
      doc.mutationLocked ||
      doc.status === 'conflict'
    )
      return false;
    formatBusy.current = true;
    setFormatting(true);
    setFormatError(null);
    const sequence = doc.sequence;
    const generation = doc.generation;
    try {
      const text = await formatText(
        doc.state.doc.toString(),
        source?.path ?? doc.path,
        prefs.printWidth,
      );
      if (
        doc.sequence !== sequence ||
        doc.generation !== generation ||
        doc.mutationLocked ||
        doc.composing
      )
        throw new Error(S.fileEditor.formatStale);
      const view = viewRef.current;
      if (!view || view.state !== doc.state) return false;
      if (text !== doc.state.doc.toString())
        view.dispatch({
          changes: { from: 0, to: doc.state.doc.length, insert: text },
          annotations: isolateHistory.of('full'),
          userEvent: 'input.format',
        });
      return true;
    } catch (cause) {
      setFormatError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      formatBusy.current = false;
      setFormatting(false);
    }
  };
  /** 명시적 저장에서만 선택적으로 포맷하고 자동 저장은 기존 큐를 유지한다. */
  const saveExplicit = async () => {
    if (prefs.formatOnSave && canFormat && !(await format())) return false;
    return fileEditors.save(doc);
  };
  useEffect(() => {
    doc.explicitSave = saveExplicit;
    const unregister = paneRef.current
      ? registerCommand('editor.format', paneRef.current, {
          enabled: () => canFormat && !formatting && !doc.composing && !doc.mutationLocked,
          run: () => void format(),
        })
      : undefined;
    const view = viewRef.current;
    if (view)
      editorContextItems.set(view, () => [
        ...(markdownVisible && mode === 'split'
          ? [
              {
                label: S.markdown.syncPreview,
                disabled: !highlighting,
                separator: true,
                onSelect: syncPreview,
              },
            ]
          : []),
        {
          label: S.fileEditor.format,
          disabled: !canFormat || formatting,
          separator: true,
          onSelect: () => void format(),
        },
        {
          label: S.comparison.file,
          disabled: gitSession === null || !repoTools,
          onSelect: () => {
            if (gitSession !== null && repoTools)
              void openFileComparison(
                gitSession,
                repoPath ?? getSessionStore(gitSession)?.getState().path ?? '',
                repoTools.path,
              );
          },
        },
        ...(['currentBlame', 'allBlame', 'changeMarkers'] as const).map((key) => ({
          label: `${prefs[key] ? '✓ ' : ''}${S.fileEditor[key]}`,
          disabled: !repoTools,
          onSelect: () => setOverrides((old) => ({ ...old, [key]: !prefs[key] })),
        })),
        { label: S.fileEditor.editorDefaults, onSelect: () => setOverrides({}) },
      ]);
    return () => {
      unregister?.();
      delete doc.explicitSave;
      if (view) editorContextItems.delete(view);
    };
  });
  // 저장소 세션은 현재 파일의 소속으로 고정한다. 폴더 탭에서도 다른 저장소의 이력을 섞지 않는다.
  // biome-ignore lint/correctness/useExhaustiveDependencies: source와 도구 객체는 매 렌더 새로 생성되므로 식별자만 추적한다.
  useEffect(() => {
    let live = true;
    setGitSession(null);
    if (!source || !repoTools) return;
    if (getSessionStore(source.session)) setGitSession(source.session);
    else if (repoPath)
      void useAppStore.getState().withRepoSession(source.session, repoPath, (state) => {
        if (live) setGitSession(state.id);
      });
    return () => {
      live = false;
    };
  }, [source?.session, repoPath, repoTools?.path]);
  // HEAD 가 가리키는 곳이 바뀔 때만 다시 조회한다. 상태(stage·작업 트리)나 원격 ref 변화로는 blame·HEAD 원문이
  // 바뀌지 않는다 (자동 저장마다 오는 status 갱신으로 다시 조회하던 것을 없앴다, N6)
  useEffect(() => {
    if (gitSession === null) return;
    return getSessionStore(gitSession)?.subscribe((now, before) => {
      if (headKeyOf(now.refs.head) !== headKeyOf(before.refs.head))
        setHeadEpoch((epoch) => epoch + 1);
    });
  }, [gitSession]);
  const annotating = !!repoTools && (prefs.currentBlame || prefs.allBlame || prefs.changeMarkers);
  // 다시 조회할 때: 저장소 세션이 정해짐, 원문 교체(다시 읽기), HEAD 변경, 새로고침, 주석을 켬. 입력으로는 조회하지 않고
  // 조회해 둔 blame 을 편집에 맞춰 옮긴다 (`annotations.ts` `mapBlame`). 저장소 세션이 정해지기 전에는 차례를 올리지 않는다
  // — 문서가 붙을 때와 세션이 정해질 때 두 번 올라 첫 조회가 한 번 더 도는 일을 막는다 (조회는 세션이 있어야 한다)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 조회가 필요해진 신호만 센다.
  useEffect(() => {
    if (gitSession === null) return;
    setQueryEpoch((epoch) => epoch + 1);
  }, [
    doc,
    gitSession,
    doc.generation,
    headEpoch,
    refreshEpoch,
    prefs.currentBlame,
    prefs.allBlame,
    prefs.changeMarkers,
  ]);
  const needsQuery = loadedEpoch !== queryEpoch;
  // 조회는 입력이 0.5초 멈춘 뒤 한 번 한다. 응답이 오기 전에 원문이 바뀌었으면 버리고 다음 멈춤에 다시 한다 (조회한
  // 원문과 맞지 않는 blame 을 넣지 않는다). 조회할 것이 없는 동안에는 원문 변경을 보지 않는다
  // biome-ignore lint/correctness/useExhaustiveDependencies: 조회가 필요할 때만 sequence 를 본다.
  useEffect(() => {
    if (!needsQuery || !source || !repoTools || gitSession === null || doc.composing) return;
    if (!annotating) {
      setLoadedEpoch(queryEpoch);
      return;
    }
    let live = true;
    const sequence = doc.sequence;
    const epoch = queryEpoch;
    const timer = setTimeout(() => {
      const text = doc.state.doc.toString();
      void Promise.all([
        prefs.currentBlame || prefs.allBlame
          ? source.client.blameContents(gitSession, repoTools.path, text, false).catch(() => [])
          : Promise.resolve([]),
        prefs.changeMarkers
          ? source.client
              .revisionFileContent(gitSession, 'HEAD', repoTools.path)
              .then((head) => head ?? '')
              .catch(() => null)
          : Promise.resolve(null),
      ]).then(([lines, head]) => {
        if (!live || doc.sequence !== sequence || doc.composing) return;
        installGitBase({ lines, head });
        setLoadedEpoch(epoch);
      });
    }, 500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [
    needsQuery,
    queryEpoch,
    needsQuery ? doc.sequence : -1,
    doc.composing,
    gitSession,
    annotating,
  ]);
  /** 조회 결과를 문서 상태에 넣는다. 화면이 이 문서를 보이고 있으면 화면으로, 아니면 공유 상태에 바로 넣는다 */
  const installGitBase = (base: GitBase) => {
    const view = viewRef.current;
    if (view && view.state === doc.state) view.dispatch({ effects: setGitBase.of(base) });
    else fileEditors.update(doc, doc.state.update({ effects: setGitBase.of(base) }).state);
  };
  // 주석 표시는 설정·세션이 바뀌거나 원문이 교체됐을 때만 다시 구성한다. 글자를 칠 때마다 다시 만들지 않는다 —
  // blame·변경 표시는 문서 상태 안에서 편집을 따라 바뀐다 (N6)
  // biome-ignore lint/correctness/useExhaustiveDependencies: 표시 설정과 원문 교체만 다시 구성할 신호다.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !doc.annotations) return;
    syncState(view);
    view.dispatch({
      effects: doc.annotations.reconfigure(
        annotating
          ? annotationExtension({
              current: prefs.currentBlame,
              all: prefs.allBlame,
              changes: prefs.changeMarkers,
              blameWidth: prefs.blameWidth,
              onBlameWidth: setBlameWidth,
              openCommit: (oid) => {
                const folder = source ? getFolderStore(source.session) : undefined;
                if (folder && repoPath) folder.getState().revealTimelineCommit(repoPath, oid);
                else if (gitSession !== null)
                  void getSessionStore(gitSession)?.getState().jumpToCommit(oid);
                const app = useAppStore.getState();
                if (app.dock.tool !== 'git' || app.dock.gitTab !== 'log')
                  app.toggleDock('git', 'log');
              },
              preview: setChangePreview,
            })
          : [],
      ),
    });
  }, [
    doc,
    doc.generation,
    annotating,
    prefs.currentBlame,
    prefs.allBlame,
    prefs.changeMarkers,
    prefs.blameWidth,
    gitSession,
    repoPath,
  ]);

  const [wrap, setWrap] = useState(doc.wrap);
  /** 미리보기를 줄 수 있는 문서의 종류 (없으면 null). Markdown 문법에 기대는 일은 `markdownVisible` 로 가른다 */
  const preview = plainTextOnly ? null : previewKind(source?.path ?? doc.path);
  const viewState = markdownViewState(doc.fileKey);
  const highlighting = canHighlight(doc.state.doc.lines, doc.state.doc.length);
  const markdownSource = preview === 'markdown' ? source : undefined;
  const markdownMode = useMarkdownTabMode(markdownSource, absolutePath, highlighting);
  const [svgMode, setSvgMode] = useState(viewState.mode);
  const mode = markdownSource ? markdownMode : svgMode;
  const [ratio, setRatio] = useState(viewState.ratio);
  const [horizontal, setHorizontal] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const previewPane = useRef<HTMLDivElement>(null);
  const previewControls = useRef<PreviewControls>(null);
  const [previewText, setPreviewText] = useState(() => doc.state.doc.toString());
  const previewVisible = preview !== null && mode !== 'edit' && !!source;
  /** 원문 줄·글자를 지닌 Markdown 미리보기가 보이는지 (줄 맞춤과 미리보기 안의 찾기가 있다) */
  const markdownVisible = previewVisible && preview === 'markdown';
  const scrollSync = useScrollSync({
    doc,
    viewRef,
    previewControls,
    previewText,
    enabled: markdownVisible && mode === 'split' && highlighting && prefs.markdownScrollSync,
  });
  const switchMode = (next: MarkdownMode) => {
    const view = viewRef.current;
    if (view && !host.current?.hidden) {
      doc.scrollTop = view.scrollDOM.scrollTop;
      doc.scrollLeft = view.scrollDOM.scrollLeft;
    }
    if (markdownSource) selectMarkdownMode(markdownSource.session, markdownSource.path, next);
    else {
      viewState.mode = next;
      setSvgMode(next);
    }
    if (!doc.composing) setPreviewText(doc.state.doc.toString());
  };
  /** 미리보기를 커서 줄로 한 번 옮긴다. 아직 그리지 않은 초안이 있으면 먼저 그려 줄이 어긋나지 않게 한다 (조합 중은 제외) */
  const syncPreview = () => {
    const view = viewRef.current;
    if (!view) return;
    if (!doc.composing) flushSync(() => setPreviewText(doc.state.doc.toString()));
    scrollSync.current?.reset();
    previewControls.current?.revealLine(
      view.state.doc.lineAt(view.state.selection.main.head).number,
    );
    view.focus();
  };
  /** 미리보기 안에서 찾는다. 보기 모드는 그대로 둔다 */
  const findInPreview = () => previewControls.current?.openFind();
  /** 편집기의 찾기·바꾸기 창을 연다. 편집기가 숨은 미리보기 전용 보기에서만 편집 보기로 바꾼다 */
  const findInEditor = () => {
    if (previewVisible && mode === 'preview') switchMode('edit');
    host.current?.ownerDocument.defaultView?.requestAnimationFrame(() => {
      const view = viewRef.current;
      if (view) {
        openSearchPanel(view);
        view.requestMeasure();
      }
    });
  };
  /**
   * 미리보기에서 고른 원문 줄로 이 편집기의 커서를 옮겨 가운데에 보이고 포커스를 준다. 같은 문서를 두 그룹이 열 수 있어
   * 공유 요청(`fileEditors.reveal`)이 아니라 이 화면에 직접 한다. 미리보기 전용 보기면 분할로 바꾸고, 폭이 줄어 다시 흐른
   * 미리보기도 그 줄에 맞춘다. 미리보기는 조금 늦은 초안일 수 있어 줄은 지금 문서 안으로 자른다
   */
  const revealSource = (line: number) => {
    const view = viewRef.current;
    // 조합 중에 선택을 옮기면 조합이 깨진다
    if (!view || doc.composing) return;
    if (mode === 'preview') {
      flushSync(() => switchMode('split'));
      previewControls.current?.revealLine(line);
    }
    scrollSync.current?.reset();
    syncState(view);
    const target = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
    // 보여 달라는 위치가 되돌릴 자리보다 먼저다
    pendingScroll.current = null;
    view.dispatch({
      selection: { anchor: target.from },
      effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
      userEvent: 'select',
    });
    // 메뉴가 열린 동안에는 포커스가 메뉴에 갇히고, 닫히면 열기 전 자리(미리보기)로 돌아간다. 그 뒤에 옮긴다
    host.current?.ownerDocument.defaultView?.requestAnimationFrame(() => viewRef.current?.focus());
  };
  useEffect(() => {
    setSvgMode(viewState.mode);
    setRatio(viewState.ratio);
    setWrap(doc.wrap);
    setPreviewText(doc.state.doc.toString());
  }, [doc, viewState]);
  // 폴더 설정을 바꿔 미리보기가 나타날 때도 숨겨진 동안 바뀐 원문을 즉시 그린다.
  useLayoutEffect(() => {
    if (previewVisible && !doc.composing) setPreviewText(doc.state.doc.toString());
  }, [doc, previewVisible]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: sequence는 초안 변경, composing은 IME 완료 신호다.
  useEffect(() => {
    if (!previewVisible || doc.composing) return;
    const timer = setTimeout(() => setPreviewText(doc.state.doc.toString()), 300);
    return () => clearTimeout(timer);
  }, [doc, doc.sequence, doc.composing, previewVisible]);
  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    const resize = () => {
      setHorizontal(element.getBoundingClientRect().width >= 800);
      restorePendingRef.current();
    };
    resize();
    const observer = new (element.ownerDocument.defaultView?.ResizeObserver ?? ResizeObserver)(
      resize,
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 보기 배치가 바뀌면 숨겨졌던 편집기 크기를 다시 측정한다.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view && mode !== 'preview') {
      view.scrollDOM.scrollTop = doc.scrollTop;
      view.scrollDOM.scrollLeft = doc.scrollLeft;
    }
    restorePendingRef.current();
    view?.requestMeasure();
  }, [doc, mode, horizontal, ratio]);

  /** 도구 모음의 찾기가 미리보기 안의 찾기인지: 미리보기만 보이고 그 안에 원문이 그려져 있을 때 */
  const previewOnlyFind = markdownVisible && mode === 'preview' && highlighting;

  useLayoutEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      root: host.current.ownerDocument,
      state: doc.state,
      dispatchTransactions: (transactions, current) => {
        // 구조 변경 중에는 늦은 입력이 이동 전 경로의 초안을 되살리지 못하게 한다.
        if (doc.mutationLocked && transactions.some((transaction) => transaction.docChanged))
          return;
        const head = current.state.selection.main.head;
        current.update(transactions);
        if (current.hasFocus && head !== current.state.selection.main.head)
          scrollSync.current?.cursor();
        fileEditors.update(doc, current.state);
      },
    });
    viewRef.current = view;
    const { autoCloseBrackets, scrollPastEnd } = getEditorPreferences();
    view.dispatch({
      effects: doc.controls.reconfigure(extensions(doc, autoCloseBrackets, scrollPastEnd)),
    });
    // 다시 연 문서는 보던 자리로 (처음 여는 문서는 맨 위라 되돌릴 것이 없다)
    const place = savedPlace(doc);
    pendingScroll.current = place.top > 0 || place.left > 0 ? place : null;
    restorePendingRef.current();
    return () => {
      // 숨은 편집기(미리보기·최대화한 도구 창)의 스크롤은 0 으로 읽히므로 마지막으로 보이던 자리를 둔다
      if (view.scrollDOM.clientHeight > 0) {
        doc.scrollTop = view.scrollDOM.scrollTop;
        doc.scrollLeft = view.scrollDOM.scrollLeft;
      }
      viewRef.current = null;
      view.destroy();
    };
  }, [doc, scrollSync]);

  // 다른 화면에서 같은 파일을 편집하거나 원문을 다시 읽으면 공유 상태로 맞춘다.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view) syncState(view);
    const focus = doc.revealFocus;
    const ownsReveal = !focus || (source?.session === focus.session && source.path === focus.path);
    if (view && focus && ownsReveal && preview !== null && mode === 'preview') {
      switchMode('edit');
      return;
    }
    if (view && ownsReveal && !host.current?.closest('[hidden], [inert]')) {
      if (doc.revealPosition !== undefined) {
        // 보여 달라는 위치가 있으면 되돌릴 자리보다 먼저다 (자리는 요청이 정한다 — diff 의 맨 위 줄은 맨 위)
        pendingScroll.current = null;
        view.dispatch({
          effects: EditorView.scrollIntoView(doc.revealPosition, {
            y: doc.revealAlign ?? 'center',
          }),
        });
        delete doc.revealPosition;
        delete doc.revealAlign;
      }
      if (focus) {
        view.focus();
        if (view.contentDOM.contains(view.contentDOM.ownerDocument.activeElement))
          delete doc.revealFocus;
      }
    }
  });

  // 코드 글꼴이 바뀌면 다시 잰다. 조합·구조 변경 중이면 끝난 뒤, 숨은 편집기는 보일 때 한다 (위 효과가 상태를 맞춘 다음이라야
  // 옛 상태로 다시 만들지 않는다)
  const measuredFont = useRef(zoom.fontKey);
  useLayoutEffect(() => {
    const element = host.current;
    if (measuredFont.current === zoom.fontKey || !element) return;
    if (doc.composing || doc.mutationLocked) return;
    const refresh = () => {
      if (!viewRef.current || !refreshFontMetrics(viewRef.current)) return false;
      measuredFont.current = zoom.fontKey;
      return true;
    };
    if (refresh()) return;
    const observer = new (element.ownerDocument.defaultView?.ResizeObserver ?? ResizeObserver)(
      () => {
        if (refresh()) observer.disconnect();
      },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [doc, zoom.fontKey, doc.composing, doc.mutationLocked]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    doc.wrap = wrap;
    view.dispatch({
      effects: doc.controls.reconfigure(
        extensions(doc, prefs.autoCloseBrackets, prefs.scrollPastEnd),
      ),
    });
  }, [doc, wrap, doc.mutationLocked, prefs.autoCloseBrackets, prefs.scrollPastEnd]);

  // 언어 파서는 파일명으로 늦게 읽으며 큰 문서는 편집을 유지하고 강조만 끈다.
  // biome-ignore lint/correctness/useExhaustiveDependencies: generation은 원문 교체 뒤 언어 확장을 다시 적용하는 신호다.
  useEffect(() => {
    let live = true;
    const apply = (language: Extension) => {
      const view = viewRef.current;
      if (live && view) view.dispatch({ effects: doc.language.reconfigure(language) });
    };
    if (!highlighting) apply([]);
    else {
      void languageFor(source?.path ?? doc.path).then(
        (support) => apply(support ?? []),
        () => apply([]),
      );
    }
    return () => {
      live = false;
    };
  }, [doc, highlighting, doc.generation, source?.path]);

  return (
    <section
      ref={paneRef}
      className={styles.pane}
      aria-label={S.fileEditor.title}
      onKeyDownCapture={(event) => {
        // 미리보기가 연 대화상자(다이어그램 크게 보기)의 키는 포털을 지나 여기로도 온다. 문서를 저장하거나 찾지 않는다
        if (
          !previewVisible ||
          event.altKey ||
          host.current?.contains(event.target as Node) ||
          !(event.metaKey || event.ctrlKey) ||
          isModalOpen()
        )
          return;
        const key = event.key.toLowerCase();
        if (key === 'f' && event.shiftKey) return;
        if (['s', 'f', 'h'].includes(key)) {
          event.preventDefault();
          event.stopPropagation();
          if (key === 's') void (doc.explicitSave?.() ?? fileEditors.save(doc));
          // 찾기는 누른 쪽에서 한다: 미리보기 칸 안이거나 미리보기만 보일 때는 미리보기에서. 큰 문서는 미리보기에 원문이 없어
          // 편집기에서 찾고, SVG 그림에도 찾을 글이 없다. 바꾸기(⌘H)는 편집기 것이다
          else if (
            key === 'f' &&
            markdownVisible &&
            highlighting &&
            (mode === 'preview' || previewPane.current?.contains(event.target as Node))
          )
            findInPreview();
          else findInEditor();
        }
      }}
    >
      <header className={styles.header}>
        <span className={styles.path} title={source?.path ?? doc.path}>
          {source?.path ?? doc.path}
        </span>
        {/* 상태 묶음: 인코딩·줄 끝·들여쓰기, 강조 생략, 자동 저장, 저장 상태 */}
        <span className={styles.status}>
          <span className={styles.meta}>
            {onEncoding ? (
              <EncodingMenu
                encoding={doc.encoding}
                bom={doc.bom}
                guessed={doc.guessed}
                chosen={doc.readAs !== null}
                locked={
                  doc.dirty || doc.inflight || doc.composing || doc.mutationLocked
                    ? S.fileEditor.encodingLocked
                    : null
                }
                onChoose={onEncoding}
              />
            ) : (
              `${encodingName(doc.encoding)}${doc.bom ? ' BOM' : ''}`
            )}{' '}
            · {doc.lineEnding.toUpperCase()} · {indentLabel(documentIndent(doc))}
          </span>
          {!highlighting ? <span className={styles.meta}>{S.fileEditor.noHighlight}</span> : null}
          <span className={styles.meta}>{S.fileEditor.autoSave}</span>
          <span role="status" data-status={doc.status}>
            {S.fileEditor[doc.status]}
          </span>
        </span>
        {/* 크기(배율 세그먼트)와 편집(저장·포맷·찾기) 묶음. 한 막대라 방향키로 Format → Find 가 이어진다 */}
        <div {...editTools} className={styles.tools} role="toolbar" aria-label={S.fileEditor.title}>
          {/* SVG 그림만 보일 때는 뷰어의 배율 단추만 둔다 (숨은 편집기의 글자 크기를 바꾸는 단추와 두 벌이 되지 않게) */}
          {previewVisible && preview === 'svg' && mode === 'preview' ? null : (
            <EditorZoomControls />
          )}
          <ToolGroup>
            {/* 저장·찾기의 키는 편집기가 직접 받는 고정 키다 (재지정 대상인 명령이 아니다) */}
            <ToolButton
              icon="save"
              label={S.fileEditor.save}
              title={`${S.fileEditor.save} (${formatShortcut('mod+s')})`}
              onClick={() => {
                void (doc.explicitSave?.() ?? fileEditors.save(doc));
              }}
              disabled={!doc.dirty || doc.status === 'conflict' || doc.status === 'saving'}
            />
            <Button
              size="compact"
              onClick={() => void format()}
              disabled={!canFormat || formatting || doc.composing || doc.mutationLocked}
            >
              {formatting ? S.fileEditor.formatting : S.fileEditor.format}
            </Button>
            {/* 미리보기만 보일 때는 미리보기 안에서 찾는다 (바꾸기는 편집기에만 있다) */}
            <ToolButton
              icon="search"
              label={previewOnlyFind ? S.markdown.find : S.fileEditor.findReplace}
              title={`${previewOnlyFind ? S.markdown.find : S.fileEditor.findReplace} (${formatShortcut('mod+f')})`}
              onClick={previewOnlyFind ? findInPreview : findInEditor}
            />
          </ToolGroup>
        </div>
        {/* 보기 묶음: 줄바꿈은 단독, 보기 모드(Markdown·SVG)는 붙인 세그먼트 */}
        <div
          {...viewTools}
          className={styles.tools}
          role="toolbar"
          aria-label={S.fileEditor.viewTools}
        >
          <ToolGroup>
            <ToolButton
              icon="wordWrap"
              label={S.fileEditor.wrap}
              pressed={wrap}
              onClick={() => setWrap(!wrap)}
            />
            {doc.saveMode === 'manual' ? <span>{S.standaloneFiles.manual}</span> : null}
            {preview !== null && source ? (
              <ToolGroup segmented label={S.markdown.viewMode}>
                {(['edit', 'preview', 'split'] as const).map((value) => (
                  <Button
                    key={value}
                    size="compact"
                    aria-label={S.markdown[value]}
                    title={S.markdown[value]}
                    aria-pressed={mode === value}
                    onClick={() => switchMode(value)}
                  >
                    <Icon name={MODE_ICON[value]} />
                  </Button>
                ))}
              </ToolGroup>
            ) : null}
            {markdownVisible && mode === 'split' ? (
              <ToolButton
                icon="scrollSync"
                label={S.markdown.scrollSync}
                pressed={prefs.markdownScrollSync}
                disabled={!highlighting}
                onClick={() =>
                  setEditorPreferences({
                    ...getEditorPreferences(),
                    markdownScrollSync: !prefs.markdownScrollSync,
                  })
                }
              />
            ) : null}
          </ToolGroup>
        </div>
        {repoTools ? (
          <div
            {...historyTools}
            className={styles.tools}
            role="toolbar"
            aria-label={S.fileEditor.history}
          >
            <ToolGroup>
              <ToolButton
                icon="history"
                label={S.fileEditor.history}
                onClick={repoTools.onHistory}
              />
              <Button size="compact" onClick={repoTools.onBlame}>
                {S.fileView.blame}
              </Button>
            </ToolGroup>
          </div>
        ) : null}
      </header>
      {formatError ? (
        <div className={styles.warning} role="alert">
          {formatError}
        </div>
      ) : null}
      {changePreview ? (
        <div className={`${styles.warning} ${styles.changePreview}`}>
          <div>
            <strong>{S.fileEditor.previousContent}</strong>
            <pre>{changePreview.before}</pre>
            <strong>{S.fileEditor.localChange}</strong>
            <pre>{changePreview.after}</pre>
          </div>
          <Button onClick={() => setChangePreview(null)}>{S.history.close}</Button>
        </div>
      ) : null}
      {doc.status === 'conflict' || doc.status === 'error' ? (
        <div className={styles.warning} role="alert">
          <span>{doc.error ?? S.fileEditor.externalChanged}</span>
          {doc.status === 'error' ? (
            <Button
              onClick={() => {
                void (doc.explicitSave?.() ?? fileEditors.save(doc));
              }}
            >
              {S.fileEditor.retrySave}
            </Button>
          ) : null}
          <Button onClick={() => setConfirm('reload')}>{S.fileEditor.reload}</Button>
          <Button onClick={() => setConfirm('overwrite')}>{S.fileEditor.overwrite}</Button>
        </div>
      ) : null}
      <div
        className={styles.body}
        ref={body}
        data-direction={horizontal ? 'horizontal' : 'vertical'}
      >
        <div
          className={styles.editor}
          ref={host}
          data-markdown-mode={markdownSource ? mode : undefined}
          data-testid="file-editor"
          hidden={previewVisible && mode === 'preview'}
          style={previewVisible && mode === 'split' ? { flex: `0 0 ${ratio}%` } : undefined}
        />
        {previewVisible && mode === 'split' ? (
          <button
            type="button"
            className={styles.separator}
            aria-label={S.markdown.resize}
            title={`${S.markdown.resize}: ${Math.round(ratio)}%`}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              if (!event.currentTarget.hasPointerCapture(event.pointerId) || !body.current) return;
              const rect = body.current.getBoundingClientRect();
              const position = horizontal
                ? (event.clientX - rect.left) / rect.width
                : (event.clientY - rect.top) / rect.height;
              const next = Math.max(15, Math.min(85, position * 100));
              viewState.ratio = next;
              setRatio(next);
            }}
            onPointerUp={(event) => {
              event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key))
                return;
              event.preventDefault();
              const next =
                event.key === 'Home'
                  ? 50
                  : Math.max(
                      15,
                      Math.min(85, ratio + (['ArrowLeft', 'ArrowUp'].includes(event.key) ? -5 : 5)),
                    );
              viewState.ratio = next;
              setRatio(next);
            }}
          />
        ) : null}
        {previewVisible ? (
          <div className={styles.preview} ref={previewPane} data-kind={preview}>
            {preview === 'svg' ? (
              <Suspense fallback={<FileLoading />}>
                <SvgPreview text={previewText} viewKey={`svg:${doc.fileKey}`} />
              </Suspense>
            ) : (
              <DocMarkdownPreview
                doc={doc}
                zoomPercent={zoom.scalePercent}
                text={previewText}
                source={source}
                viewState={viewState}
                refreshKey={String(refreshEpoch)}
                onOpenPath={onOpenPath}
                onRevealSource={revealSource}
                scrollPastEnd={prefs.scrollPastEnd}
                controls={previewControls}
              />
            )}
          </div>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirm !== null}
        danger
        title={confirm === 'overwrite' ? S.fileEditor.overwrite : S.fileEditor.reload}
        message={
          confirm === 'overwrite' ? S.fileEditor.overwriteConfirm : S.fileEditor.reloadConfirm
        }
        items={[doc.path]}
        confirmLabel={
          confirm === 'overwrite' ? S.fileEditor.overwriteAction : S.fileEditor.reloadAction
        }
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm === 'overwrite') void fileEditors.overwrite(doc);
          else void fileEditors.reload(doc);
          setConfirm(null);
        }}
      />
    </section>
  );
}
