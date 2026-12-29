import { joinRoot, relativeTo } from './fs-path';
import { readPref, writePref } from './prefs';

export type MarkdownMode = 'edit' | 'preview' | 'split';
const key = 'mgit.markdown.folderModes';
const listeners = new Set<() => void>();

/** 실제 절대 경로에 지정한 보기만 복원한다. */
function readModes() {
  const result = new Map<string, MarkdownMode>();
  for (const [path, mode] of Object.entries(readPref<Record<string, unknown>>(key, {}))) {
    if (!path.startsWith('/') || path.split('/').some((part) => part === '.' || part === '..'))
      continue;
    if (mode === 'edit' || mode === 'preview' || mode === 'split')
      result.set(joinRoot(path, ''), mode);
  }
  return result;
}

const modes = readModes();

/** 한 번의 설정 변경을 저장하고 열린 편집기에 전달한다. */
function publish() {
  writePref(key, Object.fromEntries(modes));
  for (const listener of listeners) listener();
}

/** 파일이나 폴더의 바로 위부터 파일 시스템 루트까지 가장 가까운 지정을 찾는다. */
export function markdownFolderMode(absoluteFilePath: string): MarkdownMode {
  let path = absoluteFilePath;
  while (path !== '/') {
    const index = path.lastIndexOf('/');
    if (index < 0) break;
    path = path.slice(0, index) || '/';
    const mode = modes.get(path);
    if (mode) return mode;
  }
  return 'edit';
}

/** 현재 폴더 자신과 접두어만 같은 형제는 제외한다. */
function descendants(dir: string) {
  return Array.from(modes.keys()).filter((path) => path !== dir && relativeTo(dir, path) !== null);
}

/** 메뉴에서 직접 지정과 상속을 구분해 보여 준다. */
export function getFolderMode(dir: string) {
  const path = joinRoot(dir, '');
  return {
    own: modes.get(path) ?? null,
    inherited: markdownFolderMode(path),
    descendants: descendants(path).length,
  };
}

/** 상위 설정과 같은 값도 직접 선택했다면 예외로 남긴다. */
export function setFolderMode(dir: string, mode: MarkdownMode | null) {
  const path = joinRoot(dir, '');
  if ((modes.get(path) ?? null) === mode) return;
  if (mode === null) modes.delete(path);
  else modes.set(path, mode);
  publish();
}

/** 하위 폴더의 지정만 한 번에 해제한다. */
export function resetDescendantModes(dir: string) {
  const paths = descendants(joinRoot(dir, ''));
  if (!paths.length) return;
  for (const path of paths) modes.delete(path);
  publish();
}

/** 이동과 삭제가 확정된 설정을 모아서 옮긴다. 같은 목적지에는 이동한 설정을 우선한다. */
export function remapFolderModes(mapped: (path: string) => string | null) {
  const moved = new Map<string, MarkdownMode>();
  let changed = false;
  for (const [path, mode] of modes) {
    const next = mapped(path);
    if (next === path) continue;
    changed = true;
    modes.delete(path);
    if (next !== null) moved.set(next, mode);
  }
  if (!changed) return;
  for (const [path, mode] of moved) modes.set(path, mode);
  publish();
}

/** 설정 변경을 구독하고 편집기가 사라지면 해제한다. */
export function subscribeFolderModes(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
