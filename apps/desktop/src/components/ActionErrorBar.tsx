import { useState } from 'react';
import { useAppStore, useHasSession, useSession } from '../store';
import styles from './ActionErrorBar.module.css';

/** 오류 한 줄. 누르면 닫힌다. 나타날 때 바로 읽힌다 (W19 ③ — 단추의 뜻은 그대로 두고 감싼 칸이 알린다) */
function ErrorLine({ error, clear }: { error: string | null; clear: () => void }) {
  if (!error) {
    return null;
  }
  return (
    <div role="alert">
      <button type="button" className={styles.bar} onClick={clear} title={error}>
        {error}
      </button>
    </div>
  );
}

/**
 * 마운트한 뒤에 생긴 오류만 돌려준다. 처음 값은 다른 화면에서 난 오류이므로 숨기고, 값이 한 번이라도 바뀌거나 비면 기준을
 * 버린다 — 쓰기는 시작할 때 오류를 비우므로 같은 문구로 다시 실패해도 보인다
 */
function useErrorSinceMount(error: string | null): string | null {
  const [stale, setStale] = useState(error);
  if (stale !== null && stale !== error) {
    setStale(null);
  }
  return error === stale ? null : error;
}

/**
 * 쓰기 동작 오류 표시. 우측 패널이 커밋 상세일 때도 보이도록 앱 상단에 둔다. 클릭하면 닫힌다. 범위 세션의 오류다 — 폴더
 * 탭에서는 활성 저장소의 숨은 세션(파일 히스토리·외부 diff 도구가 실패한 사유)이 여기에 보인다 (W13). 대화상자 안에는
 * `DialogErrorBar` 를 쓴다
 */
export function ActionErrorBar() {
  const hasSession = useHasSession();
  const error = useSession((st) => st.actionError);
  const clear = useSession((st) => st.clearActionError);
  return hasSession ? <ErrorLine error={error} clear={clear} /> : null;
}

/**
 * 대화상자 안의 쓰기 오류 표시: 모달이 상단 오류 줄을 가리므로 안쪽에도 둔다. 대화상자를 열기 전에 난 오류는 그 대화상자와
 * 관계없으므로 보이지 않는다 (상단 줄에는 남는다). 대화상자가 열릴 때 마운트되는 자리에 그려야 한다
 */
export function DialogErrorBar() {
  const hasSession = useHasSession();
  const error = useErrorSinceMount(useSession((st) => st.actionError));
  const clear = useSession((st) => st.clearActionError);
  return hasSession ? <ErrorLine error={error} clear={clear} /> : null;
}

/** 대화상자 안의 앱 수준 오류 표시. 툴바의 오류를 가리는 대화상자 안에 두며, 열기 전에 난 오류는 보이지 않는다 */
export function DialogLastErrorBar() {
  const error = useErrorSinceMount(useAppStore((st) => st.lastError));
  const clear = useAppStore((st) => st.clearError);
  return <ErrorLine error={error} clear={clear} />;
}
