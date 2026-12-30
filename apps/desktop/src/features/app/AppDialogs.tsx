import type { ExternalApps } from '@mgit/ipc';
import { Button, ConfirmDialog, PromptDialog, type PromptField, S, textInputProps } from '@mgit/ui';
import { useEffect, useId, useState } from 'react';
import type { Action } from '../../actions';
import { tabNavigationIndex } from '../../components/tab-navigation';
import { bool, raw, str } from '../../components/use-dialogs';
import { useModal } from '../../components/use-modal';
import { useAppStore } from '../../store';
import {
  type CodeFontPreference,
  familyOf,
  familyPreference,
  loadCodeFontPreference,
  parseCodeFontPreference,
} from '../../store/code-font';
import {
  EDITOR_FONT_SIZE,
  getEditorPreferences,
  PRINT_WIDTH,
  setEditorPreferences,
} from '../../store/editor-preferences';
import type { LanguagePreference } from '../../store/language';
import { type IntRange, isIntInRange } from '../../store/prefs';
import {
  getTerminalFontSize,
  setTerminalFontSize,
  TERMINAL_FONT_SIZE,
} from '../../store/terminal-preferences';
import { parseThemePreference } from '../../store/theme';
import { CliToolField } from './CliToolField';
import { GitEnvironmentField } from './GitEnvironmentField';
import {
  draftActions,
  hasNewShortcutConflicts,
  hasShortcutConflicts,
  ShortcutSettings,
} from './ShortcutsDialog';
import styles from './ShortcutsDialog.module.css';

/** git·ssh 자격 증명 입력 (AU-01·03). "키체인에 저장" 을 켜면 다음부터 묻지 않는다 */
export function CredentialDialog() {
  const req = useAppStore((s) => s.credentialRequest);
  const reply = useAppStore((s) => s.replyCredential);
  if (!req) {
    return null;
  }
  const kind = (['username', 'password', 'passphrase'].includes(req.kind) ? req.kind : 'other') as
    | 'username'
    | 'password'
    | 'passphrase'
    | 'other';
  return (
    <PromptDialog
      key={req.reqId}
      open
      title={S.credential.title[kind]}
      message={`${S.credential.target(req.target)}\n${req.prompt}`}
      fields={[
        {
          key: 'secret',
          label: S.credential.title[kind],
          type: kind === 'username' ? 'text' : 'password',
          required: true,
        },
        {
          key: 'remember',
          label: S.credential.remember,
          type: 'checkbox',
          initial: kind !== 'other',
        },
      ]}
      confirmLabel={S.credential.submit}
      onConfirm={(v) => void reply(raw(v, 'secret'), bool(v, 'remember'))}
      onCancel={() => void reply(null, false)}
    />
  );
}

/** 미저장 충돌 편집이 있는 탭을 닫기 전 확인 */
export function CloseSessionDialog() {
  const pending = useAppStore((s) => s.closeConfirm);
  const many = useAppStore((s) => s.closeTabsConfirm);
  const confirm = useAppStore((s) => s.confirmCloseSession);
  const cancel = useAppStore((s) => s.cancelCloseSession);
  if (!pending && !many) {
    return null;
  }
  return (
    <ConfirmDialog
      open
      title={
        many
          ? S.toolbar.closeTabsTitle(many.targets.length)
          : S.dialog.closeWithDrafts(pending?.name ?? '')
      }
      message={many ? S.toolbar.closeTabsMessage : S.dialog.closeWithDraftsMessage}
      items={
        many
          ? [...many.targets.map((id) => many.identities[id]?.name ?? String(id)), ...many.risks]
          : pending?.paths
      }
      expandableItems
      confirmLabel={many ? S.toolbar.closeTabsConfirm : S.dialog.closeWithDraftsConfirm}
      danger
      onConfirm={() => void confirm()}
      onCancel={cancel}
    />
  );
}

const EMPTY: ExternalApps = { editor: '', editorCustom: '', terminal: '', terminalCustom: '' };

/** 자동 fetch 간격 select 의 기본 선택지 (분, 0 = 끔) */
const AUTO_FETCH_CHOICES: readonly number[] = [0, 5, 10, 15, 30, 60];

/** 언어 select 의 값을 선호로 읽는다. 모르는 값이면 영어 */
function languageOf(values: Record<string, string | boolean>): LanguagePreference {
  const v = str(values, 'language');
  return v === 'ko' || v === 'system' ? v : 'en';
}

/**
 * 자동 fetch 간격 select 의 선택지: 끔·5·10·15·30·60분. 저장된 값이 목록에 없으면(1440분 이하의 다른 값) 그 값도 크기
 * 순서 자리에 더해 지금 값이 보이게 한다
 */
