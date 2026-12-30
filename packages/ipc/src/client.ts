import { Channel } from '@tauri-apps/api/core';
import { commands as rawCommands } from './bindings';
import { observeMethods, tapEvents } from './observe';
import type {
  AdvancedSearch,
  AmendPreview,
  AmendTarget,
  AppEvent,
  AuthorList,
  BackupPrune,
  BackupRecord,
  BackupRef,
  BatchOp,
  BatchResult,
  BlameLine,
  BranchDeleteTarget,
  BranchDeletionResult,
  BranchUpdate,
  ChangedFile,
  CheckoutTarget,
  CliTool,
  CloneBatchRequest,
  CloneRequest,
  CodeFontStyle,
  CommandLogRecord,
  CommandRun,
  CommitDetail,
  CommitSpec,
  CommitTemplate,
  ConflictFile,
  ConflictOrigins,
  ConflictPayload,
  ConflictRule,
  ConflictSide,
  ContainingRefs,
  CreatePr,
  DeviceCodes,
  DiffDocument,
  DiffOptions,
  DifftoolTarget,
  ExternalApps,
  ExternalKind,
  FileDiff,
  FolderBranches,
  FolderOpened,
  FolderPullRequests,
  FolderSettings,
  FoundRepo,
  FsClipboard,
  FsDirListing,
  FsEditableFile,
  FsEncoding,
  FsExternalInput,
  FsFile,
  FsImage,
  FsLineEnding,
  FsOperationDecision,
  FsOperationDecisionError,
  FsOperationPlan,
  FsOperationProgress,
  FsOperationRequest,
  FsOperationResult,
  FsSaveResult,
  FsSource,
  GitignoreTemplate,
  GitVersionInfo,
  GraphLayoutPrefs,
  GraphQuery,
  GraphWindow,
  GroupListItem,
  GroupPathCheck,
  GroupUpdate,
  HistoryEntry,
  HostingAccount,
  HostingUrls,
  HostKind,
  IndexTarget,
  IndexWriteResult,
  IntegrationPreview,
  IpcError,
  IsolatedMerge,
  KeptResolution,
  LargeFileOpen,
  LargeFindResult,
  LargeHit,
  LargeIndexProgress,
  LargeLines,
  LfsStatus,
  LineSelection,
  LocalTag,
  MarkerHit,
  MergeMode,
  MergePreview,
  Module,
  ModuleOverrides,
  OauthConfig,
  OpOutcome,
  PerfStatus,
  Profile,
  PrTemplate,
  PtyEvent,
  PullMode,
  PullOutcome,
  PullRequest,
  PushSpec,
  RadarEntry,
  RangeFiles,
  RebasePlan,
  RebasePlanInfo,
  RebaseStepPreview,
  RecentEntry,
  ReflogEntry,
  RemoteCheckoutUpdate,
  RemoteProject,
  RemoteTag,
  RenameConflict,
  ReplaceOutcome,
  ReplacePlan,
  ReplacePreview,
  ReplaceQuery,
  ReplaceUndo,
  ReplaceUndoOutcome,
  RepoChanges,
  RepoCommitMessage,
  RepoOpened,
  RepoPage,
  RepoRootProbe,
  RepoSessionRelease,
  RepoSettings,
  RepoState,
  RepoSummary,
  RerereStatus,
  ResetMode,
  ResolutionReview,
  RuleResult,
  SearchFields,
  SearchPattern,
  SearchResult,
  SecretHit,
  SecretIgnore,
  SessionEvent,
  SessionId,
  SignatureStatus,
  SigningInfo,
  SshKeyInfo,
  StashBatch,
  StashEntry,
  SubmoduleInfo,
  SubmodulePointerLog,
  SubmoduleUnpushed,
  SyntaxCompare,
  TagDeleteItem,
  TagLeaseItem,
  TagRefResult,
  TagSyncReport,
  TimelineInfo,
  UndoOutcome,
  UndoState,
  UnresolveMode,
  UpdateInfo,
  WorkspaceFileList,
  WorkspaceSearchQuery,
  WorkspaceSearchResult,
  WorktreeRemoveCheck,
  WorktreeSource,
  WorktreeWip,
  WorkWindowBounds,
} from './types';

/** 커맨드 호출 인터페이스. Tauri 구현과 목 구현이 같은 모양을 가진다 */
export interface IpcClient {
  gitVersion(): Promise<GitVersionInfo>;
  /** 저장소를 연다. 세션 이벤트는 `onEvent` 로 push 된다 (open 이 끝나기 전에도 올 수 있다) */
  openRepo(path: string, onEvent: (event: SessionEvent) => void): Promise<RepoOpened>;
  graphWindow(session: SessionId, start: number, count: number): Promise<GraphWindow>;
  /** 커밋의 현재 행 번호. 그래프에 없으면 null */
  findRow(session: SessionId, oid: string): Promise<number | null>;
  repoState(session: SessionId): Promise<RepoState>;
  /** 사용자 새로고침. 바뀐 것은 이벤트로 온다 */
  refreshRepo(session: SessionId): Promise<void>;
  /** 그래프 강제 재로드. 완료는 `graphReloaded` 이벤트 */
  reloadGraph(session: SessionId): Promise<void>;
  cancelOperation(opId: number): Promise<boolean>;
  commandLogRecent(limit: number): Promise<CommandLogRecord[]>;
  closeRepo(session: SessionId): Promise<void>;

  // 변경 사항·스테이징·커밋 (S2)
  stagePaths(session: SessionId, paths: string[]): Promise<void>;
  unstagePaths(session: SessionId, paths: string[]): Promise<void>;
  stageAll(session: SessionId): Promise<void>;
  unstageAll(session: SessionId): Promise<void>;
  /** `options` 는 공백 무시·문맥 줄 수 (DIFF-03) */
  workTreeDiff(
    session: SessionId,
    path: string,
    staged: boolean,
    full: boolean,
    options?: DiffOptions | null,
  ): Promise<FileDiff | null>;
  workTreeDiffDocument(
    session: SessionId,
    path: string,
    staged: boolean,
    full: boolean,
    options?: DiffOptions | null,
  ): Promise<DiffDocument>;
  /**
   * 커밋 하나에서 파일 하나의 diff. 머지 커밋은 첫 부모 기준(상세의 파일 목록과 같다). `oldPath` 는 이름이
   * 바뀐 파일의 옛 경로(상세의 `ChangedFile.oldPath`)로, 주면 rename 으로 짝지어 실제 변경분만 나온다.
   * 모르면 null (새 경로만으로 묻는다 — rename 은 "추가"로 나온다)
   */
  commitFileDiff(
    session: SessionId,
    oid: string,
    path: string,
    oldPath: string | null,
    full: boolean,
    options?: DiffOptions | null,
  ): Promise<FileDiff | null>;
  commitFileDiffDocument(
    session: SessionId,
    oid: string,
    path: string,
    oldPath: string | null,
    full: boolean,
    options?: DiffOptions | null,
  ): Promise<DiffDocument>;
  stageLines(
    session: SessionId,
    path: string,
    selection: LineSelection[],
    unstage: boolean,
    /** 화면의 diff 옵션. `selection` 의 번호가 이 옵션 기준이다 */
    options: DiffOptions,
    expectedRevision?: string | null,
  ): Promise<void>;
  /** 백업 id 목록을 돌려준다 */
  discardPaths(session: SessionId, paths: string[]): Promise<number[]>;
  /**
   * 경로(파일·폴더)의 변경을 HEAD 기준으로 되돌린다 (stage 된 변경 포함). HEAD 에 원본이 없는 파일(untracked·추가)은
   * `remove` 에 든 경로만 디스크에서 지운다 — 아니면 untracked 는 그대로, 추가는 index 에서만 뺀다. 백업 id 목록을 돌려준다
   */
  rollbackPaths(session: SessionId, paths: string[], remove: string[]): Promise<number[]>;
  discardLines(
    session: SessionId,
    path: string,
    selection: LineSelection[],
    /** 화면의 diff 옵션. `selection` 의 번호가 이 옵션 기준이다 */
    options: DiffOptions,
    expectedRevision?: string | null,
  ): Promise<number | null>;
  listBackups(session: SessionId, limit: number): Promise<BackupRecord[]>;
  restoreBackup(session: SessionId, id: number): Promise<void>;
  /** 고른 폐기 백업을 지운다 (사본·색인, 되돌릴 수 없음). 지운 수 */
  deleteFileBackups(session: SessionId, ids: number[]): Promise<number>;
  /** 이 저장소의 폐기 백업 중 `beforeMs`(epoch 밀리초)보다 먼저 만든 것을 지운다. 지운 수 */
  deleteFileBackupsBefore(session: SessionId, beforeMs: number): Promise<number>;
  /** 저장소 탭의 하루 한 번 백업 정리 (보관 기간이 지난 백업 ref·폐기 백업). 탭을 연 뒤 기다리지 않고 부른다 */
  pruneBackupsDaily(session: SessionId): Promise<BackupPrune>;
  verifyStaged(session: SessionId): Promise<MarkerHit[]>;
  /** 새 HEAD 해시를 돌려준다. hook 출력은 `operationOutput` 이벤트 */
  commit(session: SessionId, spec: CommitSpec): Promise<string>;
  lastCommitMessage(session: SessionId): Promise<string>;
  commitMessage(session: SessionId, oid: string): Promise<string>;

  // 커밋 상세·검색·브랜치·병합 (S3)
  commitDetail(session: SessionId, oid: string): Promise<CommitDetail>;
  /**
   * 커밋을 포함하는 로컬·원격 브랜치와 HEAD 포함 여부 (CD-03). 커밋 상세와 따로 뒤늦게 부른다. 10초 안에
   * 끝나지 않으면 오류가 아니라 `timedOut: true`(목록은 빔)로 온다. 그 저장소에 없는 커밋은 `internal`
   */
  commitContainingRefs(session: SessionId, oid: string): Promise<ContainingRefs>;
  searchCommits(
    session: SessionId,
    query: string,
    fields: SearchFields,
    limit: number,
  ): Promise<SearchResult>;
  /**
   * 체크아웃 (BR-02·03). 원격 브랜치는 그 ref 하나만 fetch 한 뒤 전환하고, 이미 있던 로컬로 전환했으면 그 업데이트
   * 결과(`updated` 면 fast-forward 함, `ahead`·`diverged` 면 옮기지 않음)를 돌려준다. 그 밖에는 null
   */
  checkout(
    session: SessionId,
    target: CheckoutTarget,
    stashFirst: boolean,
  ): Promise<RemoteCheckoutUpdate | null>;
  createBranch(
    session: SessionId,
    name: string,
    start: string | null,
    checkout: boolean,
  ): Promise<void>;
  renameBranch(session: SessionId, oldName: string, newName: string): Promise<void>;
  deleteBranch(session: SessionId, name: string, force: boolean): Promise<void>;
  deleteRemoteBranch(session: SessionId, remote: string, name: string): Promise<void>;
  inspectRemoteBranchDeletion(
    session: SessionId,
    remote: string,
    name: string,
  ): Promise<BranchDeleteTarget>;
  inspectFolderRemoteBranchDeletion(
    session: SessionId,
    remote: string,
    name: string,
  ): Promise<BranchDeleteTarget[]>;
  deleteRemoteBranchWithLocals(
    session: SessionId,
    target: BranchDeleteTarget,
    deleteLocal: boolean,
  ): Promise<BranchDeletionResult>;
  forceDeleteLocalBranches(
    session: SessionId,
    target: BranchDeleteTarget,
  ): Promise<BranchDeletionResult>;
  setUpstream(session: SessionId, branch: string, upstream: string | null): Promise<void>;
  /** 로컬 branch 하나를 업스트림으로 fast-forward (BR-09). checkout 하지 않은 branch 도 갱신한다 */
  updateBranch(session: SessionId, name: string): Promise<BranchUpdate>;
  createTag(
    session: SessionId,
    name: string,
    target: string | null,
    message: string | null,
    sign?: boolean,
  ): Promise<void>;
  /**
   * tag 관리 (BR-06): 고른 원격으로 tag 들을 push 한다 (TG-01). 요청 순서대로 tag 마다 결과 하나. operation 이벤트(kind
   * `push`)가 붙는다. 첫 청크가 통째로 실패하면(인증·연결) `gitFailed` 로 거부된다
   */
  pushTags(session: SessionId, remote: string, names: string[]): Promise<TagRefResult[]>;
  /**
   * 고른 원격에서 tag 들을 지운다 (TG-04): 실행 직전에 조회하고 lease 로 지운다. 원격에 없으면 `alreadyAbsent`, 로컬과 다르면
   * `diverged`(`remoteOid`·`remoteCommit`) — 확인한 뒤 그 `remoteOid` 를 `expectedRemote` 로 넘겨 다시 부른다
   */
  deleteRemoteTags(
    session: SessionId,
    remote: string,
    items: TagDeleteItem[],
  ): Promise<TagRefResult[]>;
  /** 로컬 tag 들을 한 트랜잭션으로 지운다 (TG-06). undo 항목 하나 (`tag -d v1 v2 v3 (+N)`) */
  deleteLocalTags(session: SessionId, names: string[]): Promise<void>;
  /**
   * 원격 tag 를 로컬 것으로 덮어쓴다 (TG-15 "로컬 것으로 맞추기"): 항목마다 확인한 원격 객체(`expectedRemote`)로 lease 를 건
   * push 한 번. `pushed`(덮어씀)·`upToDate`·`rejectedStale`(그 사이 원격이 바뀜, 원격 그대로) 등. `--force` 단독 경로는 없고
   * undo 항목도 없다. operation 이벤트(kind `push`)
   */
  replaceRemoteTags(
    session: SessionId,
    remote: string,
    items: TagLeaseItem[],
  ): Promise<TagRefResult[]>;
  /**
   * 원격 tag 상태 보고서 (TG-08). `remote` 가 null 이면 업스트림의 원격 → origin → 첫 원격. `refresh` 면 원격을 조회하고
   * (operation 이벤트 kind `tagCheck` — 세션 busy 와 무관, 취소 가능), 아니면 네트워크 없이 캐시로 만든다. `checkedAt` 이
   * null 이면 확인한 적이 없다. 조회 실패는 거부가 아니라 이전 값 + `lastError` 로 온다
   */
  remoteTags(session: SessionId, remote: string | null, refresh: boolean): Promise<TagSyncReport>;
  /** 원격 tag 몇 개를 조회한다 (단일 조회, operation kind `tagCheck`). 원격에 있는 것만 요청 순서대로 */
  lookupRemoteTags(session: SessionId, remote: string, names: string[]): Promise<RemoteTag[]>;
  /**
   * 원격 tag 를 받아 온다 (TG-11). `overwrite` 면 로컬의 다른 tag 를 원격 것으로 바꾼다 (TG-15). 결과는 tag 마다
   * `fetched`·`upToDate`·`rejectedExists`(덮어쓰지 않음, `remoteOid` 는 원격 객체)·`unknown`. undo 항목 하나, operation
   * 이벤트(kind `fetch`). 원격에 없는 이름이 섞이면 git 이 전체를 멈춰 `gitFailed` 로 거부된다 (다시 확인 후 재시도)
   */
  fetchTags(
    session: SessionId,
    remote: string,
    names: string[],
    overwrite: boolean,
  ): Promise<TagRefResult[]>;
  /** 로컬 tag 목록 (TG-10 열·툴팁): 종류·날짜(epoch 초)·commit 제목·tag 제목·tagger. 이름순 */
  tagList(session: SessionId): Promise<LocalTag[]>;
  merge(session: SessionId, reference: string, mode: MergeMode): Promise<OpOutcome>;
  rebase(session: SessionId, onto: string, autostash: boolean): Promise<OpOutcome>;
  cherryPick(session: SessionId, oids: string[]): Promise<OpOutcome>;
  revert(session: SessionId, oids: string[]): Promise<OpOutcome>;
  reset(session: SessionId, target: string, mode: ResetMode): Promise<void>;
  opContinue(session: SessionId, allowConflictMarkers: boolean): Promise<OpOutcome>;
  opSkip(session: SessionId): Promise<OpOutcome>;
  opAbort(session: SessionId): Promise<void>;
  commitGraphWrite(session: SessionId): Promise<void>;

