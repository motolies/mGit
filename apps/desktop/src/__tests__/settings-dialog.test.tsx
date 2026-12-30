import type { ExternalApps } from '@mgit/ipc';
import { S, setStringsLocale } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { codeFontOptions, SettingsDialog } from '../features/app/AppDialogs';
import { Root } from '../Root';
import { useAppStore } from '../store';
import {
  type CodeFontPreference,
  familyPreference,
  saveCodeFontPreference,
} from '../store/code-font';
import {
  changeEditorZoom,
  getEditorPreferences,
  setEditorPreferences,
} from '../store/editor-preferences';
import type { LanguagePreference } from '../store/language';
import { getTerminalFontSize, setTerminalFontSize } from '../store/terminal-preferences';
import type { ThemePreference } from '../store/theme';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

const h = vi.hoisted(() => ({ mounts: 0 }));

// 루트 테스트용 앱: 마운트 수를 세고 지금 사전의 문구 하나를 그린다 (네임스페이스로 읽어야 바뀐 사전을 본다)
vi.mock('../App', async () => {
  const react = await import('react');
  const ui = await import('@mgit/ui');
  return {
    App: () => {
      react.useEffect(() => {
        h.mounts += 1;
      }, []);
      return <p>{ui.S.settings.title}</p>;
    },
  };
});

const APPS: ExternalApps = { editor: 'vscode', editorCustom: '', terminal: '', terminalCustom: '' };

/**
 * 설정 대화상자를 연 상태로 스토어를 채운다. 저장·자동 fetch 간격 저장·닫기·언어 바꾸기를 부른 차례를 `order` 에
 * 적는다. `autoFetch` 는 저장돼 있는 자동 fetch 간격(분), `theme` 은 지금 테마 선호, `autoUpdate` 는 업데이트 자동
 * 확인(null 이면 업데이트하지 않는 빌드)이다
 */
function openSettings(
  language: LanguagePreference,
  autoFetch = 5,
  theme: ThemePreference = 'system',
  autoUpdate: boolean | null = null,
) {
  const order: string[] = [];
  const externalAppsSet = vi.fn(async (_apps: ExternalApps) => {
    order.push('save');
  });
  const autoFetchSet = vi.fn(async (minutes: number) => {
    order.push(`autoFetch:${minutes}`);
  });
  const autoUpdateSet = vi.fn(async (enabled: boolean) => {
    order.push(`autoUpdate:${enabled}`);
  });
  const setSettingsOpen = vi.fn((open: boolean) => {
    order.push(`open:${open}`);
    useAppStore.setState({ settingsOpen: open });
  });
  const setLanguage = vi.fn(async (pref: LanguagePreference) => {
    order.push(`language:${pref}`);
  });
  const setCodeFont = vi.fn((pref: CodeFontPreference) => {
    order.push(`codeFont:${pref}`);
  });
  const setTheme = vi.fn((pref: ThemePreference) => {
    order.push(`theme:${pref}`);
  });
  act(() => {
    useAppStore.setState({
      settingsOpen: true,
      language,
      theme,
      setTheme,
      externalAppsGet: async () => APPS,
      externalAppsSet,
      autoFetchGet: async () => autoFetch,
      autoFetchSet,
      autoUpdateGet: async () => autoUpdate,
      autoUpdateSet,
      setSettingsOpen,
      setLanguage,
      codeFontsList: async () => ['D2Coding', 'Menlo'],
      setCodeFont,
    });
  });
  return {
    order,
    externalAppsSet,
    autoFetchSet,
    autoUpdateSet,
    setLanguage,
    setCodeFont,
    setTheme,
  };
}

/** 대화상자의 자동 fetch 간격 select */
function autoFetchSelect() {
  const dialog = screen.getByRole('dialog', { name: S.settings.title });
  return within(dialog).getByLabelText(S.settings.autoFetch) as HTMLSelectElement;
}

/** 대화상자를 제출한다 */
function submit() {
  fireEvent.submit(document.querySelector('dialog[open] form') as HTMLFormElement);
}

