import {
  createNullClient,
  type FolderPullRequests,
  type IpcClient,
  type PullRequest,
  type RemoteProject,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitEnvironmentField } from '../features/app/GitEnvironmentField';
import { FolderRequestsPanel } from '../features/hosting/FolderRequestsPanel';
import { requestsFor } from '../features/hosting/folder-requests';
import { useAppStore } from '../store';
import { createFolderStore } from '../store/folder-store';
import { clearSessionRegistry, registerFolder } from '../store/session-registry';
import { tick } from './dialog-stub';

const original = useAppStore.getState();
afterEach(() => {
  cleanup();
  clearSessionRegistry();
  useAppStore.setState(original, true);
});

const t = S.dock.requests;
const paths = ['/f/api', '/f/web', '/f/worktree', '/f/broken', '/f/offline', '/f/local'];

/** 원격 프로젝트다. 계정이 없으면 `accountId` 에 null 을 준다. */
function project(
  kind: 'github' | 'gitlab',
  name = 'team/api',
  accountId: string | null = 'id',
): RemoteProject {
  return { kind, host: `${kind}.com`, project: name, accountId, remote: 'origin' };
}

/** 같은 번호를 쓰는 GitHub와 GitLab의 요청이다. */
function result(kind: 'github' | 'gitlab', changes: Partial<PullRequest> = {}): FolderPullRequests {
  return {
    project: project(kind),
    requests: [
      {
        number: 3,
        title: kind,
        draft: false,
        author: 'kim',
        headRef: 'feature',
        headSha: 'abc',
        webUrl: `https://${kind}.com/team/api/3`,
        baseRef: 'main',
        crossRepo: false,
        labels: [],
        updatedAt: '2026-01-01T00:00:00Z',
        ...changes,
      },
    ],
  };
}

/** 실제 폴더의 파일 선택을 구독하도록 등록한다. */
function register(session: number, client: IpcClient) {
  const folder = createFolderStore(
    {
      session,
      path: '/f',
      repos: paths.map((path) => ({ path, kind: 'standalone' })),
    },
    client,
  );
  registerFolder(session, folder);
  return folder;
}