  // S4: 원격·동기화·스태시·워크트리
  remoteAdd(session: SessionId, name: string, url: string): Promise<void>;
  remoteRename(session: SessionId, oldName: string, newName: string): Promise<void>;
  remoteRemove(session: SessionId, name: string): Promise<void>;
  remoteSetUrl(session: SessionId, name: string, url: string): Promise<void>;
  fetch(session: SessionId, remote: string | null, prune: boolean): Promise<void>;
  /** `autostash` 는 merge·rebase 에만 쓰인다. 갈라져 거부되면 `gitFailed`(hint `divergentBranches`) */
  pull(session: SessionId, mode: PullMode, autostash: boolean): Promise<PullOutcome>;
  /** 현재 branch 의 업스트림에 없는 로컬 병합 커밋 수. 업스트림이 없거나 분리 HEAD 면 0 */
  localMergeCommits(session: SessionId): Promise<number>;
  push(session: SessionId, spec: PushSpec): Promise<void>;
  listStashes(session: SessionId): Promise<StashEntry[]>;
  stashPush(
    session: SessionId,
    message: string | null,
    includeUntracked: boolean,
    stagedOnly: boolean,
    paths: string[],
  ): Promise<void>;
  stashApply(session: SessionId, index: number): Promise<void>;
  stashPop(session: SessionId, index: number): Promise<void>;
  stashDrop(session: SessionId, index: number): Promise<void>;
  stashFileDiffDocument(
    session: SessionId,
    oid: string,
    path: string,
    full: boolean,
    options?: DiffOptions | null,
  ): Promise<DiffDocument>;
  stashFiles(session: SessionId, oid: string): Promise<ChangedFile[]>;
  suggestWorktreePath(session: SessionId, branch: string): Promise<string>;
  worktreeAdd(session: SessionId, path: string, source: WorktreeSource): Promise<string>;
  worktreeRemoveCheck(session: SessionId, path: string): Promise<WorktreeRemoveCheck>;
  worktreeRemove(
    session: SessionId,
    path: string,
    force: boolean,
    deleteBranch: boolean,
  ): Promise<void>;
  worktreePrune(session: SessionId): Promise<void>;

  // S5: 저장소 관리·폴더·서브모듈·앱 이벤트
  /**
   * 폴더를 연다. `onEvent` 로 폴더 세션의 이벤트가 온다: 감시(`folderChanged`·`folderRescanned`), 통합 타임라인의 그래프
   * 이벤트, 일괄 작업 진행, 폴더 콘솔(`folderCommandLogged` — W19 ②: 폴더의 저장소에서 돈 쓰기·네트워크 명령. `repo` 는
   * 목록의 대표 경로, 읽기 명령은 오지 않는다), 자동 fetch 결과(`folderAutoFetched` — 원격 추적 ref 가 바뀌었거나 실패한
   * 저장소만, 바뀐 저장소는 그 앞에 `folderChanged` 가 따로 온다)
   */
  openFolder(path: string, onEvent: (event: SessionEvent) => void): Promise<FolderOpened>;
  /** `repos` 를 주면 그 저장소만 읽는다 (PF-02). 없거나 비면 전부. 폴더의 저장소가 아닌 경로는 거부된다 */
  folderSummaries(session: SessionId, repos?: readonly string[]): Promise<RepoSummary[]>;
  /**
   * 하위 저장소를 다시 찾는다. 감시·타임라인까지 다시 걸고 `folderRescanned` 를 보낸다. `onlyChanged` 면 목록이 달라졌을
   * 때만 그렇게 하고, 같으면 이벤트도 없다 (짧은 주기 확인)
   */
  folderRescan(session: SessionId, onlyChanged?: boolean): Promise<FoundRepo[]>;
  /**
   * 경로가 지금 git 작업 트리의 최상위인지(`repository`)와 바로 아래에 `.gitignore` 가 있는지(`gitignore`)를 세션 없이
   * 읽는다. 상위 저장소의 하위 폴더·저장소가 아닌 폴더·없는 경로는 오류가 아니라 `repository: false` 다
   */
  probeRepoRoot(path: string): Promise<RepoRootProbe>;
  /** 열린 폴더 세션의 루트를 `probeRepoRoot` 처럼 읽는다. 가상 그룹은 둘 다 false 다 */
  folderProbeRoot(session: SessionId): Promise<RepoRootProbe>;
  /** 폴더 세션을 닫는다. 그 폴더만 잡고 있던 가벼운 세션도 함께 닫힌다 (승격된 탭의 세션은 남는다) */
  closeFolder(session: SessionId): Promise<void>;
  /**
   * W13: 폴더 저장소(`repo` = 폴더의 저장소 목록에 있는 경로, 워크트리는 그 자신)의 가벼운 세션을 연다.
   * 응답은 `openRepo` 와 같은 모양이고 `profile` 이 `light` — 그래프 메서드(`graphWindow`·`findRow`·검색·
   * 질의 변경)는 `graphUnavailable` 로 거부된다. 그 작업 트리가 이미 탭으로 열려 있으면 그 탭의 세션(`full`,
   * 잡지 않음)이 온다. `alreadyOpen` 이면 이벤트는 처음 연 쪽의 채널로만 간다. 한 폴더가 세 개를 잡고 있으면
   * `lightSessionLimit` 으로 거부된다
   */
  folderOpenRepoSession(
    session: SessionId,
    repo: string,
    onEvent: (event: SessionEvent) => void,
  ): Promise<RepoOpened>;
  /**
   * W13: 폴더가 가벼운 세션의 잡음을 푼다. 마지막 잡음이면 그 세션이 닫힌다(`profile: null`).
   * 이미 닫힘·안 잡음·승격된 세션은 아무것도 하지 않고 같은 모양으로 답한다 (오류 아님)
   */
  folderReleaseRepoSession(session: SessionId, repoSession: SessionId): Promise<RepoSessionRelease>;

  // 가상 그룹 (MR-13): 흩어진 저장소를 묶어 폴더 탭처럼 연다. 연 뒤에는 폴더 메서드(`folder*`·`fs*`)를 그대로 쓴다
  /** 그룹 목록: 고정 먼저, 그다음 최근에 연 순. 멤버 상태(`present`·`missing`·`notRepo`)는 부를 때마다 다시 본다 */
  groupsList(): Promise<GroupListItem[]>;
  /**
   * 고른 경로들을 멤버 후보로 판정한다 (저장하지 않음). `group` 을 주면 그 그룹에 더하는 것으로, null 이면 새 그룹으로
   * 본다. 폴더는 그 아래 저장소들로 펼치고(한 줄 → 여러 줄, `input` 이 같다) 저장소 안의 폴더는 최상위로 고친다.
   * 받아들일 줄은 `alias`, 거부할 줄은 `issue`(`missing`·`notRepo`·`duplicate`·`nested`)가 있다
   */
  groupCheckPaths(group: string | null, paths: readonly string[]): Promise<GroupPathCheck[]>;
  /** 새 그룹을 만든다. 거부할 경로가 하나라도 있거나 이름이 겹치면(대소문자 무시) 실패한다 */
  groupCreate(name: string, paths: readonly string[]): Promise<GroupListItem>;
  /**
   * 그룹을 고친다. 빠진 항목은 그대로다. `members` 는 바뀐 뒤의 전체 목록(추가·빼기·순서·위치 다시 지정·별칭 바꾸기).
   * 열린 그룹은 그 자리에서 반영한다(M4): 이름·멤버가 바뀌면 그 세션 채널로 `folderRescanned` → `groupChanged` 가 온다
   */
  groupUpdate(id: string, update: GroupUpdate): Promise<GroupListItem>;
  /** 그룹을 지운다. 열린 그룹은 지우지 못한다. 그 그룹의 폴더 설정(`folder:mgit-group:<id>`)도 지운다 */
  groupDelete(id: string): Promise<void>;
  /**
   * 그룹을 연다. 응답은 `openFolder` 와 같은 모양이고 `path` 가 `mgit-group:<id>`, `group` 에 멤버 상태가 있다. 이벤트는
   * 폴더와 같고 재스캔·고치기 때 `folderRescanned` 뒤에 `groupChanged` 가 더 온다. 파일 경로는 `별칭/…` 가상 공간이다(맨
   * 위 `''` 는 별칭만 나열). 검색·⌘P 도 이 경로로 답한다
   */
  openGroup(id: string, onEvent: (event: SessionEvent) => void): Promise<FolderOpened>;

  scanRepos(root: string): Promise<FoundRepo[]>;
  cloneRepo(request: CloneRequest, onEvent: (event: SessionEvent) => void): Promise<string>;
  /**
   * 여러 저장소를 한 상위 폴더 아래에 clone 한다 (동시 clone 수 기본 2). 진행은 세션 0 의 operation 이벤트, 취소는
   * `cancelOperation`. 이미 있는 폴더는 건너뛰고, 실패·취소한 clone 은 만들던 폴더를 지운다. 결과는 요청 순서다
   */
  cloneMany(
    request: CloneBatchRequest,
    onEvent: (event: SessionEvent) => void,
  ): Promise<BatchResult>;
  /**
   * 폴더를 저장소로 만들고 그 경로를 돌려준다. 이미 있는 파일은 바꾸지 않는다 — `.gitignore` 가 있는데 `template` 을
   * 주거나 모르는 템플릿이면 아무것도 만들지 않고 거부한다 (`probeRepoRoot` 의 `gitignore` 로 미리 알 수 있다)
   */
  initRepo(path: string, defaultBranch: string, template: string | null): Promise<string>;
  gitignoreTemplates(): Promise<GitignoreTemplate[]>;
  recentList(): Promise<RecentEntry[]>;
  recentPin(path: string, pinned: boolean): Promise<void>;
  recentRemove(path: string): Promise<void>;
  openTabsGet(): Promise<string[]>;
  openTabsSet(paths: string[]): Promise<void>;
  submodules(session: SessionId): Promise<SubmoduleInfo[]>;
  submoduleUpdate(session: SessionId, recursive: boolean): Promise<void>;
  takeStartupPaths(): Promise<string[]>;
  subscribeAppEvents(onEvent: (event: AppEvent) => void): Promise<void>;

