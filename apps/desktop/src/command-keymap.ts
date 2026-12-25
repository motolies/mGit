import { isMac, normalizeShortcut } from '@mgit/ui';
import type { Action } from './actions';

export type CommandScope =
  | 'global'
  | 'project'
  | 'log'
  | 'files'
  | 'diff'
  | 'commit'
  | 'branch'
  | 'editor'
  | 'history';

/** 기본 키의 출처: IntelliJ 기본 키맵(`$default.xml`·macOS 키맵)을 따른 것 / mGit 이 정한 것 (설정 화면에 보인다) */
export type ShortcutOrigin = 'intellij' | 'mgit';

/** 기본 키 하나: 두 OS 공통 표기(`mod` 는 macOS ⌘, 그 밖 Ctrl) 또는 OS별 표기. OS별 값의 null 은 그 OS 에 기본 키 없음 */
export type DefaultKey = string | { mac: string | null; other: string | null };

/** 전수 표의 항목: 기본 키와 그 출처. 키가 없는 동작은 출처도 없다 */
export type KeymapEntry = { key: null } | { key: DefaultKey; origin: ShortcutOrigin };

/** IntelliJ 기본 키맵을 따른 기본 키 */
const ij = (key: DefaultKey): KeymapEntry => ({ key, origin: 'intellij' });
/** mGit 이 정한 기본 키 */
const mg = (key: DefaultKey): KeymapEntry => ({ key, origin: 'mgit' });
/** 기본 키 없음 (팔레트와 사용자 재지정으로만 쓴다) */
const NONE: KeymapEntry = { key: null };
/** OS별 기본 키 (macOS / Windows·Linux) */
const os = (mac: string | null, other: string | null): DefaultKey => ({ mac, other });

/**
 * 기본 단축키의 유일한 출처 (R1). 동작 레지스트리(`buildActions`)의 모든 id 가 하나씩 있다 — 동작 정의와 화면에는 키
 * 문자열을 두지 않고, 실행·툴팁·설정 화면이 모두 이 표를 읽는다. 번호 키는 도구 창에만 쓰고(R2, ⌘2 편집기만 예외)
 * 번호는 IntelliJ 를 따른다 (1 Project, 9 Git, 0 Commit). 기본값을 바꾸면 두 OS 기본값 표 테스트·매뉴얼 9장·명세
 * 7.1 을 함께 고친다 (R7). 사용자 재지정은 동작 id 로 저장되므로 id 는 바꾸지 않는다
 */
