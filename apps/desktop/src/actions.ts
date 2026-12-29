import { isInput, S } from '@mgit/ui';
import {
  COMMAND_SCOPES,
  type CommandScope,
  defaultOrigin,
  defaultShortcut,
  type ShortcutOrigin,
} from './command-keymap';
import { commandTarget, executeCommand, resolveCommand } from './command-registry';
import { openFind } from './features/find/find-origin';
import { projectEditStrings } from './features/project/project-edit-strings';
import { useSearchPanel } from './features/search/search-state';
import { isPlainFolderTab, plainFolderDock } from './features/workspace/plain-folder';
import {
  type AppStore,
  effectiveDock,
  type LeftTool,
  type TabKind,
  type ToolSlot,
} from './store/app-store';
import { describeError } from './store/errors';
import { baseName } from './store/fs-path';
import type { SessionState } from './store/session-store';
import { type TagsDocRequest, tagsDoc, type WorkspaceState } from './store/workspace-store';
import { focusedWorkWindow } from './work-context';

/** 팔레트·단축키·메뉴가 공유하는 동작 하나 (UX-02·03) */
export interface Action {
  id: string;
  title: string;
  group: keyof typeof S.palette.groups;
  /**
   * 지금 쓰는 키 (`mod+shift+a` 꼴, 사용자 재지정 반영). 없으면 팔레트에서만. 동작 정의에는 적지 않는다 — 기본값은
   * `command-keymap` 의 전수 표(`DEFAULT_KEYMAP`)에서 `buildActions` 가 채운다 (R1)
   */
  shortcut?: string;
  defaultShortcut?: string;
  scope?: CommandScope;
  /**
   * 입력칸에서 눌렀을 때. 없으면 수정키가 붙은 키만 받는다. `allow` 는 늘 받고 `deny` 는 받지 않는다. `writing` 은 글을 쓰는
   * 자리(편집기 본문·commit 입력)에서만 받고, 찾거나 이름을 적는 칸에서는 받지 않는다
   */
  input?: 'allow' | 'deny' | 'writing';
  customized?: boolean;
  disabledReason?: string;
  /** 기본 키의 출처. 기본 키가 없으면 없다 */
  origin?: ShortcutOrigin;
  /**
   * 꺼진 채로 키를 눌렀을 때 알림 없이 넘긴다 (D8): 도구 창 키와 ⇧Esc 는 숨길·열 것이 없으면 조용히 아무것도 하지 않는다.
   * 키의 기본 동작은 그래도 막는다
   */
  quietWhenDisabled?: boolean;
  enabled: boolean;
  run: () => void;
}

/** 동작이 쓰는 앱 상태 */
export type ActionApp = Pick<
  AppStore,
  | 'activeSessionId'
  | 'sessionOrder'
  | 'isOpening'
  | 'theme'
  | 'shortcutOverrides'
  | 'templates'
  | 'dock'
  | 'leftTool'
  | 'lastToolSlot'
  | 'pickDirectory'
  | 'cloneRepository'
  | 'initRepository'
  | 'openRepository'
  | 'openFiles'
  | 'tabPinned'
  | 'closeActiveTerminal'
  | 'setTabPinned'
  | 'moveTabBy'
  | 'setActiveSession'
  | 'refreshActive'
  | 'toggleDock'
  | 'hideDock'
  | 'toggleDockMaximized'
  | 'setDockMaximized'
  | 'setLeftTool'
  | 'setAppDialog'
  | 'setShortcutsOpen'
  | 'openExternal'
  | 'openInTerminal'
  | 'setSettingsOpen'
  | 'installCliTool'
  | 'checkUpdate'
  | 'notice'
  | 'setTheme'
  | 'setGroupDialog'
>;

/**
 * 동작이 쓰는 세션 상태 (G2). 활성 여부·제목을 정하는 값은 원시값으로만 둔다 — `refs`·`status`·`undoState` 가 새 객체로 와도
 * 이 값들이 같으면 동작 목록이 같은 참조로 남아 앱이 다시 그려지지 않는다. 실행할 것은 세션 스토어의 동작 함수라 부르는
 * 순간의 상태에 대고 돈다. 만드는 곳은 `actionSessionOf`
 */
export type ActionSession = Pick<
  SessionState,
  | 'busy'
  | 'path'
  | 'fetch'
  | 'pull'
  | 'push'
  | 'setSearchOpen'
  | 'openRepoSettings'
  | 'stashPush'
  | 'undo'
  | 'redo'
  | 'setReflogOpen'
  | 'openFileBackups'
  | 'checkRemoteTags'
> & {
  /** 진행 중 작업(병합·rebase 등)이 있는지 */
  inOp: boolean;
  /** 등록된 원격이 있는지 */
  hasRemotes: boolean;
  /** 지금 브랜치가 있는지 (분리 HEAD 가 아님) */
  onBranch: boolean;
  /** 지금 브랜치에 사라지지 않은 업스트림이 있는지 */
  hasUpstream: boolean;
  /** stage·unstage·미추적 변경이 하나라도 있는지 */
  hasChanges: boolean;
  /** 되돌릴 첫 항목의 이름 (되돌릴 것이 없으면 null) */
  undoLabel: string | null;
  /** 다시 할 것이 있는지 */
  canRedo: boolean;
  /** 원격 프로젝트(GitHub·GitLab)의 종류. 없으면 null */
  remoteKind: NonNullable<SessionState['remoteProject']>['kind'] | null;
};

/**
 * 세션 상태에서 동작이 쓰는 값을 뽑는다 (`ActionSession`). 얕은 비교로 구독하면(`useShallow`) 활성 여부·제목이 같은 상태
 * 변화에는 같은 객체가 남는다. 동작 함수는 스토어가 한 번 만든 것이라 같은 세션이면 늘 같다
 */
export function actionSessionOf(s: SessionState): ActionSession {
  const current = s.refs.labels.find((l) => l.isCurrent);
  const { staged, unstaged, untracked } = s.status.summary;
  return {
    busy: s.busy,
    path: s.path,
    inOp: s.op !== null,
    hasRemotes: s.refs.remotes.length > 0,
    onBranch: current !== undefined,
    hasUpstream: !!current?.upstream && !current.upstreamGone,
    hasChanges: staged + unstaged + untracked > 0,
    undoLabel: s.undoState.entries[0]?.label ?? null,
    canRedo: s.undoState.redoCount > 0,
    remoteKind: s.remoteProject?.kind ?? null,
    fetch: s.fetch,
    pull: s.pull,
    push: s.push,
    setSearchOpen: s.setSearchOpen,
    openRepoSettings: s.openRepoSettings,
    stashPush: s.stashPush,
    undo: s.undo,
    redo: s.redo,
    setReflogOpen: s.setReflogOpen,
    openFileBackups: s.openFileBackups,
    checkRemoteTags: s.checkRemoteTags,
  };
}

