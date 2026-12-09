import { beforeEach, describe, expect, it } from 'vitest';
import { type IpcClient, toIpcError } from '../client';
import { createMockClient } from '../mock/mock-client';
import {
  createMockRecorder,
  mockBatchLabel,
  mockFolderBatch,
  mockIndexCommand,
} from '../mock/mock-console';
import { mockReason } from '../mock/mock-l10n';
import { createMockScene, type MockFolderData, setMockFolderEntries } from '../mock/mock-workspace';
import type { CommandLogRecord, SessionEvent } from '../types';

/** 폴더 장면을 열고 저장소 경로·폴더 이벤트를 준다 */
async function folderScene() {
  const client: IpcClient = createMockClient({ rows: 200, scene: 'folder', progressIntervalMs: 0 });
  const [path = ''] = await client.takeStartupPaths();
  const events: SessionEvent[] = [];
  const { session: folder } = await client.openFolder(path, (e) => events.push(e));
  const repo = (name: string) => `${path}/${name}`;
  return { client, folder, repo, events };
}

/** 받은 폴더 콘솔 이벤트를 (대표 경로, 기록) 으로 */
function logged(events: readonly SessionEvent[]): { repo: string; record: CommandLogRecord }[] {
  return events.flatMap((e) =>
    e.type === 'folderCommandLogged' ? [{ repo: e.repo, record: e.record }] : [],
  );
}

/** 기록을 (저장소 이름, 명령줄, 종료 코드) 로 */
function brief(rows: { repo: string; record: CommandLogRecord }[]): [string, string, number][] {
  return rows.map(({ repo, record }) => [
    repo.split('/').pop() ?? repo,
    record.args.join(' '),
    record.status ?? -1,
  ]);
}

beforeEach(() => {
  const g = globalThis as { __mgitMockCalls?: unknown; __mgitMockBatches?: unknown };
  g.__mgitMockCalls = {};
  g.__mgitMockBatches = [];
});

describe('목의 명령 기록 재료 (W19 ②)', () => {
  it('기록은 쓰기 명령이고 번호는 10001 부터 오르며 시작 시각은 끝난 시각 − 걸린 시간이다', () => {
    const record = createMockRecorder(() => 50_000);
    const a = record('/r', { args: ['push'], status: 1, stderr: 'x', elapsedMs: 900 });
    const b = record('/r', { args: ['fetch'], status: 0, stderr: '', elapsedMs: 10 });
    expect(a).toEqual({
      id: 10_001,
      args: ['push'],
      cwd: '/r',
      startedAt: 49_100,
      elapsedMs: 900,
      status: 1,
      stderrTail: 'x',
      isWrite: true,
      cancelled: false,
    });
    expect(b.id).toBe(10_002);
  });

  it('stage·unstage 의 인자는 코어 index_write 와 같고, 건너뛴 충돌이 있으면 stdin 꼴, 돌리지 않았으면 없다', () => {
    const paths = { kind: 'paths' as const, paths: ['a b.txt', 'dir'] };
    expect(mockIndexCommand('stage', paths, { ran: true, skipped: [] })?.args).toEqual([
      'add',
      '-A',
      '--',
      'a b.txt',
      'dir',
    ]);
    expect(mockIndexCommand('unstage', { kind: 'all' }, { ran: true, skipped: [] })?.args).toEqual([
      'restore',
      '--staged',
      '--',
      ':(literal).',
    ]);
    expect(mockIndexCommand('unstage', paths, { ran: true, skipped: [] })?.args).toEqual([
      'restore',
      '--staged',
      '--',
      ':(literal)a b.txt',
      ':(literal)dir',
    ]);
    expect(
      mockIndexCommand('stage', paths, {
        ran: true,
        skipped: [{ path: 'dir/c', reason: 'unmerged' }],
      })?.args,
    ).toEqual(['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul']);
    expect(mockIndexCommand('stage', paths, { ran: false, skipped: [] })).toBeNull();
  });

  it('일괄 작업 라벨은 코어 BatchOp::label 과 같다', () => {
    expect(mockBatchLabel({ kind: 'fetch', prune: true })).toBe('일괄 fetch');
    expect(
      mockBatchLabel({
        kind: 'createBranch',
        name: 'x',
        checkout: false,
        startPoint: 'refs/remotes/origin/main',
      }),
    ).toBe('일괄 branch 만들기: x (origin/main 에서)');
    expect(mockBatchLabel({ kind: 'checkoutRemote', remote: 'origin', branch: 'dev' })).toBe(
      '일괄 checkout: origin/dev',
    );
    expect(mockBatchLabel({ kind: 'updateBranch', name: 'development' })).toBe(
      '일괄 업데이트: development',
    );
    expect(mockBatchLabel({ kind: 'renameBranch', from: 'a', to: 'b' })).toBe(
      '일괄 이름 바꾸기: a → b',
    );
  });
});