export function autoFetchOptions(saved: number): { value: string; label: string }[] {
  const minutes = AUTO_FETCH_CHOICES.includes(saved)
    ? AUTO_FETCH_CHOICES
    : [...AUTO_FETCH_CHOICES, saved].sort((a, b) => a - b);
  return minutes.map((m) => ({
    value: String(m),
    label: m === 0 ? S.settings.autoFetchOff : S.settings.autoFetchMinutes(m),
  }));
}

/**
 * 코드 글꼴 select 의 선택지: 내장·시스템 고정폭·설치된 글꼴. 저장된 글꼴이 목록에 없으면(지웠거나 목록을 읽지 못했으면) 못 찾은
 * 글꼴로 더해 저장값이 바뀌지 않게 한다
 */
export function codeFontOptions(
  saved: CodeFontPreference,
  installed: readonly string[],
): { value: string; label: string }[] {
  const family = familyOf(saved);
  return [
    { value: 'builtin', label: S.settings.codeFontBuiltin },
    { value: 'system', label: S.settings.codeFontSystem },
    ...(family !== null && !installed.includes(family)
      ? [{ value: saved, label: S.settings.codeFontMissing(family) }]
      : []),
    ...installed.map((name) => ({ value: familyPreference(name), label: name })),
  ];
}

/** 설정 대화상자를 열 때 읽는 값: 외부 앱, 자동 fetch 간격(분), 업데이트 자동 확인(업데이트하지 않는 빌드면 null), 저장된 코드 글꼴과 설치된 고정폭 글꼴 */
interface SettingsValues {
  apps: ExternalApps;
  autoFetch: number;
  autoUpdate: boolean | null;
  codeFont: CodeFontPreference;
  codeFonts: readonly string[];
}

/** 일반·단축키를 같은 대화상자에서 편집한다. 닫힌 뒤 도착한 조회 결과는 버린다. */
export function SettingsDialog({ actions = [] }: { actions?: readonly Action[] }) {
  const open = useAppStore((s) => s.settingsOpen);
  const get = useAppStore((s) => s.externalAppsGet);
  const getAutoFetch = useAppStore((s) => s.autoFetchGet);
  const getAutoUpdate = useAppStore((s) => s.autoUpdateGet);
  const getCodeFonts = useAppStore((s) => s.codeFontsList);
  const [loaded, setLoaded] = useState<SettingsValues | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (open) {
      void Promise.all([get(), getAutoFetch(), getAutoUpdate(), getCodeFonts()]).then(
        ([apps, autoFetch, autoUpdate, codeFonts]) => {
          if (!cancelled) {
            setLoaded({
              apps,
              autoFetch,
              autoUpdate,
              codeFont: loadCodeFontPreference(),
              codeFonts,
            });
          }
        },
      );
    } else setLoaded(null);
    return () => {
      cancelled = true;
    };
  }, [open, get, getAutoFetch, getAutoUpdate, getCodeFonts]);
  return open && loaded ? <SettingsForm actions={actions} initial={loaded} /> : null;
}

/** 명령 입력칸과 그 입력칸을 쓰게 하는 선택 칸 (선택이 "직접 입력"일 때만 명령이 쓰인다) */
const CUSTOM_COMMAND_OF: Readonly<Record<string, string>> = {
  editorCustom: 'editor',
  terminalCustom: 'terminal',
};

/** 명령 입력칸은 위 선택이 "직접 입력"이 아니면 끈다. 적어 둔 값은 지우지 않아 다시 고르면 그대로 돌아온다 */
function customDisabled(key: string, values: Readonly<Record<string, string | boolean>>): boolean {
  const select = CUSTOM_COMMAND_OF[key];
  return select !== undefined && values[select] !== 'custom';
}

/** 숫자로 받는 칸과 허용 범위. 입력 칸의 min·max 와 저장 전 검사가 같은 표를 쓴다 */
const NUMBER_FIELDS: Readonly<Partial<Record<string, IntRange>>> = {
  printWidth: PRINT_WIDTH,
  editorFontSize: EDITOR_FONT_SIZE,
  terminalFontSize: TERMINAL_FONT_SIZE,
};

