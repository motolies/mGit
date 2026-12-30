// 대용량 뷰어 목: 열기·색인 진행·줄 조회·찾기·닫힘이 IPC 계약(`client.ts`)대로인지 확인한다.
import { describe, expect, it } from 'vitest';
import { type IpcClient, toIpcError } from '../client';
import { createMockClient } from '../mock/mock-client';
import { MOCK_SERVER_LOG_LINES, MOCK_SERVER_LOG_LONG_LINE } from '../mock/mock-fs';
import type { LargeHit, LargeIndexProgress, SearchPattern, SessionId } from '../types';

const LOG = 'logs/server.log';

/** 저장소 장면의 세션 */
async function openRepo(): Promise<{ client: IpcClient; session: SessionId }> {
  const client = createMockClient({ rows: 50, scene: 'repo', progressIntervalMs: 0 });
  const [path = ''] = await client.takeStartupPaths();
  return { client, session: (await client.openRepo(path, () => {})).session };
}

/** 파일을 열고 색인이 끝날 때까지 기다린다 */
async function openIndexed(client: IpcClient, session: SessionId, path = LOG) {
  const events: LargeIndexProgress[] = [];
  let finish = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const opened = await client.fsLargeOpen(session, path, null, (progress) => {
    events.push(progress);
    if (progress.done) finish();
  });
  if (opened.kind !== 'opened') throw new Error(opened.kind);
  // 첫 진행은 여는 응답보다 먼저 닿는다
  expect(events).toHaveLength(1);
  await done;
  return { opened, events };
}

/** 글자 그대로 찾는 조건 */
const literal = (text: string): SearchPattern => ({
  text,
  regex: false,
  caseSensitive: true,
  wholeWord: false,
});

