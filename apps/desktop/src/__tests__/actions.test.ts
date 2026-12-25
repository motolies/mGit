import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CliTool, UpdateInfo } from '@mgit/ipc';
import { formatShortcut, isMac, matchShortcut, S } from '@mgit/ui';
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Action, type ActionContext, buildActions, focusPanel } from '../actions';
import { DEFAULT_KEYMAP, defaultOrigin, shortcutsConflict } from '../command-keymap';
import { captureCommandTarget } from '../command-registry';
import { useCommandShortcut } from '../components/use-command-shortcut';
import { handleGlobalKey } from '../global-keys';
import { useAppStore } from '../store';
import type { DockState, LeftTool, TabKind, ToolSlot } from '../store/app-store';
import { notifyHub } from '../store/notify';

/** 시험 동안 OS 를 바꾼다 (`isMac()` 은 `navigator.platform` 을 읽는다 — jsdom 은 macOS 가 아니다, S1) */
function onOs(mac: boolean): void {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue(mac ? 'MacIntel' : 'Win32');
}

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * 최소 컨텍스트. 탭 종류를 주지 않으면 세션이 있을 때 저장소 탭, 없으면 탭 없음이다. 왼쪽 도구 창은 Project 가 열려
 * 있고, 마지막 활성 도구 창 기록은 없다 (앱을 막 켠 상태)
 */
function ctx(
  partial: {
    active?: number | null;
    session?: Partial<ActionContext['session']>;
    tabKind?: TabKind | null;
    dock?: Partial<DockState>;
    overrides?: Record<string, string | null>;
    leftTool?: LeftTool | null;
    lastToolSlot?: ToolSlot | null;
  } = {},
): ActionContext {
  const app = {
    activeSessionId: partial.active ?? null,
    sessionOrder:
      partial.active === undefined || partial.active === null ? [] : [1, partial.active],
    isOpening: false,
    theme: 'system',
    shortcutOverrides: partial.overrides ?? {},
    dock: { tool: null, maximized: false, gitTab: 'console', ...partial.dock },
    leftTool: partial.leftTool === undefined ? 'project' : partial.leftTool,
    lastToolSlot: partial.lastToolSlot ?? null,
    setLeftTool: vi.fn(),
    openRepository: vi.fn(async () => {}),
    tabPinned: new Set<number>(),
    closeActiveTerminal: vi.fn(() => false),
    setTabPinned: vi.fn(),
    moveTabBy: vi.fn(() => true),
    setActiveSession: vi.fn(),
    refreshActive: vi.fn(async () => {}),
    toggleDock: vi.fn(),
    hideDock: vi.fn(),
    toggleDockMaximized: vi.fn(),
    setDockMaximized: vi.fn(),
    openExternal: vi.fn(async () => {}),
    openInTerminal: vi.fn(async () => true),
    setSettingsOpen: vi.fn(),
    setTheme: vi.fn(),
  } as unknown as ActionContext['app'];
  const session =
    partial.session === undefined
      ? null
      : ({
          busy: false,
          inOp: false,
          path: '/r',
          // 원격 origin, 지금 브랜치에 업스트림 origin/main, 작업 트리 변경 하나, 되돌릴 것 없음
          hasRemotes: true,
          onBranch: true,
          hasUpstream: true,
          hasChanges: true,
          undoLabel: null,
          canRedo: false,
          remoteKind: null,
          fetch: vi.fn(async () => {}),
          pull: vi.fn(async () => {}),
          push: vi.fn(async () => {}),
          setSearchOpen: vi.fn(),
          stashPush: vi.fn(async () => {}),
          ...partial.session,
        } as unknown as ActionContext['session']);
  return {
    app,
    session,
    tabKind: partial.tabKind === undefined ? (session === null ? null : 'repo') : partial.tabKind,
    openQuickSwitch: vi.fn(),
    startClone: vi.fn(),
    startInit: vi.fn(),
    promptBranch: vi.fn(),
    promptCompare: vi.fn(),
    promptColumns: vi.fn(),
  };
}

/** 폴더 탭의 동작 (일괄 흐름 스파이, 루트 `/work/folder`) */
function folderActions(): NonNullable<ActionContext['folder']> {
  return {
    enabled: true,
    root: '/work/folder',
    groupId: null,
    fetch: vi.fn(),
    pull: vi.fn(),
    push: vi.fn(),
    createBranch: vi.fn(),
    checkout: vi.fn(),
    runCommand: vi.fn(),
  };
}

describe('actions', () => {
  it('모든 창 합치기는 다른 작업 창이 있을 때만 팔레트에서 실행한다', () => {
    const mergeAllWindows = vi.fn();
    const action = (context: ActionContext) =>
      buildActions(context).find((a) => a.id === 'app.mergeAllWindows');
    expect(action(ctx())?.enabled).toBe(false);
    const merge = action({ ...ctx(), mergeAllWindows });
    expect(merge).toMatchObject({ title: S.toolbar.mergeAllWindows, enabled: true });
    merge?.run();
    expect(mergeAllWindows).toHaveBeenCalledOnce();
  });

  it('저장소가 없으면 저장소 동작은 꺼지고 앱 동작은 켜진다', () => {
    const list = buildActions(ctx());
    const byId = Object.fromEntries(list.map((a) => [a.id, a]));
    expect(byId['sync.fetch']?.enabled).toBe(false);
    expect(byId['view.search']?.enabled).toBe(false);
    expect(byId['repo.open']?.enabled).toBe(true);
    expect(byId['app.settings']?.enabled).toBe(true);
    expect(new Set(list.map((a) => a.id)).size).toBe(list.length);
  });

  it('저장소가 있으면 동기화·외부 앱 동작이 켜지고 실행된다', () => {
    const c = ctx({ active: 2, session: {} });
    const byId = Object.fromEntries(buildActions(c).map((a) => [a.id, a]));
    expect(byId['sync.push']?.enabled).toBe(true);
    // 검색·필터·이름을 적는 칸에서는 받지 않는다 (편집기 본문·commit 입력에서는 받는다)
    expect(byId['sync.push']?.input).toBe('writing');
    expect(byId['branch.stash']?.enabled).toBe(true);
    byId['sync.fetch']?.run();
    expect(c.session?.fetch).toHaveBeenCalledWith(null, true);
    byId['external.editor']?.run();
    expect(c.app.openExternal).toHaveBeenCalledWith('editor', '/r');
    byId['repo.nextTab']?.run();
    expect(c.app.setActiveSession).toHaveBeenCalledWith(1);
  });

  it('폴더 탭의 동기화 단축키는 툴바와 같은 일괄 흐름을 부르고, 일괄 작업 중이면 꺼진다 (같은 동작 id)', () => {
    const folder = folderActions();
    const c = { ...ctx({ active: 2, tabKind: 'folder' }), folder };
    const byId = Object.fromEntries(buildActions(c).map((a) => [a.id, a]));
    for (const id of ['sync.fetch', 'sync.pull', 'sync.push']) {
      expect(byId[id]?.enabled, id).toBe(true);
    }
    byId['sync.fetch']?.run();
    byId['sync.pull']?.run();
    byId['sync.push']?.run();
    expect(folder.fetch).toHaveBeenCalledTimes(1);
    expect(folder.pull).toHaveBeenCalledTimes(1);
    expect(folder.push).toHaveBeenCalledTimes(1);
    // 일괄 작업 중(또는 저장소 없음)이면 꺼진다
    const busy = Object.fromEntries(
      buildActions({ ...c, folder: { ...folder, enabled: false } }).map((a) => [a.id, a]),
    );
    expect(['sync.fetch', 'sync.pull', 'sync.push'].map((id) => busy[id]?.enabled)).toEqual([
      false,
      false,
      false,
    ]);
    // 폴더 흐름이 없으면 폴더 탭에서 꺼진 채다 (예전처럼)
    const none = Object.fromEntries(
      buildActions(ctx({ active: 2, tabKind: 'folder' })).map((a) => [a.id, a]),
    );
    expect(none['sync.fetch']?.enabled).toBe(false);
  });

  it('"여러 저장소 복제…" 는 흐름이 있으면 켜지고 부르며, 여는 중이면 꺼진다 (기본 키 없음)', () => {
    const startCloneMany = vi.fn();
    const action = buildActions({ ...ctx(), startCloneMany }).find(
      (a) => a.id === 'repo.cloneMany',
    );
    expect(action?.enabled).toBe(true);
    expect(action?.shortcut).toBeUndefined();
    action?.run();
    expect(startCloneMany).toHaveBeenCalledTimes(1);
    expect(buildActions(ctx()).find((a) => a.id === 'repo.cloneMany')?.enabled).toBe(false);
  });

  it('폴더 탭의 "저장소에 git 명령 실행…" 은 일괄 흐름을 부르고 일괄 작업 중·저장소 탭에서는 꺼진다 (기본 키 없음)', () => {
    const folder = folderActions();
    const c = { ...ctx({ active: 2, tabKind: 'folder' }), folder };
    const action = buildActions(c).find((a) => a.id === 'folder.runCommand');
    expect(action?.enabled).toBe(true);
    expect(action?.shortcut).toBeUndefined();
    action?.run();
    expect(folder.runCommand).toHaveBeenCalledTimes(1);
    const busy = buildActions({ ...c, folder: { ...folder, enabled: false } });
    expect(busy.find((a) => a.id === 'folder.runCommand')?.enabled).toBe(false);
    const repoTab = buildActions(ctx({ active: 2, session: {} }));
    expect(repoTab.find((a) => a.id === 'folder.runCommand')?.enabled).toBe(false);
  });

  it('저장소 탭의 동기화는 폴더 흐름이 있어도 그 세션에 대고 돈다', () => {
    const folder = folderActions();
    const c = { ...ctx({ active: 2, session: {} }), folder };
    const byId = Object.fromEntries(buildActions(c).map((a) => [a.id, a]));
    byId['sync.fetch']?.run();
    byId['sync.pull']?.run();
    byId['sync.push']?.run();
    expect(c.session?.fetch).toHaveBeenCalledWith(null, true);
    expect(c.session?.pull).toHaveBeenCalled();
    expect(c.session?.push).toHaveBeenCalled();
    expect(folder.fetch).not.toHaveBeenCalled();
    expect(folder.push).not.toHaveBeenCalled();
  });

  it('폴더 탭의 branch 전환·만들기는 일괄 줄과 같은 흐름이고 일괄 작업 중이면 꺼진다, 외부 앱은 폴더 루트를 연다', () => {
    const folder = folderActions();
    const c = { ...ctx({ active: 2, tabKind: 'folder' }), folder };
    const byId = Object.fromEntries(buildActions(c).map((a) => [a.id, a]));
    const ids = [
      'branch.quickSwitch',
      'branch.create',
      'external.editor',
      'external.terminal',
      'external.reveal',
    ];
    expect(ids.map((id) => byId[id]?.enabled)).toEqual([true, true, true, true, true]);
    byId['branch.quickSwitch']?.run();
    byId['branch.create']?.run();
    expect(folder.checkout).toHaveBeenCalledTimes(1);
    expect(folder.createBranch).toHaveBeenCalledTimes(1);
    // 저장소 탭의 빠른 전환 창·branch 이름 창은 부르지 않는다
    expect(c.openQuickSwitch).not.toHaveBeenCalled();
    expect(c.promptBranch).not.toHaveBeenCalled();
    byId['external.editor']?.run();
    byId['external.terminal']?.run();
    byId['external.reveal']?.run();
    expect(vi.mocked(c.app.openExternal).mock.calls).toEqual([
      ['editor', '/work/folder'],
      ['reveal', '/work/folder'],
    ]);
    expect(vi.mocked(c.app.openInTerminal).mock.calls).toEqual([['/work/folder']]);
    // 파일 탐색기에서 보기는 기본 키가 없다 (팔레트로만)
    expect(byId['external.reveal']?.shortcut).toBeUndefined();
    // 일괄 작업 중이면 branch 동작은 꺼지고, 외부 앱 열기는 그대로 켜져 있다
    const busy = Object.fromEntries(
      buildActions({ ...c, folder: { ...folder, enabled: false } }).map((a) => [a.id, a]),
    );
    expect(ids.map((id) => busy[id]?.enabled)).toEqual([false, false, true, true, true]);
    // 이름은 저장소 탭과 같다 (팔레트에 같은 이름으로 보인다)
    const repo = Object.fromEntries(
      buildActions(ctx({ active: 2, session: {} })).map((a) => [a.id, a]),
    );
    expect(ids.map((id) => byId[id]?.title)).toEqual(ids.map((id) => repo[id]?.title));
    // 폴더 흐름이 없으면 예전처럼 꺼진 채다
    const none = Object.fromEntries(
      buildActions(ctx({ active: 2, tabKind: 'folder' })).map((a) => [a.id, a]),
    );
    expect(ids.map((id) => none[id]?.enabled)).toEqual([false, false, false, false, false]);
  });

  it('저장소 탭의 branch 전환·만들기·외부 앱은 폴더 흐름이 있어도 그 저장소에 대고 돈다', () => {
    const folder = folderActions();
    const c = { ...ctx({ active: 2, session: {} }), folder };
    const byId = Object.fromEntries(buildActions(c).map((a) => [a.id, a]));
    byId['branch.quickSwitch']?.run();
    byId['branch.create']?.run();
    byId['external.terminal']?.run();
    byId['external.reveal']?.run();
    expect(c.openQuickSwitch).toHaveBeenCalledTimes(1);
    expect(c.promptBranch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(c.app.openInTerminal).mock.calls).toEqual([['/r']]);
    expect(vi.mocked(c.app.openExternal).mock.calls).toEqual([['reveal', '/r']]);
    expect(folder.checkout).not.toHaveBeenCalled();
    expect(folder.createBranch).not.toHaveBeenCalled();
    // 저장소 탭은 세션이 바쁘면 branch 동작이 꺼진다 (예전 그대로)
    const busy = Object.fromEntries(
      buildActions({ ...ctx({ active: 2, session: { busy: true } }), folder }).map((a) => [
        a.id,
        a,
      ]),
    );
    expect([busy['branch.quickSwitch']?.enabled, busy['branch.create']?.enabled]).toEqual([
      false,
      false,
    ]);
  });

  it('진행 중 작업이 있으면 병합류·동기화가 꺼진다', () => {
    const byId = Object.fromEntries(
      buildActions(ctx({ active: 2, session: { inOp: true } })).map((a) => [a.id, a]),
    );
    expect(byId['sync.pull']?.enabled).toBe(false);
    expect(byId['view.refresh']?.enabled).toBe(true);
  });
});

