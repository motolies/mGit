import { type CliTool, createNullClient } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CliToolField } from '../features/app/CliToolField';
import { useAppStore } from '../store';
import { createAppStore } from '../store/app-store';
import { tick } from './dialog-stub';

const LINK = '/opt/homebrew/bin/mgit';
const COMMAND = "sudo ln -sfn '/Applications/mGit.app/x' '/usr/local/bin/mgit'";

/** 상태 하나 */
function tool(state: CliTool['state'], partial: Partial<CliTool> = {}): CliTool {
  return { state, path: null, command: null, ...partial };
}

/** 줄을 그린다. `install` 은 설치 단추의 동작이다 */
async function show(initial: CliTool, install: () => Promise<CliTool> = async () => initial) {
  const installCliTool = vi.fn(async () => {
    const next = await install();
    useAppStore.setState({ cliTool: next });
    return next;
  });
  const loadCliTool = vi.fn(async () => useAppStore.setState({ cliTool: initial }));
  act(() => useAppStore.setState({ cliTool: null, loadCliTool, installCliTool }));
  const view = render(<CliToolField />);
  await act(tick);
  return { ...view, installCliTool, loadCliTool };
}

const installButton = () => screen.queryByRole('button', { name: S.cliTool.install });
const copyButton = () => screen.queryByRole('button', { name: S.cliTool.copyCommand });

let original: ReturnType<typeof useAppStore.getState>;
beforeEach(() => {
  original = useAppStore.getState();
});
afterEach(() => {
  cleanup();
  act(() => useAppStore.setState(original, true));
});

describe('설정 창의 터미널 명령 줄', () => {
  it('설치할 수 없는 실행에서는 줄이 없다', async () => {
    const { container, loadCliTool } = await show(tool('unavailable'));
    expect(loadCliTool).toHaveBeenCalledTimes(1);
    expect(container.innerHTML).toBe('');
  });

  it('설치하면 위치를 보이고 단추가 사라진다', async () => {
    const { installCliTool } = await show(tool('missing'), async () =>
      tool('installed', { path: LINK }),
    );
    expect(screen.getByRole('group', { name: S.cliTool.label })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(S.cliTool.usage);
    fireEvent.click(installButton() as HTMLElement);
    await act(tick);
    expect(installCliTool).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toBe(S.cliTool.installed(LINK));
    expect(installButton()).toBeNull();
  });

  it('쓸 수 있는 폴더가 없으면 직접 실행할 명령을 보이고 복사한다', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await show(tool('missing'), async () => tool('manual', { command: COMMAND }));
    expect(copyButton()).toBeNull();
    fireEvent.click(installButton() as HTMLElement);
    await act(tick);
    expect(screen.getByText(COMMAND)).toBeTruthy();
    fireEvent.click(copyButton() as HTMLElement);
    expect(writeText).toHaveBeenCalledWith(COMMAND);
  });

  it('다른 프로그램의 mgit 이 있으면 그 경로를 알린다', async () => {
    await show(tool('conflict', { path: LINK }));
    expect(screen.getByRole('status').textContent).toBe(S.cliTool.conflict(LINK));
  });

  it('설치가 실패하면 사유를 줄 안에 보이고 다시 누를 수 있다', async () => {
    await show(tool('missing'), async () => {
      throw { kind: 'internal', message: 'disk full' };
    });
    fireEvent.click(installButton() as HTMLElement);
    await act(tick);
    expect(screen.getByRole('alert').textContent).toContain('disk full');
    expect((installButton() as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('터미널 명령 상태 (스토어)', () => {
  it('상태를 읽지 못하면 설치할 수 없는 것으로 본다', async () => {
    const store = createAppStore({
      client: {
        ...createNullClient(),
        cliToolGet: async () => {
          throw new Error('no ipc');
        },
      },
      pickDirectory: async () => null,
    });
    await store.getState().loadCliTool();
    expect(store.getState().cliTool).toEqual(tool('unavailable'));
  });

  it('직접 실행할 명령은 실행할 때까지 남고, 설치가 확인되면 바뀐다', async () => {
    let now = tool('missing');
    const store = createAppStore({
      client: {
        ...createNullClient(),
        cliToolGet: async () => now,
        cliToolInstall: async () => tool('manual', { command: COMMAND }),
      },
      pickDirectory: async () => null,
    });
    await store.getState().loadCliTool();
    expect(store.getState().cliTool?.state).toBe('missing');
    await store.getState().installCliTool();
    // 설정 창을 닫았다 열어도 명령이 보인다
    await store.getState().loadCliTool();
    expect(store.getState().cliTool?.command).toBe(COMMAND);
    now = tool('installed', { path: '/usr/local/bin/mgit' });
    await store.getState().loadCliTool();
    expect(store.getState().cliTool).toEqual(now);
  });
});
