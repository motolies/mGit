// 파일에서 찾기 창의 순수 계산: 조건 → 검색 요청, 결과 줄에서 보일 글자, 고른 줄 잇기, 디렉터리 후보, 창의 자리.
import type { SearchFilter, SearchPattern, TextSpan, WorkspaceSearchHit } from '@mgit/ipc';
import type { RootSpace } from '../../store/root-space';

/** 찾을 범위: 탭 전체 / 저장소(폴더·그룹 탭)나 모듈(저장소 탭) 하나 / 디렉터리 */
export type FindArea = 'project' | 'part' | 'directory';

/** 창에서 고른 조건. 접은 필터·끈 마스크의 글자도 남겨 둔다 (다시 펼치면 그대로다) */
export interface FindConditions {
  text: string;
  regex: boolean;
  caseSensitive: boolean;
  wholeWord: boolean;
  area: FindArea;
  /** 저장소나 모듈의 공간 경로 */
  part: string;
  /** 디렉터리 칸에 적은 글자 */
  directory: string;
  recursive: boolean;
  maskOn: boolean;
  mask: string;
  filterOpen: boolean;
  pathFilter: string;
}

export const DEFAULT_CONDITIONS: FindConditions = {
  text: '',
  regex: false,
  caseSensitive: false,
  wholeWord: false,
  area: 'project',
  part: '',
  directory: '',
  recursive: true,
  maskOn: false,
  mask: '',
  filterOpen: false,
  pathFilter: '',
};

/** 검색·바꾸기가 함께 쓰는 요청 */
export interface FindRequest {
  pattern: SearchPattern;
  filter: SearchFilter;
}

/**
 * 디렉터리 칸의 글자를 공간 경로로: 붙여 넣은 절대 경로는 공간 경로로 바꾸고, 앞의 `./` 와 앞뒤 `/` 를 뗀다. 공간 밖의 절대
 * 경로는 앞의 `/` 만 떼므로 "없는 범위" 로 보인다
 */
export function directoryScope(text: string, space: RootSpace | null): string {
  const trimmed = text.trim();
  const inside = trimmed.startsWith('/')
    ? space?.toRel(trimmed.replace(/(.)\/+$/, '$1'))
    : undefined;
  return (inside ?? trimmed).replace(/^(?:\.?\/+)+|\/+$/g, '').replace(/^\.$/, '');
}

/** 조건을 검색 요청으로. 하위 포함은 디렉터리 범위에서만 끌 수 있고, 접은 경로 필터와 끈 마스크는 걸지 않는다 */
export function findRequest(c: FindConditions, space: RootSpace | null): FindRequest {
  return {
    pattern: {
      text: c.text,
      regex: c.regex,
      caseSensitive: c.caseSensitive,
      wholeWord: c.wholeWord,
    },
    filter: {
      scope:
        c.area === 'project' ? '' : c.area === 'part' ? c.part : directoryScope(c.directory, space),
      recursive: c.area !== 'directory' || c.recursive,
      pathFilter: c.filterOpen ? c.pathFilter.trim() : '',
      fileMask: c.maskOn ? c.mask.trim() : '',
    },
  };
}

/** 범위·필터·마스크로 좁혀 찾는 중인지 (결과가 없을 때 전체에서 찾기를 권한다) */
export function isNarrowed({ filter }: FindRequest): boolean {
  return (
    filter.scope !== '' || !filter.recursive || filter.pathFilter !== '' || filter.fileMask !== ''
  );
}

/** 결과 줄 하나에서 보일 글자: 앞을 잘랐는지, 글자, 그 안의 일치 */
export interface HitLine {
  cut: boolean;
  text: string;
  spans: TextSpan[];
}

/** 첫 일치 앞에 이만큼 넘게 글자가 있으면 앞을 자른다 (일치가 줄 끝의 …에 묻히지 않게) */
const LEAD_LIMIT = 80;
/** 앞을 자를 때 첫 일치 앞에 남기는 글자 수 */
const LEAD_KEEP = 40;

/** 결과 줄의 보일 글자: 앞 공백을 떼고(일치가 시작되기 전까지만), 첫 일치가 멀면 그 앞을 자른다 */
export function hitLine(hit: WorkspaceSearchHit): HitLine {
  const first = hit.matches[0]?.start ?? hit.text.length;
  const indent = hit.textStart === 0 ? (hit.text.match(/^\s*/)?.[0].length ?? 0) : 0;
  const trimmed = Math.min(indent, first);
  const from = first - trimmed > LEAD_LIMIT ? first - LEAD_KEEP : trimmed;
  return {
    cut: hit.textStart > 0 || from > trimmed,
    text: hit.text.slice(from),
    spans: hit.matches.map((m) => ({ start: m.start - from, end: m.end - from })),
  };
}