/** W2 이전부터 있던 동작 id (팔레트 순서). 사용자 재지정 단축키가 이 id 로 저장돼 있다 (UX-04, WS-20) */
const LEGACY_IDS = [
  'repo.open',
  'repo.clone',
  'repo.init',
  'repo.close',
  'repo.nextTab',
  'repo.prevTab',
  'view.refresh',
  'sync.fetch',
  'sync.pull',
  'sync.push',
  'view.search',
  'view.terminal',
  'view.graphFilter',
  'view.columns',
  'view.compare',
  'view.focusSidebar',
  'view.focusGraph',
  'view.focusDetail',
  'repo.settings',
  'repo.browseRemote',
  'app.accounts',
  'app.profiles',
  'app.sshKeys',
  'app.shortcuts',
  'branch.quickSwitch',
  'branch.create',
  'branch.stash',
  'view.log',
  'external.editor',
  'external.terminal',
  'external.reveal',
  'app.settings',
  'app.themeLight',
  'app.themeDark',
  'app.themeSystem',
  'edit.undo',
  'edit.redo',
  'safety.reflog',
  'safety.fileBackups',
];

describe('아래 도구 창 동작 (WS-03)', () => {
  /** id → 동작 */
  const byId = (c: ActionContext) => Object.fromEntries(buildActions(c).map((a) => [a.id, a]));

  it('기존 동작 id 와 순서는 그대로이고 새 동작은 목록 끝에 붙는다', () => {
    const ids = buildActions(ctx()).map((a) => a.id);
    expect(ids.slice(0, LEGACY_IDS.length)).toEqual(LEGACY_IDS);
    expect(ids.slice(LEGACY_IDS.length, LEGACY_IDS.length + 8)).toEqual([
      'view.dockMaximize',
      'view.dockHide',
      'view.focusEditor',
      'view.toolCommit',
      'view.toolPullRequests',
      'sync.checkRemoteTags',
      'view.tagsDoc',
      'sync.pushAllTags',
    ]);
  });

  it('원격 tag 확인(B5): 기본 키가 없고 원격이 있는 저장소 탭에서 켜진다. 실행 중(busy)이어도 켜진다 (D15)', () => {
    const checkRemoteTags = vi.fn(async () => {});
    expect(byId(ctx())['sync.checkRemoteTags']?.enabled).toBe(false);
    expect(
      byId(ctx({ active: 2, session: { hasRemotes: false, onBranch: false, hasUpstream: false } }))[
        'sync.checkRemoteTags'
      ]?.enabled,
    ).toBe(false);
    const busy = byId(ctx({ active: 2, session: { busy: true, checkRemoteTags } as never }));
    expect(busy['sync.checkRemoteTags']?.enabled).toBe(true);
    expect(busy['sync.checkRemoteTags']?.shortcut).toBeUndefined();
    expect(busy['sync.checkRemoteTags']?.title).toBe(S.actions.checkRemoteTags);
    busy['sync.checkRemoteTags']?.run();
    expect(checkRemoteTags).toHaveBeenCalledWith();
  });

  it('tag 관리(C3a): 기본 키가 없고, 연 쪽이 문서 열기를 준 저장소 탭에서만 켜진다. 실행하면 최대화를 풀고 연다', () => {
    const openTagsDoc = vi.fn();
    expect(byId(ctx({ active: 2, session: {} }))['view.tagsDoc']?.enabled).toBe(false);
    const c = { ...ctx({ active: 2, session: {} }), openTagsDoc };
    const action = byId(c)['view.tagsDoc'];
    expect(action?.enabled).toBe(true);
    expect(action?.shortcut).toBeUndefined();
    expect(action?.title).toBe(S.actions.tagsDoc);
    action?.run();
    expect(c.app.setDockMaximized).toHaveBeenCalledWith(false);
    expect(openTagsDoc).toHaveBeenCalledTimes(1);
  });

  it('모든 tag push…(C4, TG-13): 원격이 있고 문서를 열 수 있는 저장소 탭에서 켜지고, 기본 원격으로 요청해 연다', () => {
    const openTagsDoc = vi.fn();
    const c = { ...ctx({ active: 2, session: {} }), openTagsDoc };
    const action = byId(c)['sync.pushAllTags'];
    expect(action?.enabled).toBe(true);
    expect(action?.shortcut).toBeUndefined();
    action?.run();
    expect(openTagsDoc).toHaveBeenCalledWith({ kind: 'pushAll', remote: null });
    const none = {
      ...ctx({ active: 2, session: { hasRemotes: false, onBranch: false, hasUpstream: false } }),
      openTagsDoc,
    };
    expect(byId(none)['sync.pushAllTags']?.enabled).toBe(false);
  });

  it('Pull Requests 도구 창(W24): 기본 키가 없고, 원격 프로젝트가 있는 저장소 탭에서만 켜진다. 열면 왼쪽 자리에 PR 을 열고 최대화를 푼다', () => {
    // 탭 없음·폴더 탭·원격 프로젝트 없는 저장소 탭에서는 꺼진다
    expect(byId(ctx())['view.toolPullRequests']?.enabled).toBe(false);
    expect(byId(ctx({ active: 2, tabKind: 'folder' }))['view.toolPullRequests']?.enabled).toBe(
      false,
    );
    expect(
      byId(ctx({ active: 2, session: { remoteKind: null } }))['view.toolPullRequests']?.enabled,
    ).toBe(false);
    const r = ctx({
      active: 2,
      session: { remoteKind: 'github' },
      dock: { tool: 'git', maximized: true },
    });
    const repoTab = byId(r)['view.toolPullRequests'];
    expect(repoTab?.shortcut).toBeUndefined();
    expect(repoTab?.enabled).toBe(true);
    expect(repoTab?.title).toBe(S.actions.toolPullRequests(S.pr.title('github')));
    repoTab?.run();
    expect(r.app.setLeftTool).toHaveBeenCalledWith('pullRequests');
    expect(r.app.setDockMaximized).toHaveBeenCalledWith(false);
    // 계정이 없어도 원격 프로젝트가 있으면 켜진다 (도구 창 안에서 계정 연결을 안내한다). GitLab 이면 제목이 Merge Requests
    const gitlab = byId(
      ctx({
        active: 2,
        session: { remoteKind: 'gitlab' },
      }),
    )['view.toolPullRequests'];
    expect(gitlab?.enabled).toBe(true);
    expect(gitlab?.title).toBe(S.actions.toolPullRequests('병합 요청'));
    // 사용자 재지정 키가 적용된다 (WS-20)
    expect(
      byId(
        ctx({
          active: 2,
          session: { remoteKind: 'github' },
          overrides: { 'view.toolPullRequests': 'f8' },
        }),
      )['view.toolPullRequests']?.shortcut,
    ).toBe('f8');
  });

  it('⌘0 은 Commit 도구 창을 왼쪽 자리에 열고 최대화를 푼다. 폴더 탭(W14)·저장소 탭(W21)에서 켜지고 탭이 없으면 꺼진다', () => {
    expect(byId(ctx())['view.toolCommit']?.enabled).toBe(false);
    const r = ctx({ active: 2, session: {}, dock: { tool: 'git', maximized: true } });
    const repoTab = byId(r);
    expect(repoTab['view.toolCommit']?.shortcut).toBe(isMac() ? 'mod+0' : 'alt+0');
    expect(repoTab['view.toolCommit']?.enabled).toBe(true);
    repoTab['view.toolCommit']?.run();
    expect(r.app.setLeftTool).toHaveBeenCalledWith('commit');
    expect(r.app.setDockMaximized).toHaveBeenCalledWith(false);
    const c = ctx({ active: 2, tabKind: 'folder', dock: { tool: 'git', maximized: true } });
    const folder = byId(c);
    expect(folder['view.toolCommit']?.enabled).toBe(true);
    folder['view.toolCommit']?.run();
    expect(c.app.setLeftTool).toHaveBeenCalledWith('commit');
    expect(c.app.setDockMaximized).toHaveBeenCalledWith(false);
  });

  it('⌘J·⌥F12 는 기본 키가 그대로이고, 숨겨진 도구 창을 열 때 그 도구 창을 보인다', () => {
    const c = ctx();
    const actions = byId(c);
    expect(actions['view.log']?.shortcut).toBe('mod+j');
    expect(actions['view.terminal']?.shortcut).toBe('alt+f12');
    actions['view.log']?.run();
    expect(c.app.toggleDock).toHaveBeenLastCalledWith('git', 'console');
    actions['view.terminal']?.run();
    expect(c.app.toggleDock).toHaveBeenLastCalledWith('terminal');
    // 숨겨져 있어도 켜져 있다 (여는 동작이기도 하므로). 둘 다 터미널 밖의 셸 키가 아니다
    expect(actions['view.log']?.enabled).toBe(true);
    expect(actions['view.terminal']?.enabled).toBe(true);
  });

  it("최대화는 도구 창이 보일 때만, ⇧Esc 는 숨길 활성 도구 창이 있을 때만 켜지고 기본 단축키는 ⌘⇧' 와 ⇧Esc 다", () => {
    const hidden = byId(ctx({ lastToolSlot: 'dock' }));
    expect(hidden['view.dockMaximize']?.shortcut).toBe("mod+shift+'");
    expect(hidden['view.dockHide']?.shortcut).toBe('shift+escape');
    expect(hidden['view.dockMaximize']?.enabled).toBe(false);
    expect(hidden['view.dockHide']?.enabled).toBe(false);

    const c = ctx({ dock: { tool: 'terminal' }, lastToolSlot: 'dock' });
    const shown = byId(c);
    expect(shown['view.dockMaximize']?.enabled).toBe(true);
    expect(shown['view.dockHide']?.enabled).toBe(true);
    shown['view.dockMaximize']?.run();
    expect(c.app.toggleDockMaximized).toHaveBeenCalledTimes(1);
    shown['view.dockHide']?.run();
    expect(c.app.hideDock).toHaveBeenCalledTimes(1);
    // 보여도 활성 도구 창 기록이 없고 포커스가 도구 창 밖이면 숨길 것이 없다 (IntelliJ 엄격)
    expect(byId(ctx({ dock: { tool: 'terminal' } }))['view.dockHide']?.enabled).toBe(false);
  });

  it('저장소 탭도 폴더 탭과 같다 (W21): 위쪽 영역(⌘1·⌘2)은 최대화를 풀고, 아래 도구 창 안의 로그·상세(⌘9·상세 칸 이동)는 로그 탭을 보일 뿐 최대화를 건드리지 않는다', () => {
    const c = ctx({
      active: 2,
      session: {},
      dock: { tool: 'git', maximized: true, gitTab: 'log' },
    });
    const actions = byId(c);
    for (const id of ['view.focusSidebar', 'view.focusEditor']) {
      actions[id]?.run();
      expect(c.app.setDockMaximized).toHaveBeenLastCalledWith(false);
    }
    expect(c.app.setDockMaximized).toHaveBeenCalledTimes(2);
    // ⌘1 은 Project 도구 창을 연다 (옛 사이드바가 아니라)
    expect(c.app.setLeftTool).toHaveBeenCalledWith('project');
    for (const id of ['view.focusDetail', 'view.focusGraph']) {
      actions[id]?.run();
    }
    expect(c.app.setDockMaximized).toHaveBeenCalledTimes(2);
    // 로그 탭이 이미 보이므로 도구 창을 건드리지 않는다
    expect(c.app.toggleDock).not.toHaveBeenCalled();
    expect(c.app.hideDock).not.toHaveBeenCalled();
  });

  it('최대화·숨기기는 화면에 그리는 상태를 따른다: 로그 탭은 저장소 탭에서도 보이고(W21), 탭이 없을 때(홈)만 가려진다', () => {
    const log = { tool: 'git', gitTab: 'log' } as const;
    const last = { lastToolSlot: 'dock' } as const;
    const repo = byId(ctx({ active: 2, session: {}, dock: log, ...last }));
    expect(repo['view.dockMaximize']?.enabled).toBe(true);
    expect(repo['view.dockHide']?.enabled).toBe(true);
    const folder = byId(ctx({ active: 2, tabKind: 'folder', dock: log, ...last }));
    expect(folder['view.dockMaximize']?.enabled).toBe(true);
    expect(folder['view.dockHide']?.enabled).toBe(true);
    const home = byId(ctx({ dock: log, ...last }));
    expect(home['view.dockMaximize']?.enabled).toBe(false);
    expect(home['view.dockHide']?.enabled).toBe(false);
  });

  it('새 동작도 사용자 재지정을 따른다', () => {
    const actions = byId(ctx({ overrides: { 'view.dockHide': 'f9', 'view.dockMaximize': null } }));
    expect(actions['view.dockHide']?.shortcut).toBe('f9');
    expect(actions['view.dockMaximize']?.shortcut).toBeUndefined();
  });
});

