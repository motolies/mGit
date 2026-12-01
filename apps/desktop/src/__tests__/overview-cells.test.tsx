// 개요 표의 브랜치 색과 앞섬/뒤처짐 칩: 상태마다 보이는 글자·색 칸·툴팁·보조 기술 이름.

import { createNullClient, type FolderSettings, type IpcClient, type RepoSummary } from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Dashboard } from '../features/folder/Dashboard';
import { useAppStore } from '../store';
import { createFolderStore } from '../store/folder-store';
import { clearSessionRegistry, registerFolder } from '../store/session-registry';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

beforeAll(installDialogStub);
afterAll(removeDialogStub);
afterEach(() => {
  cleanup();
  clearSessionRegistry();
});

const ID = 94;
const ROOT = '/f';

/** 요약 한 줄 (업스트림과 같은 깨끗한 master 가 기본) */
function summary(name: string, extra: Partial<RepoSummary> = {}): RepoSummary {
  return {
    path: `${ROOT}/${name}`,
    name,
    kind: 'standalone',
    color: 0,
    branch: 'master',
    detached: false,
    changed: 0,
    conflicted: 0,
    ahead: 0,
    behind: 0,
    op: null,
    lastFetch: null,
    error: null,
    upstream: 'origin/master',
    ...extra,
  };
}

const NO_UPSTREAM = { ahead: null, behind: null, upstream: null };
const SUMMARIES = [
  summary('a-even'),
  summary('b-ahead', { ahead: 2 }),
  summary('c-behind', { behind: 3 }),
  summary('d-both', { branch: 'feat/x', ahead: 2, behind: 3, upstream: 'origin/feat/x' }),
  summary('e-none', { branch: 'feat/x', ...NO_UPSTREAM }),
  summary('f-gone', { branch: 'feat/y', upstreamGone: true }),
  summary('g-detached', { branch: null, detached: true, ...NO_UPSTREAM }),
  summary('h-error', { branch: null, error: '권한 없음', ...NO_UPSTREAM }),
  summary('i-unnamed', { ahead: 1, upstream: null }),
];

const SETTINGS: FolderSettings = {
  exclude: [],
  pullMode: 'ffOnly',
  concurrency: 4,
  autoRefreshSecs: 0,
  worktreeRoot: null,
};

/** 폴더 탭을 등록하고 개요를 그린다. 돌려주는 목록을 바꾸면 다음 다시 읽기가 그 값을 쓴다 */
async function mount(initial: RepoSummary[] = SUMMARIES) {
  const data = { summaries: initial };
  const client: IpcClient = {
    ...createNullClient(),
    folderSummaries: async () => data.summaries,
    folderSettings: async () => SETTINGS,
  };
  const store = createFolderStore(
    {
      session: ID,
      path: ROOT,
      repos: initial.map((s) => ({ path: s.path, kind: 'standalone' as const })),
    },
    client,
  );
  registerFolder(ID, store);
  act(() => {
    useAppStore.setState({
      client,
      sessions: { [ID]: { id: ID, kind: 'folder', path: ROOT, name: 'f', parent: null } },
      sessionOrder: [ID],
      activeSessionId: ID,
      toasts: [],
    });
  });
  await tick();
  render(<Dashboard />);
  await tick();
  return { store, data };
}

/** 저장소 줄의 [브랜치 칸, 앞섬/뒤처짐 칸] */
function cellsOf(name: string): { branch: HTMLElement; sync: HTMLElement } {
  const row = within(screen.getByRole('table'))
    .getAllByRole('row')
    .find((tr) => tr.querySelectorAll('td')[1]?.textContent === name);
  const cells = row ? within(row).getAllByRole('cell') : [];
  if (!cells[2] || !cells[4]) {
    throw new Error(`개요 표에 ${name} 줄이 없습니다`);
  }
  return { branch: cells[2], sync: cells[4] };
}

/** 브랜치 칸의 색 번호. 색이 없으면 null */
function slotOf(name: string): string | null {
  return (
    cellsOf(name).branch.querySelector('[data-branch-color]')?.getAttribute('data-branch-color') ??
    null
  );
}

/** 앞섬/뒤처짐 칸의 칩들: [방향, 글자, 보조 기술 이름] */
function chipsOf(name: string) {
  return within(cellsOf(name).sync)
    .queryAllByRole('img')
    .map((el) => [el.getAttribute('data-dir'), el.textContent, el.getAttribute('aria-label')]);
}

