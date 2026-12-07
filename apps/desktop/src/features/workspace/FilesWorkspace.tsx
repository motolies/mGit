import { useActiveTab } from '../../store';
import { fileEditors } from '../../store/file-editor-store';
import { fileSessionSpace } from '../../store/file-sessions';
import { useEditorMarks } from '../../store/use-file-editors';
import styles from './FilesWorkspace.module.css';
import { FileViewDoc } from './FileViewDoc';
import { SplitEditorArea } from './SplitEditorArea';
import { useEditorFileMenu } from './use-current-file';

/** 독립 파일은 저장소 도구 없이 기존 편집 탭·분할 화면으로 표시한다. */
export function FilesWorkspace() {
  const tab = useActiveTab();
  const tabMenu = useEditorFileMenu();
  useEditorMarks(tab?.id ?? null);
  if (!tab) return null;
  const space = fileSessionSpace(tab.id);
  return (
    <div className={styles.editor} data-panel="editor" tabIndex={-1}>
      <SplitEditorArea
        key={tab.id}
        titleOf={(doc) => (doc.kind === 'file' ? doc.name : '')}
        detailOf={(doc) =>
          doc.kind === 'file'
            ? space?.toAbs(doc.path)?.split('/').slice(0, -1).join('/')
            : undefined
        }
        tooltipOf={(doc) => (doc.kind === 'file' ? (space?.toAbs(doc.path) ?? doc.path) : '')}
        dirtyOf={(doc) => doc.kind === 'file' && fileEditors.hasDirty(tab.id, doc.path)}
        renderDoc={(doc) => (doc.kind === 'file' ? <FileViewDoc doc={doc} /> : null)}
        tabMenu={tabMenu}
        empty={null}
      />
    </div>
  );
}
