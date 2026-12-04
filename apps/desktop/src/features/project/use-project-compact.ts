import { useEffect } from 'react';
import { useFileTree } from '../../store';
import { useCompactFolders } from '../../store/tree-view-preferences';

/** 화면 옵션과 Project 조회를 연결하고 숨은 화면의 사슬 조회를 중단한다. */
export function useProjectCompact(boundaries: readonly string[], active: boolean) {
  const compactFolders = useCompactFolders('project');
  const configure = useFileTree((tree) => tree.setCompactFolders);
  const remap = useFileTree((tree) => tree.remapSelection);
  useEffect(() => {
    configure?.(compactFolders && active, boundaries);
    return () => configure?.(false);
  }, [configure, compactFolders, active, boundaries]);
  return { compactFolders, compactBoundaries: boundaries, onRemapSelection: remap ?? undefined };
}
