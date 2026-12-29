import { S } from '@mgit/ui';
import { useFolder } from '../../store';
import { type FolderState, visibleSummaries } from '../../store/folder-store';
import { useSelectedRepos } from './use-selected-repos';

type Source = Pick<FolderState, 'repos' | 'summaries' | 'filter' | 'sort' | 'branchFilter'>;

/** 개요 필터는 선택을 바꾸지 않는다. 미확인 저장소도 대상 수에서 빼지 않는다. */
export function batchScope(source: Source, selected: readonly string[]) {
  const { repos, summaries, filter, sort, branchFilter } = source;
  return scopeForRows(
    { repos, summaries },
    selected,
    visibleSummaries(summaries, filter, sort, branchFilter).map((r) => r.path),
  );
}

/** 표와 툴바가 같은 기준으로 숨김과 상태 미확인 수를 센다. */
export function scopeForRows(
  { repos, summaries }: Pick<Source, 'repos' | 'summaries'>,
  selected: readonly string[],
  displayed: readonly string[],
) {
  const all = repos.map((r) => r.path);
  const targets = selected.length ? selected : all;
  const shown = new Set(displayed);
  const rows = new Map(summaries.map((r) => [r.path, r]));
  const visible = targets.filter((p) => shown.has(p));
  const outside = targets.filter((p) => !shown.has(p));
  const hidden = outside.filter((p) => rows.has(p));
  const unknown = new Set(
    targets.filter((p) => {
      const row = rows.get(p);
      return !row || row.error != null || (!row.detached && !row.branch);
    }),
  );
  const t = S.folder.batch;
  const scope = selected.length ? t.selected(selected.length) : t.allRepos(all.length);
  const summary = [
    scope,
    hidden.length ? t.hidden(hidden.length) : '',
    unknown.size ? t.unknown(unknown.size) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return { rows, all, selected, targets, visible, hidden, unknown, outside, summary, scope };
}

/** 상단 동기화 버튼도 개요와 같은 대상 정보를 표시한다. */
export function useSyncScope() {
  const f = useFolder(({ repos, summaries, filter, sort, branchFilter, refreshedAt, error }) => ({
    refreshedAt,
    error,
    repos,
    summaries,
    filter,
    sort,
    branchFilter,
  }));
  const selected = useSelectedRepos();
  if (!f) return null;
  const scope = batchScope(f, selected);
  return f.refreshedAt === null && f.error === null ? { ...scope, summary: scope.scope } : scope;
}