  // S6: 충돌 해결
  conflicts(session: SessionId): Promise<ConflictFile[]>;
  conflictFile(session: SessionId, path: string): Promise<ConflictPayload>;
  resolveFile(
    session: SessionId,
    path: string,
    content: string,
    allowConflictMarkers: boolean,
  ): Promise<void>;
  resolveSide(session: SessionId, path: string, side: ConflictSide): Promise<void>;
  resolveDelete(session: SessionId, path: string, keep: boolean): Promise<void>;
  unresolve(session: SessionId, path: string, mode: UnresolveMode): Promise<void>;

  // S7: 자격 증명·외부 앱
  credentialReply(reqId: number, secret: string | null, remember: boolean): Promise<void>;
  credentialForget(target: string): Promise<void>;
  externalAppsGet(): Promise<ExternalApps>;
  externalAppsSet(apps: ExternalApps): Promise<void>;
  openExternal(kind: ExternalKind, path: string): Promise<void>;
  /** 편집기에서 열기. 앱 안에서 열면 편집기 탭으로 열 파일 경로, 외부 편집기를 띄웠으면 null */
  openInEditor(path: string): Promise<string | null>;
  /** 터미널에서 열기. 앱 안에서 열면 터미널 탭을 열 폴더(파일이면 그 폴더), 외부 터미널을 띄웠으면 null */
  openInTerminal(path: string): Promise<string | null>;

  // 터미널 명령 `mgit` (REPO-01)
  /** 설치 상태. 쓸 수 있는 폴더가 없는지는 설치해 봐야 알므로 `manual` 은 오지 않는다 */
  cliToolGet(): Promise<CliTool>;
  /** PATH 의 폴더에 링크를 둔다. 다른 프로그램의 `mgit` 은 건드리지 않는다(`conflict`) */
  cliToolInstall(): Promise<CliTool>;

  // 자동 fetch 간격 (RM-02, 앱 전체 값 하나 — 저장소 탭·폴더 탭 공용)
  /** 자동 fetch 간격 (분, 0 = 끔). 저장된 값이 없으면 5 */
  autoFetchGet(): Promise<number>;
  /**
   * 자동 fetch 간격을 저장하고 곧바로 적용한다 (분, 0~1440, 0 = 끔). 열린 저장소 탭과 폴더의 자동 fetch 가 새 간격으로
   * 다시 걸린다(타이머도 처음부터). 범위를 벗어나면 `internal` 오류다
   */
  autoFetchSet(minutes: number): Promise<void>;

  // 인앱 업데이트 (공식 릴리스 빌드만. 그 밖에는 상태가 늘 `disabled`)
  /** 지금 상태. 네트워크를 쓰지 않는다 */
  updateStatus(): Promise<UpdateInfo>;
  /** 지금 확인하고 새 버전이면 받아서 준비해 둔 뒤 결과를 준다. 확인·준비의 실패는 거부가 아니라 `failed` 상태로 온다 */
  updateCheck(): Promise<UpdateInfo>;
  /** 자동 확인 설정. 저장된 값이 없으면 배포 앱만 켜짐 */
  updateAutoGet(): Promise<boolean>;
  updateAutoSet(enabled: boolean): Promise<void>;
  /** 재시작을 요청한다. 메인 창에 `mgit-restart-requested` 가 오고, 창이 저장 확인을 거쳐 `updateRestart` 를 부른다 */
  updateRestartRequest(): Promise<void>;
  /**
   * 저장 확인 없이 준비해 둔 버전을 적용하고 다시 시작한다. 저장 확인을 마친 곳에서만 부른다. 적용하지 못하면 거부하고
   * 앱은 계속 돈다
   */
  updateRestart(): Promise<void>;

  // 코드 글꼴
  /** 설치된 고정폭 글꼴 이름 (이름순). 지원하지 않는 OS 에서는 비어 있다 */
  codeFontsList(): Promise<string[]>;
  /**
   * 설치된 글꼴의 얼굴 하나를 단일 글꼴 파일 내용으로 읽는다. `family` 는 `codeFontsList` 가 준 이름이어야 하고, 그 모양이 없는
   * 글꼴이면 빈 내용이다 (보통 모양은 늘 있다)
   */
  codeFontFace(family: string, style: CodeFontStyle): Promise<ArrayBuffer>;

  // 화면 언어 (다국어 L3)
  /** OS 의 화면 언어 (BCP 47 태그, 예: `ko-KR`). 읽지 못하면 null */
  systemLocale(): Promise<string | null>;
  /** Rust 가 만드는 화면 문구(오류·일괄 작업 라벨 등)의 언어를 바꾼다. 이미 만든 문구는 그대로다 */
  setLanguage(lang: 'ko' | 'en'): Promise<void>;

  // A1: 안전장치
  undoState(session: SessionId): Promise<UndoState>;
  undo(session: SessionId): Promise<UndoOutcome | null>;
  redo(session: SessionId): Promise<UndoOutcome | null>;
  backups(session: SessionId): Promise<BackupRef[]>;
  backupRestore(session: SessionId, backup: string, newBranch: string | null): Promise<void>;
  backupDelete(session: SessionId, backup: string): Promise<void>;
  reflog(session: SessionId, reference: string | null, limit: number): Promise<ReflogEntry[]>;
  reflogRestore(session: SessionId, oid: string, newBranch: string): Promise<void>;
  worktreeLock(session: SessionId, path: string, reason: string | null): Promise<void>;
  worktreeUnlock(session: SessionId, path: string): Promise<void>;
  ignoreAdd(session: SessionId, patterns: string[]): Promise<void>;
  commitTemplates(session: SessionId): Promise<CommitTemplate[]>;
  commitTemplatesSet(templates: CommitTemplate[]): Promise<void>;
  appCommitTemplates(): Promise<CommitTemplate[]>;
  removeIndexLock(session: SessionId): Promise<boolean>;

  // A2: 이력 수정
  rebasePlanCommits(session: SessionId, onto: string | null): Promise<RebasePlanInfo>;
  rebaseInteractive(session: SessionId, plan: RebasePlan): Promise<OpOutcome>;
  rewordCommit(session: SessionId, oid: string, message: string): Promise<OpOutcome>;
  squashIntoParent(session: SessionId, oid: string): Promise<OpOutcome>;
  worktreeWips(session: SessionId): Promise<WorktreeWip[]>;

  // diff·히스토리·그래프 질의 (A3)
  graphQuery(session: SessionId): Promise<GraphQuery>;
  /**
   * 질의를 바꾸고 다시 읽는다 (`graphReloaded`). `filter` 는 텍스트·해시·작성자·날짜 필터(LG-06) — 텍스트·작성자가
   * 있으면 목록 모드(선 없음). 잘못된 정규식이면 질의를 바꾸지 않고 `invalidFilter` 로 거부한다. 결과가 0개인
   * 필터는 오류가 아니라 0행 그래프다
   */
  setGraphQuery(session: SessionId, query: GraphQuery): Promise<void>;
  /**
   * 작성자 후보 (필터 바의 작성자 드롭다운): 필터와 무관하게 그래프 기본 범위의 커밋 작성자를 이메일로 묶은 것.
   * 가벼운 세션은 `graphUnavailable`
   */
  graphAuthors(session: SessionId): Promise<AuthorList>;
  /** 레이아웃 설정 (고정 레인·ref 색·긴 엣지 접기). 바꾸면 git 없이 재배치된다 */
  graphLayoutPrefs(session: SessionId): Promise<GraphLayoutPrefs>;
  setGraphLayoutPrefs(session: SessionId, prefs: GraphLayoutPrefs): Promise<void>;
  /**
   * 줄별 수정 이력. `detectMoves` 면 줄 이동·복사를 따라간다 (`-M -C`).
   * `request` 를 주면 `historyCancel` 에 같은 식별자를 보내 취소할 수 있고, 취소된 요청은 `cancelled` 오류로 끝난다
   */
  blame(
    session: SessionId,
    path: string,
    rev: string | null,
    ignoreWhitespace: boolean,
    detectMoves: boolean,
    request?: string,
  ): Promise<BlameLine[]>;
  resolveRevision(session: SessionId, rev: string): Promise<string>;
  blameContents(
    session: SessionId,
    path: string,
    text: string,
    ignoreWhitespace: boolean,
  ): Promise<BlameLine[]>;
  revisionFileContent(session: SessionId, rev: string, path: string): Promise<string | null>;
  compareLocalFiles(
    session: SessionId,
    base: string,
    drafts: [string, string][],
  ): Promise<{ base: string; files: ChangedFile[] }>;
  compareLocalDocument(
    session: SessionId,
    base: string,
    path: string,
    draft: string | null,
    options: DiffOptions,
    full: boolean,
  ): Promise<DiffDocument>;
  /**
   * 파일 히스토리. `includeMerges` 면 그 파일이 달라진 병합 커밋도 넣는다 (기본 화면은 뺀다).
   * `request` 를 주면 `historyCancel` 에 같은 식별자를 보내 취소할 수 있고, 취소된 요청은 `cancelled` 오류로 끝난다
   */
  fileHistory(
    session: SessionId,
    path: string,
    limit: number,
    includeMerges: boolean,
    request?: string,
  ): Promise<HistoryEntry[]>;
  /** 요청 식별자로 진행 중인 `blame`·`fileHistory` 를 취소한다. 이미 끝난 요청이면 아무 일도 없다 */
  historyCancel(session: SessionId, request: string): Promise<void>;
  comparisonCommits(
    session: SessionId,
    include: string,
    exclude: string,
  ): Promise<[[string, string, string][], boolean]>;
  compareRefs(session: SessionId, a: string, b: string, threeDot: boolean): Promise<ChangedFile[]>;
  compareFileDiff(
    session: SessionId,
    a: string,
    b: string,
    threeDot: boolean,
    path: string,
    options: DiffOptions,
    full: boolean,
  ): Promise<FileDiff | null>;
  compareFileDiffDocument(
    session: SessionId,
    a: string,
    b: string,
    threeDot: boolean,
    path: string,
    options: DiffOptions,
    full: boolean,
  ): Promise<DiffDocument>;
  rangeFiles(session: SessionId, newer: string, older: string): Promise<RangeFiles>;
  searchAdvanced(session: SessionId, query: AdvancedSearch, limit: number): Promise<SearchResult>;
  /** 설정된 외부 diff 도구 이름 (`diff.tool`). 없으면 null */
  diffToolName(session: SessionId): Promise<string | null>;
  openDifftool(session: SessionId, target: DifftoolTarget): Promise<void>;

  // 설정·서명·비밀 스캔·알림 (A4)
  signingInfo(session: SessionId): Promise<SigningInfo>;
  commitSignature(session: SessionId, oid: string): Promise<SignatureStatus>;
  scanStagedSecrets(session: SessionId): Promise<SecretHit[]>;
  secretIgnores(): Promise<SecretIgnore[]>;
  secretIgnoresSet(list: SecretIgnore[]): Promise<void>;
  repoSettings(session: SessionId): Promise<RepoSettings>;
  setUser(session: SessionId, name: string, email: string): Promise<void>;
  writeGitignore(session: SessionId, text: string): Promise<void>;
  perfStatus(session: SessionId): Promise<PerfStatus>;
  enablePerf(session: SessionId): Promise<void>;
  /** 끝난 뒤 얕은지 여부 */
  unshallow(session: SessionId): Promise<boolean>;
  notify(title: string, body: string): Promise<void>;

  // 호스팅 계정·프로필·SSH 키·원격 저장소 (B1)
  hostingAccounts(): Promise<HostingAccount[]>;
  hostingOauth(): Promise<OauthConfig>;
  hostingOauthSet(config: OauthConfig): Promise<void>;
  hostingAddPat(kind: HostKind, host: string, token: string): Promise<HostingAccount>;
  hostingDeviceStart(kind: HostKind, host: string): Promise<DeviceCodes>;
  hostingDeviceFinish(kind: HostKind, host: string, codes: DeviceCodes): Promise<HostingAccount>;
  hostingRemove(id: string): Promise<void>;
  hostingRepos(accountId: string, page: number, search: string): Promise<RepoPage>;
  hostingUrls(kind: HostKind, host: string): Promise<HostingUrls>;
  profiles(): Promise<Profile[]>;
  profilesSet(list: Profile[]): Promise<Profile[]>;
  applyProfile(session: SessionId, profileId: string): Promise<void>;
  sshKeys(): Promise<SshKeyInfo[]>;
  sshKeygen(name: string, comment: string, passphrase: string): Promise<SshKeyInfo>;
  openUrl(url: string): Promise<void>;