/** 일반 설정과 단축키의 초안을 유지하고 저장 성공 후에만 대화상자를 닫는다. */
function SettingsForm({
  actions,
  initial,
}: {
  actions: readonly Action[];
  initial: SettingsValues;
}) {
  const setOpen = useAppStore((s) => s.setSettingsOpen);
  const initialPage = useAppStore((s) => s.settingsPage);
  const [page, setPage] = useState(initialPage);
  const overrides = useAppStore((s) => s.shortcutOverrides);
  const setOverrides = useAppStore((s) => s.setShortcutOverrides);
  const [draft, setDraft] = useState(() => ({ ...overrides }));
  const save = useAppStore((s) => s.externalAppsSet);
  const saveAutoFetch = useAppStore((s) => s.autoFetchSet);
  const saveAutoUpdate = useAppStore((s) => s.autoUpdateSet);
  const setCodeFont = useAppStore((s) => s.setCodeFont);
  const initialLanguage = useAppStore((s) => s.language);
  const setLanguage = useAppStore((s) => s.setLanguage);
  const initialTheme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const hasTerminals = useAppStore((s) => s.terminals.length > 0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useModal(true);
  const titleId = useId();
  const generalId = useId();
  const shortcutsId = useId();
  const { apps } = initial;
  const mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform ?? '');
  const editorPrefs = getEditorPreferences();
  const groups: { title: string; fields: PromptField[] }[] = [
    {
      title: S.settings.appearanceGroup,
      fields: [
        {
          key: 'language',
          label: S.settings.language,
          type: 'select',
          initial: initialLanguage,
          options: [
            { value: 'en', label: S.settings.languageEn },
            { value: 'ko', label: S.settings.languageKo },
            { value: 'system', label: S.settings.languageSystem },
          ],
        },
        {
          key: 'theme',
          label: S.settings.theme,
          type: 'select',
          initial: initialTheme,
          options: [
            { value: 'system', label: S.settings.themeSystem },
            { value: 'light', label: S.settings.themeLight },
            { value: 'dark', label: S.settings.themeDark },
          ],
        },
        {
          key: 'codeFont',
          label: S.settings.codeFont,
          type: 'select',
          initial: initial.codeFont,
          options: codeFontOptions(initial.codeFont, initial.codeFonts),
        },
        {
          key: 'editorFontSize',
          label: S.settings.editorFontSize,
          initial: String(editorPrefs.fontSize),
          required: true,
        },
        {
          key: 'terminalFontSize',
          label: S.settings.terminalFontSize,
          initial: String(getTerminalFontSize()),
          required: true,
        },
      ],
    },
    {
      title: S.settings.editorGroup,
      fields: [
        {
          key: 'printWidth',
          label: S.fileEditor.printWidth,
          initial: String(editorPrefs.printWidth),
          required: true,
        },
        {
          key: 'formatOnSave',
          label: S.fileEditor.formatOnSave,
          type: 'checkbox',
          initial: editorPrefs.formatOnSave,
        },
        {
          key: 'autoCloseBrackets',
          label: S.fileEditor.autoCloseBrackets,
          type: 'checkbox',
          initial: editorPrefs.autoCloseBrackets,
        },
        {
          key: 'scrollPastEnd',
          label: S.fileEditor.scrollPastEnd,
          type: 'checkbox',
          initial: editorPrefs.scrollPastEnd,
        },
        {
          key: 'currentBlame',
          label: S.fileEditor.currentBlame,
          type: 'checkbox',
          initial: editorPrefs.currentBlame,
        },
        {
          key: 'allBlame',
          label: S.fileEditor.allBlame,
          type: 'checkbox',
          initial: editorPrefs.allBlame,
        },
        {
          key: 'changeMarkers',
          label: S.fileEditor.changeMarkers,
          type: 'checkbox',
          initial: editorPrefs.changeMarkers,
        },
        {
          key: 'multiRowTabs',
          label: S.fileEditor.multiRowTabs,
          type: 'checkbox',
          initial: editorPrefs.multiRowTabs,
        },
      ],
    },
    {
      title: S.settings.toolsGroup,
      fields: [
        {
          key: 'editor',
          label: S.external.editor,
          type: 'select',
          initial: apps.editor,
          options: [
            // 자동은 파일을 앱 안의 편집기로 열고, 폴더는 PATH 의 code → idea 로 연다 (commands_app.rs `uses_builtin_editor`)
            { value: '', label: S.external.autoEditor },
            { value: 'vscode', label: S.external.vscode },
            { value: 'idea', label: S.external.idea },
            { value: 'custom', label: S.external.custom },
          ],
        },
        { key: 'editorCustom', label: S.external.customEditor, initial: apps.editorCustom },
        {
          key: 'terminal',
          label: S.external.terminal,
          type: 'select',
          initial: apps.terminal,
          options: [
            // 자동은 macOS 에서 앱 안의 터미널, 그 밖에서 OS 기본 터미널이다 (commands_app.rs `uses_builtin_terminal`)
            {
              value: '',
              label: S.external.autoTerminal(mac ? S.external.builtinTerminal : S.external.wt),
            },
            ...(mac
              ? [
                  { value: 'terminal', label: S.external.terminalApp },
                  { value: 'iterm', label: S.external.iterm },
                ]
              : [{ value: 'wt', label: S.external.wt }]),
            { value: 'custom', label: S.external.custom },
          ],
        },
        { key: 'terminalCustom', label: S.external.customTerminal, initial: apps.terminalCustom },
      ],
    },
    {
      title: S.settings.automationGroup,
      fields: [
        {
          key: 'autoFetch',
          label: S.settings.autoFetch,
          type: 'select',
          initial: String(initial.autoFetch),
          options: autoFetchOptions(initial.autoFetch),
        },
        ...(initial.autoUpdate === null
          ? []
          : [
              {
                key: 'autoUpdate',
                label: S.settings.autoUpdate,
                type: 'checkbox' as const,
                initial: initial.autoUpdate,
              },
            ]),
      ],
    },
  ];
  const fields = groups.flatMap((group) => group.fields);
  const [values, setValues] = useState<Record<string, string | boolean>>(() =>
    Object.fromEntries(fields.map((field) => [field.key, field.initial ?? ''])),
  );
  // 단축키 충돌 (S5): 이번 편집으로 새로 생긴 충돌만 저장을 막고, 저장된 재지정과 새 기본값이 겹친 충돌은 경고만 한다.
  // 그래서 이어받은 충돌이 언어 같은 일반 설정의 저장을 막지 않는다
  const blocking = hasNewShortcutConflicts(actions, overrides, draft);
  const inherited = !blocking && hasShortcutConflicts(draftActions(actions, draft));

  /** 일반 설정 저장 후 단축키를 반영하고, 언어 변경은 창을 닫은 뒤 적용한다. */
  const submit = async () => {
    if (saving || blocking) return;
    // 숫자 칸은 범위 안의 정수만 받는다. 벗어난 첫 칸의 라벨(범위가 적혀 있다)을 오류로 보인다
    const numberOf = (key: string) => Number(str(values, key));
    const invalid = fields.find((field) => {
      const range = NUMBER_FIELDS[field.key];
      return range !== undefined && !isIntInRange(numberOf(field.key), range);
    });
    if (invalid) {
      setError(invalid.label);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await save({
        editor: str(values, 'editor'),
        editorCustom: str(values, 'editorCustom'),
        terminal: str(values, 'terminal'),
        terminalCustom: str(values, 'terminalCustom'),
      });
      const nextAutoFetch = Number(str(values, 'autoFetch') || initial.autoFetch);
      if (Number.isInteger(nextAutoFetch) && nextAutoFetch !== initial.autoFetch)
        await saveAutoFetch(nextAutoFetch);
      if (initial.autoUpdate !== null && bool(values, 'autoUpdate') !== initial.autoUpdate)
        await saveAutoUpdate(bool(values, 'autoUpdate'));
      if (JSON.stringify(draft) !== JSON.stringify(overrides)) setOverrides(draft);
      setEditorPreferences({
        printWidth: numberOf('printWidth'),
        fontSize: numberOf('editorFontSize'),
        formatOnSave: bool(values, 'formatOnSave'),
        autoCloseBrackets: bool(values, 'autoCloseBrackets'),
        scrollPastEnd: bool(values, 'scrollPastEnd'),
        currentBlame: bool(values, 'currentBlame'),
        allBlame: bool(values, 'allBlame'),
        changeMarkers: bool(values, 'changeMarkers'),
        multiRowTabs: bool(values, 'multiRowTabs'),
      });
      setTerminalFontSize(numberOf('terminalFontSize'));
      // 글꼴은 파일을 읽어야 해서 적용을 기다리지 않는다 (읽지 못하면 알림으로 알린다)
      const nextCodeFont = parseCodeFontPreference(str(values, 'codeFont'));
      if (nextCodeFont !== initial.codeFont) setCodeFont(nextCodeFont);
      const nextTheme = parseThemePreference(str(values, 'theme'));
      if (nextTheme !== initialTheme) setTheme(nextTheme);
      setOpen(false);
      const nextLanguage = languageOf(values);
      if (nextLanguage !== initialLanguage) await setLanguage(nextLanguage);
    } catch (cause) {
      setError(String(cause));
      setSaving(false);
    }
  };
  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      aria-labelledby={titleId}
      onClose={() => setOpen(false)}
      onCancel={(event) => {
        event.preventDefault();
        setOpen(false);
      }}
    >
      <form
        className={styles.box}
        // 브라우저의 기본 검증은 쓰지 않고 저장 전 검사(submit)만 쓴다. 기본 검증은 틀린 칸이 숨은 쪽(단축키 쪽을 보는 중의
        // 일반 쪽)에 있으면 말풍선을 띄울 곳이 없어 아무 표시 없이 저장만 막는다
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h2 id={titleId} className={styles.title}>
          {S.settings.title}
        </h2>
        <div className={styles.header} role="tablist" aria-label={S.settings.title}>
          {(['general', 'shortcuts'] as const).map((tab, index) => (
            <button
              key={tab}
              type="button"
              role="tab"
              id={`${tab === 'general' ? generalId : shortcutsId}-tab`}
              aria-controls={tab === 'general' ? generalId : shortcutsId}
              aria-selected={page === tab}
              tabIndex={page === tab ? 0 : -1}
              className={styles.pageTab}
              onClick={() => setPage(tab)}
              onKeyDown={(event) => {
                const nextIndex = tabNavigationIndex(event, index, 2);
                if (nextIndex !== null) {
                  event.preventDefault();
                  const next = nextIndex === 0 ? 'general' : 'shortcuts';
                  setPage(next);
                  document
                    .getElementById(`${next === 'general' ? generalId : shortcutsId}-tab`)
                    ?.focus();
                }
              }}
            >
              {tab === 'general' ? S.settings.general : S.shortcuts.title}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          id={generalId}
          aria-labelledby={`${generalId}-tab`}
          hidden={page !== 'general'}
          className={styles.general}
        >
          {hasTerminals ? (
            <p className={styles.hint}>{S.settings.languageRestartsTerminals}</p>
          ) : null}
          {groups.map((group) => (
            <fieldset className={styles.settingsGroup} key={group.title}>
              <legend>{group.title}</legend>
              {group.fields.map((field) => (
                <label
                  key={field.key}
                  className={styles.field}
                  htmlFor={`${generalId}-${field.key}`}
                >
                  <span>{field.label}</span>
                  {field.type === 'checkbox' ? (
                    <input
                      id={`${generalId}-${field.key}`}
                      type="checkbox"
                      checked={values[field.key] === true}
                      onChange={(event) =>
                        setValues({ ...values, [field.key]: event.target.checked })
                      }
                    />
                  ) : field.type === 'select' ? (
                    <select
                      id={`${generalId}-${field.key}`}
                      value={String(values[field.key] ?? '')}
                      onChange={(event) =>
                        setValues({ ...values, [field.key]: event.target.value })
                      }
                    >
                      {field.options?.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      {...(NUMBER_FIELDS[field.key] ? {} : textInputProps)}
                      id={`${generalId}-${field.key}`}
                      type={NUMBER_FIELDS[field.key] ? 'number' : 'text'}
                      min={NUMBER_FIELDS[field.key]?.min}
                      max={NUMBER_FIELDS[field.key]?.max}
                      step={NUMBER_FIELDS[field.key] ? 1 : undefined}
                      required={field.required}
                      disabled={customDisabled(field.key, values)}
                      value={String(values[field.key] ?? '')}
                      onChange={(event) =>
                        setValues({ ...values, [field.key]: event.target.value })
                      }
                    />
                  )}
                </label>
              ))}
            </fieldset>
          ))}
          <fieldset className={styles.settingsGroup}>
            <legend>{S.settings.environmentGroup}</legend>
            <GitEnvironmentField />
            <CliToolField />
          </fieldset>
        </div>
        <div
          role="tabpanel"
          id={shortcutsId}
          className={styles.pagePanel}
          aria-labelledby={`${shortcutsId}-tab`}
          hidden={page !== 'shortcuts'}
        >
          <ShortcutSettings
            actions={actions}
            draft={draft}
            onChange={setDraft}
            active={page === 'shortcuts'}
          />
        </div>
        {blocking ? (
          <p role="status" className={styles.error}>
            {S.shortcuts.saveConflict}
          </p>
        ) : inherited ? (
          <p role="status" className={styles.hint}>
            {S.shortcuts.inheritedConflict}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className={styles.error}>
            {error}
          </p>
        ) : null}
        <footer className={styles.footer}>
          <Button onClick={() => setOpen(false)} disabled={saving}>
            {S.confirm.cancel}
          </Button>
          <Button type="submit" variant="primary" disabled={saving || blocking}>
            {S.settings.save}
          </Button>
        </footer>
      </form>
    </dialog>
  );
}

export { EMPTY as EMPTY_EXTERNAL_APPS };
