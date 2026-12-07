import { ConfirmDialog, S } from '@mgit/ui';
import { useFileCloseStore } from '../../store/file-editor-close';

/** 저장되지 않은 일반 파일의 닫기 결정을 받는다. */
export function FileEditorCloseDialog() {
  const pending = useFileCloseStore((state) => state.pending);
  const choose = useFileCloseStore((state) => state.choose);
  return (
    <ConfirmDialog
      open={pending !== null}
      title={pending?.manual ? S.standaloneFiles.closeTitle : S.fileEditor.closeTitle}
      message={pending?.manual ? S.standaloneFiles.closeMessage : S.fileEditor.closeMessage}
      items={pending?.paths}
      confirmLabel={pending?.manual ? S.standaloneFiles.save : S.fileEditor.discardChanges}
      secondaryLabel={pending?.manual ? S.fileEditor.discardChanges : S.fileEditor.retrySave}
      danger={!pending?.manual}
      onConfirm={() => choose(pending?.manual ? 'retry' : 'discard')}
      onSecondary={() => choose(pending?.manual ? 'discard' : 'retry')}
      onCancel={() => choose('cancel')}
    />
  );
}