/** 동작이 읽을 상태. 훅이 아니라 호출 시점의 스냅샷이다 */
export interface ActionContext {
  app: ActionApp;
  /** 활성 저장소 세션 상태 (폴더 탭·없음이면 null) */
  session: ActionSession | null;
  /** 활성 탭의 종류 (탭이 없으면 null). 영역 포커스와 아래 도구 창의 뜻이 탭 종류에 따라 다르다 */
  tabKind: TabKind | null;
  /** 빠른 branch 전환 열기 (App 의 로컬 상태) */
  openQuickSwitch: () => void;
  openPalette?: () => void;
  mergeAllWindows?: () => void;
  prepareCommit?: () => void;
  /** 홈 화면의 clone/init 흐름 */
  startClone: () => void;
  startInit: () => void;
  /** 여러 저장소 clone 흐름 (폴더 탭에서 열면 상위 폴더 선택 창이 그 폴더에서 열린다) */
  startCloneMany?: () => void;
  /** 이름 입력 대화상자 (branch 만들기) */
  promptBranch: () => void;
  /** 두 ref 비교 대화상자 (DIFF-06) */
  promptCompare: () => void;
  /** 그래프 열 설정 (GRAPH-12) */
  promptColumns: () => void;
  /**
   * 에디터 공간의 활성 탭을 닫는다 (결정 7번 — ⌘W 는 에디터에 포커스가 있을 때만 에디터 탭을 닫는다). 닫을 탭이 없으면
   * false. 주지 않으면 ⌘W 는 터미널 밖에서 아무것도 닫지 않는다
   */
  closeEditorDoc?: () => boolean;
  /**
   * 저장소 탭의 태그 문서를 연다 (C3a, `openTagsDoc`). 요청(C4: 모든 tag push 등)을 함께 줄 수 있다. 주지 않으면 팔레트의
   * "tag 관리"·"모든 tag push…" 가 꺼진다
   */
  openTagsDoc?: (request?: TagsDocRequestInput) => void;
  /**
   * 폴더 탭의 동작 (툴바·개요 탭 일괄 줄과 같은 흐름 — 대상은 고른 저장소, 없으면 전부): 동기화(fetch·pull 은 바로, push
   * 는 체크 목록), branch 만들기·전환(입력 창), 외부 앱으로 열 폴더 루트. 폴더 탭이면 같은 동작 id(`sync.*`·
   * `branch.create`·`branch.quickSwitch`·`external.editor`·`external.terminal`·`external.reveal`)가 이것을 부른다. 주지
   * 않으면 폴더 탭에서 그 동작이 꺼진다
   */
  folder?: FolderActions;
}

/** 폴더 탭의 동작 (`ActionContext.folder`) */
export interface FolderActions {
  /** 일괄 작업을 시작할 수 있는지 (도는 일괄 작업이 없고 저장소가 하나 이상) */
  enabled: boolean;
  /**
   * 외부 편집기·터미널로 여는 곳 (저장소 탭의 저장소 루트에 해당한다): 폴더 탭은 폴더 루트, 가상 그룹은 활성 저장소. 없으면
   * (활성 저장소가 없는 그룹) null 이고 외부 열기만 꺼진다
   */
  root: string | null;
  /**
   * 가상 그룹 탭이면 그 그룹 id (MR-13), 폴더 탭이면 null. 그룹 탭은 "그룹 편집…" 이, 폴더 탭은 "이 폴더로 그룹
   * 만들기…" 가 켜진다
   */
  groupId: string | null;
  fetch: () => void;
  pull: () => void;
  push: () => void;
  /** 일괄 branch 만들기 (이름·생성 후 전환을 받는 창) */
  createBranch: () => void;
  /** 일괄 branch 전환 (이름을 받는 창) */
  checkout: () => void;
  /** 고른 저장소(없으면 전부)에 git 명령 실행 (MR-14, 명령을 받는 창) */
  runCommand: () => void;
}

/**
 * 포커스를 옮길 수 있는 화면 영역 (`data-panel` 이름). 폴더 탭·저장소 탭이 같은 이름을 쓴다 (W21). Git 도구 창 로그
 * 탭의 왼쪽 칸(`git-branches`)은 저장소 탭에서 아직 옛 사이드바다 (W22 가 브랜치 트리로 바꾼다). `pull-requests` 는
 * 저장소 탭의 Pull Requests 도구 창(W24)이다. `git-console` 은 Git 도구 창의 콘솔 탭이다 (⌘J)
 */
export type PanelName =
  | 'project'
  | 'commit'
  | 'pull-requests'
  | 'editor'
  | 'git-log'
  | 'git-detail'
  | 'git-console';

/** 왼쪽 도구 창 → 그 영역 이름 (`data-panel`). 왼쪽 자리(`WorkspaceShell` 의 `leftPanel`)와 포커스 이동이 같은 이름을 쓴다 */
export const LEFT_TOOL_PANEL = {
  project: 'project',
  commit: 'commit',
  pullRequests: 'pull-requests',
} as const satisfies Record<LeftTool, PanelName>;

/**
 * 영역 안에서 키보드를 받을 요소 (W19 ③): ① 활성 문서(탭 패널) 안의 키보드 대상(`tabindex="0"` 이나 편집기 본문) →
 * ② 영역 안의 첫 `tabindex="0"`(트리·로그·활성 탭 — 분할선은 뺀다) → ③ 첫 조작 요소(빈 에디터의 "개요 열기" 등) →
 * ④ 영역 자신
 */
export function focusTargetIn(panel: HTMLElement): HTMLElement {
  const notSeparator = ':not([role="separator"])';
  // 툴바보다 본문을 우선하며 모든 폴백에서도 숨은 항목과 비활성 항목을 제외한다.
  const visible = (selector: string) =>
    [...panel.querySelectorAll<HTMLElement>(selector)].find(
      (element) =>
        !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
        !element.matches(':disabled, [aria-disabled="true"]'),
    );
  return (
    // 병합 창의 읽기 전용 옆 칸은 포커스를 받지 못하므로 건너뛴다 (결과 칸이 받는다)
    visible(
      '[data-primary-focus="content"], [role="tabpanel"] .cm-content:not([contenteditable="false"])',
    ) ??
    visible('[data-primary-focus]') ??
    visible(`[role="tabpanel"] [tabindex="0"]${notSeparator}`) ??
    visible(`[tabindex="0"]${notSeparator}`) ??
    visible('button:not([tabindex="-1"]), input, select, textarea') ??
    panel
  );
}

/**
 * 영역 안의 키보드 대상(`focusTargetIn`)에 포커스를 준다. 편집기 본문이면 스크롤을 막는다 — 브라우저가 화면 밖의
 * 커서(파일을 열고 스크롤만 했으면 1번 줄)로 스크롤해, 보던 자리를 잃지 않게
 */
export function focusIn(panel: HTMLElement): void {
  const target = focusTargetIn(panel);
  target.focus({ preventScroll: target.matches('.cm-content') });
}

/**
 * 영역에 키보드 포커스를 준다 (UX-10, W19 ③). 영역 안의 키보드 대상(`focusTargetIn`)부터. 그 이름의 영역이 화면에
 * 없으면(접힌 도구 창이 아직 그려지지 않았다 등) 아무것도 하지 않는다 — 옛 배치로 가는 폴백은 W21 에서 걷었다
 */
export function focusPanel(name: PanelName): void {
  if (typeof document === 'undefined') {
    return;
  }
  const panel = focusedWorkWindow().document.querySelector<HTMLElement>(`[data-panel="${name}"]`);
  if (!panel) {
    return;
  }
  // 접힌 상세와 메시지 전용 보기를 먼저 열고, 렌더링 뒤 변경 파일 트리로 이동한다.
  if (name === 'git-detail') {
    const target = panel.querySelector('[data-detail-body]') ?? panel;
    const event = new Event('mgit:focus-detail', { bubbles: true, cancelable: true });
    if (!target.dispatchEvent(event)) {
      setTimeout(() => {
        if (panel.isConnected) focusIn(panel);
      }, 0);
      return;
    }
  }
  // 편집기를 나눴으면 지금 그룹 안에서 찾는다 (R3)
  const scope = panel.querySelector<HTMLElement>('[data-editor-current="true"]') ?? panel;
  focusIn(scope);
}

/** 지금 키보드 포커스가 그 영역(`data-panel`) 안에 있는지 */
export function focusIsIn(name: PanelName): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  return commandTarget()?.closest?.(`[data-panel="${name}"]`) != null;
}

/** 아래 도구 창 슬롯 표시 (`BottomDock` 의 도구 창 자리) */
export const DOCK_ATTR = 'data-dock';