describe('영역 포커스 동작 (5.7절)', () => {
  /** id → 동작 */
  const byId = (c: ActionContext) => Object.fromEntries(buildActions(c).map((a) => [a.id, a]));

  /** `data-panel` 영역들을 문서에 만든다. 뒤에 `*` 를 붙이면 안에 포커스 가능한 요소를 둔다 */
  function panels(...names: string[]): void {
    document.body.innerHTML = names
      .map((n) => {
        const name = n.replace('*', '');
        const inner = n.endsWith('*') ? `<div tabindex="0" data-inner="${name}"></div>` : '';
        return `<div tabindex="-1" data-panel="${name}">${inner}</div>`;
      })
      .join('');
  }

  /** 지금 포커스가 있는 곳: 영역 이름, 안쪽 요소면 `이름>inner` */
  function focused(): string | null {
    const el = document.activeElement;
    return el?.getAttribute('data-panel') ?? (el ? `${el.getAttribute('data-inner')}>inner` : null);
  }

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it.each([true, false])(
    '기본 키 (mac=%s): ⌘1/Alt+1 Project, ⌘2/Alt+2 에디터, ⌘9/Alt+9 로그, 상세 칸은 키 없음 (id 는 그대로)',
    (mac) => {
      onOs(mac);
      const actions = byId(ctx());
      expect(actions['view.focusSidebar']?.shortcut).toBe(mac ? 'mod+1' : 'alt+1');
      expect(actions['view.focusEditor']?.shortcut).toBe(mac ? 'mod+2' : 'alt+2');
      expect(actions['view.focusDetail']?.shortcut).toBeUndefined();
      expect(actions['view.focusGraph']?.shortcut).toBe(mac ? 'mod+9' : 'alt+9');
      expect(actions['view.toolCommit']?.shortcut).toBe(mac ? 'mod+0' : 'alt+0');
      // 같은 기본 키를 쓰는 동작이 둘이면 뒤의 것이 죽는다 (두 OS 모두 없어야 한다)
      const configured = buildActions(ctx());
      for (const [index, action] of configured.entries()) {
        expect(
          configured.slice(index + 1).filter((other) => shortcutsConflict(action, other)),
          action.id,
        ).toEqual([]);
      }
    },
  );

  it('사용자가 재지정한 키는 기본 키가 바뀌어도 그대로 적용된다', () => {
    const actions = byId(
      ctx({ overrides: { 'view.focusGraph': 'mod+2', 'view.focusEditor': null } }),
    );
    expect(actions['view.focusGraph']?.shortcut).toBe('mod+2');
    expect(actions['view.focusEditor']?.shortcut).toBeUndefined();
  });

  it.each<[string, Parameters<typeof ctx>[0], Record<string, boolean>]>([
    [
      '탭이 없으면 모두 꺼진다',
      {},
      { focusSidebar: false, focusEditor: false, focusGraph: false, focusDetail: false },
    ],
    [
      '저장소 탭에서는 모두 켜진다',
      { active: 2, session: {} },
      { focusSidebar: true, focusEditor: true, focusGraph: true, focusDetail: true },
    ],
    [
      '폴더 탭에서도 모두 켜진다 (상세는 Git 도구 창 로그 탭의 오른쪽 칸, W8)',
      { active: 2, tabKind: 'folder' },
      { focusSidebar: true, focusEditor: true, focusGraph: true, focusDetail: true },
    ],
  ])('%s', (_name, partial, expected) => {
    const actions = byId(ctx(partial));
    for (const [name, enabled] of Object.entries(expected)) {
      expect(actions[`view.${name}`]?.enabled, name).toBe(enabled);
    }
  });

  it('focusPanel 은 그 이름의 영역으로 가고, 안에 포커스 가능한 것이 있으면 그것부터 준다', () => {
    panels('project*', 'editor', 'git-log*', 'sidebar', 'center');
    focusPanel('editor');
    expect(focused()).toBe('editor');
    focusPanel('project');
    expect(focused()).toBe('project>inner');
    focusPanel('git-log');
    expect(focused()).toBe('git-log>inner');
  });

  it.each<[Parameters<typeof focusPanel>[0], string]>([
    ['project', 'sidebar'],
    ['editor', 'center'],
    ['git-log', 'center'],
    ['git-detail', 'detail'],
  ])('옛 3단 배치의 영역(%s → %s)으로 가는 폴백은 없다 (W21 에서 걷었다)', (name) => {
    panels('sidebar*', 'center*', 'detail*');
    focusPanel(name);
    expect(document.activeElement).toBe(document.body);
  });

  it('대응하는 영역이 어디에도 없으면 포커스를 옮기지 않는다', () => {
    panels('project', 'editor');
    focusPanel('editor');
    focusPanel('git-detail');
    expect(focused()).toBe('editor');
  });

  it('폴더 탭의 ⌘1 은 Project 도구 창을 열고, 화면이 바뀐 뒤 포커스를 준다', () => {
    vi.useFakeTimers();
    panels('project*', 'editor');
    const c = ctx({ active: 2, tabKind: 'folder', dock: { tool: 'git', maximized: true } });
    byId(c)['view.focusSidebar']?.run();
    expect(c.app.setLeftTool).toHaveBeenCalledWith('project');
    expect(c.app.setDockMaximized).toHaveBeenCalledWith(false);
    // 접혀 있던 영역이 펴진 다음이어야 하므로 바로 주지 않는다
    expect(focused()).not.toBe('project>inner');
    vi.runAllTimers();
    expect(focused()).toBe('project>inner');
  });

  it('폴더 탭의 ⌘2 는 최대화를 풀고 에디터 공간에 포커스를 준다', () => {
    vi.useFakeTimers();
    panels('project*', 'editor');
    const c = ctx({ active: 2, tabKind: 'folder', dock: { tool: 'git', maximized: true } });
    byId(c)['view.focusEditor']?.run();
    expect(c.app.setDockMaximized).toHaveBeenCalledWith(false);
    vi.runAllTimers();
    expect(focused()).toBe('editor');
  });

  it.each<[string, Partial<DockState>, boolean]>([
    ['숨겨져 있으면 로그를 연다', { tool: null, gitTab: 'log' }, true],
    ['콘솔 탭이면 로그 탭으로 바꾼다', { tool: 'git', gitTab: 'console' }, true],
    ['터미널이 보이면 로그로 바꾼다', { tool: 'terminal', gitTab: 'log' }, true],
    ['로그가 이미 보이면 그대로 둔다', { tool: 'git', gitTab: 'log' }, false],
  ])('폴더 탭의 ⌘9: %s', (_name, dock, opens) => {
    vi.useFakeTimers();
    panels('editor', 'git-log*');
    const c = ctx({ active: 2, tabKind: 'folder', dock });
    byId(c)['view.focusGraph']?.run();
    if (opens) {
      expect(c.app.toggleDock).toHaveBeenCalledWith('git', 'log');
    } else {
      expect(c.app.toggleDock).not.toHaveBeenCalled();
    }
    // 로그를 보려는 것이므로 최대화는 건드리지 않는다
    expect(c.app.setDockMaximized).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(focused()).toBe('git-log>inner');
  });

  it.each<[string, Partial<DockState>, boolean]>([
    ['숨겨져 있으면 로그 탭을 연다', { tool: null, gitTab: 'log' }, true],
    ['콘솔 탭이면 로그 탭으로 바꾼다', { tool: 'git', gitTab: 'console' }, true],
    ['로그 탭이 이미 보이면 그대로 둔다', { tool: 'git', gitTab: 'log' }, false],
  ])(
    '폴더 탭의 상세 칸 이동(기본 키 없음): %s. 상세 칸(변경 파일 트리)에 포커스를 준다',
    (_name, dock, opens) => {
      vi.useFakeTimers();
      panels('editor', 'git-log*', 'git-detail*');
      const c = ctx({ active: 2, tabKind: 'folder', dock });
      byId(c)['view.focusDetail']?.run();
      if (opens) {
        expect(c.app.toggleDock).toHaveBeenCalledWith('git', 'log');
      } else {
        expect(c.app.toggleDock).not.toHaveBeenCalled();
      }
      // 상세는 아래 도구 창 안에 있으므로 최대화를 풀지 않는다
      expect(c.app.setDockMaximized).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(focused()).toBe('git-detail>inner');
    },
  );

  it('저장소 탭의 ⌘1·⌘0·⌘2·⌘9·상세 칸 이동은 폴더 탭과 같은 영역(Project·Commit·에디터·로그·상세)으로 간다 (W21)', () => {
    vi.useFakeTimers();
    panels('project*', 'commit*', 'editor', 'git-log*', 'git-detail*');
    const c = ctx({ active: 2, session: {}, dock: { tool: null, gitTab: 'log' } });
    const actions = byId(c);
    const steps: [string, string][] = [
      ['view.focusSidebar', 'project>inner'],
      ['view.toolCommit', 'commit>inner'],
      ['view.focusEditor', 'editor'],
      ['view.focusGraph', 'git-log>inner'],
      ['view.focusDetail', 'git-detail>inner'],
    ];
    for (const [id, target] of steps) {
      actions[id]?.run();
      vi.runAllTimers();
      expect(focused(), id).toBe(target);
    }
    expect(c.app.setLeftTool).toHaveBeenNthCalledWith(1, 'project');
    expect(c.app.setLeftTool).toHaveBeenNthCalledWith(2, 'commit');
    // 로그·상세는 숨겨진 Git 도구 창의 로그 탭을 연다
    expect(c.app.toggleDock).toHaveBeenCalledWith('git', 'log');
  });

  it('팔레트의 Pull Requests 도구 창은 그 영역(`pull-requests`)의 목록에 포커스를 준다 (W24 — 기본 키는 없다)', () => {
    vi.useFakeTimers();
    panels('project*', 'pull-requests*', 'editor');
    const c = ctx({
      active: 2,
      session: { remoteKind: 'github' },
    });
    byId(c)['view.toolPullRequests']?.run();
    vi.runAllTimers();
    expect(focused()).toBe('pull-requests>inner');
    expect(c.app.setLeftTool).toHaveBeenCalledWith('pullRequests');
  });

  it('저장소 탭의 ⌘W 도 에디터에 포커스가 있으면 에디터 탭만 닫고, 밖이면 아무것도 닫지 않는다 (결정 7번, W21)', () => {
    panels('editor*', 'git-log*');
    const closeEditorDoc = vi.fn(() => true);
    const c = { ...ctx({ active: 2, session: {} }), closeEditorDoc };
    const close = byId(c)['repo.close'];
    focusPanel('editor');
    close?.run();
    expect(closeEditorDoc).toHaveBeenCalledTimes(1);
    // 폴더·저장소 탭은 이 키로 닫지 않는다 — 동작이 탭을 닫을 길(closeTabByKey)을 아예 받지 않는다
    focusPanel('git-log');
    close?.run();
    expect(closeEditorDoc).toHaveBeenCalledTimes(1);
    expect(close?.enabled).toBe(true);
    expect('closeTabByKey' in c.app).toBe(false);
  });

  it('터미널(탭 줄 포함)에 포커스가 있으면 ⌘W 는 활성 터미널 탭만 닫고, 마지막 터미널이면 포커스를 편집기로 돌린다', () => {
    vi.useFakeTimers();
    panels('editor*');
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div data-terminal><button type="button">tab</button><textarea></textarea></div>',
    );
    const closeEditorDoc = vi.fn(() => true);
    const c = { ...ctx({ active: 2, session: {} }), closeEditorDoc };
    const closeTerminal = vi.mocked(c.app.closeActiveTerminal);
    closeTerminal.mockReturnValueOnce(true).mockReturnValueOnce(false);
    const close = byId(c)['repo.close'];
    const shell = document.querySelector('textarea') as HTMLElement;
    shell.focus();
    close?.run();
    vi.runAllTimers();
    // 남은 터미널이 있으면 포커스는 새 활성 터미널이 가져간다 (여기서는 옮기지 않는다)
    expect(closeTerminal).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(shell);
    (document.querySelector('[data-terminal] button') as HTMLElement).focus();
    close?.run();
    vi.runAllTimers();
    expect(closeTerminal).toHaveBeenCalledTimes(2);
    expect(focused()).toBe('editor>inner');
    expect(closeEditorDoc).not.toHaveBeenCalled();
  });

  it('저장소 탭의 새 영역 동작도 사용자 재지정을 따른다 (WS-20)', () => {
    const actions = byId(
      ctx({
        active: 2,
        session: {},
        overrides: { 'view.toolCommit': 'f7', 'view.focusGraph': null },
      }),
    );
    expect(actions['view.toolCommit']?.shortcut).toBe('f7');
    expect(actions['view.toolCommit']?.enabled).toBe(true);
    expect(actions['view.focusGraph']?.shortcut).toBeUndefined();
  });
});