  // PR/MR·아바타 (B2)
  hostingRemoteProject(session: SessionId): Promise<RemoteProject | null>;
  folderRemoteProject(session: SessionId, repo: string): Promise<RemoteProject | null>;
  folderPullRequests(session: SessionId, repo: string): Promise<FolderPullRequests>;
  pullRequests(session: SessionId): Promise<PullRequest[]>;
  prTemplates(session: SessionId): Promise<PrTemplate[]>;
  createPullRequest(session: SessionId, spec: CreatePr): Promise<PullRequest>;
  /** 만든 브랜치 이름 */
  checkoutPullRequest(session: SessionId, number: number, worktree: string | null): Promise<string>;
  avatar(email: string): Promise<string | null>;

  // 멀티 저장소 일괄 (C1)
  folderSettings(session: SessionId): Promise<FolderSettings>;
  folderSettingsSet(session: SessionId, settings: FolderSettings): Promise<void>;
  /** `repos` 가 비면 전부 */
  folderIntegrationPreview(
    session: SessionId,
    reference: string,
    repos: string[],
  ): Promise<IntegrationPreview[]>;
  folderBatch(session: SessionId, op: BatchOp, repos: string[]): Promise<BatchResult>;
  /**
   * 일괄 stash 묶음 (최근 묶음부터): 저장소마다 stash 목록에서 묶음 표시(`[mgit-batch:<id>]`)를 모은다. `repos` 가 비면
   * 전부. 작업 기록과 상관없이 저장소에서 읽으므로 앱을 다시 켜도 꺼낼 묶음을 찾는다
   */
  folderStashBatches(session: SessionId, repos: string[]): Promise<StashBatch[]>;
  /**
   * 폴더 하위 저장소마다 하루 한 번 백업 정리 (보관 기간이 지난 백업 ref·폐기 백업). 저장소 세션 없이 낮은 동시성으로
   * 돈다. 첫 요약을 읽은 뒤 기다리지 않고 부른다
   */
  folderPruneBackupsDaily(session: SessionId): Promise<BackupPrune>;
  /** 변경이 있는 저장소만 온다. `repos` 를 주면 그 저장소만 읽는다 (PF-02). 없거나 비면 전부 */
  folderChanges(session: SessionId, repos?: readonly string[]): Promise<RepoChanges[]>;
  /**
   * 폴더의 브랜치 목록 (PF-03): 타임라인을 열지 않아도, 로드가 끝나기 전에도 답한다.
   * `repos` 를 주면 그 저장소(워크트리면 원 저장소)만 읽는다. 없거나 비면 전부
   */
  folderBranches(session: SessionId, repos?: readonly string[]): Promise<FolderBranches>;
  /**
   * 폴더 저장소의 경로들 또는 전부를 stage 한다 (`git add -A`, W14 — Commit 도구 창의 체크 = stage). 저장소 세션
   * 없이 폴더 세션 id + 저장소 경로로 부른다. `repo` 는 이 폴더의 저장소 경로(`folderChanges` 의 `path`)이고
   * 워크트리면 그 워크트리 자신의 index 에 쓴다. 대상은 `{kind:'paths', paths}`(작업 트리 기준 상대 경로, 디렉터리면
   * 그 아래 전부, 글자 그대로) 또는 `{kind:'all'}` — 빈 `paths` 는 전부가 아니라 아무것도 하지 않는다.
   * 충돌(unmerged) 경로는 건드리지 않고 `skipped` 로 알린다. 쓰기를 돌렸으면(`ran`) 그 저장소의 `folderChanged`
   * (`refs: false`)가 온다. 목록 밖 저장소·작업 트리 밖 경로는 git 전에 `internal`, 목록의 경로가 더는 저장소가
   * 아니면 `notARepository`, 대상 아래 미등록 하위 저장소는 `nestedRepos`, git 실패(없는 경로 등)는 `gitFailed`
   */
  folderStage(session: SessionId, repo: string, target: IndexTarget): Promise<IndexWriteResult>;
  /**
   * 폴더 저장소의 경로들 또는 전부를 unstage 한다 (체크 해제). HEAD 가 있으면 `git restore --staged`, 커밋이
   * 없으면 `git rm --cached`. 규칙·오류는 `folderStage` 와 같다 (미등록 하위 저장소 검사만 없다). 이름 변경은
   * 새 경로와 옛 경로(`origPath`)를 함께 넘겨야 둘 다 풀린다
   */
  folderUnstage(session: SessionId, repo: string, target: IndexTarget): Promise<IndexWriteResult>;
  /**
   * 일괄 커밋 (MR-08). `repos` 가 비면 전부. `repoMessages` 에 있는 저장소는 그 메시지로, 나머지는 공통 `message` 로
   * 커밋한다 (비었거나 공백뿐인 저장소별 메시지는 공통 메시지). 대상 중 쓸 메시지가 빈 저장소가 있으면 아무것도
   * 커밋하지 않고 거부한다. 빠뜨리면 모두 공통 메시지다.
   * `amend` 를 주면 새 커밋을 만들지 않고 그 목록의 저장소만, branch·HEAD 가 적힌 그대로일 때만 마지막 커밋에 합친다
   * (`folderAmendPreview` 로 보인 것을 그대로 넘긴다). 목록에 없는 대상은 건너뛰고, 빈 목록은 아무것도 하지 않으며,
   * `repos` 가 비면 전부가 아니라 목록의 저장소다. 메시지가 모두 비면 기존 메시지를 유지한다. `stageAll` 과 함께 쓸 수 없다
   */
  folderCommit(
    session: SessionId,
    repos: string[],
    message: string,
    stageAll: boolean,
    repoMessages?: RepoCommitMessage[],
    amend?: AmendTarget[],
  ): Promise<BatchResult>;
  /**
   * 저장소마다 합칠 마지막 커밋(branch·HEAD·메시지)과 합칠 수 없는 사유를 읽는다 (읽기 전용, 동시 8개). 한 저장소를 읽지
   * 못해도 그 저장소만 `readFailed` 다. 빈 목록은 아무것도 읽지 않는다. 이 폴더의 저장소가 아닌 경로가 있으면 거부한다
   */
  folderAmendPreview(session: SessionId, repos: string[]): Promise<AmendPreview[]>;
  /** 통합 타임라인 (MR-12). 이벤트는 폴더 세션 id 로 `graph*` 가 온다 */
  folderTimelineOpen(session: SessionId): Promise<TimelineInfo>;
  folderTimelineInfo(session: SessionId): Promise<TimelineInfo>;
  folderTimelineReload(session: SessionId): Promise<void>;
  /** 질의(필터 포함)를 모든 저장소에 같게 건다. 잘못된 정규식이면 바꾸지 않고 `invalidFilter` */
  folderTimelineQuerySet(session: SessionId, query: GraphQuery): Promise<void>;
  /**
   * 저장소 범위 ("이 저장소들만 보기"). 빈 목록 = 전부. 범위 밖 저장소는 번호·색을 그대로 둔 채 행만 빠지고
   * `TimelineInfo.repos[].inScope` 가 거짓이 된다. 이 폴더의 저장소가 아닌 경로가 있으면 거부(`internal`)
   */
  folderTimelineScopeSet(session: SessionId, repos: string[]): Promise<void>;
  /** 폴더 타임라인의 작성자 후보 (범위에 든 저장소들의, 필터 없는 타임라인 범위의 작성자) */
  folderTimelineAuthors(session: SessionId): Promise<AuthorList>;
  folderTimelinePrefsSet(session: SessionId, prefs: GraphLayoutPrefs): Promise<void>;
  folderTimelineWindow(session: SessionId, start: number, count: number): Promise<GraphWindow>;
  /**
   * 타임라인에서 (저장소 번호, 커밋) 의 행. 번호는 재스캔으로 밀리므로 화면에 떠 있는 동안의 스크롤 기준에만
   * 쓴다 (오래 들고 있는 선택은 저장소 경로로 가리킨다)
   */
  folderTimelineFindRow(session: SessionId, repo: number, oid: string): Promise<number | null>;
  /**
   * 폴더 저장소의 커밋 상세 (CD-05): 저장소 세션 없이 폴더 세션 id + 저장소 경로로 읽는다. `repo` 는 이
   * 폴더의 저장소 경로(`TimelineInfo.repos[].path` 등)이고 워크트리 경로면 원 저장소로 읽는다. 목록 밖
   * 경로는 거부한다. 메타데이터·파일 목록은 `commitDetail` 과 같고, `row`·`children`·`refs` 는 통합
   * 타임라인 기준이다 — 타임라인에 그 저장소가 없으면(열기 전) 셋 다 비고, 지금 질의에 그 커밋이
   * 없으면 `row`·`children` 만 빈다
   */
  folderCommitDetail(session: SessionId, repo: string, oid: string): Promise<CommitDetail>;
  /** 폴더 저장소에 설정된 외부 diff 도구 이름. 저장소 세션을 만들지 않으며 목록 밖 경로는 거부한다 */
  folderDiffToolName(session: SessionId, repo: string): Promise<string | null>;
  /**
   * 폴더 저장소의 커밋을 포함하는 브랜치 (`commitContainingRefs` 와 같은 결과·시간 상한, CD-03·CD-05).
   * 저장소 세션을 만들지 않는다. 워크트리 경로는 원 저장소로 읽고(HEAD 도 원 저장소의 것), 목록 밖 경로는 거부한다
   */
  folderCommitContainingRefs(
    session: SessionId,
    repo: string,
    oid: string,
  ): Promise<ContainingRefs>;
  /**
   * 폴더 저장소의 커밋 하나에서 파일 하나의 diff (`commitFileDiff` 와 같은 결과, `oldPath` 도 같다).
   * 변경이 없으면 null
   */
  folderCommitFileDiff(
    session: SessionId,
    repo: string,
    oid: string,
    path: string,
    oldPath: string | null,
    full: boolean,
    options?: DiffOptions | null,
  ): Promise<FileDiff | null>;
  folderCommitFileDiffDocument(
    session: SessionId,
    repo: string,
    oid: string,
    path: string,
    oldPath: string | null,
    full: boolean,
    options?: DiffOptions | null,
  ): Promise<DiffDocument>;

  /** 파일에서 찾기의 OS 창을 보이고 앞으로 가져온다 */
  findWindowShow(): Promise<void>;
  /** 파일에서 찾기의 OS 창을 닫는다. 창이 없었으면 false */
  findWindowClose(): Promise<boolean>;
  /** 메인이 보이는지가 바뀌었음을 알린다 (찾기 창을 메인과 함께 감추고 되돌린다) */
  findWindowRestack(): Promise<void>;
  /** 메인 창을 앞으로 가져온다 */
  mainWindowFocus(): Promise<void>;
  /** 다음 빈 문서 팝업을 작업 창으로 예약한다. 빈 문자열은 취소다. */
  workWindowPrepare(id: string): Promise<void>;
  /** 화면 논리 좌표로 바깥 창 영역을 얻는다. */
  workWindowBounds(id: string): Promise<WorkWindowBounds>;
  /** 준비한 작업 창을 화면 논리 좌표에 보인다. null이면 복원한 자리를 유지한다. */
  workWindowShow(id: string, x: number | null, y: number | null): Promise<void>;
  /** 작업 창을 앞으로 가져온다. */
  workWindowFocus(id: string): Promise<void>;
  /** 작업 창을 닫는다. 메인은 다른 창의 실행 환경을 위해 숨긴다. */
  workWindowClose(id: string): Promise<void>;
  /**
   * 파일에서 찾기 (내용 검색). 잘못된 검색어·마스크와 없는 범위는 오류가 아니라 결과의 `problem` 이다. 요청 식별자로 진행 중
   * 검색을 취소할 수 있다 (`workspaceSearchCancel`)
   */
  workspaceSearch(
    session: SessionId,
    request: string,
    query: WorkspaceSearchQuery,
  ): Promise<WorkspaceSearchResult>;
  /** 요청 식별자로 진행 중 검색·파일 목록 읽기를 취소한다 */
  workspaceSearchCancel(session: SessionId, request: string): Promise<void>;
  /**
   * 빠른 열기(⌘P)용 파일 목록: 내용 검색과 같은 후보(무시 규칙을 따르되 추적 파일은 포함, `.git`·링크 제외,
   * 최대 10만 개)를 정렬해 돌려주고 저장소 디렉터리(루트 기준, 루트 자신은 '')를 함께 준다. 취소는
   * `workspaceSearchCancel` 로 같은 요청 식별자를 보낸다
   */
  workspaceFiles(session: SessionId, request: string): Promise<WorkspaceFileList>;
  /**
   * 여러 파일 바꾸기 미리보기: 내용 검색과 같은 후보·같은 정규식 엔진으로 파일마다 바뀌는 줄을 모은다. 저장하지 않은
   * 초안이 있는 파일·줄 끝이 섞인 파일·저장소 밖 파일·무시되는 범위의 추적하지 않는 파일은 사유와 함께 뺀다. 취소는
   * `workspaceSearchCancel`
   */
  workspaceReplacePreview(
    session: SessionId,
    request: string,
    query: ReplaceQuery,
  ): Promise<ReplacePreview>;
  /**
   * 미리보기에서 고른 파일을 바꾼다. 파일마다 revision 이 미리보기와 같을 때만 쓰고(아니면 `changed` 로 건너뜀), 쓰기
   * 직전 원문을 폐기 백업(이유 `replace`)으로 남긴다
   */
  workspaceReplaceApply(session: SessionId, plan: ReplacePlan): Promise<ReplaceOutcome[]>;
  /** 바꾼 파일을 백업 사본으로 되돌린다. 바꾼 뒤 또 바뀐 파일은 덮어쓰지 않고 건너뛴다 */
  workspaceReplaceUndo(session: SessionId, items: ReplaceUndo[]): Promise<ReplaceUndoOutcome[]>;