/** 언어 select 와 대화상자의 select 목록 */
function languageSelect() {
  const dialog = screen.getByRole('dialog', { name: S.settings.title });
  const selects = within(dialog).getAllByRole('combobox') as HTMLSelectElement[];
  const language = within(dialog).getByLabelText(S.settings.language) as HTMLSelectElement;
  return { dialog, selects, language };
}

beforeEach(() => {
  installDialogStub();
  h.mounts = 0;
});
afterEach(() => {
  cleanup();
  removeDialogStub();
  // 다른 테스트는 한국어를 전제로 한다
  setStringsLocale('ko');
  act(() => useAppStore.setState({ settingsOpen: false, uiLocale: 'ko' }));
});

describe('설정 대화상자 (⌘,)', () => {
  it('편집기 토글은 체크박스로 저장·재열기하고 취소한 초안은 적용하지 않는다', async () => {
    const original = getEditorPreferences();
    setEditorPreferences({
      printWidth: 200,
      formatOnSave: false,
      currentBlame: true,
      allBlame: false,
      changeMarkers: true,
      autoCloseBrackets: true,
      scrollPastEnd: true,
      markdownScrollSync: false,
      multiRowTabs: true,
    });
    try {
      openSettings('ko');
      render(<SettingsDialog />);
      await tick();
      const format = screen.getByRole('checkbox', {
        name: S.fileEditor.formatOnSave,
      }) as HTMLInputElement;
      const current = screen.getByRole('checkbox', {
        name: S.fileEditor.currentBlame,
      }) as HTMLInputElement;
      const all = screen.getByRole('checkbox', { name: S.fileEditor.allBlame }) as HTMLInputElement;
      const markers = screen.getByRole('checkbox', {
        name: S.fileEditor.changeMarkers,
      }) as HTMLInputElement;
      const autoClose = screen.getByRole('checkbox', {
        name: S.fileEditor.autoCloseBrackets,
      }) as HTMLInputElement;
      const pastEnd = screen.getByRole('checkbox', {
        name: S.fileEditor.scrollPastEnd,
      }) as HTMLInputElement;
      const multiRow = screen.getByRole('checkbox', {
        name: S.fileEditor.multiRowTabs,
      }) as HTMLInputElement;
      expect([
        format.checked,
        current.checked,
        all.checked,
        markers.checked,
        autoClose.checked,
        pastEnd.checked,
        multiRow.checked,
      ]).toEqual([false, true, false, true, true, true, true]);
      for (const control of [format, current, all, markers, autoClose, pastEnd, multiRow])
        fireEvent.click(control);
      fireEvent.change(screen.getByRole('spinbutton', { name: S.fileEditor.printWidth }), {
        target: { value: '180' },
      });
      submit();
      await tick();
      expect(getEditorPreferences()).toEqual({
        zoomPercent: 100,
        fontSize: 12,
        printWidth: 180,
        formatOnSave: true,
        currentBlame: false,
        allBlame: true,
        changeMarkers: false,
        autoCloseBrackets: false,
        scrollPastEnd: false,
        markdownScrollSync: false,
        multiRowTabs: false,
        // 대화상자에 없는 칸 너비는 저장해도 그대로다
        blameWidth: 220,
      });
      openSettings('ko');
      await tick();
      expect(
        (screen.getByRole('checkbox', { name: S.fileEditor.formatOnSave }) as HTMLInputElement)
          .checked,
      ).toBe(true);
      expect(
        (screen.getByRole('checkbox', { name: S.fileEditor.currentBlame }) as HTMLInputElement)
          .checked,
      ).toBe(false);
      expect(
        (screen.getByRole('spinbutton', { name: S.fileEditor.printWidth }) as HTMLInputElement)
          .value,
      ).toBe('180');
      fireEvent.click(screen.getByRole('checkbox', { name: S.fileEditor.formatOnSave }));
      fireEvent.click(screen.getByRole('button', { name: S.confirm.cancel }));
      await tick();
      expect(getEditorPreferences().formatOnSave).toBe(true);
    } finally {
      setEditorPreferences(original);
    }
  });

  it('글자 크기 두 칸은 범위가 붙은 숫자 칸이고, 저장해야 적용되며 배율은 그대로 둔다', async () => {
    const original = getEditorPreferences();
    /** 숫자 칸 */
    const spin = (name: string) => screen.getByRole('spinbutton', { name }) as HTMLInputElement;
    const sizes = () => [getEditorPreferences().fontSize, getTerminalFontSize()];
    try {
      act(() => changeEditorZoom(1));
      openSettings('ko');
      render(<SettingsDialog />);
      await tick();
      // 숫자 칸은 화면 및 언어의 편집기·터미널 글자 크기와 편집기의 포맷터 줄 길이 순이다
      expect(
        (screen.getAllByRole('spinbutton') as HTMLInputElement[]).map((input) => [
          input.min,
          input.max,
          input.step,
          input.value,
        ]),
      ).toEqual([
        ['8', '32', '1', '12'],
        ['8', '32', '1', '12'],
        ['40', '1000', '1', String(original.printWidth)],
      ]);
      fireEvent.change(spin(S.settings.editorFontSize), { target: { value: '16' } });
      fireEvent.change(spin(S.settings.terminalFontSize), { target: { value: '14' } });
      // 저장하기 전에는 적용하지 않는다
      expect(sizes()).toEqual([12, 12]);
      submit();
      await tick();
      expect(sizes()).toEqual([16, 14]);
      expect(getEditorPreferences().zoomPercent).toBe(110);
      // 다시 열면 저장한 값이 처음 값이다
      openSettings('ko');
      await tick();
      expect([
        spin(S.settings.editorFontSize).value,
        spin(S.settings.terminalFontSize).value,
      ]).toEqual(['16', '14']);
      // 고친 뒤 취소하면 그대로다
      fireEvent.change(spin(S.settings.editorFontSize), { target: { value: '20' } });
      fireEvent.click(screen.getByRole('button', { name: S.confirm.cancel }));
      await tick();
      expect(sizes()).toEqual([16, 14]);
    } finally {
      setEditorPreferences(original);
      setTerminalFontSize(12);
    }
  });

  it('숫자 칸이 범위를 벗어나거나 정수가 아니면 그 칸의 라벨을 오류로 보이고 저장하지 않는다', async () => {
    const original = getEditorPreferences();
    try {
      for (const [label, value] of [
        [S.settings.editorFontSize, '40'],
        [S.settings.editorFontSize, ''],
        [S.settings.terminalFontSize, '7'],
        [S.settings.terminalFontSize, '12.5'],
        [S.fileEditor.printWidth, '10'],
      ] as const) {
        const { externalAppsSet } = openSettings('ko');
        render(<SettingsDialog />);
        await tick();
        fireEvent.change(screen.getByRole('spinbutton', { name: label }), { target: { value } });
        submit();
        await tick();
        expect(screen.getByRole('alert').textContent, `${label}=${value}`).toBe(label);
        expect(externalAppsSet).not.toHaveBeenCalled();
        expect([getEditorPreferences(), getTerminalFontSize()]).toEqual([original, 12]);
        cleanup();
      }
    } finally {
      setEditorPreferences(original);
      setTerminalFontSize(12);
    }
  });

  it('단축키 쪽을 보는 중에도 숫자 칸의 오류가 보인다 (숨은 칸 때문에 아무 표시 없이 저장이 막히지 않는다)', async () => {
    const { externalAppsSet } = openSettings('ko');
    render(<SettingsDialog />);
    await tick();
    fireEvent.change(screen.getByRole('spinbutton', { name: S.settings.editorFontSize }), {
      target: { value: '5' },
    });
    fireEvent.click(screen.getByRole('tab', { name: S.shortcuts.title }));
    // 브라우저의 기본 검증은 숨은 칸에 말풍선을 띄우지 못해 조용히 저장을 막는다 — 이 폼은 저장 전 검사만 쓴다
    expect((document.querySelector('dialog[open] form') as HTMLFormElement).noValidate).toBe(true);
    submit();
    await tick();
    // 오류 문구는 탭 패널 밖에 있어 단축키 쪽에서도 보인다
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(S.settings.editorFontSize);
    expect(alert.closest('[role="tabpanel"]')).toBeNull();
    expect(externalAppsSet).not.toHaveBeenCalled();
    expect(getEditorPreferences().fontSize).toBe(12);
  });

  it('맨 위에 언어 select 가 있고 지금 선호가 처음 값이며, 그 아래 외부 앱 필드가 그대로 있다', async () => {
    openSettings('en');
    render(<SettingsDialog />);
    await tick();
    const { dialog, selects, language } = languageSelect();
    expect(S.settings.title).toBe('설정');
    expect(selects[0]).toBe(language);
    expect(language.value).toBe('en');
    expect([...language.options].map((o) => [o.value, o.textContent])).toEqual([
      ['en', S.settings.languageEn],
      ['ko', S.settings.languageKo],
      ['system', S.settings.languageSystem],
    ]);
    expect(within(dialog).getByLabelText('언어 (Language)')).toBe(language);
    expect(within(dialog).getByLabelText(S.settings.theme)).toBe(selects[1]);
    const tools = within(screen.getByRole('group', { name: S.settings.toolsGroup }));
    expect(tools.getByLabelText(S.external.editor)).toBe(selects[3]);
    expect(tools.getByLabelText(S.external.terminal)).toBe(selects[4]);
    expect(within(dialog).getByLabelText(S.external.customEditor)).toBeTruthy();
    expect(within(dialog).getByLabelText(S.external.customTerminal)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '저장' })).toBeTruthy();
  });

  it('터미널의 자동은 macOS 에서 mGit 터미널, 그 밖에서 OS 기본 터미널이다', async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'platform');
    onTestFinished(() => {
      if (original) Object.defineProperty(navigator, 'platform', original);
      else Reflect.deleteProperty(navigator, 'platform');
    });
    for (const [platform, labels] of [
      [
        'MacIntel',
        [
          S.external.autoTerminal(S.external.builtinTerminal),
          S.external.terminalApp,
          S.external.iterm,
          S.external.custom,
        ],
      ],
      ['Win32', [S.external.autoTerminal(S.external.wt), S.external.wt, S.external.custom]],
    ] as const) {
      Object.defineProperty(navigator, 'platform', { value: platform, configurable: true });
      openSettings('ko');
      render(<SettingsDialog />);
      await tick();
      const terminal = screen.getByLabelText(S.external.terminal) as HTMLSelectElement;
      expect(terminal.value).toBe('');
      expect([...terminal.options].map((o) => o.textContent)).toEqual(labels);
      cleanup();
    }
  });

  it('명령 입력칸은 "직접 입력"일 때만 켠다', async () => {
    openSettings('ko');
    render(<SettingsDialog />);
    await tick();
    const { dialog } = languageSelect();
    const editor = within(dialog).getByLabelText(S.external.editor) as HTMLSelectElement;
    const terminal = within(dialog).getByLabelText(S.external.terminal) as HTMLSelectElement;
    // 편집기의 자동 설명(code → idea)을 터미널에 쓰지 않는다
    expect(editor?.options[0]?.textContent).toBe(S.external.autoEditor);
    expect(terminal?.options[0]?.textContent).not.toBe(S.external.autoEditor);

    const editorCommand = within(dialog).getByLabelText(
      S.external.customEditor,
    ) as HTMLInputElement;
    const terminalCommand = within(dialog).getByLabelText(
      S.external.customTerminal,
    ) as HTMLInputElement;
    // 처음 값은 VS Code·자동이라 둘 다 꺼져 있다
    expect(editorCommand.disabled).toBe(true);
    expect(terminalCommand.disabled).toBe(true);

    fireEvent.change(editor as HTMLSelectElement, { target: { value: 'custom' } });
    expect(editorCommand.disabled).toBe(false);
    expect(terminalCommand.disabled).toBe(true);
    fireEvent.change(editorCommand, { target: { value: 'cursor' } });

    // 다른 앱으로 바꾸면 다시 꺼지지만 적어 둔 값은 남는다
    fireEvent.change(editor as HTMLSelectElement, { target: { value: 'idea' } });
    expect(editorCommand.disabled).toBe(true);
    expect(editorCommand.value).toBe('cursor');

    fireEvent.change(terminal as HTMLSelectElement, { target: { value: 'custom' } });
    expect(terminalCommand.disabled).toBe(false);
  });

  it('English 로 저장하면 외부 앱을 먼저 저장하고 대화상자를 닫은 뒤 언어를 바꾼다', async () => {
    const { order, externalAppsSet, setLanguage } = openSettings('system');
    render(<SettingsDialog />);
    await tick();
    const { language } = languageSelect();
    expect(language.value).toBe('system');
    fireEvent.change(language, { target: { value: 'en' } });
    fireEvent.submit(document.querySelector('dialog[open] form') as HTMLFormElement);
    await tick();
    expect(order).toEqual(['save', 'open:false', 'language:en']);
    expect(externalAppsSet).toHaveBeenCalledWith(APPS);
    expect(setLanguage).toHaveBeenCalledWith('en');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('언어를 그대로 두고 저장하면 언어는 바꾸지 않는다', async () => {
    const { order, setLanguage } = openSettings('ko');
    render(<SettingsDialog />);
    await tick();
    fireEvent.submit(document.querySelector('dialog[open] form') as HTMLFormElement);
    await tick();
    expect(order).toEqual(['save', 'open:false']);
    expect(setLanguage).not.toHaveBeenCalled();
  });

  it('영어 화면에서는 영어로 그리고, 언어 이름은 원어로 둔다', async () => {
    setStringsLocale('en');
    openSettings('system');
    render(<SettingsDialog />);
    await tick();
    const { dialog, language } = languageSelect();
    expect(within(dialog).getByRole('heading').textContent).toBe('Settings');
    expect(within(dialog).getByLabelText('Language')).toBe(language);
    expect([...language.options].map((o) => o.textContent)).toEqual([
      'English',
      '한국어',
      'System default',
    ]);
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeTruthy();
  });
});