describe('개요 표의 브랜치 색', () => {
  it('같은 브랜치는 같은 칸, 다른 브랜치는 다른 칸이고 그 칸의 토큰을 글자색으로 쓴다', async () => {
    await mount();
    expect(slotOf('a-even')).toBe('0');
    expect(slotOf('b-ahead')).toBe('0');
    expect(slotOf('d-both')).toBe(slotOf('e-none'));
    expect(new Set([slotOf('a-even'), slotOf('d-both'), slotOf('f-gone')]).size).toBe(3);
    const label = within(cellsOf('a-even').branch).getByText('master');
    expect(label.style.getPropertyValue('--branch-color')).toBe('var(--branch-color-0)');
    expect(label.title).toBe('master');
  });

  it('분리 HEAD 와 오류 줄에는 색 칸이 없다', async () => {
    await mount();
    expect(slotOf('g-detached')).toBeNull();
    expect(cellsOf('g-detached').branch.textContent).toBe(S.status.detached);
    expect(slotOf('h-error')).toBeNull();
    expect(cellsOf('h-error').branch.textContent).toBe('');
  });

  it('필터·정렬을 바꿔도 색이 그대로다', async () => {
    await mount();
    const before = slotOf('d-both');
    act(() => fireEvent.click(screen.getByRole('button', { name: S.folder.filter.ahead })));
    await tick();
    expect(slotOf('d-both')).toBe(before);
    act(() => fireEvent.click(screen.getByRole('button', { name: S.folder.filter.all })));
    act(() => fireEvent.click(screen.getByRole('button', { name: S.folder.columns.sync })));
    await tick();
    expect(slotOf('d-both')).toBe(before);
    expect(slotOf('a-even')).toBe('0');
  });

  it('다시 읽어 브랜치가 늘어도 남은 브랜치의 색은 그대로이고, 같은 값이면 배정 참조도 그대로다', async () => {
    const { store, data } = await mount();
    const before = store.getState().branchColors;
    const kept = [slotOf('a-even'), slotOf('d-both'), slotOf('f-gone')];
    data.summaries = SUMMARIES.map((s) => ({ ...s, changed: s.changed + 1 }));
    await act(() => store.getState().refresh());
    await tick();
    expect(store.getState().branchColors).toBe(before);
    data.summaries = [...SUMMARIES.slice(0, -1), summary('i-unnamed', { branch: 'aa/first' })];
    await act(() => store.getState().refresh());
    await tick();
    expect([slotOf('a-even'), slotOf('d-both'), slotOf('f-gone')]).toEqual(kept);
    expect(kept).not.toContain(slotOf('i-unnamed'));
  });
});

describe('개요 표의 앞섬/뒤처짐 칩', () => {
  const t = S.folder.sync;

  it('0 은 비우고 0 이 아닌 쪽만 칩으로 그린다', async () => {
    await mount();
    expect(cellsOf('a-even').sync.textContent).toBe('');
    expect(chipsOf('b-ahead')).toEqual([['outgoing', S.status.ahead(2), t.toPush(2)]]);
    expect(chipsOf('c-behind')).toEqual([['incoming', S.status.behind(3), t.toPull(3)]]);
    expect(chipsOf('d-both')).toEqual([
      ['outgoing', S.status.ahead(2), t.toPush(2)],
      ['incoming', S.status.behind(3), t.toPull(3)],
    ]);
  });

  it('칸 툴팁은 업스트림 기준으로 말하고, 갈라졌으면 그 사실을 적는다', async () => {
    await mount();
    expect(cellsOf('a-even').sync.title).toBe(t.even('origin/master'));
    expect(cellsOf('b-ahead').sync.title).toBe(t.compared('origin/master', t.toPush(2)));
    expect(cellsOf('c-behind').sync.title).toBe(t.compared('origin/master', t.toPull(3)));
    expect(cellsOf('d-both').sync.title).toBe(t.diverged('origin/feat/x', 2, 3));
    expect(cellsOf('i-unnamed').sync.title).toBe(t.compared(t.upstream, t.toPush(1)));
  });

  it('업스트림이 없거나 사라졌으면 글자로 적고, 분리 HEAD·오류 줄은 비운다', async () => {
    await mount();
    expect(cellsOf('e-none').sync.textContent).toBe(S.sidebar.noUpstream);
    expect(cellsOf('f-gone').sync.textContent).toBe(S.sidebar.gone);
    expect(cellsOf('f-gone').sync.title).toBe(S.folder.batch.upstreamGone);
    expect(cellsOf('g-detached').sync.textContent).toBe('');
    expect(cellsOf('h-error').sync.textContent).toBe('');
    for (const name of ['e-none', 'f-gone', 'g-detached', 'h-error']) {
      expect(chipsOf(name)).toEqual([]);
    }
  });
});
