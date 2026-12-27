import type { IpcClient, PullRequest, RemoteProject } from '@mgit/ipc';
import { createStore } from 'zustand/vanilla';
import { describeError } from '../../store/errors';
import type { FolderStore } from '../../store/folder-store';
import { getFolderStore } from '../../store/session-registry';

interface RequestRow {
  key: string;
  path: string;
  pr: PullRequest;
}

interface Issue {
  path: string;
  kind: 'disconnected' | 'unsupported' | 'failed';
  error?: string;
}

interface RequestState {
  targets: readonly string[] | null;
  loading: boolean;
  rows: RequestRow[];
  issues: Issue[];
  refresh(client: IpcClient, paths: readonly string[]): Promise<void>;
}

// 탭을 옮겨 다른 폴더에서 조회해도 앱 전체의 동시 조회 수는 4개까지다. 새 조회로 대체된 조회의 호출은 세지 않는다.
let available = 4;
const waiting: (() => void)[] = [];

/** 자리를 기다렸다가 실행이 끝나거나 조회가 대체되면 다음 대기자에게 넘긴다. */
async function limited(run: () => Promise<void>, superseded: Promise<void>) {
  if (available > 0) available--;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    await Promise.race([run(), superseded]);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else available++;
  }
}

/** 같은 원격을 보는 저장소와 워크트리를 하나로 묶는 키. GitHub 는 프로젝트 이름의 대소문자를 가리지 않는다. */
function projectKey({ kind, host, project }: RemoteProject) {
  return JSON.stringify([
    kind,
    host.toLowerCase(),
    kind === 'github' ? project.toLowerCase() : project,
  ]);
}

/** 갱신 시각을 알 수 없는 요청은 맨 뒤로 보낸다. */
function updated(row: RequestRow) {
  return Date.parse(row.pr.updatedAt ?? '') || 0;
}

/** 조회 시작 시점의 대상과 결과를 세션에 묶고, 새 조회나 세션 종료 후 도착한 응답을 버린다. */
function createRequests(folder: FolderStore) {
  const id = folder.getState().id;
  let supersede = () => {};
  return createStore<RequestState>((set, get) => ({
    targets: null,
    loading: false,
    rows: [],
    issues: [],
    async refresh(client, paths) {
      supersede();
      const superseded = new Promise<void>((resolve) => {
        supersede = resolve;
      });
      const targets = [...paths];
      set({ targets, loading: true, rows: [], issues: [] });
      const current = () => get().targets === targets && getFolderStore(id) === folder;
      const rows: RequestRow[] = [];
      const issues: Issue[] = [];
      /** 경로마다 자리를 얻어 실행하고 실패를 그 경로에 기록한다. */
      const each = (items: Iterable<string>, run: (path: string) => Promise<void>) =>
        Promise.all(
          Array.from(items, (path) =>
            limited(async () => {
              if (!current()) return;
              try {
                await run(path);
              } catch (error) {
                issues.push({ path, kind: 'failed', error: describeError(error) });
              }
            }, superseded),
          ),
        );
      /** 계정이 연결된 프로젝트만 돌려주고, 아니면 이유를 기록한다. */
      const connected = (path: string, project: RemoteProject | null) => {
        if (project?.accountId) return project;
        issues.push({ path, kind: project ? 'disconnected' : 'unsupported' });
        return null;
      };

      // 프로젝트는 로컬 원격 설정으로 판별하고, 호스팅 서버에는 프로젝트마다 첫 경로로 한 번만 묻는다.
      const groups = new Map<string, string>();
      await each(targets, async (path) => {
        const project = connected(path, await client.folderRemoteProject(id, path));
        if (!project) return;
        const key = projectKey(project);
        const first = groups.get(key);
        if (first === undefined || path.localeCompare(first) < 0) groups.set(key, path);
      });
      if (!current()) return;
      await each(groups.values(), async (path) => {
        const { project: found, requests } = await client.folderPullRequests(id, path);
        const project = connected(path, found);
        if (!project) return;
        for (const pr of requests) {
          const key = JSON.stringify([projectKey(project), pr.number ?? pr.webUrl]);
          rows.push({ key, path, pr });
        }
      });
      if (!current()) return;
      // 시간이 같으면 경로로 순서를 고정한다.
      rows.sort((a, b) => updated(b) - updated(a) || a.path.localeCompare(b.path));
      set({ loading: false, issues, rows });
    },
  }));
}

const sessions = new WeakMap<FolderStore, ReturnType<typeof createRequests>>();

/** 도구 창이 닫혀도 폴더 세션이 살아 있는 동안은 이전 결과를 유지한다. */
export function requestsFor(folder: FolderStore) {
  let state = sessions.get(folder);
  if (!state) {
    state = createRequests(folder);
    sessions.set(folder, state);
  }
  return state;
}