describe('설정 대화상자의 테마', () => {
  /** 테마 select */
  const themeSelect = () => screen.getByLabelText(S.settings.theme) as HTMLSelectElement;

  it('언어 아래에 있고 지금 테마가 처음 값이다', async () => {
    openSettings('ko', 5, 'dark');
    render(<SettingsDialog />);
    await tick();
    expect(themeSelect().value).toBe('dark');
    expect([...themeSelect().options].map((o) => [o.value, o.textContent])).toEqual([
      ['system', S.settings.themeSystem],
      ['light', S.settings.themeLight],
      ['dark', S.settings.themeDark],
    ]);
  });

  it('저장할 때 적용한다. 고르기만 하거나 취소하면 바뀌지 않는다', async () => {
    const cancelled = openSettings('ko', 5, 'system');
    render(<SettingsDialog />);
    await tick();
    fireEvent.change(themeSelect(), { target: { value: 'light' } });
    fireEvent.click(screen.getByRole('button', { name: S.confirm.cancel }));
    await tick();
    expect(cancelled.order).toEqual(['open:false']);

    // 다시 열면 취소한 초안이 남지 않는다
    const saved = openSettings('ko', 5, 'system');
    await tick();
    expect(themeSelect().value).toBe('system');
    fireEvent.change(themeSelect(), { target: { value: 'dark' } });
    submit();
    await tick();
    expect(saved.order).toEqual(['save', 'theme:dark', 'open:false']);
  });

  it('그대로 두고 저장하거나 저장이 실패하면 테마를 건드리지 않는다', async () => {
    const { setTheme } = openSettings('ko', 5, 'light');
    render(<SettingsDialog />);
    await tick();
    submit();
    await tick();
    expect(setTheme).not.toHaveBeenCalled();

    const failing = openSettings('ko', 5, 'light');
    act(() =>
      useAppStore.setState({
        externalAppsSet: async () => {
          throw new Error('x');
        },
      }),
    );
    await tick();
    fireEvent.change(themeSelect(), { target: { value: 'dark' } });
    submit();
    await tick();
    expect(failing.setTheme).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});

describe('설정 대화상자의 자동 fetch 간격', () => {
  it('자동 작업 그룹에 있고, 끔·5·10·15·30·60분 중 저장된 값이 골라져 있다', async () => {
    openSettings('ko', 10);
    render(<SettingsDialog />);
    await tick();
    const group = screen.getByRole('group', { name: S.settings.automationGroup });
    const select = autoFetchSelect();
    expect(within(group).getByLabelText(S.settings.autoFetch)).toBe(select);
    expect(select.value).toBe('10');
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['0', '끔'],
      ['5', '5분'],
      ['10', '10분'],
      ['15', '15분'],
      ['30', '30분'],
      ['60', '60분'],
    ]);
  });

  it('저장된 값이 목록에 없으면 그 값을 크기 순서 자리에 더해 보인다', async () => {
    openSettings('ko', 45);
    render(<SettingsDialog />);
    await tick();
    const select = autoFetchSelect();
    expect(select.value).toBe('45');
    expect([...select.options].map((o) => o.value)).toEqual([
      '0',
      '5',
      '10',
      '15',
      '30',
      '45',
      '60',
    ]);
  });

  it('간격을 바꿔 저장하면 외부 앱 다음에 간격을 저장하고 닫는다', async () => {
    const { order, autoFetchSet } = openSettings('ko', 5);
    render(<SettingsDialog />);
    await tick();
    fireEvent.change(autoFetchSelect(), { target: { value: '0' } });
    submit();
    await tick();
    expect(autoFetchSet).toHaveBeenCalledWith(0);
    expect(order).toEqual(['save', 'autoFetch:0', 'open:false']);
  });

  it('간격을 그대로 두고 저장하면 간격은 저장하지 않는다', async () => {
    const { order, autoFetchSet } = openSettings('ko', 30);
    render(<SettingsDialog />);
    await tick();
    submit();
    await tick();
    expect(autoFetchSet).not.toHaveBeenCalled();
    expect(order).toEqual(['save', 'open:false']);
  });

  it('영어 화면에서는 영어 라벨과 분 단위로 쓴다', async () => {
    setStringsLocale('en');
    openSettings('system', 1);
    render(<SettingsDialog />);
    await tick();
    const select = autoFetchSelect();
    expect(within(screen.getByRole('dialog')).getByLabelText('Auto fetch interval')).toBe(select);
    expect([...select.options].map((o) => o.textContent).slice(0, 3)).toEqual([
      'Off',
      '1 minute',
      '5 minutes',
    ]);
  });
});

