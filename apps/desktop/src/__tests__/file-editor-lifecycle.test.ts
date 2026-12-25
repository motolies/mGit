import { createSettingsStorage, installSettingsStorage } from '@mgit/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFileEditorLifecycle } from '../file-editor-lifecycle';

const lifecycle = vi.hoisted(() => ({
  close: undefined as (() => void) | undefined,
  restart: undefined as (() => void) | undefined,
  destroy: vi.fn(async () => {}),
  guard: vi.fn(async () => true),
}));
vi.mock('../store/file-editor-close', () => ({ guardFileEditorClose: lifecycle.guard }));
vi.mock('../store/file-editor-store', () => ({
  fileEditors: { refreshAll: vi.fn(), hasDirty: () => false },
}));
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    destroy: lifecycle.destroy,
    onCloseRequested: vi.fn(),
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, callback: () => void) => {
    if (name === 'mgit-close-requested') lifecycle.close = callback;
    if (name === 'mgit-restart-requested') lifecycle.restart = callback;
  },
}));

beforeEach(() => {
  lifecycle.close = undefined;
  lifecycle.restart = undefined;
  lifecycle.destroy.mockClear();
  lifecycle.guard.mockReset().mockResolvedValue(true);
  vi.spyOn(window, 'setInterval').mockReturnValue(
    0 as unknown as ReturnType<typeof window.setInterval>,
  );
});
afterEach(() => {
  installSettingsStorage(undefined);
  vi.restoreAllMocks();
});

it('waits for pending settings before destroying the native window, including mock apps', async () => {
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const storage = createSettingsStorage({}, async () => gate);
  installSettingsStorage(storage);
  await installFileEditorLifecycle(true);
  storage.setItem('mgit.theme', 'dark');
  lifecycle.close?.();
  await Promise.resolve();
  expect(lifecycle.destroy).not.toHaveBeenCalled();
  release?.();
  await vi.waitFor(() => expect(lifecycle.destroy).toHaveBeenCalledOnce());
  expect(storage.pending).toBe(false);
});

it('keeps the native window open when settings cannot be saved', async () => {
  const storage = createSettingsStorage(
    {},
    async () => {
      throw new Error('disk full');
    },
    () => {},
  );
  installSettingsStorage(storage);
  await installFileEditorLifecycle(true);
  storage.setItem('mgit.theme', 'dark');
  const error = new Promise<CustomEvent>((resolve) => {
    window.addEventListener('mgit-settings-error', (event) => resolve(event as CustomEvent), {
      once: true,
    });
  });
  lifecycle.close?.();
  expect((await error).detail.message).toBe('disk full');
  expect(lifecycle.destroy).not.toHaveBeenCalled();
  expect(storage.pending).toBe(true);
});

describe('업데이트 재시작 요청', () => {
  it('종료와 같은 저장 확인과 밀린 저장을 마친 뒤에 재시작 명령만 부른다', async () => {
    const order: string[] = [];
    lifecycle.guard.mockImplementation(async () => {
      order.push('guard');
      return true;
    });
    const storage = createSettingsStorage({}, async () => {
      order.push('settings');
    });
    installSettingsStorage(storage);
    const restart = vi.fn(async () => {
      order.push('restart');
    });
    await installFileEditorLifecycle(
      true,
      undefined,
      async () => {
        order.push('tabs');
        storage.setItem('mgit.theme', 'dark');
      },
      restart,
    );
    lifecycle.restart?.();
    await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());
    expect(order).toEqual(['guard', 'tabs', 'settings', 'restart']);
    expect(lifecycle.destroy).not.toHaveBeenCalled();
  });

  it('저장 확인을 취소하면 재시작하지 않고, 다시 요청할 수 있다', async () => {
    const restart = vi.fn(async () => {});
    await installFileEditorLifecycle(true, undefined, undefined, restart);
    lifecycle.guard.mockResolvedValueOnce(false);
    lifecycle.restart?.();
    await new Promise((resolve) => setTimeout(resolve));
    expect(restart).not.toHaveBeenCalled();
    lifecycle.restart?.();
    await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());
  });

  it('설정을 저장하지 못하면 재시작하지 않는다', async () => {
    const storage = createSettingsStorage(
      {},
      async () => {
        throw new Error('disk full');
      },
      () => {},
    );
    installSettingsStorage(storage);
    const restart = vi.fn(async () => {});
    await installFileEditorLifecycle(true, undefined, undefined, restart);
    storage.setItem('mgit.theme', 'dark');
    const failed = new Promise((resolve) => {
      window.addEventListener('mgit-settings-error', resolve, { once: true });
    });
    lifecycle.restart?.();
    await failed;
    expect(restart).not.toHaveBeenCalled();
  });

  it('재시작을 기다리는 동안 온 종료 요청은 합친다', async () => {
    const restart = vi.fn(() => new Promise<void>(() => {}));
    await installFileEditorLifecycle(true, undefined, undefined, restart);
    lifecycle.restart?.();
    await vi.waitFor(() => expect(restart).toHaveBeenCalledOnce());
    lifecycle.close?.();
    await new Promise((resolve) => setTimeout(resolve));
    expect(lifecycle.destroy).not.toHaveBeenCalled();
  });
});
