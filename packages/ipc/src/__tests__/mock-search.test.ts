import { describe, expect, it } from 'vitest';
import { createMockClient } from '../mock/mock-client';
import type { WorkspaceSearchQuery } from '../types';

const query: WorkspaceSearchQuery = {
  pattern: { text: 'e', regex: false, caseSensitive: false, wholeWord: false },
  filter: { scope: '', recursive: true, pathFilter: '', fileMask: '' },
  drafts: [],
};
/** 실제 목 워크스페이스의 파일을 찾고 같은 파일의 초안을 검색한다. */
describe('workspace search', () => {
  it('searches draft lines with scope, case, whole word, and mask controls', async () => {
    const client = createMockClient({ rows: 100, scene: 'folder', progressIntervalMs: 0 });
    const [root = ''] = await client.takeStartupPaths();
    const { session } = await client.openFolder(root, () => {});
    const result = await client.workspaceSearch(session, 'files', query);
    expect(result.hits.length).toBeGreaterThan(0);
    const path = result.hits[0]?.path ?? '';
    const draft: WorkspaceSearchQuery = {
      pattern: { text: 'Needle', regex: false, caseSensitive: true, wholeWord: false },
      filter: query.filter,
      drafts: [{ path, text: 'first\nNeedle Needles\nlast' }],
    };
    const find = (q: Partial<WorkspaceSearchQuery>) =>
      client.workspaceSearch(session, 'content', { ...draft, ...q });
    const content = await find({});
    expect(content.hits).toHaveLength(1);
    expect(content.hits[0]).toMatchObject({
      path,
      line: 2,
      column: 1,
      text: 'Needle Needles',
      matches: [
        { start: 0, end: 6 },
        { start: 7, end: 13 },
      ],
      matchCount: 2,
    });
    expect([content.matchTotal, content.fileTotal]).toEqual([2, 1]);
    const word = await find({ pattern: { ...draft.pattern, wholeWord: true } });
    expect(word.hits[0]?.matches).toEqual([{ start: 0, end: 6 }]);
    const dir = path.split('/').slice(0, -1).join('/');
    const name = path.split('/').pop() ?? '';
    const filtered = async (filter: Partial<WorkspaceSearchQuery['filter']>) =>
      (await find({ filter: { ...draft.filter, ...filter } })).hits.length;
    expect(await filtered({ fileMask: name })).toBe(1);
    expect(await filtered({ fileMask: `!${name}` })).toBe(0);
    expect(await filtered({ fileMask: '*.none' })).toBe(0);
    expect(await filtered({ scope: dir, recursive: false })).toBe(1);
    expect(await filtered({ scope: path })).toBe(1);
    expect((await find({ filter: { ...draft.filter, scope: 'does-not-exist' } })).problem).toEqual({
      kind: 'scopeMissing',
    });
    expect(
      (await find({ pattern: { ...draft.pattern, text: '[', regex: true } })).problem,
    ).toMatchObject({ kind: 'pattern' });
    expect((await find({ filter: { ...draft.filter, fileMask: '[a' } })).problem).toMatchObject({
      kind: 'mask',
    });
  });

  it('previews, applies with a revision check, and undoes a replace', async () => {
    const client = createMockClient({ rows: 100, scene: 'folder', progressIntervalMs: 0 });
    const [root = ''] = await client.takeStartupPaths();
    const { session } = await client.openFolder(root, () => {});
    const files = await client.workspaceSearch(session, 'files', query);
    const path = files.hits.find((hit) => hit.repo !== null)?.path ?? '';
    const before = await client.fsReadEditableFile(session, path);
    if (before.kind !== 'text') throw new Error(`text file expected: ${path}`);
    const word = before.text.match(/[a-z]{3,}/)?.[0] ?? '';
    const pattern = { text: word, regex: false, caseSensitive: true, wholeWord: false };
    const replacement = 'ZZ';
    const filter = { ...query.filter, pathFilter: path };
    const preview = await client.workspaceReplacePreview(session, 'replace', {
      pattern,
      filter,
      replacement,
      drafts: [],
    });
    const file = preview.files.find((f) => f.path === path);
    if (!file) throw new Error('preview should include the file');
    const choice = { path, revision: file.revision, excluded: [] };
    const [applied] = await client.workspaceReplaceApply(session, {
      pattern,
      replacement,
      files: [choice],
    });
    if (applied?.kind !== 'applied') throw new Error(`applied expected: ${applied?.kind}`);
    expect(applied.replaced).toBe(file.matches);
    const after = await client.fsReadEditableFile(session, path);
    expect(after.kind === 'text' && after.text.includes('ZZ')).toBe(true);
    // 미리보기 revision 이 낡았으면 건너뛴다
    expect(
      await client.workspaceReplaceApply(session, { pattern, replacement, files: [choice] }),
    ).toEqual([{ kind: 'skipped', path, reason: 'changed' }]);
    const undone = await client.workspaceReplaceUndo(session, [
      { path, backup: applied.backup, revision: applied.revision },
    ]);
    expect(undone).toEqual([{ kind: 'restored', path }]);
    const restored = await client.fsReadEditableFile(session, path);
    expect(restored.kind === 'text' && restored.text).toBe(before.text);
    // 초안이 있는 파일은 사유와 함께 뺀다
    const drafted = await client.workspaceReplacePreview(session, 'draft', {
      pattern,
      filter,
      replacement,
      drafts: [path],
    });
    expect(drafted.excluded).toContainEqual({ path, reason: 'draft' });
  });

  it('lists every candidate file of content search, sorted, with repo dirs', async () => {
    const client = createMockClient({ rows: 100, scene: 'folder', progressIntervalMs: 0 });
    const [root = ''] = await client.takeStartupPaths();
    const { session } = await client.openFolder(root, () => {});
    const listed = await client.workspaceFiles(session, 'files');
    const everything = await client.workspaceSearch(session, 'all', query);
    const known = new Set(listed.files);
    expect(everything.hits.every((hit) => known.has(hit.path))).toBe(true);
    expect(listed.files.length).toBeGreaterThanOrEqual(everything.fileTotal);
    expect(listed.files).toEqual([...listed.files].sort());
    expect(listed.repos.length).toBeGreaterThan(0);
    expect(listed.repos.every((repo) => !repo.startsWith('/'))).toBe(true);
    expect(listed.cancelled).toBe(false);
  });
});
