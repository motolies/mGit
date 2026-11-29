// 파일에서 찾기 창의 상태. 조건과 결과는 탭(세션)마다 따로 두어 닫았다 열어도 그대로이고 탭끼리 섞이지 않는다. 창의 자리·핀·
// 최근에 쓴 값은 앱 전체가 함께 쓰고 저장한다.
import type { SessionId, WorkspaceSearchResult } from '@mgit/ipc';
import { captureFocusReturn } from '@mgit/ui';
import { create } from 'zustand';
import { commandTarget } from '../../command-registry';
import { readPref, writePref } from '../../store/prefs';
import {
  DEFAULT_CONDITIONS,
  type FindArea,
  type FindConditions,
  type FindFrame,
  keepSelected,
  pushRecent,
} from './find-query';

/** 저장 키 */
export const PREF_FIND_WINDOW = 'mgit.findWindow';
/** 기억하는 최근 값의 수 */
const RECENT_LIMIT = 20;

/** 탭 하나의 찾기 */
export interface FindPanel {
  conditions: FindConditions;
  replaceOpen: boolean;
  replacement: string;
  result: WorkspaceSearchResult | null;
  /** `result` 가 답한 요청의 키. 지금 조건의 키와 다르면 옛 검색어의 결과다 */
  resultKey: string;
  /** 고른 결과 줄 */
  selected: number;
}

const EMPTY_PANEL: FindPanel = {
  conditions: DEFAULT_CONDITIONS,
  replaceOpen: false,
  replacement: '',
  result: null,
  resultKey: '',
  selected: 0,
};

/** 창을 여는 곳에서 정한 것: 범위와 검색어. 주지 않은 것은 지금 값을 지킨다 */
export interface FindStart {
  area?: FindArea;
  part?: string;
  directory?: string;
  text?: string;
}

/** 최근에 쓴 값의 종류 */
export type RecentKind = 'queries' | 'masks' | 'directories';

/** 저장하는 것 */
interface FindPrefs {
  frame: FindFrame | null;
  pinned: boolean;
  queries: string[];
  masks: string[];
  directories: string[];
}

interface FindWindowState extends FindPrefs {
  open: boolean;
  /** 같은 명령을 다시 실행했을 때 검색칸으로 돌아가라는 신호 */
  focusVersion: number;
  panels: Readonly<Record<SessionId, FindPanel>>;
  /** 그 탭의 찾기 (처음이면 기본값) */
  panel(session: SessionId): FindPanel;
  show(session: SessionId, start?: FindStart): void;
  close(restoreFocus?: boolean): void;
  setConditions(session: SessionId, patch: Partial<FindConditions>): void;
  setPanel(session: SessionId, patch: Partial<Omit<FindPanel, 'conditions'>>): void;
  /** 검색 결과를 넣는다. 같은 조건을 다시 찾은 것이면 보던 줄을 잇는다 */
  applyResult(session: SessionId, key: string, result: WorkspaceSearchResult): void;
  setFrame(frame: FindFrame): void;
  setPinned(pinned: boolean): void;
  remember(kind: RecentKind, value: string): void;
  /** 닫힌 탭의 찾기를 버린다 */
  retain(alive: (session: SessionId) => boolean): void;
}

const DEFAULT_PREFS: FindPrefs = {
  frame: null,
  pinned: false,
  queries: [],
  masks: [],
  directories: [],
};

let returnFocus: (() => void) | null = null;

/** 저장한 값 읽기. 모양이 다르면 기본값 */
function loadPrefs(): FindPrefs {
  const raw = readPref<FindPrefs>(PREF_FIND_WINDOW, DEFAULT_PREFS);
  const texts = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  const frame = raw.frame as Partial<FindFrame> | null;
  return {
    frame:
      frame && [frame.x, frame.y, frame.width, frame.height].every((n) => Number.isFinite(n))
        ? (frame as FindFrame)
        : null,
    pinned: raw.pinned === true,
    queries: texts(raw.queries),
    masks: texts(raw.masks),
    directories: texts(raw.directories),
  };
}

export const useFindWindow = create<FindWindowState>((set, get) => {
  /** 저장할 값을 바꾸고 쓴다 */
  const save = (patch: Partial<FindPrefs>) => {
    set(patch);
    const { frame, pinned, queries, masks, directories } = get();
    writePref(PREF_FIND_WINDOW, { frame, pinned, queries, masks, directories });
  };
  /** 탭 하나의 찾기를 바꾼다 */
  const put = (session: SessionId, panel: FindPanel) =>
    set({ panels: { ...get().panels, [session]: panel } });
  return {
    ...loadPrefs(),
    open: false,
    focusVersion: 0,
    panels: {},
    panel: (session) => get().panels[session] ?? EMPTY_PANEL,
    show: (session, start = {}) => {
      if (!get().open) returnFocus = captureFocusReturn(commandTarget());
      const panel = get().panel(session);
      put(session, { ...panel, conditions: { ...panel.conditions, ...start } });
      set({ open: true, focusVersion: get().focusVersion + 1 });
    },
    close: (restoreFocus = true) => {
      const restore = returnFocus;
      returnFocus = null;
      set({ open: false });
      if (restoreFocus) queueMicrotask(() => restore?.());
    },
    setConditions: (session, patch) => {
      const panel = get().panel(session);
      put(session, { ...panel, conditions: { ...panel.conditions, ...patch } });
    },
    setPanel: (session, patch) => put(session, { ...get().panel(session), ...patch }),
    applyResult: (session, key, result) => {
      const panel = get().panel(session);
      const selected =
        panel.resultKey === key ? keepSelected(panel.result?.hits[panel.selected], result.hits) : 0;
      put(session, { ...panel, result, resultKey: key, selected });
    },
    setFrame: (frame) => save({ frame }),
    setPinned: (pinned) => save({ pinned }),
    remember: (kind, value) => {
      const next = pushRecent(get()[kind], value, RECENT_LIMIT);
      if (next[0] !== get()[kind][0] || next.length !== get()[kind].length)
        save({ [kind]: next } as Partial<FindPrefs>);
    },
    retain: (alive) => {
      const panels = Object.entries(get().panels).filter(([id]) => alive(Number(id)));
      if (panels.length !== Object.keys(get().panels).length)
        set({ panels: Object.fromEntries(panels) });
    },
  };
});
