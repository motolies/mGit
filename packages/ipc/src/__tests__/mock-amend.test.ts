import { describe, expect, it } from 'vitest';
import { toIpcError } from '../client';
import { createMockClient } from '../mock/mock-client';
import type { AmendTarget, SessionEvent } from '../types';

const FOLDER = '/mock/acme-platform';
const AUTH = `${FOLDER}/auth-service`;
const BILLING = `${FOLDER}/billing-service`;
const DESIGN = `${FOLDER}/design-system`;
const WEB = `${FOLDER}/web-console`;

/** 폴더 장면을 연다 */
async function open() {
  const client = createMockClient({ rows: 200, scene: 'folder', progressIntervalMs: 0 });
  const events: SessionEvent[] = [];
  const { session } = await client.openFolder(FOLDER, (e) => events.push(e));
  /** 저장소들을 미리 보고 합칠 수 있는 것을 대상으로 만든다 */
  const targets = async (...repos: string[]): Promise<AmendTarget[]> =>
    (await client.folderAmendPreview(session, repos)).flatMap((p) =>
      p.blocked === null && p.branch !== null && p.head !== null
        ? [{ path: p.path, branch: p.branch, head: p.head }]
        : [],
    );
  return { client, session, events, targets };
}

describe('목의 커밋 합치기 (코어 folder_amend_preview·folder_commit_with 흉내)', () => {
  it('미리보기: 요청한 저장소만 경로순으로, 게시됨(앞선 커밋 없음)·분리 HEAD 는 사유와 함께. 빈 목록은 비고 폴더 밖은 거부한다', async () => {
    const { client, session } = await open();
    const rows = await client.folderAmendPreview(session, [WEB, AUTH, BILLING, DESIGN]);
    expect(rows.map((r) => [r.name, r.branch, r.blocked])).toEqual([
      ['auth-service', 'feature/login-rate-limit', null],
      ['billing-service', null, 'detached'],
      ['design-system', 'development', 'published'],
      ['web-console', 'staging', null],
    ]);
    // HEAD 는 브랜치 목록의 것이고 제목은 로그의 것이다
    const { repos } = await client.folderBranches(session);
    const head = repos.find((r) => r.path === AUTH)?.head;
    expect(head && 'oid' in head ? head.oid : null).toBe(rows[0]?.head);
    expect(rows[0]?.subject).toBeTruthy();
    expect(await client.folderAmendPreview(session, [])).toEqual([]);
    await expect(client.folderAmendPreview(session, ['/outside'])).rejects.toThrow();
  });

  it('합치면 HEAD 가 바뀌고 앞선 수는 그대로다. 메시지가 비면 기존 메시지를 유지하고, 있으면 바꾼다', async () => {
    const { client, session, targets } = await open();
    const before = await client.folderAmendPreview(session, [AUTH, WEB]);
    const ahead = async () => (await client.folderSummaries(session)).map((s) => [s.path, s.ahead]);
    const aheadBefore = await ahead();
    const result = await client.folderCommit(
      session,
      [AUTH, WEB],
      '',
      false,
      [{ path: WEB, message: 'fix: 새\n\n본문' }],
      await targets(AUTH, WEB),
    );
    expect([result.label, result.succeeded, result.skipped]).toEqual(['일괄 커밋 합치기', 2, 0]);
    expect(await ahead()).toEqual(aheadBefore);
    const after = await client.folderAmendPreview(session, [AUTH, WEB]);
    expect(after.map((r, i) => r.head !== before[i]?.head)).toEqual([true, true]);
    expect(after.map((r) => r.message)).toEqual([before[0]?.message, 'fix: 새\n\n본문']);
    const changes = await client.folderChanges(session, [AUTH, WEB]);
    expect(changes.flatMap((c) => c.entries).some((e) => e.index === 'added')).toBe(false);
  });

  it('목록에 없는 저장소·바뀐 HEAD·게시된 커밋은 건너뛰고 아무것도 바꾸지 않는다. 빈 목록은 아무것도 하지 않는다', async () => {
    const { client, session, targets } = await open();
    const [auth] = await targets(AUTH);
    const stale = { ...(auth as AmendTarget), head: 'f'.repeat(40) };
    const before = await client.folderChanges(session);
    for (const [amend, why] of [
      [[], '합칠 커밋을 확인하지 않은 저장소입니다'],
      [[stale], '확인 이후 브랜치 또는 커밋이 변경되었습니다. 다시 확인하세요.'],
    ] as const) {
      const r = await client.folderCommit(session, [AUTH], '새 메시지', false, [], [...amend]);
      expect(r.results.map((x) => x.skipped)).toEqual([why]);
    }
    expect((await client.folderCommit(session, [], '새 메시지', false, [], [])).results).toEqual(
      [],
    );
    expect(await client.folderChanges(session)).toEqual(before);
    const refused = await client
      .folderCommit(session, [AUTH], 'm', true, [], [auth as AmendTarget])
      .catch(toIpcError);
    expect(refused).toMatchObject({ kind: 'internal' });
  });

  it('돌린 명령은 commit --amend 이고, 메시지가 없는 저장소는 --no-edit 다. 대상마다 ref 가 바뀌었다고 알린다', async () => {
    const { client, session, events, targets } = await open();
    events.length = 0;
    await client.folderCommit(
      session,
      [AUTH, WEB],
      '',
      false,
      [{ path: WEB, message: 'fix' }],
      await targets(AUTH, WEB),
    );
    const commands = events.flatMap((e) =>
      e.type === 'folderCommandLogged' ? [e.record.args.join(' ')] : [],
    );
    expect(commands).toEqual(['commit -q --amend --no-edit', 'commit -q --amend -F -']);
    expect(events.flatMap((e) => (e.type === 'folderChanged' ? [[e.repo, e.refs]] : []))).toEqual([
      [AUTH, true],
      [WEB, true],
    ]);
  });
});
