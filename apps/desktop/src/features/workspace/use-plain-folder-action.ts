import { S } from '@mgit/ui';
import { useAppStore, useFolder } from '../../store';
import { isPlainFolder } from '../../store/folder-store';
import { initHereFlow, type PromptApi } from '../home/repo-flows';

/** 일반 폴더 탭의 안내와 그 옆의 동작 하나 */
export interface PlainFolderAction {
  /** 지금 상태 (저장소가 아님 / 저장소가 되었음) */
  notice: string;
  label: string;
  run: () => void;
}

/**
 * 활성 폴더 탭이 일반 폴더면 권할 동작: 루트가 이미 저장소가 되었으면 저장소로 다시 열기, 아니면 여기에 저장소 만들기.
 * 일반 폴더가 아니면 null. 트리 안내 줄·루트 메뉴·빈 편집기 안내가 함께 쓴다
 */
export function usePlainFolderAction(d: PromptApi): PlainFolderAction | null {
  const f = useFolder((st) => ({
    id: st.id,
    path: st.path,
    plain: isPlainFolder(st),
    rootIsRepo: st.rootIsRepo,
    probeRoot: st.probeRoot,
  }));
  const reopenFolderAsRepo = useAppStore((s) => s.reopenFolderAsRepo);
  if (!f?.plain) return null;
  const text = S.folder.plain;
  if (f.rootIsRepo) {
    return {
      notice: text.became,
      label: text.reopen,
      run: () => void reopenFolderAsRepo(f.id),
    };
  }
  /** 만들기 전에 루트를 다시 확인한다: 그사이 저장소가 되었으면 만들지 않고 알린다 (안내 줄도 다시 열기로 바뀐다) */
  const create = async () => {
    const probe = await f.probeRoot();
    const app = useAppStore.getState();
    if (probe?.repository) {
      app.notice({ kind: 'info', title: text.became });
      return;
    }
    await initHereFlow(d, {
      path: f.path,
      templates: app.templates,
      hasGitignore: probe?.gitignore ?? false,
      init: (branch, template) => reopenFolderAsRepo(f.id, { branch, template }),
    });
  };
  return { notice: text.title, label: text.initHere, run: () => void create() };
}