describe('folder 장면의 일괄 이름 바꾸기', () => {
  it('branch 가 있는 저장소는 branch -m, 없는 저장소는 건너뛴다. 브랜치 목록·요약이 새 이름이 된다', async () => {
    const { client, folder, repo, events } = await folderScene();
    const before = await client.folderBranches(folder, []);
    const had = before.branches
      .find((b) => !b.remote && b.name === 'staging')
      ?.repos.map((r) => r.path);
    expect(had?.length).toBeGreaterThan(0);
    const result = await client.folderBatch(
      folder,
      { kind: 'renameBranch', from: 'staging', to: 'release/staging' },
      [],
    );
    expect(result.label).toBe('일괄 이름 바꾸기: staging → release/staging');
    for (const r of result.results) {
      if (had?.includes(r.path)) {
        expect(r.ok && r.skipped === null, r.name).toBe(true);
      } else if (r.ok) {
        expect(r.skipped, r.name).toBe('branch 없음');
      }
    }
    const lines = brief(logged(events)).filter(([, line]) => line.startsWith('branch -m'));
    expect(lines.map(([, line]) => line)).toContain(
      'branch -m --end-of-options staging release/staging',
    );
    const after = await client.folderBranches(folder, []);
    expect(after.branches.some((b) => !b.remote && b.name === 'staging')).toBe(false);
    expect(
      after.branches
        .find((b) => !b.remote && b.name === 'release/staging')
        ?.repos.map((r) => r.path),
    ).toEqual(had);
    // 그 branch 가 현재인 저장소의 요약도 새 이름이다
    const [web] = await client.folderSummaries(folder, [repo('web-console')]);
    expect(web?.branch).toBe('release/staging');
  });

  it('새 이름이 이미 있는 저장소는 건너뛰고 아무것도 바꾸지 않는다', async () => {
    const { client, folder, repo } = await folderScene();
    const result = await client.folderBatch(
      folder,
      { kind: 'renameBranch', from: 'development', to: 'main' },
      [repo('api-gateway')],
    );
    expect(result.results.map((r) => [r.name, r.skipped])).toEqual([
      ['api-gateway', '새 이름이 이미 있음: main'],
    ]);
    const after = await client.folderBranches(folder, []);
    expect(
      after.branches.find((b) => !b.remote && b.name === 'development')?.repos.map((r) => r.path),
    ).toContain(repo('api-gateway'));
  });
});

