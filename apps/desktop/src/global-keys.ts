import { isHTMLElement, isImeKey, matchShortcut } from '@mgit/ui';
import type { Action } from './actions';
import { raiseMain } from './app-windows';
import {
  defaultShortcut,
  FIND_WINDOW_COMMANDS,
  FIND_WINDOW_OWN_COMMANDS,
  TERMINAL_COMMANDS,
} from './command-keymap';
import { captureCommandTarget, resolveCommand } from './command-registry';
import { notifyHub } from './store/notify';
import { focusedWorkWindow } from './work-context';

/**
 * Esc 가 보는 활성 문서의 종류 (결정 8번): `diff`·`conflict` 는 세션 diff·충돌 문서(작업 트리·커밋·범위 파일 diff 탭, 충돌
 * 편집기 탭 — 폴더 탭·저장소 탭 공통, W21), `preview`·`pinned` 는 에디터 공간의 미리보기 탭·고정 탭(개요 포함). Esc 는
 * 앞의 셋만 닫는다
 */
export type KeyDocKind = 'diff' | 'conflict' | 'preview' | 'pinned';

/**
 * 활성 탭 워크스페이스의 활성 문서를 Esc 가 보는 문서로 바꾼다. 세션 diff 문서(작업 트리 diff W14, 저장소 탭의 커밋·범위
 * 파일 diff W20)는 `diff`, 충돌 문서(W15)는 `conflict` 다 (결정 8번: Esc 가 닫는다 — 편집기 안의 Esc 는 편집기 몫이고,
 * 초안이 있으면 닫기 전에 확인한다 — 저장소 탭도 W21 부터). 개요는 늘 고정 탭이다. 문서가 없으면 null
 */
export function editorKeyDoc(
  doc: { pinned: boolean; kind?: string } | undefined,
): KeyDocKind | null {
  if (!doc) {
    return null;
  }
  if (doc.kind === 'worktreeDiff' || doc.kind === 'historyDiff') {
    return 'diff';
  }
  if (doc.kind === 'conflict') {
    return 'conflict';
  }
  return doc.pinned ? 'pinned' : 'preview';
}

/** 전역 키 처리에 필요한 상태와 동작 */
export interface GlobalKeyContext {
  actions: readonly Action[];
  openPalette(): void;
  /** 저장소 탭의 그래프 검색이 열려 있는지 (폴더 탭은 늘 거짓) */
  searchOpen: boolean;
  closeSearch(): void;
  /** 활성 문서의 종류. 닫을 문서가 없으면 null */
  activeDoc: KeyDocKind | null;
  /** 활성 문서를 닫는다 (워크스페이스의 `closeDoc` — 세션 문서면 그 세션 슬롯을 비워 그 탭이 닫힌다) */
  closeActiveDoc(): void;
  returnHome?(): boolean;
}

/** 떠 있는 찾기 창 (비모달이라 모달로 보지 않는다) */
const FIND_WINDOW = '[data-find-window]';

/** 다른 창에 모달이 떠 있어 메인을 쓸 수 없음을 나타내는 막 */
const OTHER_MODAL = '[data-find-modal]';

/** 글을 쓰는 자리: 편집기 본문과 commit 입력 영역. 편집기의 찾기 줄은 본문 밖이라 들지 않는다 */
const WRITING = '.cm-content, [data-command-scope="commit-input"]';

/** 입력칸이 `writing` 명령을 받는 자리인지. 체크박스는 글자를 적지 않으므로 어디에 있든 받는다 */
function acceptsWriting(field: Element): boolean {
  return field.matches('input[type="checkbox"]') || field.closest(WRITING) !== null;
}

/** 키 입력을 먼저 받아야 할 대화상자·메뉴가 떠 있는지 */
export function isModalOpen(root: ParentNode = focusedWorkWindow().document): boolean {
  return (
    root.querySelector(
      `dialog[open], [role="dialog"]:not(${FIND_WINDOW}), [role="menu"], ${OTHER_MODAL}`,
    ) !== null
  );
}