/** 다시 찾은 결과에서 보던 줄(같은 파일·같은 줄, 없으면 같은 파일의 가장 가까운 줄)의 번호. 없으면 0 */
export function keepSelected(
  before: WorkspaceSearchHit | undefined,
  hits: readonly WorkspaceSearchHit[],
): number {
  if (!before) return 0;
  let best = -1;
  for (const [i, hit] of hits.entries()) {
    if (hit.path !== before.path) continue;
    const gap = Math.abs(hit.line - before.line);
    if (best < 0 || gap < Math.abs((hits[best]?.line ?? 0) - before.line)) best = i;
  }
  return Math.max(0, best);
}

/** 파일 목록의 디렉터리 경로 (중복 없이, 정렬) */
export function directoriesOf(files: readonly string[]): string[] {
  const out = new Set<string>();
  for (const file of files) {
    let end = file.lastIndexOf('/');
    while (end > 0) {
      const dir = file.slice(0, end);
      if (out.has(dir)) break;
      out.add(dir);
      end = dir.lastIndexOf('/');
    }
  }
  return [...out].sort();
}

/** 입력에 맞는 디렉터리 후보: 앞에서부터 맞은 것 먼저, 그다음 안에 든 것 (대소문자 무시) */
export function suggestDirectories(
  directories: readonly string[],
  text: string,
  limit: number,
): string[] {
  const query = text.trim().replace(/^\/+/, '').toLowerCase();
  const starts: string[] = [];
  const contains: string[] = [];
  for (const dir of directories) {
    const at = dir.toLowerCase().indexOf(query);
    if (at === 0) starts.push(dir);
    else if (at > 0 && contains.length < limit) contains.push(dir);
    if (starts.length >= limit) break;
  }
  return [...starts, ...contains].slice(0, limit);
}

/** 최근에 쓴 값을 맨 앞에 둔다. 빈 값은 기억하지 않는다 */
export function pushRecent(list: readonly string[], value: string, limit: number): string[] {
  if (value.trim() === '' || list[0] === value) return [...list];
  return [value, ...list.filter((item) => item !== value)].slice(0, limit);
}

/** 창의 자리와 크기 (px) */
export interface FindFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 크기를 바꾸는 손잡이의 방향 (나침반) */
export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** 창의 처음 크기(화면보다 크면 줄인다)와 최소 크기, 화면 가장자리 여백 */
const FRAME_DEFAULT = { width: 1040, height: 820 };
const FRAME_MIN = { width: 640, height: 420 };
const FRAME_MARGIN = 8;

/** 창을 화면 안으로 맞춘다. 화면이 최소 크기보다 작으면 화면에 맞춘다 */
export function clampFrame(
  frame: FindFrame,
  viewport: { width: number; height: number },
): FindFrame {
  const sized = (size: number, min: number, space: number) =>
    Math.min(Math.max(size, min), Math.max(0, space - FRAME_MARGIN * 2));
  const width = sized(frame.width, FRAME_MIN.width, viewport.width);
  const height = sized(frame.height, FRAME_MIN.height, viewport.height);
  const place = (at: number, size: number, space: number) =>
    Math.max(FRAME_MARGIN, Math.min(at, space - size - FRAME_MARGIN));
  return {
    x: place(frame.x, width, viewport.width),
    y: place(frame.y, height, viewport.height),
    width,
    height,
  };
}

/** 저장한 자리가 없을 때: 화면 가운데 */
export function defaultFrame(viewport: { width: number; height: number }): FindFrame {
  const width = Math.min(FRAME_DEFAULT.width, viewport.width - 48);
  const height = Math.min(FRAME_DEFAULT.height, viewport.height - 48);
  return clampFrame(
    { x: (viewport.width - width) / 2, y: (viewport.height - height) / 2, width, height },
    viewport,
  );
}

/** 손잡이를 (dx, dy) 만큼 끈 자리. 왼쪽·위를 끌면 반대쪽 가장자리가 그대로 있다 */
export function resizeFrame(from: FindFrame, edge: ResizeEdge, dx: number, dy: number): FindFrame {
  const width = Math.max(
    FRAME_MIN.width,
    from.width + (edge.includes('e') ? dx : edge.includes('w') ? -dx : 0),
  );
  const height = Math.max(
    FRAME_MIN.height,
    from.height + (edge.includes('s') ? dy : edge.includes('n') ? -dy : 0),
  );
  return {
    x: edge.includes('w') ? from.x + from.width - width : from.x,
    y: edge.includes('n') ? from.y + from.height - height : from.y,
    width,
    height,
  };
}