describe('folder 장면의 branch 업데이트와 pull 결과 (BR-09)', () => {
  /** 브랜치 목록에서 그 저장소의 로컬 branch 의 behind */
  async function behindOf(client: IpcClient, folder: number, branch: string, repo: string) {
    const list = await client.folderBranches(folder, []);
    return list.branches
      .find((b) => !b.remote && b.name === branch)
      ?.repos.find((r) => r.path === repo)?.behind;
  }

  it('업데이트: 뒤처진 branch 는 옮기고(moved) ↓ 가 0 이 된다. 최신·갈라짐·워크트리·실패는 저장소별로 나온다', async () => {
    const { client, folder, repo, events } = await folderScene();
    expect(await behindOf(client, folder, 'development', repo('api-gateway'))).toBe(54);
    const result = await client.folderBatch(
      folder,
      { kind: 'updateBranch', name: 'development' },
      [],
    );
    expect(result.label).toBe('일괄 업데이트: development');
    const by = (name: string) => result.results.find((r) => r.name === name);
    // api-gateway: 현재 branch 이고 깨끗하다 → 업스트림만 fetch 하고 merge --ff-only
    expect(by('api-gateway')?.moved).toMatchObject({ branch: 'development', commits: 54 });
    expect(by('auth-service')?.moved?.commits).toBe(0);
    expect(by('design-system')?.moved?.commits).toBe(0);
    // 워크트리에서 보면 development 는 원 저장소에서 checkout 중이다
    expect(by('design-system-hotfix')?.skipped).toBe(
      `다른 워크트리에서 checkout 중 (${repo('design-system')})`,
    );
    expect(by('infra-scripts')?.ok).toBe(false);
    const lines = brief(logged(events)).filter(([name]) => name === 'api-gateway');
    expect(lines.map(([, line]) => line.split(' ').slice(0, 2).join(' '))).toEqual([
      'fetch --end-of-options',
      'merge --ff-only',
    ]);
    expect(lines[0]?.[1]).toContain('+refs/heads/development:refs/remotes/origin/development');
    // 옮긴 branch 는 브랜치 목록·요약에서 ↓ 0
    expect(await behindOf(client, folder, 'development', repo('api-gateway'))).toBe(0);
    const [summary] = await client.folderSummaries(folder, [repo('api-gateway')]);
    expect(summary?.behind).toBe(0);
    // 다시 하면 이미 최신
    const again = await client.folderBatch(folder, { kind: 'updateBranch', name: 'development' }, [
      repo('api-gateway'),
    ]);
    expect(again.results[0]?.moved?.commits).toBe(0);
  });

  it('업데이트: 갈라진 branch·더티한 현재 branch·없는 branch 는 건너뛴다', async () => {
    const { client, folder, repo } = await folderScene();
    const staging = await client.folderBatch(folder, { kind: 'updateBranch', name: 'staging' }, [
      repo('web-console'),
      repo('api-gateway'),
      repo('auth-service'),
    ]);
    expect(staging.results.map((r) => [r.name, r.skipped, r.moved?.commits ?? null])).toEqual([
      ['api-gateway', null, 0],
      ['auth-service', 'branch 없음', null],
      // web-console 은 staging 이 현재 branch 이고 변경이 있다 (더티 검사가 갈라짐 판정보다 먼저)
      ['web-console', '커밋하지 않은 변경이 있음', null],
    ]);
  });

  it('원격 브랜치 checkout: 그 원격 branch 만 fetch 한 뒤 뒤처진 현재 branch 는 merge --ff-only, 이미 그 branch 여도 건너뛰지 않는다', async () => {
    const { client, folder, repo, events } = await folderScene();
    const result = await client.folderBatch(
      folder,
      { kind: 'checkoutRemote', remote: 'origin', branch: 'development' },
      [],
    );
    const rows = result.results.map((r) => [
      r.name,
      r.ok,
      r.skipped ?? null,
      r.moved?.commits ?? null,
      r.note ?? null,
    ]);
    // api-gateway: development 가 현재 branch 이고 뒤처졌다. 예전처럼 "이미 그 branch" 로 건너뛰지 않는다
    expect(rows).toEqual([
      ['api-gateway', true, null, 54, null],
      ['auth-service', true, '커밋하지 않은 변경이 있음', null, null],
      ['billing-service', true, null, 0, null],
      ['catalog-service', true, '진행 중인 작업이 있음', null, null],
      ['design-system', true, null, 0, null],
      ['design-system-hotfix', true, '커밋하지 않은 변경이 있음', null, null],
      ['infra-scripts', false, null, null, null],
      ['web-console', true, '커밋하지 않은 변경이 있음', null, null],
    ]);
    const lines = brief(logged(events)).filter(([name]) => name === 'api-gateway');
    expect(lines.map(([, line]) => line.split(' ').slice(0, 2).join(' '))).toEqual([
      'fetch --end-of-options',
      'merge --ff-only',
    ]);
    expect(lines[0]?.[1]).toContain('+refs/heads/development:refs/remotes/origin/development');
    expect(await behindOf(client, folder, 'development', repo('api-gateway'))).toBe(0);

    // 갈라진 현재 branch(web-console 의 staging)는 변경을 치우면 옮기지 않고 그대로 두며 사유를 note 로 싣는다
    const data = createMockScene('folder').folder as MockFolderData;
    setMockFolderEntries(data, repo('web-console'), []);
    const { result: diverged } = mockFolderBatch(
      data,
      { kind: 'checkoutRemote', remote: 'origin', branch: 'staging' },
      [repo('web-console')],
    );
    const [row] = diverged.results;
    expect([row?.ok, row?.skipped, row?.moved, row?.note]).toEqual([
      true,
      null,
      undefined,
      mockReason.diverged(1, 2),
    ]);
  });

  it('pull 결과의 moved 는 받은 commit 수다 (이미 최신이면 0, 건너뛴 저장소에는 없다)', async () => {
    const { client, folder, repo } = await folderScene();
    const pull = await client.folderBatch(folder, { kind: 'pull' }, []);
    const by = (name: string) => pull.results.find((r) => r.name === name);
    expect(by('api-gateway')?.moved).toMatchObject({ branch: 'development', commits: 54 });
    expect(by('design-system')?.moved?.commits).toBe(0);
    expect(by('auth-service')?.moved).toBeUndefined();
    expect(await behindOf(client, folder, 'development', repo('api-gateway'))).toBe(0);
  });
});

