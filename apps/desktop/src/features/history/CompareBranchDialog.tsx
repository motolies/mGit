// 브랜치 비교 선택 창: Project 트리의 저장소 행(폴더 탭)·루트 행(저장소 탭) 우클릭 "브랜치 비교…" 로 연다. 검색되는
// 목록에서 하나를 고르면 닫고, 고른 것을 기준(A)·현재 브랜치를 대상(B)으로 비교 탭을 연다 (`openCompare` →
// `ComparisonLauncher`). 다른 두 시점은 비교 탭의 기준·대상 칸에서 바꾼다. 폴더 탭에서는 활성 저장소의 숨은 세션이 대상이다.
import { S } from '@mgit/ui';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useModal } from '../../components/use-modal';
import { useAppStore, useSession } from '../../store';
import styles from './CompareBranchDialog.module.css';
import { useFolderDialogTarget } from './folder-target';
import { RefPickPanel } from './RefPickPanel';
import { compareBranchSections, compareTarget, describeRef } from './ref-picker-model';

/** 선택 창이 열려 있을 때만 내용을 그린다 (닫혀 있는 동안 ref 변화에 다시 그리지 않는다) */
export function CompareBranchDialog() {
  const open = useSession((st) => st.comparePicker);
  return open ? <CompareBranchContent /> : null;
}

/** 열린 선택 창. 처음 포커스는 검색칸이고, 닫으면(Esc·고름) 출발한 곳으로 돌아간다 */
function CompareBranchContent() {
  const s = useSession((st) => ({
    id: st.id,
    name: st.name,
    refs: st.refs,
    close: st.closeComparePicker,
    openCompare: st.openCompare,
  }));
  const client = useAppStore((st) => st.client);
  const folder = useFolderDialogTarget();
  const dialogRef = useModal(true);
  const inputRef = useRef<HTMLInputElement>(null);

  // `useModal` 이 연 뒤에 돈다 — 닫힌 `<dialog>` 안에는 먼저 포커스할 수 없다
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const sections = useMemo(() => compareBranchSections(s.refs), [s.refs]);
  const target = compareTarget(s.refs);
  const shown = describeRef(target, s.refs);
  /** 직접 입력한 커밋·식을 확인한다 (실패하면 창을 열어 둔 채 알린다) */
  const verify = useCallback(
    async (text: string) => {
      await client.resolveRevision(s.id, text);
    },
    [client, s.id],
  );
  /** 고른 것을 기준으로 현재 브랜치와 비교한다 */
  const pick = (base: string) => {
    s.close();
    void s.openCompare(base, target, false);
  };
  const title = S.comparison.branch.title(folder?.repoName ?? s.name);

  return (
    <dialog ref={dialogRef} className={styles.dialog} aria-label={title} onClose={s.close}>
      <div className={styles.head}>
        <div className={styles.title}>{title}</div>
        <div className={styles.direction}>
          {S.comparison.branch.direction(
            shown.detail ? `${shown.name} (${shown.detail})` : shown.name,
          )}
        </div>
      </div>
      <RefPickPanel
        label={S.history.compareA}
        sections={sections}
        inputRef={inputRef}
        verify={verify}
        onPick={pick}
      />
    </dialog>
  );
}
