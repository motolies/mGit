import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { HomeScreen } from '../features/home/HomeScreen';
import { useAppStore } from '../store';

const original = useAppStore.getState();
afterEach(() => {
  cleanup();
  useAppStore.setState(original, true);
});

/** 실제 저장 동작 대신 고정 여부만 바꾸어 목록 이동과 필터를 검증한다. */
function setup() {
  const select = vi.fn();
  useAppStore.setState({
    isOpening: false,
    recent: [
      { path: '/work/team', name: 'team', kind: 'folder', pinned: true, lastOpenedAt: 10 },
      { path: '/work/api', name: 'api', kind: 'repo', pinned: false, lastOpenedAt: 20 },
    ],
    sessions: { 7: { id: 7, kind: 'repo', name: 'api', path: '/work/api', parent: null } },
    sessionOrder: [7],
    activeSessionId: null,
    loadRecent: async () => {},
    setActiveSession: select,
    pinRecent: async (path, pinned) => {
      useAppStore.setState((s) => ({
        recent: s.recent.map((r) => (r.path === path ? { ...r, pinned } : r)),
      }));
    },
  });
  render(<HomeScreen />);
  return select;
}

it('즐겨찾기와 최근을 중복 없이 구분하고 종류 필터와 경로 검색을 적용한다', () => {
  setup();
  const favorites = screen.getByRole('region', { name: S.home.favorites });
  const recent = screen.getByRole('region', { name: S.home.recent });
  expect(within(favorites).getByText('team')).toBeTruthy();
  expect(within(recent).queryByText('team')).toBeNull();
  expect(within(recent).getByText(S.home.repo)).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox', { name: S.home.kindFilter }), {
    target: { value: 'repo' },
  });
  expect(screen.queryByText('team')).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: S.home.search }), {
    target: { value: '/missing' },
  });
  expect(screen.queryByText('api')).toBeNull();
  expect(screen.getAllByText(S.home.noMatches)).toHaveLength(2);
});

it('즐겨찾기 해제는 최근 구역으로 이동하고 열린 항목은 기존 탭을 선택한다', async () => {
  const select = setup();
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: `${S.home.unpin}: team` })),
  );
  expect(
    within(screen.getByRole('region', { name: S.home.favorites })).queryByText('team'),
  ).toBeNull();
  expect(
    within(screen.getByRole('region', { name: S.home.recent })).getByText('team'),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /api.*Git/ }));
  expect(select).toHaveBeenCalledExactlyOnceWith(7);
});

it('최근 폴더 항목은 루트가 저장소가 되었으면 저장소 탭으로, 아니거나 확인하지 못하면 폴더 탭으로 연다', async () => {
  setup();
  const openFolderAt = vi.fn(async () => {});
  const openRepositoryAt = vi.fn(async () => null);
  const probeRepoRoot = vi.fn();
  act(() =>
    useAppStore.setState((s) => ({
      openFolderAt,
      openRepositoryAt,
      client: { ...s.client, probeRepoRoot },
    })),
  );
  const click = () =>
    act(async () => {
      fireEvent.click(screen.getByTitle('/work/team'));
    });
  probeRepoRoot.mockResolvedValueOnce({ repository: true, gitignore: false });
  await click();
  expect(probeRepoRoot).toHaveBeenCalledWith('/work/team');
  expect(openRepositoryAt).toHaveBeenCalledExactlyOnceWith('/work/team');
  expect(openFolderAt).not.toHaveBeenCalled();
  probeRepoRoot.mockResolvedValueOnce({ repository: false, gitignore: false });
  await click();
  probeRepoRoot.mockRejectedValueOnce(new Error('dubious ownership'));
  await click();
  expect(openFolderAt).toHaveBeenCalledTimes(2);
  expect(openRepositoryAt).toHaveBeenCalledTimes(1);
});

it('같은 경로의 폴더 탭과 저장소 탭이 함께 있으면 항목과 종류가 같은 탭으로 간다', () => {
  const select = setup();
  act(() =>
    useAppStore.setState((s) => ({
      sessions: {
        5: { id: 5, kind: 'folder', name: 'api', path: '/work/api', parent: null },
        ...s.sessions,
      },
    })),
  );
  fireEvent.click(screen.getByTitle('/work/api'));
  expect(select).toHaveBeenCalledExactlyOnceWith(7);
});

it('첫 화면은 빈 목록 대신 열기에 초점을 주고 추가 작업을 Esc로 닫는다', () => {
  useAppStore.setState({
    recent: [],
    groups: [],
    loadRecent: async () => {},
    loadGroups: async () => {},
  });
  render(<HomeScreen />);
  expect(screen.queryByRole('region')).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: S.home.chooseDirectory }));
  const extra = screen.getByRole('button', { name: S.home.moreActions });
  fireEvent.click(extra);
  const dialog = screen.getByRole('dialog', { name: S.home.moreActions });
  expect(within(dialog).getAllByRole('button')).toHaveLength(5);
  fireEvent.keyDown(dialog, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(extra);
});
