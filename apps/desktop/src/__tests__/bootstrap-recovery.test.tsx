// 시작 복구 경고 (#4): 첫 언어 전달(`setLanguage`)이 성공이든 실패든 끝난 뒤에만 코어에 복구 경고를 요청한다 — 코어가
// 요청받을 때 문구를 만들므로 그래야 화면 언어로 온다. 목 모드에서는 요청하지 않는다
import { S } from '@mgit/ui';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bootstrap } from '../bootstrap';
import { useAppStore } from '../store';

const t = vi.hoisted(() => ({
  log: [] as string[],
  mockRows: 0,
  warnings: [] as string[],
  setLanguage: async (_locale: string): Promise<void> => {},
}));

vi.mock('@mgit/ipc', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@mgit/ipc')>();
  return {
    ...actual,
    createTauriClient: () => ({
      ...actual.createNullClient(),
      fsRecoveryWarnings: async () => {
        t.log.push('recovery');
        return t.warnings;
      },
    }),
  };
});
vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>();
  const { createNullClient } = await import('@mgit/ipc');
  const { createAppStore } = await import('../store/app-store');
  const useAppStore = createAppStore({
    client: { ...createNullClient(), setLanguage: (locale) => t.setLanguage(locale) },
    pickDirectory: async () => null,
  });
  // 세션 복원 같은 앱 시작 작업은 이 순서와 무관하다
  useAppStore.setState({ bootstrap: async () => {} });
  return { ...actual, useAppStore, mockRowCount: () => t.mockRows };
});
vi.mock('../Root', () => ({ Root: () => null }));
vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: () => {} }) }));
vi.mock('../file-editor-lifecycle', () => ({ installFileEditorLifecycle: async () => {} }));
vi.mock('@tauri-apps/api/webview', () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ scaleFactor: async () => 1 }),
}));

/** 언어 전달을 손으로 끝내게 한다. 부른 뒤 돌려준 함수로 성공·실패를 고른다 */
function pendingLanguage() {
  let settle: { resolve: () => void; reject: (error: Error) => void } | null = null;
  t.setLanguage = (locale) =>
    new Promise<void>((resolve, reject) => {
      t.log.push(`setLanguage:${locale}`);
      settle = {
        resolve: () => {
          t.log.push('setLanguage done');
          resolve();
        },
        reject: (error) => {
          t.log.push('setLanguage failed');
          reject(error);
        },
      };
    });
  return () => {
    if (!settle) throw new Error('setLanguage was not called');
    return settle;
  };
}

/** 동적 import·then 사슬이 돌 틈을 준다 (순서가 틀렸다면 이 사이에 복구 경고를 요청한다) */
function settleTasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 50));
}

beforeEach(() => {
  t.log = [];
  t.mockRows = 0;
  t.warnings = [];
  document.body.innerHTML = '<div id="root"></div>';
});

describe('시작 복구 경고의 요청 순서 (#4)', () => {
  it('언어 전달이 끝난 뒤에 복구 경고를 요청하고, 그 언어로 알린다', async () => {
    const language = pendingLanguage();
    t.warnings = ['backup left'];
    const run = bootstrap();
    await vi.waitFor(() => expect(t.log).toContain('setLanguage:en'));
    await settleTasks();
    expect(t.log).not.toContain('recovery');
    language().resolve();
    await run;
    await vi.waitFor(() =>
      expect(useAppStore.getState().toasts.at(-1)).toMatchObject({ message: 'backup left' }),
    );
    expect(t.log).toEqual(['setLanguage:en', 'setLanguage done', 'recovery']);
    expect(useAppStore.getState().toasts.at(-1)?.title).toBe(S.textContext.recovery);
  });

  it('언어 전달이 실패해도 끝난 뒤에 복구 경고를 요청한다', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const language = pendingLanguage();
    const run = bootstrap();
    await vi.waitFor(() => expect(t.log).toContain('setLanguage:en'));
    await settleTasks();
    expect(t.log).not.toContain('recovery');
    language().reject(new Error('ipc'));
    await run;
    await vi.waitFor(() => expect(t.log).toContain('recovery'));
    expect(t.log).toEqual(['setLanguage:en', 'setLanguage failed', 'recovery']);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('목 모드에서는 복구 경고를 요청하지 않는다', async () => {
    t.mockRows = 100;
    t.setLanguage = async (locale) => {
      t.log.push(`setLanguage:${locale}`);
    };
    await bootstrap();
    await settleTasks();
    expect(t.log).toEqual(['setLanguage:en']);
  });
});