  // 파일 트리·파일 보기 (W10, FS-01~10). 루트는 세션이 정한다 — 저장소 세션은 작업 트리, 폴더 세션은
  // 폴더 경로. 경로는 그 루트 기준 상대 경로이고 `/` 로 잇는다. 루트 밖·`..`·`.`·절대 경로·`.git`(대소문자
  // 무시)·경로 중간의 심볼릭 링크는 `internal` 오류로 거부한다. 없음·권한 없음은 오류가 아니라 결과의 `kind`
  /**
   * 디렉터리 하나의 항목 (재귀 없음). `dir` 이 '' 이면 루트. `.git` 은 빠진다. 정렬은 디렉터리 먼저, 그다음
   * 대소문자 무시 이름순(같으면 대문자 먼저). 항목이 `limit`(기본 2,000, 1~50,000)을 넘으면 정렬한 앞에서
   * 자르고 `truncated`·`total` — "… N개 더 보기" 는 `limit` 을 올려 다시 부른다. 심볼릭 링크는 종류만 오고
   * 나열하면 거부된다. 결과: `listed` / `missing`(지워졌거나 디렉터리가 아님) / `denied`(권한 없음)
   */
  fsListDir(session: SessionId, dir: string, limit?: number | null): Promise<FsDirListing>;
  /**
   * 파일 하나를 텍스트로 읽는다 (상한 1 MiB). 결과: `text`(UTF-8, BOM·CRLF 그대로) / `binary`(앞 8,000
   * 바이트에 NUL) / `notUtf8` / `tooLarge`(본문 없음, 실제 크기와 상한) / `unsupported`(디렉터리·링크·FIFO 등,
   * 링크 대상은 읽지 않는다) / `missing` / `denied`
   */
  fsReadFile(session: SessionId, path: string): Promise<FsFile>;
  /** 세션 루트의 5 MiB 이하 이미지를 data URL로 읽는다. */
  fsReadImage(session: SessionId, path: string): Promise<FsImage>;
  /** 이미지 뷰어용 조회. `fsReadImage` 와 같고 상한만 32 MiB 다. */
  fsReadImageView(session: SessionId, path: string): Promise<FsImage>;
  /**
   * 원문·파일 식별 키·revision을 조회한다. `encoding` 을 주면 그 인코딩으로만 읽고(사용자가 고른 인코딩 — 읽을 수 없는
   * 바이트가 있거나 다시 쓰면 바이트가 달라지면 `lossy`), 없으면 BOM·UTF-8·후보(EUC-KR·Shift_JIS) 차례로 정한다 (R2)
   */
  classifyOpenPath(path: string): Promise<{ directory: boolean; path: string }>;
  registerFile(
    session: SessionId | null,
    path: string,
  ): Promise<{ session: SessionId; key: string; path: string; name: string }>;
  releaseFile(session: SessionId, key: string): Promise<void>;
  closeFileSession(session: SessionId): Promise<void>;
  fsReadEditableFile(
    session: SessionId,
    path: string,
    encoding?: FsEncoding | null,
  ): Promise<FsEditableFile>;
  /**
   * 열린 편집기의 주기 검사용 표지: 원문을 읽지 않고 메타데이터만 묶은 값 (경로마다 하나, 일반 파일이 아니면 null).
   * 표지가 지난번과 같으면 다시 읽지 않는다 (N6)
   */
  fsFileStamps(session: SessionId, paths: string[]): Promise<(string | null)[]>;

  // 읽기 전용 대용량 파일 뷰어 (1 MiB 를 넘는 텍스트). 파일을 통째로 읽지 않는다 — 열면 핸들을 받고 줄 구간만 조회한다.
  // 경로 규칙은 파일 보기와 같다. 줄 번호는 0부터, 줄 수는 `\n` 의 수(끝 개행 뒤의 빈 줄은 세지 않는다)
  /**
   * 큰 텍스트 파일을 연다. 경로 확인·바이너리 판별·인코딩 결정까지 하고 돌아오고, 줄 색인은 뒤에서 만들어 `onProgress` 로
   * 알린다 (묶어서, 끝에 `done`). `encoding` 을 주면 그 인코딩으로만 읽는다. UTF-16 은 `unsupportedEncoding`.
   * 결과: `opened`(핸들·크기·인코딩·표지) / `binary` / `unsupportedEncoding` / `unsupported` / `missing` / `denied`
   */
  fsLargeOpen(
    session: SessionId,
    path: string,
    encoding: FsEncoding | null,
    onProgress: (progress: LargeIndexProgress) => void,
  ): Promise<LargeFileOpen>;
  /**
   * `start` 에서 `count` 줄(한 번에 500줄까지)을 읽는다. 색인이 아직 거기까지 가지 않았거나 파일 끝이면 적게 온다.
   * 한 줄은 16 KiB 까지만 오고 나머지는 `restBytes`. 핸들이 닫혔으면 `closed` (동시에 32개까지 — 넘으면 오래된 것이 닫힌다)
   */
  fsLargeLines(handle: number, start: number, count: number): Promise<LargeLines>;
  /**
   * 파일 전체에서 찾는다 (한 줄 안의 일치만). 일치가 있는 줄을 차례대로 묶어 `onHits` 로 보내고, 일치 100,000개에서 멈춘다
   * (`truncated`). 같은 `request` 로 다시 부르면 앞 찾기는 취소된다 (`cancelled`)
   */
  fsLargeFind(
    handle: number,
    request: string,
    pattern: SearchPattern,
    onHits: (hits: LargeHit[]) => void,
  ): Promise<LargeFindResult>;
  fsLargeFindCancel(handle: number, request: string): Promise<void>;
  /** 핸들을 닫는다 (색인·찾기 중단). 없는 핸들이면 아무 일도 없다 */
  fsLargeClose(handle: number): Promise<void>;
  /**
   * 현재 revision과 같을 때만 작업 파일을 원자 교체한다. 원문은 `encoding`(없으면 UTF-8)으로 다시 써서 저장하고, 그
   * 인코딩으로 쓸 수 없는 글자가 있으면 쓰지 않고 `failed` 다 (R2)
   */
  fsSaveFile(
    session: SessionId,
    path: string,
    expectedRevision: string,
    text: string,
    encoding?: FsEncoding | null,
  ): Promise<FsSaveResult>;
  /**
   * 줄 끝이 섞인 파일(`mixedLineEndings`)을 `lineEnding` 하나로 통일해 저장한다. 코어가 지금 원문을 다시 읽어 줄 끝만
   * 바꾸고(BOM·마지막 줄 끝 유무 보존, 단독 CR 도 바꿈) `fsSaveFile` 과 같은 revision 검사·원자 교체를 거친다. 원문은
   * `encoding`(없으면 UTF-8)으로 읽고 쓴다
   */
  fsNormalizeLineEndings(
    session: SessionId,
    path: string,
    expectedRevision: string,
    lineEnding: FsLineEnding,
    encoding?: FsEncoding | null,
  ): Promise<FsSaveResult>;

  /** Project 파일 작업을 준비하고 충돌 목록을 반환한다. */
  fsPrepareOperation(request: FsOperationRequest): Promise<FsOperationPlan>;
  /** 파일이나 준비 계획을 변경하지 않고 활성 항목의 결정을 검사한다. */
  fsValidateOperationDecisions(
    id: string,
    decisions: FsOperationDecision[],
  ): Promise<FsOperationDecisionError[]>;
  /** 준비 이후 경로 변경을 재검증하고 항목별로 실행한다. */
  fsExecuteOperation(id: string, decisions: FsOperationDecision[]): Promise<FsOperationResult>;
  /** 다음 안전한 항목 경계에서 실행을 취소한다. */
  fsCancelOperation(id: string): Promise<void>;
  /** 완료 항목 수와 현재 처리 경로를 조회한다. */
  fsOperationProgress(id: string): Promise<FsOperationProgress>;
  /** 실제 네이티브 drop 경로만 외부 입력 권한으로 등록한다. */
  fsRegisterDrop(paths: string[]): Promise<FsExternalInput>;
  /** 파일 URL clipboard를 읽고 내부 cut과 외부 복사를 구분한다. */
  fsClipboardRead(): Promise<FsClipboard | null>;
  /** 빈 목록은 clipboard를 해제한다. */
  fsClipboardWrite(sources: FsSource[], cut: boolean): Promise<void>;
  /** 시작 복구에서 보존한 복구본 안내를 한 번 읽는다. */
  fsRecoveryWarnings(): Promise<string[]>;

  // 서브모듈 관리 (C2)
  submodulePointerLog(
    session: SessionId,
    path: string,
    old: string | null,
    newOid: string,
  ): Promise<SubmodulePointerLog>;
  submoduleAdd(session: SessionId, url: string, path: string, branch: string | null): Promise<void>;
  submoduleAdopt(session: SessionId, path: string): Promise<void>;
  submoduleRemove(session: SessionId, path: string): Promise<void>;
  submoduleSetBranch(session: SessionId, path: string, branch: string | null): Promise<void>;
  submoduleUpdateRemote(
    session: SessionId,
    path: string | null,
    mode: string | null,
  ): Promise<void>;
  submoduleSync(session: SessionId): Promise<void>;
  submoduleBatch(session: SessionId, op: BatchOp, paths: string[]): Promise<BatchResult>;
  submoduleUnpushed(session: SessionId): Promise<SubmoduleUnpushed[]>;

  // 빌드 멀티 모듈 (C3)
  modules(session: SessionId): Promise<Module[]>;
  moduleOverrides(session: SessionId): Promise<ModuleOverrides>;
  moduleOverridesSet(session: SessionId, overrides: ModuleOverrides): Promise<void>;
  moduleScope(session: SessionId): Promise<string | null>;
  moduleScopeSet(session: SessionId, path: string | null): Promise<void>;

  // 충돌 예방 (D1)
  mergePreview(
    session: SessionId,
    reference: string,
    strategy: string[],
    includeWip: boolean,
  ): Promise<MergePreview>;
  mergeSimulate(
    session: SessionId,
    reference: string,
    includeWip: boolean,
  ): Promise<MergePreview[]>;
  previewFile(session: SessionId, tree: string, path: string): Promise<string>;
  conflictRadar(session: SessionId, max: number, includeWip: boolean): Promise<RadarEntry[]>;
  rebasePreview(session: SessionId, onto: string): Promise<RebaseStepPreview[]>;
  mergeWithOptions(
    session: SessionId,
    reference: string,
    mode: MergeMode,
    strategy: string[],
  ): Promise<OpOutcome>;
  isolatedMerge(session: SessionId, reference: string, mode: MergeMode): Promise<IsolatedMerge>;
  isolatedInfo(session: SessionId): Promise<string | null>;
  isolatedApply(session: SessionId): Promise<string>;
  isolatedDiscard(session: SessionId): Promise<string>;

  // 충돌 해결 보조 (D2)
  renameConflicts(session: SessionId): Promise<RenameConflict[]>;
  resolveRename(session: SessionId, conflict: RenameConflict, keep: ConflictSide): Promise<string>;
  conflictOrigins(session: SessionId, path: string): Promise<ConflictOrigins>;
  conflictRules(session: SessionId): Promise<ConflictRule[]>;
  conflictRulesSet(session: SessionId, rules: ConflictRule[]): Promise<void>;
  conflictRulesApply(session: SessionId): Promise<RuleResult[]>;
  mergeToolName(session: SessionId): Promise<string | null>;
  openMergetool(session: SessionId, path: string): Promise<void>;
  resolutionReview(session: SessionId, path: string): Promise<ResolutionReview>;
  remergeDiff(session: SessionId, oid: string): Promise<string>;
  keptResolutions(session: SessionId): Promise<KeptResolution[]>;
  reapplyResolutions(session: SessionId): Promise<number>;
  keptClear(session: SessionId): Promise<void>;
  rerereStatus(session: SessionId): Promise<RerereStatus>;
  rerereSet(session: SessionId, enabled: boolean, autoupdate: boolean): Promise<void>;
  rerereForget(session: SessionId, path: string): Promise<void>;