/** 왼쪽 도구 창 자리를 찾는 선택자: 그 자리의 영역 이름들 (`WorkspaceShell` 의 `data-panel`) */
const LEFT_SLOT_SELECTOR = Object.values(LEFT_TOOL_PANEL)
  .map((name) => `[data-panel="${name}"]`)
  .join(', ');

/** 그 요소가 든 도구 창 자리 (왼쪽·아래). 도구 창 밖(편집기·툴바·띠 등)이면 null */
export function toolSlotOf(el: Element | null | undefined): ToolSlot | null {
  if (!el?.closest) {
    return null;
  }
  if (el.closest(`[${DOCK_ATTR}]`)) {
    return 'dock';
  }
  return el.closest(LEFT_SLOT_SELECTOR) ? 'left' : null;
}

/**
 * 도구 창을 열거나 최대화를 푼 뒤 영역에 포커스를 준다. 상태 변경이 화면에 반영된 다음이어야 하므로
 * (접혀 있던 영역은 `inert` 이고, 로그 탭은 보일 때 마운트된다) 한 박자 늦춘다
 */
function focusPanelSoon(name: PanelName): void {
  setTimeout(() => focusPanel(name), 0);
}

/**
 * 숨긴 도구 창에서 포커스가 돌아갈 곳으로 보낸다: 에디터 공간, 탭이 없어(홈) 에디터 공간이 없으면 최근 목록 검색 칸.
 * 도구 창이 접힌(`inert`) 뒤여야 하므로 한 박자 늦춘다
 */
function focusEditorSoon(): void {
  setTimeout(() => {
    if (focusedWorkWindow().document.querySelector('[data-panel="editor"]')) {
      focusPanel('editor');
    } else {
      focusedWorkWindow().document.querySelector<HTMLElement>('[data-home-search]')?.focus();
    }
  }, 0);
}

/**
 * 도구 창 자리를 숨긴다 (⇧Esc, 이미 그 자리에 있을 때의 도구 창 키, 아래 도구 창 머리의 숨기기 단추). 숨기기 전에 키보드
 * 포커스가 그 자리 안에 있었으면 에디터 공간(홈이면 홈 검색 칸)으로 돌린다 — 숨긴 창에 포커스가 남아 body 로 빠지지
 * 않게 (IntelliJ 와 같다). 판정은 팔레트를 열기 전의 자리(`commandTarget`)로 해서 팔레트에서 실행해도 같다
 */
export function hideSlot(app: Pick<ActionApp, 'setLeftTool' | 'hideDock'>, slot: ToolSlot): void {
  const returnFocus = toolSlotOf(commandTarget()) === slot;
  if (slot === 'left') {
    app.setLeftTool(null);
  } else {
    app.hideDock();
  }
  if (returnFocus) {
    focusEditorSoon();
  }
}

/** 도구 창 키 하나의 활성화 규칙 (`activateTool`) */
export interface ToolActivation {
  /** 키가 포커스를 옮길 자리 안에 지금(팔레트면 팔레트를 열기 전) 포커스가 있는지 */
  isHere: () => boolean;
  /** 열고(보이지만 포커스가 없으면 그대로 두고) 그 자리로 포커스를 옮긴다 */
  show: () => void;
  /** 그 도구 창을 숨기고 포커스를 에디터 공간으로 돌린다 (`hideSlot`) */
  hide: () => void;
}

/**
 * 도구 창 키의 활성화 규칙 (IntelliJ, R3 — ⌘1·⌘0·⌘9·⌘J·⌥F12·Pull Requests): 키가 포커스를 옮길 자리에 이미 포커스가
 * 있으면 숨기고 포커스를 편집기로 보낸다. 아니면 열고 그 자리로 포커스를 옮긴다 — 그래서 두 번 누르면 닫힌다. 띠·툴바
 * 단추는 이것이 아니라 보이기 토글이다
 */
export function activateTool(tool: ToolActivation): void {
  if (tool.isHere()) {
    tool.hide();
  } else {
    tool.show();
  }
}

/** 여는 쪽이 주는 태그 문서 요청 (차례는 `openTagsDoc` 이 붙인다) */
export type TagsDocRequestInput =
  | { kind: 'pushAll'; remote: string | null }
  | { kind: 'remoteOnly'; remote: string };

// 태그 문서 요청의 차례 (같은 요청을 다시 해도 새 요청으로 보이게)
let tagsRequestSeq = 0;

/**
 * 저장소 탭의 태그 문서를 연다 (C3a, TG-10 ①): 고정 탭으로 열고(이미 있으면 그 탭을 보인다) 에디터 공간 — 문서의 목록
 * — 에 포커스를 준다. 요청(C4)이 있으면 문서가 받아 처리한다 (모든 tag push 는 그 뒤 push 단추로 포커스를 옮긴다).
 * 트리 Tags 묶음의 단추·메뉴와 팔레트가 같이 쓴다. 워크스페이스가 없으면 아무것도 하지 않는다
 */
export function openTagsDoc(
  ws: Pick<WorkspaceState, 'openDoc' | 'setTagsView'> | null | undefined,
  repoPath: string,
  repoName: string,
  request?: TagsDocRequestInput,
): void {
  if (!ws) {
    return;
  }
  if (request) {
    tagsRequestSeq += 1;
    ws.setTagsView({ request: { ...request, seq: tagsRequestSeq } as TagsDocRequest });
  }
  ws.openDoc(tagsDoc({ repoPath, repoName }), 'pinned');
  focusPanelSoon('editor');
}

/**
 * 왼쪽 도구 창(Project·Commit·Pull Requests)을 열고 그 영역에 포커스를 준다 (⌘1·⌘0·Pull Requests 도구 창 키의 여는 쪽,
 * 저장소 탭 상세 빈 상태의 "Commit 도구 창 열기"). 아래 도구 창이 본문을 덮고 있으면(최대화) 먼저 푼다. 접혀 있던 영역은
 * 화면이 바뀐 뒤에 포커스한다
 */
export function showLeftTool(
  app: Pick<ActionApp, 'setLeftTool' | 'setDockMaximized'>,
  tool: LeftTool,
): void {
  app.setLeftTool(tool);
  app.setDockMaximized(false);
  focusPanelSoon(LEFT_TOOL_PANEL[tool]);
}

/**
 * Commit 도구 창의 변경 탭(충돌 목록이 맨 위)을 열고 그 영역에 포커스를 준다 (W23). 사용자가 누른 길이 쓴다 — 작업 진행
 * 띠의 충돌 수·"충돌 해결"(충돌 파일 여럿), 그래프의 WIP 행, 상세 칸 빈 상태의 "Commit 도구 창 열기". Stash 탭을 보던
 * 중이어도 변경 탭으로 바꾼다(`revealCommitChanges` — 충돌 자동 활성화와 같은 길). ⌘0·왼쪽 띠의 Commit 단추는 이것이
 * 아니라 `showLeftTool`·`toggleLeftTool` 로 마지막에 보던 탭을 그대로 연다
 */
export function showCommitChanges(
  app: Pick<AppStore, 'revealCommitChanges' | 'setDockMaximized'>,
): void {
  app.revealCommitChanges();
  app.setDockMaximized(false);
  focusPanelSoon('commit');
}

/**
 * 로그 필터 바에서 포커스를 줄 곳: 텍스트·해시 칸(폴더 탭 ⌘F) / 첫 드롭다운(폴더 탭의 "포커스: 로그 필터" — 기본 키 없음)
 */
export type LogFilterPart = 'text' | 'first';

/**
 * 로그 필터 바의 그 요소에 포커스를 준다 (폴더 탭의 ⌘F·"포커스: 로그 필터", 5.7절). 텍스트 칸이면 이미 있는 글자를 전체
 * 선택해 바로 고쳐 쓸 수 있게 한다. 로그 영역에 필터 바가 없으면 아무것도 하지 않는다
 */
