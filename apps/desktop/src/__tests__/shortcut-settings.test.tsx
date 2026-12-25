import { createNullClient } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Action } from '../actions';
import { SettingsDialog } from '../features/app/AppDialogs';
import {
  draftActions,
  hasNewShortcutConflicts,
  hasShortcutConflicts,
} from '../features/app/ShortcutsDialog';
import { useAppStore } from '../store';
import { createAppStore } from '../store/app-store';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

const actions: Action[] = [
  {
    id: 'log.reword',
    title: 'Reword',
    group: 'view',
    shortcut: 'f2',
    defaultShortcut: 'f2',
    scope: 'log',
    origin: 'intellij',
    enabled: true,
    run: vi.fn(),
  },
  {
    id: 'diff.nextHunk',
    title: 'Next hunk',
    group: 'view',
    shortcut: 'f7',
    defaultShortcut: 'f7',
    scope: 'diff',
    enabled: true,
    run: vi.fn(),
  },
  {
    id: 'view.refresh',
    title: 'Refresh',
    group: 'view',
    shortcut: 'mod+r',
    defaultShortcut: 'mod+r',
    scope: 'global',
    enabled: true,
    run: vi.fn(),
  },
];
let save: ReturnType<typeof vi.fn<(next: Record<string, string | null>) => void>>;

/** 저장된 재지정과 분리된 설정 초안을 연다. 동작 목록을 주지 않으면 위의 세 동작이다 */
async function open(overrides: Record<string, string | null> = {}, list: Action[] = actions) {
  save = vi.fn((next: Record<string, string | null>) =>
    useAppStore.setState({ shortcutOverrides: next }),
  );
  act(() =>
    useAppStore.setState({
      settingsOpen: true,
      settingsPage: 'shortcuts',
      shortcutOverrides: overrides,
      externalAppsGet: async () => ({
        editor: '',
        editorCustom: '',
        terminal: '',
        terminalCustom: '',
      }),
      externalAppsSet: async () => {},
      autoFetchGet: async () => 5,
      autoFetchSet: async () => {},
      autoUpdateGet: async () => null,
      language: 'ko',
      setShortcutOverrides: save,
      setSettingsOpen: (settingsOpen) => useAppStore.setState({ settingsOpen }),
    }),
  );
  render(<SettingsDialog actions={list} />);
  await tick();
}

/** 저장 단추 */
function saveButton() {
  return screen.getByRole('button', { name: S.settings.save }) as HTMLButtonElement;
}

/** 해당 동작의 기록 단추를 찾는다. */
function change(title: string) {
  return screen.getByRole('button', { name: `${title}: ${S.shortcuts.change}` });
}

beforeEach(installDialogStub);
afterEach(() => {
  cleanup();
  removeDialogStub();
  act(() =>
    useAppStore.setState({ settingsOpen: false, settingsPage: 'general', shortcutOverrides: {} }),
  );
});