describe('설정 대화상자의 업데이트 자동 확인', () => {
  /** 업데이트 자동 확인 체크박스 */
  const autoUpdateBox = () =>
    screen.queryByRole('checkbox', { name: S.settings.autoUpdate }) as HTMLInputElement | null;

  it('업데이트하지 않는 빌드에서는 보이지 않고 저장하지도 않는다', async () => {
    const { autoUpdateSet } = openSettings('ko');
    render(<SettingsDialog />);
    await tick();
    expect(autoUpdateBox()).toBeNull();
    submit();
    await tick();
    expect(autoUpdateSet).not.toHaveBeenCalled();
  });

  it('저장된 값을 보이고, 바꿔 저장한 때만 저장한다', async () => {
    const same = openSettings('ko', 5, 'system', true);
    const { unmount } = render(<SettingsDialog />);
    await tick();
    expect(autoUpdateBox()?.checked).toBe(true);
    submit();
    await tick();
    expect(same.autoUpdateSet).not.toHaveBeenCalled();
    unmount();

    const { order, autoUpdateSet } = openSettings('ko', 5, 'system', true);
    render(<SettingsDialog />);
    await tick();
    fireEvent.click(autoUpdateBox() as HTMLInputElement);
    submit();
    await tick();
    expect(autoUpdateSet).toHaveBeenCalledWith(false);
    expect(order).toEqual(['save', 'autoUpdate:false', 'open:false']);
  });
});

