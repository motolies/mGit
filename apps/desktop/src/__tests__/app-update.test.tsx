import { type AppEvent, createNullClient, type IpcClient, type UpdateInfo } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatusBar } from '../layout/StatusBar';
import { useAppStore } from '../store';
import { createAppStore } from '../store/app-store';

/** 상태를 정한 업데이트 정보 */
const info = (status: UpdateInfo['status'], autoCheck = true): UpdateInfo => ({
  currentVersion: '1.0.0',
  status,
  autoCheck,
});
const READY = info({ type: 'ready', version: '1.1.0', notes: 'fixes' });

/** 필요한 응답만 바꾼 스토어 */
const storeWith = (over: Partial<IpcClient>) =>
  createAppStore({
    client: { ...createNullClient(), ...over },
    pickDirectory: async () => null,
  });

describe('업데이트 상태 (스토어)', () => {
  it('git 을 찾지 못해도 시작할 때 상태를 읽는다', async () => {
    const store = storeWith({
      updateStatus: async () => READY,
      gitVersion: async () => {
        throw { kind: 'gitNotFound' };
      },
    });
    await store.getState().bootstrap();
    expect(store.getState().gitVersion).toBeNull();
    expect(store.getState().update).toEqual(READY);
  });

  it('앱 이벤트가 온 정보로 상태를 덮어쓴다', async () => {
    let emit: (event: AppEvent) => void = () => {};
    const store = storeWith({
      gitVersion: async () => ({ version: '2.50', path: 'git' }),
      updateStatus: async () => info({ type: 'idle' }),
      subscribeAppEvents: async (cb) => {
        emit = cb;
      },
    });
    await store.getState().bootstrap();
    expect(store.getState().update?.status.type).toBe('idle');
    emit({ type: 'updateChanged', info: READY });
    expect(store.getState().update).toEqual(READY);
  });

  it('수동 확인의 결과를 두고 돌려준다', async () => {
    const store = storeWith({ updateCheck: async () => READY });
    expect(await store.getState().checkUpdate()).toEqual(READY);
    expect(store.getState().update).toEqual(READY);
  });

  it('업데이트하지 않는 빌드이거나 상태·설정을 읽지 못하면 자동 확인 설정이 없다', async () => {
    const updateAutoGet = vi.fn(async () => true);
    const off = storeWith({ updateAutoGet });
    expect(await off.getState().autoUpdateGet()).toBeNull();
    await off.getState().refreshUpdate();
    expect(await off.getState().autoUpdateGet()).toBeNull();
    expect(updateAutoGet).not.toHaveBeenCalled();

    const on = storeWith({ updateStatus: async () => READY, updateAutoGet });
    await on.getState().refreshUpdate();
    expect(await on.getState().autoUpdateGet()).toBe(true);
    updateAutoGet.mockRejectedValueOnce(new Error('x'));
    expect(await on.getState().autoUpdateGet()).toBeNull();
  });

  it('자동 확인 저장에 실패하면 사유를 두고 거부하며 상태는 그대로다', async () => {
    const updateAutoSet = vi.fn(async () => {});
    const store = storeWith({ updateStatus: async () => READY, updateAutoSet });
    await store.getState().refreshUpdate();
    await store.getState().autoUpdateSet(false);
    expect(updateAutoSet).toHaveBeenCalledWith(false);
    expect(store.getState().update?.autoCheck).toBe(false);
    updateAutoSet.mockRejectedValueOnce(new Error('disk full'));
    await expect(store.getState().autoUpdateSet(true)).rejects.toThrow('disk full');
    expect(store.getState().lastError).toContain('disk full');
    expect(store.getState().update?.autoCheck).toBe(false);
  });

  it('재시작 요청과 재시작이 실패하면 알린다', async () => {
    const failing = async () => {
      throw { kind: 'internal', message: 'no window' };
    };
    const store = storeWith({ updateRestartRequest: failing, updateRestart: failing });
    await store.getState().requestUpdateRestart();
    await store.getState().restartForUpdate();
    expect(store.getState().toasts.map((t) => [t.kind, t.title, t.message])).toEqual([
      ['error', S.update.restartFailed, 'no window'],
      ['error', S.update.restartFailed, 'no window'],
    ]);
  });
});

describe('업데이트 표시 (상태 바)', () => {
  const original = useAppStore.getState().requestUpdateRestart;
  afterEach(() => {
    cleanup();
    act(() => useAppStore.setState({ update: null, requestUpdateRestart: original }));
  });

  it('설치해 둔 버전이 있으면 알림 영역 안에 재시작 단추를 보이고 누르면 재시작을 요청한다', () => {
    const requestUpdateRestart = vi.fn(async () => {});
    render(<StatusBar />);
    expect(screen.queryByRole('button')).toBeNull();
    act(() => useAppStore.setState({ update: READY, requestUpdateRestart }));
    const button = screen.getByRole('button', { name: S.status.updateReady('1.1.0') });
    expect(button.title).toBe('fixes');
    expect(button.tabIndex).toBe(0);
    expect(screen.getByRole('status').contains(button)).toBe(true);
    fireEvent.click(button);
    expect(requestUpdateRestart).toHaveBeenCalledOnce();
  });

  it('직접 설치해야 하면 누를 수 없는 글자와 설명을 보인다', () => {
    act(() => useAppStore.setState({ update: info({ type: 'blocked', version: '1.1.0' }) }));
    render(<StatusBar />);
    const item = screen.getByRole('status');
    expect(item.textContent).toBe(S.status.updateBlocked('1.1.0'));
    expect(item.title).toBe(S.status.updateBlockedHint);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('그 밖의 상태는 보이지 않는다', () => {
    const { container } = render(<StatusBar />);
    const before = container.innerHTML;
    for (const status of [
      { type: 'disabled' },
      { type: 'idle' },
      { type: 'checking' },
      { type: 'downloading', version: '1.1.0' },
      { type: 'failed', message: 'x' },
    ] as const) {
      act(() => useAppStore.setState({ update: info(status) }));
      expect(container.innerHTML, status.type).toBe(before);
    }
  });
});