describe('matchShortcut', () => {
  const ev = (
    key: string,
    mods: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {},
  ) => ({
    key,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...mods,
  });

  it('mod 는 플랫폼 주 수정키이고 나머지 수정키는 정확히 일치해야 한다', () => {
    const mac = /Mac/.test(navigator.platform ?? '');
    const mod = mac ? { metaKey: true } : { ctrlKey: true };
    expect(matchShortcut(ev('p', { ...mod, shiftKey: true }), 'mod+shift+p')).toBe(true);
    expect(matchShortcut(ev('P', { ...mod, shiftKey: true }), 'mod+shift+p')).toBe(true);
    expect(matchShortcut(ev('p', mod), 'mod+shift+p')).toBe(false);
    expect(matchShortcut(ev('p', { ...mod, shiftKey: true, altKey: true }), 'mod+shift+p')).toBe(
      false,
    );
    expect(matchShortcut(ev('F8'), 'f8')).toBe(true);
    expect(matchShortcut(ev('F8', mod), 'f8')).toBe(false);
  });

  it("⌘⇧' 는 웹뷰가 키를 ' 로 주든 \" 로 주든 맞는다", () => {
    const mac = /Mac/.test(navigator.platform ?? '');
    const mod = mac ? { metaKey: true } : { ctrlKey: true };
    expect(matchShortcut(ev("'", { ...mod, shiftKey: true }), "mod+shift+'")).toBe(true);
    expect(matchShortcut(ev('"', { ...mod, shiftKey: true }), "mod+shift+'")).toBe(true);
    // Shift 없이는 맞지 않고, Shift 글자는 Shift 가 든 표기에만 쓴다
    expect(matchShortcut(ev("'", mod), "mod+shift+'")).toBe(false);
    expect(matchShortcut(ev('"', { ...mod, shiftKey: true }), "mod+'")).toBe(false);
    // 이미 쓰던 조합의 판정은 그대로다
    expect(matchShortcut(ev(']', { ...mod, shiftKey: true }), 'mod+shift+]')).toBe(true);
  });

  it('⇧Esc 는 Shift 만 눌렀을 때 맞는다', () => {
    expect(matchShortcut(ev('Escape', { shiftKey: true }), 'shift+escape')).toBe(true);
    expect(matchShortcut(ev('Escape'), 'shift+escape')).toBe(false);
    expect(matchShortcut(ev('Escape', { shiftKey: true, altKey: true }), 'shift+escape')).toBe(
      false,
    );
  });

  it.each([true, false])('새 단축키도 화면 표기로 바뀐다, Esc 는 짧게 (mac=%s, AC-8)', (mac) => {
    onOs(mac);
    expect(formatShortcut("mod+shift+'")).toBe(mac ? "⌘⇧'" : "Ctrl+Shift+'");
    expect(formatShortcut('shift+escape')).toBe(mac ? '⇧Esc' : 'Shift+Esc');
    expect(formatShortcut('alt+2')).toBe(mac ? '⌥2' : 'Alt+2');
  });
});

