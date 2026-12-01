// 폴더 push 거부 선택지: 거부된 저장소만 모아 병합·리베이스 후 푸시를 묻고, 고른 저장소만 다시 보낸다. 다른 실패는
// 묻지 않으며, 취소·탭 이동·편집기 초안이면 아무것도 하지 않는다.

import { EditorState } from '@codemirror/state';
import {
  type BatchOp,
  type BatchResult,
  createNullClient,
  type FolderSettings,
  type IpcClient,
  type PushRejected,
  type RepoResult,
  type RepoSummary,
} from '@mgit/ipc';
import { S } from '@mgit/ui';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { rewritesWorkTree } from '../features/folder/batch-drafts';
import { batchNotice, batchSummary, repoResultState } from '../features/folder/batch-report';
import { retryModeOf } from '../features/folder/batch-retry';
import { FolderBatchBar, useFolderBatchFlows } from '../features/folder/FolderBatchBar';
import {
  pullPushRequest,
  rejectedKey,
  rejectedNotice,
  rejectedRows,
  resolveRejectedPush,
} from '../features/folder/push-rejected-flow';
import { TaskHistoryPanel } from '../features/folder/TaskHistoryPanel';
import { useAppStore } from '../store';
import { type EditorFile, fileEditors } from '../store/file-editor-store';
import { createFolderStore } from '../store/folder-store';
import { clearSessionRegistry, disposeFolder, registerFolder } from '../store/session-registry';
import { installDialogStub, removeDialogStub, tick } from './dialog-stub';

beforeAll(installDialogStub);
afterAll(removeDialogStub);
afterEach(() => {
  cleanup();
  clearSessionRegistry();
  vi.restoreAllMocks();
});

const ID = 97;
const ROOT = '/f';
const NAMES = ['api', 'auth', 'web'];
const pathOf = (name: string) => `${ROOT}/${name}`;
const t = S.folder.batch;
const r = S.folder.pushRejected;
const RAW =
  'To https://h/r.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs';

const SETTINGS: FolderSettings = {
  exclude: [],
  pullMode: 'ffOnly',
  concurrency: 4,
  autoRefreshSecs: 0,
  worktreeRoot: null,
};

/** 보낼 commit 이 하나 있는 저장소 요약 */
function summary(name: string): RepoSummary {
  return {
    path: pathOf(name),
    name,
    kind: 'standalone',
    color: 0,
    branch: 'main',
    detached: false,
    changed: 0,
    conflicted: 0,
    ahead: 1,
    behind: 0,
    op: null,
    lastFetch: null,
    error: null,
    upstream: 'origin/main',
    pushTarget: 'origin/main',
  };
}

/** 저장소 결과 한 줄 */
function row(name: string, extra: Partial<RepoResult> = {}): RepoResult {
  return { path: pathOf(name), name, ok: true, skipped: null, message: '', ...extra };
}

/** 거부된 저장소의 결과 */
function rejected(
  name: string,
  state: Partial<PushRejected> = {},
  extra: Partial<RepoResult> = {},
): RepoResult {
  return row(name, {
    ok: false,
    message: RAW,
    pushRejected: {
      branch: 'main',
      upstream: 'refs/remotes/origin/main',
      blocked: null,
      mergeCommits: 0,
      uncommitted: false,
      ...state,
    },
    ...extra,
  });
}

/** 결과 (수는 줄에서 센다) */
function result(rows: RepoResult[], label = '일괄 푸시'): BatchResult {
  return {
    label,
    results: rows,
    succeeded: rows.filter((x) => x.ok && !x.skipped).length,
    skipped: rows.filter((x) => x.skipped && !x.cancelled).length,
    failed: rows.filter((x) => !x.ok).length,
    cancelled: rows.filter((x) => x.cancelled).length,
  };
}