export function focusLogFilter(part: LogFilterPart): void {
  if (typeof document === 'undefined') {
    return;
  }
  const bar = focusedWorkWindow().document.querySelector(
    '[data-panel="git-log"] [data-filter-bar]',
  );
  const el = bar?.querySelector<HTMLElement>(
    part === 'text' ? '[data-filter-text]' : '[data-filter-first]',
  );
  if (!el) {
    return;
  }
  el.focus();
  if (isInput(el)) {
    el.select();
  }
}

/**
 * Project 트리 위 이름 필터 칸에 포커스를 주고 적어 둔 글자를 전체 선택한다 (R1, `view.projectFilter`). 칸이 없으면(다른
 * 왼쪽 도구 창) 아무것도 하지 않는다
 */
export function focusProjectFilter(): void {
  if (typeof document === 'undefined') {
    return;
  }
  const input = focusedWorkWindow().document.querySelector<HTMLInputElement>(
    '[data-panel="project"] [data-project-filter]',
  );
  input?.focus();
  input?.select();
}

/**
 * 동작에 값을 더해 복사한다. 실행 시점에 판정하는 값(게터 — ⇧Esc 의 `enabled` 처럼 포커스에 따라 바뀌는 것)은 펼침
 * (`...`)으로 복사하면 만드는 순간의 값으로 굳으므로 속성 서술자째 옮긴다
 */
function withFields(a: Action, fields: Partial<Action>): Action {
  return Object.defineProperties(
    {},
    { ...Object.getOwnPropertyDescriptors(a), ...Object.getOwnPropertyDescriptors(fields) },
  ) as Action;
}

/** 기본 키(전수 표 `DEFAULT_KEYMAP`)와 사용자 재지정(UX-04)을 적용한다: 재지정의 null 은 해제 */
function applyOverrides(list: Action[], overrides: Record<string, string | null>): Action[] {
  return list.map((a) => {
    const base = defaultShortcut(a.id);
    const override = overrides[a.id];
    const shortcut = override === undefined ? base : (override ?? undefined);
    return withFields(a, {
      shortcut,
      defaultShortcut: base,
      scope: a.scope ?? 'global',
      customized: override !== undefined,
      origin: defaultOrigin(a.id),
    });
  });
}

/** 동작 목록을 만든다. 순서가 팔레트 표시 순서 */
export function buildActions(ctx: ActionContext): Action[] {
  const list = applyOverrides(
    [...buildDefaultActions(ctx), ...contextActions()],
    ctx.app.shortcutOverrides ?? {},
  );
  return list.map((a) => {
    // 조용한 동작(도구 창 키·⇧Esc)은 꺼져도 이유를 보이지 않는다 (D8 — ⇧Esc 의 활성 여부는 실행 시점에 판정한다)
    if (!COMMAND_SCOPES[a.id])
      return a.quietWhenDisabled
        ? a
        : withFields(a, { disabledReason: a.enabled ? undefined : S.shortcuts.notReady });
    return {
      ...a,
      get enabled() {
        return resolveCommand(a.id)?.enabled() ?? false;
      },
      get disabledReason() {
        const handler = resolveCommand(a.id);
        return handler
          ? (handler.reason?.() ?? (handler.enabled() ? undefined : S.shortcuts.notReady))
          : S.shortcuts.selectTarget;
      },
      run: () => {
        executeCommand(a.id);
      },
    };
  });
}

