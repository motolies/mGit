import {
  createMockClient,
  createTauriClient,
  type MockSceneName,
  observeMethods,
  parseMockScene,
  pickDirectory,
} from '@mgit/ipc';
import { settingsStorage } from '@mgit/storage';
import { runtimeProfile } from '../runtime';
import { useWorkWindow } from '../work-context';
import type { AppStore } from './app-store';
import { createAppStore } from './app-store';
import { windowView } from './window-state';

/** 명시된 목 행 수를 사용하고 TEST 환경의 기본값은 100, 그 외는 0이다. */
export function mockRowCount(): number {
  const raw = import.meta.env.VITE_MGIT_MOCK;
  const n = raw ? Number(raw) : runtimeProfile().kind === 'test' ? 100 : 0;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** 실행 중에 장면을 고르는 저장 키 (`folder | repo | conflict | none`). 새로 고침만으로 장면을 바꿀 때 쓴다 */
const MOCK_SCENE_KEY = 'mgit.mock.scene';

/**
 * `localStorage['mgit.mock.scene']` 의 장면. 없거나 읽을 수 없으면 undefined(환경 변수를 따른다), `none` 이면 null
 * (장면 없이 시작 화면), 모르는 값이면 경고하고 undefined
 */
function storedMockScene(): MockSceneName | null | undefined {
  let raw: string | null;
  try {
    raw = settingsStorage.getItem(MOCK_SCENE_KEY) ?? null;
  } catch {
    return undefined;
  }
  if (!raw) {
    return undefined;
  }
  if (raw === 'none') {
    return null;
  }
  const scene = parseMockScene(raw);
  if (!scene) {
    console.warn(
      `${MOCK_SCENE_KEY}="${raw}" is not a known scene (folder | repo | conflict | none)`,
    );
    return undefined;
  }
  return scene;
}

/**
 * 목 모드의 장면. 저장 키 `mgit.mock.scene` 이 있으면 그것, 없으면 `VITE_MGIT_MOCK_SCENE`. 둘 다 없으면 null,
 * 환경 변수가 모르는 값이면 경고하고 null (목 모드에서만 부른다 — 실제 앱 경로는 저장 키를 읽지 않는다)
 */
function mockScene(): MockSceneName | null {
  const stored = storedMockScene();
  if (stored !== undefined) {
    return stored;
  }
  const raw = import.meta.env.VITE_MGIT_MOCK_SCENE;
  const scene = parseMockScene(raw);
  if (raw && !scene) {
    console.warn(`VITE_MGIT_MOCK_SCENE="${raw}" is not a known scene (folder | repo | conflict)`);
  }
  return scene;
}

const mockRows = mockRowCount();

/** 앱 전역 스토어. 목 모드면 코어 대신 합성 그래프(와 장면 데이터)를 쓴다 */
const appStore = createAppStore(
  mockRows > 0
    ? {
        // 목 메서드도 실제 명령처럼 성능 기록기(메모리 모드)가 호출·이벤트를 셀 수 있게 감싼다 (기록기가 없으면 그대로 부른다)
        client: observeMethods(createMockClient({ rows: mockRows, scene: mockScene() }), {
          events: true,
        }),
        pickDirectory: async () => `/mock/repo-${mockRows}`,
      }
    : {
        client: createTauriClient(),
        // 창 제목은 부르는 흐름이 정한다 (저장소 열기·폴더 스캔·clone·새 저장소·워크트리 폴더)
        pickDirectory,
      },
);

/** 전역 명령은 포커스 창에서 실행하고 각 셸은 자기 창의 탭과 도구를 구독한다 */
export const useAppStore = Object.assign(function useScopedAppStore<T>(select: (s: AppStore) => T) {
  const { id } = useWorkWindow();
  return appStore((s) => select(windowView(s, id)));
}, appStore);