/** 저장소의 편집기 초안 */
function draftIn(name: string): EditorFile {
  return {
    dirty: true,
    mutationLocked: true,
    imageEpoch: 0,
    bom: false,
    lineEnding: 'lf',
    state: EditorState.create({ doc: 'draft' }),
    sources: new Map([
      [String(ID), { client: createNullClient(), session: ID, path: `${name}/a.ts` }],
    ]),
  } as unknown as EditorFile;
}

/** 탭을 옮겨도 남아 있는 진입점 (툴바·단축키처럼 흐름을 앱 뿌리에 둔 화면) */
function AlwaysMounted() {
  const flows = useFolderBatchFlows();
  return (
    <>
      <button type="button" onClick={() => void flows.push()}>
        {t.push}
      </button>
      {flows.dialogs.element}
    </>
  );
}

/** 폴더 탭을 등록하고 일괄 줄(또는 준 화면)을 그린다. 일괄 작업은 `results` 를 차례로 돌려준다 */
async function mount(
  results: (BatchResult | (() => Promise<BatchResult>))[],
  screenOf: ReactElement = <FolderBatchBar />,
) {
  const queue = [...results];
  const folderBatch = vi.fn<IpcClient['folderBatch']>(async () => {
    const next = queue.shift() ?? result([]);
    return typeof next === 'function' ? next() : next;
  });
  const client: IpcClient = {
    ...createNullClient(),
    folderSummaries: async () => NAMES.map(summary),
    folderSettings: async () => SETTINGS,
    folderBatch,
  };
  const store = createFolderStore(
    {
      session: ID,
      path: ROOT,
      repos: NAMES.map((name) => ({ path: pathOf(name), kind: 'standalone' as const })),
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
  act(() => store.setState({ summaries: NAMES.map(summary) }));
  render(screenOf);
  return { store, folderBatch };
}

const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]');
/** 열린 대화상자를 제출한다 */
async function submit() {
  act(() => fireEvent.submit(dialog()?.querySelector('form') as HTMLFormElement));
  await tick();
}
/** 단추를 누른다 */
async function press(name: string) {
  act(() => fireEvent.click(screen.getByRole('button', { name })));
  await tick();
}
/** push 확인창까지 확인해 첫 일괄 push 를 돌린다 */
async function pushAll() {
  await press(t.push);
  await submit();
}
/** 거부 대화상자의 줄: [글자 전체, 체크, 꺼짐] */
const rows = () =>
  within(dialog() as HTMLElement)
    .getAllByRole<HTMLInputElement>('checkbox')
    .map((x) => [x.closest('label')?.textContent, x.checked, x.disabled]);
const direction = (name: string) => t.pushDirection(name, 'main', 'origin/main');
const toasts = () => useAppStore.getState().toasts;
/** 합칠 방식을 고른다 */
function choose(mode: 'merge' | 'rebase') {
  const select = within(dialog() as HTMLElement).getByRole('combobox', { name: r.mode });
  act(() => fireEvent.change(select, { target: { value: mode } }));
}
const targetOf = (name: string) => ({
  path: pathOf(name),
  branch: 'main',
  upstream: 'refs/remotes/origin/main',
});

describe('push 확인창의 받을 커밋', () => {
  /** push 확인창의 설명 */
  const message = async (of: RepoSummary[]) => {
    const { store } = await mount([]);
    act(() => store.setState({ summaries: of }));
    await press(t.push);
    const text = dialog()?.querySelector('p')?.textContent ?? '';
    const labels = rows().map(([label]) => label);
    cleanup();
    clearSessionRegistry();
    return { text, labels };
  };

  it('받을 커밋이 있는 줄에 수를, 설명에 거부될 수 있다는 안내를 보인다. 없으면 안내도 없다', async () => {
    const some = await message([{ ...summary('api'), behind: 2 }, summary('auth')]);
    expect(some.labels.slice(0, 2)).toEqual([
      `${direction('api')}${t.pushCommits(1)} · ${t.pushIncoming(2)}`,
      `${direction('auth')}${t.pushCommits(1)}`,
    ]);
    expect(some.text.split('\n')).toContain(t.pushIncomingNote);
    expect((await message([summary('api')])).text).not.toContain(t.pushIncomingNote);
  });
});

describe('거부된 저장소만 묻는다', () => {
  it('결과를 먼저 알리고, 성공한 저장소와 다른 실패는 빼고 거부된 저장소만 체크 목록으로 보인다. 기본은 병합이다', async () => {
    const { folderBatch } = await mount([
      result([
        row('api'),
        rejected('auth', { mergeCommits: 2, uncommitted: true }),
        row('web', { ok: false, message: ' ! [remote rejected] main -> main (hook declined)' }),
      ]),
    ]);
    await pushAll();
    expect(toasts().map((x) => [x.kind, x.title])).toEqual([['error', '일괄 푸시']]);
    const open = dialog() as HTMLDialogElement;
    expect(open.querySelector('h2')?.textContent).toBe(r.title(1));
    expect(rows()).toEqual([
      [`${direction('auth')}${r.mergeCommits(2)} · ${r.uncommitted}`, true, false],
    ]);
    const select = within(open).getByRole<HTMLSelectElement>('combobox', { name: r.mode });
    expect([select.value, [...select.options].map((o) => o.textContent)]).toEqual([
      'merge',
      [S.dialog.mergeThenPush, S.dialog.rebaseThenPush],
    ]);
    expect(open.querySelector('p')?.textContent).toBe(
      [r.message, S.dialog.pullMergeNote, S.dialog.pullRebaseNote, S.dialog.pullAutostashNote].join(
        '\n',
      ),
    );
    // 강제 push 는 없다
    expect(open.textContent).not.toContain('force');
    expect(
      within(open)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([S.confirm.cancel, r.run]);
    expect(folderBatch).toHaveBeenCalledTimes(1);
  });

  it('취소하면 아무것도 하지 않는다', async () => {
    const { folderBatch } = await mount([result([row('api'), rejected('auth')])]);
    await pushAll();
    await press(S.confirm.cancel);
    expect(dialog()).toBeNull();
    expect(folderBatch).toHaveBeenCalledTimes(1);
  });

  it('확인하면 체크한 저장소만 고른 방식으로 넘긴다 (성공한 저장소는 다시 보내지 않는다)', async () => {
    const { folderBatch } = await mount([
      result([row('api'), rejected('auth'), rejected('web')]),
      result([row('web', { integration: 'clean' })], '일괄 리베이스 후 푸시'),
    ]);
    await pushAll();
    const auth = within(dialog() as HTMLElement).getAllByRole('checkbox')[0] as HTMLElement;
    act(() => fireEvent.click(auth));
    choose('rebase');
    await submit();
    expect(folderBatch).toHaveBeenCalledTimes(2);
    expect(folderBatch).toHaveBeenLastCalledWith(
      ID,
      { kind: 'pullPush', mode: 'rebase', targets: [targetOf('web')] },
      [pathOf('web')],
    );
    // 다시 거부되지 않았으니 끝난다
    expect(dialog()).toBeNull();
    expect(toasts().map((x) => x.title)).toEqual(['일괄 푸시', '일괄 리베이스 후 푸시']);
  });

  it('하나도 체크하지 않으면 확인이 꺼진다 (빈 목록이 전부로 가지 않게)', async () => {
    const { folderBatch } = await mount([result([rejected('auth')])]);
    await pushAll();
    act(() => fireEvent.click(within(dialog() as HTMLElement).getByRole('checkbox')));
    expect(
      within(dialog() as HTMLElement).getByRole<HTMLButtonElement>('button', { name: r.run })
        .disabled,
    ).toBe(true);
    await submit();
    expect(folderBatch).toHaveBeenCalledTimes(1);
  });

  it('합칠 수 없는 저장소는 사유와 함께 꺼진 칸이고, 모두 그러면 확인이 꺼진다', async () => {
    await mount([
      result([rejected('api', { blocked: '푸시 대상이 업스트림과 다릅니다.' }), rejected('web')]),
    ]);
    await pushAll();
    expect(rows()).toEqual([
      [`${direction('api')}푸시 대상이 업스트림과 다릅니다.`, false, true],
      [direction('web'), true, false],
    ]);
    cleanup();
    clearSessionRegistry();
    await mount([result([rejected('api', { blocked: '진행 중' })])]);
    await pushAll();
    const open = within(dialog() as HTMLElement);
    expect(open.getByRole<HTMLButtonElement>('button', { name: r.run }).disabled).toBe(true);
    expect(open.getByText(S.folder.integration.noneEligible)).toBeTruthy();
  });

  it('거부된 저장소가 없으면(모두 성공, 서버 거부·인증 같은 다른 실패, 실행하지 못함) 묻지 않는다', async () => {
    const results: BatchResult[] = [
      result([row('api'), row('auth'), row('web')]),
      result([row('api', { ok: false, message: 'fatal: Authentication failed' })]),
    ];
    const { folderBatch } = await mount([
      ...results,
      async () => {
        throw new Error('닫힘');
      },
    ]);
    for (let i = 1; i <= 3; i += 1) {
      await pushAll();
      expect(dialog()).toBeNull();
      expect(folderBatch).toHaveBeenCalledTimes(i);
    }
  });
});

describe('리베이스 경고', () => {
  it('방식이 리베이스이고 체크한 저장소에 병합 커밋이 있을 때만, 그 저장소 이름과 함께 보인다', async () => {
    await mount([result([rejected('api', { mergeCommits: 1 }), rejected('web')])]);
    await pushAll();
    const open = dialog() as HTMLDialogElement;
    const warning = () => open.querySelector('p[role="status"]')?.textContent ?? null;
    expect(warning()).toBeNull();
    choose('rebase');
    expect(warning()).toBe(r.rebaseNotice('api'));
    act(() => fireEvent.click(within(open).getAllByRole('checkbox')[0] as HTMLElement));
    expect(warning()).toBeNull();
    act(() => fireEvent.click(within(open).getAllByRole('checkbox')[0] as HTMLElement));
    choose('merge');
    expect(warning()).toBeNull();
  });

  it('커밋하지 않은 변경이 있는 저장소가 없으면 보관 안내가 없다', async () => {
    await mount([result([rejected('api')])]);
    await pushAll();
    expect(dialog()?.querySelector('p')?.textContent).not.toContain(S.dialog.pullAutostashNote);
  });
});

describe('다시 거부', () => {
  it('합친 뒤 또 거부되면 그 저장소만 다시 묻고, 취소하면 끝난다 (저절로 되풀이하지 않는다)', async () => {
    const { folderBatch } = await mount([
      result([rejected('auth'), rejected('web')]),
      result([
        row('auth', { integration: 'clean' }),
        rejected('web', { mergeCommits: 1 }, { integration: 'clean' }),
      ]),
    ]);
    await pushAll();
    await submit();
    expect(folderBatch).toHaveBeenCalledTimes(2);
    expect(rows()).toEqual([[`${direction('web')}${r.mergeCommits(1)}`, true, false]]);
    await press(S.confirm.cancel);
    expect(dialog()).toBeNull();
    expect(folderBatch).toHaveBeenCalledTimes(2);
  });
});

describe('대화상자를 띄우지 않는 때', () => {
  it('push 하는 동안 다른 탭으로 옮겼거나 폴더 탭을 닫았으면 묻지 않는다', async () => {
    for (const leave of [
      () => useAppStore.setState({ activeSessionId: 1 }),
      () => disposeFolder(ID),
    ]) {
      let finish: (value: BatchResult) => void = () => {};
      const { folderBatch } = await mount(
        [
          () =>
            new Promise<BatchResult>((resolve) => {
              finish = resolve;
            }),
        ],
        <AlwaysMounted />,
      );
      await pushAll();
      act(() => leave());
      await act(async () => finish(result([rejected('auth')])));
      await tick();
      expect(dialog()).toBeNull();
      expect(folderBatch).toHaveBeenCalledTimes(1);
      cleanup();
      clearSessionRegistry();
    }
  });

  it('대화상자를 띄운 뒤 다른 탭으로 옮겼으면 확인이 와도 실행하지 않는다', async () => {
    const run = vi.fn(async () => null);
    const asked = { [rejectedKey(pathOf('auth'))]: true, mode: 'merge' };
    const prompt = vi.fn(async () => asked);
    const flow = (ready: boolean[]) =>
      resolveRejectedPush(
        { prompt, run, ready: () => ready.shift() ?? false, drafted: () => false },
        result([rejected('auth')]),
      );
    await flow([true, false]);
    expect([prompt.mock.calls.length, run.mock.calls.length]).toEqual([1, 0]);
    await flow([false]);
    expect([prompt.mock.calls.length, run.mock.calls.length]).toEqual([1, 0]);
    await flow([true, true]);
    expect([prompt.mock.calls.length, run.mock.calls.length]).toEqual([2, 1]);
  });
});

describe('편집기 초안', () => {
  it('초안이 있는 저장소는 꺼진 칸이고, 띄운 뒤 생긴 초안은 실행하지 않고 알린다', async () => {
    const docs = vi.spyOn(fileEditors, 'documents').mockReturnValue([draftIn('api')]);
    const { folderBatch } = await mount([result([rejected('api'), rejected('web')])]);
    await pushAll();
    expect(rows()).toEqual([
      [`${direction('api')}${S.folder.integration.pendingEditor}`, false, true],
      [direction('web'), true, false],
    ]);
    docs.mockReturnValue([draftIn('web')]);
    await submit();
    expect(folderBatch).toHaveBeenCalledTimes(1);
    expect(toasts().at(-1)).toMatchObject({
      kind: 'error',
      title: t.draftsBlockedTitle,
      message: t.draftsBlocked('web'),
    });
  });

  it('합치고 다시 push 는 작업 트리를 바꾸는 작업이다', () => {
    const op: BatchOp = { kind: 'pullPush', mode: 'merge', targets: [targetOf('api')] };
    expect(rewritesWorkTree(op, 'main')).toBe(true);
  });
});

describe('순수 함수', () => {
  const drafted = (path: string) => path === pathOf('auth');

  it('줄: 거부된 저장소만, 업스트림은 짧게, 초안이 있으면 그 사유', () => {
    const list = rejectedRows(
      result([row('api'), rejected('auth'), rejected('web', { blocked: 'x', mergeCommits: 3 })]),
      drafted,
    );
    expect(list).toEqual([
      {
        path: pathOf('auth'),
        name: 'auth',
        branch: 'main',
        upstream: 'refs/remotes/origin/main',
        reason: S.folder.integration.pendingEditor,
        mergeCommits: 0,
        uncommitted: false,
      },
      {
        path: pathOf('web'),
        name: 'web',
        branch: 'main',
        upstream: 'refs/remotes/origin/main',
        reason: 'x',
        mergeCommits: 3,
        uncommitted: false,
      },
    ]);
    // 취소돼 건너뛴 저장소의 표시는 거부로 보지 않는다
    expect(
      rejectedRows(
        result([rejected('web', {}, { ok: true, skipped: '취소', cancelled: true })]),
        drafted,
      ),
    ).toEqual([]);
  });

  it('요청: 꺼진 줄은 체크돼 있어도 빼고, 남는 것이 없으면 null', () => {
    const list = rejectedRows(
      result([rejected('api', { blocked: 'x' }), rejected('web')]),
      () => false,
    );
    const all = { [rejectedKey(pathOf('api'))]: true, [rejectedKey(pathOf('web'))]: true };
    expect(pullPushRequest(list, { ...all, mode: 'merge' })).toEqual({
      op: { kind: 'pullPush', mode: 'merge', targets: [targetOf('web')] },
      paths: [pathOf('web')],
    });
    expect(pullPushRequest(list, { [rejectedKey(pathOf('api'))]: true, mode: 'merge' })).toBeNull();
    expect(rejectedNotice(list, { ...all, mode: 'rebase' })).toBeNull();
  });
});

describe('결과 글자', () => {
  it('거부는 git 원문 대신 짧은 사유로 알리고, 원문은 결과에 남는다', () => {
    const r1 = result([row('api'), rejected('auth')]);
    expect(repoResultState(rejected('auth'))).toBe(r.rejected);
    expect(batchNotice(r1)).toEqual({
      kind: 'error',
      title: '일괄 푸시',
      message: [t.result(1, 0, 1), `auth: ${r.rejected}`].join('\n'),
    });
    expect(r1.results[1]?.message).toBe(RAW);
  });

  it('합쳤지만 push 하지 못한 것·다시 거부·되돌리기 충돌·취소를 그냥 실패로 뭉개지 않는다', () => {
    const list = [
      row('api', { integration: 'clean' }),
      rejected('auth', {}, { integration: 'clean' }),
      row('web', { ok: false, integration: 'clean', message: ' ! [remote rejected] x' }),
      row('x', { ok: false, integration: 'restoreConflicts', message: '푸시하지 않았습니다.' }),
      row('y', { ok: false, integration: 'conflicts', message: '푸시하지 않았습니다.' }),
      row('z', { integration: 'clean', cancelled: true, skipped: '취소해 푸시하지 않았습니다.' }),
    ];
    expect(list.map(repoResultState)).toEqual([
      t.ok,
      r.rejectedAgain,
      r.notPushed,
      r.restoreConflicts,
      S.folder.integration.conflicts,
      '취소해 푸시하지 않았습니다.',
    ]);
    const all = result(list);
    expect(batchSummary(all)).toBe(t.withCancelled(S.folder.integration.result(1, 0, 2, 0, 2), 1));
    expect(batchNotice(all).message.split('\n').slice(1)).toEqual([
      `auth: ${r.rejectedAgain}`,
      `web: ${r.notPushed} ·  ! [remote rejected] x`,
      `x: ${r.restoreConflicts} · 푸시하지 않았습니다.`,
      `y: ${S.folder.integration.conflicts} · 푸시하지 않았습니다.`,
      'z: 취소해 푸시하지 않았습니다.',
    ]);
  });
});

describe('다시 실행', () => {
  it('합치고 다시 push 의 실패한 저장소는 push 확인창을 다시 연다', async () => {
    const op: BatchOp = { kind: 'pullPush', mode: 'merge', targets: [targetOf('web')] };
    expect(retryModeOf(op)).toBe('confirm');
    const { store, folderBatch } = await mount([]);
    cleanup();
    act(() =>
      store.setState({
        taskHistory: [
          {
            id: 1,
            kind: 'batch',
            label: 'x',
            startedAt: 0,
            finishedAt: 0,
            result: result([row('web', { ok: false, integration: 'conflicts' })]),
            error: null,
            request: { op, repos: [pathOf('web')] },
          },
        ],
      }),
    );
    render(<TaskHistoryPanel />);
    await press(S.folder.history.retryFailed(1));
    expect(dialog()?.querySelector('h2')?.textContent).toBe(t.pushTitle);
    expect(rows().map(([label]) => label)).toEqual([`${direction('web')}${t.pushCommits(1)}`]);
    expect(folderBatch).not.toHaveBeenCalled();
  });
});
