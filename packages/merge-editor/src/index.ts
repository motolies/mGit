export {
  applyCustom,
  applyPick,
  blocksOf,
  createMergeExtensions,
  createMergeState,
  createSideExtensions,
  gotoConflict,
  languageFor,
  type MergeConfig,
  type MergePickLabels,
  pickEffect,
  pickSpec,
  remainingCount,
} from './editor';
export { editorKeymap } from './keymap';
export {
  MergeEditor,
  type MergeEditorHandle,
  type MergeEditorProps,
  type MergeSaveOptions,
} from './MergeEditor';
export {
  type BlockRange,
  buildResultDoc,
  type ConflictOnly,
  conflictBlocks,
  isConflict,
  linesFor,
  type MergeDraft,
  markerLineNumbers,
  markerLines,
  type ResolutionKind,
  type ResultDoc,
  sideDoc,
  stripCr,
  toFileText,
} from './model';
export { type PreviewLine, ResultPreview } from './ResultPreview';
export { textChange } from './text-change';