describe('folder 장면의 일괄 작업과 폴더 콘솔 (W19 ②, WS-23)', () => {
  it('fetch: 저장소마다 한 줄씩 성공 기록이 오고, 요약에 실패한 저장소는 명령 없이 실패한다. 워크트리 기록은 원 저장소로 온다', async () => {
    const { client, folder, repo, events } = await folderScene();
    const result = await client.folderBatch(folder, { kind: 'fetch', prune: true }, []);
    expect(result.label).toBe('일괄 fetch');
    expect(result.results.map((r) => [r.name, r.ok, r.skipped])).toEqual([
      ['api-gateway', true, null],
      ['auth-service', true, null],
      ['billing-service', true, null],
      ['catalog-service', true, null],
      ['design-system', true, null],
      ['design-system-hotfix', true, null],
      ['infra-scripts', false, null],
      ['web-console', true, null],
    ]);
    expect(result.results.find((r) => r.name === 'infra-scripts')?.message).toContain(
      'index file smaller than expected',
    );
    expect([result.succeeded, result.skipped, result.failed]).toEqual([7, 0, 1]);
    const rows = logged(events);
    expect(brief(rows)).toEqual([
      ['api-gateway', 'fetch --all --prune', 0],
      ['auth-service', 'fetch --all --prune', 0],
      ['billing-service', 'fetch --all --prune', 0],
      ['catalog-service', 'fetch --all --prune', 0],
      ['design-system', 'fetch --all --prune', 0],
      // 워크트리에서 돈 fetch: 대표 경로는 원 저장소, 작업 디렉터리는 워크트리
      ['design-system', 'fetch --all --prune', 0],
      ['web-console', 'fetch --all --prune', 0],
    ]);
    expect(rows[5]?.record.cwd).toBe(repo('design-system-hotfix'));
    expect(rows.every((r) => r.record.isWrite && !r.record.cancelled && r.record.id > 10_000)).toBe(
      true,
    );
    expect(new Set(rows.map((r) => r.record.id)).size).toBe(rows.length);
    // behind 가 있는 저장소는 받은 ref 를 stderr 에 적는다 (git fetch 처럼)
    expect(rows[0]?.record.stderrTail).toContain('origin/development');
    // 코어와 같은 차례: 진행 시작 → (기록 → 진행) … → 끝 → 저장소마다 folderChanged
    const types = events.map((e) => e.type);
    expect(types[0]).toBe('operationStarted');
    expect(types.indexOf('operationFinished')).toBeGreaterThan(
      types.lastIndexOf('folderCommandLogged'),
    );
    expect(types.indexOf('folderChanged')).toBeGreaterThan(types.indexOf('operationFinished'));
    expect(events.filter((e) => e.type === 'folderChanged')).toHaveLength(8);
  });

  it('push: 앞선 저장소는 성공, 갈라진 web-console 은 거부(종료 1, stderr 꼬리)되어 결과와 기록에 실패가 섞인다', async () => {
    const { client, folder, repo, events } = await folderScene();
    const result = await client.folderBatch(folder, { kind: 'push' }, [
      repo('auth-service'),
      repo('web-console'),
    ]);
    expect(result.results.map((r) => [r.name, r.ok])).toEqual([
      ['auth-service', true],
      ['web-console', false],
    ]);
    expect(result.results[1]?.message).toContain('[rejected]');
    const rows = logged(events);
    expect(brief(rows)).toEqual([
      ['auth-service', 'push', 0],
      ['web-console', 'push', 1],
    ]);
    expect(rows[1]?.record.stderrTail).toContain('failed to push some refs');
    // 전부를 고르면 올릴 것이 없거나 업스트림이 없는 저장소는 명령 없이 건너뛴다
    const all = await client.folderBatch(folder, { kind: 'push' }, []);
    expect(all.results.filter((r) => r.skipped).map((r) => [r.name, r.skipped])).toEqual([
      ['api-gateway', '보낼 commit 없음'],
      ['billing-service', '업스트림 없음'],
      ['catalog-service', '업스트림 없음'],
      ['design-system', '보낼 commit 없음'],
      ['design-system-hotfix', '업스트림 없음'],
    ]);
  });

  it('거부된 push 는 저장소 상태를 싣고, 합치고 다시 push 하면 명령 차례·결과·요약이 코어와 같다', async () => {
    const { client, folder, repo, events } = await folderScene();
    const web = repo('web-console');
    const pushed = await client.folderBatch(folder, { kind: 'push' }, [repo('auth-service'), web]);
    expect(pushed.results.map((r) => [r.name, r.pushRejected ?? null])).toEqual([
      ['auth-service', null],
      [
        'web-console',
        {
          branch: 'staging',
          upstream: 'refs/remotes/origin/staging',
          blocked: null,
          mergeCommits: 1,
          uncommitted: true,
        },
      ],
    ]);
    const target = { path: web, branch: 'staging', upstream: 'refs/remotes/origin/staging' };
    // 확인 뒤 branch 가 바뀌었으면 건너뛰고 명령이 없다
    events.length = 0;
    const changed = await client.folderBatch(
      folder,
      { kind: 'pullPush', mode: 'merge', targets: [{ ...target, branch: 'main' }] },
      [web],
    );
    expect(changed.results[0]?.skipped).toBe(
      '확인 이후 브랜치 또는 커밋이 변경되었습니다. 다시 확인하세요.',
    );
    expect(logged(events)).toEqual([]);
    const done = await client.folderBatch(
      folder,
      { kind: 'pullPush', mode: 'rebase', targets: [target] },
      [web],
    );
    expect(done.label).toBe('일괄 리베이스 후 푸시');
    expect(done.results).toEqual([
      {
        path: web,
        name: 'web-console',
        ok: true,
        skipped: null,
        message: '',
        integration: 'clean',
      },
    ]);
    expect(brief(logged(events)).map(([, line]) => line.split(' ').slice(0, 4).join(' '))).toEqual([
      expect.stringMatching(/^update-ref refs\/mgit\/backup\/staging\/mock/),
      'pull --no-edit --rebase --autostash',
      'push',
    ]);
    const row = (await client.folderSummaries(folder, [web])).find((s) => s.path === web);
    expect([row?.ahead, row?.behind, row?.pushTarget]).toEqual([0, 0, undefined]);
    // 빈 대상은 코어처럼 거부한다
    await expect(
      client.folderBatch(folder, { kind: 'pullPush', mode: 'merge', targets: [] }, []),
    ).rejects.toBeTruthy();
  });

  it('거부 주입: 뒤처지지 않은 저장소도 거부되고, 합치고 다시 push 의 실패 모양을 고른다', async () => {
    const { client, folder, repo, events } = await folderScene();
    const auth = repo('auth-service');
    const target = {
      path: auth,
      branch: 'feature/login-rate-limit',
      upstream: 'refs/remotes/origin/feature/login-rate-limit',
    };
    const g = globalThis as { __mgitMockPushReject?: unknown };
    const run = async (outcome: string) => {
      events.length = 0;
      g.__mgitMockPushReject = { 'auth-service': { outcome } };
      const r = await client.folderBatch(
        folder,
        { kind: 'pullPush', mode: 'merge', targets: [target] },
        [auth],
      );
      const x = r.results[0];
      return [
        x?.ok,
        x?.integration,
        x?.pushRejected !== undefined,
        brief(logged(events)).map(([, line, code]) => `${line.split(' ')[0]}:${code}`),
      ];
    };
    try {
      g.__mgitMockPushReject = { 'auth-service': { blocked: '사유' } };
      const pushed = await client.folderBatch(folder, { kind: 'push' }, [auth]);
      expect(pushed.results[0]?.pushRejected).toMatchObject({ blocked: '사유' });
      expect(await run('conflicts')).toEqual([false, 'conflicts', false, ['pull:1']]);
      expect(await run('restoreConflicts')).toEqual([false, 'restoreConflicts', false, ['pull:0']]);
      expect(await run('pushFailed')).toEqual([false, 'clean', false, ['pull:0', 'push:1']]);
      expect(await run('rejected')).toEqual([false, 'clean', true, ['pull:0', 'push:1']]);
    } finally {
      g.__mgitMockPushReject = undefined;
    }
  });

  it('요약의 업스트림·push 대상: 브랜치 목록의 현재 branch 와 같은 업스트림이고, 대상은 보낼 commit 이 있을 때만 있다', async () => {
    const { client, folder, repo } = await folderScene();
    const summaries = await client.folderSummaries(folder);
    const { branches } = await client.folderBranches(folder, []);
    for (const s of summaries) {
      const own = branches
        .filter((b) => !b.remote && b.name === s.branch)
        .flatMap((b) => b.repos)
        .find((r) => r.path === s.path && r.current);
      // 워크트리는 원 저장소의 브랜치 목록에 흡수된다
      if (own) {
        expect([s.name, s.upstream ?? null]).toEqual([s.name, own.upstream ?? null]);
      }
      expect([s.name, s.pushTarget !== undefined]).toEqual([s.name, (s.ahead ?? 0) > 0]);
      expect([s.name, s.upstream !== undefined]).toEqual([s.name, typeof s.ahead === 'number']);
    }
    // 보낼 commit 이 없던 저장소도 커밋하면 대상이 생긴다
    const data = createMockScene('folder').folder as MockFolderData;
    const gateway = repo('api-gateway');
    const row = () => data.folderSummaries.find((s) => s.path === gateway);
    expect([row()?.ahead, row()?.upstream, row()?.pushTarget]).toEqual([
      0,
      'origin/development',
      undefined,
    ]);
    setMockFolderEntries(data, gateway, [], true);
    expect([row()?.ahead, row()?.pushTarget]).toEqual([1, 'origin/development']);
  });

  it('push 새 업스트림: 업스트림이 없는 branch 는 origin 으로 게시하고(-u), 분리 HEAD 는 건너뛴다. 고른 원격이 없으면 건너뛴다', async () => {
    const { client, folder, repo, events } = await folderScene();
    // 요약이 업스트림 없는 branch 의 원격 이름을 싣는다 (분리 HEAD·업스트림 있음은 싣지 않는다)
    const summaries = await client.folderSummaries(folder, []);
    expect(summaries.filter((s) => s.remotes).map((s) => [s.name, s.remotes])).toEqual([
      ['design-system-hotfix', ['origin']],
    ]);
    const result = await client.folderBatch(
      folder,
      { kind: 'push', newUpstream: { remotes: [] } },
      [repo('billing-service'), repo('design-system-hotfix')],
    );
    expect(result.results.map((r) => [r.name, r.ok, r.skipped, r.upstreamSet ?? null])).toEqual([
      ['billing-service', true, '분리된 HEAD 상태에서는 푸시할 수 없습니다', null],
      ['design-system-hotfix', true, null, 'origin/hotfix/token-contrast'],
    ]);
    // 워크트리의 명령 기록은 원 저장소(design-system) 줄에 남는다
    expect(brief(logged(events))).toEqual([
      [
        'design-system',
        'push -u --end-of-options origin refs/heads/hotfix/token-contrast:refs/heads/hotfix/token-contrast',
        0,
      ],
    ]);
    // 고른 원격이 그 저장소에 없으면 다른 원격으로 바꾸지 않고 건너뛴다
    const missing = await client.folderBatch(
      folder,
      {
        kind: 'push',
        newUpstream: { remotes: [{ path: repo('design-system-hotfix'), remote: 'fork' }] },
      },
      [repo('design-system-hotfix')],
    );
    expect(missing.results[0]?.skipped).toBe('등록된 원격 저장소가 없습니다: fork');
  });

  it('pull·branch·checkout 도 코어의 건너뜀 규칙을 따르고 실패하는 명령은 종료 코드와 사유를 싣는다', async () => {
    const { client, folder, events } = await folderScene();
    const pull = await client.folderBatch(folder, { kind: 'pull' }, []);
    expect(pull.results.map((r) => [r.name, r.skipped])).toEqual([
      ['api-gateway', null],
      ['auth-service', '커밋하지 않은 변경이 있음'],
      ['billing-service', '업스트림 없음'],
      ['catalog-service', '진행 중인 작업이 있음'],
      ['design-system', null],
      ['design-system-hotfix', '커밋하지 않은 변경이 있음'],
      ['infra-scripts', null],
      ['web-console', '커밋하지 않은 변경이 있음'],
    ]);
    events.length = 0;
    const branch = await client.folderBatch(
      folder,
      { kind: 'createBranch', name: 'main', checkout: false, startPoint: null },
      [],
    );
    // 장면의 저장소는 모두 로컬 main 이 있어 만들기가 실패(128)한다. 요약에 실패한 infra-scripts 는 명령 없이 실패
    const made = brief(logged(events));
    expect(made).toHaveLength(7);
    expect(made.every(([, line, code]) => line === 'branch -- main' && code === 128)).toBe(true);
    expect(branch.failed).toBe(8);
    events.length = 0;
    const checkout = await client.folderBatch(folder, { kind: 'checkout', name: 'nope' }, []);
    const tried = logged(events);
    expect(tried.length).toBeGreaterThan(0);
    expect(tried.every((r) => r.record.status === 128)).toBe(true);
    expect(tried[0]?.record.stderrTail).toBe('fatal: invalid reference: nope');
    expect(checkout.failed).toBe(tried.length + 1); // + 요약에 실패한 infra-scripts
  });

  it('대상이 없으면 코어처럼 거부하고 기록도 없다', async () => {
    const { client, folder, events } = await folderScene();
    const error = await client
      .folderBatch(folder, { kind: 'fetch', prune: false }, ['/elsewhere/x'])
      .catch((e: unknown) => toIpcError(e));
    expect(error).toMatchObject({ kind: 'internal' });
    expect(logged(events)).toEqual([]);
  });

  it('일괄 명령: 저장소마다 종료 코드·출력을 싣고, 없는 branch 의 rev-parse --verify 는 종료 코드 128 로 실패한다', async () => {
    const { client, folder, repo, events } = await folderScene();
    const auth = repo('auth-service');
    const web = repo('web-console');
    const status = await client.folderBatch(
      folder,
      { kind: 'runCommand', args: ['status', '-sb'] },
      [auth],
    );
    expect(status.label).toBe(mockBatchLabel({ kind: 'runCommand', args: ['status', '-sb'] }));
    const out = status.results[0]?.command;
    expect(out?.status).toBe(0);
    expect(out?.stdout.startsWith('## feature/login-rate-limit\n')).toBe(true);
    const verify = await client.folderBatch(
      folder,
      { kind: 'runCommand', args: ['rev-parse', '--verify', 'staging'] },
      [auth, web],
    );
    const byName = Object.fromEntries(verify.results.map((r) => [r.name, r]));
    expect(byName['web-console']?.ok).toBe(true);
    expect(byName['auth-service']).toMatchObject({
      ok: false,
      message: 'fatal: Needed a single revision',
      command: { status: 128 },
    });
    expect(verify.failed).toBe(1);
    // 저장소마다 콘솔 기록이 한 줄씩 남는다
    expect(brief(logged(events)).slice(-2)).toEqual([
      ['auth-service', 'rev-parse --verify staging', 128],
      ['web-console', 'rev-parse --verify staging', 0],
    ]);
    // 빈 명령은 거부한다
    const error = await client
      .folderBatch(folder, { kind: 'runCommand', args: [] }, [auth])
      .catch((e: unknown) => toIpcError(e));
    expect(error).toMatchObject({ kind: 'internal' });
  });
});

