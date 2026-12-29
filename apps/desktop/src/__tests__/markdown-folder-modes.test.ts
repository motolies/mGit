import { beforeEach, expect, it, vi } from 'vitest';

const key = 'mgit.markdown.folderModes';
beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

it('가장 가까운 설정을 따르고 현재와 같은 값도 직접 지정하면 남긴다', async () => {
  const {
    setFolderMode,
    getFolderMode,
    markdownFolderMode,
    resetDescendantModes,
    subscribeFolderModes,
  } = await import('../store/markdown-folder-modes');
  const changed = vi.fn();
  const off = subscribeFolderModes(changed);
  setFolderMode('/', 'split');
  setFolderMode('/w/docs/', 'preview');
  setFolderMode('/w/docs/기획', 'preview');
  setFolderMode('/w/docs/기획/초안', 'edit');
  setFolderMode('/w/docs-old', 'edit');
  setFolderMode('/w/docs', 'split');
  expect(markdownFolderMode('/w/docs/기획/설계/readme.md')).toBe('preview');
  expect(markdownFolderMode('/w/docs/기획/초안/guide.md')).toBe('edit');
  expect(markdownFolderMode('/note.md')).toBe('split');
  expect(getFolderMode('/w/docs')).toEqual({ own: 'split', inherited: 'split', descendants: 2 });
  changed.mockClear();
  resetDescendantModes('/w/docs/');
  expect(changed).toHaveBeenCalledTimes(1);
  off();
  expect(markdownFolderMode('/w/docs/기획/초안/guide.md')).toBe('split');
  expect(getFolderMode('/w/docs').own).toBe('split');
  expect(markdownFolderMode('/w/docs-old/a.md')).toBe('edit');
  setFolderMode('/w/docs', null);
  expect(getFolderMode('/w/docs').own).toBeNull();
  expect(changed).toHaveBeenCalledTimes(1);
});

it('직접 지정만 복원하며 잘못된 경로나 모드는 건너뛴다', async () => {
  localStorage.setItem(key, JSON.stringify({ '/a': 'preview', '/a/b': 'bad', relative: 'split' }));
  const store = await import('../store/markdown-folder-modes');
  expect(store.markdownFolderMode('/a/b/readme.md')).toBe('preview');
  store.setFolderMode('/a/c', 'split');
  expect(JSON.parse(localStorage.getItem(key) ?? '{}')).toEqual({
    '/a': 'preview',
    '/a/c': 'split',
  });
  vi.resetModules();
  const restored = await import('../store/markdown-folder-modes');
  expect(restored.markdownFolderMode('/a/c/new.md')).toBe('split');
});