export const DEFAULT_KEYMAP: Readonly<Record<string, KeymapEntry>> = {
  // 저장소·탭
  'repo.open': mg('mod+o'),
  'file.open': NONE,
  'repo.clone': NONE,
  'repo.init': NONE,
  'repo.close': mg('mod+w'),
  'repo.nextTab': mg('mod+shift+]'),
  'repo.prevTab': mg('mod+shift+['),
  'repo.togglePin': NONE,
  'repo.moveTabLeft': NONE,
  'repo.moveTabRight': NONE,
  'repo.settings': NONE,
  'repo.browseRemote': NONE,
  'repo.cloneMany': NONE,
  'edit.undo': mg('mod+z'),
  'edit.redo': mg('mod+shift+z'),
  'safety.reflog': NONE,
  'safety.fileBackups': NONE,
  'commit.prepare': ij('mod+k'),
  'group.create': NONE,
  'group.fromFolder': NONE,
  'group.edit': NONE,
  // 동기화
  // 자동 fetch(기본 5분)가 있어 기본 키를 두지 않는다 — ⌘⇧F 는 IntelliJ 처럼 파일에서 찾기다
  'sync.fetch': NONE,
  'sync.pull': ij('mod+t'),
  'sync.push': ij('mod+shift+k'),
  'sync.checkRemoteTags': NONE,
  'sync.pushAllTags': NONE,
  'folder.runCommand': NONE,
  // 보기: 도구 창 (R2·R3 — 번호 키는 활성화 규칙, ⇧Esc 는 활성 도구 창 숨기기)
  'view.focusSidebar': ij(os('mod+1', 'alt+1')),
  'view.toolCommit': ij(os('mod+0', 'alt+0')),
  'view.toolPullRequests': NONE,
  'view.focusGraph': ij(os('mod+9', 'alt+9')),
  'view.terminal': ij('alt+f12'),
  'view.log': mg('mod+j'),
  'view.dockMaximize': ij("mod+shift+'"),
  'view.dockHide': ij('shift+escape'),
  // 편집기 자리는 도구 창이 아니지만 번호 키를 쓰는 유일한 예외다 (Windows·Linux 는 도구 창 키와 같은 Alt)
  'view.focusEditor': mg(os('mod+2', 'alt+2')),
  // 로그 탭의 상세 칸: 번호 키는 도구 창에만 쓰므로 기본 키가 없다 (D3 — 팔레트와 재지정으로 쓴다)
  'view.focusDetail': NONE,
  // 보기: 그 밖
  'view.refresh': mg('mod+r'),
  'view.search': mg('mod+f'),
  'view.graphFilter': NONE,
  'view.columns': NONE,
  'view.compare': NONE,
  'view.tagsDoc': NONE,
  'view.projectFilter': NONE,
  'workspace.quickOpen': mg('mod+p'),
  'workspace.recentFiles': ij('mod+e'),
  'workspace.searchContent': ij('mod+shift+f'),
  // 브랜치
  'branch.quickSwitch': mg('mod+b'),
  'branch.create': NONE,
  'branch.stash': mg('mod+shift+s'),
  'branch.rename': NONE,
  'branch.checkout': NONE,
  // 외부 앱
  'external.editor': mg('mod+shift+e'),
  'external.terminal': mg('mod+shift+t'),
  'external.reveal': NONE,
  // 앱
  'app.palette': ij('mod+shift+a'),
  'app.settings': ij(os('mod+,', 'ctrl+alt+s')),
  'app.mergeAllWindows': NONE,
  'app.installCli': NONE,
  'app.checkUpdate': NONE,
  'app.accounts': NONE,
  'app.profiles': NONE,
  'app.sshKeys': NONE,
  'app.shortcuts': NONE,
  'app.themeLight': NONE,
  'app.themeDark': NONE,
  'app.themeSystem': NONE,
  // 영역 명령 (`COMMAND_SCOPES`): 같은 키는 서로 배타인 영역에서만 함께 쓴다 (R6)
  'project.newFile': ij('mod+n'),
  'project.newFolder': ij('mod+shift+n'),
  // IntelliJ 의 이름 바꾸기는 ⇧F6 이다 — F2 는 mGit 이 정했다
  'project.rename': mg('f2'),
  'project.copy': ij('mod+c'),
  'project.cut': ij('mod+x'),
  'project.paste': ij('mod+v'),
  'project.trash': ij(os('mod+backspace', 'delete')),
  'log.reword': ij('f2'),
  'log.copyHash': ij('mod+c'),
  'log.searchNext': ij(os('mod+g', 'f3')),
  'log.searchPrevious': ij(os('mod+shift+g', 'shift+f3')),
  'file.showDiff': ij('mod+d'),
  'file.stage': NONE,
  'file.unstage': NONE,
  'file.discard': ij('mod+alt+z'),
  'diff.nextHunk': ij('f7'),
  'diff.previousHunk': ij('shift+f7'),
  'diff.previousFile': NONE,
  'diff.nextFile': NONE,
  'commit.execute': ij('mod+enter'),
  'editor.pin': NONE,
  'editor.toggleTabPin': NONE,
  'editor.moveTabLeft': NONE,
  'editor.moveTabRight': NONE,
  'editor.format': ij('mod+alt+l'),
  'editor.zoomIn': ij('mod+='),
  'editor.zoomOut': ij('mod+-'),
  'editor.zoomReset': NONE,
  'editor.splitRight': NONE,
  'editor.moveToOppositeGroup': NONE,
  'editor.unsplit': NONE,
  'editor.focusOtherGroup': NONE,
  // 파일 이력 탭 (그 탭 안에서만 받는 수정키 없는 번호 키 — 입력 칸에서는 글자다)
  'history.viewChanges': mg('1'),
  'history.viewBlame': mg('2'),
  'history.viewContent': mg('3'),
  'history.pinnedFile': mg('0'),
  // 줄별 이력 보기의 시간 이동 (⌥←·⌥→ 는 입력 칸에서 낱말 이동이라 그 탭의 입력 칸 밖에서만 받는다)
  'history.blameBack': mg('alt+arrowleft'),
  'history.blameForward': mg('alt+arrowright'),
  'history.blameBefore': mg(','),
};

/** 그 동작의 OS별 기본 키 (`DEFAULT_KEYMAP`). 기본 키가 없거나 표에 없는 id 면 undefined */
export function defaultShortcut(id: string, mac = isMac()): string | undefined {
  const key = DEFAULT_KEYMAP[id]?.key ?? null;
  if (key === null || typeof key === 'string') {
    return key ?? undefined;
  }
  return (mac ? key.mac : key.other) ?? undefined;
}

/** 그 동작의 기본 키 출처. 이 OS 에 기본 키가 없으면 출처도 없다 */
export function defaultOrigin(id: string, mac = isMac()): ShortcutOrigin | undefined {
  const entry = DEFAULT_KEYMAP[id];
  return entry && 'origin' in entry && defaultShortcut(id, mac) !== undefined
    ? entry.origin
    : undefined;
}