describe('folder 장면의 stage·commit·충돌 흐름도 기록을 남긴다 (W19 ②)', () => {
  it('폴더 stage 는 그 저장소에 add 한 줄, 그 저장소를 연 세션에는 같은 번호의 commandLogged', async () => {
    const { client, folder, repo, events } = await folderScene();
    const web = repo('web-console');
    const sessionEvents: SessionEvent[] = [];
    await client.folderOpenRepoSession(folder, web, (e) => sessionEvents.push(e));
    const test = 'apps/console/src/pages/orders/filters/__tests__/DateRangeFilter.test.tsx';
    await client.folderStage(folder, web, { kind: 'paths', paths: [test] });
    const rows = logged(events);
    expect(brief(rows)).toEqual([['web-console', `add -A -- ${test}`, 0]]);
    const own = sessionEvents.flatMap((e) => (e.type === 'commandLogged' ? [e.record] : []));
    expect(own.map((r) => r.id)).toEqual([rows[0]?.record.id]);
    // 쓰지 않은 호출(빈 대상)은 기록이 없다
    await client.folderUnstage(folder, web, { kind: 'paths', paths: [] });
    expect(logged(events)).toHaveLength(1);
  });

  it('일괄 commit 은 커밋한 저장소마다 commit, 전부 stage 면 그 앞에 add -A', async () => {
    const { client, folder, repo, events } = await folderScene();
    await client.folderCommit(
      folder,
      [repo('auth-service'), repo('web-console')],
      'feat: x',
      false,
    );
    expect(brief(logged(events))).toEqual([
      ['auth-service', 'commit -q -F -', 0],
      ['web-console', 'commit -q -F -', 0],
    ]);
    events.length = 0;
    await client.folderCommit(folder, [repo('design-system-hotfix')], 'fix: y', true);
    expect(brief(logged(events))).toEqual([
      ['design-system', 'add -A', 0],
      ['design-system', 'commit -q -F -', 0],
    ]);
  });

  it('충돌 해결·Continue·Abort 는 그 저장소의 명령을 남긴다 (검사에서 거부되면 남기지 않는다)', async () => {
    const client: IpcClient = createMockClient({
      rows: 200,
      scene: 'folder',
      progressIntervalMs: 0,
      folderOps: 1,
    });
    const [path = ''] = await client.takeStartupPaths();
    const events: SessionEvent[] = [];
    const { session: folder } = await client.openFolder(path, (e) => events.push(e));
    const catalog = `${path}/catalog-service`;
    const { session } = await client.folderOpenRepoSession(folder, catalog, () => {});
    // 충돌이 남은 채 계속하면 git 을 돌리기 전에 거부된다
    await expect(client.opContinue(session, false)).rejects.toThrow();
    expect(logged(events)).toEqual([]);
    await client.resolveSide(session, 'src/search/facets/FacetBuilder.kt', 'theirs');
    await client.opContinue(session, false);
    expect(brief(logged(events))).toEqual([
      ['catalog-service', 'checkout --theirs -- src/search/facets/FacetBuilder.kt', 0],
      ['catalog-service', 'add -- src/search/facets/FacetBuilder.kt', 0],
      ['catalog-service', 'rebase --continue', 0],
    ]);
    // 조절값으로 더한 billing-service(merge)를 중단
    events.length = 0;
    const billing = `${path}/billing-service`;
    const { session: merge } = await client.folderOpenRepoSession(folder, billing, () => {});
    await client.opAbort(merge);
    expect(brief(logged(events))).toEqual([['billing-service', 'merge --abort', 0]]);
  });
});