describe('⌘F·⌘⇧G 의 탭 종류별 뜻 (5.7절, W17)', () => {
  /** id → 동작 */
  const byId = (c: ActionContext) => Object.fromEntries(buildActions(c).map((a) => [a.id, a]));

  /** 로그 영역 안의 필터 바 (텍스트 칸·첫 드롭다운) */
  function filterBar(text = ''): HTMLInputElement {
    document.body.innerHTML = `<div tabindex="-1" data-panel="git-log">
      <div data-filter-bar>
        <input data-filter-text value="${text}" />
        <button type="button" data-filter-first>저장소</button>
        <button type="button">branch</button>
      </div>
      <div tabindex="0" data-inner="git-log"></div>
    </div>`;
    return document.querySelector('[data-filter-text]') as HTMLInputElement;
  }

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('동작 id·기본 키는 그대로다', () => {
    const actions = byId(ctx());
    expect(actions['view.search']?.shortcut).toBe('mod+f');
    expect(actions['view.graphFilter']?.shortcut).toBeUndefined();
  });

  it.each<[string, Partial<DockState>, boolean]>([
    ['로그가 숨겨져 있으면 연다', { tool: null, gitTab: 'log' }, true],
    ['콘솔 탭이면 로그 탭으로', { tool: 'git', gitTab: 'console' }, true],
    ['로그가 보이면 그대로', { tool: 'git', gitTab: 'log' }, false],
  ])(
    '폴더 탭의 ⌘F: %s. 화면이 바뀐 뒤 필터 텍스트 칸에 포커스하고 글자를 전체 선택한다',
    (_n, dock, opens) => {
      vi.useFakeTimers();
      const input = filterBar('fix:');
      const c = ctx({ active: 2, tabKind: 'folder', dock });
      const actions = byId(c);
      expect(actions['view.search']?.enabled).toBe(true);
      actions['view.search']?.run();
      if (opens) {
        expect(c.app.toggleDock).toHaveBeenCalledWith('git', 'log');
      } else {
        expect(c.app.toggleDock).not.toHaveBeenCalled();
      }
      expect(document.activeElement).not.toBe(input);
      vi.runAllTimers();
      expect(document.activeElement).toBe(input);
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);
    },
  );

  it('폴더 탭의 ⌘⇧G 는 로그 탭을 열고 필터 바의 첫 드롭다운에 포커스한다', () => {
    vi.useFakeTimers();
    filterBar();
    const c = ctx({ active: 2, tabKind: 'folder', dock: { tool: null, gitTab: 'log' } });
    const actions = byId(c);
    expect(actions['view.graphFilter']?.enabled).toBe(true);
    actions['view.graphFilter']?.run();
    expect(c.app.toggleDock).toHaveBeenCalledWith('git', 'log');
    vi.runAllTimers();
    expect(document.activeElement?.hasAttribute('data-filter-first')).toBe(true);
  });

  it('저장소 탭: ⌘F = 그래프 찾기 줄, ⌘⇧G = 필터 바의 텍스트 칸(전체 선택). 찾기 줄·필터 바가 든 로그 탭이 안 보이면 먼저 연다 (W21·W26)', () => {
    vi.useFakeTimers();
    const input = filterBar('fix:');
    // 로그 탭이 보일 때: 도구 창을 건드리지 않고 찾기 줄을 열고, ⌘⇧G 는 필터 바 텍스트 칸으로 (옛 필터 바 열기/닫기는 없다)
    const shown = ctx({
      active: 2,
      session: {},
      dock: { tool: 'git', gitTab: 'log' },
    });
    const a = byId(shown);
    a['view.search']?.run();
    expect(shown.session?.setSearchOpen).toHaveBeenCalledWith(true);
    a['view.graphFilter']?.run();
    vi.runAllTimers();
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);
    expect(shown.app.toggleDock).not.toHaveBeenCalled();
    // 콘솔 탭일 때: 로그 탭을 열고 찾기 줄을 연다 / 로그 탭을 열고 필터 바 텍스트 칸으로
    input.blur();
    const hidden = ctx({
      active: 2,
      session: {},
      dock: { tool: 'git', gitTab: 'console' },
    });
    const b = byId(hidden);
    b['view.search']?.run();
    expect(hidden.app.toggleDock).toHaveBeenLastCalledWith('git', 'log');
    expect(hidden.session?.setSearchOpen).toHaveBeenCalledWith(true);
    b['view.graphFilter']?.run();
    expect(hidden.app.toggleDock).toHaveBeenCalledTimes(2);
    vi.runAllTimers();
    expect(document.activeElement).toBe(input);
  });

  it('탭이 없으면 둘 다 꺼진다', () => {
    const actions = byId(ctx());
    expect(actions['view.search']?.enabled).toBe(false);
    expect(actions['view.graphFilter']?.enabled).toBe(false);
  });
});

/**
 * 이번 정리 전의 기본 키 (OS별, 지금 화면에서 실제로 쓰던 값). 사용자 재지정이 이 id 로 저장돼 있어 id 는 바뀌면 안 되고,
 * 값은 `CHANGED` 에 적은 것만 바뀐다 (WS-20, R7)
 */
