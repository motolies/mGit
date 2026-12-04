import { describe, expect, it } from 'vitest';
import { createMockFileOperations } from '../mock/mock-file-operations';
import { createMockFs } from '../mock/mock-fs';
import type { FsOperationDecision, FsOperationRequest } from '../types';

/** 서로 다른 두 Project의 작업을 같은 목 파일시스템에서 실행한다. */
function setup() {
  const roots = ['/source', '/target'];
  const fs = createMockFs({
    folder: null,
    repos: roots.map((path) => ({ path, files: ['readme.txt'] })),
    fallbackFiles: [],
  });
  const operations = createMockFileOperations(
    fs,
    (session) => roots[session - 1] ?? '',
    () => {},
  );
  const run = async (request: FsOperationRequest, decisions: FsOperationDecision[] = []) => {
    const plan = await operations.fsPrepareOperation(request);
    return operations.fsExecuteOperation(plan.id, decisions);
  };
  return { fs, operations, run };
}

describe('Project 파일 작업 IPC 목', () => {
  it('새 파일 생성·저장·교차 Project cut 붙여넣기와 진행률을 제공한다', async () => {
    const { fs, operations, run } = setup();
    expect(
      (await run({ kind: 'createFile', sources: [], destination: { session: 1, path: 'new.txt' } }))
        .items[0]?.status,
    ).toBe('committed');
    const file = fs.readEditable('/source', 'new.txt');
    expect(file.kind).toBe('text');
    if (file.kind !== 'text') throw new Error('텍스트여야 한다');
    fs.save('/source', 'new.txt', file.revision, 'edited');
    await operations.fsClipboardWrite([{ kind: 'session', session: 1, path: 'new.txt' }], true);
    const clipboard = await operations.fsClipboardRead();
    if (!clipboard) throw new Error('clipboard가 있어야 한다');
    const plan = await operations.fsPrepareOperation({
      kind: 'move',
      sources: [{ kind: 'external', token: clipboard.token, index: 0 }],
      destination: { session: 2, path: '' },
    });
    expect(plan.items[0]?.sourceSize).toBe(6);
    const result = await operations.fsExecuteOperation(plan.id, []);
    expect(result.items[0]?.status).toBe('committed');
    expect(fs.kind('/source', 'new.txt')).toBeNull();
    expect(fs.read('/target', 'new.txt')).toMatchObject({ kind: 'text', text: 'edited' });
    expect(await operations.fsOperationProgress(plan.id)).toEqual({
      completed: 1,
      total: 1,
      currentPath: null,
    });
    await operations.fsClipboardWrite([], true);
    expect(await operations.fsClipboardRead()).toBeNull();
  });

  it('충돌에서 새 이름을 선택하면 기존 목적지 내용을 유지한다', async () => {
    const { fs, operations } = setup();
    const before = fs.read('/target', 'readme.txt');
    const plan = await operations.fsPrepareOperation({
      kind: 'copy',
      sources: [{ kind: 'session', session: 1, path: 'readme.txt' }],
      destination: { session: 2, path: '' },
    });
    expect(plan.items[0]?.conflict).toBe('file');
    const result = await operations.fsExecuteOperation(plan.id, [
      { itemId: '0', action: 'rename', name: 'renamed.txt' },
    ]);
    expect(result.items[0]?.destination).toBe('/target/renamed.txt');
    expect(fs.read('/target', 'readme.txt')).toEqual(before);
    expect(fs.kind('/source', 'readme.txt')).toBe('file');
  });

  it('병합 이동의 건너뛴 항목과 원본 폴더는 유지한다', async () => {
    const { fs, operations } = setup();
    fs.create('/source', 'folder', true);
    fs.create('/target', 'folder', true);
    fs.create('/source', 'folder/a.txt', false);
    fs.create('/source', 'folder/b.txt', false);
    fs.create('/target', 'folder/a.txt', false);
    const plan = await operations.fsPrepareOperation({
      kind: 'move',
      sources: [{ kind: 'session', session: 1, path: 'folder' }],
      destination: { session: 2, path: '' },
    });
    const result = await operations.fsExecuteOperation(plan.id, [
      { itemId: '0', action: 'merge', name: null },
      { itemId: '0/0', action: 'skip', name: null },
    ]);
    expect(result.items.map((item) => item.status)).toEqual(['skipped', 'committed']);
    expect(fs.kind('/source', 'folder/a.txt')).toBe('file');
    expect(fs.kind('/source', 'folder/b.txt')).toBeNull();
    expect(fs.kind('/target', 'folder/b.txt')).toBe('file');
  });

  it('취소한 준비 계획은 실행되지 않는다', async () => {
    const { operations, fs } = setup();
    const plan = await operations.fsPrepareOperation({
      kind: 'createFile',
      sources: [],
      destination: { session: 1, path: 'cancelled.txt' },
    });
    await operations.fsCancelOperation(plan.id);
    await expect(operations.fsExecuteOperation(plan.id, [])).rejects.toThrow();
    expect(fs.kind('/source', 'cancelled.txt')).toBeNull();
  });

  it.each([
    ['.env.example', false, '.env.example-copy-2'],
    ['report.pdf', false, 'report-copy-2.pdf'],
    ['README', false, 'README-copy-2'],
    ['folder.name', true, 'folder.name-copy-2'],
    ['report-copy.pdf', false, 'report-copy-3.pdf'],
    ['report-copy-2.pdf', false, 'report-copy-4.pdf'],
  ])(
    '실제 목적지의 %s 복사본과 겹치지 않는 이름을 제안한다',
    async (original, directory, expected) => {
      const { fs, operations } = setup();
      fs.create('/source', original, directory);
      fs.create('/target', original, directory);
      const occupied =
        original === 'report-copy-2.pdf'
          ? 'report-copy-3.pdf'
          : original === 'report-copy.pdf'
            ? 'report-copy-2.pdf'
            : expected.replace('-copy-2', '-copy');
      fs.create('/target', occupied, directory);
      const plan = await operations.fsPrepareOperation({
        kind: 'copy',
        sources: [{ kind: 'session', session: 1, path: original }],
        destination: { session: 2, path: '' },
      });
      expect(plan.items[0]?.suggestedName).toBe(expected);
    },
  );

  it('같은 작업의 목적지가 겹치면 각각 다른 이름을 제안하고 검증은 계획을 소비하지 않는다', async () => {
    const { fs, operations } = setup();
    for (const directory of ['one', 'two']) {
      fs.create('/source', directory, true);
      fs.create('/source', `${directory}/same.txt`, false);
    }
    const plan = await operations.fsPrepareOperation({
      kind: 'copy',
      sources: ['one', 'two'].map((directory) => ({
        kind: 'session',
        session: 1,
        path: `${directory}/same.txt`,
      })),
      destination: { session: 2, path: '' },
    });
    expect(plan.items.map((item) => item.conflict)).toEqual(['file', 'file']);
    expect(plan.items.map((item) => item.suggestedName)).toEqual([
      'same-copy.txt',
      'same-copy-2.txt',
    ]);
    const duplicate: FsOperationDecision[] = plan.items.map((item) => ({
      itemId: item.id,
      action: 'rename',
      name: 'custom.txt',
    }));
    expect(
      (await operations.fsValidateOperationDecisions(plan.id, duplicate)).map(
        (error) => error.itemId,
      ),
    ).toEqual(['0', '1']);
    expect(fs.kind('/target', 'custom.txt')).toBeNull();
    const decisions: FsOperationDecision[] = plan.items.map((item) => ({
      itemId: item.id,
      action: 'rename',
      name: item.suggestedName ?? null,
    }));
    expect(await operations.fsValidateOperationDecisions(plan.id, decisions)).toEqual([]);
    expect(await operations.fsValidateOperationDecisions(plan.id, decisions)).toEqual([]);
    expect(
      (await operations.fsExecuteOperation(plan.id, decisions)).items.map((item) => item.status),
    ).toEqual(['committed', 'committed']);
  });

  it.each(['', '  ', '../escape', 'bad\\name', '.GiT', 'bad\0name', '한'.repeat(86)])(
    '잘못된 새 이름을 항목 오류로 반환한다: %s',
    async (name) => {
      const { fs, operations } = setup();
      const plan = await operations.fsPrepareOperation({
        kind: 'copy',
        sources: [{ kind: 'session', session: 1, path: 'readme.txt' }],
        destination: { session: 2, path: '' },
      });
      expect(
        await operations.fsValidateOperationDecisions(plan.id, [
          { itemId: '0', action: 'rename', name },
        ]),
      ).toEqual([{ itemId: '0', message: expect.any(String) }]);
      expect(fs.kind('/source', 'readme.txt')).toBe('file');
    },
  );

  it('부모의 새 이름·건너뛰기는 하위 오류를 제외하고 병합은 다시 검사한다', async () => {
    const { fs, operations } = setup();
    for (const root of ['/source', '/target']) {
      fs.create(root, 'folder', true);
      fs.create(root, 'folder/readme.txt', false);
    }
    const plan = await operations.fsPrepareOperation({
      kind: 'copy',
      sources: [{ kind: 'session', session: 1, path: 'folder' }],
      destination: { session: 2, path: '' },
    });
    const invalidChild: FsOperationDecision = { itemId: '0/0', action: 'rename', name: '' };
    for (const action of ['rename', 'skip'] as const)
      expect(
        await operations.fsValidateOperationDecisions(plan.id, [
          { itemId: '0', action, name: 'folder-copy' },
          invalidChild,
        ]),
      ).toEqual([]);
    expect(
      await operations.fsValidateOperationDecisions(plan.id, [
        { itemId: '0', action: 'merge', name: null },
        invalidChild,
      ]),
    ).toEqual([{ itemId: '0/0', message: expect.any(String) }]);
  });

  it('같은 위치 이동은 충돌 없이 건너뛰고 같은 위치 복사는 원본 교체를 거부한다', async () => {
    const { operations, fs } = setup();
    const request: FsOperationRequest = {
      kind: 'move',
      sources: [{ kind: 'session', session: 1, path: 'readme.txt' }],
      destination: { session: 1, path: '' },
    };
    const move = await operations.fsPrepareOperation(request);
    expect(move.items[0]?.conflict).toBe('none');
    expect((await operations.fsExecuteOperation(move.id, [])).items[0]?.status).toBe('skipped');
    const copy = await operations.fsPrepareOperation({ ...request, kind: 'copy' });
    expect(copy.items[0]?.suggestedName).toBe('readme-copy.txt');
    expect(
      await operations.fsValidateOperationDecisions(copy.id, [
        { itemId: '0', action: 'overwrite', name: null },
      ]),
    ).toEqual([{ itemId: '0', message: expect.any(String) }]);
    expect(fs.kind('/source', 'readme.txt')).toBe('file');
  });

  it('검증 후 이름이 선점되면 그 항목만 실패하고 다른 이동 성공과 실패 원본을 보존한다', async () => {
    const { fs, operations } = setup();
    fs.create('/source', 'other.txt', false);
    const plan = await operations.fsPrepareOperation({
      kind: 'move',
      sources: ['readme.txt', 'other.txt'].map((path) => ({ kind: 'session', session: 1, path })),
      destination: { session: 2, path: '' },
    });
    const decisions: FsOperationDecision[] = [
      { itemId: '0', action: 'rename', name: 'readme-copy.txt' },
    ];
    expect(await operations.fsValidateOperationDecisions(plan.id, decisions)).toEqual([]);
    fs.create('/target', 'readme-copy.txt', false);
    const before = fs.read('/target', 'readme-copy.txt');
    const result = await operations.fsExecuteOperation(plan.id, decisions);
    expect(result.items.map((item) => item.status)).toEqual(['failed', 'committed']);
    expect(fs.kind('/source', 'readme.txt')).toBe('file');
    expect(fs.kind('/source', 'other.txt')).toBeNull();
    expect(fs.kind('/target', 'other.txt')).toBe('file');
    expect(fs.read('/target', 'readme-copy.txt')).toEqual(before);
  });

  it('준비 시 보호된 경로를 거부한다', async () => {
    const { operations } = setup();
    await expect(
      operations.fsPrepareOperation({
        kind: 'createFile',
        sources: [],
        destination: { session: 1, path: '.git/config' },
      }),
    ).rejects.toThrow();
  });
});