describe('repo 장면의 branch 업데이트 (BR-09, 저장소 탭)', () => {
  /** 저장소 장면을 연다 */
  async function repoScene() {
    const client: IpcClient = createMockClient({ rows: 400, scene: 'repo', progressIntervalMs: 0 });
    const [path] = await client.takeStartupPaths();
    const events: SessionEvent[] = [];
    const { session } = await client.openRepo(path ?? '', (e) => events.push(e));
    events.length = 0;
    const label = async (name: string) =>
      (await client.repoState(session)).refs.labels.find(
        (l) => l.fullName === `refs/heads/${name}`,
      );
    return { client, session, events, label };
  }

  it('checkout 안 한 뒤처진 branch 는 업스트림 커밋으로 옮기고 ↓ 0, 다시 하면 이미 최신', async () => {
    const { client, session, events, label } = await repoScene();
    const upstream = (await client.repoState(session)).refs.labels.find(
      (l) => l.fullName === 'refs/remotes/origin/development',
    );
    expect((await label('development'))?.behind).toBe(12);
    const r = await client.updateBranch(session, 'development');
    expect(r).toMatchObject({ kind: 'updated', commits: 12, to: upstream?.target });
    expect(await label('development')).toMatchObject({ behind: 0, target: upstream?.target });
    expect(events.map((e) => e.type)).toContain('refsChanged');
    const lines = events.flatMap((e) => (e.type === 'commandLogged' ? [e.record.args[0]] : []));
    expect(lines).toEqual(['fetch', 'branch']);
    expect(await client.updateBranch(session, 'development')).toEqual({ kind: 'upToDate' });
  });

  it('앞섬·갈라짐은 옮기지 않고, 업스트림 없음·다른 워크트리는 오류다', async () => {
    const { client, session } = await repoScene();
    expect(await client.updateBranch(session, 'feature/checkout-redesign')).toEqual({
      kind: 'diverged',
      ahead: 3,
      behind: 1,
    });
    const fail = (name: string) =>
      client.updateBranch(session, name).catch((e: unknown) => toIpcError(e));
    expect(await fail('feature/search-filters')).toMatchObject({
      kind: 'internal',
      message: '업스트림 없음',
    });
    expect(await fail('hotfix/payment-timeout')).toMatchObject({ kind: 'internal' });
    expect(await fail('nope')).toMatchObject({ kind: 'internal', message: 'branch 없음' });
  });
});