function beforeKeys(mac: boolean): Record<string, string> {
  return {
    'app.palette': 'mod+shift+a',
    'commit.prepare': 'mod+k',
    'commit.execute': 'mod+enter',
    'log.reword': 'f2',
    'log.copyHash': 'mod+c',
    'log.searchNext': mac ? 'mod+g' : 'f3',
    'log.searchPrevious': mac ? 'mod+shift+g' : 'shift+f3',
    'file.showDiff': 'mod+d',
    'diff.nextHunk': 'f7',
    'diff.previousHunk': 'shift+f7',
    'repo.open': 'mod+o',
    'repo.close': 'mod+w',
    'repo.nextTab': 'mod+shift+]',
    'repo.prevTab': 'mod+shift+[',
    'view.refresh': 'mod+r',
    'sync.fetch': 'mod+shift+f',
    'sync.pull': 'mod+t',
    'sync.push': 'mod+shift+k',
    'view.search': 'mod+f',
    'view.terminal': 'alt+f12',
    'view.focusSidebar': mac ? 'mod+1' : 'alt+1',
    'view.focusGraph': mac ? 'mod+9' : 'alt+9',
    'view.focusDetail': 'mod+3',
    'branch.quickSwitch': 'mod+b',
    'branch.stash': 'mod+shift+s',
    'view.log': 'mod+j',
    'external.editor': 'mod+shift+e',
    'external.terminal': 'mod+shift+t',
    'app.settings': mac ? 'mod+,' : 'ctrl+alt+s',
    'edit.undo': 'mod+z',
    'edit.redo': 'mod+shift+z',
    'view.dockMaximize': "mod+shift+'",
    'view.dockHide': 'shift+escape',
    'view.focusEditor': 'mod+2',
    'view.toolCommit': mac ? 'mod+0' : 'alt+0',
    'workspace.quickOpen': 'mod+p',
    'workspace.recentFiles': 'mod+e',
    'workspace.searchContent': 'mod+alt+f',
    'editor.format': 'mod+alt+l',
    'editor.zoomIn': 'mod+=',
    'editor.zoomOut': 'mod+-',
    'project.newFile': 'mod+n',
    'project.newFolder': 'mod+shift+n',
    'project.rename': 'f2',
    'project.copy': 'mod+c',
    'project.cut': 'mod+x',
    'project.paste': 'mod+v',
    'project.trash': mac ? 'mod+backspace' : 'delete',
  };
}

/**
 * 바꾸기로 한 기본 키 (undefined = 해제): ⌘3 해제(D3), Windows·Linux 편집기 키 Alt+2(D6), ⌘⇧F 는 fetch 가 아니라 파일에서
 * 찾기(D10 을 뒤집음 — 자동 fetch 가 있다), 변경 되돌리기 ⌥⌘Z(IntelliJ Rollback), 파일 이력 탭의 번호 키(1·2·3·0)
 */
function changedKeys(mac: boolean): Record<string, string | undefined> {
  return {
    'view.focusDetail': undefined,
    'sync.fetch': undefined,
    'workspace.searchContent': 'mod+shift+f',
    'file.discard': 'mod+alt+z',
    // 파일 이력 탭의 번호 키 (그 탭 안에서만 받는다)
    'history.viewChanges': '1',
    'history.viewBlame': '2',
    'history.viewContent': '3',
    'history.pinnedFile': '0',
    // 줄별 이력 보기의 시간 이동
    'history.blameBack': 'alt+arrowleft',
    'history.blameForward': 'alt+arrowright',
    'history.blameBefore': ',',
    ...(mac ? {} : { 'view.focusEditor': 'alt+2' }),
  };
}

/** 기본 키가 있는 동작만 id → 키 */
function keysOf(list: readonly { id: string; shortcut?: string }[]): Record<string, string> {
  return Object.fromEntries(
    list.filter((a) => a.shortcut !== undefined).map((a) => [a.id, a.shortcut as string]),
  );
}

describe('팔레트·단축키 대화상자의 제목 정리 (W27) — 동작 id·순서는 그대로', () => {
  it('W20~W26 으로 뜻이 바뀐 동작의 제목이 지금 동작을 말한다', () => {
    const titles = Object.fromEntries(
      buildActions(ctx({ active: 2, session: {} })).map((a) => [a.id, a.title]),
    );
    expect({
      graphFilter: titles['view.graphFilter'],
      focusSidebar: titles['view.focusSidebar'],
      focusGraph: titles['view.focusGraph'],
      focusDetail: titles['view.focusDetail'],
      log: titles['view.log'],
    }).toEqual({
      graphFilter: '포커스: 로그 필터',
      focusSidebar: '프로젝트 도구 창',
      focusGraph: 'Git 도구 창',
      focusDetail: '포커스: Git 로그 상세',
      log: 'Git 콘솔 열기/닫기',
    });
    // 그대로 둔 제목: 뜻이 바뀌지 않았다 (⌘F 찾기·⌘0·⌘2·Pull Requests 도구 창)
    expect(titles['view.search']).toBe(S.actions.search);
    expect(titles['view.toolCommit']).toBe('커밋 도구 창');
    expect(titles['view.focusEditor']).toBe('포커스: 편집기');
    // ⇧Esc 는 왼쪽·아래를 가리지 않는다
    expect(titles['view.dockHide']).toBe('활성 도구 창 숨기기');
  });

  it('동작 id·순서가 그대로다 (재지정은 id 로 저장된다)', () => {
    const list = buildActions(ctx({ active: 2, session: {} }));
    expect(list.map((a) => a.id).slice(0, LEGACY_IDS.length)).toEqual(LEGACY_IDS);
  });
});

describe('기본 키의 출처는 전수 표 하나다 (R1·R7, AC-3·AC-6)', () => {
  it.each([true, false])('두 OS 기본 키 표는 바꾸기로 한 항목만 다르다 (mac=%s)', (mac) => {
    onOs(mac);
    const keys = keysOf(buildActions(ctx({ active: 2, session: {} })));
    const expected: Record<string, string> = { ...beforeKeys(mac) };
    for (const [id, key] of Object.entries(changedKeys(mac))) {
      if (key === undefined) delete expected[id];
      else expected[id] = key;
    }
    expect(keys).toEqual(expected);
    // 달라진 id 는 바꾸기로 한 것뿐이다
    const before = beforeKeys(mac);
    const differs = [...new Set([...Object.keys(before), ...Object.keys(keys)])]
      .filter((id) => before[id] !== keys[id])
      .sort();
    expect(differs).toEqual(Object.keys(changedKeys(mac)).sort());
  });

  it('변경 되돌리기는 어디서든 되므로 다른 영역의 같은 키와 충돌로 본다', () => {
    const list = buildActions(ctx({ active: 2, session: {} }));
    const discard = list.find((a) => a.id === 'file.discard') as Action;
    expect(discard.scope).toBe('global');
    for (const id of ['project.rename', 'log.reword', 'diff.nextHunk', 'editor.format']) {
      const other = list.find((a) => a.id === id) as Action;
      expect(shortcutsConflict(discard, { ...other, shortcut: discard.shortcut }), id).toBe(true);
    }
  });

  it('레지스트리의 id 집합과 전수 표의 id 집합이 같다', () => {
    const ids = buildActions(ctx({ active: 2, session: {} })).map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual(Object.keys(DEFAULT_KEYMAP).sort());
  });

  it.each([true, false])(
    '상세 칸 이동은 두 OS 모두 기본 키가 없고 팔레트에는 있으며, 재지정한 키는 유지된다 (mac=%s, AC-3)',
    (mac) => {
      onOs(mac);
      const list = buildActions(ctx({ active: 2, session: {} }));
      const detail = list.find((a) => a.id === 'view.focusDetail');
      expect(detail?.shortcut).toBeUndefined();
      expect(detail?.defaultShortcut).toBeUndefined();
      expect(detail?.enabled).toBe(true);
      expect(detail?.title).toBe(S.actions.focusDetail);
      // 재지정은 id 로 저장돼 있으므로 기본 키를 없애도 그대로 쓴다
      const custom = buildActions(
        ctx({ active: 2, session: {}, overrides: { 'view.focusDetail': 'mod+3' } }),
      ).find((a) => a.id === 'view.focusDetail');
      expect(custom?.shortcut).toBe('mod+3');
      expect(custom?.customized).toBe(true);
    },
  );

  it("출처는 표의 값이다: 키가 없으면 출처가 없고, F2 이름 바꾸기는 mGit, ⇧Esc·⌘⇧' 는 IntelliJ", () => {
    const byId = Object.fromEntries(buildActions(ctx()).map((a) => [a.id, a]));
    expect(byId['project.rename']?.origin).toBe('mgit');
    expect(byId['view.dockHide']?.origin).toBe('intellij');
    expect(byId['view.dockMaximize']?.origin).toBe('intellij');
    expect(byId['view.focusSidebar']?.origin).toBe('intellij');
    expect(byId['view.focusEditor']?.origin).toBe('mgit');
    for (const id of ['view.focusDetail', 'view.graphFilter', 'branch.create', 'repo.clone']) {
      expect(byId[id]?.origin, id).toBeUndefined();
      expect(defaultOrigin(id), id).toBeUndefined();
    }
  });

  it.each([true, false])(
    '화면 훅(툴팁·메뉴)과 동작 목록이 모든 id 에서 같은 키를 낸다 (mac=%s)',
    (mac) => {
      onOs(mac);
      const overrides = { 'view.refresh': 'f5', 'view.focusEditor': null, 'log.reword': 'f6' };
      useAppStore.setState({ shortcutOverrides: overrides });
      try {
        const list = buildActions(ctx({ active: 2, session: {}, overrides }));
        const { result } = renderHook(() => list.map((a) => useCommandShortcut(a.id)));
        expect(result.current).toEqual(list.map((a) => a.shortcut));
      } finally {
        useAppStore.setState({ shortcutOverrides: {} });
      }
    },
  );

  it('동작 정의(actions.ts)에는 키 문자열을 두지 않는다', () => {
    // jsdom 의 URL 은 node 의 파일 경로 변환이 알아보지 못하므로 문자열 경로로 잇는다
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, '..', 'actions.ts'), 'utf8');
    expect(source).not.toMatch(/shortcut: ['"`]/);
  });
});