/**
 * 수정키가 붙은 Esc 가 레지스트리 동작의 단축키인지 (⇧Esc = 활성 도구 창 숨기기 등). 동작이 꺼져 있어도 그 동작의 키로
 * 본다 — 숨길 도구 창이 없는 ⇧Esc 가 문서를 닫는 맨 Esc 로 넘어가지 않게
 */
function isBoundEscape(e: KeyboardEvent, actions: readonly Action[]): boolean {
  if (!(e.shiftKey || e.metaKey || e.ctrlKey || e.altKey)) {
    return false;
  }
  return actions.some((a) => a.shortcut !== undefined && matchShortcut(e, a.shortcut));
}

/**
 * 전역 단축키 (UX-03): 레지스트리의 `shortcut` 과 맞는 동작을 실행한다. Esc 는 검색 → 세션 diff·충돌 화면 →
 * 미리보기 탭 순서로 하나를 닫고, 고정 탭과 개요는 닫지 않는다 (결정 8번). 입력란(commit 메시지·편집기 등) 안의 Esc 는 그
 * 입력란 몫이라 이 화면들을 닫지 않는다 (#37 — 홈 화면에서 돌아가기만 예외). 팔레트는 ⌘⇧A. 한글 조합 중, 이미 처리된
 * 키, 모달이 떠 있을 때는 건드리지 않는다 (모달 뒤의 화면이 닫히거나, 단축키를 재지정하는 입력란의 키가 실제 동작을
 * 실행하지 않게 한다 — 대화상자의 Esc 는 대화상자가 먼저 닫는다). 수정키가 붙은 Esc 가 레지스트리 단축키면 화면을
 * 닫지 않고 그 동작만 실행한다 (맨 Esc 는 입력란 밖에서 화면 닫기). 꺼진 동작은 이유를 알림으로 보이되, 조용한 동작
 * (`quietWhenDisabled` — 도구 창 키·⇧Esc)은 키만 막고 아무것도 하지 않는다 (D8)
 */