  // 해결 검증·명령·LFS·터미널 (D3)
  syntaxCompare(session: SessionId, path: string, content: string): Promise<SyntaxCompare | null>;
  verifyCommand(session: SessionId): Promise<string | null>;
  verifyCommandSet(session: SessionId, cmd: string | null): Promise<void>;
  runVerify(session: SessionId): Promise<CommandRun>;
  worktreeInitCommand(session: SessionId): Promise<string | null>;
  worktreeInitCommandSet(session: SessionId, cmd: string | null): Promise<void>;
  runWorktreeInit(session: SessionId, path: string): Promise<CommandRun | null>;
  lfsStatus(session: SessionId): Promise<LfsStatus>;
  lfsInstall(session: SessionId): Promise<void>;
  lfsTrack(session: SessionId, pattern: string): Promise<void>;
  lfsUntrack(session: SessionId, pattern: string): Promise<void>;
  lfsLock(session: SessionId, path: string): Promise<void>;
  lfsUnlock(session: SessionId, path: string, force: boolean): Promise<void>;
  ptyOpen(
    cwd: string,
    cols: number,
    rows: number,
    onEvent: (event: PtyEvent) => void,
  ): Promise<number>;
  ptyWrite(id: number, data: string): Promise<void>;
  ptyResize(id: number, cols: number, rows: number): Promise<void>;
  ptyClose(id: number): Promise<void>;
}

const IPC_ERROR_KINDS = new Set([
  'notARepository',
  'multiRepoFolder',
  'gitNotFound',
  'gitTooOld',
  'sessionNotFound',
  'gitFailed',
  'cancelled',
  'conflictMarkers',
  'nestedRepos',
  'localBranchTracksOther',
  'pushUpstreamMismatch',
  'graphUnavailable',
  'lightSessionLimit',
  'invalidFilter',
  'internal',
]);

/** 값이 Rust 쪽 `IpcError` 직렬화 형태인지 판별한다 */
export function isIpcError(value: unknown): value is IpcError {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const kind = (value as { kind?: unknown }).kind;
  return typeof kind === 'string' && IPC_ERROR_KINDS.has(kind);
}

/** 어떤 예외든 `IpcError` 로 정규화한다 */
export function toIpcError(value: unknown): IpcError {
  if (value instanceof IpcClientError) {
    return value.error;
  }
  if (isIpcError(value)) {
    return value;
  }
  const message = value instanceof Error ? value.message : String(value);
  return { kind: 'internal', message };
}

/** 커맨드가 거부됐을 때 throw 되는 예외. `error` 에 원래 `IpcError` 가 들어 있다 */
export class IpcClientError extends Error {
  readonly error: IpcError;

  constructor(error: IpcError) {
    super(`ipc ${error.kind}`);
    this.name = 'IpcClientError';
    this.error = error;
  }
}

/**
 * 모든 Tauri 명령의 단일 진입점. 성능 기록기(개발 프로필 전용)가 관찰자를 걸면 명령 이름·소요 시간·성공 여부를 알리고,
 * 걸지 않으면 원래 명령을 그대로 부른다 (`observe.ts`)
 */
const commands = observeMethods(rawCommands);

/** 코어 이벤트 통로를 만든다. 성능 기록기가 통로(연 명령 이름)·이벤트 종류별 개수를 셀 수 있게 처리기를 감싼다 */
function channelOf<E>(source: string, onEvent: (event: E) => void): Channel<E> {
  const channel = new Channel<E>();
  channel.onmessage = tapEvents(source, onEvent);
  return channel;
}

/** 커맨드 호출을 감싸 거부를 `IpcClientError` 로 바꾼다 */
async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw new IpcClientError(toIpcError(e));
  }
}

/**
 * raw 응답을 `ArrayBuffer` 로 맞춘다. tauri 는 커스텀 프로토콜을 못 쓰면 postMessage 로 내려가는데, 그때 macOS 에서는 바이트가
 * 숫자 배열로 온다
 */
function rawBytes(body: ArrayBuffer | readonly number[]): ArrayBuffer {
  return body instanceof ArrayBuffer ? body : Uint8Array.from(body).buffer;
}

/** `null` 을 돌려주는 커맨드를 `void` 로 감싼다 */
function voidCall(fn: () => Promise<unknown>): Promise<void> {
  return call(async () => {
    await fn();
  });
}