describe('폴더 로컬 브랜치 안전 삭제', () => {
  it('빈 대상을 거부하고 현재 브랜치를 보존한다', async () => {
    const { client, folder } = await folderScene();
    await expect(
      client.folderBatch(folder, { kind: 'deleteBranch', name: 'main' }, []),
    ).rejects.toThrow();
    const before = await client.folderBranches(folder, []);
    const branch = before.branches.find(
      (item) => !item.remote && item.repos.some((repo) => repo.current),
    );
    if (!branch) throw new Error('No current branch fixture');
    const paths = branch.repos.filter((repo) => repo.current).map((repo) => repo.path);
    const result = await client.folderBatch(
      folder,
      { kind: 'deleteBranch', name: branch.name },
      paths,
    );
    expect(result.results.every((item) => !item.ok || item.skipped)).toBe(true);
    expect(
      (await client.folderBranches(folder, [])).branches.find(
        (item) => item.name === branch.name && !item.remote,
      )?.repos,
    ).toEqual(branch.repos);
  });
  it('삭제 성공한 저장소만 로컬 목록에서 제거하고 원격은 보존한다', async () => {
    const { client, folder } = await folderScene();
    const before = await client.folderBranches(folder, []);
    const branch = before.branches.find(
      (item) => !item.remote && item.repos.some((repo) => !repo.current && (repo.ahead ?? 0) === 0),
    );
    if (!branch) throw new Error('No deletable branch fixture');
    const result = await client.folderBatch(
      folder,
      { kind: 'deleteBranch', name: branch.name },
      branch.repos.map((repo) => repo.path),
    );
    const deleted = result.results
      .filter((item) => item.ok && !item.skipped)
      .map((item) => item.path);
    expect(deleted.length).toBeGreaterThan(0);
    const after = await client.folderBranches(folder, []);
    expect(
      after.branches
        .find((item) => item.name === branch.name && !item.remote)
        ?.repos.map((repo) => repo.path) ?? [],
    ).toEqual(branch.repos.filter((repo) => !deleted.includes(repo.path)).map((repo) => repo.path));
    expect(after.branches.filter((item) => item.remote)).toEqual(
      before.branches.filter((item) => item.remote),
    );
  });
  it('강제 삭제는 빈 대상을 거부하고, 확인한 커밋과 다르면 지우지 않는다', async () => {
    const { client, folder } = await folderScene();
    const before = await client.folderBranches(folder, []);
    const branch = before.branches.find(
      (item) => !item.remote && item.repos.some((repo) => !repo.current),
    );
    const repo = branch?.repos.find((item) => !item.current);
    if (!branch || !repo) throw new Error('No deletable branch fixture');
    await expect(
      client.folderBatch(folder, { kind: 'forceDeleteBranch', name: branch.name, targets: [] }, [
        repo.path,
      ]),
    ).rejects.toThrow();
    const stale = await client.folderBatch(
      folder,
      {
        kind: 'forceDeleteBranch',
        name: branch.name,
        targets: [{ path: repo.path, oid: '0'.repeat(40) }],
      },
      [repo.path],
    );
    expect(stale.results[0]).toMatchObject({ ok: false, skipped: null });
    expect(
      (await client.folderBranches(folder, [])).branches
        .find((item) => item.name === branch.name && !item.remote)
        ?.repos.map((item) => item.path),
    ).toContain(repo.path);
  });
  it('현재 브랜치라 지우지 못한 실패에는 미병합 커밋을 남기지 않는다', async () => {
    const { client, folder } = await folderScene();
    const before = await client.folderBranches(folder, []);
    const branch = before.branches.find(
      (item) => !item.remote && item.repos.some((repo) => repo.current && (repo.ahead ?? 0) > 0),
    );
    const repo = branch?.repos.find((item) => item.current && (item.ahead ?? 0) > 0);
    if (!branch || !repo) throw new Error('No unmerged current branch fixture');
    const result = await client.folderBatch(folder, { kind: 'deleteBranch', name: branch.name }, [
      repo.path,
    ]);
    expect(result.results[0]?.ok).toBe(false);
    expect(result.results[0]?.notMerged).toBeUndefined();
  });
});
