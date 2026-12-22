// 폴더 탭을 같은 경로의 저장소 탭으로 바꾸기 (`reopenFolderAsRepo`): 성공하면 문서·탭 자리·고정이 옮겨지고, 취소·실패면 폴더
// 탭이 그대로인지 확인한다.

import {
  createNullClient,
  emptyRepoState,
  type IpcClient,
  type RepoOpened,
  type RepoRootProbe,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '../store/app-store';
import {
  EDITOR_TABS_SAVE_DELAY_MS,
  flushEditorTabSaves,
  readSavedEditorTabs,
} from '../store/editor-tabs-persist';
import { useFileCloseStore } from '../store/file-editor-close';
import { type EditorFile, fileEditors } from '../store/file-editor-store';
import { readPref } from '../store/prefs';
import { clearSessionRegistry, getFolderStore, getWorkspaceStore } from '../store/session-registry';
import { PREF_TAB_PINNED } from '../store/tab-order';
import { windowFields } from '../store/window-state';
import { fileViewDoc, fileViewDocId, OVERVIEW_DOC } from '../store/workspace-store';

const HEAD = 'a'.repeat(40);
const ROOT = '/notes';

/** 루트에 `.git` 이 생기면 저장소로 열리는 폴더와 늘 저장소인 `/r1`·`/r2` */
function fixture() {
  const repos = new Set(['/r1', '/r2']);
  let next = 1;
  /** 저장소 세션을 만든다 */
  const opened = (path: string): RepoOpened => ({
    session: next++,
    alreadyOpen: false,
    nestedRepos: [],
    superproject: null,
    info: {
      workTree: path,
      gitDir: `${path}/.git`,
      commonDir: `${path}/.git`,
      objectFormat: 'sha1',
      head: { state: 'attached', branch: 'main', oid: HEAD },
      commitGraph: { present: false },
      shallow: false,
    },
    state: emptyRepoState({ state: 'attached', branch: 'main', oid: HEAD }),
  });
  const client = {
    ...createNullClient(),
    openRepo: vi.fn(async (path: string) => {
      if (!repos.has(path)) throw { kind: 'notARepository', path };
      return opened(path);
    }),
    openFolder: vi.fn(async (path: string) => ({ session: next++, path, repos: [] })),
    folderProbeRoot: vi.fn(
      async (): Promise<RepoRootProbe> => ({ repository: repos.has(ROOT), gitignore: false }),
    ),
    initRepo: vi.fn(async (path: string) => {
      repos.add(path);
      return path;
    }),
    closeFolder: vi.fn(async () => {}),
    closeRepo: vi.fn(async () => {}),
    openTabsSet: vi.fn(async () => {}),
    fsReadEditableFile: async (_session: number, path: string) => ({
      kind: 'text' as const,
      text: 'saved\n',
      size: 6,
      fileKey: `key:${path}`,
      revision: 'r',
      lineEnding: 'lf' as const,
      bom: false,
    }),
    fsSaveFile: vi.fn(async () => ({ kind: 'failed' as const, message: 'denied' })),
  };
  const store = createAppStore({
    client: client as unknown as IpcClient,
    pickDirectory: async () => null,
  });
  return { store, client, repos };
}

type Fixture = ReturnType<typeof fixture>;

/** `/r1`, 일반 폴더, `/r2` 순서로 열고 폴더 탭을 활성으로 둔다. 폴더 탭의 세션 id 를 돌려준다 */
async function openThree({ store }: Fixture): Promise<number> {
  await store.getState().openPaths(['/r1', ROOT, '/r2']);
  const folder = store.getState().sessionOrder[1] ?? -1;
  store.getState().setActiveSession(folder);
  getWorkspaceStore(folder)?.getState().setOverviewAvailable(false);
  return folder;
}

const file = (path: string) => fileViewDoc({ path, name: path, repoPath: null, repoName: null });
const ws = (id: number | null) => getWorkspaceStore(id ?? -1)?.getState();
const docIds = (id: number | null) => ws(id)?.docs.map((d) => d.id);
/** 열린 탭의 종류와 경로 (순서대로) */
const tabs = ({ store }: Fixture) =>
  store.getState().sessionOrder.map((id) => {
    const meta = store.getState().sessions[id];
    return [meta?.kind, meta?.path];
  });
const UNCHANGED = [
  ['repo', '/r1'],
  ['folder', ROOT],
  ['repo', '/r2'],
];
const SWITCHED = [
  ['repo', '/r1'],
  ['repo', ROOT],
  ['repo', '/r2'],
];

/** 폴더 탭의 파일 하나를 열어 글자를 넣는다 (저장은 실패한다) */
async function draft({ client }: Fixture, session: number, path: string): Promise<EditorFile> {
  const doc = (await fileEditors.open(client as unknown as IpcClient, session, path)) as EditorFile;
  type(doc);
  return doc;
}

/** 문서 맨 앞에 글자를 넣는다 */
function type(doc: EditorFile) {
  fileEditors.update(doc, doc.state.update({ changes: { from: 0, insert: 'draft ' } }).state);
}

beforeEach(() => localStorage.clear());

afterEach(async () => {
  await fileEditors.discard();
  for (const doc of fileEditors.documents())
    for (const source of [...doc.sources.values()]) fileEditors.releaseSession(source.session);
  useFileCloseStore.setState({ pending: null });
  clearSessionRegistry();
});

describe('폴더 탭을 저장소 탭으로 바꾸기', () => {
  it('저장소를 만들면 같은 자리·고정에 저장소 탭이 열리고, 열린 파일(분할·미리보기 포함)과 보던 문서가 그대로다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    f.store.getState().setTabPinned(folder, true);
    f.store.getState().setTabPinned(f.store.getState().sessionOrder[1] ?? -1, true);
    const at = f.store.getState().sessionOrder.indexOf(folder);
    ws(folder)?.openDoc(file('a.md'), 'pinned');
    ws(folder)?.openDoc(file('docs/b.md'), 'pinned');
    ws(folder)?.openDoc(file('c.md'), 'preview');
    ws(folder)?.activateDoc(fileViewDocId('docs/b.md'));
    getWorkspaceStore(folder)
      ?.getState()
      .restoreSplit([file('side.md')], null, 30);

    const repo = await f.store.getState().reopenFolderAsRepo(folder, {
      branch: 'main',
      template: 'node',
    });

    expect(f.client.initRepo).toHaveBeenCalledExactlyOnceWith(ROOT, 'main', 'node');
    const state = f.store.getState();
    expect(repo).not.toBeNull();
    expect(state.sessionOrder.indexOf(repo ?? -1)).toBe(at);
    expect(state.sessionOrder).toHaveLength(3);
    expect(state.sessions[repo ?? -1]).toMatchObject({ kind: 'repo', path: ROOT, parent: null });
    expect(state.activeSessionId).toBe(repo);
    expect(state.tabPinned.has(repo ?? -1)).toBe(true);
    expect(state.tabPinned.has(folder)).toBe(false);
    expect(state.lastError).toBeNull();
    expect(docIds(repo)).toEqual(['a.md', 'docs/b.md', 'c.md'].map(fileViewDocId));
    expect(ws(repo)?.activeDocId).toBe(fileViewDocId('docs/b.md'));
    expect(ws(repo)?.docs[0]).toMatchObject({ path: 'a.md', repoPath: ROOT, repoName: 'notes' });
    expect(ws(repo)?.split?.docs.map((d) => d.id)).toEqual([fileViewDocId('side.md')]);
    expect(ws(repo)?.splitRatio).toBe(30);
    expect(f.client.closeFolder).toHaveBeenCalledExactlyOnceWith(folder);
    expect(getFolderStore(folder)).toBeUndefined();
    expect(getWorkspaceStore(folder)).toBeUndefined();
  });

  it('다시 열기는 저장소를 만들지 않고 전환하며, 저장한 탭 목록과 파일 탭 기록이 저장소 탭의 것으로 남는다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    ws(folder)?.openDoc(file('a.md'), 'pinned');
    flushEditorTabSaves();
    expect(readSavedEditorTabs(ROOT)?.files).toMatchObject([{ path: 'a.md', repoPath: null }]);
    f.repos.add(ROOT);
    const repo = await f.store.getState().reopenFolderAsRepo(folder);
    expect(repo).not.toBeNull();
    expect(f.client.initRepo).not.toHaveBeenCalled();
    expect(tabs(f)).toEqual(SWITCHED);
    await vi.waitFor(() =>
      expect(f.client.openTabsSet).toHaveBeenLastCalledWith(['/r1', ROOT, '/r2']),
    );
    expect(readPref(PREF_TAB_PINNED, null)).toEqual([]);
    // 폴더 탭을 닫으며 같은 경로의 기록을 지우지 않는다
    expect(readSavedEditorTabs(ROOT)).not.toBeNull();
    await new Promise((done) => setTimeout(done, EDITOR_TABS_SAVE_DELAY_MS + 50));
    expect(readSavedEditorTabs(ROOT)?.files).toMatchObject([{ path: 'a.md', repoPath: ROOT }]);
  });

  it('여는 도중 다른 탭으로 옮겼으면 보던 탭을 그대로 두고 뒤에서 바꾼다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    const other = f.store.getState().sessionOrder[2] ?? -1;
    const switching = f.store.getState().reopenFolderAsRepo(folder, {
      branch: 'main',
      template: null,
    });
    f.store.getState().setActiveSession(other);
    expect(await switching).not.toBeNull();
    expect(tabs(f)).toEqual(SWITCHED);
    expect(f.store.getState().activeSessionId).toBe(other);
  });

  it('같은 경로의 저장소 탭이 이미 열려 있으면 그 탭에 문서를 합치고 제자리에 둔다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    ws(folder)?.openDoc(file('a.md'), 'pinned');
    f.repos.add(ROOT);
    const repo = await f.store.getState().openRepositoryAt(ROOT);
    f.client.openRepo.mockImplementation(async () => ({
      ...(await fixture().client.openRepo('/r1')),
      session: repo ?? -1,
      alreadyOpen: true,
    }));
    f.store.getState().setActiveSession(folder);
    expect(await f.store.getState().reopenFolderAsRepo(folder)).toBe(repo);
    expect(tabs(f)).toEqual([
      ['repo', '/r1'],
      ['repo', '/r2'],
      ['repo', ROOT],
    ]);
    expect(f.store.getState().activeSessionId).toBe(repo);
    expect(docIds(repo)).toEqual([fileViewDocId('a.md')]);
  });

  it('저장하지 못한 초안의 확인을 취소하면 저장소를 만들지 않고 아무것도 바꾸지 않는다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    ws(folder)?.openDoc(file('a.md'), 'pinned');
    const doc = await draft(f, folder, 'a.md');
    const switching = f.store.getState().reopenFolderAsRepo(folder, {
      branch: 'main',
      template: null,
    });
    await vi.waitFor(() => expect(useFileCloseStore.getState().pending).not.toBeNull());
    useFileCloseStore.getState().choose('cancel');
    expect(await switching).toBeNull();
    expect(f.client.initRepo).not.toHaveBeenCalled();
    expect(tabs(f)).toEqual(UNCHANGED);
    expect(f.store.getState().activeSessionId).toBe(folder);
    expect(docIds(folder)).toEqual([fileViewDocId('a.md')]);
    expect(fileEditors.get(folder, 'a.md')).toBe(doc);
    expect(doc.dirty).toBe(true);
  });

  it('확인한 뒤 여는 동안 고친 초안은 저장소 탭에 이어진다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    ws(folder)?.openDoc(file('a.md'), 'pinned');
    const doc = (await fileEditors.open(
      f.client as unknown as IpcClient,
      folder,
      'a.md',
    )) as EditorFile;
    f.client.initRepo.mockImplementationOnce(async (path) => {
      type(doc);
      f.repos.add(path);
      return path;
    });
    const repo = await f.store.getState().reopenFolderAsRepo(folder, {
      branch: 'main',
      template: null,
    });
    expect(repo).not.toBeNull();
    expect(fileEditors.get(repo ?? -1, 'a.md')).toBe(doc);
    expect(fileEditors.get(folder, 'a.md')).toBeUndefined();
    expect(doc.dirty).toBe(true);
    expect(doc.state.doc.toString()).toBe('draft saved\n');
  });

  it('만든 뒤 열지 못하면 폴더 탭과 문서가 남고, 다시 열기 안내가 켜져 그것으로 재시도할 수 있다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    const notice = vi.fn();
    f.store.setState({ notice });
    ws(folder)?.openDoc(file('a.md'), 'pinned');
    f.client.openRepo.mockRejectedValueOnce(new Error('cannot open'));
    const init = { branch: 'main', template: null };
    expect(await f.store.getState().reopenFolderAsRepo(folder, init)).toBeNull();
    expect(tabs(f)).toEqual(UNCHANGED);
    expect(docIds(folder)).toEqual([fileViewDocId('a.md')]);
    expect(f.client.closeFolder).not.toHaveBeenCalled();
    expect(f.store.getState().lastError).toContain('cannot open');
    expect(notice).toHaveBeenCalledWith({ kind: 'error', title: S.folder.plain.createdNotOpened });
    expect(getFolderStore(folder)?.getState().rootIsRepo).toBe(true);

    const repo = await f.store.getState().reopenFolderAsRepo(folder);
    expect(f.client.initRepo).toHaveBeenCalledTimes(1);
    expect(tabs(f)).toEqual(SWITCHED);
    expect(docIds(repo)).toEqual([fileViewDocId('a.md')]);
    expect(f.store.getState().lastError).toBeNull();
  });

  it('깨진 .git 처럼 만들기를 거부하면 코어의 사유를 보이고 폴더 탭을 그대로 둔다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    f.client.openRepo.mockClear();
    f.client.initRepo.mockRejectedValueOnce({
      kind: 'internal',
      message: `이미 저장소입니다: ${ROOT}`,
    });
    const init = { branch: 'main', template: null };
    expect(await f.store.getState().reopenFolderAsRepo(folder, init)).toBeNull();
    expect(f.store.getState().lastError).toBe(`이미 저장소입니다: ${ROOT}`);
    expect(f.client.openRepo).not.toHaveBeenCalled();
    expect(tabs(f)).toEqual(UNCHANGED);
    expect(getFolderStore(folder)?.getState().rootIsRepo).toBe(false);
  });

  it('겹쳐 부른 요청은 한 번만 하고, 폴더 탭이 아니면 하지 않는다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    const init = { branch: 'main', template: null };
    const [first, second] = await Promise.all([
      f.store.getState().reopenFolderAsRepo(folder, init),
      f.store.getState().reopenFolderAsRepo(folder, init),
    ]);
    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(f.client.initRepo).toHaveBeenCalledTimes(1);
    expect(await f.store.getState().reopenFolderAsRepo(first ?? -1, init)).toBeNull();
  });

  it('다른 작업 창에 있던 폴더 탭은 그 창에서 바뀐다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    const other = f.store.getState().sessionOrder[0] ?? -1;
    f.store.setState((s) => ({
      rootWindows: { ...s.rootWindows, [folder]: 'w2' },
      backgroundWindows: { w2: { ...windowFields(s), activeSessionId: folder } },
      activeSessionId: other,
    }));
    f.repos.add(ROOT);
    const repo = await f.store.getState().reopenFolderAsRepo(folder);
    const state = f.store.getState();
    expect(repo).not.toBeNull();
    expect(state.rootWindows[repo ?? -1]).toBe('w2');
    expect(state.rootWindows[folder]).toBeUndefined();
    expect(state.backgroundWindows.w2?.activeSessionId).toBe(repo);
    expect(state.focusedWindow).toBe('main');
    expect(state.activeSessionId).toBe(other);
  });

  it('폴더 탭에서 연 하위 탭은 닫히지 않고 저장소 탭의 하위 탭이 된다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    f.repos.add(`${ROOT}/sub`);
    const child = await f.store.getState().openRepositoryAt(`${ROOT}/sub`, folder);
    f.repos.add(ROOT);
    const repo = await f.store.getState().reopenFolderAsRepo(folder);
    expect(f.store.getState().sessions[child ?? -1]?.parent).toBe(repo);
    expect(tabs(f)).toEqual([
      ['repo', '/r1'],
      ['repo', ROOT],
      ['repo', `${ROOT}/sub`],
      ['repo', '/r2'],
    ]);
  });

  it('개요처럼 파일이 아닌 문서는 옮기지 않는다', async () => {
    const f = fixture();
    const folder = await openThree(f);
    ws(folder)?.setOverviewAvailable(true);
    expect(docIds(folder)).toEqual([OVERVIEW_DOC.id]);
    f.repos.add(ROOT);
    const repo = await f.store.getState().reopenFolderAsRepo(folder);
    expect(docIds(repo)).toEqual([]);
  });
});

describe('새 저장소 만들기의 결과', () => {
  it('만들고 열었음, 만들었지만 열지 못함, 만들지 못함을 구분한다', async () => {
    const f = fixture();
    const notice = vi.fn();
    f.store.setState({ notice });
    const init = () => f.store.getState().initRepository('/new', 'main', null);
    expect(await init()).toBe('opened');
    expect(notice).not.toHaveBeenCalled();
    f.client.openRepo.mockRejectedValueOnce(new Error('cannot open'));
    expect(await init()).toBe('created');
    expect(notice).toHaveBeenCalledWith({ kind: 'error', title: S.folder.plain.createdNotOpened });
    expect(f.store.getState().lastError).toContain('cannot open');
    f.client.initRepo.mockRejectedValueOnce({ kind: 'internal', message: 'no' });
    expect(await init()).toBe('failed');
    expect(f.store.getState().lastError).toBe('no');
  });
});