/** 기본 단축키가 달린 동작 목록 */
function buildDefaultActions(ctx: ActionContext): Action[] {
  const { app, session } = ctx;
  const hasRepo = session !== null;
  const busy = session?.busy ?? false;
  const inOp = session?.inOp ?? false;
  const hasRemotes = session?.hasRemotes ?? false;
  const onBranch = session?.onBranch ?? false;
  const hasUpstream = session?.hasUpstream ?? false;
  const repoPath = session?.path ?? null;
  const activeId = app.activeSessionId;
  const order = app.sessionOrder;
  const idx = activeId === null ? -1 : order.indexOf(activeId);
  const tabAt = (i: number) => order[(i + order.length) % order.length];
  const inFolder = ctx.tabKind === 'folder';
  // 폴더 탭의 동기화·branch 단축키는 툴바·일괄 줄과 같은 일괄 흐름을 쓴다 (저장소 탭은 그 세션에 대고)
  const folder = inFolder ? (ctx.folder ?? null) : null;
  // 외부 앱으로 여는 곳: 저장소 탭은 저장소 루트, 폴더 탭은 폴더 루트 (Project 트리 선택과 상관없이 탭의 루트)
  const openPath = folder ? folder.root : repoPath;
  // 저장소 탭 세션의 원격 프로젝트 종류 (Pull Requests 도구 창을 보일 수 있는가 — 폴더 탭은 세션이 null 이라 없음)
  const remoteKind = session?.remoteKind ?? null;
  // 저장소가 없는 일반 폴더 탭: Commit·로그·콘솔로 가는 동작을 끈다 (동기화·branch 는 `folder.enabled` 가 이미 끈다)
  const plainFolder = inFolder && isPlainFolderTab(activeId);
  // 로그·Commit 도구 창이 있는 탭인지
  const hasGitTools = hasRepo || (inFolder && !plainFolder);
  const shownDock = plainFolderDock(effectiveDock(app.dock, ctx.tabKind), plainFolder);
  const dockVisible = shownDock.tool !== null;
  // 왼쪽 도구 창이 보이는지 (탭이 없으면 왼쪽 자리가 없다. 저장된 값이 PR 이어도 보일 수 없으면 Project 가 보인다)
  const leftVisible = ctx.tabKind !== null && app.leftTool !== null;
  // Git 도구 창의 로그 탭이 지금 보이는지 (폴더 탭·저장소 탭 모두 로그가 이 탭에 있다, W21)
  const logShown = app.dock.tool === 'git' && app.dock.gitTab === 'log';
  // Git 도구 창의 콘솔 탭이 지금 보이는지 (콘솔은 모든 탭 종류에 있다)
  const consoleShown = shownDock.tool === 'git' && shownDock.gitTab === 'console';
  /** 그 도구 창 자리가 지금 보이는지 */
  const slotShown = (slot: ToolSlot) => (slot === 'left' ? leftVisible : dockVisible);
  /**
   * ⇧Esc 가 숨길 자리 (IntelliJ 엄격, R4): 포커스(팔레트면 열기 전의 자리)가 든 도구 창 → 마지막 활성 도구 창(보일 때만) →
   * 없음. 없으면 ⇧Esc 는 아무것도 하지 않는다 — 다른 창을 대신 숨기거나 문서를 닫지 않는다
   */
  const hideTarget = (): ToolSlot | null => {
    const here = toolSlotOf(commandTarget());
    if (here !== null && slotShown(here)) {
      return here;
    }
    const last = app.lastToolSlot;
    return last !== null && slotShown(last) ? last : null;
  };
  /** 왼쪽 도구 창 키 (⌘1·⌘0·Pull Requests): 그 도구 창 안이면 왼쪽 자리를 숨기고, 아니면 열고 포커스한다 */
  const activateLeftTool = (tool: LeftTool) =>
    activateTool({
      isHere: () => focusIsIn(LEFT_TOOL_PANEL[tool]),
      show: () => showLeftTool(app, tool),
      hide: () => hideSlot(app, 'left'),
    });
  /** 위쪽 영역으로 포커스를 옮긴다. 아래 도구 창이 본문을 덮고 있으면(최대화) 먼저 푼다 */
  const focusTop = (name: PanelName) => {
    app.setDockMaximized(false);
    focusPanelSoon(name);
  };
  /** Git 도구 창의 로그 탭이 보이게 한다 (숨겨져 있거나 다른 탭이면 연다. 최대화는 건드리지 않는다) */
  const showGitLog = () => {
    if (!logShown) {
      app.toggleDock('git', 'log');
    }
  };
  /** Git 도구 창 로그 탭의 영역(로그·상세)을 열고 포커스한다. 폴더 탭·저장소 탭이 같다 (W21) */
  const focusGitLogTab = (name: 'git-log' | 'git-detail') => {
    showGitLog();
    focusPanelSoon(name);
  };
  /**
   * 폴더 탭의 ⌘F, 두 탭의 "포커스: 로그 필터"(기본 키 없음) (5.7절): 로그 탭을 열고 필터 바에 포커스를 준다. 보기 동작이다
   * — 숨은 저장소 세션의 검색·필터를 건드리지 않는다 (W13 허용 목록 밖). 로그 탭은 보일 때 마운트되므로 한 박자 늦춘다
   */
  const focusFilter = (part: LogFilterPart) => {
    showGitLog();
    setTimeout(() => focusLogFilter(part), 0);
  };

  return [
    {
      id: 'repo.open',
      title: S.actions.openRepo,
      group: 'repo',
      enabled: !app.isOpening,
      run: () => void app.openRepository(),
    },
    {
      id: 'repo.clone',
      title: S.actions.clone,
      group: 'repo',
      enabled: !app.isOpening,
      run: ctx.startClone,
    },
    {
      id: 'repo.init',
      title: S.actions.init,
      group: 'repo',
      enabled: !app.isOpening,
      run: ctx.startInit,
    },
    {
      // 결정 7번: 에디터에 포커스가 있으면 에디터 탭을 닫는다(닫을 탭이 없으면 아무것도 하지 않는다). 고정한 탭은 닫지 않고
      // 알리고, 초안 확인은 그 닫기의 몫이다. 터미널(탭 줄 포함)에 포커스가 있으면 활성 터미널 탭만 닫고, 남은 터미널이
      // 없으면(도구 창이 숨는다) 포커스를 에디터 공간으로 돌린다 — 남은 터미널은 활성이 되며 스스로 포커스를 받는다.
      // 그 밖의 자리에서는 아무것도 닫지 않는다 — 폴더·저장소 탭은 이 키로 닫지 않고 탭의 ×·우클릭 메뉴·탭 줄의 Delete 로
      // 닫는다 (포커스가 에디터 밖에 있을 때 탭 전체가 닫히는 실수를 막는다). 키는 그대로 받아 네이티브 창 닫기로 새지 않는다
      id: 'repo.close',
      title: S.actions.closeTab,
      group: 'repo',
      enabled: activeId !== null,
      run: () => {
        if (commandTarget()?.closest('[data-terminal]')) {
          if (!app.closeActiveTerminal()) focusEditorSoon();
          return;
        }
        if (ctx.tabKind !== null && ctx.closeEditorDoc && focusIsIn('editor')) {
          // 닫힌 탭과 함께 포커스가 사라지므로 화면이 바뀐 뒤 에디터 공간(다음 활성 문서)에 다시 준다
          if (ctx.closeEditorDoc()) {
            setTimeout(() => {
              const { document } = focusedWorkWindow();
              if (document.activeElement === document.body || focusIsIn('editor'))
                focusPanel('editor');
            }, 0);
          }
        }
      },
    },
    {
      id: 'repo.nextTab',
      title: S.actions.nextTab,
      group: 'repo',
      enabled: order.length > 1,
      run: () => {
        const t = tabAt(idx + 1);
        if (t !== undefined) {
          app.setActiveSession(t);
        }
      },
    },
    {
      id: 'repo.prevTab',
      title: S.actions.prevTab,
      group: 'repo',
      enabled: order.length > 1,
      run: () => {
        const t = tabAt(idx - 1);
        if (t !== undefined) {
          app.setActiveSession(t);
        }
      },
    },
    {
      id: 'view.refresh',
      title: S.actions.refresh,
      group: 'view',
      enabled: activeId !== null,
      run: () => void app.refreshActive(),
    },
    {
      id: 'sync.fetch',
      title: S.actions.fetch,
      group: 'sync',
      enabled: folder ? folder.enabled : hasRepo && hasRemotes && !busy && !inOp,
      run: () => (folder ? folder.fetch() : void session?.fetch(null, true)),
    },
    {
      id: 'sync.pull',
      title: S.actions.pull,
      group: 'sync',
      enabled: folder ? folder.enabled : hasRepo && hasUpstream && !busy && !inOp,
      run: () => (folder ? folder.pull() : void session?.pull()),
    },
    {
      id: 'sync.push',
      title: S.actions.push,
      group: 'sync',
      // 검색·필터·이름을 적다가 원격에 보내지 않게 한다
      input: 'writing',
      enabled: folder ? folder.enabled : hasRepo && hasRemotes && onBranch && !busy && !inOp,
      run: () => (folder ? folder.push() : void session?.push()),
    },
    {
      // 저장소 탭 = 그래프 찾기 줄, 폴더 탭 = 로그 필터 바의 텍스트 칸 (5.7절, 동작 id 유지). 저장소 탭의 찾기 줄도 Git
      // 도구 창 로그 탭 안에 있으므로 로그 탭을 먼저 보인다 (W21)
      id: 'view.search',
      title: S.actions.search,
      group: 'view',
      enabled: hasGitTools,
      run: () => {
        if (inFolder) {
          focusFilter('text');
          return;
        }
        showGitLog();
        session?.setSearchOpen(true);
      },
    },
    {
      // ⌥F12: 터미널 안이면 아래 도구 창을 숨기고 편집기로, 아니면 터미널을 열고 입력 칸으로 (활성화 규칙)
      id: 'view.terminal',
      title: S.actions.terminal,
      group: 'view',
      enabled: true,
      run: () =>
        activateTool({
          isHere: () => commandTarget()?.closest('[data-terminal]') != null,
          show: () => {
            if (app.dock.tool !== 'terminal') app.toggleDock('terminal');
            setTimeout(() => {
              const target =
                focusedWorkWindow().document.querySelector<HTMLElement>(
                  '[data-terminal] .xterm-helper-textarea',
                ) ??
                focusedWorkWindow().document.querySelector<HTMLElement>('[data-terminal] button');
              target?.focus();
            }, 0);
          },
          hide: () => hideSlot(app, 'dock'),
        }),
    },
    {
      // 폴더 탭 = 로그 필터 바의 첫 드롭다운, 저장소 탭 = 필터 바의 텍스트 칸 (5.7절, 동작 id 유지). 저장소 탭은 필터 바가
      // 늘 보이고(W26 — 옛 필터 바 열기/닫기는 없어졌다) ⌘F 가 찾기 줄이라, 텍스트 칸으로 가는 길을 이것이 맡는다. 두 탭
      // 모두 로그 탭이 안 보이면 먼저 연다. 기본 키는 없다 (D7 — 팔레트와 재지정으로 쓴다)
      id: 'view.graphFilter',
      title: S.actions.graphFilter,
      group: 'view',
      enabled: hasGitTools,
      run: () => focusFilter(inFolder ? 'first' : 'text'),
    },
    {
      id: 'view.columns',
      title: S.actions.columns,
      group: 'view',
      enabled: hasRepo,
      run: ctx.promptColumns,
    },
    {
      id: 'view.compare',
      title: S.actions.compare,
      group: 'view',
      enabled: hasRepo && !busy,
      run: ctx.promptCompare,
    },
    {
      // ⌘1 (활성화 규칙): Project 안이면 왼쪽 도구 창을 숨기고, 아니면 Project 를 열고 트리로
      id: 'view.focusSidebar',
      title: S.actions.focusSidebar,
      group: 'view',
      quietWhenDisabled: true,
      enabled: hasRepo || inFolder,
      run: () => activateLeftTool('project'),
    },
    {
      // ⌘9 (활성화 규칙, D5): 로그 칸 안이면 아래 도구 창을 숨기고, 아니면(상세 칸·콘솔 탭 포함) 로그 탭을 열고 로그로
      id: 'view.focusGraph',
      title: S.actions.focusGraph,
      group: 'view',
      quietWhenDisabled: true,
      enabled: hasGitTools,
      run: () =>
        activateTool({
          isHere: () => focusIsIn('git-log'),
          show: () => focusGitLogTab('git-log'),
          hide: () => hideSlot(app, 'dock'),
        }),
    },
    {
      // 상세는 Git 도구 창 로그 탭의 오른쪽 칸이다 (폴더 탭 W8, 저장소 탭 W21). 번호 키는 도구 창에만 쓰므로 기본 키가
      // 없다 (D3 — 팔레트와 재지정으로 쓴다)
      id: 'view.focusDetail',
      title: S.actions.focusDetail,
      group: 'view',
      enabled: hasGitTools,
      run: () => focusGitLogTab('git-detail'),
    },
    {
      id: 'repo.settings',
      title: S.actions.repoSettings,
      group: 'repo',
      enabled: hasRepo && !busy,
      run: () => void session?.openRepoSettings(),
    },
    {
      id: 'repo.browseRemote',
      title: S.actions.browseRemote,
      group: 'repo',
      enabled: true,
      run: () => app.setAppDialog('remoteRepos'),
    },
    {
      id: 'app.accounts',
      title: S.actions.accounts,
      group: 'app',
      enabled: true,
      run: () => app.setAppDialog('accounts'),
    },
    {
      id: 'app.profiles',
      title: S.actions.profiles,
      group: 'app',
      enabled: true,
      run: () => app.setAppDialog('profiles'),
    },
    {
      id: 'app.sshKeys',
      title: S.actions.sshKeys,
      group: 'app',
      enabled: true,
      run: () => app.setAppDialog('sshKeys'),
    },
    {
      id: 'app.shortcuts',
      title: S.actions.shortcuts,
      group: 'app',
      enabled: true,
      run: () => app.setShortcutsOpen(true),
    },
    {
      // 폴더 탭 = 개요 탭 일괄 줄의 "브랜치 전환…"(이름을 받아 고른 저장소에서, 저장하지 않은 편집 확인 포함)
      id: 'branch.quickSwitch',
      title: S.actions.quickSwitch,
      group: 'branch',
      enabled: folder ? folder.enabled : hasRepo && !busy,
      run: () => (folder ? folder.checkout() : ctx.openQuickSwitch()),
    },
    {
      // 폴더 탭 = 개요 탭 일괄 줄의 "브랜치 만들기…"(고른 저장소마다). 기본 키는 없다
      id: 'branch.create',
      title: S.actions.createBranch,
      group: 'branch',
      enabled: folder ? folder.enabled : hasRepo && !busy,
      run: () => (folder ? folder.createBranch() : ctx.promptBranch()),
    },
    {
      id: 'branch.stash',
      title: S.actions.stashSave,
      group: 'branch',
      enabled: hasRepo && !busy && !inOp && session.hasChanges,
      run: () => void session?.stashPush(null, true, false, []),
    },
    {
      // ⌘J (활성화 규칙): 콘솔 탭 안이면 아래 도구 창을 숨기고, 아니면 콘솔 탭을 열고 그 목록으로
      id: 'view.log',
      title: S.actions.toggleLog,
      group: 'view',
      quietWhenDisabled: true,
      enabled: !plainFolder,
      run: () =>
        activateTool({
          isHere: () => focusIsIn('git-console'),
          show: () => {
            if (!consoleShown) app.toggleDock('git', 'console');
            focusPanelSoon('git-console');
          },
          hide: () => hideSlot(app, 'dock'),
        }),
    },
    {
      // 탭의 루트를 연다 (폴더 탭은 폴더 루트). 일괄 작업과 겹쳐도 되는 보기 동작이라 일괄 작업 중에도 켜져 있다
      id: 'external.editor',
      title: S.actions.openEditor,
      group: 'external',
      enabled: openPath !== null,
      run: () => openPath && void app.openExternal('editor', openPath),
    },
    {
      id: 'external.terminal',
      title: S.actions.openTerminal,
      group: 'external',
      enabled: openPath !== null,
      run: () => openPath && void app.openInTerminal(openPath),
    },
    {
      // 폴더 탭은 폴더 루트를 Finder 에서 보인다 (편집기·터미널에서 열기와 같다, 기본 키 없음)
      id: 'external.reveal',
      title: S.actions.reveal,
      group: 'external',
      enabled: openPath !== null,
      run: () => openPath && void app.openExternal('reveal', openPath),
    },
    {
      id: 'app.settings',
      title: S.actions.settings,
      group: 'app',
      enabled: true,
      run: () => app.setSettingsOpen(true),
    },
    {
      id: 'app.themeLight',
      title: S.actions.themeLight,
      group: 'app',
      enabled: app.theme !== 'light',
      run: () => app.setTheme('light'),
    },
    {
      id: 'app.themeDark',
      title: S.actions.themeDark,
      group: 'app',
      enabled: app.theme !== 'dark',
      run: () => app.setTheme('dark'),
    },
    {
      id: 'app.themeSystem',
      title: S.actions.themeSystem,
      group: 'app',
      enabled: app.theme !== 'system',
      run: () => app.setTheme('system'),
    },
    {
      id: 'edit.undo',
      title: session?.undoLabel != null ? S.safety.undoOf(session.undoLabel) : S.safety.undo,
      group: 'repo',
      enabled: hasRepo && !busy && session?.undoLabel != null,
      run: () => void session?.undo(),
    },
    {
      id: 'edit.redo',
      title: S.safety.redo,
      group: 'repo',
      enabled: hasRepo && !busy && (session?.canRedo ?? false),
      run: () => void session?.redo(),
    },
    {
      id: 'safety.reflog',
      title: S.safety.reflog,
      group: 'repo',
      enabled: hasRepo,
      run: () => session?.setReflogOpen(true),
    },
    {
      id: 'safety.fileBackups',
      title: S.safety.fileBackups,
      group: 'repo',
      enabled: hasRepo,
      run: () => void session?.openFileBackups(),
    },
    // 아래 도구 창 슬롯 (WS-03). 새 동작은 목록 끝에 더한다
    {
      id: 'view.dockMaximize',
      title: S.actions.dockMaximize,
      group: 'view',
      enabled: dockVisible,
      run: () => app.toggleDockMaximized(),
    },
    {
      // ⇧Esc = 활성 도구 창 숨기기 (IntelliJ 엄격, R4): 왼쪽·아래를 가리지 않는다. 숨길 것이 없으면 꺼져 있고 조용히
      // 넘긴다 — 키는 이 동작의 것이라 문서를 닫는 맨 Esc 로 넘어가지 않는다 (`isBoundEscape`). 활성 여부는 포커스에 따라
      // 바뀌므로 실행 시점에 판정한다
      id: 'view.dockHide',
      title: S.actions.dockHide,
      group: 'view',
      quietWhenDisabled: true,
      get enabled() {
        return hideTarget() !== null;
      },
      run: () => {
        const slot = hideTarget();
        if (slot !== null) {
          hideSlot(app, slot);
        }
      },
    },
    // 워크스페이스 영역 (5.7절). ⌘2(Windows·Linux Alt+2) 는 에디터 공간이고 그래프(로그) 포커스는 ⌘9 로 옮겼다
    {
      id: 'view.focusEditor',
      title: S.actions.focusEditor,
      group: 'view',
      enabled: hasRepo || inFolder || ctx.tabKind === 'files',
      run: () => focusTop('editor'),
    },
    // Commit 도구 창 (W14, 5.7절, ⌘0 — 활성화 규칙): Project 자리에 열고 변경 목록에 포커스한다. 폴더 탭·저장소 탭 모두
    // (W21). 저장소 탭은 마지막에 보던 탭(변경·Stash)을 그대로 연다 (W23). Commit 안이면 왼쪽 도구 창을 숨긴다
    {
      id: 'view.toolCommit',
      title: S.actions.toolCommit,
      group: 'view',
      quietWhenDisabled: true,
      enabled: hasGitTools,
      run: () => activateLeftTool('commit'),
    },
    // Pull Requests 도구 창 (W24, WS-17): 기본 키는 없다 (계획 5.7절에 없음 — 팔레트와 사용자 재지정으로 쓴다). 원격
    // 프로젝트(GitHub/GitLab)가 있는 저장소 탭에서만 켜지고, 제목은 호스팅 종류를 따른다. 다른 도구 창 키와 같은
    // 활성화 규칙이다 — 열고 목록에 포커스하고, 그 안이면 왼쪽 도구 창을 숨긴다
    {
      id: 'view.toolPullRequests',
      title: S.actions.toolPullRequests(S.pr.title(remoteKind ?? 'github')),
      group: 'view',
      quietWhenDisabled: true,
      enabled: remoteKind !== null,
      run: () => activateLeftTool('pullRequests'),
    },
    // 원격 tag 확인 (B5, TG-09 ③): 모든 원격의 tag 상태를 받아 브랜치 칸에 보인다. 기본 키는 없다. 쓰기가 아니라 busy 와
    // 무관하다 (D15)
    {
      id: 'sync.checkRemoteTags',
      title: S.actions.checkRemoteTags,
      group: 'sync',
      enabled: hasRepo && hasRemotes,
      run: () => void session?.checkRemoteTags(),
    },
    // tag 관리 (C3a, TG-10 ①): 저장소 탭의 태그 문서를 고정 탭으로 열고 목록에 포커스한다. 기본 키는 없다
    {
      id: 'view.tagsDoc',
      title: S.actions.tagsDoc,
      group: 'view',
      enabled: hasRepo && ctx.openTagsDoc !== undefined,
      run: () => {
        app.setDockMaximized(false);
        ctx.openTagsDoc?.();
      },
    },
    // 모든 tag push (C4, TG-13): 문서를 열고 기본 원격을 확인한 뒤 "로컬에만" 을 모두 골라 push 단추에 포커스한다 —
    // 보내는 것은 사용자가 검토한 뒤 그 단추로 한다. 원격은 문서 머리에서 바꿀 수 있다. 기본 키는 없다
    {
      id: 'sync.pushAllTags',
      title: S.actions.pushAllTags,
      group: 'sync',
      enabled: hasRepo && hasRemotes && ctx.openTagsDoc !== undefined,
      run: () => {
        app.setDockMaximized(false);
        ctx.openTagsDoc?.({ kind: 'pushAll', remote: null });
      },
    },
    {
      id: 'app.palette',
      title: S.actions.palette,
      group: 'app',
      enabled: true,
      input: 'allow',
      run: () => ctx.openPalette?.(),
    },
    {
      id: 'commit.prepare',
      title: S.actions.commitPrepare,
      group: 'repo',
      enabled: hasGitTools,
      input: 'allow',
      run: () => ctx.prepareCommit?.(),
    },
    {
      id: 'workspace.quickOpen',
      title: S.workspaceSearch.quickOpen,
      group: 'view',
      enabled: hasRepo || inFolder,
      input: 'allow',
      run: () => useSearchPanel.getState().open('files'),
    },
    {
      // 최근에 연 파일만 빠른 열기 창에 보인다. 기본 키(⌘E)는 IntelliJ 를 따른다
      id: 'workspace.recentFiles',
      title: S.workspaceSearch.recentFiles,
      group: 'view',
      enabled: hasRepo || inFolder,
      input: 'allow',
      run: () => useSearchPanel.getState().open('recent'),
    },
    {
      // 파일에서 찾기 (IntelliJ 의 Find in Files). 트리에서 고른 폴더·편집기에서 고른 글자로 시작한다 (`openFind`)
      id: 'workspace.searchContent',
      title: S.find.title,
      group: 'view',
      enabled: hasRepo || inFolder,
      input: 'allow',
      run: () => {
        if (app.activeSessionId !== null) openFind(app.activeSessionId);
      },
    },
    // 가상 그룹 (MR-13): 새 그룹·이 폴더로 그룹 만들기·그룹 편집. 그룹 열기는 그룹마다의 항목이다 (`groupOpenActions`)
    {
      id: 'group.create',
      title: S.group.create,
      group: 'repo',
      enabled: !app.isOpening,
      run: () => app.setGroupDialog({ mode: 'create' }),
    },
    {
      id: 'group.fromFolder',
      title: S.group.fromFolder,
      group: 'repo',
      enabled: folder !== null && folder.groupId === null && folder.root !== null,
      run: () => {
        if (folder?.root) {
          app.setGroupDialog({ mode: 'create', name: baseName(folder.root), paths: [folder.root] });
        }
      },
    },
    {
      id: 'group.edit',
      title: S.group.edit,
      group: 'repo',
      enabled: folder?.groupId != null,
      run: () => {
        if (folder?.groupId) app.setGroupDialog({ mode: 'edit', id: folder.groupId });
      },
    },
    {
      // 시작 화면의 "여러 저장소 복제…" 와 같다. 기본 키는 없다
      id: 'repo.cloneMany',
      title: S.actions.cloneMany,
      group: 'repo',
      enabled: !app.isOpening && ctx.startCloneMany !== undefined,
      run: () => ctx.startCloneMany?.(),
    },
    {
      // 폴더 탭: 개요 일괄 줄의 "명령 실행…"(고른 저장소, 없으면 전부). 기본 키는 없고 저장소 탭에서는 꺼진다
      id: 'folder.runCommand',
      title: S.actions.runFolderCommand,
      group: 'sync',
      enabled: folder?.enabled ?? false,
      run: () => folder?.runCommand(),
    },
    {
      // Project 도구 창을 열고 트리 위 이름 필터 칸으로 간다 (R1). IntelliJ 의 트리 찾기 키(⌘F)는 커밋 검색이 쓰므로 기본
      // 키가 없다 — 트리에서 글자를 치면 바로 이 칸으로 간다
      id: 'view.projectFilter',
      title: S.actions.projectFilter,
      group: 'view',
      enabled: hasRepo || inFolder,
      run: () => {
        showLeftTool(app, 'project');
        setTimeout(focusProjectFilter, 0);
      },
    },
    // 상단 탭의 고정·이동 (지금 보는 탭). 탭 줄에서는 우클릭 메뉴·끌기·⌥⇧←→ 로도 한다
    {
      id: 'repo.togglePin',
      title: S.actions.togglePinTab,
      group: 'repo',
      enabled: activeId !== null,
      run: () => {
        if (activeId !== null) app.setTabPinned(activeId, !app.tabPinned.has(activeId));
      },
    },
    {
      id: 'repo.moveTabLeft',
      title: S.actions.moveTabLeft,
      group: 'repo',
      enabled: activeId !== null && order.length > 1,
      run: () => {
        if (activeId !== null) app.moveTabBy(activeId, -1);
      },
    },
    {
      id: 'repo.moveTabRight',
      title: S.actions.moveTabRight,
      group: 'repo',
      enabled: activeId !== null && order.length > 1,
      run: () => {
        if (activeId !== null) app.moveTabBy(activeId, 1);
      },
    },
    {
      id: 'app.mergeAllWindows',
      title: S.toolbar.mergeAllWindows,
      group: 'app',
      enabled: !!ctx.mergeAllWindows,
      run: () => ctx.mergeAllWindows?.(),
    },
    {
      id: 'file.open',
      title: S.standaloneFiles.open,
      group: 'repo',
      enabled: !app.isOpening,
      run: () => void app.openFiles(),
    },
    // 터미널 명령 `mgit` 설치 (설정 창의 같은 단추). 바로 끝나지 않으면 설정 창에서 이어 간다. 기본 키는 없다
    {
      id: 'app.installCli',
      title: S.actions.installCli,
      group: 'app',
      enabled: true,
      run: () => void installCli(app),
    },
    // 새 버전 확인. 결과는 알림으로 보인다. 기본 키는 없다
    {
      id: 'app.checkUpdate',
      title: S.actions.checkUpdate,
      group: 'app',
      enabled: true,
      run: () => void checkUpdate(app),
    },
  ];
}

