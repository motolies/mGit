// Project 도구 창의 새로고침은 ⌘R 과 같은 일을 하되 늘 자기 탭을 다시 읽는다 — 파일 작업이 끝나기를 기다리는 동안 탭을 옮겨도
// 작업한 탭이 대상이다. 트리 대신 받은 `onRefresh` 를 붙잡는 가짜를 그린다.

import { createMockClient, createNullClient, GraphRangeCache, type IpcClient } from '@mgit/ipc';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppBody } from '../App';
import type { ProjectTreeProps } from '../features/project/ProjectTree';
import { commandSourceOf } from '../features/workspace/editor-hints';
import { useAppStore } from '../store';
import { createRepoWorkspace, DEFAULT_DOCK, type SessionMeta } from '../store/app-store';
import { explicitRefreshSeq } from '../store/explicit-refresh';
import { createFolderStore } from '../store/folder-store';
import {
  clearSessionRegistry,
  disposeWorkspace,
  registerFolder,
  registerSession,
  registerWorkspace,
} from '../store/session-registry';
import { createSessionStore } from '../store/session-store';
import { createWorkspaceStore } from '../store/workspace-store';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

const h = vi.hoisted(() => ({ onRefresh: null as (() => void) | null }));

vi.mock('../features/project/ManagedProjectTree', () => ({
  ManagedProjectTree: (props: ProjectTreeProps) => {
    h.onRefresh = props.onRefresh;
    return null;
  },
}));
vi.mock('../layout/BottomDock', () => ({
  BottomDock: ({ children }: { children: React.ReactNode }) => children,
}));

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { get: () => 600 });
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { get: () => 1200 });
});

const originalClient = useAppStore.getState().client;
let mounted: number[] = [];

/** 저장소 탭 하나의 스토어를 등록하고 탭 정보를 돌려준다 */
async function openRepo(client: IpcClient, path: string): Promise<SessionMeta> {
  const opened = await client.openRepo(path, () => {});
  const id = opened.session;
  mounted.push(id);
  const cache = new GraphRangeCache({ fetchWindow: () => Promise.reject(new Error('x')) });
  registerSession(id, { cache, store: createSessionStore(opened, client, cache) });
  registerWorkspace(id, createRepoWorkspace(id, useAppStore.getState));
  return { id, kind: 'repo', path, name: path.slice(path.lastIndexOf('/') + 1), parent: null };
}

/** 탭들을 앱 스토어에 두고 첫 탭을 그린다 */
async function show(client: IpcClient, tabs: SessionMeta[]) {
  act(() =>
    useAppStore.setState({
      sessions: Object.fromEntries(tabs.map((tab) => [tab.id, tab])),
      sessionOrder: tabs.map((tab) => tab.id),
      activeSessionId: tabs[0]?.id ?? null,
      dock: DEFAULT_DOCK,
      leftTool: 'project',
      client,
    }),
  );
  render(<AppBody commands={commandSourceOf(() => [])} />);
  await tick();
}

beforeEach(() => {
  installDialogStub();
  h.onRefresh = null;
});

afterEach(() => {
  cleanup();
  removeDialogStub();
  act(() =>
    useAppStore.setState({
      sessions: {},
      sessionOrder: [],
      activeSessionId: null,
      client: originalClient,
    }),
  );
  for (const id of mounted) disposeWorkspace(id);
  mounted = [];
  clearSessionRegistry();
});

describe('Project 새로고침', () => {
  it('저장소 탭: 상태·외부 diff 도구를 다시 읽고 명시적 새로고침으로 알린다', async () => {
    const client = createMockClient({ rows: 10, scene: 'repo', progressIntervalMs: 0 });
    const tab = await openRepo(client, '/mock/storefront-web');
    await show(client, [tab]);
    const refreshRepo = vi.spyOn(client, 'refreshRepo');
    const diffToolName = vi.spyOn(client, 'diffToolName');
    const before = explicitRefreshSeq(tab.id);
    await act(async () => h.onRefresh?.());
    expect(refreshRepo.mock.calls).toEqual([[tab.id]]);
    expect(diffToolName.mock.calls).toEqual([[tab.id]]);
    expect(explicitRefreshSeq(tab.id)).toBe(before + 1);
  });

  it('탭을 옮긴 뒤 불려도(파일 작업의 끝) 처음 탭을 다시 읽는다', async () => {
    const client = createMockClient({ rows: 10, scene: 'repo', progressIntervalMs: 0 });
    const first = await openRepo(client, '/mock/storefront-web');
    const second = await openRepo(client, '/mock/checkout-service');
    expect(second.id).not.toBe(first.id);
    await show(client, [first, second]);
    const pending = h.onRefresh;
    act(() => useAppStore.setState({ activeSessionId: second.id }));
    await tick();
    const refreshRepo = vi.spyOn(client, 'refreshRepo');
    const diffToolName = vi.spyOn(client, 'diffToolName');
    const others = explicitRefreshSeq(second.id);
    await act(async () => pending?.());
    expect(refreshRepo.mock.calls).toEqual([[first.id]]);
    expect(diffToolName.mock.calls).toEqual([[first.id]]);
    expect(explicitRefreshSeq(second.id)).toBe(others);
  });

  it('폴더 탭: 요약과 펼친 파일 트리, 연 저장소 세션의 외부 diff 도구를 다시 읽는다', async () => {
    const FOLDER = 900;
    const client: IpcClient = {
      ...createNullClient(),
      folderSummaries: vi.fn(async () => []),
      fsListDir: vi.fn(async () => ({
        kind: 'listed' as const,
        entries: [],
        total: 0,
        truncated: false,
        nonUtf8Names: 0,
      })),
    };
    mounted.push(FOLDER);
    registerFolder(FOLDER, createFolderStore({ session: FOLDER, path: '/w', repos: [] }, client));
    registerWorkspace(FOLDER, createWorkspaceStore('folder'));
    // 폴더 탭이 연 저장소의 숨은 세션 (장부)
    const mock = createMockClient({ rows: 10, scene: 'repo', progressIntervalMs: 0 });
    const held = await openRepo(mock, '/mock/storefront-web');
    act(() =>
      useAppStore.setState({
        repoSessions: {
          [FOLDER]: { [held.path]: { session: held.id } },
        } as unknown as ReturnType<typeof useAppStore.getState>['repoSessions'],
      }),
    );
    await show(client, [{ id: FOLDER, kind: 'folder', path: '/w', name: 'w', parent: null }]);
    const diffToolName = vi.spyOn(mock, 'diffToolName');
    vi.mocked(client.folderSummaries).mockClear();
    vi.mocked(client.fsListDir).mockClear();
    await act(async () => h.onRefresh?.());
    await tick();
    expect(diffToolName.mock.calls).toEqual([[held.id]]);
    expect(client.folderSummaries).toHaveBeenCalled();
    expect(vi.mocked(client.fsListDir).mock.calls.map((c) => c[1])).toEqual(['']);
    act(() => useAppStore.setState({ repoSessions: {} }));
  });
});