describe('도구 창 키의 활성화 규칙 (D1·D4, AC-2)', () => {
  /** id → 동작 */
  const byId = (c: ActionContext) => Object.fromEntries(buildActions(c).map((a) => [a.id, a]));

  /**
   * 왼쪽 도구 창 하나 + 에디터 + 아래 도구 창(로그·상세 또는 콘솔) + 팔레트. 각 영역 안에 포커스 받을 요소를 둔다
   */
  function layout(left: string, dock: 'log' | 'console' = 'log'): void {
    const area = (name: string) =>
      `<div tabindex="-1" data-panel="${name}"><div tabindex="0" data-inner="${name}"></div></div>`;
    document.body.innerHTML = `
      ${area(left)}
      ${area('editor')}
      <section data-dock>${dock === 'log' ? area('git-log') + area('git-detail') : area('git-console')}</section>
      <div data-command-palette><input data-inner="palette" /></div>`;
  }

  /** 그 영역 안의 요소에 포커스를 준다 */
  function focusIn(name: string): void {
    document.querySelector<HTMLElement>(`[data-inner="${name}"]`)?.focus();
  }

  /** 지금 포커스가 있는 곳: 안쪽 요소면 `이름>inner` */
  function focused(): string | null {
    const el = document.activeElement;
    return el === document.body ? 'body' : `${el?.getAttribute('data-inner')}>inner`;
  }

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it.each<[string, LeftTool, string]>([
    ['view.focusSidebar', 'project', 'project'],
    ['view.toolCommit', 'commit', 'commit'],
    ['view.toolPullRequests', 'pullRequests', 'pull-requests'],
  ])(
    '%s: 편집기에서 누르면 열고 포커스를 옮기고, 그 안에서 누르면 닫고 편집기로, 보이지만 포커스가 없으면 포커스만 옮긴다',
    (id, tool, panel) => {
      vi.useFakeTimers();
      layout(panel);
      const session = { remoteKind: 'github' } as const;
      // 닫혀 있을 때: 열고 그 자리로
      const closed = ctx({ active: 2, session, leftTool: null });
      focusIn('editor');
      byId(closed)[id]?.run();
      expect(closed.app.setLeftTool).toHaveBeenLastCalledWith(tool);
      vi.runAllTimers();
      expect(focused()).toBe(`${panel}>inner`);
      // 그 안에서 한 번 더: 왼쪽 자리를 숨기고 편집기로
      const open = ctx({ active: 2, session, leftTool: tool });
      byId(open)[id]?.run();
      expect(open.app.setLeftTool).toHaveBeenLastCalledWith(null);
      vi.runAllTimers();
      expect(focused()).toBe('editor>inner');
      // 보이지만 포커스가 밖이면 숨기지 않고 포커스만 옮긴다
      const shown = ctx({ active: 2, session, leftTool: tool });
      byId(shown)[id]?.run();
      expect(shown.app.setLeftTool).not.toHaveBeenCalledWith(null);
      vi.runAllTimers();
      expect(focused()).toBe(`${panel}>inner`);
    },
  );

  it('⌘9: 상세 칸에서 누르면 로그로, 로그에서 누르면 아래 도구 창을 숨기고 편집기로 (D5)', () => {
    vi.useFakeTimers();
    layout('project');
    const c = ctx({ active: 2, session: {}, dock: { tool: 'git', gitTab: 'log' } });
    focusIn('git-detail');
    byId(c)['view.focusGraph']?.run();
    vi.runAllTimers();
    expect(focused()).toBe('git-log>inner');
    expect(c.app.hideDock).not.toHaveBeenCalled();
    byId(c)['view.focusGraph']?.run();
    expect(c.app.hideDock).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(focused()).toBe('editor>inner');
  });

  it('⌘9: 콘솔 탭이 보일 때 누르면 로그 탭으로 바꾼다 (숨기지 않는다)', () => {
    vi.useFakeTimers();
    layout('project', 'console');
    const c = ctx({ active: 2, session: {}, dock: { tool: 'git', gitTab: 'console' } });
    focusIn('git-console');
    byId(c)['view.focusGraph']?.run();
    expect(c.app.toggleDock).toHaveBeenCalledWith('git', 'log');
    expect(c.app.hideDock).not.toHaveBeenCalled();
  });

  it('⌘J: 콘솔이 숨겨져 있으면 열고 그 목록으로, 보이면 포커스만, 콘솔 안이면 숨기고 편집기로', () => {
    vi.useFakeTimers();
    layout('project', 'console');
    const hidden = ctx({ active: 2, session: {}, dock: { tool: null, gitTab: 'log' } });
    focusIn('editor');
    byId(hidden)['view.log']?.run();
    expect(hidden.app.toggleDock).toHaveBeenCalledWith('git', 'console');
    vi.runAllTimers();
    expect(focused()).toBe('git-console>inner');
    // 보이지만 포커스가 밖: 도구 창은 그대로 두고 포커스만
    const shown = ctx({ active: 2, session: {}, dock: { tool: 'git', gitTab: 'console' } });
    focusIn('editor');
    byId(shown)['view.log']?.run();
    expect(shown.app.toggleDock).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(focused()).toBe('git-console>inner');
    // 콘솔 안: 숨기고 편집기로
    byId(shown)['view.log']?.run();
    expect(shown.app.hideDock).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(focused()).toBe('editor>inner');
  });

  it('⌥F12 도 같은 공통 규칙이다: 터미널 안이면 숨기고 편집기로', () => {
    vi.useFakeTimers();
    document.body.innerHTML = `
      <div tabindex="-1" data-panel="editor"><div tabindex="0" data-inner="editor"></div></div>
      <section data-dock><div data-terminal><textarea class="xterm-helper-textarea" data-inner="term"></textarea></div></section>`;
    const c = ctx({ active: 2, session: {}, dock: { tool: 'terminal' } });
    focusIn('term');
    byId(c)['view.terminal']?.run();
    expect(c.app.hideDock).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(focused()).toBe('editor>inner');
  });

  it('팔레트에서 실행해도 팔레트를 열기 전의 자리로 판정하고, 닫은 뒤 포커스가 body 로 빠지지 않는다 (AC-2·AC-5)', () => {
    vi.useFakeTimers();
    layout('project');
    const c = ctx({ active: 2, session: {}, leftTool: 'project' });
    focusIn('project');
    captureCommandTarget();
    focusIn('palette');
    byId(c)['view.focusSidebar']?.run();
    // 팔레트 칸이 아니라 열기 전의 Project 안이었으므로 숨긴다
    expect(c.app.setLeftTool).toHaveBeenLastCalledWith(null);
    document.querySelector('[data-command-palette]')?.remove();
    vi.runAllTimers();
    expect(document.activeElement).not.toBe(document.body);
    expect(focused()).toBe('editor>inner');
  });

  it('도구 창 키는 꺼져 있으면 이유를 보이지 않는다 (조용한 비활성, D8)', () => {
    const actions = byId(ctx());
    for (const id of [
      'view.focusSidebar',
      'view.toolCommit',
      'view.focusGraph',
      'view.toolPullRequests',
      'view.dockHide',
    ]) {
      expect(actions[id]?.enabled, id).toBe(false);
      expect(actions[id]?.quietWhenDisabled, id).toBe(true);
      expect(actions[id]?.disabledReason, id).toBeUndefined();
    }
    expect(actions['view.log']?.quietWhenDisabled).toBe(true);
    // 그 밖의 꺼진 동작은 이유가 있다 (매뉴얼의 토스트 설명)
    expect(actions['view.search']?.disabledReason).toBe(S.shortcuts.notReady);
  });
});