describe('폴더 PR/MR', () => {
  it('수동 조회에서 동시 실행 수를 제한하고, 실패를 분리하며, 같은 원격은 한 번만 조회한다', async () => {
    let running = 0;
    let max = 0;
    /** 동시에 진행 중인 호출 수를 잰다. */
    const measure = async () => {
      max = Math.max(max, ++running);
      await Promise.resolve();
      running--;
    };
    const folderRemoteProject = vi.fn<IpcClient['folderRemoteProject']>(async (_, path) => {
      await measure();
      if (path === '/f/local') return null;
      if (path === '/f/offline') return project('github', 'team/b', null);
      if (path === '/f/broken') return project('gitlab', 'team/broken');
      if (path === '/f/web') return project('gitlab');
      return project('github', path === '/f/worktree' ? 'Team/API' : 'team/api');
    });
    const folderPullRequests = vi.fn<IpcClient['folderPullRequests']>(async (_, path) => {
      await measure();
      if (path === '/f/broken') throw { kind: 'internal', message: 'timeout' };
      if (path === '/f/web') return result('gitlab', { draft: true, mergeable: false });
      return result('github', {
        review: 'approved',
        checks: 'success',
        updatedAt: '2026-02-01T00:00:00Z',
      });
    });
    const openUrl = vi.fn(async () => {});
    const client = { ...createNullClient(), folderRemoteProject, folderPullRequests };
    const folder = register(1, client);
    register(2, client);
    useAppStore.setState({ client, openUrl, activeSessionId: 1 });
    render(<FolderRequestsPanel />);
    expect(folderRemoteProject).not.toHaveBeenCalled();
    expect(folderPullRequests).not.toHaveBeenCalled();
    const refresh = () => fireEvent.click(screen.getByRole('button', { name: t.refresh }));
    refresh();
    await act(tick);
    expect(max).toBe(4);
    expect(folderRemoteProject).toHaveBeenCalledTimes(6);
    expect(folderPullRequests.mock.calls.map(([, path]) => path).sort()).toEqual([
      '/f/api',
      '/f/broken',
      '/f/web',
    ]);
    expect(screen.getByText(t.summary(2, 1, 1, 1))).toBeTruthy();
    expect(screen.getByText(/timeout/)).toBeTruthy();
    expect(screen.getByText(S.pr.draftBadge)).toBeTruthy();
    expect(screen.getByText(S.pr.conflict)).toBeTruthy();
    expect(screen.getByText(S.pr.review('approved'))).toBeTruthy();
    expect(screen.getByText(S.pr.checks('success'))).toBeTruthy();
    const [, first, second] = screen.getAllByRole('row');
    expect(first?.textContent).toContain('github');
    expect(second?.textContent).toContain('gitlab');
    fireEvent.doubleClick(first as HTMLElement);
    expect(openUrl).toHaveBeenLastCalledWith('https://github.com/team/api/3');
    fireEvent.keyDown(first as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second as HTMLElement, { key: 'Enter', metaKey: true });
    expect(openUrl).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(second as HTMLElement, { key: 'Enter' });
    expect(openUrl).toHaveBeenLastCalledWith('https://gitlab.com/team/api/3');
    act(() => useAppStore.setState({ activeSessionId: 2 }));
    expect(screen.queryByRole('table')).toBeNull();
    act(() => useAppStore.setState({ activeSessionId: 1 }));
    expect(screen.getByRole('table')).toBeTruthy();
    act(() => folder.getState().toggleSelect('/f/web'));
    expect(screen.getByText(t.changed(paths.length))).toBeTruthy();
    expect(folderRemoteProject).toHaveBeenCalledTimes(6);
    expect(folderPullRequests).toHaveBeenCalledTimes(3);
    refresh();
    await act(tick);
    expect(folderRemoteProject).toHaveBeenCalledTimes(7);
    expect(folderPullRequests).toHaveBeenCalledTimes(4);
    expect(folderPullRequests).toHaveBeenLastCalledWith(1, '/f/web');
    expect(screen.queryByText(t.changed(paths.length))).toBeNull();
  });

  it('늦게 끝난 이전 조회 결과가 최신 결과를 덮지 않는다', async () => {
    let finish!: (value: FolderPullRequests) => void;
    const delayed = new Promise<FolderPullRequests>((resolve) => {
      finish = resolve;
    });
    const folderPullRequests = vi.fn<IpcClient['folderPullRequests']>(async (_, path) =>
      path === '/f/web' ? delayed : result('github'),
    );
    const client: IpcClient = {
      ...createNullClient(),
      folderRemoteProject: async (_, path) => project(path === '/f/web' ? 'gitlab' : 'github'),
      folderPullRequests,
    };
    const state = requestsFor(register(1, client));
    const first = state.getState().refresh(client, ['/f/web']);
    await tick();
    expect(folderPullRequests).toHaveBeenCalledWith(1, '/f/web');
    await state.getState().refresh(client, ['/f/api']);
    finish(result('gitlab'));
    await first;
    await tick();
    expect(state.getState().rows.map((r) => r.pr.title)).toEqual(['github']);
  });

  it('대체된 조회의 호출이 끝나지 않아도 새 조회가 완료된다', async () => {
    const stuck = paths.slice(0, 4);
    const folderPullRequests = vi.fn<IpcClient['folderPullRequests']>(async (_, path) =>
      stuck.includes(path) ? new Promise<never>(() => {}) : result('github'),
    );
    const client: IpcClient = {
      ...createNullClient(),
      folderRemoteProject: async (_, path) => project('github', path),
      folderPullRequests,
    };
    const state = requestsFor(register(1, client));
    const first = state.getState().refresh(client, stuck);
    await tick();
    expect(folderPullRequests).toHaveBeenCalledTimes(4);
    await state.getState().refresh(client, ['/f/local']);
    await first;
    expect(state.getState()).toMatchObject({ loading: false, issues: [] });
    expect(state.getState().rows.map((r) => r.path)).toEqual(['/f/local']);
  });

  it('원격 판별 실패는 그 경로의 실패로 남기고 나머지는 조회한다', async () => {
    const client: IpcClient = {
      ...createNullClient(),
      folderRemoteProject: async (_, path) => {
        if (path === '/f/broken') throw { kind: 'internal', message: 'no git' };
        return project('github');
      },
      folderPullRequests: async () => result('github'),
    };
    const state = requestsFor(register(1, client));
    await state.getState().refresh(client, ['/f/broken', '/f/worktree', '/f/api']);
    expect(state.getState().issues).toMatchObject([{ path: '/f/broken', kind: 'failed' }]);
    expect(state.getState().rows.map((r) => r.path)).toEqual(['/f/api']);
  });
});

it('Git 실행 정보와 조회 오류를 각각 복사한다', () => {
  const writeText = vi.fn(async () => {});
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  try {
    useAppStore.setState({ gitVersion: '2.54.0', gitPath: '/usr/bin/git', gitError: null });
    render(<GitEnvironmentField />);
    const copy = () => fireEvent.click(screen.getByRole('button', { name: S.settings.gitCopy }));
    copy();
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/2\.54\.0\n.*\/usr\/bin\/git/));
    act(() => useAppStore.setState({ gitVersion: null, gitPath: null, gitError: 'unavailable' }));
    expect(screen.getByRole('alert').textContent).toContain('unavailable');
    copy();
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('unavailable'));
  } finally {
    if (previous) Object.defineProperty(navigator, 'clipboard', previous);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});