/** 실제 Tauri 커맨드를 호출하는 클라이언트 */
export function createTauriClient(): IpcClient {
  return {
    gitVersion: () => call(() => commands.gitVersion()),
    openRepo: (path, onEvent) => {
      const channel = channelOf<SessionEvent>('openRepo', onEvent);
      return call(() => commands.openRepo(path, channel));
    },
    graphWindow: (session, start, count) => call(() => commands.graphWindow(session, start, count)),
    findRow: (session, oid) => call(() => commands.findRow(session, oid)),
    repoState: (session) => call(() => commands.repoState(session)),
    refreshRepo: (session) => voidCall(() => commands.refreshRepo(session)),
    reloadGraph: (session) => voidCall(() => commands.reloadGraph(session)),
    cancelOperation: (opId) => call(() => commands.cancelOperation(opId)),
    commandLogRecent: (limit) => call(() => commands.commandLogRecent(limit)),
    closeRepo: (session) => voidCall(() => commands.closeRepo(session)),

    stagePaths: (session, paths) => voidCall(() => commands.stagePaths(session, paths)),
    unstagePaths: (session, paths) => voidCall(() => commands.unstagePaths(session, paths)),
    stageAll: (session) => voidCall(() => commands.stageAll(session)),
    unstageAll: (session) => voidCall(() => commands.unstageAll(session)),
    workTreeDiff: (session, path, staged, full, options) =>
      call(() => commands.workTreeDiff(session, path, staged, full, options ?? null)),
    workTreeDiffDocument: (session, path, staged, full, options) =>
      call(() => commands.workTreeDiffDocument(session, path, staged, full, options ?? null)),
    commitFileDiff: (session, oid, path, oldPath, full, options) =>
      call(() => commands.commitFileDiff(session, oid, path, oldPath, full, options ?? null)),
    commitFileDiffDocument: (session, oid, path, oldPath, full, options) =>
      call(() =>
        commands.commitFileDiffDocument(session, oid, path, oldPath, full, options ?? null),
      ),
    stageLines: (session, path, selection, unstage, options, expectedRevision) =>
      voidCall(() =>
        commands.stageLines(session, path, selection, unstage, options, expectedRevision ?? null),
      ),
    discardPaths: (session, paths) => call(() => commands.discardPaths(session, paths)),
    rollbackPaths: (session, paths, remove) =>
      call(() => commands.rollbackPaths(session, paths, remove)),
    discardLines: (session, path, selection, options, expectedRevision) =>
      call(() =>
        commands.discardLines(session, path, selection, options, expectedRevision ?? null),
      ),
    listBackups: (session, limit) => call(() => commands.listBackups(session, limit)),
    restoreBackup: (session, id) => voidCall(() => commands.restoreBackup(session, id)),
    deleteFileBackups: (session, ids) => call(() => commands.deleteFileBackups(session, ids)),
    deleteFileBackupsBefore: (session, beforeMs) =>
      call(() => commands.deleteFileBackupsBefore(session, beforeMs)),
    pruneBackupsDaily: (session) => call(() => commands.pruneBackupsDaily(session)),
    verifyStaged: (session) => call(() => commands.verifyStaged(session)),
    commit: (session, spec) => call(() => commands.commit(session, spec)),
    lastCommitMessage: (session) => call(() => commands.lastCommitMessage(session)),
    commitMessage: (session, oid) => call(() => commands.commitMessage(session, oid)),

    commitDetail: (session, oid) => call(() => commands.commitDetail(session, oid)),
    commitContainingRefs: (session, oid) => call(() => commands.commitContainingRefs(session, oid)),
    searchCommits: (session, query, fields, limit) =>
      call(() =>
        commands.searchCommits(session, query, fields.subject, fields.author, fields.hash, limit),
      ),
    checkout: (session, target, stashFirst) =>
      call(() => commands.checkout(session, target, stashFirst)),
    createBranch: (session, name, start, checkout) =>
      voidCall(() => commands.createBranch(session, name, start, checkout)),
    renameBranch: (session, oldName, newName) =>
      voidCall(() => commands.renameBranch(session, oldName, newName)),
    deleteBranch: (session, name, force) =>
      voidCall(() => commands.deleteBranch(session, name, force)),
    deleteRemoteBranch: (session, remote, name) =>
      voidCall(() => commands.deleteRemoteBranch(session, remote, name)),
    inspectRemoteBranchDeletion: (session, remote, name) =>
      call(() => commands.inspectRemoteBranchDeletion(session, remote, name)),
    inspectFolderRemoteBranchDeletion: (session, remote, name) =>
      call(() => commands.inspectFolderRemoteBranchDeletion(session, remote, name)),
    deleteRemoteBranchWithLocals: (session, target, deleteLocal) =>
      call(() => commands.deleteRemoteBranchWithLocals(session, target, deleteLocal)),
    forceDeleteLocalBranches: (session, target) =>
      call(() => commands.forceDeleteLocalBranches(session, target)),
    setUpstream: (session, branch, upstream) =>
      voidCall(() => commands.setUpstream(session, branch, upstream)),
    updateBranch: (session, name) => call(() => commands.updateBranch(session, name)),
    createTag: (session, name, target, message, sign) =>
      voidCall(() => commands.createTag(session, name, target, message, sign ?? false)),
    pushTags: (session, remote, names) => call(() => commands.pushTags(session, remote, names)),
    deleteRemoteTags: (session, remote, items) =>
      call(() => commands.deleteRemoteTags(session, remote, items)),
    deleteLocalTags: (session, names) => voidCall(() => commands.deleteLocalTags(session, names)),
    replaceRemoteTags: (session, remote, items) =>
      call(() => commands.replaceRemoteTags(session, remote, items)),
    remoteTags: (session, remote, refresh) =>
      call(() => commands.remoteTags(session, remote, refresh)),
    lookupRemoteTags: (session, remote, names) =>
      call(() => commands.lookupRemoteTags(session, remote, names)),
    fetchTags: (session, remote, names, overwrite) =>
      call(() => commands.fetchTags(session, remote, names, overwrite)),
    tagList: (session) => call(() => commands.tagList(session)),
    merge: (session, reference, mode) => call(() => commands.merge(session, reference, mode)),
    rebase: (session, onto, autostash) => call(() => commands.rebase(session, onto, autostash)),
    cherryPick: (session, oids) => call(() => commands.cherryPick(session, oids)),
    revert: (session, oids) => call(() => commands.revert(session, oids)),
    reset: (session, target, mode) => voidCall(() => commands.reset(session, target, mode)),
    opContinue: (session, allowConflictMarkers) =>
      call(() => commands.opContinue(session, allowConflictMarkers)),
    opSkip: (session) => call(() => commands.opSkip(session)),
    opAbort: (session) => voidCall(() => commands.opAbort(session)),
    commitGraphWrite: (session) => voidCall(() => commands.commitGraphWrite(session)),
    remoteAdd: (session, name, url) => voidCall(() => commands.remoteAdd(session, name, url)),
    remoteRename: (session, oldName, newName) =>
      voidCall(() => commands.remoteRename(session, oldName, newName)),
    remoteRemove: (session, name) => voidCall(() => commands.remoteRemove(session, name)),
    remoteSetUrl: (session, name, url) => voidCall(() => commands.remoteSetUrl(session, name, url)),
    fetch: (session, remote, prune) => voidCall(() => commands.fetch(session, remote, prune)),
    pull: (session, mode, autostash) => call(() => commands.pull(session, mode, autostash)),
    localMergeCommits: (session) => call(() => commands.localMergeCommits(session)),
    push: (session, spec) => voidCall(() => commands.push(session, spec)),
    listStashes: (session) => call(() => commands.listStashes(session)),
    stashPush: (session, message, includeUntracked, stagedOnly, paths) =>
      voidCall(() => commands.stashPush(session, message, includeUntracked, stagedOnly, paths)),
    stashApply: (session, index) => voidCall(() => commands.stashApply(session, index)),
    stashPop: (session, index) => voidCall(() => commands.stashPop(session, index)),
    stashDrop: (session, index) => voidCall(() => commands.stashDrop(session, index)),
    stashFileDiffDocument: (session, oid, path, full, options) =>
      call(() => commands.stashFileDiffDocument(session, oid, path, full, options ?? null)),
    stashFiles: (session, oid) => call(() => commands.stashFiles(session, oid)),
    suggestWorktreePath: (session, branch) =>
      call(() => commands.suggestWorktreePath(session, branch)),
    worktreeAdd: (session, path, source) => call(() => commands.worktreeAdd(session, path, source)),
    worktreeRemoveCheck: (session, path) => call(() => commands.worktreeRemoveCheck(session, path)),
    worktreeRemove: (session, path, force, deleteBranch) =>
      voidCall(() => commands.worktreeRemove(session, path, force, deleteBranch)),
    worktreePrune: (session) => voidCall(() => commands.worktreePrune(session)),
    openFolder: (path, onEvent) => {
      const channel = channelOf<SessionEvent>('openFolder', onEvent);
      return call(() => commands.openFolder(path, channel));
    },
    folderSummaries: (session, repos) =>
      call(() => commands.folderSummaries(session, [...(repos ?? [])])),
    folderRescan: (session, onlyChanged = false) =>
      call(() => commands.folderRescan(session, onlyChanged)),
    probeRepoRoot: (path) => call(() => commands.probeRepoRoot(path)),
    folderProbeRoot: (session) => call(() => commands.folderProbeRoot(session)),
    closeFolder: (session) => voidCall(() => commands.closeFolder(session)),
    groupsList: () => call(() => commands.groupsList()),
    groupCheckPaths: (group, paths) =>
      call(() => commands.groupCheckPaths(group ?? null, [...paths])),
    groupCreate: (name, paths) => call(() => commands.groupCreate(name, [...paths])),
    groupUpdate: (id, update) =>
      call(() =>
        commands.groupUpdate(id, {
          name: update.name ?? null,
          members: update.members ?? null,
          pinned: update.pinned ?? null,
        }),
      ),
    groupDelete: (id) => voidCall(() => commands.groupDelete(id)),
    openGroup: (id, onEvent) => {
      const channel = channelOf<SessionEvent>('openGroup', onEvent);
      return call(() => commands.openGroup(id, channel));
    },
    folderOpenRepoSession: (session, repo, onEvent) => {
      const channel = channelOf<SessionEvent>('folderOpenRepoSession', onEvent);
      return call(() => commands.folderOpenRepoSession(session, repo, channel));
    },
    folderReleaseRepoSession: (session, repoSession) =>
      call(() => commands.folderReleaseRepoSession(session, repoSession)),
    scanRepos: (root) => call(() => commands.scanRepos(root)),
    cloneRepo: (request, onEvent) => {
      const channel = channelOf<SessionEvent>('cloneRepo', onEvent);
      return call(() => commands.cloneRepo(request, channel));
    },
    cloneMany: (request, onEvent) => {
      const channel = channelOf<SessionEvent>('cloneMany', onEvent);
      return call(() =>
        commands.cloneMany(
          {
            ...request,
            depth: request.depth ?? null,
            concurrency: request.concurrency ?? null,
          },
          channel,
        ),
      );
    },
    initRepo: (path, defaultBranch, template) =>
      call(() => commands.initRepo(path, defaultBranch, template)),
    gitignoreTemplates: () => call(() => commands.gitignoreTemplates()),
    recentList: () => call(() => commands.recentList()),
    recentPin: (path, pinned) => voidCall(() => commands.recentPin(path, pinned)),
    recentRemove: (path) => voidCall(() => commands.recentRemove(path)),
    openTabsGet: () => call(() => commands.openTabsGet()),
    openTabsSet: (paths) => voidCall(() => commands.openTabsSet(paths)),
    submodules: (session) => call(() => commands.submodules(session)),
    submoduleUpdate: (session, recursive) =>
      voidCall(() => commands.submoduleUpdate(session, recursive)),
    takeStartupPaths: () => call(() => commands.takeStartupPaths()),
    subscribeAppEvents: (onEvent) => {
      const channel = channelOf<AppEvent>('subscribeAppEvents', onEvent);
      return voidCall(() => commands.subscribeAppEvents(channel));
    },
    conflicts: (session) => call(() => commands.conflicts(session)),
    conflictFile: (session, path) => call(() => commands.conflictFile(session, path)),
    resolveFile: (session, path, content, allowConflictMarkers) =>
      voidCall(() => commands.resolveFile(session, path, content, allowConflictMarkers)),
    resolveSide: (session, path, side) => voidCall(() => commands.resolveSide(session, path, side)),
    resolveDelete: (session, path, keep) =>
      voidCall(() => commands.resolveDelete(session, path, keep)),
    unresolve: (session, path, mode) => voidCall(() => commands.unresolve(session, path, mode)),
    credentialReply: (reqId, secret, remember) =>
      voidCall(() => commands.credentialReply(reqId, secret, remember)),
    credentialForget: (target) => voidCall(() => commands.credentialForget(target)),
    externalAppsGet: () => call(() => commands.externalAppsGet()),
    externalAppsSet: (apps) => voidCall(() => commands.externalAppsSet(apps)),
    openExternal: (kind, path) => voidCall(() => commands.openExternal(kind, path)),
    openInEditor: (path) => call(() => commands.openInEditor(path)),
    openInTerminal: (path) => call(() => commands.openInTerminal(path)),
    cliToolGet: () => call(() => commands.cliToolGet()),
    cliToolInstall: () => call(() => commands.cliToolInstall()),
    autoFetchGet: () => call(() => commands.autoFetchGet()),
    autoFetchSet: (minutes) => voidCall(() => commands.autoFetchSet(minutes)),
    updateStatus: () => call(() => commands.updateStatus()),
    updateCheck: () => call(() => commands.updateCheck()),
    updateAutoGet: () => call(() => commands.updateAutoGet()),
    updateAutoSet: (enabled) => voidCall(() => commands.updateAutoSet(enabled)),
    updateRestartRequest: () => voidCall(() => commands.updateRestartRequest()),
    updateRestart: () => voidCall(() => commands.updateRestart()),
    codeFontsList: () => call(() => commands.codeFontsList()),
    codeFontFace: (family, style) =>
      call(async () => rawBytes(await commands.codeFontFace(family, style))),
    systemLocale: () => call(() => commands.systemLocale()),
    setLanguage: (lang) => voidCall(() => commands.setLanguage(lang)),
    undoState: (session) => call(() => commands.undoState(session)),
    undo: (session) => call(() => commands.undo(session)),
    redo: (session) => call(() => commands.redo(session)),
    backups: (session) => call(() => commands.backups(session)),
    backupRestore: (session, backup, newBranch) =>
      voidCall(() => commands.backupRestore(session, backup, newBranch)),
    backupDelete: (session, backup) => voidCall(() => commands.backupDelete(session, backup)),
    reflog: (session, reference, limit) => call(() => commands.reflog(session, reference, limit)),
    reflogRestore: (session, oid, newBranch) =>
      voidCall(() => commands.reflogRestore(session, oid, newBranch)),
    worktreeLock: (session, path, reason) =>
      voidCall(() => commands.worktreeLock(session, path, reason)),
    worktreeUnlock: (session, path) => voidCall(() => commands.worktreeUnlock(session, path)),
    ignoreAdd: (session, patterns) => voidCall(() => commands.ignoreAdd(session, patterns)),
    commitTemplates: (session) => call(() => commands.commitTemplates(session)),
    commitTemplatesSet: (templates) => voidCall(() => commands.commitTemplatesSet(templates)),
    appCommitTemplates: () => call(() => commands.appCommitTemplates()),
    removeIndexLock: (session) => call(() => commands.removeIndexLock(session)),
    rebasePlanCommits: (session, onto) => call(() => commands.rebasePlanCommits(session, onto)),
    rebaseInteractive: (session, plan) => call(() => commands.rebaseInteractive(session, plan)),
    rewordCommit: (session, oid, message) =>
      call(() => commands.rewordCommit(session, oid, message)),
    squashIntoParent: (session, oid) => call(() => commands.squashIntoParent(session, oid)),
    worktreeWips: (session) => call(() => commands.worktreeWips(session)),
    graphQuery: (session) => call(() => commands.graphQuery(session)),
    setGraphQuery: (session, query) => voidCall(() => commands.setGraphQuery(session, query)),
    graphAuthors: (session) => call(() => commands.graphAuthors(session)),
    graphLayoutPrefs: (session) => call(() => commands.graphLayoutPrefs(session)),
    setGraphLayoutPrefs: (session, prefs) =>
      voidCall(() => commands.setGraphLayoutPrefs(session, prefs)),
    resolveRevision: (session, rev) => call(() => commands.resolveRevision(session, rev)),
    blameContents: (session, path, text, ignoreWhitespace) =>
      call(() => commands.blameContents(session, path, text, ignoreWhitespace)),
    revisionFileContent: (session, rev, path) =>
      call(() => commands.revisionFileContent(session, rev, path)),
    compareLocalFiles: (session, base, drafts) =>
      call(() => commands.compareLocalFiles(session, base, drafts)),
    compareLocalDocument: (session, base, path, draft, options, full) =>
      call(() => commands.compareLocalDocument(session, base, path, draft, options, full)),
    blame: (session, path, rev, ignoreWhitespace, detectMoves, request) =>
      call(() =>
        commands.blame(session, path, rev, ignoreWhitespace, detectMoves, request ?? null),
      ),
    fileHistory: (session, path, limit, includeMerges, request) =>
      call(() => commands.fileHistory(session, path, limit, includeMerges, request ?? null)),
    historyCancel: (session, request) => commands.historyCancel(session, request),
    comparisonCommits: (session, include, exclude) =>
      call(() => commands.comparisonCommits(session, include, exclude)),
    compareRefs: (session, a, b, threeDot) =>
      call(() => commands.compareRefs(session, a, b, threeDot)),
    compareFileDiff: (session, a, b, threeDot, path, options, full) =>
      call(() => commands.compareFileDiff(session, a, b, threeDot, path, options, full)),
    compareFileDiffDocument: (session, a, b, threeDot, path, options, full) =>
      call(() => commands.compareFileDiffDocument(session, a, b, threeDot, path, options, full)),
    rangeFiles: (session, newer, older) => call(() => commands.rangeFiles(session, newer, older)),
    searchAdvanced: (session, query, limit) =>
      call(() => commands.searchAdvanced(session, query, limit)),
    diffToolName: (session) => call(() => commands.diffToolName(session)),
    openDifftool: (session, target) => voidCall(() => commands.openDifftool(session, target)),
    signingInfo: (session) => call(() => commands.signingInfo(session)),
    commitSignature: (session, oid) => call(() => commands.commitSignature(session, oid)),
    scanStagedSecrets: (session) => call(() => commands.scanStagedSecrets(session)),
    secretIgnores: () => call(() => commands.secretIgnores()),
    secretIgnoresSet: (list) => voidCall(() => commands.secretIgnoresSet(list)),
    repoSettings: (session) => call(() => commands.repoSettings(session)),
    setUser: (session, name, email) => voidCall(() => commands.setUser(session, name, email)),
    writeGitignore: (session, text) => voidCall(() => commands.writeGitignore(session, text)),
    perfStatus: (session) => call(() => commands.perfStatus(session)),
    enablePerf: (session) => voidCall(() => commands.enablePerf(session)),
    unshallow: (session) => call(() => commands.unshallow(session)),
    notify: (title, body) => voidCall(() => commands.notify(title, body)),
    hostingAccounts: () => call(() => commands.hostingAccounts()),
    hostingOauth: () => call(() => commands.hostingOauth()),
    hostingOauthSet: (config) => voidCall(() => commands.hostingOauthSet(config)),
    hostingAddPat: (kind, host, token) => call(() => commands.hostingAddPat(kind, host, token)),
    hostingDeviceStart: (kind, host) => call(() => commands.hostingDeviceStart(kind, host)),
    hostingDeviceFinish: (kind, host, codes) =>
      call(() => commands.hostingDeviceFinish(kind, host, codes)),
    hostingRemove: (id) => voidCall(() => commands.hostingRemove(id)),
    hostingRepos: (accountId, page, search) =>
      call(() => commands.hostingRepos(accountId, page, search)),
    hostingUrls: (kind, host) => call(() => commands.hostingUrls(kind, host)),
    profiles: () => call(() => commands.profiles()),
    profilesSet: (list) => call(() => commands.profilesSet(list)),
    applyProfile: (session, profileId) => voidCall(() => commands.applyProfile(session, profileId)),
    sshKeys: () => call(() => commands.sshKeys()),
    sshKeygen: (name, comment, passphrase) =>
      call(() => commands.sshKeygen(name, comment, passphrase)),
    openUrl: (url) => voidCall(() => commands.openUrl(url)),
    folderRemoteProject: (session, repo) => call(() => commands.folderRemoteProject(session, repo)),
    folderPullRequests: (session, repo) => call(() => commands.folderPullRequests(session, repo)),
    hostingRemoteProject: (session) => call(() => commands.hostingRemoteProject(session)),
    pullRequests: (session) => call(() => commands.pullRequests(session)),
    prTemplates: (session) => call(() => commands.prTemplates(session)),
    createPullRequest: (session, spec) => call(() => commands.createPullRequest(session, spec)),
    checkoutPullRequest: (session, number, worktree) =>
      call(() => commands.checkoutPullRequest(session, number, worktree)),
    avatar: (email) => call(() => commands.avatar(email)),
    folderSettings: (session) => call(() => commands.folderSettings(session)),
    folderSettingsSet: (session, settings) =>
      voidCall(() => commands.folderSettingsSet(session, settings)),
    folderIntegrationPreview: (session, reference, repos) =>
      call(() => commands.folderIntegrationPreview(session, reference, repos)),
    folderBatch: (session, op, repos) => call(() => commands.folderBatch(session, op, repos)),
    folderStashBatches: (session, repos) => call(() => commands.folderStashBatches(session, repos)),
    folderPruneBackupsDaily: (session) => call(() => commands.folderPruneBackupsDaily(session)),
    folderChanges: (session, repos) =>
      call(() => commands.folderChanges(session, [...(repos ?? [])])),
    folderBranches: (session, repos) =>
      call(() => commands.folderBranches(session, [...(repos ?? [])])),
    folderStage: (session, repo, target) => call(() => commands.folderStage(session, repo, target)),
    folderUnstage: (session, repo, target) =>
      call(() => commands.folderUnstage(session, repo, target)),
    folderCommit: (session, repos, message, stageAll, repoMessages, amend) =>
      call(() =>
        commands.folderCommit(
          session,
          repos,
          message,
          stageAll,
          repoMessages ?? null,
          amend ?? null,
        ),
      ),
    folderAmendPreview: (session, repos) => call(() => commands.folderAmendPreview(session, repos)),
    folderTimelineOpen: (session) => call(() => commands.folderTimelineOpen(session)),
    folderTimelineInfo: (session) => call(() => commands.folderTimelineInfo(session)),
    folderTimelineReload: (session) => voidCall(() => commands.folderTimelineReload(session)),
    folderTimelineQuerySet: (session, query) =>
      voidCall(() => commands.folderTimelineQuerySet(session, query)),
    folderTimelineScopeSet: (session, repos) =>
      voidCall(() => commands.folderTimelineScopeSet(session, repos)),
    folderTimelineAuthors: (session) => call(() => commands.folderTimelineAuthors(session)),
    folderTimelinePrefsSet: (session, prefs) =>
      voidCall(() => commands.folderTimelinePrefsSet(session, prefs)),
    folderTimelineWindow: (session, start, count) =>
      call(() => commands.folderTimelineWindow(session, start, count)),
    folderTimelineFindRow: (session, repo, oid) =>
      call(() => commands.folderTimelineFindRow(session, repo, oid)),
    folderCommitDetail: (session, repo, oid) =>
      call(() => commands.folderCommitDetail(session, repo, oid)),
    folderDiffToolName: (session, repo) => call(() => commands.folderDiffToolName(session, repo)),
    folderCommitContainingRefs: (session, repo, oid) =>
      call(() => commands.folderCommitContainingRefs(session, repo, oid)),
    folderCommitFileDiff: (session, repo, oid, path, oldPath, full, options) =>
      call(() =>
        commands.folderCommitFileDiff(session, repo, oid, path, oldPath, full, options ?? null),
      ),
    folderCommitFileDiffDocument: (session, repo, oid, path, oldPath, full, options) =>
      call(() =>
        commands.folderCommitFileDiffDocument(
          session,
          repo,
          oid,
          path,
          oldPath,
          full,
          options ?? null,
        ),
      ),
    fsPrepareOperation: (request) => call(() => commands.fsPrepareOperation(request)),
    fsValidateOperationDecisions: (id, decisions) =>
      call(() => commands.fsValidateOperationDecisions(id, decisions)),
    fsExecuteOperation: (id, decisions) => call(() => commands.fsExecuteOperation(id, decisions)),
    fsCancelOperation: (id) => voidCall(() => commands.fsCancelOperation(id)),
    fsOperationProgress: (id) => call(() => commands.fsOperationProgress(id)),
    fsRegisterDrop: (paths) => call(() => commands.fsRegisterDrop(paths)),
    fsClipboardRead: () => call(() => commands.fsClipboardRead()),
    fsClipboardWrite: (sources, cut) => voidCall(() => commands.fsClipboardWrite(sources, cut)),
    fsRecoveryWarnings: () => call(() => commands.fsRecoveryWarnings()),
    workspaceSearch: (session, request, query) =>
      call(() => commands.workspaceSearch(session, request, query)),
    findWindowShow: () => commands.findWindowShow(),
    findWindowClose: () => commands.findWindowClose(),
    findWindowRestack: () => commands.findWindowRestack(),
    mainWindowFocus: () => commands.mainWindowFocus(),
    workWindowPrepare: (id) => voidCall(() => commands.workWindowPrepare(id)),
    workWindowBounds: (id) => call(() => commands.workWindowBounds(id)),
    workWindowShow: (id, x, y) => voidCall(() => commands.workWindowShow(id, x, y)),
    workWindowFocus: (id) => voidCall(() => commands.workWindowFocus(id)),
    workWindowClose: (id) => voidCall(() => commands.workWindowClose(id)),
    workspaceSearchCancel: (session, request) => commands.workspaceSearchCancel(session, request),
    workspaceFiles: (session, request) => call(() => commands.workspaceFiles(session, request)),
    workspaceReplacePreview: (session, request, query) =>
      call(() => commands.workspaceReplacePreview(session, request, query)),
    workspaceReplaceApply: (session, plan) =>
      call(() => commands.workspaceReplaceApply(session, plan)),
    workspaceReplaceUndo: (session, items) =>
      call(() => commands.workspaceReplaceUndo(session, items)),
    fsListDir: (session, dir, limit) => call(() => commands.fsListDir(session, dir, limit ?? null)),
    fsReadFile: (session, path) => call(() => commands.fsReadFile(session, path)),
    fsReadImage: (session, path) => call(() => commands.fsReadImage(session, path)),
    fsReadImageView: (session, path) => call(() => commands.fsReadImageView(session, path)),
    classifyOpenPath: (path) => call(() => commands.classifyOpenPath(path)),
    registerFile: (session, path) => call(() => commands.registerFile(session, path)),
    releaseFile: (session, key) => voidCall(() => commands.releaseFile(session, key)),
    closeFileSession: (session) => voidCall(() => commands.closeFileSession(session)),
    fsReadEditableFile: (session, path, encoding) =>
      call(() => commands.fsReadEditableFile(session, path, encoding ?? null)),
    fsFileStamps: (session, paths) => call(() => commands.fsFileStamps(session, paths)),
    fsLargeOpen: (session, path, encoding, onProgress) =>
      call(() =>
        commands.fsLargeOpen(session, path, encoding, channelOf('fsLargeOpen', onProgress)),
      ),
    fsLargeLines: (handle, start, count) => call(() => commands.fsLargeLines(handle, start, count)),
    fsLargeFind: (handle, request, pattern, onHits) =>
      call(() => commands.fsLargeFind(handle, request, pattern, channelOf('fsLargeFind', onHits))),
    fsLargeFindCancel: (handle, request) => commands.fsLargeFindCancel(handle, request),
    fsLargeClose: (handle) => voidCall(() => commands.fsLargeClose(handle)),
    fsSaveFile: (session, path, expectedRevision, text, encoding) =>
      call(() => commands.fsSaveFile(session, path, expectedRevision, text, encoding ?? null)),
    fsNormalizeLineEndings: (session, path, expectedRevision, lineEnding, encoding) =>
      call(() =>
        commands.fsNormalizeLineEndings(
          session,
          path,
          expectedRevision,
          lineEnding,
          encoding ?? null,
        ),
      ),
    submodulePointerLog: (session, path, old, newOid) =>
      call(() => commands.submodulePointerLog(session, path, old, newOid)),
    submoduleAdd: (session, url, path, branch) =>
      voidCall(() => commands.submoduleAdd(session, url, path, branch)),
    submoduleAdopt: (session, path) => voidCall(() => commands.submoduleAdopt(session, path)),
    submoduleRemove: (session, path) => voidCall(() => commands.submoduleRemove(session, path)),
    submoduleSetBranch: (session, path, branch) =>
      voidCall(() => commands.submoduleSetBranch(session, path, branch)),
    submoduleUpdateRemote: (session, path, mode) =>
      voidCall(() => commands.submoduleUpdateRemote(session, path, mode)),
    submoduleSync: (session) => voidCall(() => commands.submoduleSync(session)),
    submoduleBatch: (session, op, paths) => call(() => commands.submoduleBatch(session, op, paths)),
    submoduleUnpushed: (session) => call(() => commands.submoduleUnpushed(session)),
    modules: (session) => call(() => commands.modules(session)),
    moduleOverrides: (session) => call(() => commands.moduleOverrides(session)),
    moduleOverridesSet: (session, overrides) =>
      voidCall(() => commands.moduleOverridesSet(session, overrides)),
    moduleScope: (session) => call(() => commands.moduleScope(session)),
    moduleScopeSet: (session, path) => voidCall(() => commands.moduleScopeSet(session, path)),
    mergePreview: (session, reference, strategy, includeWip) =>
      call(() => commands.mergePreview(session, reference, strategy, includeWip)),
    mergeSimulate: (session, reference, includeWip) =>
      call(() => commands.mergeSimulate(session, reference, includeWip)),
    previewFile: (session, tree, path) => call(() => commands.previewFile(session, tree, path)),
    conflictRadar: (session, max, includeWip) =>
      call(() => commands.conflictRadar(session, max, includeWip)),
    rebasePreview: (session, onto) => call(() => commands.rebasePreview(session, onto)),
    mergeWithOptions: (session, reference, mode, strategy) =>
      call(() => commands.mergeWithOptions(session, reference, mode, strategy)),
    isolatedMerge: (session, reference, mode) =>
      call(() => commands.isolatedMerge(session, reference, mode)),
    isolatedInfo: (session) => call(() => commands.isolatedInfo(session)),
    isolatedApply: (session) => call(() => commands.isolatedApply(session)),
    isolatedDiscard: (session) => call(() => commands.isolatedDiscard(session)),
    renameConflicts: (session) => call(() => commands.renameConflicts(session)),
    resolveRename: (session, conflict, keep) =>
      call(() => commands.resolveRename(session, conflict, keep)),
    conflictOrigins: (session, path) => call(() => commands.conflictOrigins(session, path)),
    conflictRules: (session) => call(() => commands.conflictRules(session)),
    conflictRulesSet: (session, rules) => voidCall(() => commands.conflictRulesSet(session, rules)),
    conflictRulesApply: (session) => call(() => commands.conflictRulesApply(session)),
    mergeToolName: (session) => call(() => commands.mergeToolName(session)),
    openMergetool: (session, path) => voidCall(() => commands.openMergetool(session, path)),
    resolutionReview: (session, path) => call(() => commands.resolutionReview(session, path)),
    remergeDiff: (session, oid) => call(() => commands.remergeDiff(session, oid)),
    keptResolutions: (session) => call(() => commands.keptResolutions(session)),
    reapplyResolutions: (session) => call(() => commands.reapplyResolutions(session)),
    keptClear: (session) => voidCall(() => commands.keptClear(session)),
    rerereStatus: (session) => call(() => commands.rerereStatus(session)),
    rerereSet: (session, enabled, autoupdate) =>
      voidCall(() => commands.rerereSet(session, enabled, autoupdate)),
    rerereForget: (session, path) => voidCall(() => commands.rerereForget(session, path)),
    syntaxCompare: (session, path, content) =>
      call(() => commands.syntaxCompare(session, path, content)),
    verifyCommand: (session) => call(() => commands.verifyCommand(session)),
    verifyCommandSet: (session, cmd) => voidCall(() => commands.verifyCommandSet(session, cmd)),
    runVerify: (session) => call(() => commands.runVerify(session)),
    worktreeInitCommand: (session) => call(() => commands.worktreeInitCommand(session)),
    worktreeInitCommandSet: (session, cmd) =>
      voidCall(() => commands.worktreeInitCommandSet(session, cmd)),
    runWorktreeInit: (session, path) => call(() => commands.runWorktreeInit(session, path)),
    lfsStatus: (session) => call(() => commands.lfsStatus(session)),
    lfsInstall: (session) => voidCall(() => commands.lfsInstall(session)),
    lfsTrack: (session, pattern) => voidCall(() => commands.lfsTrack(session, pattern)),
    lfsUntrack: (session, pattern) => voidCall(() => commands.lfsUntrack(session, pattern)),
    lfsLock: (session, path) => voidCall(() => commands.lfsLock(session, path)),
    lfsUnlock: (session, path, force) => voidCall(() => commands.lfsUnlock(session, path, force)),
    ptyOpen: (cwd, cols, rows, onEvent) => {
      const channel = new Channel<PtyEvent>();
      channel.onmessage = onEvent;
      return call(() => commands.ptyOpen(cwd, cols, rows, channel));
    },
    ptyWrite: (id, data) => voidCall(() => commands.ptyWrite(id, data)),
    ptyResize: (id, cols, rows) => voidCall(() => commands.ptyResize(id, cols, rows)),
    ptyClose: (id) => voidCall(() => commands.ptyClose(id)),
  };
}