describe('설정 대화상자의 터미널 안내', () => {
  it('열린 터미널이 있을 때만 언어를 바꾸면 터미널이 새로 시작된다고 알린다', async () => {
    openSettings('system');
    act(() => useAppStore.setState({ terminals: [] }));
    const { unmount } = render(<SettingsDialog />);
    await tick();
    expect(screen.queryByText(S.settings.languageRestartsTerminals)).toBeNull();
    unmount();

    act(() =>
      useAppStore.setState({
        terminals: [{ id: 1, cwd: '/r', title: '', initialInput: null }],
      }),
    );
    render(<SettingsDialog />);
    await tick();
    expect(screen.getByText(S.settings.languageRestartsTerminals)).toBeTruthy();
    act(() => useAppStore.setState({ terminals: [] }));
  });
});

describe('설정 대화상자의 코드 글꼴', () => {
  afterEach(() => localStorage.clear());
  /** 코드 글꼴 select */
  const codeFontSelect = () => screen.getByLabelText(S.settings.codeFont) as HTMLSelectElement;

  it('화면 및 언어 그룹에 있고 내장·시스템·설치 글꼴을 보이며 처음 값은 내장 글꼴이다', async () => {
    openSettings('ko');
    render(<SettingsDialog />);
    await tick();
    const group = screen.getByRole('group', { name: S.settings.appearanceGroup });
    const select = codeFontSelect();
    expect(within(group).getByLabelText(S.settings.codeFont)).toBe(select);
    expect(select.value).toBe('builtin');
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['builtin', S.settings.codeFontBuiltin],
      ['system', S.settings.codeFontSystem],
      ['family:D2Coding', 'D2Coding'],
      ['family:Menlo', 'Menlo'],
    ]);
  });

  it('바꾼 때만 저장 뒤·닫기 앞에서 적용하고, 그대로 두면 적용하지 않는다', async () => {
    const first = openSettings('ko');
    const { unmount } = render(<SettingsDialog />);
    await tick();
    fireEvent.change(codeFontSelect(), { target: { value: 'family:Menlo' } });
    submit();
    await tick();
    expect(first.order).toEqual(['save', 'codeFont:family:Menlo', 'open:false']);
    unmount();

    saveCodeFontPreference(familyPreference('Menlo'));
    const second = openSettings('ko');
    render(<SettingsDialog />);
    await tick();
    expect(codeFontSelect().value).toBe('family:Menlo');
    submit();
    await tick();
    expect(second.setCodeFont).not.toHaveBeenCalled();
  });

  it('저장된 글꼴이 설치돼 있지 않으면 "찾을 수 없음" 으로 보이고 저장해도 바뀌지 않는다', async () => {
    saveCodeFontPreference(familyPreference('지운 글꼴'));
    const { setCodeFont } = openSettings('ko');
    render(<SettingsDialog />);
    await tick();
    const select = codeFontSelect();
    expect(select.value).toBe('family:지운 글꼴');
    expect(select.selectedOptions[0]?.textContent).toBe(S.settings.codeFontMissing('지운 글꼴'));
    submit();
    await tick();
    expect(setCodeFont).not.toHaveBeenCalled();
  });

  it('목록을 읽지 못해도 내장·시스템과 저장된 글꼴은 고를 수 있다', () => {
    expect(codeFontOptions('system', []).map((o) => o.value)).toEqual(['builtin', 'system']);
    expect(codeFontOptions(familyPreference('Menlo'), []).map((o) => o.value)).toEqual([
      'builtin',
      'system',
      'family:Menlo',
    ]);
  });
});

describe('루트의 다시 마운트', () => {
  it('화면 언어(uiLocale)가 바뀌면 앱을 다시 마운트해 새 사전으로 그리고, 같은 값이면 그대로 둔다', () => {
    act(() => useAppStore.setState({ uiLocale: 'ko' }));
    render(<Root />);
    expect(screen.getByText('설정')).toBeTruthy();
    expect(h.mounts).toBe(1);

    act(() => {
      setStringsLocale('en');
      useAppStore.setState({ uiLocale: 'en' });
    });
    expect(screen.getByText('Settings')).toBeTruthy();
    expect(h.mounts).toBe(2);

    act(() => useAppStore.setState({ uiLocale: 'en' }));
    expect(h.mounts).toBe(2);
  });
});