describe('대용량 파일 목', () => {
  it('파일 보기로는 너무 크고, 열면 색인 진행이 나눠 온 뒤 끝난다', async () => {
    const { client, session } = await openRepo();
    const { opened, events } = await openIndexed(client, session);
    expect(await client.fsReadFile(session, LOG)).toMatchObject({
      kind: 'tooLarge',
      size: opened.size,
    });
    expect(await client.fsReadEditableFile(session, LOG)).toMatchObject({ kind: 'tooLarge' });
    const listed = await client.fsListDir(session, 'logs');
    expect(
      listed.kind === 'listed' && listed.entries.find((e) => e.name === 'server.log'),
    ).toMatchObject({ size: opened.size, openable: true });
    expect(events.length).toBeGreaterThan(1);
    expect(events.map((e) => e.lines)).toEqual(
      events.map((e) => e.lines).toSorted((a, b) => a - b),
    );
    expect(events.at(-1)).toMatchObject({
      lines: MOCK_SERVER_LOG_LINES,
      bytes: opened.size,
      done: true,
    });
    expect(await client.fsFileStamps(session, [LOG])).toEqual([opened.stamp]);
  });

  it('줄은 500줄까지, 한 줄은 16 KiB 까지 오고 끝에서는 적게 온다', async () => {
    const { client, session } = await openRepo();
    const { opened } = await openIndexed(client, session);
    const first = await client.fsLargeLines(opened.handle, 0, 9_999);
    expect(first.kind === 'lines' && first.lines).toHaveLength(500);
    const last = await client.fsLargeLines(opened.handle, MOCK_SERVER_LOG_LINES - 2, 10);
    if (last.kind !== 'lines') throw new Error(last.kind);
    expect(last.lines).toHaveLength(2);
    expect(last.lines[1]?.text).toContain(`request 0${MOCK_SERVER_LOG_LINES} `);
    const long = await client.fsLargeLines(opened.handle, MOCK_SERVER_LOG_LONG_LINE, 1);
    if (long.kind !== 'lines') throw new Error(long.kind);
    expect(long.lines[0]?.text).toHaveLength(16 * 1024);
    expect(long.lines[0]?.restBytes).toBeGreaterThan(0);
  });

  it('찾기는 줄 차례로 묶어 오고, 잘린 뒤쪽 일치는 hidden 으로 센다', async () => {
    const { client, session } = await openRepo();
    const { opened } = await openIndexed(client, session);
    const hits: LargeHit[] = [];
    const korean = await client.fsLargeFind(opened.handle, 'f', literal('결제'), (batch) =>
      hits.push(...batch),
    );
    expect(korean).toEqual({ kind: 'done', total: 600, truncated: false });
    expect(hits.slice(0, 2).map((hit) => hit.line)).toEqual([500, 1_500]);
    const line = await client.fsLargeLines(opened.handle, 500, 1);
    const span = hits[0]?.spans[0];
    expect(line.kind === 'lines' && line.lines[0]?.text.slice(span?.start, span?.end)).toBe('결제');
    hits.length = 0;
    await client.fsLargeFind(opened.handle, 'f', literal('payload-end'), (b) => hits.push(...b));
    expect(hits).toEqual([{ line: MOCK_SERVER_LOG_LONG_LINE, spans: [], hidden: 1 }]);
  });

  it('정규식으로 찾고, 잘못된 정규식은 거부한다', async () => {
    const { client, session } = await openRepo();
    const { opened } = await openIndexed(client, session);
    const find = (text: string, handle = opened.handle) =>
      client.fsLargeFind(handle, 'f', { ...literal(text), regex: true }, () => {});
    expect(await find('결.\\s?가 지연')).toEqual({ kind: 'done', total: 600, truncated: false });
    expect(await find('')).toEqual({ kind: 'done', total: 0, truncated: false });
    const cause = await find('(a').catch((error: unknown) => error);
    expect(toIpcError(cause)).toMatchObject({
      kind: 'internal',
      message: expect.stringContaining('regex parse error'),
    });
    // 닫힌 핸들은 정규식을 보기 전에 답한다
    expect(await find('(a', 999)).toEqual({ kind: 'closed' });
  });

  it('상한에서 멈추고, 같은 이름으로 다시 부르거나 취소하면 앞 찾기가 끊긴다', async () => {
    const { client, session } = await openRepo();
    const { opened } = await openIndexed(client, session);
    const none = () => {};
    expect(await client.fsLargeFind(opened.handle, 'f', literal('request'), none)).toEqual({
      kind: 'done',
      total: 100_000,
      truncated: true,
    });
    const first = client.fsLargeFind(opened.handle, 'f', literal('없는 글자'), none);
    const second = client.fsLargeFind(opened.handle, 'f', literal('없는 글자'), none);
    expect(await first).toEqual({ kind: 'cancelled' });
    await client.fsLargeFindCancel(opened.handle, 'f');
    expect(await second).toEqual({ kind: 'cancelled' });
  });

  it('닫힌 핸들은 closed 이고, 32개를 넘게 열면 오래된 것이 닫힌다', async () => {
    const { client, session } = await openRepo();
    const { opened } = await openIndexed(client, session);
    await client.fsLargeClose(opened.handle);
    expect(await client.fsLargeLines(opened.handle, 0, 1)).toEqual({ kind: 'closed' });
    expect(await client.fsLargeFind(opened.handle, 'f', literal('a'), () => {})).toEqual({
      kind: 'closed',
    });
    const { opened: oldest } = await openIndexed(client, session);
    for (let i = 0; i < 32; i += 1) await client.fsLargeOpen(session, LOG, null, () => {});
    expect(await client.fsLargeLines(oldest.handle, 0, 1)).toEqual({ kind: 'closed' });
  });

  it('텍스트가 아닌 대상과 UTF-16 은 종류로 답한다', async () => {
    const { client, session } = await openRepo();
    const open = (path: string, encoding: 'utf16Le' | null = null) =>
      client.fsLargeOpen(session, path, encoding, () => {});
    expect(await open('public/images/firmware.bin')).toMatchObject({ kind: 'binary' });
    expect(await open('config/current.json')).toMatchObject({ kind: 'unsupported' });
    expect(await open('gone.log')).toEqual({ kind: 'missing' });
    expect(await open(LOG, 'utf16Le')).toMatchObject({ kind: 'unsupportedEncoding' });
    await expect(open('../secret.log')).rejects.toBeTruthy();
    const { opened, events } = await openIndexed(client, session, 'dist/app.js.map');
    expect(opened.size).toBe(3_482_113);
    expect(events.at(-1)?.lines).toBe(5);
    // 마지막 줄은 색인이 끝나야 센다
    expect(events.slice(0, -1).every((e) => !e.done && e.lines < 5)).toBe(true);
    const map = await client.fsLargeLines(opened.handle, 4, 1);
    expect(map.kind === 'lines' && map.lines[0]?.restBytes).toBeGreaterThan(3_000_000);
  });
});