/** 터미널 명령을 설치하고 알린다. 막는 파일이나 직접 실행할 명령이 있으면 그것을 보이는 설정 창을 연다 */
async function installCli(app: ActionContext['app']): Promise<void> {
  try {
    const tool = await app.installCliTool();
    if (tool.state === 'installed') {
      app.notice({
        kind: 'success',
        title: S.cliTool.installed(tool.path ?? ''),
        message: S.cliTool.usage,
      });
    } else if (tool.state === 'unavailable') {
      app.notice({ kind: 'info', title: S.cliTool.unavailable });
    } else {
      app.setSettingsOpen(true);
    }
  } catch (error) {
    app.notice({ kind: 'error', title: S.cliTool.failed, message: describeError(error) });
  }
}

/** 새 버전을 확인하고 결과를 알린다. 새 버전이 있으면 받아서 준비해 둔 뒤에 알린다 */
async function checkUpdate(app: ActionContext['app']): Promise<void> {
  try {
    const { currentVersion, status } = await app.checkUpdate();
    switch (status.type) {
      case 'ready':
        app.notice({
          kind: 'success',
          title: S.update.ready(status.version),
          message: S.update.readyHint,
        });
        break;
      case 'blocked':
        app.notice({
          kind: 'info',
          title: S.status.updateBlocked(status.version),
          message: S.status.updateBlockedHint,
        });
        break;
      case 'failed':
        app.notice({ kind: 'error', title: S.update.failed, message: status.message });
        break;
      case 'disabled':
        app.notice({ kind: 'info', title: S.update.disabled });
        break;
      case 'idle':
        app.notice({ kind: 'success', title: S.update.latest(currentVersion) });
        break;
      // 확인이 끝난 응답에는 오지 않는다
      case 'checking':
      case 'downloading':
        break;
    }
  } catch (error) {
    app.notice({ kind: 'error', title: S.update.failed, message: describeError(error) });
  }
}