export function handleGlobalKey(e: KeyboardEvent, ctx: GlobalKeyContext): void {
  const target = e.target as HTMLElement | null;
  // 찾기 창(OS 창)의 키면 그 문서의 대화상자·메뉴도 본다
  const other = target?.ownerDocument && target.ownerDocument !== focusedWorkWindow().document;
  if (isImeKey(e) || e.defaultPrevented || isModalOpen()) return;
  if (other && isModalOpen(target.ownerDocument)) return;
  // 입력란 안에서는 글자 단축키를 가로채지 않는다 (수정키 조합만)
  const typing = target?.closest?.('input, textarea, [contenteditable="true"], .cm-content');
  const terminal = target?.closest?.('[data-terminal], .xterm');
  if (terminal && !terminalPassKey(e, ctx.actions)) return;
  // 찾기 창 안의 Esc 는 그 창 몫이다 (창이 먼저 처리하지만, 처리하지 않은 것도 뒤의 문서를 닫지 않게)
  const inFind = target?.closest?.(FIND_WINDOW) != null;
  if (inFind && e.key === 'Escape') return;
  if (e.key === 'Escape' && !isBoundEscape(e, ctx.actions)) {
    // 홈 화면은 입력란(최근 목록 검색)에서도 Esc 로 돌아간다 — 홈을 닫는 것이 그 화면 Esc 의 뜻이다
    if (ctx.returnHome?.()) {
      e.preventDefault();
      return;
    }
    // 입력란(commit 메시지·브랜치 검색·편집기 글자 칸 등) 안의 Esc 는 그 입력란 몫이다 (#37). 찾기 줄 칸은 자기 Esc 로
    // 찾기 줄을 닫으므로(이미 처리된 키) 여기까지 오지 않는다
    if (typing) {
      return;
    }
    if (ctx.searchOpen) {
      ctx.closeSearch();
    } else if (ctx.activeDoc === 'diff') {
      ctx.closeActiveDoc();
    } else if (ctx.activeDoc === 'conflict') {
      // 닫기 전에 확인창(초안, W15)이 뜰 수 있으므로 이 키의 기본 동작을 막는다 — 막지 않으면 같은 Esc 가 방금 연 모달
      // 대화상자를 곧바로 취소한다 (브라우저의 닫기 요청)
      e.preventDefault();
      ctx.closeActiveDoc();
    } else if (ctx.activeDoc === 'preview') {
      ctx.closeActiveDoc();
    }
    return;
  }
  // 팔레트가 동작 목록에 없을 때(시험용 문맥 등)도 그 기본 키로 팔레트를 연다
  const paletteKey = defaultShortcut('app.palette');
  if (
    paletteKey &&
    !ctx.actions.some((a) => a.id === 'app.palette') &&
    matchShortcut(e, paletteKey)
  ) {
    e.preventDefault();
    captureCommandTarget();
    ctx.openPalette();
    return;
  }
  const action = matchingAction(e, ctx.actions);
  if (!action) return;
  // 복사·붙여넣기·선택·텍스트 undo와 커서 이동은 입력기의 몫이다.
  const textKey = e.key.toLowerCase();
  if (
    typing &&
    (e.metaKey || e.ctrlKey) &&
    !e.altKey &&
    ((!e.shiftKey && ['c', 'v', 'x', 'a', 'z', 'y'].includes(textKey)) ||
      (e.shiftKey && ['v', 'z', 'y'].includes(textKey)))
  )
    return;
  if (inFind && !FIND_WINDOW_COMMANDS.has(action.id)) {
    // 실행하지 않되 웹뷰의 기본 동작(새로 고침·인쇄 등)도 막는다
    e.preventDefault();
    return;
  }
  const handler =
    action.scope && action.scope !== 'global' ? resolveCommand(action.id, target) : undefined;
  if (typing && action.input !== 'allow' && !handler?.whileTyping) {
    if (
      action.input === 'deny' ||
      (action.input === 'writing' && !acceptsWriting(typing)) ||
      (!e.metaKey && !e.ctrlKey && !e.altKey && e.key !== 'Escape') ||
      ['c', 'v', 'x', 'a', 'z', 'y'].includes(e.key.toLowerCase())
    )
      return;
  }
  e.preventDefault();
  if (action.id === 'app.palette') captureCommandTarget();
  // 메인에 보이는 명령이면 메인을 앞으로 가져온다
  if (other && !FIND_WINDOW_OWN_COMMANDS.has(action.id)) raiseMain();
  const enabled = handler ? handler.enabled() : action.enabled;
  const reason = handler ? handler.reason?.() : action.disabledReason;
  if (enabled) handler ? handler.run() : action.run();
  else if (reason && !action.quietWhenDisabled)
    notifyHub.notify({ kind: 'info', title: action.title, message: reason });
}

/** 사용자 키 → 구체 영역 → 전역 순으로 하나만 고른다. 비활성이어도 다음 후보로 넘어가지 않는다. */
export function matchingAction(e: KeyboardEvent, actions: readonly Action[]): Action | undefined {
  return actions
    .filter(
      (a) =>
        a.shortcut &&
        matchShortcut(e, a.shortcut) &&
        (!a.scope ||
          a.scope === 'global' ||
          resolveCommand(a.id, isHTMLElement(e.target) ? e.target : undefined)),
    )
    .sort(
      (a, b) =>
        Number(!!b.customized) - Number(!!a.customized) ||
        Number(!!b.scope && b.scope !== 'global') - Number(!!a.scope && a.scope !== 'global'),
    )[0];
}

/**
 * xterm과 전역 키 처리기가 공유하는 전달 정책. 일반 셸 키는 기본적으로 남긴다.
 * 탭 닫기(`repo.close`)는 ⌘ 조합일 때만 넘겨 활성 터미널 탭을 닫는다 — 넘기지 않으면 막히지 않은 ⌘W 가 네이티브 창 닫기로
 * 새어 나간다. Ctrl 조합(Windows·Linux 기본 Ctrl+W)은 셸의 단어 지우기라 셸에 남긴다
 */
export function terminalPassKey(e: KeyboardEvent, actions: readonly Action[]): boolean {
  if (isImeKey(e) || isModalOpen()) return false;
  const action = matchingAction(e, actions);
  if (!action) return false;
  if (action.id === 'repo.close') return e.metaKey && !e.ctrlKey;
  return TERMINAL_COMMANDS.has(action.id);
}