/** 명령별 입력 정책과 활성 영역의 메타데이터. */
export const COMMAND_SCOPES: Record<string, CommandScope> = {
  'project.newFile': 'project',
  'project.newFolder': 'project',
  'project.rename': 'project',
  'project.copy': 'project',
  'project.cut': 'project',
  'project.paste': 'project',
  'project.trash': 'project',
  'log.reword': 'log',
  'log.copyHash': 'log',
  'log.searchNext': 'log',
  'log.searchPrevious': 'log',
  'file.showDiff': 'files',
  'file.stage': 'files',
  'file.unstage': 'files',
  // 화면마다 대상이 다르지만 어디서든 되므로(`RollbackCommand`) 충돌은 전역으로 본다
  'file.discard': 'global',
  'diff.nextHunk': 'diff',
  'diff.previousHunk': 'diff',
  'diff.previousFile': 'diff',
  'diff.nextFile': 'diff',
  'commit.execute': 'commit',
  'branch.rename': 'branch',
  'branch.checkout': 'branch',
  'editor.pin': 'editor',
  'editor.toggleTabPin': 'editor',
  'editor.moveTabLeft': 'editor',
  'editor.moveTabRight': 'editor',
  'editor.format': 'editor',
  'editor.zoomIn': 'editor',
  'editor.zoomOut': 'editor',
  'editor.zoomReset': 'editor',
  // 편집기 분할 (R3): 지금 편집기 그룹에 대고 실행한다. 기본 키는 없다 (IntelliJ 도 Split Right·Move to Opposite
  // Group·Unsplit 에 기본 키가 없다)
  'editor.splitRight': 'editor',
  'editor.moveToOppositeGroup': 'editor',
  'editor.unsplit': 'editor',
  'editor.focusOtherGroup': 'editor',
  'history.viewChanges': 'history',
  'history.viewBlame': 'history',
  'history.viewContent': 'history',
  'history.pinnedFile': 'history',
  'history.blameBack': 'history',
  'history.blameForward': 'history',
  'history.blameBefore': 'history',
};

/** 파일 이력 탭이 품는 영역: 편집기 자리에 있고 안에 변경 파일 목록과 diff 가 있다 */
const HISTORY_INNER: readonly CommandScope[] = ['editor', 'diff', 'files'];

/** 함께 활성화될 수 있는 영역만 충돌로 취급한다. 에디터는 diff를 포함하고, 파일 이력 탭은 편집기·파일 목록·diff 와 겹친다. */
export function scopesOverlap(a: CommandScope = 'global', b: CommandScope = 'global'): boolean {
  return (
    a === 'global' ||
    b === 'global' ||
    a === b ||
    (a === 'history' && HISTORY_INNER.includes(b)) ||
    (b === 'history' && HISTORY_INNER.includes(a)) ||
    (a === 'editor' && b === 'diff') ||
    (b === 'editor' && a === 'diff') ||
    (a === 'commit' && b === 'files') ||
    (b === 'commit' && a === 'files')
  );
}

/** 저장·표시에서 동일한 정규형과 영역 규칙으로 충돌을 검사한다. */
export function shortcutsConflict(a: Action, b: Action): boolean {
  if (a.id === b.id || !a.shortcut || !b.shortcut) return false;
  const key = normalizeShortcut(a.shortcut);
  return key !== null && key === normalizeShortcut(b.shortcut) && scopesOverlap(a.scope, b.scope);
}

/**
 * 터미널이 앱에 전달할 수 있는 명령만 명시한다: 도구 창·편집기 자리 이동과 아래 도구 창의 숨기기·최대화(⇧Esc·⌘⇧', D12).
 * 셸이 쓰는 키(Ctrl+J 등)를 먹지 않도록 그 밖의 명령은 넘기지 않는다
 */
export const TERMINAL_COMMANDS = new Set([
  'view.terminal',
  'view.focusSidebar',
  'view.focusGraph',
  'view.toolCommit',
  'view.focusEditor',
  'view.focusDetail',
  'view.dockHide',
  'view.dockMaximize',
]);

/**
 * 떠 있는 찾기 창 안에서도 실행하는 명령: 찾기·빠른 열기·팔레트와 자리 이동. 그 밖의 전역 명령(탭 닫기·Git 되돌리기 등)은 창
 * 안의 입력과 헷갈리므로 실행하지 않는다
 */
export const FIND_WINDOW_COMMANDS = new Set([
  'workspace.searchContent',
  'workspace.quickOpen',
  'workspace.recentFiles',
  'app.palette',
  'app.settings',
  'view.focusSidebar',
  'view.focusGraph',
  'view.toolCommit',
  'view.toolPullRequests',
  'view.terminal',
  'view.log',
  'view.focusEditor',
  'view.focusDetail',
  'view.dockHide',
  'view.dockMaximize',
  'view.refresh',
  'repo.nextTab',
  'repo.prevTab',
  'editor.zoomIn',
  'editor.zoomOut',
  'editor.zoomReset',
]);

/** 그중 찾기 창에서 끝나는 것. 나머지는 메인에 보이므로 OS 창에서 누르면 메인을 앞으로 가져온다 */
export const FIND_WINDOW_OWN_COMMANDS = new Set([
  'workspace.searchContent',
  'view.refresh',
  'repo.nextTab',
  'repo.prevTab',
  'editor.zoomIn',
  'editor.zoomOut',
  'editor.zoomReset',
]);