/**
 * 팔레트의 "그룹 열기: <이름>" 항목들 (MR-13). 그룹마다 하나라 단축키 설정 목록에는 넣지 않고 팔레트에만 더한다. 이미 열린
 * 그룹이면 그 탭으로 간다
 */
export function groupOpenActions(
  groups: readonly { id: string; name: string }[],
  openGroupAt: (id: string) => void,
  enabled: boolean,
): Action[] {
  return groups.map((g) => ({
    id: `group.open.${g.id}`,
    title: S.group.openNamed(g.name),
    group: 'repo',
    enabled,
    run: () => openGroupAt(g.id),
  }));
}

/** 그리기 자가 진단을 돌리는 손잡이 (`window.__mgitPerf` 의 일부 — 성능 기록기가 켜졌을 때만 있다) */
export interface SelftestRunner {
  selftest(value?: string): Promise<void>;
}

/**
 * 팔레트의 "성능 자가 진단 실행" (반응성 G). 개발·테스트 프로필에서만 있고 배포 프로필은 빈 목록이다. 기록기가 꺼져 있으면
 * (`mgit.perf=0`) 꺼진 채로 보인다. 지금 화면에서 바로 재고 끝나도 창을 닫지 않는다. 단축키 설정 목록에는 넣지 않는다
 */