describe('⇧Esc = 활성 도구 창 숨기기 (IntelliJ 엄격, D2·AC-1)', () => {
  /** id → 동작 */
  const byId = (c: ActionContext) => Object.fromEntries(buildActions(c).map((a) => [a.id, a]));

  /** 왼쪽 도구 창 하나 + 에디터 + 아래 도구 창(로그) + 팔레트 */
  function layout(left = 'project'): void {
    const area = (name: string) =>
      `<div tabindex="-1" data-panel="${name}"><div tabindex="0" data-inner="${name}"></div></div>`;
    document.body.innerHTML = `${area(left)}${area('editor')}<section data-dock>${area('git-log')}</section>
      <div data-command-palette><input data-inner="palette" /></div>`;
  }

  /** 그 영역 안의 요소에 포커스를 준다 */
  function focusIn(name: string): void {
    document.querySelector<HTMLElement>(`[data-inner="${name}"]`)?.focus();
  }

  const shownDock = { tool: 'git', gitTab: 'log' } as const;

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it.each<[string, LeftTool]>([
    ['project', 'project'],
    ['commit', 'commit'],
    ['pull-requests', 'pullRequests'],
  ])('왼쪽 도구 창(%s) 안에서 누르면 그 창을 숨기고 포커스를 편집기로 보낸다', (panel, tool) => {
    vi.useFakeTimers();
    layout(panel);
    const c = ctx({
      active: 2,
      session: { remoteKind: 'github' },
      leftTool: tool,
      dock: shownDock,
    });
    focusIn(panel);
    const hide = byId(c)['view.dockHide'];
    expect(hide?.enabled).toBe(true);
    hide?.run();
    expect(c.app.setLeftTool).toHaveBeenCalledWith(null);
    expect(c.app.hideDock).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(document.activeElement?.getAttribute('data-inner')).toBe('editor');
  });

  it('아래 도구 창 안에서 누르면 아래 창을 숨긴다 (왼쪽은 그대로)', () => {
    vi.useFakeTimers();
    layout();
    const c = ctx({ active: 2, session: {}, dock: shownDock, lastToolSlot: 'left' });
    focusIn('git-log');
    byId(c)['view.dockHide']?.run();
    expect(c.app.hideDock).toHaveBeenCalledTimes(1);
    expect(c.app.setLeftTool).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(document.activeElement?.getAttribute('data-inner')).toBe('editor');
  });

  it.each<[string, ToolSlot | null, LeftTool | null, Partial<DockState>, 'left' | 'dock' | null]>([
    ['마지막 활성 도구 창이 왼쪽이고 보이면 왼쪽을 숨긴다', 'left', 'project', shownDock, 'left'],
    ['마지막 활성 도구 창이 아래이고 보이면 아래를 숨긴다', 'dock', 'project', shownDock, 'dock'],
    ['기록이 없으면 아무것도 하지 않는다', null, 'project', shownDock, null],
    [
      '기록한 왼쪽 창이 숨겨져 있으면 (아래가 보여도) 아무것도 하지 않는다',
      'left',
      null,
      shownDock,
      null,
    ],
    [
      '기록한 아래 창이 숨겨져 있으면 아무것도 하지 않는다',
      'dock',
      'project',
      { tool: null },
      null,
    ],
  ])('편집기에서: %s', (_name, last, leftTool, dock, hides) => {
    vi.useFakeTimers();
    layout();
    const c = ctx({ active: 2, session: {}, leftTool, dock, lastToolSlot: last });
    focusIn('editor');
    const hide = byId(c)['view.dockHide'];
    expect(hide?.enabled).toBe(hides !== null);
    if (hide?.enabled) hide.run();
    expect(c.app.setLeftTool).toHaveBeenCalledTimes(hides === 'left' ? 1 : 0);
    expect(c.app.hideDock).toHaveBeenCalledTimes(hides === 'dock' ? 1 : 0);
    // 편집기에 있던 포커스는 그대로다
    vi.runAllTimers();
    expect(document.activeElement?.getAttribute('data-inner')).toBe('editor');
  });

  it('포커스가 든 도구 창이 기록보다 먼저다, 활성 여부는 누르는 순간의 포커스로 정한다', () => {
    layout();
    const c = ctx({ active: 2, session: {}, dock: shownDock, lastToolSlot: null });
    const hide = byId(c)['view.dockHide'];
    focusIn('editor');
    expect(hide?.enabled).toBe(false);
    // 같은 동작 객체라도 포커스가 도구 창으로 가면 켜진다 (만든 순간의 값으로 굳지 않는다)
    focusIn('project');
    expect(hide?.enabled).toBe(true);
    const stale = ctx({ active: 2, session: {}, dock: shownDock, lastToolSlot: 'dock' });
    byId(stale)['view.dockHide']?.run();
    expect(stale.app.setLeftTool).toHaveBeenCalledWith(null);
    expect(stale.app.hideDock).not.toHaveBeenCalled();
  });

  it('팔레트에서 실행하면 팔레트를 열기 전의 도구 창을 숨긴다', () => {
    vi.useFakeTimers();
    layout();
    const c = ctx({ active: 2, session: {}, dock: shownDock });
    focusIn('git-log');
    captureCommandTarget();
    focusIn('palette');
    const hide = byId(c)['view.dockHide'];
    expect(hide?.enabled).toBe(true);
    hide?.run();
    expect(c.app.hideDock).toHaveBeenCalledTimes(1);
    document.querySelector('[data-command-palette]')?.remove();
    vi.runAllTimers();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('숨길 것이 없는 ⇧Esc 는 키만 막는다: 실행·토스트·문서 닫기가 없다 (입력란·터미널 안에서도 같다)', () => {
    const notify = vi.spyOn(notifyHub, 'notify');
    document.body.innerHTML = `<input data-inner="field" />
      <section data-dock><div data-terminal><textarea class="xterm-helper-textarea"></textarea></div></section>`;
    const c = ctx({ active: 2, session: {} });
    const actions = buildActions(c);
    const targets = [
      document.body,
      document.querySelector('input') as HTMLElement,
      document.querySelector('.xterm-helper-textarea') as HTMLElement,
    ];
    for (const target of targets) {
      const closeActiveDoc = vi.fn();
      const closeSearch = vi.fn();
      const e = new KeyboardEvent('keydown', { key: 'Escape', shiftKey: true, cancelable: true });
      Object.defineProperty(e, 'target', { value: target });
      // 터미널 안이면 포커스도 그 안이다 (포커스가 든 아래 도구 창이 숨길 대상이 된다)
      if (target !== document.body) target.focus();
      const inTerminal = target.closest('[data-terminal]') !== null;
      const ctxFor = inTerminal ? ctx({ active: 2, session: {}, dock: { tool: 'terminal' } }) : c;
      handleGlobalKey(e, {
        actions: inTerminal ? buildActions(ctxFor) : actions,
        openPalette: vi.fn(),
        searchOpen: true,
        closeSearch,
        activeDoc: 'diff',
        closeActiveDoc,
      });
      expect(e.defaultPrevented, target.tagName).toBe(true);
      expect(closeActiveDoc).not.toHaveBeenCalled();
      expect(closeSearch).not.toHaveBeenCalled();
      if (inTerminal) {
        // 터미널 안에서는 보이는 아래 도구 창(터미널)을 숨긴다
        expect(ctxFor.app.hideDock).toHaveBeenCalledTimes(1);
      } else {
        expect(c.app.hideDock).not.toHaveBeenCalled();
        expect(c.app.setLeftTool).not.toHaveBeenCalled();
      }
    }
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('터미널 명령 설치 (app.installCli)', () => {
  /** 설치 결과를 정해 실행하고, 알림과 설정 창 열기를 돌려준다 */
  async function run(install: () => Promise<CliTool>) {
    const c = ctx();
    const notice = vi.fn();
    Object.assign(c.app, { installCliTool: vi.fn(install), notice });
    const action = buildActions(c).find((a) => a.id === 'app.installCli');
    expect(action?.enabled).toBe(true);
    expect(action?.shortcut).toBeUndefined();
    action?.run();
    await Promise.resolve();
    await Promise.resolve();
    return { notice, setSettingsOpen: c.app.setSettingsOpen };
  }
  const tool = (state: CliTool['state'], path: string | null = null): CliTool => ({
    state,
    path,
    command: null,
  });

  it('설치되면 위치를 알린다', async () => {
    const { notice, setSettingsOpen } = await run(async () => tool('installed', '/x/mgit'));
    expect(notice).toHaveBeenCalledWith({
      kind: 'success',
      title: S.cliTool.installed('/x/mgit'),
      message: S.cliTool.usage,
    });
    expect(setSettingsOpen).not.toHaveBeenCalled();
  });

  it('막는 파일이 있거나 직접 실행해야 하면 설정 창을 연다', async () => {
    for (const state of ['conflict', 'manual'] as const) {
      const { notice, setSettingsOpen } = await run(async () => tool(state));
      expect(setSettingsOpen).toHaveBeenCalledWith(true);
      expect(notice).not.toHaveBeenCalled();
    }
  });

  it('설치할 수 없는 실행과 실패를 알린다', async () => {
    const unavailable = await run(async () => tool('unavailable'));
    expect(unavailable.notice).toHaveBeenCalledWith({
      kind: 'info',
      title: S.cliTool.unavailable,
    });
    const failed = await run(async () => {
      throw { kind: 'internal', message: 'disk full' };
    });
    expect(failed.notice).toHaveBeenCalledWith({
      kind: 'error',
      title: S.cliTool.failed,
      message: 'disk full',
    });
  });
});

describe('업데이트 확인 (app.checkUpdate)', () => {
  /** 확인 결과를 정해 실행하고 알림을 돌려준다 */
  async function run(check: () => Promise<UpdateInfo>) {
    const c = ctx();
    const notice = vi.fn();
    Object.assign(c.app, { checkUpdate: vi.fn(check), notice });
    const action = buildActions(c).find((a) => a.id === 'app.checkUpdate');
    expect(action?.enabled).toBe(true);
    expect(action?.shortcut).toBeUndefined();
    action?.run();
    await vi.waitFor(() => expect(notice).toHaveBeenCalledOnce());
    return notice.mock.calls[0]?.[0];
  }
  const info = (status: UpdateInfo['status']) => async (): Promise<UpdateInfo> => ({
    currentVersion: '1.0.0',
    status,
    autoCheck: true,
  });

  it('결과마다 알맞은 알림을 보인다', async () => {
    expect(await run(info({ type: 'idle' }))).toEqual({
      kind: 'success',
      title: S.update.latest('1.0.0'),
    });
    expect(await run(info({ type: 'ready', version: '1.1.0', notes: '' }))).toEqual({
      kind: 'success',
      title: S.update.ready('1.1.0'),
      message: S.update.readyHint,
    });
    expect(await run(info({ type: 'blocked', version: '1.1.0' }))).toEqual({
      kind: 'info',
      title: S.status.updateBlocked('1.1.0'),
      message: S.status.updateBlockedHint,
    });
    expect(await run(info({ type: 'failed', message: 'offline' }))).toEqual({
      kind: 'error',
      title: S.update.failed,
      message: 'offline',
    });
    expect(await run(info({ type: 'disabled' }))).toEqual({
      kind: 'info',
      title: S.update.disabled,
    });
  });

  it('명령이 거부돼도 알린다', async () => {
    const notice = await run(async () => {
      throw { kind: 'internal', message: 'boom' };
    });
    expect(notice).toEqual({ kind: 'error', title: S.update.failed, message: 'boom' });
  });
});

it('독립 파일 작업 공간은 편집기 포커스만 켜고 저장소 도구는 켜지 않는다', () => {
  const context = ctx({ active: 2, tabKind: 'files', dock: { tool: 'git', maximized: true } });
  const actions = Object.fromEntries(buildActions(context).map((action) => [action.id, action]));
  expect(actions['view.focusEditor']?.enabled).toBe(true);
  for (const id of [
    'sync.fetch',
    'sync.pull',
    'sync.push',
    'view.focusSidebar',
    'view.toolCommit',
  ]) {
    expect(actions[id]?.enabled).toBe(false);
  }
  actions['view.focusEditor']?.run();
  expect(context.app.setDockMaximized).toHaveBeenCalledWith(false);
  expect(context.app.toggleDock).not.toHaveBeenCalled();
  expect(context.app.setLeftTool).not.toHaveBeenCalled();
});