describe('단축키 초안', () => {
  it.each(['externalAppsSet', 'autoFetchSet'] as const)(
    '일반 설정 %s 저장 실패 시 창과 초안을 유지하고 재시도할 수 있다',
    async (method) => {
      await open();
      const failure = new Error('settings save failed');
      const client = createNullClient();
      const persist = vi.fn().mockRejectedValueOnce(failure).mockResolvedValue(undefined);
      client[method] = persist;
      const store = createAppStore({ client, pickDirectory: async () => null });
      act(() =>
        useAppStore.setState({
          externalAppsSet: store.getState().externalAppsSet,
          autoFetchSet: store.getState().autoFetchSet,
        }),
      );
      fireEvent.click(change('Reword'));
      fireEvent.keyDown(change('Reword'), { key: 'F4' });
      if (method === 'autoFetchSet') {
        fireEvent.click(screen.getByRole('tab', { name: S.settings.general }));
        fireEvent.change(screen.getByLabelText(S.settings.autoFetch), { target: { value: '10' } });
      }
      fireEvent.click(screen.getByRole('button', { name: S.settings.save }));
      await tick();
      expect(screen.getByRole('dialog')).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toContain('settings save failed');
      expect(store.getState().lastError).toContain('settings save failed');
      expect(save).not.toHaveBeenCalled();
      expect(useAppStore.getState().shortcutOverrides).toEqual({});
      fireEvent.click(screen.getByRole('button', { name: S.settings.save }));
      await tick();
      expect(persist).toHaveBeenCalledTimes(2);
      expect(store.getState().lastError).toBeNull();
      expect(save).toHaveBeenCalledWith({ 'log.reword': 'f4' });
      expect(screen.queryByRole('dialog')).toBeNull();
    },
  );

  it('기록을 명시적으로 시작해야 키가 바뀌며 취소하면 저장된 키와 null을 보존한다', async () => {
    await open({ 'view.refresh': null, legacy: 'ctrl+x' });
    fireEvent.keyDown(change('Reword'), { key: 'F4', code: 'F4' });
    fireEvent.click(change('Reword'));
    fireEvent.keyDown(change('Reword'), { key: 'F3', code: 'F3' });
    expect(screen.getByText('F3')).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: S.confirm.cancel }));
    expect(useAppStore.getState().shortcutOverrides).toEqual({
      'view.refresh': null,
      legacy: 'ctrl+x',
    });
  });

  it('단추를 누르면 그 단추가 포커스를 받아 누른 키가 기록된다 (WebKit 은 눌러도 포커스를 주지 않는다)', async () => {
    await open();
    /** 키는 포커스가 있는 곳으로 간다 */
    const press = (init: KeyboardEventInit) =>
      fireEvent.keyDown(document.activeElement as HTMLElement, init);
    fireEvent.click(change('Reword'));
    expect(document.activeElement).toBe(change('Reword'));
    press({ key: 'F4', code: 'F4' });
    expect(screen.getByText('F4')).toBeTruthy();
    expect(change('Reword').getAttribute('aria-pressed')).toBe('false');
    // 이어서 다른 동작도 바꿀 수 있고, 먼저 누른 기록은 끝난다
    fireEvent.click(change('Reword'));
    fireEvent.click(change('Refresh'));
    expect(change('Reword').getAttribute('aria-pressed')).toBe('false');
    press({ key: 'F8', code: 'F8' });
    fireEvent.click(saveButton());
    await tick();
    expect(save).toHaveBeenCalledWith({ 'log.reword': 'f4', 'view.refresh': 'f8' });
  });

  it('Tab은 탐색에 남겨 두고 Escape는 기록만 취소한다', async () => {
    await open();
    fireEvent.click(change('Reword'));
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    fireEvent(change('Reword'), tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(change('Reword').getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(change('Reword'));
    const escapeEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    fireEvent(change('Reword'), escapeEvent);
    expect(escapeEvent.defaultPrevented).toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('F2')).toBeTruthy();
  });

  it('기록과 해제를 저장하며 알 수 없는 기존 ID도 남긴다', async () => {
    await open({ legacy: 'ctrl+x' });
    fireEvent.click(change('Reword'));
    fireEvent.keyDown(change('Reword'), { key: 'F4', code: 'F4' });
    fireEvent.click(screen.getByRole('button', { name: `Next hunk: ${S.shortcuts.clear}` }));
    fireEvent.click(screen.getByRole('button', { name: S.settings.save }));
    await tick();
    expect(save).toHaveBeenCalledWith({
      legacy: 'ctrl+x',
      'log.reword': 'f4',
      'diff.nextHunk': null,
    });
  });

  it('개별 복원과 모두 복원은 저장 전에는 초안에만 적용한다', async () => {
    await open({ 'log.reword': null, 'diff.nextHunk': 'f4' });
    fireEvent.click(screen.getByRole('button', { name: `Reword: ${S.shortcuts.reset}` }));
    expect(screen.getByText('F2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: S.shortcuts.resetAll }));
    expect(screen.getByText('F7')).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: S.settings.save }));
    await tick();
    expect(save).toHaveBeenCalledWith({});
  });

  it('이어받은 충돌(저장된 재지정 × 새 기본값)은 경고만 하고 저장된다, 서로 배타적인 영역은 충돌이 아니다 (S5·AC-7)', async () => {
    await open({ 'view.refresh': 'F2' });
    expect(saveButton().disabled).toBe(false);
    expect(screen.getByText(S.shortcuts.inheritedConflict)).toBeTruthy();
    expect(screen.queryByText(S.shortcuts.saveConflict)).toBeNull();
    // 겹친 동작에는 충돌 표시가 남는다
    expect(screen.getAllByText(S.shortcuts.conflict('Refresh')).length).toBeGreaterThan(0);
    // 다른 단축키를 바꿔 저장해도 이어받은 충돌 때문에 막히지 않는다
    fireEvent.click(change('Next hunk'));
    fireEvent.keyDown(change('Next hunk'), { key: 'F8', code: 'F8' });
    fireEvent.click(saveButton());
    await tick();
    expect(save).toHaveBeenCalledWith({ 'view.refresh': 'F2', 'diff.nextHunk': 'f8' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(hasShortcutConflicts(draftActions(actions, { 'diff.nextHunk': 'f2' }))).toBe(false);
  });

  it('이번에 새로 기록한 충돌은 저장을 막는다 (AC-7)', async () => {
    await open();
    fireEvent.click(change('Refresh'));
    fireEvent.keyDown(change('Refresh'), { key: 'F2', code: 'F2' });
    expect(saveButton().disabled).toBe(true);
    expect(screen.getByText(S.shortcuts.saveConflict)).toBeTruthy();
    fireEvent.submit(saveButton().closest('form') as HTMLFormElement);
    await tick();
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
    // 이어받은 충돌 위에 같은 두 동작을 다른 키로 다시 겹치면 새 충돌이다
    expect(
      hasNewShortcutConflicts(actions, { 'view.refresh': 'f2' }, { 'view.refresh': 'f7' }),
    ).toBe(true);
    expect(
      hasNewShortcutConflicts(actions, { 'view.refresh': 'f2' }, { 'view.refresh': 'f2' }),
    ).toBe(false);
  });

  it('단축키 충돌이 언어 같은 일반 설정의 저장을 막지 않는다 (AC-7)', async () => {
    const setLanguage = vi.fn(async () => {});
    await open({ 'view.refresh': 'F2' });
    act(() => useAppStore.setState({ setLanguage }));
    fireEvent.click(screen.getByRole('tab', { name: S.settings.general }));
    fireEvent.change(screen.getByLabelText(S.settings.language), { target: { value: 'en' } });
    fireEvent.click(saveButton());
    await tick();
    expect(setLanguage).toHaveBeenCalledWith('en');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('⇧Esc 를 기록하고 Shift+Esc(macOS ⇧Esc)로 표기하며, 맨 Esc 는 기록을 취소한다 (AC-8)', async () => {
    await open();
    fireEvent.click(change('Reword'));
    const shifted = new KeyboardEvent('keydown', {
      key: 'Escape',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    fireEvent(change('Reword'), shifted);
    // 기록 중인 키는 대화상자를 닫는 Esc 로 새지 않는다
    expect(shifted.defaultPrevented).toBe(true);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('Shift+Esc')).toBeTruthy();
    fireEvent.click(saveButton());
    await tick();
    expect(save).toHaveBeenCalledWith({ 'log.reword': 'shift+escape' });
  });

  it('Project 명령의 영역은 "프로젝트"로, 키가 없는 동작은 출처 없이 보인다 (AC-8)', async () => {
    await open({}, [
      ...actions,
      {
        id: 'project.rename',
        title: 'Rename file',
        group: 'view',
        shortcut: 'f2',
        defaultShortcut: 'f2',
        scope: 'project',
        origin: 'mgit',
        enabled: true,
        run: vi.fn(),
      },
      {
        id: 'view.focusDetail',
        title: 'Focus detail',
        group: 'view',
        scope: 'global',
        enabled: true,
        run: vi.fn(),
      },
    ]);
    const hintOf = (title: string) =>
      screen.getByText(title).closest('li')?.querySelector('small')?.textContent;
    expect(hintOf('Rename file')).toBe(
      `${S.shortcuts.scopeProject} · mGit · ${S.shortcuts.default}`,
    );
    expect(hintOf('Reword')).toBe(`${S.shortcuts.scopeLog} · IntelliJ · ${S.shortcuts.default}`);
    expect(hintOf('Focus detail')).toBe(`${S.shortcuts.scopeGlobal} · ${S.shortcuts.default}`);
  });

  it('동작명과 표시 키로 검색하고 페이지 이동 후에도 초안을 보존한다', async () => {
    await open();
    fireEvent.click(change('Reword'));
    fireEvent.keyDown(change('Reword'), { key: 'F4', code: 'F4' });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'f4' } });
    expect(change('Reword')).toBeTruthy();
    expect(screen.queryByRole('button', { name: `Next hunk: ${S.shortcuts.change}` })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: S.settings.general }));
    fireEvent.click(screen.getByRole('tab', { name: S.shortcuts.title }));
    expect(screen.getByText('F4')).toBeTruthy();
  });
});
