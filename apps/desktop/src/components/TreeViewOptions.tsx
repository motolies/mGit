import { S, ToolButton } from '@mgit/ui';
import { useCallback, useState } from 'react';
import {
  setCompactFolders,
  type TreeViewKind,
  useCompactFolders,
} from '../store/tree-view-preferences';
import { DropdownMenu } from './DropdownMenu';

/** 트리 표시 옵션을 화면 종류별로 바꾸며, 네이티브 대화상자 안에서는 메뉴도 그 안에 연다. */
export function TreeViewOptions({ kind }: { kind: TreeViewKind }) {
  const compact = useCompactFolders(kind);
  const [container, setContainer] = useState<HTMLElement | undefined>();
  const anchor = useCallback((node: HTMLButtonElement | null) => {
    setContainer(node?.closest('dialog') ?? undefined);
  }, []);
  return (
    <DropdownMenu
      container={container}
      trigger={<ToolButton ref={anchor} icon="viewOptions" label={S.treeView.options} />}
      items={[
        {
          kind: 'check',
          label: S.treeView.compactFolders,
          checked: compact,
          onChange: (on) => setCompactFolders(kind, on),
        },
      ]}
    />
  );
}
