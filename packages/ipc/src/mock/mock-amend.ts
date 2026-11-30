// 폴더의 마지막 커밋 합치기(amend) 흉내 (코어 `folder_amend.rs`). 장면의 HEAD 는 브랜치 목록(`folderBranches`)의 것이고,
// 메시지는 전체 타임라인에서 그 커밋의 제목이다. 합친 저장소는 새 해시·메시지를 기억한다. 흉내 내지 않는 것: 백업 ref,
// 게시 확인 실패, hook 거부, 빈 커밋

import type { AmendBlock, AmendPreview, AmendTarget } from '../types';
import { oidOf } from './mock-graph-source';
import { mockReason, pick } from './mock-l10n';
import type { MockFolderData, MockTimeline } from './mock-workspace';

/** 합친 뒤의 HEAD 커밋 */
export interface MockAmendedHead {
  oid: string;
  message: string;
  /** 합친 횟수 (다음 해시를 정한다) */
  times: number;
}

/** 타임라인에 없는 저장소(워크트리)의 HEAD 와 합친 커밋의 해시 번호가 시작하는 곳 */
const AMEND_OID_BASE = 90_000_000;

/** 저장소 하나의 지금 HEAD 와 합칠 수 없는 사유 */
interface MockHead {
  branch: string | null;
  oid: string;
  message: string;
  blocked: AmendBlock | null;
}

/** 저장소의 요약 줄 번호 */
function indexOf(data: MockFolderData, repo: string): number {
  return data.folderSummaries.findIndex((s) => s.path === repo);
}

/** 저장소의 지금 HEAD. 업스트림보다 앞선 커밋이 없으면(ahead 0) 게시된 것으로 본다 */
function headOf(all: MockTimeline, data: MockFolderData, repo: string): MockHead {
  const at = indexOf(data, repo);
  const summary = data.folderSummaries[at];
  const amended = data.amended?.[repo];
  const head = data.folderBranches.repos.find((r) => r.path === repo)?.head;
  const known = head && head.state !== 'unborn' ? head.oid : oidOf(AMEND_OID_BASE + at, 1);
  const oid = amended?.oid ?? known;
  const branch = summary?.detached ? null : (summary?.branch ?? null);
  const subject = all.graph.rows.find((r) => r.oid === oid)?.subject;
  return {
    branch,
    oid,
    message: amended?.message ?? subject ?? pick('마지막 커밋', 'Last commit'),
    blocked: summary?.error
      ? 'readFailed'
      : branch === null
        ? 'detached'
        : summary?.ahead === 0
          ? 'published'
          : null,
  };
}

/** 합칠 커밋 미리보기 (코어 `folder_amend_preview`): 경로순, 폴더 밖 저장소가 있으면 거부, 빈 목록은 빈 결과 */
export function mockAmendPreview(
  all: MockTimeline,
  data: MockFolderData,
  repos: readonly string[],
): AmendPreview[] {
  for (const path of repos) {
    if (!data.openFolder.some((r) => r.path === path)) {
      throw new Error(`Not a repository in this folder: ${path}`);
    }
  }
  return [...repos].sort().map((path) => {
    const name = data.folderSummaries[indexOf(data, path)]?.name ?? path.split('/').pop() ?? path;
    const head = headOf(all, data, path);
    if (head.blocked === 'readFailed') {
      return {
        path,
        name,
        branch: null,
        head: null,
        subject: null,
        message: null,
        blocked: head.blocked,
        detail: data.folderSummaries[indexOf(data, path)]?.error ?? null,
      };
    }
    return {
      path,
      name,
      branch: head.branch,
      head: head.oid,
      subject: head.message.split('\n', 1)[0] ?? '',
      message: head.message,
      blocked: head.blocked,
      detail: null,
    };
  });
}

/** 실행 직전의 재확인 (코어 `prepare`): 건너뛸 사유. 합칠 수 있으면 null */
export function mockAmendSkip(
  all: MockTimeline,
  data: MockFolderData,
  target: AmendTarget,
): string | null {
  const head = headOf(all, data, target.path);
  if (head.branch === null) {
    return mockReason.amendDetached();
  }
  if (head.branch !== target.branch || head.oid !== target.head) {
    return mockReason.changedSincePreview();
  }
  return head.blocked === 'published' ? mockReason.amendPublished() : null;
}

/** 합친다: 새 해시와 메시지(`message` 가 없으면 기존 메시지)를 기억하고 브랜치 목록의 HEAD 를 옮긴다 */
export function applyMockAmend(
  all: MockTimeline,
  data: MockFolderData,
  repo: string,
  message: string | null,
): void {
  const before = headOf(all, data, repo);
  const times = (data.amended?.[repo]?.times ?? 0) + 1;
  const oid = oidOf(AMEND_OID_BASE + 1_000 * (indexOf(data, repo) + 1) + times, 1);
  data.amended = {
    ...data.amended,
    [repo]: { oid, message: message ?? before.message, times },
  };
  data.folderBranches = {
    ...data.folderBranches,
    repos: data.folderBranches.repos.map((r) =>
      r.path === repo && r.head?.state === 'attached' ? { ...r, head: { ...r.head, oid } } : r,
    ),
  };
}