export function developerActions(
  profile: 'production' | 'development' | 'test',
  runner: SelftestRunner | undefined,
): Action[] {
  if (profile === 'production') return [];
  return [
    {
      id: 'dev.perfSelftest',
      title: S.actions.perfSelftest,
      group: 'app',
      enabled: runner !== undefined,
      disabledReason: runner ? undefined : S.perfSelftest.unavailable,
      run: () => void runner?.selftest('frames=24'),
    },
  ];
}

/** 화면별 명령은 안정적 ID와 메타데이터를 갖고, 구현은 화면 수명에 맞춰 등록한다. */
function contextActions(): Action[] {
  const project = projectEditStrings();
  const definitions: [string, string, Action['group']][] = [
    ['project.newFile', project.newFile, 'view'],
    ['project.newFolder', project.newFolder, 'view'],
    ['project.rename', project.rename, 'view'],
    ['project.copy', project.copy, 'view'],
    ['project.cut', project.cut, 'view'],
    ['project.paste', project.paste, 'view'],
    ['project.trash', project.trash, 'view'],
    ['log.reword', S.actions.reword, 'repo'],
    ['log.copyHash', S.actions.copyHash, 'repo'],
    ['log.searchNext', S.actions.searchNext, 'view'],
    ['log.searchPrevious', S.actions.searchPrevious, 'view'],
    ['file.showDiff', S.actions.showDiff, 'view'],
    ['diff.nextHunk', S.actions.nextHunk, 'view'],
    ['diff.previousHunk', S.actions.previousHunk, 'view'],
    ['commit.execute', S.actions.commitExecute, 'repo'],
    ['file.stage', S.actions.stage, 'repo'],
    ['file.unstage', S.actions.unstage, 'repo'],
    // 메뉴·단추와 같은 문구를 쓴다 (id 는 저장된 재지정이 쓰므로 그대로다)
    ['file.discard', S.project.menu.rollback, 'repo'],
    ['editor.pin', S.actions.pin, 'view'],
    ['editor.toggleTabPin', S.actions.toggleEditorTabPin, 'view'],
    ['editor.moveTabLeft', S.actions.moveEditorTabLeft, 'view'],
    ['editor.moveTabRight', S.actions.moveEditorTabRight, 'view'],
    ['editor.format', S.fileEditor.format, 'view'],
    ['editor.zoomIn', S.fileEditor.zoomIn, 'view'],
    ['editor.zoomOut', S.fileEditor.zoomOut, 'view'],
    ['editor.zoomReset', S.fileEditor.zoomReset, 'view'],
    ['branch.rename', S.actions.renameBranch, 'branch'],
    ['branch.checkout', S.actions.checkoutBranch, 'branch'],
    ['diff.previousFile', S.diff.previousFile, 'view'],
    ['diff.nextFile', S.diff.nextFile, 'view'],
    ['editor.splitRight', S.actions.splitRight, 'view'],
    ['editor.moveToOppositeGroup', S.actions.moveToOppositeGroup, 'view'],
    ['editor.unsplit', S.actions.unsplit, 'view'],
    ['editor.focusOtherGroup', S.actions.focusOtherGroup, 'view'],
    ['history.viewChanges', S.fileHistory.commandViewChanges, 'view'],
    ['history.viewBlame', S.fileHistory.commandViewBlame, 'view'],
    ['history.viewContent', S.fileHistory.commandViewContent, 'view'],
    ['history.pinnedFile', S.fileHistory.commandPinnedFile, 'view'],
    ['history.blameBack', S.fileHistory.commandBlameBack, 'view'],
    ['history.blameForward', S.fileHistory.commandBlameForward, 'view'],
    ['history.blameBefore', S.fileHistory.commandBlameBefore, 'view'],
  ];
  return definitions.map(([id, title, group]) => ({
    id,
    title,
    group,
    scope: COMMAND_SCOPES[id],
    enabled: false,
    run: () => {
      executeCommand(id);
    },
    input:
      id === 'commit.execute' ||
      id === 'file.discard' ||
      id === 'editor.format' ||
      id.startsWith('editor.zoom') ||
      id.startsWith('log.search')
        ? 'allow'
        : 'deny',
  }));
}
