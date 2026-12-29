import { formatBytes, formatNumber } from '../format';
import { LANGUAGE_NAMES } from './language-names';

// 한국어 UI는 커밋·브랜치·저장소 등 일관된 용어를 사용하고 실제 Git 명령·옵션·설정 키는 유지한다.
// 이 사전의 모양(`typeof ko` 를 넓힌 `Strings`)이 모든 언어 사전의 기준이다. 화면은 `strings.ts` 의 `S` 로 읽는다.

const koProjectEdit = {
  newFile: '새 파일',
  source: '원본',
  destination: '대상',
  replaceType:
    '종류가 다른 항목입니다. 덮어쓰기는 대상 전체를 교체하고 기존 항목을 휴지통에 보관합니다.',
  changedDuringConfirm: '확인하는 동안 파일이 변경되었습니다. 작업을 다시 시도해 주세요.',

  protected: '저장소 루트 또는 하위 저장소가 포함된 폴더는 변경할 수 없습니다.',
  newFolder: '새 폴더',
  rename: '이름 변경',
  copy: '복사',
  cut: '잘라내기',
  paste: '붙여넣기',
  trash: '휴지통으로 이동',
  collapse: '모두 접기',
  cancel: '취소',
  apply: '적용',
  conflicts: '같은 이름의 항목이 있습니다',
  overwrite: '덮어쓰기',
  merge: '폴더 병합',
  skip: '건너뛰기',
  newName: '새 이름',
  move: '이동',
  copyNewName: '새 이름으로 복사',
  moveNewName: '새 이름으로 이동',
  recommended: '권장',
  replaceExisting: '기존 항목 교체',
  applySameType: (count: number) => `같은 유형 ${count}개에 적용`,
  childrenSkipped: (count: number) => `하위 충돌 ${count}개도 함께 건너뜁니다.`,
  childrenRenamed: (count: number) =>
    `하위 충돌 ${count}개는 새 이름의 폴더 안에 함께 처리합니다. 병합을 선택하면 개별 처리할 수 있습니다.`,
  overwriteCount: (count: number) => `기존 항목 ${count}개를 덮어씁니다.`,
  validating: '이름과 처리 방식을 확인하는 중…',
  invalid: '이름에는 /, \\, . 또는 ..을 사용할 수 없습니다.',
  working: '파일 작업 중…',
  confirmTrash: '선택한 항목을 휴지통으로 이동할까요?',
  error: '파일 작업 실패',
  name: '이름',
};

export const ko = {
  standaloneFiles: {
    closeTitle: '저장하지 않은 변경',
    title: '파일',
    open: '파일 열기…',
    save: '저장',
    manual: '수동 저장',
    closeMessage: '변경 내용을 저장하시겠습니까?',
    dropOpen: '파일·폴더 열기',
    dropCopy: '이 폴더에 복사',
  },

  treeView: { options: '보기 옵션', compactFolders: '폴더 경로 압축' },
  comparison: {
    resizeFiles: '파일 목록 너비 조절',
    onlyA: 'A에만 있는 커밋',
    onlyB: 'B에만 있는 커밋',
    commitsLimit: '최근 200개만 표시합니다.',
    commits: '커밋 차이',
    remoteTime: '마지막 원격 정보 확인',
    unknownTime: '확인 시각 없음',
    localContent: '현재 로컬 내용',
    swap: '방향 전환',
    refresh: '비교 새로고침',
    fetchRefresh: '원격 정보 가져온 뒤 비교',
    includesDraft: '저장하지 않은 변경 포함',
    commitSnapshot: '커밋 시점 비교',
    upstream: '업스트림과 비교',
    withLocal: '현재 로컬 내용과 비교',
    twoCommits: '선택한 커밋과 비교',
    file: '다른 브랜치/커밋과 이 파일 비교',
    // 로컬과 비교할 때 왼쪽 변경을 로컬 파일로 복사하는 화살표
    copyBlock: '이 변경을 로컬 파일로 복사',
    copyLine: '이 줄을 로컬 파일로 복사',
    copied: (path: string) => `${path} 에 복사했습니다.`,
    copyUndo: '되돌리기',
    copyStale: '로컬 파일이 바뀌어 다시 불러왔습니다. 다시 눌러 주세요.',
    copyBlocked: '지금은 복사할 수 없습니다. 저장 충돌이 있거나 잠긴 파일입니다.',
    copySame: '줄 끝만 달라 복사할 내용이 없습니다.',
    // Project 트리의 저장소 행·루트에서 여는 선택 창: 고른 브랜치(A) → 현재 브랜치(B)
    branch: {
      menu: '브랜치 비교…',
      title: (repo: string) => `브랜치 비교 — ${repo}`,
      direction: (target: string) => `기준 (A): 고른 브랜치 → 대상 (B): ${target}`,
    },
    // 비교 화면 기준·대상 칸의 ref 선택 칸 (F4)
    refPicker: {
      search: (label: string) => `${label} 검색`,
      placeholder: '브랜치·태그 검색 또는 커밋·식 입력',
      typedValue: (text: string) => `입력한 값 사용: ${text}`,
      typedAside: '커밋·식',
      typedTitle: (text: string) => `직접 입력: ${text}`,
      checking: '확인 중…',
      notFound: (text: string) => `찾을 수 없는 ref입니다: ${text}`,
      noMatch: '일치하는 ref가 없습니다. Enter로 입력한 값을 그대로 사용합니다.',
      noRefs: 'ref가 없습니다. 커밋 해시나 식을 입력하세요.',
      more: (n: number) => `외 ${n}개 — 검색어를 더 입력하세요`,
      ambiguous: (fullName: string) =>
        `같은 이름의 브랜치와 태그가 있습니다. Git은 ${fullName}을(를) 사용합니다.`,
      branchPoint: '분기점',
      branchPointNotFound: '이 브랜치와 HEAD의 공통 조상을 찾을 수 없습니다.',
      headTitle: (detail: string) => `HEAD · ${detail}`,
      current: '현재',
      // 칸의 접근성 이름: "기준 (A): 로컬 브랜치 main" (종류가 없으면 이름만)
      trigger: (label: string, kind: string, name: string) =>
        kind ? `${label}: ${kind} ${name}` : `${label}: ${name}`,
      // 목록 항목의 접근성 이름: "main, 로컬 브랜치, 현재 브랜치, 고른 값"
      option: (name: string, kind: string, current: boolean, chosen: boolean) =>
        [name, kind, current ? '현재 브랜치' : '', chosen ? '고른 값' : '']
          .filter(Boolean)
          .join(', '),
      kind: {
        local: '로컬 브랜치',
        remote: '원격 브랜치',
        tag: '태그',
        head: 'HEAD',
        commit: '커밋',
        expression: '직접 입력',
        workingTree: '',
      },
      sections: {
        local: '로컬 브랜치',
        remote: '원격 브랜치',
        tags: '태그',
      },
    },
  },

  find: {
    title: '파일에서 찾기',
    summary: (matches: number, files: number, more: boolean) =>
      `일치 ${formatNumber(matches)}개${more ? ' 이상' : ''} · 파일 ${formatNumber(files)}개`,
    query: '찾을 내용',
    history: '최근 검색',
    historyEmpty: '최근 검색이 없습니다',
    clear: '지우기',
    matchCase: '대소문자 구분',
    wholeWord: '단어 단위',
    regex: '정규식',
    mask: '파일 마스크',
    maskPlaceholder: '*.ts,!*.test.ts',
    pathFilter: '경로 필터',
    pathContains: '경로에 든 글자',
    pin: '창 고정',
    close: '닫기',
    area: '찾을 범위',
    project: '프로젝트',
    repo: '저장소',
    module: '모듈',
    directory: '디렉터리',
    directoryPath: '디렉터리 경로',
    directoryPlaceholder: '비우면 프로젝트 전체',
    recursive: '하위 디렉터리 포함',
    suggestions: (name: string) => `${name} 후보`,
    replace: '바꾸기',
    results: (n: number) => `결과 ${n}줄`,
    resize: '결과와 미리보기 크기 조절',
    open: '열기',
    openKeep: '열고 창 유지',
    hint: '찾을 내용을 입력하세요.',
    searching: '찾는 중…',
    cancel: '취소',
    none: '일치하는 내용이 없습니다.',
    searchProject: '프로젝트 전체에서 찾기',
    stopped: '찾기를 취소했습니다. 그때까지 찾은 결과입니다.',
    limited: '결과가 많아 일부만 보입니다. 범위를 좁히세요.',
    skipped: (n: number) => `읽지 못한 파일 ${formatNumber(n)}개는 찾지 않았습니다.`,
    scopeMissing: '범위의 디렉터리가 없습니다.',
    scopeIgnored: 'git 이 무시하는 곳입니다. 무시 규칙 없이 찾았습니다.',
    badPattern: (why: string) => `정규식이 잘못됐습니다: ${why}`,
    badMask: (why: string) => `파일 마스크가 잘못됐습니다: ${why}`,
    inFolder: '폴더에서 찾기…',
    preview: '미리보기',
    previewEmpty: '결과를 고르면 여기에 파일이 보입니다.',
    previewLoading: '파일을 읽는 중…',
    previewEdit: '찾은 파일 편집',
    previewReadOnly: '읽기 전용',
    openInEditor: '편집기에서 열기',
    kept: '저장하지 못한 편집을 탭으로 열었습니다',
    keptMessage: (path: string) => `${path}: 저장하지 못한 편집이 있어 편집기 탭에 남겼습니다.`,
  },

  workspaceSearch: {
    quickOpen: '파일 빠른 열기',
    recentFiles: '최근 파일',
    close: '닫기',
    query: '검색어',
    filePlaceholder: '파일 이름 또는 경로',
    searching: '검색 중…',
    limited: ' · 결과 제한에 도달했습니다. 검색 범위를 좁히세요.',
    cancel: '취소',
    results: (n: number) => `${n}개 결과`,
    skipped: (n: number) => ` · 건너뜀 ${n}개`,
    resizeWidth: '창 너비 조절',
    // 여러 파일 바꾸기
    replaceWith: '바꿀 내용',
    replacePlaceholder: '바꿀 내용 (정규식이면 $1 로 묶음)',
    replaceOpen: '바꾸기…',
    replaceTitle: '여러 파일 바꾸기',
    replaceLoading: '바꿀 곳을 찾는 중…',
    replaceNone: '바꿀 곳이 없습니다.',
    replaceTotals: (files: number, matches: number) => `파일 ${files}개 · 일치 ${matches}개`,
    replaceApply: (files: number, matches: number) => `바꾸기 (${files}개 파일, ${matches}개)`,
    replaceFile: (path: string) => `${path} 바꾸기`,
    replaceMatchCount: (n: number) => `일치 ${n}개`,
    replaceMatch: (before: string, after: string) => `${before} → ${after}`,
    replaceBefore: '바꾸기 전',
    replaceAfter: '바꾼 뒤',
    replaceHiddenInLine: (n: number) => `잘려 보이지 않는 일치 ${n}개는 파일 체크를 따릅니다.`,
    replaceHiddenLines: (n: number) => `나머지 ${n}줄은 파일 체크를 따릅니다.`,
    replaceUnreadable: (n: number) =>
      `텍스트로 읽지 못한 파일 ${n}개(1 MiB 초과·바이너리·UTF-8 아님)는 찾지 않았습니다.`,
    replaceTruncated: (n: number) =>
      `파일이 많아 처음 ${n}개만 보입니다. 범위를 좁혀 나머지를 다시 바꾸세요.`,
    replaceExcluded: '바꾸지 않는 파일',
    replaceReasons: {
      draft: '편집기에 저장하지 않은 변경이 있습니다',
      mixedLineEndings: '줄 끝(LF·CRLF)이 섞여 있습니다',
      outsideRepository: 'Git 저장소 밖 파일입니다',
      ignored: 'git 이 무시하는 파일입니다',
      changed: '미리본 뒤 파일이 바뀌었습니다',
      unchanged: '바꿀 일치가 없습니다',
    },
    replaceDone: (files: number, matches: number) =>
      `${files}개 파일에서 ${matches}개를 바꿨습니다.`,
    replaceBackupNote: '원본은 폐기 백업(이유 replace)에 남아 있습니다.',
    replaceSkippedTitle: '건너뛴 파일',
    replaceFailedTitle: '실패한 파일',
    replaceUndo: '되돌리기',
    replaceUndone: (n: number) => `${n}개 파일을 되돌렸습니다.`,
    replaceUndoChanged:
      '바꾼 뒤 또 바뀐 파일은 되돌리지 않았습니다. 폐기 백업에서 복구할 수 있습니다.',
    replaceClose: '닫기',
    replaceWorking: '파일을 쓰는 중…',
  },

  projectEdit: koProjectEdit,
  textContext: {
    undo: '실행 취소',
    redo: '다시 실행',
    cut: '잘라내기',
    copy: '복사',
    paste: '붙여넣기',
    selectAll: '모두 선택',
    error: '텍스트 작업 실패',
    copyFailed: '클립보드에 복사하지 못했습니다.',
    importError: '파일 가져오기 실패',
    recovery: '파일 작업 복구 확인',
  },
  app: {
    title: 'mGit',
  },
  // 로그 행의 상대 날짜 (LG-04). `time` 은 "오전 10:21" 꼴
  date: {
    justNow: '방금 전',
    minutesAgo: (minutes: number) => `${minutes}분 전`,
    today: (time: string) => `오늘 ${time}`,
    yesterday: (time: string) => `어제 ${time}`,
    // 12시간제 시각의 오전·오후 (실행 환경의 Intl 데이터 대신 쓴다 — 환경마다 "오후"/"PM" 이 달랐다)
    am: '오전',
    pm: '오후',
  },
  toolbar: {
    closeThisTab: '이 탭 닫기',
    // 폴더·그룹·저장소 탭에서 연 하위 탭만 닫고 이 탭은 남긴다
    closeChildTabs: '하위 탭만 닫기',
    closeOtherTabs: '이 탭 제외 닫기',
    closeAllTabs: '모두 닫기',
    closeTabsTitle: (n: number) => `${n}개 탭을 닫을까요?`,
    closeTabsMessage:
      '닫을 탭과 저장하지 않은 충돌 편집을 확인하세요. 취소하면 모든 탭을 유지합니다.',
    closeTabsConfirm: '탭 닫기',
    closeTabsBusy: '작업 중인 탭은 유지했습니다.',
    closeTabsChanged: '닫을 대상이나 편집 내용이 변경되어 다시 확인이 필요합니다.',
    closeTabDraft: (repo: string, path: string) => `${repo}: 미저장 충돌 편집 ${path}`,

    // 시작 화면을 여는 툴바 단추의 글자. 툴팁과 OS 폴더 선택 창의 제목은 openRepo 다
    open: '열기',
    openRepo: '폴더 열기',
    opening: '여는 중…',
    // 상단 탭·편집기 탭의 고정과 이동. 편집기의 "미리보기 탭 유지"·홈의 "즐겨찾기"와 다른 것이다
    pinTab: '탭 고정',
    unpinTab: '탭 고정 해제',
    pinnedState: '고정됨',
    moveNewWindow: '새 창으로 이동',
    moveOtherWindow: '다른 창으로 이동',
    mergeAllWindows: '모든 창 합치기',
    moveTabLeft: '왼쪽으로 옮기기',
    moveTabRight: '오른쪽으로 옮기기',
    // 하위 탭 줄의 다른 탭을 모두 닫고 이 탭은 남긴다
    closeSiblingTabs: '다른 하위 탭 닫기',
    // 고정한 탭이 있을 때의 "모두 닫기"
    closeAllUnpinned: '고정한 탭 빼고 모두 닫기',
    childTabsLabel: (name: string) => `${name}의 하위 탭`,
    childCount: (n: number) => `하위 탭 ${n}개`,
    // 하위 탭 줄의 첫 칸 (그 세트를 연 탭). 접근성 이름은 "이름 종류" 다
    rootTab: { folder: '폴더', group: '그룹', repo: '저장소', worktree: '워크트리' },
    rootTabName: (name: string, kind: string) => `${name} ${kind}`,
    tabMoved: (name: string, at: number, total: number) =>
      `${name} 탭을 ${total}개 중 ${at}번째로 옮겼습니다.`,
    tabMoveEdge: '더 옮길 수 없습니다.',
    tabMoveCanceled: '옮기기를 취소했습니다.',
    tabPinned: (name: string) => `${name} 탭을 고정했습니다.`,
    tabUnpinned: (name: string) => `${name} 탭의 고정을 해제했습니다.`,
    pinnedCloseTitle: '고정한 탭은 단축키로 닫지 않습니다.',
    pinnedCloseMessage: "고정을 해제하거나 탭 메뉴에서 '이 탭 닫기'를 고르세요.",
    // 저장소·폴더 탭을 담은 탐색 영역의 접근성 이름
    tabsLabel: '열린 탭',
    // 폴더·저장소 탭에서 연 하위 탭의 소속 (툴팁·화면 읽기 프로그램 설명)
    openedFrom: (name: string) => `${name}에서 연 탭`,
    // 상단 툴바 기능 묶음의 접근성 이름
    groupWorkspace: '작업 공간',
    groupSync: '원격 동기화',
    groupApp: '앱 도구',
    cancel: '취소',
  },
  status: {
    noRepo: '열린 저장소 없음',
    opening: '저장소 여는 중…',
    loading: (n: number) => `커밋 ${formatNumber(n)}개 (불러오는 중…)`,
    loaded: (n: number) => `커밋 ${formatNumber(n)}개`,
    reloading: '그래프 갱신 중…',
    gitVersion: (v: string) => `git ${v}`,
    gitUnavailable: 'Git을 찾을 수 없음',
    // 인앱 업데이트: 새 버전을 설치해 둔 상태의 단추와, 직접 설치해야 하는 상태의 글자
    updateReady: (version: string) => `다시 시작하면 ${version}`,
    updateBlocked: (version: string) => `새 버전 ${version}, 직접 설치 필요`,
    updateBlockedHint:
      '앱이 있는 폴더에 쓸 수 없어 자동으로 설치하지 못했습니다. 새 버전의 dmg 파일을 받아 직접 설치하세요.',
    detached: '분리된 HEAD',
    unborn: (branch: string) => `${branch} (커밋 없음)`,
    // 폴더 탭의 활성 저장소 (WS-07)
    activeRepo: (path: string) => `활성 저장소: ${path}`,
    noActiveRepo: '활성 저장소 없음',
    noChanges: '변경 없음',
    staged: (n: number) => `스테이징됨 ${n}`,
    unstaged: (n: number) => `변경 ${n}`,
    untracked: (n: number) => `미추적 ${n}`,
    conflicted: (n: number) => `충돌 ${n}`,
    ahead: (n: number) => `↑${n}`,
    behind: (n: number) => `↓${n}`,
    stashes: (n: number) => `스태시 ${n}`,
    op: {
      merge: '병합 중',
      rebase: (step: number, total: number) => `리베이스 중 ${step}/${total}`,
      cherryPick: '체리픽 중',
      revert: '리버트 중',
      bisect: '이진 탐색 중',
      am: '패치 적용 중',
    },
  },
  operation: {
    running: (label: string) => `${label} 실행 중…`,
    percent: (p: number) => `${p}%`,
    finished: (label: string) => `${label} 완료`,
    failed: (label: string) => `${label} 실패`,
    cancelled: (label: string) => `${label} 취소됨`,
    lockLeft: 'index.lock 파일이 남아 있습니다. 터미널에서 지우거나 잠시 뒤 다시 시도하세요.',
  },
  log: {
    title: '명령 로그',
    empty: '아직 실행한 git 명령이 없습니다.',
    copy: '복사',
    copied: '복사됨',
    write: '쓰기',
    read: '읽기',
    cancelled: '취소됨',
    exit: (code: number | null) => (code === null ? '종료 코드 없음' : `종료 ${code}`),
    elapsed: (ms: number) => `${ms}ms`,
    // 폴더 탭의 콘솔 (W19 ②, WS-12): 폴더의 저장소에서 돈 쓰기·네트워크 명령만 쌓인다
    folderEmpty:
      '이 폴더의 저장소에서 실행한 쓰기·네트워크 명령(원격 정보 가져오기·원격 변경 가져오기·푸시·커밋·스테이징 등)이 여기에 쌓입니다. 상태를 읽는 명령은 보이지 않습니다.',
    repoEmpty: (repo: string) => `${repo} 저장소의 기록이 없습니다.`,
    narrowed: (repo: string) => `${repo} 저장소의 기록만 보는 중`,
    showAll: '전체 보기',
    narrowTip: (repo: string) => `${repo} 저장소의 기록만 보기`,
    widenTip: (repo: string) => `${repo} 저장소만 보는 중 — 누르면 전체 보기`,
    cwdTip: (cwd: string) => `작업 디렉터리: ${cwd}`,
    unseenFailures: (n: number) => `콘솔을 보지 않는 동안 실패한 명령 ${n}개`,
  },
  // 아래 도구 창 슬롯 (WS-02·03)
  dock: {
    moreCommands: '더보기',
    expandEditor: '편집기 넓게 보기',
    restoreLog: '로그 복원',
    requests: {
      targets: (n: number) => `조회 대상 ${n}개`,
      limit: '원격 프로젝트별 최근 갱신된 열린 요청 최대 50개',
      refresh: '새로고침',
      loading: '조회 중…',
      changed: (n: number) =>
        `이전 대상 ${n}개 기준입니다. 현재 선택으로 조회하려면 새로고침하세요.`,
      summary: (n: number, disconnected: number, unsupported: number, failed: number) =>
        `열린 요청 ${n}개 · 계정 미연결 ${disconnected}개 · 호스팅 없음 ${unsupported}개 · 조회 실패 ${failed}개`,
      details: '조회하지 못한 저장소',
      disconnected: '계정 미연결',
      unsupported: '호스팅 프로젝트 없음',
      repo: '저장소',
      number: '번호',
      title: '제목',
      author: '작성자',
      review: '리뷰',
      checks: 'CI',
    },
    label: '아래 도구 창',
    git: 'Git',
    tabs: {
      log: '로그',
      // 폴더 탭에만 있는 탭: 일괄 작업·자동 fetch 결과를 시각과 함께 쌓는다
      history: '작업 기록',
      requests: 'PR/MR',
      console: '콘솔',
    },
    maximize: '도구 창 최대화',
    restore: '도구 창 크기 복원',
    hide: '도구 창 숨기기',
    resize: '도구 창 높이 조절',
  },
  // 워크스페이스 틀: 왼쪽 띠·왼쪽 도구 창·편집기 공간 (WS-01·05, ED-01·07)
  workspace: {
    closeRightTabs: '오른쪽 탭 닫기',
    revealInProject: '프로젝트 트리에서 표시',
    stripe: '도구 창',
    resizeLeft: '왼쪽 도구 창 폭 조절',
    editorTabs: '편집기 탭',
    overview: '개요',
    closeTab: (title: string) => `${title} 닫기`,
    pinHint: '더블클릭하면 탭을 유지합니다.',
    // diff·충돌처럼 세션에서 고른 파일을 비추는 탭은 고정하지 못하는 까닭
    pinUnavailable: '고른 파일에 따라 내용이 바뀌는 탭은 고정할 수 없습니다.',
    // 같은 탭을 옮기지 못하는 까닭
    moveUnavailable: '고른 파일에 따라 내용이 바뀌는 탭은 옮길 수 없습니다.',
    // 편집기 분할 (R3): 탭 우클릭 메뉴의 분할·옮기기, 두 그룹의 이름, 경계 폭 조절, 파일이 아닌 탭의 까닭
    split: {
      right: '오른쪽으로 분할',
      moveRight: '오른쪽 그룹으로 옮기기',
      moveLeft: '왼쪽 그룹으로 옮기기',
      unsplit: '분할 해제',
      mainGroup: '왼쪽 편집기',
      sideGroup: '오른쪽 편집기',
      resize: '편집기 분할 폭 조절',
      fileOnly: '파일 탭만 분할할 수 있습니다.',
      notSplit: '편집기가 분할되어 있지 않습니다.',
    },
    // 커밋 파일 diff 탭 (ED-02): 제목은 파일 이름과 해시, 툴팁은 어느 저장소의 어느 경로인지
    commitDiffTitle: (name: string, hash: string) => `${name} @${hash}`,
    commitDiffTip: (repo: string, path: string, hash: string) => `${repo}: ${path} @${hash}`,
    // 작업 트리 diff 탭 (ED-05): 툴팁은 어느 저장소의 어느 경로·어느 쪽(staged/작업 트리)인지
    worktreeDiffTip: (repo: string, path: string, area: string) => `${repo}: ${path} (${area})`,
    // 충돌 병합 편집기 탭 (ED-06): 저장하지 않은 편집(초안)이 있으면 제목 끝에 표시한다
    conflictTitle: (name: string, draft: boolean) => (draft ? `${name} *` : name),
    conflictTip: (repo: string, path: string, draft: boolean) =>
      `${repo}: ${path} — 충돌 해결${draft ? ' (저장하지 않은 편집 있음)' : ''}`,
    // 저장소 탭에서 충돌 파일을 읽는 동안의 탭 (W21 — 아직 경로를 모른다)
    conflictOpening: '충돌 여는 중…',
    conflictOpeningTip: (repo: string) => `${repo}: 충돌 파일을 불러오는 중`,
    // 저장소 탭 Git 도구 창의 로그 탭 (W21): 왼쪽 칸은 브랜치 트리(W22)다
    repoLog: {
      sideTooNarrow: '도구 창이 좁아 브랜치·태그 목록을 접었습니다.',
      resizeSide: '브랜치·태그 목록 폭 조절',
      resizeDetail: '상세 폭 조절',
      // 상세 칸의 빈 상태 (CD-09): 고른 commit 이 없을 때 작업 트리 변경 요약과 Commit 도구 창 진입
      pickCommit: '로그에서 커밋을 선택하면 상세가 표시됩니다.',
      changes: '작업 트리 변경',
      openCommitTool: '커밋 도구 창 열기',
    },
    // 작업 트리 diff 탭의 보기 전환 (일부만 stage 된 파일)
    diffArea: '변경 비교 영역',
    empty: {
      title: '열린 문서가 없습니다.',
      openOverview: '개요 열기',
    },
  },
  // 브랜치 트리와 세로 툴바 (BT-01~07·12). 폴더 탭과 저장소 탭이 함께 쓴다
  branches: {
    deletion: {
      title: (name: string) => `${name} 원격 브랜치를 삭제할까요?`,
      scope: (n: number) =>
        `현재 로그 필터와 관계없이 이 브랜치가 있는 저장소 ${n}개에 적용합니다.`,
      together: '이 원격을 추적하는 로컬 브랜치도 함께 삭제',
      localCandidates: (n: number) => `삭제 가능한 로컬 브랜치 ${n}개`,
      noLocals: '함께 삭제할 수 있는 로컬 브랜치가 없습니다.',
      excluded: '제외됨 (폴더 설정)',
      checkedOut: (path: string) => `보존: 사용 중 (${path})`,
      remoteTarget: (repo: string, branch: string) => `${repo} · 원격 ${branch}`,
      localTarget: (repo: string, branch: string) => `${repo} · 로컬 ${branch}`,
      forceTitle: '남은 로컬 브랜치를 강제로 삭제할까요?',
      forceMessage:
        '아래 저장소의 원격 브랜치는 이미 삭제되었거나 없음을 확인했습니다. 병합되지 않은 로컬 브랜치만 강제로 삭제합니다. 취소하면 로컬을 보존합니다.',
      forceConfirm: '로컬 강제 삭제',
      none: '삭제할 수 있는 대상 저장소가 없습니다.',
      resultTitle: '원격 브랜치 삭제 결과',
      remoteResult: (status: string) => `원격: ${status}`,
      localResult: (name: string, status: string) => `로컬 ${name}: ${status}`,
      status: {
        deleted: '삭제 완료',
        alreadyAbsent: '이미 없음',
        failed: '실패',
        unknown: '결과 확인 필요',
        notRun: '실행 안 함',
        notMerged: '보존 (미병합)',
        checkedOut: '보존 (사용 중)',
        stale: '보존 (내용 변경)',
      },
    },
    tree: '브랜치 트리',
    search: '브랜치 검색',
    head: 'HEAD (현재 브랜치)',
    local: '로컬',
    remote: '원격',
    empty: '브랜치가 없습니다.',
    noMatch: '일치하는 브랜치가 없습니다.',
    current: '현재 브랜치',
    currentPartial: '일부 저장소에서만 현재 브랜치',
    // 저장소 탭 Worktrees 그룹 (W22): 이 탭이 연 워크트리
    currentWorktree: '이 탭의 워크트리',
    // 폴더: 어느 저장소에서 현재 브랜치인지 (BT-08 툴팁)
    currentIn: (repos: string) => `현재 브랜치: ${repos}`,
    // 업스트림과의 차이 (BT-08): 받을 것 ⇣, 보낼 것 ⇡
    incoming: (n: number) => `⇣${n}`,
    outgoing: (n: number) => `⇡${n}`,
    // 툴팁의 저장소별 수치 한 줄
    trackOf: (repo: string, track: string) => `${repo}: ${track}`,
    // HEAD 행으로 건 로그 범위의 툴팁: 저장소마다의 HEAD
    headOf: (repo: string, head: string) => `${repo}: ${head}`,
    detachedAt: (hash: string) => `분리된 HEAD (${hash})`,
    favorite: '즐겨찾기',
    addFavorite: '즐겨찾기 추가',
    removeFavorite: '즐겨찾기 해제',
    toolbar: {
      label: '브랜치 도구',
      togglePanel: '브랜치 목록 보기/숨기기',
      newBranch: '새 브랜치…',
      favorite: '선택한 브랜치 즐겨찾기 추가/해제',
      expandAll: '모두 펼치기',
      collapseAll: '모두 접기',
      // 선택한 로컬 branch 를 업스트림으로 fast-forward (BR-09, IntelliJ 의 Update Selected). 꺼졌을 때의 툴팁
      update: '선택한 브랜치 업데이트',
      updateNone: '업스트림이 있는 로컬 브랜치를 하나 선택하세요.',
    },
    menu: {
      checkout: '브랜치 전환…',
      // branch 업데이트 (BR-09): 저장소 탭은 이름만, 폴더 탭은 대상 저장소 수(업스트림이 있는 저장소)와 함께
      update: '업데이트',
      updateIn: (n: number) => `업데이트 (${n}개 저장소)`,
      updateNone: '업데이트 (업스트림이 있는 저장소 없음)',
      newBranchHere: '여기서 새 브랜치…',
      showOnly: '이 브랜치만 보기',
    },
    // branch 업데이트 결과 (BR-09): 저장소 탭 알림과 폴더 일괄 결과 칸
    update: {
      moved: (branch: string, n: number) => `${branch} ← 커밋 ${n}개`,
      upToDate: '이미 최신',
      upToDateOf: (branch: string) => `${branch}: 이미 최신`,
      ahead: (branch: string, n: number) => `${branch}: 로컬이 앞섬 (⇡${n}), 받을 것 없음`,
      diverged: (branch: string, ahead: number, behind: number) =>
        `${branch}: 갈라져 갱신하지 않음 (⇡${ahead} ⇣${behind})`,
    },
  },
  // 로그 필터 바 (LG-06, W17): 텍스트·해시 입력 + 저장소·branch·작성자·날짜 드롭다운. 폴더·저장소 탭 공용
  filterBar: {
    label: '로그 필터',
    textLabel: '커밋 메시지·해시로 거르기',
    textPlaceholder: '텍스트 또는 해시 (Enter)',
    regex: '정규식',
    regexTitle:
      '정규식 (POSIX 확장 정규식 ERE). . * + ? ( ) [ ] { } | ^ $는 특수 문자이며 \\d 같은 약어는 지원하지 않습니다. 끄면 입력한 문자열 그대로 검색합니다.',
    matchCase: '대소문자 구분',
    clearText: '검색어 지우기',
    // 입력 중인 값이 적용된 값과 다를 때의 표시
    pending: '적용 전',
    pendingTitle: (applied: string) =>
      applied === ''
        ? 'Enter로 적용합니다.'
        : `Enter로 적용합니다 (지금 적용된 검색어: ${applied})`,
    // 검색어가 해시 접두로 보일 때 (7~64자 hex)
    hashTitle: (hex: string) => `메시지와 함께 해시가 ${hex}로 시작하는 커밋도 찾습니다.`,
    repo: '저장소',
    branch: '브랜치',
    author: '작성자',
    date: '날짜',
    // 단추의 요약: `작성자: 서하린 +1`
    summary: (name: string, value: string) => `${name}: ${value}`,
    more: (first: string, more: number) => `${first} +${more}`,
    clearCondition: (label: string) => `필터 해제: ${label}`,
    clearAll: '모두 지우기',
    search: (name: string) => `${name} 검색`,
    noOptions: '항목이 없습니다.',
    noMatch: '일치하는 항목이 없습니다.',
    // 저장소 범위: 계약상 "아무것도 안 보기"는 없다 (빈 목록 = 전부)
    repoNone: '모두 해제하면 모든 저장소를 봅니다',
    repoFailed: (why: string) => `요약을 읽지 못함: ${why}`,
    local: '로컬',
    remote: '원격',
    current: '현재',
    authorsLoading: '작성자 후보를 불러오는 중…',
    authorsFailed: (msg: string) => `작성자 후보를 읽지 못했습니다: ${msg}`,
    authorsTimedOut: '시간 안에 끝나지 않은 저장소가 있어 후보가 일부만 표시됩니다.',
    authorsTruncated: (shown: number, total: number) =>
      `커밋이 많은 순으로 ${shown}명만 표시됩니다 (전체 ${total}명)`,
    authorMissing: '지금 범위의 후보에 없음',
    commits: (n: number) => `커밋 ${n}개`,
    retry: '다시 시도',
    dates: {
      today: '오늘',
      last7: '최근 7일',
      last30: '최근 30일',
      custom: '직접 고르기',
      from: '시작',
      to: '끝',
      apply: '적용',
      // 한쪽만 고른 범위
      since: (d: string) => `${d} 이후`,
      until: (d: string) => `${d} 이전`,
      range: (a: string, b: string) => `${a} ~ ${b}`,
      // 범위 끝의 날짜 표기: 올해면 `10. 28.`, 아니면 `2025. 10. 28.`
      day: (month: number, day: number) => `${month}. ${day}.`,
      dayWithYear: (year: number, month: number, day: number) => `${year}. ${month}. ${day}.`,
      note: '커밋 시각 기준, 양 끝 날짜 포함',
    },
    // 결과 없음 상태의 조건 요약
    textCondition: (pattern: string, regex: boolean) =>
      regex ? `정규식 "${pattern}"` : `텍스트 "${pattern}"`,
    viewOptions: '보기 옵션',
    refresh: '다시 읽기',
    // 텍스트·작성자 필터나 병합 커밋 제외가 걸리면 코어가 그래프 선 없는 목록으로 준다 (결정 14)
    listMode: '목록',
    listModeTitle:
      '텍스트·작성자 필터나 병합 커밋 제외가 걸려 있어 그래프 선 없이 일치하는 커밋만 시간순으로 표시됩니다.',
    // 저장소 탭 (W26): 경로 범위 드롭다운 — 옛 그래프 필터 바의 경로 입력과 같은 규칙 (입력란 글자는 S.graph.filter)
    path: '경로',
    pathNote:
      '저장소 루트를 기준으로 한 경로입니다. 여러 경로는 쉼표로 구분하고 Enter로 적용하세요.',
    pathModule: (path: string) => `${path} (모듈 범위)`,
    // branch 드롭다운 (저장소 탭): 목록에 없는 이름(태그·해시 등)의 묶음, 이름을 직접 적는 대화상자를 여는 단추
    otherRefs: '목록에 없는 참조',
    customRefs: '참조 이름 입력…',
    // HEAD 항목의 툴팁 (저장소 탭): checkout 을 따라 바뀐다
    headTitle: (now: string) => `체크아웃을 따라 바뀝니다 · 지금: ${now}`,
    // 찾기 줄(걸러진 커밋 안의 하이라이트 찾기)을 여닫는 도구 단추 (저장소 탭)
    find: '찾기',
    findTitle: (key: string | null) => (key ? `찾기 (${key})` : '찾기'),
    // 쓰기 작업이 도는 동안 질의를 바꾸는 조작이 꺼진 까닭
    locked: '작업이 끝나면 바꿀 수 있습니다.',
    // 보기 옵션이 기본값이 아닐 때 단추의 이름·툴팁
    viewOptionsChanged: (parts: string) => `보기 옵션 — ${parts}`,
    // 첫 로드 중 상태 글자의 툴팁
    loadedSoFar: (n: number) => `지금까지 ${n}개`,
    // 보기 옵션 메뉴 끝: 옛 그래프 필터 바의 "초기화"(질의 전부를 기본값으로)
    resetAll: '필터·옵션 초기화',
  },
  // Project 도구 창 (PT-02)
  project: {
    title: '프로젝트',
    tree: '프로젝트 트리',
    openAsTab: '저장소 탭으로 열기',
    ahead: (n: number) => `${n}↑`,
    behind: (n: number) => `${n}↓`,
    changed: (n: number) => `변경 ${n}`,
    rebasing: '리베이스 중',
    summaryFailed: (message: string) => `요약을 읽지 못했습니다: ${message}`,
    // 머리줄의 "열린 파일을 트리에서 찾기" (IntelliJ 의 ◎)
    locate: '열린 파일을 트리에서 찾기',
    // 디렉터리 아래 상태 줄 (PT-09)
    loading: '불러오는 중…',
    empty: '비어 있음',
    missing: '폴더가 없습니다 (지워졌거나 옮겨졌습니다)',
    denied: '권한이 없어 읽지 못했습니다.',
    failed: (message: string) => `읽지 못했습니다: ${message}`,
    retry: '다시 시도',
    // 잘린 디렉터리의 마지막 줄 (PT-03)
    more: (n: number) => `… ${formatNumber(n)}개 더 보기`,
    moreLoading: '더 불러오는 중…',
    moreCapped: (max: number, total: number) =>
      `한 폴더에서 ${formatNumber(max)}개까지만 볼 수 있습니다 (전체 ${formatNumber(total)}개)`,
    nonUtf8Names: (n: number) =>
      `이름을 읽을 수 없는 항목 ${formatNumber(n)}개 (UTF-8이 아닌 이름)`,
    // 펼치거나 열 수 없는 항목의 툴팁
    symlink: '심볼릭 링크: 대상을 따라가지 않아 펼치거나 열 수 없습니다.',
    special: '특수 파일(FIFO·소켓·장치): 열 수 없습니다.',
    unopenable: '이름이 너무 길어 열 수 없습니다.',
    // 머리줄의 폴더 설정 (대화상자를 연다)
    settings: '폴더 설정…',
    // 트리 위 거르기 줄 (R1): 이름 필터 칸과 "변경된 파일만" 단추, 그 아래 안내 한 줄
    filter: {
      label: '이름으로 거르기',
      placeholder: '이름으로 거르기',
      hint: '이름 일부를 적으면 맞는 파일·폴더와 그 상위 폴더만 보입니다. .gitignore 로 무시된 파일은 펼쳐 둔 폴더에서만 찾습니다.',
      changedOnly: '변경된 파일만 보기',
      loading: '전체 파일 목록을 읽는 중… 펼쳐 둔 폴더에서 먼저 찾았습니다.',
      noMatch: '이름이 맞는 항목이 없습니다.',
      noChanges: '변경된 파일이 없습니다.',
      limited: (n: number) =>
        `맞는 항목이 많아 ${formatNumber(n)}개까지만 보입니다. 이름을 더 적어 주세요.`,
      partial: '전체 파일 목록을 다 읽지 못해 일부만 찾았습니다.',
    },
    // 저장소 탭 트리의 모듈·서브모듈·하위 저장소 (W25, PT-13): 머리의 메뉴 단추와 묶음 이름, 행 아이콘의 뜻, 범위 띠
    structure: {
      menu: '모듈·서브모듈·하위 저장소',
      // 메뉴 단추의 툴팁 둘째 줄: 있는 것만 개수와 함께
      counts: (parts: readonly string[]) => parts.join(' · '),
      modules: (n: number) => `모듈 ${n}`,
      submodules: (n: number) => `서브모듈 ${n}`,
      nested: (n: number) => `하위 저장소 ${n}`,
      // 메뉴의 모듈 항목: 이름 + 그 안의 변경 수 (0 이면 이름만)
      moduleOption: (name: string, changes: number) =>
        changes > 0 ? `${name} · 변경 ${changes}` : name,
      // 메뉴의 서브모듈 항목: 경로 + 상태 문구 (깨끗하면 경로만)
      submoduleOption: (path: string, status: string) => (status ? `${path} · ${status}` : path),
      // 행 아이콘의 뜻 (보조 기술이 읽는다)
      moduleIcon: '모듈',
      nestedIcon: '하위 저장소',
      // 모듈이면서 저장소인 디렉터리의 툴팁 줄
      moduleLine: (name: string, kind: string) => `모듈 ${name} · ${kind}`,
      // 트리 위 띠: 지금 걸린 모듈 범위 (그래프가 이 경로로 좁혀져 있다)
      scope: (name: string) => `범위: ${name}`,
      scopeTitle: (path: string) => `로그 그래프를 이 경로로 좁혔습니다: ${path}`,
    },
    // 파일 상태 (PT-06, LF-05): 행 끝 상태 문자의 툴팁
    fileStatus: {
      modified: '수정됨',
      added: '추가됨 (스테이징된 새 파일)',
      copied: '복사됨 (스테이징됨)',
      renamed: '이름 바뀜',
      renamedFrom: (from: string) => `이름 바뀜 (원래 ${from})`,
      typeChanged: '종류 바뀜',
      untracked: '미추적 (Git에서 추적하지 않는 파일)',
      conflict: '충돌: 해결해야 합니다.',
      inside: '안에 변경된 파일이 있습니다.',
      // 프로젝트 트리에는 행이 없고 Commit 도구 창의 변경 트리에만 보인다 (W14)
      deleted: '삭제됨',
    },
    // 우클릭 메뉴 (PT-07). 쓰기 동작은 대상 저장소의 이름이나 수를 붙인다
    menu: {
      repos: (n: number) => `저장소 ${n}개`,
      fetchAll: (n: number) => `전체 원격 정보 가져오기 (${n}개)`,
      push: '푸시…',
      open: '열기',
      openPinned: '새 탭으로 열기',
      copyPath: '경로 복사',
      copyRelative: '상대 경로 복사',
      // 여러 항목에 거는 동작: 수를 붙인다
      many: (label: string, n: number) => `${label} (${n}개)`,
      // 파일 동작의 변경 되돌리기 (HEAD 기준 Rollback): 트리와 Commit 도구 창이 함께 쓴다. 화면 문구는 `rollback` 섹션
      rollback: '변경 되돌리기…',
    },
  },
  // 파일 보기 탭 (ED-04): 읽기 전용 텍스트와 읽을 수 없는 상태의 문구
  markdown: {
    diagram: 'Mermaid 다이어그램',
    renderingDiagram: '다이어그램을 그리는 중…',
    diagramSource: 'Mermaid 원문 보기',
    // 다이어그램을 큰 화면(대화상자)으로 여는 단추와 그 화면의 조작
    openDiagram: '크게 보기',
    viewerZoom: '다이어그램 배율',
    viewerActual: '원래 크기(100%)로 보기',
    viewerFit: '화면 맞춤',
    viewerClose: '닫기',
    viewerStatus: (percent: number) => `배율 ${percent}%`,
    edit: '편집',
    preview: '미리보기',
    split: '분할',
    folderMode: '마크다운 보기 방식',
    inheritMode: (mode: string) => `상위 폴더 따르기 (${mode})`,
    resetModes: (count: number) => `하위 폴더 설정 초기화 (${count}개)`,
    confirmResetModes: (count: number) =>
      `아래 경로의 하위 폴더에 지정한 마크다운 보기 설정 ${count}개를 지우고 이 폴더의 보기 방식을 따르도록 할까요?`,
    viewMode: '보기 방식',
    resize: '분할 크기 조절',
    tooLarge: '5,000줄 또는 128Ki 문자를 초과하여 자동 미리보기를 생략했습니다.',
    loading: '불러오는 중…',
    image: '이미지',
    imageFailed: '이미지를 불러오지 못했습니다.',
    imagePath: '루트 밖이거나 지원하지 않는 이미지 경로입니다.',
    localLink: '루트 밖이거나 지원하지 않는 링크입니다.',
    // 분할 보기의 편집기 우클릭 메뉴: 미리보기를 커서 줄로 한 번 스크롤한다
    syncPreview: '미리보기를 현재 줄로 동기화',
    // 미리보기 우클릭 메뉴: 편집기를 누른 자리의 원문 줄로 옮긴다 (미리보기 전용 보기에서는 분할로 바꾼다)
    revealSource: '편집기에서 이 줄로 이동',
    // 미리보기 안에서 글자를 찾는 줄(⌘F)과, 미리보기 전용 보기에서 그 줄을 여는 도구 모음 단추
    find: '찾기',
    findBar: '미리보기에서 찾기',
    imageErrors: {
      missing: '파일이 없습니다.',
      denied: '읽기 권한이 없습니다.',
      unsupported: '지원하지 않는 이미지 형식입니다.',
      tooLarge: '이미지가 5MiB를 초과했습니다.',
    },
  },
  fileEditor: {
    zoomIn: '확대',
    zoomOut: '축소',
    zoomReset: '100%로 초기화',
    zoom: '본문 배율',
    // 편집기 헤더의 보기 도구 막대 (줄바꿈·Markdown 과 SVG 의 보기 모드)
    viewTools: '보기',
    format: '파일 포맷',
    formatting: '포맷 중…',
    formatFailed: '파일 포맷에 실패했습니다.',
    formatTimeout: '포맷 시간이 초과되었습니다.',
    formatStale: '포맷 중 내용이 변경되었습니다. 다시 실행하세요.',
    printWidth: '포맷터 목표 줄 길이 (40–1000)',
    formatOnSave: '명시적 저장 시 포맷 (자동 저장 제외)',
    currentBlame: '현재 줄 수정 이력',
    allBlame: '전체 줄 수정 이력',
    changeMarkers: '편집기 변경 표시',
    autoCloseBrackets: '괄호·따옴표 자동 닫기',
    scrollPastEnd: '마지막 줄 아래로 스크롤',
    multiRowTabs: '편집기 탭 여러 줄',
    // 위 줄의 들여쓰기 표시 (파일 내용으로 추정, 탭이 필요한 Makefile 등은 늘 탭)
    indentTabs: '탭',
    indentSpaces: (n: number) => `공백 ${formatNumber(n)}칸`,
    // 접기 여백·접힌 자리 표시의 툴팁과 화면 읽기 프로그램 알림 (CodeMirror 문구)
    foldLine: '접기',
    unfoldLine: '펼치기',
    foldedCode: '접힌 코드',
    foldedLines: '접은 줄',
    unfoldedLines: '펼친 줄',
    foldRangeTo: '~',
    // 편집기 찾기·바꾸기 패널(⌘F)과 줄로 이동 패널(⌘⌥G)의 글자·화면 읽기 프로그램 알림 (CodeMirror 문구, `$` 는 수·줄 번호)
    findPanel: {
      find: '찾기',
      replace: '바꿀 내용',
      next: '다음',
      previous: '이전',
      all: '모두 선택',
      matchCase: '대소문자 구분',
      regexp: '정규식',
      byWord: '단어 단위',
      replaceOne: '바꾸기',
      replaceAll: '모두 바꾸기',
      close: '닫기',
      currentMatch: '현재 일치 항목',
      onLine: '줄',
      replacedMatches: '$개를 바꿨습니다',
      replacedOnLine: '$번째 줄의 일치 항목을 바꿨습니다',
      goToLine: '이동할 줄',
      go: '이동',
    },
    localChange: '로컬 변경',
    uncommitted: '아직 커밋되지 않음',
    editorDefaults: '전역 설정 따르기',
    previousContent: 'HEAD의 이전 내용',

    content: '파일 내용 편집',
    title: '현재 파일 편집',
    saved: '저장됨',
    pending: '저장 대기',
    saving: '저장 중',
    error: '저장 실패',
    conflict: '외부 변경 감지',
    autoSave: '자동 저장',
    save: '저장',
    findReplace: '찾기·바꾸기',
    wrap: '줄바꿈',
    noHighlight: '구문 강조 생략',
    history: '이력',
    retrySave: '다시 저장',
    reload: '디스크 내용 다시 읽기',
    overwrite: '내 내용으로 덮어쓰기',
    overwriteConfirm: '디스크의 현재 내용을 편집 중인 초안으로 덮어씁니다.',
    reloadConfirm: '미저장 초안을 버리고 디스크의 현재 내용을 다시 읽습니다.',
    overwriteAction: '덮어쓰기',
    reloadAction: '초안 버리고 다시 읽기',
    externalChanged: '디스크의 파일이 변경되었습니다. 초안을 보존하고 자동 저장을 중단했습니다.',
    unreadable: '현재 파일을 읽을 수 없습니다. 삭제 또는 파일 형식 변경 여부를 확인하세요.',
    reloadUnreadable: '현재 파일을 편집 가능한 텍스트로 읽을 수 없습니다.',
    overwriteUnreadable: '현재 파일을 읽을 수 없어 덮어쓸 수 없습니다.',
    editedSinceConfirm: '확인 이후 새 입력이 있어 초안을 유지했습니다. 다시 확인하세요.',
    // 줄 끝이 섞인 파일 (LF·CRLF·단독 CR): 읽기 전용으로 보이고, 확인 뒤 한 형식으로 통일해 저장하면 편집할 수 있다
    lineEndingCounts: (lf: number, crlf: number, cr: number) =>
      [
        `LF ${formatNumber(lf)}줄`,
        `CRLF ${formatNumber(crlf)}줄`,
        ...(cr > 0 ? [`단독 CR ${formatNumber(cr)}개`] : []),
      ].join(' · '),
    mixedReadOnly: (counts: string) =>
      `이 파일은 줄 끝이 섞여 있어(${counts}) 편집할 수 없습니다. 읽기 전용으로 보입니다.`,
    normalizeLf: 'LF로 통일해 편집',
    normalizeCrlf: 'CRLF로 통일해 편집',
    normalizeTitle: (target: string) => `줄 끝을 ${target}로 통일`,
    normalizeMessage: (target: string, counts: string, changed: number, cr: number) =>
      `지금 줄 끝은 ${counts}입니다. 파일 전체의 줄 끝을 ${target}로 바꿔 저장한 뒤 편집합니다. 줄 끝이 바뀌는 ${formatNumber(changed)}줄이 diff에 변경으로 잡히고, 많으면 파일 전체가 바뀐 것처럼 보입니다.${cr > 0 ? ' 단독 CR도 줄 끝으로 보고 바꿉니다.' : ''}`,
    normalizeAction: (target: string) => `${target}로 통일`,
    normalizeConflict:
      '파일이 그사이 바뀌어 통일하지 않았습니다. 다시 읽었으니 확인한 뒤 다시 시도하세요.',
    normalizeFailed: (message: string) => `줄 끝을 통일하지 못했습니다: ${message}`,
    // 인코딩 (R2): 머리줄의 인코딩 단추와 그 메뉴, 다시 쓸 수 없는 파일·읽지 못한 파일의 안내
    encoding: (name: string) => `인코딩: ${name}`,
    encodingTitle: '인코딩입니다. 누르면 다른 인코딩으로 다시 열 수 있습니다.',
    encodingGuessed: (name: string) =>
      `UTF-8로 읽을 수 없어 ${name} 인코딩으로 추정했습니다. 글자가 깨져 보이면 다른 인코딩을 고르세요.`,
    encodingGuessedTag: '추정',
    encodingPick: '인코딩 골라 열기…',
    encodingReopen: '다른 인코딩으로 다시 열기',
    encodingAuto: '자동으로 알아내기',
    encodingLocked:
      '저장하지 않은 편집이 있어 인코딩을 바꿀 수 없습니다. 저장하거나 되돌린 뒤 바꾸세요.',
    lossyMalformed: (name: string) =>
      `${name} 인코딩으로 읽을 수 없는 바이트가 있어 �로 보입니다. 편집하면 원래 바이트를 잃으므로 읽기 전용입니다.`,
    lossyIrreversible: (name: string) =>
      `${name} 인코딩으로 다시 저장하면 원래와 다른 바이트가 되는 글자가 있어 읽기 전용입니다.`,
    notUtf8Hint:
      'UTF-8·EUC-KR·Shift_JIS 어느 것으로도 읽을 수 없습니다. 머리줄의 인코딩 단추로 다른 인코딩을 고르거나 다른 앱에서 확인하세요.',
    closeTitle: '미저장 변경이 있습니다.',
    closeMessage: '저장하지 못한 파일이 있습니다. 다시 저장하거나 변경을 폐기한 뒤 닫으세요.',
    discardChanges: '미저장 변경 폐기',
  },
  fileView: {
    editCurrent: '현재 파일 편집',
    content: '파일 내용',
    loading: '불러오는 중…',
    emptyFile: '빈 파일입니다.',
    binary: (size: string) => `바이너리 파일이라 내용을 보이지 않습니다 (${size})`,
    notUtf8: (size: string) => `UTF-8이 아닌 텍스트라 보이지 않습니다 (${size})`,
    tooLarge: (size: string, limit: string) =>
      `파일이 너무 커서 보이지 않습니다: ${size} (상한 ${limit})`,
    unsupported: {
      symlink: '심볼릭 링크는 열지 않습니다 (대상을 따라가지 않습니다)',
      other: 'FIFO·소켓·장치 같은 특수 파일은 열 수 없습니다.',
      dir: '폴더는 파일 보기로 열 수 없습니다.',
      file: '열 수 없는 파일입니다.',
    },
    missing: '파일이 없습니다 (지워졌거나 옮겨졌습니다)',
    denied: '권한이 없어 파일을 읽지 못했습니다.',
    // 위 안내 위의 띠: 외부 편집기·Finder 단추 앞 글
    openOutside: '다른 앱에서 확인하세요.',
    failed: (message: string) => `파일을 읽지 못했습니다: ${message}`,
    retry: '다시 시도',
    bom: 'UTF-8 BOM',
    noHighlight: '큰 파일이라 구문 강조를 하지 않습니다.',
    // 저장소 안 파일의 진입 버튼 (ED-04, W13)
    history: '이력',
    blame: '줄별 수정 이력',
    historyTip: (repo: string, path: string) => `${repo}: ${path}의 커밋 이력`,
    blameTip: (repo: string, path: string) => `${repo}: ${path}의 줄별 마지막 커밋 (작업 트리)`,
  },
  // 폴더 탭이 쓰는 저장소 세션 (W13)
  imageView: {
    content: '이미지',
    zoom: '이미지 배율',
    toggleFit: '화면 맞춤과 100% 전환',
    undrawable: '이 형식은 그릴 수 없습니다.',
    undrawableSvg: 'SVG 를 그릴 수 없습니다. 소스를 확인하세요.',
  },
  repoSession: {
    opening: (repo: string) => `${repo} 세션 여는 중…`,
    openFailed: (repo: string) => `${repo}: 저장소 세션을 열지 못했습니다.`,
    limitBusy: (limit: number) =>
      `저장소 세션 ${limit}개가 모두 쓰이는 중이라 더 열 수 없습니다. 열린 대화상자나 진행 중인 작업을 끝낸 뒤 다시 시도하세요.`,
    busyElsewhere: (repo: string) =>
      `${repo}의 대화상자·작업이 끝난 뒤에 다른 저장소의 기능을 쓸 수 있습니다.`,
    // 폴더 탭의 작업 트리 diff 탭이 저장소 세션의 오류를 그 자리에서 보인다 (W14)
    diffError: (repo: string, message: string) => `${repo}: ${message}`,
    // 폴더 탭에 보이는 힌트 대화상자 (W15): 제목 앞에 어느 저장소의 것인지
    hintTitle: (repo: string, title: string) => `${repo}: ${title}`,
  },
  // 작업 진행 띠 (WS-10, W15): 진행 중인 merge·rebase 등이 있는 저장소. 버튼 글자는 저장소 탭 배너(`op`)와 같다
  opBand: {
    label: '진행 중인 작업',
    more: (n: number) => `진행 중인 저장소 ${n}개 — 스크롤해서 모두 볼 수 있습니다.`,
    resolve: '충돌 해결',
    resolveOne: '충돌 파일을 병합 편집기 탭으로 엽니다',
    viewConflicts: (n: number) => `충돌 파일 ${n}개 보기`,
    nextFile: '다음 충돌 파일',
    resolveMany: (n: number) => `충돌 파일 ${n}개를 커밋 도구 창에 표시합니다.`,
    conflicts: (n: number) => `충돌 ${n}`,
    continueBlocked: (n: number) => `충돌 파일 ${n}개를 먼저 해결해야 계속 진행할 수 있습니다.`,
    running: '실행 중…',
    opening: '세션 여는 중…',
    reconflict: (n: number) => `다시 충돌했습니다 — 충돌 파일 ${n}개`,
    failed: (message: string) => `실행하지 못했습니다: ${message}`,
    limit: (n: number) =>
      `저장소 세션 ${n}개가 모두 쓰이는 중이라 지금 실행할 수 없습니다. 열린 대화상자·진행 중인 작업·저장하지 않은 충돌 편집을 끝내세요.`,
    summaryFailed: (message: string) => `상태를 읽지 못했습니다: ${message}`,
    // 저장소 탭 띠의 격리 병합 줄 칩 (W21). 안내·단추 문구는 `preview.isolated*` 그대로
    isolatedLabel: '격리',
    // 작업 종류 (확인창·알림 문장 안)
    kind: {
      merge: '병합',
      rebase: '리베이스',
      cherryPick: '체리픽',
      revert: '리버트',
      bisect: '이진 탐색',
      am: '패치 적용',
    },
    finished: (repo: string, kind: string) => `${repo}: ${kind} 작업을 마쳤습니다.`,
    aborted: (repo: string, kind: string) => `${repo}: ${kind} 작업을 중단했습니다.`,
    abortTitle: (repo: string, kind: string) => `${repo}: ${kind} 작업을 중단할까요?`,
    abortMessage:
      '지금까지 해결한 충돌 내용과 이 작업으로 바뀐 내용이 버려지고 작업을 시작하기 전 상태로 돌아갑니다.',
  },
  // 충돌 편집기 탭을 떠나기 전 확인 (ED-06): 닫아도 초안은 그 세션에 남는다
  conflictLeave: {
    title: (path: string) => `${path}에 저장하지 않은 편집이 있습니다.`,
    // 저장소 탭에서 연 확인이면 `repoTab` (W21): 사라지는 때가 그 저장소 탭을 닫을 때다
    closeMessage: (repo: string, repoTab = false) =>
      `${repo}의 충돌 탭을 닫아도 편집한 내용은 초안으로 남아, 같은 파일을 다시 열면 이어서 편집할 수 있습니다. ${repoTab ? '저장소 탭' : '폴더 탭'}을 닫으면 초안도 사라집니다.`,
    switchMessage: (repo: string, next: string) =>
      `${repo}의 충돌 탭에 ${next}를 엽니다. 지금 파일의 편집은 초안으로 남아 다시 열면 이어서 편집할 수 있습니다.`,
    close: '닫기',
    switchTo: '다른 파일 열기',
    discardClose: '초안 버리고 닫기',
    discardSwitch: '초안 버리고 열기',
  },
  // 폴더 탭을 닫기 전 확인 (WS-21): 함께 사라지는 것
  folderClose: {
    title: (name: string) => `${name} 폴더 탭을 닫을까요?`,
    message: '닫으면 아래 것이 함께 사라집니다.',
    childTab: (name: string) => `하위 저장소 탭: ${name}`,
    // 닫기 확인에서 고정한 탭의 이름
    pinnedName: (name: string) => `${name} (고정)`,
    childTabDrafts: (name: string, n: number) =>
      `하위 저장소 탭: ${name} (저장하지 않은 충돌 편집 ${n}개)`,
    draft: (repo: string, paths: string) => `${repo}: 저장하지 않은 충돌 편집 — ${paths}`,
    running: (repo: string) => `${repo}: 진행 중인 작업 (끝나기 전에 닫으면 결과를 볼 수 없습니다)`,
    confirm: '닫기',
  },
  // Commit 도구 창 (W14, WS-05·22). 폴더 모드: 체크 = stage (git index 를 그대로 비춘다)
  commitTool: {
    stageHint: '체크하면 스테이징',
    options: '본문 및 옵션',
    review: (n: number) => `변경 파일 ${n}개 검토`,
    reviewStaged: (n: number) => `스테이징된 파일 ${n}개 검토`,
    title: '커밋',
    tree: '변경 파일 (체크하면 스테이징)',
    tools: '변경 도구',
    refresh: '새로고침',
    expandAll: '모두 펼치기',
    collapseAll: '모두 접기',
    empty: '변경 없음',
    loading: '불러오는 중…',
    failed: (message: string) => `변경 목록을 읽지 못했습니다: ${message}`,
    files: (n: number) => `파일 ${n}개`,
    conflicts: (n: number) => `충돌 ${n}`,
    // 체크박스의 뜻 (툴팁). 체크 = stage, 빔 = stage 안 됨, 중간 = 일부만 stage
    check: {
      checked: '스테이징됨 — 클릭하면 스테이징을 해제합니다.',
      unchecked: '스테이징 안 됨 — 클릭하면 스테이징합니다.',
      mixed: '일부 스테이징됨 — 클릭하면 전체를 스테이징합니다.',
    },
    conflictFile: '충돌 파일은 체크할 수 없습니다. 충돌을 먼저 해결하세요.',
    conflictOnly: '충돌 파일만 있어 체크할 수 없습니다.',
    // 충돌 파일의 메뉴: 병합 편집기 탭으로 연다 (W15)
    resolveConflict: '충돌 해결',
    // 저장소 탭: 충돌 파일을 stage 해 해결로 표시한다 (체크는 할 수 없다)
    markResolved: '스테이징 (해결됨으로 표시)',
    processing: '처리 중…',
    repoBusy: '이 저장소의 스테이징·스테이징 해제가 끝나기를 기다리는 중입니다.',
    // 루트 줄: 변경이 있는 저장소 전부. 체크는 커밋할 수 있는 저장소만 세고 쓴다
    root: '모든 저장소',
    rootSummary: (repos: number, files: number) => `저장소 ${repos}개 · 파일 ${files}개`,
    rootExcluded: (n: number) => `커밋할 수 없는 저장소 ${n}개는 제외합니다.`,
    rootNoTargets: '커밋할 수 있는 저장소가 없어 체크할 수 없습니다.',
    rootBusy: '저장소의 스테이징·스테이징 해제가 끝나기를 기다리는 중입니다.',
    rootFailed: (n: number) => `저장소 ${n}개의 스테이징 상태를 변경하지 못했습니다.`,
    rootSkipped: (n: number) => `충돌 파일 ${n}개는 건너뛰었습니다.`,
    committingLock: '일괄 작업(커밋 등)이 끝난 뒤에 체크할 수 있습니다.',
    summaryFailed: (message: string) => `상태를 읽지 못했습니다: ${message}`,
    writeFailed: (repo: string) => `${repo}: 스테이징 상태를 변경하지 못했습니다.`,
    skipped: (repo: string, n: number) => `${repo}: 충돌 파일 ${n}개는 건너뛰었습니다.`,
    // 커밋 영역
    message: '커밋 메시지',
    // 커밋 키를 해제했으면 키 없이 적는다
    messageHint: (shortcut: string | null) =>
      shortcut ? `커밋 메시지 (${shortcut}로 커밋)` : '커밋 메시지',
    commit: '커밋',
    commitAndPush: '커밋 후 푸시…',
    committing: '커밋 중…',
    skippedLabel: '커밋되지 않을 저장소',
    targets: (repos: number, files: number) => `저장소 ${repos}개 · 파일 ${files}개`,
    noTargets: '스테이징된 변경이 없습니다.',
    noMessage: '커밋 메시지를 입력하세요.',
    running: '실행 중인 일괄 작업이 끝난 뒤에 커밋할 수 있습니다.',
    pending: '스테이징·스테이징 해제가 끝난 뒤에 커밋할 수 있습니다.',
    // stage 는 됐지만 커밋되지 않을 저장소 (누르기 전에 보인다)
    skip: {
      inProgress: '진행 중인 작업이 있어 커밋되지 않습니다.',
      conflict: '충돌이 있어 커밋되지 않습니다.',
      summaryFailed: '상태를 읽지 못해 커밋되지 않습니다.',
      unknown: '상태를 아직 몰라 커밋되지 않습니다.',
      // amend: 커밋할 수는 있지만 마지막 커밋에 합칠 수 없는 저장소
      unborn: '합칠 커밋이 없습니다.',
      detached: '분리된 HEAD라서 합칠 수 없습니다.',
      published: '마지막 커밋이 이미 푸시되어 합칠 수 없습니다.',
      publishUnknown: '푸시 여부를 확인하지 못해 합칠 수 없습니다.',
      amendReadFailed: '마지막 커밋을 읽지 못해 합칠 수 없습니다.',
    },
    skipLine: (repo: string, why: string) => `${repo}: ${why}`,
    // 커밋되지 않을 저장소가 여럿일 때의 접힌 한 줄 (W19 — 펼치거나 툴팁으로 저장소별 사유)
    skippedSummary: (n: number) => `커밋되지 않을 저장소 ${n}개`,
    // 변경 목록 | 커밋 영역 분할선 (W19)
    resize: '변경 목록·커밋 영역 높이 조절',
    // 저장소별 메시지: 대상 줄을 펼쳐 저장소마다 공통 메시지를 덮어쓰고, 한 저장소만 커밋한다
    ownMessages: (n: number) => `저장소별 메시지 ${n}개`,
    ownMessageLine: (repo: string, line: string) => `${repo}: ${line}`,
    repoMessagesLabel: '저장소별 커밋 메시지',
    repoMessagesTip: '눌러서 저장소마다 메시지를 따로 쓰거나 한 저장소만 커밋합니다.',
    repoMessagesHint: '비워 두면 공통 메시지로 커밋합니다.',
    repoMessage: (repo: string) => `${repo} 커밋 메시지`,
    commonMessage: (line: string) => `공통 메시지: ${line}`,
    commonMessageEmpty: '공통 메시지가 비어 있습니다.',
    commitOnly: '이 저장소만 커밋',
    commitOnlyAndPush: '이 저장소만 커밋 후 푸시…',
    // 마지막 커밋에 합치기 (amend): 체크를 켰을 때의 단추·안내·대상 표시
    amendCommit: '커밋 합치기',
    amendAndPush: '합친 뒤 푸시…',
    amending: '합치는 중…',
    amendOnly: '이 저장소만 합치기',
    amendOnlyAndPush: '이 저장소만 합친 뒤 푸시…',
    amendMessageHint: (shortcut: string | null) =>
      shortcut ? `기존 메시지 유지 (${shortcut})` : '기존 메시지 유지',
    amendReading: '합칠 커밋을 확인하는 중입니다.',
    amendFailed: '합칠 커밋을 확인하지 못했습니다. 새로고침하면 다시 확인합니다.',
    noAmendTargets: '합칠 수 있는 저장소가 없습니다.',
    amendReplaced: (n: number) => `메시지 ${n}개 변경`,
    amendKeepLine: (repo: string, commit: string) => `${repo}: ${commit} (기존 메시지 유지)`,
    amendReplaceLine: (repo: string, commit: string, line: string) =>
      `${repo}: ${commit} → ${line}`,
    amendKeepMessage: (line: string) => `기존 메시지 유지: ${line}`,
    amendMessagesTip: '눌러서 합칠 커밋을 보고 저장소마다 메시지를 바꾸거나 한 저장소만 합칩니다.',
    amendMessagesHint: '비워 두면 기존 메시지를 유지합니다.',
    amendMessagesCommonHint: '비워 두면 기존 메시지를 공통 메시지로 바꿉니다.',
    // 저장소 탭 Commit 도구 창의 탭 (W23): 변경 목록 | Stash
    tabs: {
      changes: '변경',
      stash: '스태시',
    },
  },
  // 되돌리기 화면 (HEAD 기준 Rollback): Project 트리·Commit 도구 창 공용
  rollback: {
    title: '변경 되돌리기',
    titleOf: (repo: string) => `변경 되돌리기 — ${repo}`,
    tree: '되돌릴 파일',
    tracked: '추적 파일',
    untracked: '추적하지 않는 파일',
    check: {
      checked: '되돌립니다 — 클릭하면 뺍니다.',
      unchecked: '되돌리지 않습니다 — 클릭하면 넣습니다.',
      mixed: '일부만 되돌립니다 — 클릭하면 모두 넣습니다.',
    },
    // 파일 줄 끝: 되돌리면 무엇이 되는지
    effect: {
      restore: '마지막 커밋 내용으로',
      revive: '파일 되살리기',
      rename: '원래 이름으로',
      unstage: '스테이징 해제, 파일 유지',
      remove: '디스크에서 삭제',
    },
    removeAdded: '새로 추가한 파일은 디스크에서도 삭제',
    // 아무것도 고르지 않았을 때 (결과별 수 자리)
    pick: '되돌릴 파일을 체크하세요.',
    restored: (n: number) => `되돌림 ${n}`,
    kept: (n: number) => `파일 유지 ${n}`,
    removed: (n: number) => `삭제 ${n}`,
    backup:
      '마지막 커밋(HEAD) 상태로 되돌리며, 스테이징된 변경도 함께 되돌립니다. 덮어쓰거나 삭제하는 파일은 폐기 백업에 사본을 남깁니다.',
    excludedConflicts: (n: number) =>
      `충돌 파일 ${n}개는 되돌리지 않습니다. 충돌을 먼저 해결하세요.`,
    excludedNested: (n: number) => `하위 저장소 폴더 ${n}개는 백업할 수 없어 되돌리지 않습니다.`,
    excludedStaged: (n: number) =>
      `진행 중인 작업의 해결 결과를 보호하기 위해 스테이징된 파일 ${n}개는 되돌리지 않습니다.`,
    empty: '되돌릴 수 있는 파일이 없습니다.',
    // 단축키: 고른 것(Project 트리·편집기)에 변경이 없을 때
    nothingPicked: '고른 파일에 되돌릴 변경이 없습니다.',
    confirm: '되돌리기',
  },
  changes: {
    conflicts: (n: number) => `충돌 ${n}`,
    renamedFrom: (p: string) => `← ${p}`,
    wip: '커밋 전 변경 내용 (WIP)',
    wipOf: (name: string) => `WIP · ${name}`,
  },
  commit: {
    sign: '서명 (-S)',
    signDefault: (on: boolean) => (on ? '설정: 켜짐' : '설정: 꺼짐'),
    secretsTitle: (n: number) => `비밀 정보로 보이는 줄 ${n}개가 스테이징된 변경에 있습니다.`,
    secretsHint: '토큰·키를 커밋하면 이력에 남습니다. 확인 뒤 진행하세요.',
    secretsIgnoreRule: '이 규칙 무시',
    secretsCommitAnyway: '그래도 커밋',
    secretsClose: '취소',
    summary: '요약',
    body: '본문 (선택)',
    amend: '마지막 커밋에 합치기 (amend)',
    noVerify: '훅 건너뛰기 (--no-verify)',
    button: '커밋',
    committing: '커밋 중…',
    nothingStaged: '스테이징된 변경이 없습니다.',
    summaryGuide: (n: number) => `${n}/50`,
    bodyLineTooLong: '72자를 넘는 본문 줄이 있습니다.',
    hookOutput: '훅 출력',
    done: (hash: string) => `커밋 ${hash} 완료`,
  },
  diff: {
    viewToolbar: '비교 보기',
    fullFile: '전체 파일',
    contextOnly: '변경 주변',
    horizontalSync: '가로 동기화',
    highlight: '강조',
    highlightCharacter: '글자',
    highlightWord: '단어',
    highlightLine: '줄',
    previousChange: '이전 변경',
    filePosition: (index: number, total: number) => `파일 ${index} / ${total}`,
    previousFile: '이전 파일',
    nextFile: '다음 파일',
    nextChange: '다음 변경',
    viewOptions: '보기 옵션',
    find: '찾기',
    findBar: 'diff에서 찾기',
    findQuery: '찾을 내용',
    findNone: '결과 없음',
    findNoneInContext: '결과 없음 (변경 주변만)',
    findPosition: (current: number, total: number) =>
      current === 0
        ? `${formatNumber(total)}개 찾음`
        : `${formatNumber(total)}개 중 ${formatNumber(current)}번째`,
    loadFullFile: '전체 파일 불러오기',
    lineLimit: (old: number, next: number) =>
      `파일 줄 수가 표시 한도를 초과하여 변경 주변을 표시합니다 (이전 ${formatNumber(old)}줄 · 이후 ${formatNumber(next)}줄).`,
    unsupportedFileType: '심볼릭 링크와 서브모듈은 변경 주변으로 표시합니다.',
    binaryTextUnavailable: '바이너리 파일은 전체 텍스트를 표시할 수 없습니다.',
    noWhitespaceChanges: '공백을 제외한 변경 없음',
    splitWidth: '좌우 비교 너비',
    changeOverview: '변경 위치 표시줄',
    changePosition: (current: number, total: number) => `변경 ${current} / ${total}`,
    goToChange: (n: number) => `변경 ${n}로 이동`,
    oldHorizontalScroll: '변경 전 가로 스크롤',
    newHorizontalScroll: '변경 후 가로 스크롤',
    loading: '불러오는 중…',
    noChanges: '변경 없음',
    unified: '통합',
    split: '좌우',
    stage: '스테이징',
    unstage: '스테이징 해제',
    applyHunk: (verb: string) => `구간 전체 ${verb}`,
    applySelected: (verb: string, n: number) => `선택 ${n}줄 ${verb}`,
    discardHunk: '구간 전체 되돌리기',
    discardSelected: (n: number) => `선택 ${n}줄 되돌리기`,
    discardSelectedChanges: '선택 변경 되돌리기',
    stageSelectedChanges: '선택 변경 스테이징',
    selectedChanges: (n: number) => `변경 ${n}개 선택`,
    restoreChange: '이 변경을 스테이징 영역의 내용으로 되돌리기',
    staleSelection: '파일 또는 비교 내용이 변경되었습니다. 최신 변경 내용에서 다시 선택해 주세요.',
    restoreCurrent: (line: number) => `작업 파일 ${line}행 (제거할 내용)`,
    restoreIndex: (line: number) => `스테이징 영역 ${line}행 (복원할 내용)`,
    discardTitle: (path: string) => `${path}의 변경을 되돌릴까요?`,
    // 폴더 탭의 작업 트리 diff 탭: 어느 저장소의 파일인지 함께 보인다 (W14)
    discardTitleIn: (repo: string, path: string) => `${repo}: ${path}의 변경을 되돌릴까요?`,
    discardHunkMessage: '아래 변경을 버립니다. 폐기 전 파일은 폐기 백업에서 복구할 수 있습니다.',
    discardLinesMessage: (n: number) =>
      `선택한 변경 행 ${n}개를 스테이징 영역의 내용으로 되돌립니다. 폐기 전 파일은 폐기 백업에서 복구할 수 있습니다.`,
    discardConfirm: '되돌리기',
    nonUtf8: 'UTF-8이 아닌 줄이 있어 줄·변경 구간 단위로 작업할 수 없습니다.',
    selectHunk: '구간 전체 선택',
    clearSelection: '선택 해제',
    selectionUnit: '선택 단위',
    blockUnit: '변경 블록',
    lineUnit: '행',
    selectBlock: '변경 블록 선택',
    restoreBlock: '이 변경 블록을 스테이징 영역의 내용으로 되돌리기',
    selectLine: '줄 선택',
    truncated: (n: number) => `큰 파일: 전체 ${formatNumber(n)}줄 중 앞부분만 표시`,
    loadFull: '전체 보기',
    binary: (oldSize: number | null, newSize: number | null) =>
      `바이너리 파일 (${formatBytes(oldSize)} → ${formatBytes(newSize)})`,
    noNewline: '⏎ 없음',
    change: (c: { kind: string; similarity?: number }) => {
      switch (c.kind) {
        case 'added':
          return '추가됨';
        case 'deleted':
          return '삭제됨';
        case 'renamed':
          return `이름 변경 (${c.similarity ?? 0}%)`;
        case 'copied':
          return `복사 (${c.similarity ?? 0}%)`;
        case 'typeChanged':
          return '종류 변경';
        default:
          return '수정됨';
      }
    },
    back: '그래프로',
    stagedLabel: '스테이징됨',
    unstagedLabel: '작업 트리',
    rangeLabel: (older: string, newer: string) => `${older}..${newer}`,
    compareLabel: (a: string, b: string, threeDot: boolean) => `${a}${threeDot ? '...' : '..'}${b}`,
    ignoreWhitespace: '공백 무시',
    context: '문맥',
    wrap: '줄바꿈',
    tabWidth: '탭',
    commitLabel: (hash: string) => `커밋 ${hash}`,
    // 머지 커밋의 파일 diff 는 첫 부모와 비교한다 (코어 `--diff-merges=first-parent`)
    mergeFirstParent: '병합 커밋의 첫 번째 부모와 비교한 변경 내용입니다.',
    retry: '다시 시도',
  },
  detail: {
    author: '작성자',
    parents: '부모',
    children: '자식',
    files: (n: number) => `변경 파일 ${n}`,
    loading: '불러오는 중…',
    // Git 도구 창 오른쪽의 변경 파일 트리와 상세 (CD-01·02·06)
    changedFiles: '변경 파일',
    fileCount: (n: number) => `파일 ${n}개`,
    pickCommit: '로그에서 커밋을 선택하면 변경 파일과 상세 정보가 표시됩니다.',
    failed: (message: string) => `커밋 상세를 읽지 못했습니다: ${message}`,
    retry: '다시 시도',
    resize: '변경 파일과 상세의 높이 조절',
    // 작성자 줄 뒤의 커밋한 사람·시각 (작성과 다를 때)
    committed: (name: string, date: string) => `${name} 커밋 · ${date}`,
    copyHash: '해시 복사',
    copied: '복사됨',
    noFiles: '바뀐 파일 없음',
    // 상세 아래의 "이 commit 을 포함하는 branch" 줄 (CD-03). 개수는 맨 앞의 HEAD 를 포함한다
    containing: (n: number) => `브랜치 ${n}개에 포함:`,
    containingList: '이 커밋을 포함하는 브랜치',
    containingLoading: '포함 브랜치 불러오는 중…',
    containingNone: '어느 브랜치에도 없음',
    containingMore: (n: number) => `외 ${n}개`,
    containingLess: '접기',
    containingTimedOut: '시간이 오래 걸려 포함 브랜치를 읽지 못했습니다.',
    containingFailed: (message: string) => `포함 브랜치를 읽지 못했습니다: ${message}`,
    rangeTitle: (n: number) => `커밋 ${n}개 범위`,
    rangeHint: 'Shift+클릭으로 범위를 변경할 수 있습니다. 선택 범위 전체의 변경 내용을 보여줍니다.',
    rangeClear: '범위 해제',
    rangeRoot: '(루트부터)',
    signature: '서명',
    signatureCode: (code: string) => {
      switch (code) {
        case 'G':
          return '유효';
        case 'B':
          return '잘못됨';
        case 'U':
          return '유효 (신뢰 불명)';
        case 'X':
        case 'Y':
          return '만료';
        case 'R':
          return '폐기된 키';
        case 'E':
          return '검증 불가';
        default:
          return '없음';
      }
    },
  },
  sidebar: {
    tags: '태그',
    worktrees: '워크트리',
    current: '현재',
    gone: '원격 삭제됨',
    checkedOutAt: (path: string) => `사용 중: ${path}`,
    main: '메인',
    detached: '분리된 HEAD',
    locked: '잠김',
    prunable: '폴더 없음',
    noUpstream: '업스트림 없음',
    origin: (path: string) => `워크트리: ${path}`,
  },
  menu: {
    checkout: '브랜치 전환',
    checkoutDetached: '이 커밋으로 전환 (분리된 HEAD)',
    createBranchHere: '여기서 브랜치 만들기…',
    createTagHere: '여기에 태그 만들기…',
    createWorktreeHere: '여기서 워크트리 만들기…',
    rebaseInteractive: '여기서 HEAD까지 인터랙티브 리베이스…',
    reword: '메시지 수정…',
    squashIntoParent: '부모 커밋에 합치기',
    squashIntoParentTitle: (hash: string) => `${hash} 커밋을 부모 커밋에 합칠까요?`,
    squashIntoParentMessage:
      '이 커밋의 변경이 부모에 들어가고 메시지는 부모 것을 남깁니다. 그 뒤 커밋들은 다시 쓰입니다.',
    /** 로그 범위 선택 안의 행 메뉴 (범위를 하나로 합치기, MRG-07) */
    squashRange: (n: number) => `선택한 커밋 ${n}개를 하나로 합치기…`,
    cherryPick: '체리픽',
    revert: '리버트',
    reset: '커밋 위치 변경 (reset)',
    resetSoft: 'soft (변경 내용을 스테이징 영역에 유지)',
    resetMixed: 'mixed (변경 내용을 작업 트리에 유지)',
    resetHard: 'hard (변경 내용 모두 버리기)',
    rebaseOnto: '현재 브랜치를 여기로 리베이스',
    mergeInto: (name: string) => `${name} → 현재 브랜치 병합`,
    // 병합 하위 메뉴의 첫 항목 (기본 병합: fast-forward 할 수 있으면 앞으로, 아니면 병합 커밋)
    mergeIntoDefault: '병합',
    mergeIntoNoFf: '병합 (--no-ff)',
    mergeIntoFfOnly: '병합 (--ff-only)',
    mergeIntoSquash: '병합 (--squash)',
    rebaseCurrentOnto: (name: string) => `현재 브랜치를 ${name} 위로 리베이스`,
    copyHash: '해시 복사',
    copySubject: '제목 복사',
    copyPath: '경로 복사',
    copyName: '이름 복사',
    rename: '이름 변경…',
    delete: '삭제…',
    deleteRemote: '원격에서 삭제…',
    setUpstream: '업스트림 지정…',
    unsetUpstream: '업스트림 해제',
    selectRange: '선택한 커밋부터 여기까지 범위 선택',
    showDiff: '변경 내용 보기',
    blame: '줄별 수정 이력…',
    fileHistory: '파일 이력…',
    difftool: '외부 비교 도구로 열기',
    graphSolo: '이 브랜치만 그래프에 표시',
    compareWithHead: (name: string) => `현재 브랜치와 ${name} 비교…`,
    mergePreview: (name: string) => `${name} 병합 미리보기…`,
    rebasePreview: (name: string) => `${name} 위로 리베이스 예측…`,
    rebasePreviewHere: '현재 브랜치를 여기로 리베이스 예측…',
    isolatedMerge: (name: string) => `${name} 격리 병합…`,
    remergeDiff: '병합 해결 내용 비교 (remerge-diff)…',
  },
  dialog: {
    nestedRepo: '미등록 하위 저장소',
    nestedRepoMessage: (paths: string) =>
      `${paths} 안에 .git이 있습니다. 그대로 스테이징하면 내용 없는 포인터만 들어갑니다. 서브모듈로 등록하거나 Git 추적에서 제외하세요.`,
    nestedRepoAdopt: '서브모듈로 등록',
    nestedRepoIgnore: 'Git 추적에서 제외',
    submoduleUnpushed: '푸시하지 않은 서브모듈 커밋',
    submoduleUnpushedMessage: (items: string) =>
      `${items} — 상위 저장소만 푸시하면 다른 사람이 그 커밋을 받을 수 없습니다.`,
    submoduleUnpushedFirst: '서브모듈 먼저 푸시',
    submoduleUnpushedAnyway: '상위 저장소만 푸시',
    submoduleUnpushedCancelled: '서브모듈 푸시를 취소해 상위 저장소는 푸시하지 않았습니다.',
    reapplyTitle: '보관된 해결이 있습니다.',
    reapplyMessage: (n: number) =>
      `같은 작업에서 전에 해결했던 파일 ${n}개의 결과를 다시 적용할까요?`,
    reapplyYes: '재적용',
    syntaxTitle: '구문 오류가 새로 생겼습니다.',
    syntaxMessage: (n: number, line: number | null, lang: string) =>
      `${lang} 파싱에서 오류 ${n}개가 났습니다${line ? ` (첫 오류 ${line}줄)` : ''}. 양쪽 원본에는 없던 오류입니다. 그래도 저장할까요?`,
    syntaxSaveAnyway: '그래도 저장',
    tagSign: '서명 태그 (-s)',
    createBranch: '새 브랜치',
    branchName: '브랜치 이름',
    startPoint: '시작점',
    checkoutAfter: '생성 후 브랜치 전환',
    renameBranch: '브랜치 이름 변경',
    newName: '새 이름',
    // branch 이름 정규화 미리보기 (앞뒤 공백 제거, 가운데 공백 → 하이픈): 입력과 다를 때만 칸 아래에 보인다
    branchNameWillCreate: (name: string) => `만들 이름: ${name}`,
    branchNameWillRename: (name: string) => `바꿀 이름: ${name}`,
    branchNameWillUse: (name: string) => `쓸 이름: ${name}`,
    deleteBranch: (name: string) => `'${name}' 브랜치를 삭제할까요?`,
    deleteBranchMessage: '로컬 브랜치가 삭제됩니다. 아직 푸시하지 않은 커밋은 reflog에만 남습니다.',
    deleteBranchForce: (name: string) =>
      `'${name}'은(는) 아직 병합되지 않았습니다. 강제로 지울까요?`,
    deleteBranchForceMessage:
      '병합되지 않은 커밋이 있습니다. 삭제하면 그래프에서 사라지고 reflog로만 되찾을 수 있습니다.',
    deleteRemoteBranch: (remote: string, name: string) =>
      `원격 ${remote}에서 브랜치 '${name}'을(를) 지울까요?`,
    deleteRemoteBranchMessage: '다른 사람이 쓰는 브랜치일 수 있습니다.',
    createTag: '새 태그',
    tagName: '태그 이름',
    tagMessage: '메시지 (입력하면 주석 태그)',
    deleteTag: (name: string) => `'${name}' 태그를 삭제할까요?`,
    setUpstream: '업스트림 지정',
    upstreamName: '업스트림 (예: origin/main)',
    resetHard: (target: string) => `${target}으로 hard reset할까요?`,
    resetHardMessage:
      '스테이징 영역과 작업 트리의 변경이 모두 사라집니다. 커밋되지 않은 변경은 복구할 수 없습니다.',
    dirtyCheckout: '로컬 변경이 있습니다.',
    dirtyCheckoutMessage:
      '전환하면 덮어써질 파일이 있습니다. 변경을 스태시해 두고 전환한 뒤 다시 적용하거나, 전환을 취소하세요.',
    stashAndSwitch: '스태시 후 전환',
    remoteBranchTaken: (local: string) => `로컬 브랜치 ${local}가 이미 있습니다.`,
    remoteBranchTakenMessage: (local: string, upstream: string | null, target: string) =>
      upstream
        ? `로컬 ${local}는 ${upstream}를 추적하고 있어 ${target}로 바로 전환할 수 없습니다. 다른 이름으로 추적 브랜치를 만들거나, 분리된 HEAD로 체크아웃하세요.`
        : `로컬 ${local}는 업스트림이 없어 ${target}의 것인지 알 수 없습니다. 다른 이름으로 추적 브랜치를 만들거나, 분리된 HEAD로 체크아웃하세요.`,
    createTracking: '추적 브랜치 만들기',
    checkoutDetached: '커밋으로 전환 (분리된 HEAD)',
    branchElsewhere: '다른 워크트리에서 사용 중',
    branchElsewhereMessage: (path: string) =>
      `이 브랜치는 ${path}에서 사용 중이라 여기서는 전환할 수 없습니다. "워크트리 열기"로 그 탭을 여세요.`,
    openWorktree: '워크트리 열기',
    nonFastForward: '원격에 새 커밋이 있습니다.',
    nonFastForwardMessage:
      '푸시가 거부되었습니다. 원격 변경 내용을 합칠 방식을 선택하면 합친 뒤 이어서 푸시합니다. 원격 변경 내용을 덮어쓰려면 force-with-lease를 사용하세요.',
    nonFastForwardManual:
      '푸시가 거부되었습니다. 현재 브랜치가 푸시할 원격을 추적하지 않아 여기서는 합칠 수 없습니다. 원격 변경 내용을 직접 가져와 합친 뒤 다시 푸시하세요. 원격 변경 내용을 덮어쓰려면 force-with-lease를 사용하세요.',
    rebaseThenPush: '리베이스 후 푸시',
    mergeThenPush: '병합 후 푸시',
    forcePush: 'force-with-lease로 푸시',
    pullDiverged: '로컬과 원격의 커밋이 갈라졌습니다.',
    pullDivergedMessage: (ahead: number, behind: number) =>
      ahead > 0 && behind > 0
        ? `로컬에만 있는 커밋 ${ahead}개와 원격에만 있는 커밋 ${behind}개가 있습니다. 합칠 방식을 선택하세요.`
        : '합칠 방식을 선택하세요.',
    pullRebase: '리베이스',
    pullMerge: '병합',
    pullMergeNote: '병합: 로컬 커밋과 원격 커밋을 병합 커밋으로 잇습니다.',
    pullRebaseNote: '리베이스: 로컬 커밋을 원격 커밋 위로 옮깁니다. 로컬 커밋의 해시가 바뀝니다.',
    pullAutostashNote: '커밋하지 않은 변경은 잠시 보관했다가 되돌립니다.',
    rebaseDropsMerges: (n: number) =>
      `로컬에만 있는 병합 커밋이 ${n}개 있습니다. 리베이스하면 병합 커밋이 사라지고 한 줄 이력이 됩니다.`,
    pullConflictsNotPushed: '충돌이 나서 푸시하지 않았습니다.',
    pullConflictsNotPushedMessage: '충돌을 해결해 작업을 마친 뒤 다시 푸시하세요.',
    pullRestoreConflicts: '원격 변경은 합쳤지만 보관한 변경을 되돌리다 충돌이 났습니다.',
    pullRestoreConflictsMessage: (pushSkipped: boolean) =>
      pushSkipped
        ? '푸시하지 않았습니다. 보관한 변경의 원본은 스태시에 있습니다.'
        : '보관한 변경의 원본은 스태시에 있습니다.',
    pullBranchChanged: '원격 변경을 가져오는 동안 브랜치가 바뀌어 푸시하지 않았습니다.',
    staleInfo: '강제 푸시가 거부됐습니다.',
    staleInfoMessage:
      '마지막으로 정보를 가져온 뒤 원격 저장소가 변경되어 푸시를 중단했습니다. 원격 변경 내용을 가져와 확인한 뒤 다시 푸시하세요.',
    staleInfoPull: '원격 변경 가져오기',
    upstreamMismatch: '업스트림 브랜치 이름이 로컬과 다릅니다',
    upstreamMismatchMessage: (local: string, remote: string, upstream: string) =>
      `로컬 ${local}을(를) ${remote}/${upstream}로 푸시합니다. 의도한 대상이 맞나요?`,
    upstreamMismatchRemember: '이 브랜치는 다시 묻지 않기',
    upstreamMismatchConfirm: '푸시',
    conflictMarkers: '충돌 마커가 남아 있습니다.',
    conflictMarkersMessage:
      '아래 파일에 충돌 마커가 있습니다. 마커가 내용이라면 그대로 진행하세요.',
    conflictMarkersCommit: '그래도 커밋',
    conflictMarkersContinue: '그래도 계속',
    conflictMarkersSave: '그래도 저장',
    closeWithDrafts: (name: string) => `${name} 탭을 닫을까요?`,
    closeWithDraftsMessage: '저장하지 않은 충돌 편집이 있습니다. 탭을 닫으면 사라집니다.',
    closeWithDraftsConfirm: '닫기',
    restoreOtherBranchMessage:
      '이 브랜치를 백업 시점으로 옮깁니다. 현재 브랜치가 아니어서 작업 트리는 바뀌지 않습니다.',
    indexLock: 'index.lock이 남아 있습니다.',
    indexLockMessage:
      '다른 Git 프로세스가 비정상 종료하여 잠금 파일이 남았을 수 있습니다. 실행 중인 Git 명령이 없는지 확인한 뒤 삭제하세요.',
    removeLock: '잠금 파일 삭제',
    detachedHead: 'HEAD가 브랜치에서 분리되어 있습니다.',
    detachedHeadMessage:
      '지금 커밋은 어느 브랜치에도 속하지 않습니다. 여기서 브랜치를 만들면 작업이 보존됩니다.',
    noUpstream: '업스트림이 없습니다.',
    noUpstreamMessage:
      '현재 브랜치에 연결된 원격 브랜치가 없습니다. 같은 이름으로 푸시하고 업스트림을 지정할까요?',
    pushSetUpstream: '업스트림 지정 후 푸시',
    hookFailed: '훅이 거부했습니다.',
    // 커밋이 아닌 작업(merge·rebase·continue 등)이 hook 에 거부됐다: 알리기만 한다. 커밋 폼의 커밋은 hook 거부를 폼 아래
    // 오류 줄로 보이고, 건너뛰기는 그 폼의 체크 칸이다
    hookFailedMessage:
      '훅 출력은 Git 콘솔에서 확인하세요. 훅 건너뛰기(--no-verify)는 커밋 폼으로 커밋할 때만 쓸 수 있습니다.',
    nothingToCommit: '커밋할 변경이 없습니다.',
    nothingToCommitMessage: '먼저 파일을 스테이징하세요.',
    delete: '삭제',
    create: '만들기',
    apply: '적용',
    rename: '변경',
  },
  op: {
    continueLabel: '계속',
    skip: '건너뛰기',
    abort: '중단',
    conflicts: (n: number) => `충돌 파일 ${n}개 — 해결한 뒤 스테이징하고 계속을 눌러 진행하세요.`,
    noConflicts: '충돌을 모두 해결했습니다. 계속을 눌러 작업을 이어가세요.',
    abortTitle: '진행 중인 작업을 중단할까요?',
    abortMessage: '지금까지 해결한 충돌 내용은 버려집니다.',
    abortKept: (n: number) =>
      `해결한 파일 ${n}개는 보관되어 같은 작업을 다시 시작하면 재적용을 제안합니다.`,
    outcomeClean: '완료',
  },
  search: {
    placeholder: '메시지·작성자·해시 검색',
    count: (cursor: number, total: number) => `${total === 0 ? 0 : cursor + 1} / ${total}`,
    truncated: '(일부만 표시)',
    next: '다음',
    prev: '이전',
    close: '닫기',
    advanced: '고급',
    author: '작성자',
    path: '경로',
    pickaxe: '코드 변화 (-S)',
    pickaxeRegex: '정규식 (-G)',
    since: '이후',
    until: '이전',
    run: '검색',
  },
  quickSwitch: {
    title: '브랜치 전환',
    placeholder: '브랜치 이름 입력…',
    empty: '일치하는 브랜치가 없습니다.',
  },
  commitGraph: {
    suggest: '커밋이 많습니다. commit-graph를 생성하면 그래프를 더 빠르게 불러올 수 있습니다.',
    write: 'commit-graph 생성',
    writing: '생성 중…',
    dismiss: '닫기',
  },
  remote: {
    fetch: 'Fetch',
    pull: 'Pull',
    push: 'Push',
    pushMenu: '푸시 대상 선택',
    pushUpstream: (upstream: string) => `${upstream}로 푸시 (업스트림)`,
    pushNoUpstream: (remote: string) => `업스트림 없음 — ${remote}로 푸시하며 지정`,
    pushTo: (remote: string) => `${remote}로 푸시`,
    pushToSetUpstream: (remote: string) => `${remote}로 푸시하고 업스트림 지정`,
    fetchOnly: (remote: string) => `${remote}만 원격 정보 가져오기`,
    remotes: '원격 저장소…',
    pullMode: {
      default: 'pull (설정 따름)',
      merge: 'pull --no-rebase',
      rebase: 'pull --rebase',
      ffOnly: 'pull --ff-only',
    },
    dialogTitle: '원격 저장소',
    empty: '원격이 없습니다.',
    add: '추가…',
    addTitle: '원격 추가',
    name: '이름',
    url: 'URL',
    rename: '이름 변경…',
    setUrl: 'URL 변경…',
    remove: '제거…',
    removeTitle: (name: string) => `원격 '${name}'을(를) 제거할까요?`,
    removeMessage: '원격 추적 브랜치도 함께 삭제됩니다.',
    pushUrl: (url: string) => `푸시: ${url}`,
    close: '닫기',
  },
  // tag 관리 (BR-06, TG-01~05): push 메뉴, 지울 곳 대화상자, 원격 tag 가 다를 때 확인, 결과 알림
  tag: {
    /** 원격이 둘 이상일 때 하위 메뉴 이름 (하나면 `S.remote.pushTo`) */
    pushMenu: '푸시',
    pushNoRemote: '푸시 (원격 없음)',
    /** 로그 행 메뉴의 tag 하위 메뉴 */
    logItem: (name: string) => `태그 ${name}`,
    pushed: (name: string, remote: string) => `${name} 태그를 ${remote}에 푸시했습니다.`,
    pushedMany: (n: number, remote: string) => `태그 ${n}개를 ${remote}로 푸시했습니다.`,
    upToDate: (name: string, remote: string) => `${remote}에 같은 ${name} 태그가 이미 있습니다.`,
    pushFailed: (remote: string, details: string) => `${remote}로 푸시하지 못한 태그: ${details}`,
    /** 결과 상태 한 줄 (성공이 아닌 것) */
    status: {
      diverged: '원격 것이 로컬과 다름',
      rejectedExists: '원격에 이름이 같은 다른 태그가 있음',
      rejectedStale: '원격이 그사이 바뀜',
      failed: '실패',
      unknown: '결과를 알 수 없음 — 원격을 다시 확인하세요.',
      notProcessed: '처리되지 않음',
      /** 같은 요청의 다른 tag 가 달라 확인을 기다리느라 실행하지 않음 (실패 아님) */
      notRun: '확인 대기',
    },
    /** 가져오기 결과 (TG-11) */
    fetched: (name: string, remote: string, overwrite: boolean) =>
      overwrite
        ? `태그 ${name}을(를) ${remote} 것으로 바꿨습니다.`
        : `태그 ${name}을(를) ${remote}에서 가져왔습니다.`,
    fetchedMany: (n: number, remote: string) => `태그 ${n}개를 ${remote}에서 가져왔습니다.`,
    fetchFailed: (remote: string, details: string) =>
      `${remote}에서 가져오지 못한 태그: ${details}`,
    fetchRecheck: (remote: string) =>
      `${remote}에 없는 태그가 섞여 아무것도 가져오지 않았습니다. 원격 확인 뒤 다시 시도하세요.`,
    /** push 이름 충돌 안내 (TG-02): 아무것도 바꾸지 않았다 */
    exists: {
      title: (name: string, remote: string) =>
        `${remote}에 이름이 같은 다른 태그 ${name}이(가) 있습니다.`,
      titleMany: (n: number, remote: string) =>
        `${remote}에 이름이 같은 다른 태그가 ${n}개 있습니다.`,
      message:
        '원격에 이름이 같은 다른 태그가 있어 푸시하지 않았습니다. 아무것도 바뀌지 않았습니다.',
      /** 둘째 단추 (C5, TG-02): 위험 확인으로 이어진다 */
      replace: '원격 태그를 로컬 것으로 덮어쓰기…',
    },
    /** 다름 해소 (C5, TG-15): 원격 것으로 / 로컬 것으로 맞추기 */
    align: {
      toRemote: '원격 것으로 맞추기…',
      toLocal: '로컬 것으로 맞추기…',
      toRemoteTitle: (name: string, remote: string) =>
        `로컬 태그 ${name}을(를) ${remote} 것으로 바꿀까요?`,
      toRemoteMessage:
        '로컬 태그가 원격 태그와 같은 객체를 가리키게 됩니다. ↶ 되돌리기로 되돌릴 수 있습니다.',
      toRemoteConfirm: '원격 것으로 바꾸기',
      toLocalTitle: (n: number, remote: string) =>
        n === 1
          ? `${remote}의 태그를 로컬 것으로 덮어쓸까요?`
          : `${remote}의 태그 ${n}개를 로컬 것으로 덮어쓸까요?`,
      toLocalMessage: '이미 받아 간 저장소에는 옛 태그가 남습니다. 되돌릴 수 없습니다.',
      toLocalConfirm: '로컬 것으로 덮어쓰기',
    },
    replaced: (name: string, remote: string) =>
      `${remote}의 태그 ${name}을(를) 로컬 것으로 덮어썼습니다.`,
    replacedMany: (n: number, remote: string) =>
      `${remote}의 태그 ${n}개를 로컬 것으로 덮어썼습니다.`,
    replaceFailed: (remote: string, details: string) =>
      `${remote}에서 덮어쓰지 못한 태그: ${details}`,
    /** 지울 곳 대화상자와 삭제 결과 (TG-03·05) */
    del: {
      title: (name: string) => `태그 '${name}' 지우기`,
      titleMany: (n: number) => `태그 ${n}개 지우기`,
      message:
        '원격을 선택하면 그 원격에서 먼저 지우고, 선택한 원격에서 모두 지워진 태그만 로컬에서 삭제합니다.',
      /** 원격 상태를 모를 때의 K2 안내 (원격 확인 뒤에는 `comeBack(n)` 이 대신한다) */
      comeBackMaybe:
        '로컬에서만 삭제하면 원격에 남아 있는 태그는 다음에 원격 정보를 가져올 때 다시 생길 수 있습니다.',
      scope: '지울 곳',
      local: '로컬',
      localNote: '↶ 되돌리기로 되살릴 수 있음',
      remoteNote: '되돌릴 수 없음',
      /** 칸의 보조 글자 (TG-03 ⑥): 해당 개수·확인 안 함·원격에 없음 */
      applies: (n: number) => `해당 ${n}개`,
      notChecked: '확인 안 함',
      absent: '이 원격에 없음',
      /** 고른 것이 모두 원격에만 있을 때 로컬 칸의 사유 (C4) */
      notLocal: '로컬에 없음',
      /** 고른 지울 곳에 따른 경고 (TG-03 ⑥) */
      comeBack: (n: number) =>
        `로컬에서만 지우는 태그 ${n}개가 원격에 남아 있어 다음에 원격 정보를 가져올 때 다시 생길 수 있습니다.`,
      unpushedWarn: (n: number) =>
        `푸시하지 않은 태그 ${n}개는 원격 어디에도 없습니다. 삭제하면 ↶ 되돌리기로만 되살릴 수 있습니다.`,
      none: '지울 곳을 하나 이상 선택하세요.',
      /** 원격이 없을 때의 확인창 설명 */
      localUndo: '↶ 되돌리기로 되살릴 수 있습니다.',
      done: (name: string, places: string) => `태그 ${name}을(를) 삭제했습니다 (${places})`,
      doneMany: (n: number, places: string) => `태그 ${n}개를 삭제했습니다 (${places})`,
      remoteFailed: (remote: string, details: string) => `${remote}: ${details}`,
      cancelled: '확인창에서 취소해 나머지는 지우지 않았습니다.',
      localKept: (names: string) => `로컬에 남긴 태그: ${names}`,
      localFailed: (reason: string) => `로컬 삭제 실패: ${reason}`,
    },
    /** 원격 tag 가 로컬과 다를 때의 확인 (TG-04 ③, 사용자 결정 2) */
    differs: {
      title: (remote: string, n: number) =>
        n === 1
          ? `${remote}의 태그가 로컬과 다릅니다`
          : `${remote}의 태그 ${n}개가 로컬과 다릅니다`,
      message: '원격 태그가 로컬과 다른 객체를 가리킵니다. 원격에서 삭제하면 되돌릴 수 없습니다.',
      item: (name: string, remote: string, local: string) =>
        `${name} — 원격 ${remote} · 로컬 ${local}`,
      itemSameCommit: (name: string, commit: string) =>
        `${name} — 같은 커밋 ${commit}, 태그 객체만 다름`,
      skip: '다른 태그는 건너뛰고 삭제',
      deleteAnyway: '그래도 원격에서 삭제',
    },
    /** 원격 tag 확인 (TG-08·09): 묶음 행 끝 단추·묶음 메뉴·팔레트 */
    check: {
      action: '원격 태그 확인',
      /** 확인 실패 종류 */
      failed: {
        auth: '인증 실패',
        network: '연결 실패',
        other: '확인 실패',
      },
    },
    /** 원격 하나에서의 tag 상태 (툴팁·지울 곳) */
    state: {
      localOnly: '푸시 안 됨',
      remoteOnly: '원격에만',
      same: '같음',
      diverged: '다름',
      divergedSameCommit: '다름 (같은 커밋, 태그 객체만 다름)',
      unknown: '알 수 없음',
      notChecked: '확인 안 함',
      /** 툴팁 한 줄 */
      line: (remote: string, state: string) => `${remote}: ${state}`,
    },
    /** 브랜치 칸 표시 (TG-09): 행 suffix·배지, 묶음 머리 요약 */
    tree: {
      unpushed: '푸시 안 됨',
      differs: '다름',
      summaryUnpushed: (n: number) => `푸시 안 됨 ${n}`,
      summaryRemoteOnly: (n: number) => `원격에만 ${n}`,
      summaryDiffers: (n: number) => `다름 ${n}`,
      summarySame: '원격과 같음',
      stale: '오래됨',
      checking: '확인 중…',
    },
    /** 편집기 공간의 태그 문서 (C3a, TG-10) */
    doc: {
      title: '태그',
      /** 트리 묶음 행 끝 단추·묶음 메뉴 */
      open: '태그 관리 열기',
      remote: '비교할 원격',
      noRemote: '원격이 없어 비교할 수 없습니다.',
      check: '원격 확인',
      checking: '확인 중…',
      notChecked: '확인 전 — 원격 확인을 누르면 원격과 견줍니다',
      checkedAt: (time: string) => `확인 ${time}`,
      search: '태그 이름 검색',
      filters: '상태 필터',
      filter: {
        all: '전체',
        localOnly: '로컬에만',
        remoteOnly: '원격에만',
        same: '같음',
        diverged: '다름',
      },
      filterCount: (label: string, n: number) => `${label} ${n}`,
      list: '태그 목록',
      columns: {
        name: '이름',
        kind: '종류',
        localCommit: '로컬 커밋',
        remoteCommit: '원격 커밋',
        state: '상태',
        date: '날짜',
      },
      /** 줄 툴팁의 tag 만든 이 (annotated) */
      tagger: (who: string) => `만든이: ${who}`,
      fetch: '가져오기',
      kind: {
        annotated: '주석 태그',
        lightweight: '경량',
      },
      /** 상태 칸: 확인 전 */
      stateNotChecked: '—',
      empty: {
        noTags: '태그가 없습니다.',
        noMatch: '조건에 맞는 태그가 없습니다.',
      },
      selected: (n: number) => `${n}개 고름`,
      showInLog: '로그에서 보기',
    },
    /** 태그 문서의 일괄 단추 (C4, TG-12 ①): 고른 것 가운데 해당하는 개수 */
    batch: {
      label: '태그 일괄 작업',
      push: (remote: string, n: number) => `${remote}로 푸시 (${n})`,
      fetch: (n: number) => `가져오기 (${n})`,
      del: (n: number) => `삭제… (${n})`,
      /** 원격에 보낼 tag 가 많을 때의 시간 안내 (막지 않음, B4 실측) */
      slow: '태그가 많아 몇 분 걸릴 수 있습니다. 진행 중에 취소할 수 있습니다.',
    },
    /** 결과 칸 (C4, TG-12 ②): 요약과 실패만 남긴 목록 */
    result: {
      summary: (title: string, ok: number, failed: number) =>
        failed === 0 ? `${title}: ${ok}개 완료` : `${title}: ${ok}개 완료, ${failed}개 남음`,
      push: (remote: string) => `${remote}로 푸시`,
      fetch: (remote: string) => `${remote}에서 가져오기`,
      toRemote: (remote: string) => `${remote} 것으로 맞추기`,
      toLocal: (remote: string) => `${remote}을(를) 로컬 것으로 덮어쓰기`,
      del: '삭제',
      localKept: '로컬에 남김',
      list: '남은 태그',
      retry: '실패한 것 다시 시도',
      close: '결과 닫기',
    },
    /** 모든 tag push (TG-13): 묶음 메뉴·팔레트 */
    pushAll: '모든 태그 푸시…',
    pushAllTo: (remote: string) => `${remote}로 모든 태그 푸시…`,
    /** 원격에만 있는 tag 를 문서에서 본다 (C4) */
    showRemoteOnly: (n: number) => `원격에만 있는 태그 보기 (${n})`,
  },
  stash: {
    save: '스태시 저장…',
    saveTitle: '스태시 저장',
    message: '메시지 (선택)',
    includeUntracked: '미추적 파일 포함',
    stagedOnly: '스테이징된 변경만 (--staged)',
    apply: '적용',
    pop: '적용 후 삭제',
    drop: '스태시 삭제…',
    dropTitle: (name: string) => `${name}을(를) 지울까요?`,
    dropMessage: '지운 스태시는 되돌릴 수 없습니다.',
    gone: '이 스태시는 이미 사라졌습니다. 목록을 확인하세요.',
    show: '내용 보기',
    title: '스태시 상세',
    files: (n: number) => `바뀐 파일 ${n}`,
    untracked: '미추적 포함',
    name: (i: number) => `stash@{${i}}`,
    // Commit 도구 창 Stash 탭 (W23): 목록 이름, 상세의 항목 이름, 빈 상태
    list: '스태시 목록',
    branchLabel: '브랜치',
    originLabel: '경로',
    empty: '저장한 스태시가 없습니다.',
    pick: '스태시를 선택하면 내용이 표시됩니다.',
  },
  worktree: {
    create: '워크트리 만들기…',
    createTitle: '새 워크트리',
    branchName: '새 브랜치 이름',
    pathTitle: '워크트리 경로',
    path: '경로',
    pathMessage: (branch: string) => `브랜치 '${branch}'를 체크아웃할 폴더입니다.`,
    open: '열기',
    remove: '삭제…',
    removeTitle: (path: string) => `워크트리 ${path}을(를) 지울까요?`,
    removeDirty: '커밋되지 않은 변경이 있습니다. 삭제하면 사라집니다.',
    removeUnpushed: (n: number) => `푸시되지 않은 커밋 ${n}개가 있습니다.`,
    removeNoUpstream: '업스트림이 없어 푸시 여부를 알 수 없습니다.',
    removeClean: '폴더가 삭제됩니다. 브랜치는 남습니다.',
    deleteBranchToo: (b: string) => `브랜치 '${b}'도 삭제`,
    prune: '사라진 워크트리 정리',
    created: (path: string) => `워크트리 생성: ${path}`,
  },
  home: {
    favorites: '즐겨찾기',
    noFavorites: '별 버튼으로 즐겨찾기를 추가하세요.',
    back: '작업으로 돌아가기',
    chooseDirectory: '폴더 열기…',
    kindFilter: '항목 종류',
    all: '전체',
    repo: 'Git 저장소',
    opened: '열림',
    noMatches: '검색 조건에 맞는 항목이 없습니다.',

    browseRemote: '원격 저장소…',
    title: '시작',
    open: '폴더 열기…',
    clone: '복제…',
    cloneMany: '여러 저장소 복제…',
    init: '새 저장소…',
    scan: '폴더 스캔…',
    scanTitle: '저장소를 찾을 폴더 선택',
    recent: '최근',
    search: '이름 또는 경로 검색',
    empty: '최근에 연 저장소나 폴더가 없습니다.',
    pin: '즐겨찾기 추가',
    unpin: '즐겨찾기 해제',
    remove: '목록에서 제거',
    folder: '폴더',
    moreActions: '추가 작업',
    dropHint: '폴더를 여기에 끌어다 놓아도 됩니다.',
  },
  clone: {
    depth: '깊이 (비우면 전체)',
    depthPlaceholder: '예: 1',
    blobless: '파일 내용은 필요할 때 받기 (--filter=blob:none)',
    singleBranch: '한 브랜치만 (--single-branch)',
    title: '저장소 복제',
    url: 'URL 또는 경로',
    parent: '만들 위치 (상위 폴더)',
    name: '폴더 이름',
    branch: '브랜치 (선택)',
    recurse: '서브모듈도 함께 (--recurse-submodules)',
    button: '복제',
    running: (label: string) => `${label} 중…`,
    pickParent: '복제할 상위 폴더 선택',
    // 여러 저장소 한꺼번에 복제: URL 여러 줄 → 상위 폴더 → 대상 체크 목록
    many: {
      title: '여러 저장소 복제',
      note: '한 줄에 저장소 하나를 적습니다. URL 뒤에 공백과 폴더 이름을 적으면 그 이름으로 만들고, # 뒤는 무시합니다.',
      urls: '저장소 URL (한 줄에 하나)',
      placeholder:
        'https://github.com/team/app.git\ngit@github.com:team/api.git api-server\n# 주석',
      count: (n: number, duplicates: number) =>
        duplicates > 0
          ? `저장소 ${formatNumber(n)}개 (겹친 줄 ${formatNumber(duplicates)}개는 뺍니다)`
          : `저장소 ${formatNumber(n)}개`,
      errors: {
        badUrl: (line: number) => `${formatNumber(line)}번째 줄: URL 은 - 로 시작할 수 없습니다.`,
        badName: (line: number) => `${formatNumber(line)}번째 줄: 쓸 수 없는 폴더 이름입니다.`,
        tooManyParts: (line: number) =>
          `${formatNumber(line)}번째 줄: URL 과 폴더 이름만 적을 수 있습니다.`,
      },
      nameClash: (names: string) =>
        `같은 폴더 이름이 겹칩니다: ${names}. URL 뒤에 다른 폴더 이름을 적으세요.`,
      noTargets: '복제할 URL 이 없습니다.',
      next: '다음',
      pickParent: '저장소들을 복제할 상위 폴더 선택',
      confirmTitle: (n: number) => `저장소 ${formatNumber(n)}개 복제`,
      confirmNote:
        '이미 있는 폴더는 건너뜁니다. 한 번에 2개씩 복제하고, 끝나면 이 폴더를 폴더 탭으로 엽니다.',
      group: (n: number) => `대상 (${formatNumber(n)}개)`,
      target: (name: string, url: string) => `${name} ← ${url}`,
      noneChecked: '복제할 저장소를 하나 이상 체크하세요.',
    },
  },
  init: {
    title: '새 저장소',
    name: '폴더 이름',
    branch: '기본 브랜치',
    template: '.gitignore 템플릿',
    none: '없음',
    pickParent: '새 저장소를 만들 상위 폴더 선택',
    button: '만들기',
  },
  folder: {
    localDeletion: {
      menu: '로컬 브랜치 삭제…',
      title: (name: string) => `로컬 브랜치 삭제: ${name}`,
      message:
        '선택한 저장소의 로컬 브랜치를 삭제합니다. 원격 브랜치는 유지합니다. 다른 워크트리에서 사용 중인 브랜치는 삭제하지 않습니다. 병합되지 않은 브랜치는 한 번 더 확인한 뒤 강제로 삭제할 수 있습니다. 저장소별 결과를 표시합니다.',
      current: '현재 사용 중인 브랜치입니다.',
      noneEligible: '삭제할 수 있는 저장소가 없습니다. 각 저장소의 사유를 확인하세요.',
      confirm: '선택한 로컬 브랜치 삭제',
      forceTitle: (name: string) => `병합되지 않은 브랜치를 강제로 삭제할까요? ${name}`,
      forceMessage: (count: number) =>
        `아래 저장소 ${count}개의 브랜치에는 병합되지 않은 커밋이 있어 삭제하지 않았습니다. 강제로 삭제하면 지우기 전에 저장소마다 백업을 만들고, 앱의 백업 묶음에서 30일 동안 되살릴 수 있습니다. 확인한 뒤 브랜치가 바뀐 저장소는 삭제하지 않습니다.`,
      forceConfirm: '모두 강제 삭제',
    },
    integration: {
      pendingEditor: '저장하지 않은 편집 내용 또는 저장 중인 파일이 있습니다.',
      editorChanged: '편집 내용의 저장이 끝난 뒤 대상을 다시 확인하고 실행하세요.',
      noneEligible: '실행할 수 있는 저장소가 없습니다. 각 저장소의 사유를 확인하세요.',
      result: (
        done: number,
        prepared: number,
        conflicts: number,
        skipped: number,
        failed: number,
      ) =>
        `완료 ${done} · 커밋 대기 ${prepared} · 충돌 ${conflicts} · 건너뜀 ${skipped} · 실패 ${failed}`,
      mergeMenu: (source: string) => `${source} → 현재 브랜치 일괄 병합…`,
      rebaseMenu: (source: string) => `현재 브랜치를 ${source} 위로 일괄 리베이스…`,
      mergeTitle: (source: string) => `${source} 일괄 병합`,
      rebaseTitle: (source: string) => `${source} 위로 일괄 리베이스`,
      mergeDirection: (name: string, source: string, current: string) =>
        `${name}: ${source} → ${current}`,
      rebaseDirection: (name: string, current: string, source: string) =>
        `${name}: ${current} → ${source} 위로`,
      partialResults:
        '저장소별로 실행합니다. 충돌·실패가 발생한 저장소는 멈추고 다른 저장소는 계속 처리합니다. 이미 완료된 작업은 유지됩니다.',
      mergeExplanation: '선택한 브랜치를 각 저장소의 현재 브랜치에 병합합니다.',
      rebaseWarning:
        '각 저장소의 현재 브랜치 커밋을 선택한 브랜치 위에 다시 작성합니다. 실행 전에 현재 브랜치를 백업합니다.',
      remoteSnapshot: '원격 브랜치는 마지막 Fetch로 받은 내용을 사용합니다.',
      mode: '병합 방식',
      defaultMode: '기본 병합 (가능하면 fast-forward)',
      squashNotice:
        'Squash는 변경 내용을 스테이징하고 멈춥니다. 내용을 검토한 뒤 각 저장소에서 커밋하세요.',
      noBranch: '현재 브랜치 없음',
      incomplete: '상태를 확인할 수 없습니다.',
      previewFailed: '병합·리베이스 대상을 확인하지 못했습니다.',
      mergeRun: '선택한 저장소 병합',
      rebaseRun: '선택한 저장소 리베이스',
      conflicts: '충돌로 중단됨 — 충돌 해결 후 계속하거나 중단하세요',
      squashed: '변경 준비됨 — 별도 커밋 필요',
    },
    // 폴더 push 가 거부된 저장소 (원격에 새 커밋): 방식과 저장소를 고르면 합친 뒤 다시 push 한다. 방식의 설명·보관 안내는
    // 저장소 탭의 거부 대화상자와 같은 글자(`dialog.pullMergeNote` 등)를 쓴다
    pushRejected: {
      title: (n: number) => `푸시가 거부된 저장소 ${n}개`,
      message:
        '원격에 새 커밋이 있습니다. 합칠 방식을 선택하면 체크한 저장소에서 합친 뒤 이어서 푸시합니다. 충돌이 나거나 실패한 저장소는 푸시하지 않고 다른 저장소는 계속합니다. 이미 푸시한 저장소는 다시 푸시하지 않습니다.',
      mode: '합칠 방식',
      mergeCommits: (n: number) => `로컬 병합 커밋 ${n}개`,
      uncommitted: '커밋하지 않은 변경 있음',
      rebaseNotice: (names: string) =>
        `리베이스하면 로컬 병합 커밋이 사라지고 한 줄 이력이 됩니다 (${names})`,
      run: '합치고 푸시',
      rejected: '원격에 새 커밋이 있어 거부됨',
      rejectedAgain: '합쳤지만 원격에 새 커밋이 또 있어 거부됨',
      notPushed: '합쳤지만 푸시하지 못함',
      restoreConflicts: '합쳤지만 보관한 변경을 되돌리다 충돌이 남',
    },
    title: (name: string) => `${name} 대시보드`,
    repos: (n: number) => `저장소 ${n}개`,
    refresh: '새로고침',
    // 대시보드 필터 (하나만 고른다): 보낼 것 있음 = 앞섬 1 이상, 업스트림 없음 = branch 는 있는데 업스트림이 없음
    filter: {
      all: '전체',
      changed: '변경 있음',
      behind: '뒤처짐',
      ahead: '보낼 것 있음',
      noUpstream: '업스트림 없음',
      stashed: '스태시 있음',
      inProgress: '진행 중',
    },
    branchFilter: '현재 브랜치 검색',
    clearBranchFilter: '브랜치 검색어 지우기',
    exactBranch: '정확히 일치',
    columns: {
      name: '저장소',
      kind: '종류',
      branch: '브랜치',
      changed: '변경',
      sync: '앞섬 / 뒤처짐',
      stash: '스태시',
      stashTip: '스태시 항목 수. 워크트리는 주 저장소와 스태시 목록을 함께 써서 같은 수가 보입니다',
      op: '진행 중',
      lastFetch: '마지막 원격 정보 확인',
    },
    kind: {
      standalone: '',
      worktree: '워크트리',
      submodule: '서브모듈',
    },
    // 개요 표의 앞섬/뒤처짐 칸: 칩의 보조 기술 이름과 칸 툴팁
    sync: {
      upstream: '업스트림',
      toPush: (n: number) => `보낼 커밋 ${n}개`,
      toPull: (n: number) => `받을 커밋 ${n}개`,
      compared: (upstream: string, detail: string) => `${upstream} 기준 ${detail}`,
      even: (upstream: string) => `${upstream} 기준 차이 없음`,
      diverged: (upstream: string, ahead: number, behind: number) =>
        `${upstream} 기준 보낼 커밋 ${ahead}개, 받을 커밋 ${behind}개 (갈라짐)`,
    },
    never: '없음',
    empty: '하위 저장소가 없습니다.',
    noMatches: '필터에 맞는 저장소가 없습니다. 상태 필터와 브랜치 검색어를 확인하세요.',
    // 저장소가 하나도 없는 일반 폴더 탭: 트리 안내 줄·빈 에디터 공간·저장소 만들기
    plain: {
      title: '저장소가 아닌 폴더입니다.',
      hint: '왼쪽 트리에서 파일을 열거나 빠른 열기를 사용하세요.',
      initHere: '여기에 저장소 만들기…',
      initTitle: '여기에 저장소 만들기',
      gitignoreKept: '이미 .gitignore 가 있어 템플릿을 고를 수 없습니다.',
      createdNotOpened: '저장소는 만들었지만 열지 못했습니다.',
      // 루트가 저장소가 된 뒤 (git init 등)
      became: '저장소가 되었습니다.',
      reopen: '저장소로 다시 열기',
    },
    openHint: '더블클릭으로 열기',
    // 개요 표의 체크박스 (프로젝트 트리 선택과 한 상태, PT-07)
    selectAll: '보이는 저장소 모두 고르기',
    selectRepo: (name: string) => `${name} 고르기`,
    refreshedAt: (t: string) => `갱신 ${t}`,
    // 개요 탭에서 Commit 도구 창을 여는 진입점 (W14: 통합 변경 보기가 Commit 도구 창으로 옮겨 갔다)
    openCommitTool: '커밋 도구 창 열기',
    timeline: {
      branchesTooNarrow: '도구 창이 좁아 브랜치 목록을 접었습니다.',
      resizeBranches: '브랜치 목록 폭 조절',
      hideRemotes: '원격 숨기기',
      rows: (n: number) => `커밋 ${n}개`,
      // 필터(텍스트·branch·작성자·날짜·저장소 범위)가 걸린 결과의 행 수
      matched: (n: number) => `${n}개 일치`,
      truncated: (n: number) => `저장소당 최근 ${n}개만 표시`,
      // 필터가 걸렸을 때의 잘림: 걸러진 결과가 저장소당 상한을 넘었다 (W16 계약)
      truncatedFiltered: (n: number) => `일치하는 커밋이 저장소당 ${n}개를 넘어 최근 ${n}개만 표시`,
      truncatedRepos: (names: string) => `잘린 저장소: ${names}`,
      openInRepo: '저장소 탭으로 열기',
      // 행 우클릭 (LG-09): 그 행의 저장소 하나로 범위를 좁힌다 / 이미 그 저장소만 보고 있으면 범위를 푼다
      onlyThisRepo: '이 저장소만 보기',
      allRepos: '모든 저장소 보기',
      resizeDetail: '변경 파일·상세 폭 조절',
      empty: '커밋이 없습니다.',
      // 필터 결과 없음 상태 (LG-11): 건 조건을 보이고 한 번에 지우는 단추
      noMatch: '필터와 일치하는 커밋이 없습니다.',
      clearFilters: '필터 지우기',
      loading: '불러오는 중…',
      failed: (msg: string) => `타임라인을 읽지 못했습니다: ${msg}`,
      retry: '다시 시도',
      // 일부 저장소 실패 (LG-11): 나머지 저장소의 로그는 그대로 보인다
      partialFailed: (n: number, names: string) => `저장소 ${n}개를 읽지 못했습니다: ${names}`,
      // 로그 밖에서 고른 커밋(blame·이력 해시, 상세의 부모)이 현재 로그에 없을 때 (W19). 상세는 그대로 보인다
      revealFiltered: '선택한 커밋은 현재 필터가 적용된 로그에 없습니다.',
      revealAbsent: '선택한 커밋은 현재 로그에 없습니다.',
      revealAbsentTitle:
        '보기 옵션(첫 부모만·병합 커밋 제외)이나 저장소마다 읽는 커밋 수의 상한 때문에 로그에 없을 수 있습니다.',
      revealClear: '필터 지우고 보기',
      inRepos: (names: string) => `(${names})`,
      // 브랜치 트리로 건 로그 범위 (BT-03)
      moreBranches: (first: string, more: number) => `${first} 외 ${more}개`,
      // 브랜치 트리의 checkout (BT-07): 대상 저장소를 체크 목록으로 확인받는다
      checkoutTitle: (name: string) => `브랜치 전환: ${name}`,
      checkoutTargets: (n: number) =>
        `이 브랜치가 있는 저장소 ${n}개 중 체크한 저장소에서 전환합니다.`,
      checkoutTracking:
        '원격 브랜치를 먼저 가져온 뒤 이 원격을 추적하는 같은 이름의 로컬 브랜치로 전환합니다. 로컬 브랜치가 없으면 가져온 커밋에서 새로 만들고, 뒤처져 있으면 fast-forward 로 최신으로 맞춥니다. 갈라졌거나 앞서 있으면 그대로 두고 전환합니다. 이미 그 브랜치인 저장소를 체크하면 최신으로 업데이트합니다. 같은 이름의 로컬 브랜치가 이 원격을 추적하지 않는 저장소와 가져오지 못한 저장소는 전환하지 않습니다',
      // 브랜치 트리의 "여기서 새 branch…": 그 브랜치를 시작점으로 만든다. 대상 저장소를 체크 목록으로 확인받는다
      newBranchFromTitle: (start: string) => `새 브랜치: ${start}에서`,
      newBranchFromTargets: (n: number) =>
        `이 브랜치가 있는 저장소 ${n}개 중 체크한 저장소에 만듭니다`,
      checkoutCurrent: (repo: string) => `${repo} (현재 브랜치)`,
      // 브랜치 트리의 이름 변경 (로컬 branch): 새 이름과 대상 저장소를 체크 목록으로 확인받는다
      renameTitle: (name: string) => `브랜치 이름 변경: ${name}`,
      renameTargets: (n: number) =>
        `이 브랜치가 있는 저장소 ${n}개 중 체크한 저장소에서 이름을 바꿉니다. 새 이름이 이미 있는 저장소는 건너뜁니다`,
      renameSame: '지금 이름과 같습니다.',
      batchFailed: '일괄 작업을 실행하지 못했습니다.',
    },
    batch: {
      selected: (n: number) => `선택 ${n}개`,
      allRepos: (n: number) => `전체 ${n}개`,
      hidden: (n: number) => `필터로 숨김 ${n}개`,
      unknown: (n: number) => `상태 미확인 ${n}개`,
      showTargets: '목록 보기',
      hideTargets: '목록 닫기',
      targetDialog: {
        title: 'Pull 대상 확인',
        visible: (n: number) => `보이는 ${n}개만 Pull`,
        total: (n: number) => `대상 ${n}개 모두 Pull`,
        outside: '표 밖',
        history: '작업 기록에서 보기',
        expired: '폴더가 닫혔거나 작업 기록이 삭제되었습니다.',
      },
      keepVisible: '보이는 선택만 남기기',
      // 확인창과 툴팁에 쓰는 대상 표기: 수와 저장소 이름
      targets: (scope: string, names: string) => `${scope}: ${names}`,
      withScope: (label: string, scope: string) => `${label} (${scope})`,
      none: '선택 해제',
      fetch: 'Fetch',
      pull: 'Pull',
      push: 'Push',
      branch: '브랜치 만들기…',
      checkout: '브랜치 전환…',
      worktree: '워크트리 만들기…',
      branchTitle: '선택 저장소마다 브랜치 만들기',
      branchName: '브랜치 이름',
      branchCheckout: '생성 후 브랜치 전환',
      checkoutTitle: '선택한 저장소의 브랜치 전환',
      worktreeTitle: '저장소마다 워크트리 만들기',
      worktreeBranch: '브랜치',
      worktreeRoot: '워크트리를 만들 폴더 (저장소 이름별 하위 폴더)',
      worktreeCreate: '새 브랜치로 만들기',
      // 일괄 push 체크 목록 (WS-09, W14·W19): 올라갈 commit 이 있는 저장소만 체크할 수 있고, 체크한 저장소에만 push
      // 한다. 건너뛸 저장소는 같은 목록에 꺼진 칸과 사유로 보인다 (코어의 건너뛰기 규칙을 미리 보인다)
      pushTitle: '푸시',
      pushCount: (n: number, total: number) => `저장소 ${total}개 중 ${n}개 선택`,
      pushRepo: '저장소',
      pushLocal: '로컬 브랜치',
      pushDestination: '원격 브랜치',
      pushStatus: '상태',
      pushReplace: '업스트림 변경',
      pushPublish: '신규 게시',
      pushSynced: '최신 상태',
      pushApprove: (n: number) =>
        `선택한 저장소 ${n}개의 업스트림을 표시된 원격 브랜치로 변경합니다.`,
      pushNone: '보낼 커밋이 있는 저장소가 없습니다.',
      // 줄의 글자는 저장소 옆의 현재 브랜치와 보낼 곳이다. 대상은 git 설정이 정한 실제 push 대상이고(꺼진 줄은 업스트림),
      // 정하지 못하면 화살표가 없다. 나머지(커밋 수·사유)는 옆의 흐린 보조 글자다
      pushDirection: (name: string, branch: string, target: string) =>
        `${name}: ${branch} → ${target}`,
      pushBranch: (name: string, branch: string) => `${name}: ${branch}`,
      pushCommits: (n: number) => `커밋 ${n}개`,
      // 업스트림에 있고 내게 없는 커밋 (마지막으로 받은 원격 정보 기준). 보낼 곳이 업스트림과 같을 때만 보인다
      pushIncoming: (n: number) => `받을 커밋 ${n}개`,
      pushIncomingNote:
        '받을 커밋이 있는 저장소는 푸시가 거부될 수 있습니다. 거부되면 합칠 방식을 묻습니다.',
      pushDiffers: (upstream: string) => `업스트림과 다름 (${upstream})`,
      pushTargetUnknown: (upstream: string | null) =>
        upstream === null ? '대상 확인 불가' : `대상 확인 불가 (업스트림 ${upstream})`,
      // 업스트림이 없는 브랜치 (사용자 결정 "origin 자동 + 예외만 선택"): origin 이 있으면 그것을 새 업스트림으로 보이고,
      // origin 이 없으면 바로 아래 고르는 칸에서 원격을 고른다 (원격이 하나뿐이면 미리 골라 둔다)
      pushSetsUpstream: '업스트림 새로 지정',
      pushChooseBelow: '원격 선택',
      pushRemote: (name: string) => `${name}: 보낼 원격`,
      pushRemoteNone: '고르지 않음 (건너뜀)',
      pushRemoteNote:
        'origin이 없어 고른 원격에 같은 이름의 브랜치를 만듭니다. 고르지 않으면 건너뜁니다.',
      pushPublishNote:
        '업스트림이 없는 브랜치는 원격에 같은 이름으로 만들고 업스트림으로 지정합니다.',
      // 꺼진 칸의 사유 (요약을 아직 못 읽었거나 읽지 못한 저장소)
      unknownState: '상태를 아직 모름',
      noUpstream: '업스트림 없음',
      nothingToPush: '보낼 커밋 없음',
      upstreamGone: '원격에 업스트림 브랜치가 없음',
      detached: '분리된 HEAD',
      noRemotes: '원격 없음',
      excluded: '제외됨 (폴더 설정)',
      // 저장소 체크 목록의 묶음 제목과, 하나도 체크하지 않았을 때 확인을 끄는 사유 (W19 — push·checkout·새 branch)
      repoGroup: (n: number) => `대상 저장소 ${n}개`,
      noneChecked: '체크한 저장소가 없습니다.',
      // 일괄 pull 의 툴팁: 방식과 건너뛰는 저장소
      pullTip: (mode: string) =>
        `${mode} · 커밋하지 않은 변경·진행 중인 작업·업스트림이 없는 저장소는 건너뜁니다`,
      running: (label: string, phase: string) => (phase ? `${label}: ${phase}` : label),
      result: (s: number, k: number, f: number) => `성공 ${s} · 건너뜀 ${k} · 실패 ${f}`,
      // push 가 업스트림이 없던 브랜치를 게시한 결과: 성공 중 업스트림을 새로 지정한 수를 따로 보인다
      resultPublished: (s: number, published: number, k: number, f: number) =>
        `성공 ${s} (업스트림 새로 지정 ${published}) · 건너뜀 ${k} · 실패 ${f}`,
      upstreamSet: (target: string) => `업스트림 새로 지정: ${target}`,
      // 일괄 작업 취소: 시작하지 않은 저장소는 취소됨, 실행 중인 fetch·push 는 멈춘다. 취소됨은 건너뜀·실패와 따로 센다
      cancel: '일괄 작업 취소',
      cancelTip:
        '일괄 작업 취소 — 아직 시작하지 않은 저장소는 건너뛰고, 실행 중인 fetch·push는 멈춥니다. 그 밖의 실행 중 작업은 끝까지 둡니다',
      cancelling: '취소하는 중…',
      cancelledState: '취소됨',
      withCancelled: (summary: string, n: number) => `${summary} · 취소됨 ${formatNumber(n)}`,
      // pull·branch 업데이트처럼 branch 를 옮기는 작업의 요약 (BR-09): 성공을 갱신·이미 최신으로 나눈다. `done` 은 옮긴 것을
      // 알 수 없는 성공 (0 이면 빠진다)
      resultMoved: (updated: number, upToDate: number, done: number, k: number, f: number) =>
        [
          `갱신 ${updated}`,
          `이미 최신 ${upToDate}`,
          ...(done > 0 ? [`완료 ${done}`] : []),
          `건너뜀 ${k}`,
          `실패 ${f}`,
        ].join(' · '),
      openWorktrees: '만든 워크트리 폴더를 열까요?',
      openWorktreesRun: '폴더 열기',
      // 편집기 초안 확인: 작업 트리 파일을 바꾸는 일괄 작업(pull·checkout·branch 업데이트·스태시 등)은 대상 저장소에
      // 저장하지 않은(또는 저장 중인) 편집이 있으면 실행하지 않는다
      draftsBlockedTitle: '저장하지 않은 편집이 있어 일괄 작업을 실행하지 않았습니다.',
      draftsBlocked: (names: string) => `${names}: 편집 내용의 저장이 끝난 뒤 다시 실행하세요.`,
      draftsNote: (names: string) =>
        `저장하지 않은 편집이 있는 저장소: ${names}. 저장이 끝난 뒤 실행하세요.`,
      ok: '완료',
      // 성공했지만 알릴 사유가 있다 (원격 브랜치 전환이 갈라짐·앞섬으로 업데이트하지 않고 전환했을 때)
      okWithNote: (note: string) => `완료 · ${note}`,
      skipped: '건너뜀',
      failed: '실패',
      // 일괄 스태시 (셋째 묶음 G): 저장은 변경이 있는 저장소마다 한 묶음으로, 꺼내기는 그 묶음의 스태시를 저장소마다 찾아
      // 적용한 뒤 지운다. 충돌이 나면 그 저장소의 스태시는 남긴다
      stashSave: '스태시 저장…',
      stashPop: '스태시 꺼내기…',
      stashSaveTitle: '저장소마다 변경을 스태시로 저장',
      stashSaveMessage: (scope: string) =>
        `${scope}. 커밋하지 않은 변경이 있는 저장소마다 한 묶음으로 저장합니다. 변경이 없거나 진행 중인 작업이 있는 저장소는 건너뜁니다.`,
      stashUntrackedNote: '일괄 Pull·브랜치 전환은 미추적 파일 때문에 건너뛰지 않습니다',
      stashSaveRun: '저장',
      stashPickTitle: '꺼낼 일괄 스태시 고르기',
      stashPickMessage: '최근 묶음부터 보입니다. 고른 묶음의 스태시를 저장소마다 꺼냅니다.',
      stashPickNext: '다음',
      stashBatch: '묶음',
      stashBatchOption: (name: string, repos: number, time: string) =>
        `${name} — 저장소 ${formatNumber(repos)}개 · ${time}`,
      stashBatchUnnamed: (id: string) => `메시지 없음 (${id})`,
      stashPopTitle: (name: string) => `일괄 스태시 꺼내기: ${name}`,
      stashPopMessage:
        '체크한 저장소마다 이 묶음의 스태시를 적용하고 지웁니다. 충돌이 나면 그 저장소의 스태시는 지우지 않고 남깁니다.',
      stashPopRepo: (name: string, index: number, branch: string | null) =>
        branch === null ? `${name}: stash@{${index}}` : `${name}: stash@{${index}} (${branch})`,
      stashPopRun: '꺼내기',
      stashNone: '꺼낼 일괄 스태시가 없습니다.',
      stashBatchGone: '이 묶음의 스태시가 더 이상 남아 있지 않습니다.',
      stashListFailed: '일괄 스태시 목록을 읽지 못했습니다.',
      // 커밋하지 않은 변경으로 건너뛴 저장소가 있을 때 결과 알림 끝에 붙는 안내 (pull·브랜치 전환·업데이트)
      dirtyHint: (n: number) =>
        `커밋하지 않은 변경으로 건너뛴 저장소 ${formatNumber(n)}개 — '스태시 저장…' 후 다시 실행하고, 끝나면 '스태시 꺼내기…'로 되돌리세요`,
    },
    settings: {
      // 폴더 설정 대화상자 (W12: 개요의 설정 보기를 옮겼다)
      title: '폴더 설정',
      open: '폴더 설정…',
      close: '닫기',
      exclude: '일괄 작업에서 뺄 저장소 이름 (쉼표로 구분)',
      pullMode: '일괄 Pull 방식',
      ffOnly: '이력 분기 없이 반영 (ff-only)',
      rebase: '리베이스',
      merge: '병합',
      concurrency: '동시 실행 수 (1~16)',
      autoRefresh: '자동 갱신 간격 (초, 0 = 끔)',
      worktreeRoot: '기본 워크트리 폴더',
      save: '저장',
      saved: '저장됨',
    },
    // Git 도구 창의 작업 기록 탭 (폴더 탭): 일괄 작업·commit·자동 fetch 의 결과를 끝난 시각과 함께 쌓는다
    history: {
      title: '작업 기록',
      count: (n: number) => `${formatNumber(n)}개`,
      empty:
        '이 폴더의 일괄 작업(원격 정보 가져오기·원격 변경 가져오기·푸시·커밋 등)과 자동 원격 정보 가져오기 결과가 끝난 시각과 함께 여기에 쌓입니다. 폴더 탭을 닫으면 사라집니다',
      clear: '기록 지우기',
      autoFetch: '자동 원격 정보 가져오기',
      autoFetchSummary: (updated: number, failed: number) =>
        `저장소 ${formatNumber(updated)}개 갱신 · 실패 ${formatNumber(failed)}`,
      // 같은 실패가 이어진 자동 fetch 를 한 줄로 합친 횟수
      repeat: (n: number) => `×${formatNumber(n)}`,
      repeatTip: (n: number) => `같은 결과가 ${formatNumber(n)}번 이어졌습니다.`,
      notRun: '실행하지 못함',
      // 실패하거나 취소된 저장소만 다시 실행 (작업 기록 줄의 단추)
      retryFailed: (n: number) => `실패한 저장소만 다시 실행 (${formatNumber(n)}개)`,
      retryDirectTip: '실패하거나 취소된 저장소에서 같은 작업을 바로 다시 실행합니다',
      retryConfirmTip: '실패하거나 취소된 저장소로 좁혀 같은 확인 창을 다시 엽니다',
      // 일괄 스태시 저장 줄의 단추: 그 묶음을 꺼내는 확인 창을 연다
      popBatch: '이 묶음 꺼내기',
      popBatchTip: '이 일괄 저장으로 만든 스태시를 저장소마다 꺼냅니다 (확인 창이 열립니다)',
      // 실행하지 못한 일괄 작업의 라벨 (성공·부분 실패는 코어가 준 라벨을 쓴다)
      ops: {
        fetch: '일괄 원격 정보 가져오기',
        pull: '일괄 원격 변경 가져오기',
        push: '일괄 푸시',
        createBranch: '일괄 브랜치 만들기',
        checkout: '일괄 브랜치 전환',
        checkoutRemote: '일괄 브랜치 전환',
        worktree: '일괄 워크트리',
        updateBranch: '일괄 업데이트',
        renameBranch: '일괄 이름 바꾸기',
        merge: '일괄 병합',
        rebase: '일괄 리베이스',
        deleteRemoteBranch: '일괄 원격 브랜치 삭제',
        deleteBranch: '로컬 브랜치 일괄 삭제',
        deleteLocalBranches: '일괄 로컬 브랜치 강제 삭제',
        forceDeleteBranch: '로컬 브랜치 강제 삭제',
        stashPush: '일괄 스태시 저장',
        stashPop: '일괄 스태시 꺼내기',
        commit: '일괄 커밋',
        amend: '일괄 커밋 합치기',
        runCommand: '일괄 명령 실행',
        pullPush: '일괄 합치고 푸시',
      },
    },
    // 선택한 저장소들에 git 명령 실행 (MR-14): 개요 일괄 줄의 단추, 입력 창, 위험 확인, 작업 기록의 저장소별 출력
    command: {
      button: '명령 실행…',
      title: 'git 명령 실행',
      note: '저장소마다 그 폴더에서 git 을 실행합니다. 셸을 거치지 않으므로 파이프·리디렉션·여러 명령은 쓸 수 없습니다.',
      label: 'git 명령',
      placeholder: 'git status -sb',
      run: '실행',
      errors: {
        empty: 'git 다음에 실행할 명령을 입력하세요.',
        unclosedQuote: '따옴표가 닫히지 않았습니다.',
        shellSyntax: '파이프·리디렉션·여러 명령·변수는 쓸 수 없습니다. git 명령 하나만 실행합니다.',
      },
      // 입력 창 아래의 경고 한 줄과, 실행 전에 한 번 더 묻는 확인 창
      dangerNotice: (reasons: string) => `주의: ${reasons}. 실행하기 전에 한 번 더 확인합니다.`,
      dangerTitle: '되돌리기 어려울 수 있는 명령',
      dangerMessage: (command: string, targets: string) =>
        `${command}\n${targets}\n그래도 실행할까요?`,
      dangerRun: '그래도 실행',
      danger: {
        discardChanges: '커밋하지 않은 변경이나 추적하지 않는 파일, 스태시를 버릴 수 있습니다',
        forcePush: '원격 브랜치를 강제로 덮어쓸 수 있습니다',
        remoteDelete: '원격의 브랜치·태그를 지울 수 있습니다',
        deleteRefs: '브랜치·태그·설정·객체를 지울 수 있습니다',
        rewriteHistory: '커밋 이력을 다시 씁니다',
        runsProgram: '외부 프로그램이나 셸 명령을 실행합니다',
        otherPath: '다른 경로를 대상으로 합니다 (모든 저장소에서 같은 곳에 실행됩니다)',
        unknownCommand: '알 수 없는 명령이나 별칭이라 무엇을 하는지 확인할 수 없습니다',
      },
      // 작업 기록의 저장소별 결과
      exit: (code: number) => `종료 코드 ${formatNumber(code)}`,
      noExit: '종료 코드 없음 (신호 또는 취소)',
      elapsed: (ms: number) =>
        ms < 1000 ? `${formatNumber(ms)}ms` : `${(ms / 1000).toFixed(1)}초`,
      stdout: '표준 출력',
      stderr: '표준 오류',
      noOutput: '출력 없음',
      stdoutTruncated: '출력이 너무 길어 앞 1 MiB 까지만 남겼습니다.',
      stderrTruncated: '앞부분이 잘렸을 수 있습니다 (끝 64 KiB 까지 남깁니다).',
      showOutput: '출력 보기',
      hideOutput: '출력 숨기기',
      copy: '출력 복사',
      copyAll: '모든 저장소 출력 복사',
      outputsDropped: '오래된 기록이라 출력은 지웠습니다.',
    },
  },
  submodule: {
    superproject: '↑ 상위 저장소',
    updateRecursive: '재귀 업데이트',
    open: '열기',
    updateRemote: '추적 브랜치 최신으로 (update --remote)',
    setBranch: '추적 브랜치 지정…',
    setBranchTitle: (p: string) => `${p} 추적 브랜치`,
    setBranchHint: '비우면 추적 브랜치를 해제합니다 (기본 HEAD)',
    branch: '브랜치',
    remove: '제거…',
    removeTitle: (p: string) => `서브모듈 ${p}를 제거할까요?`,
    removeMessage:
      'deinit → rm → .git/modules 삭제 순서로 삭제합니다. 제거는 스테이징되며 커밋은 직접 합니다.',
    removeConfirm: '제거',
    add: '서브모듈 추가…',
    addTitle: '서브모듈 추가',
    url: 'URL',
    path: '경로',
    sync: 'URL 동기화 (sync)',
    batch: '일괄 동기화…',
    batchTitle: '서브모듈 일괄 작업',
    batchOp: '작업',
    batchPrune: '원격 정보 가져올 때 --prune 적용',
    pointerLog: (n: number) => `서브모듈 커밋 ${n}개`,
    pointerReversed: '(되돌림)',
    pointerMissing: '서브모듈에 그 커밋이 없어 목록을 만들 수 없습니다 (update 필요)',
    sides: { base: '공통 조상', ours: '우리 쪽', theirs: '상대 쪽' },
    status: {
      notInitialized: '미초기화',
      clean: '',
      mismatch: '커밋 다름',
      dirty: '변경 있음',
      conflict: '충돌',
    },
  },
  conflict: {
    title: '충돌 해결',
    remaining: (n: number) => (n === 0 ? '남은 충돌 없음' : `남은 충돌 ${n}`),
    prev: '이전',
    next: '다음',
    allOurs: '왼쪽 전체 적용',
    allTheirs: '오른쪽 전체 적용',
    // 충돌 블록 위 버튼 줄 (CF-08): 양쪽을 다 넣기(ours 먼저·theirs 먼저), 고른 것을 미해결로 되돌리기
    pickBoth: '둘 다',
    pickBothReversed: '둘 다 (반대 순서)',
    pickUndo: '되돌리기',
    hideBase: '기준 숨기기',
    markersLeft: (lines: readonly number[]) =>
      `충돌 마커가 남아 있습니다 (${lines.slice(0, 5).join(', ')}줄)`,
    save: '저장 후 스테이징',
    saveDirty: '저장 후 스테이징 *',
    saveAnyway: '그래도 저장',
    draftRestored: '편집하던 내용을 복원했습니다.',
    discardDraft: '처음부터',
    externallyResolved: (path: string) =>
      `${path} 충돌이 밖에서 해결되어 저장하지 않은 편집을 버렸습니다.`,
    // 이 세션의 작업 명령으로 충돌이 사라져 초안을 버렸을 때 (W19 — 사유를 "밖에서 해결" 과 가른다)
    droppedByAbort: (path: string) => `작업을 중단해 ${path}의 저장하지 않은 편집을 버렸습니다.`,
    droppedBySkip: (path: string) => `커밋을 건너뛰어 ${path}의 저장하지 않은 편집을 버렸습니다.`,
    droppedByContinue: (path: string) =>
      `작업을 이어 가며 ${path}의 충돌이 사라져 저장하지 않은 편집을 버렸습니다.`,
    result: '결과',
    back: '목록으로',
    continueTitle: '편집하던 내용이 있습니다.',
    continueMessage:
      '작업 트리의 파일이 Git의 자동 병합 결과와 다릅니다. 그 내용을 이어서 편집할까요, 아니면 처음부터 다시 할까요?',
    continueYes: '이어서',
    continueFresh: '처음부터',
    kind: {
      bothModified: '양쪽 수정',
      bothAdded: '양쪽 추가',
      bothDeleted: '양쪽 삭제',
      addedByUs: '우리가 추가',
      addedByThem: '상대가 추가',
      deletedByUs: '우리가 삭제',
      deletedByThem: '상대가 삭제',
    },
    binary:
      '텍스트로 편집할 수 없는 파일입니다 (바이너리·UTF-8이 아닌 파일·심볼릭 링크). 사용할 쪽을 선택하세요.',
    submodule: '서브모듈 충돌은 사용할 커밋을 선택하세요.',
    deleteConflict: (side: string) =>
      `${side} 쪽에서 파일을 삭제했습니다. 남길지 지울지 선택하세요.`,
    pickOurs: (label: string) => `${label} 쪽 사용`,
    pickTheirs: (label: string) => `${label} 쪽 사용`,
    keepFile: '파일 남기기',
    deleteFile: '파일 삭제',
    unresolveRemake: '충돌 상태로 되돌리기 (자동 병합 다시)',
    unresolveKeep: '충돌 상태로 되돌리기 (작업 트리 유지)',
    resolved: '해결됨 (스테이징됨)',
    loading: '불러오는 중…',
  },
  palette: {
    placeholder: '명령 검색…',
    empty: '일치하는 명령이 없습니다.',
    groups: {
      repo: '저장소',
      sync: '동기화',
      branch: '브랜치',
      view: '보기',
      external: '외부 앱',
      app: '앱',
    },
  },
  actions: {
    reword: '커밋 메시지 수정',
    copyHash: '커밋 해시 복사',
    searchNext: '다음 검색 결과',
    searchPrevious: '이전 검색 결과',
    showDiff: '파일 변경 내용 열기',
    // diff 의 다음/이전 변경 덩어리 (J — `@@` 구간이 아니라 빨강·초록 줄 묶음 단위, 동작 id 는 옛 이름 그대로)
    nextHunk: '다음 변경',
    previousHunk: '이전 변경',
    commitPrepare: '커밋 준비',
    commitExecute: '커밋 실행',
    stage: '스테이징',
    unstage: '스테이징 해제',
    // 다음 미리보기에 자리를 내주지 않게 한다 (탭 고정과 다르다)
    pin: '미리보기 탭 유지',
    toggleEditorTabPin: '편집기: 탭 고정/해제',
    moveEditorTabLeft: '편집기: 탭 왼쪽으로 옮기기',
    moveEditorTabRight: '편집기: 탭 오른쪽으로 옮기기',
    // 편집기 분할 (R3): 지금 편집기 그룹의 탭에 대고 실행한다
    splitRight: '편집기: 오른쪽으로 분할',
    moveToOppositeGroup: '편집기: 다른 쪽 그룹으로 옮기기',
    unsplit: '편집기: 분할 해제',
    focusOtherGroup: '편집기: 다른 쪽 그룹으로 이동',
    renameBranch: '브랜치 이름 변경',
    checkoutBranch: '브랜치 전환',
    openRepo: '폴더 열기…',
    clone: '저장소 복제…',
    init: '새 저장소…',
    closeTab: '탭 닫기',
    nextTab: '다음 탭',
    prevTab: '이전 탭',
    togglePinTab: '상단 탭 고정/해제',
    moveTabLeft: '상단 탭 왼쪽으로 옮기기',
    moveTabRight: '상단 탭 오른쪽으로 옮기기',
    refresh: '새로고침',
    fetch: '원격 정보 가져오기 (모든 원격)',
    pull: '원격 변경 가져오기',
    push: '푸시',
    /** 모든 원격의 tag 상태를 확인한다 (TG-09) */
    checkRemoteTags: '원격 태그 확인',
    /** 태그 문서를 연다 (TG-10) */
    tagsDoc: '태그 관리',
    /** 태그 문서에서 로컬에만 있는 tag 를 모두 골라 push 를 준비한다 (TG-13) */
    pushAllTags: '모든 태그 푸시…',
    search: '커밋 검색',
    quickSwitch: '브랜치 전환…',
    createBranch: '브랜치 만들기…',
    stashSave: '스태시 저장',
    // 폴더 탭: 개요 일괄 줄의 "명령 실행…" (고른 저장소, 없으면 전부)
    runFolderCommand: '저장소에 git 명령 실행…',
    // 여러 저장소 한꺼번에 복제 (폴더 탭에서 열면 상위 폴더 선택 창이 그 폴더에서 열린다)
    cloneMany: '여러 저장소 복제…',
    // ⌘J = Git 도구 창의 콘솔 탭 (W19 폴더·W21 저장소 — 옛 아래 명령 로그 칸이 콘솔 탭이 됐다, 동작 id `view.log` 유지)
    toggleLog: 'Git 콘솔 열기/닫기',
    palette: '커맨드 팔레트',
    openEditor: '편집기에서 열기',
    openTerminal: '터미널에서 열기',
    reveal: '파일 탐색기에서 보기',
    // macOS 의 같은 동작 (`isMac()` 으로 고른다)
    revealFinder: 'Finder에서 보기',
    settings: '설정…',
    // mgit 명령을 PATH 의 폴더에 설치한다
    installCli: '터미널용 mgit 명령 설치…',
    // 새 버전을 확인하고 있으면 받아서 준비까지 한다 (branch 업데이트와 다르다)
    checkUpdate: '업데이트 확인',
    themeLight: '테마: 라이트',
    themeDark: '테마: 다크',
    themeSystem: '테마: 시스템',
    compare: '두 시점 비교…',
    // 두 탭 모두 로그 필터 바로 포커스 (W26 — 필터 바는 늘 보여 여닫지 않는다, 동작 id `view.graphFilter` 유지). 기본 키 없음
    graphFilter: '포커스: 로그 필터',
    terminal: '통합 터미널 열기/닫기',
    columns: '그래프 열 설정…',
    shortcuts: '단축키 설정…',
    repoSettings: '저장소 설정…',
    // 영역 단축키 (W27 정리 — 사이드바는 W25 에서 비었고, 그래프·상세는 W21 부터 두 탭 모두 Git 도구 창 로그 탭에 있다).
    // ⌘1·⌘0·⌘9 는 도구 창 키다 — 열고 포커스하고, 그 안에서 다시 누르면 숨긴다 (활성화 규칙)
    focusSidebar: '프로젝트 도구 창',
    // 프로젝트 도구 창을 열고 트리 위 이름 필터 칸으로 간다 (R1)
    projectFilter: '프로젝트 트리 이름 필터',
    focusEditor: '포커스: 편집기',
    // ⌘9: Git 도구 창 로그 탭의 로그 칸 (동작 id `view.focusGraph` 유지)
    focusGraph: 'Git 도구 창',
    focusDetail: '포커스: Git 로그 상세',
    toolCommit: '커밋 도구 창',
    // Pull Requests 도구 창 (W24): 제목은 호스팅 종류를 따른다 (GitLab 이면 Merge Requests)
    toolPullRequests: (title: string) => `${title} 도구 창`,
    dockMaximize: '아래 도구 창 최대화/복원',
    // ⇧Esc: 포커스가 든 도구 창, 아니면 마지막 활성 도구 창을 숨긴다 (왼쪽·아래 모두, 동작 id `view.dockHide` 유지)
    dockHide: '활성 도구 창 숨기기',
    accounts: '호스팅 계정…',
    profiles: '작성자 프로필…',
    sshKeys: 'SSH 키…',
    browseRemote: '원격 저장소 탐색…',
    // 개발·테스트 프로필에서만 팔레트에 보이는 그리기 자가 진단 (반응성 G)
    perfSelftest: '성능 자가 진단 실행 (개발용)',
  },
  credential: {
    title: {
      username: '사용자 이름',
      password: '비밀번호 / 토큰',
      passphrase: 'SSH 키 암호',
      other: '입력',
    },
    target: (t: string) => `대상: ${t}`,
    remember: 'OS 키체인에 저장',
    submit: '보내기',
    expired: (t: string) => `자격 증명 요청이 시간을 넘겨 취소됐습니다: ${t}`,
    forgotten: (t: string) => `저장된 자격 증명을 삭제했습니다: ${t}`,
  },
  // 설정 대화상자 (⌘,): 화면 언어(다국어 L3)와 외부 앱(UX-07). 언어 이름은 화면 언어와 상관없이 원어로 쓴다
  // 터미널용 mgit 명령의 설치 (설정 창의 줄과 커맨드 팔레트). 외부 앱의 "터미널 명령" 칸과 헷갈리지 않게 이름에 mgit 을 앞세운다
  cliTool: {
    label: '터미널용 mgit 명령',
    usage: '터미널에서 mgit . 을 실행하면 지금 폴더가 열립니다.',
    installed: (path: string) => `설치됨: ${path}`,
    conflict: (path: string) => `다른 프로그램의 mgit 이 있어 설치하지 않았습니다: ${path}`,
    manual:
      '관리자 권한 없이 쓸 수 있는 폴더가 없습니다. 터미널에서 이 명령을 실행하면 설치됩니다.',
    unavailable:
      '이 위치에서 켠 앱은 mgit 명령을 설치할 수 없습니다. 응용 프로그램 폴더의 mGit 에서 설치하세요.',
    failed: 'mgit 명령을 설치하지 못했습니다',
    install: '설치',
    copyCommand: '명령 복사',
  },
  // 인앱 업데이트의 알림 (상태 바 글자는 status 구역)
  update: {
    latest: (version: string) => `최신 버전입니다 (${version})`,
    ready: (version: string) => `새 버전 ${version} 을(를) 받아 두었습니다`,
    readyHint: '앱을 다시 시작하거나 종료하면 새 버전이 적용됩니다.',
    failed: '업데이트하지 못했습니다',
    disabled: '이 빌드는 업데이트를 확인하지 않습니다',
    restartFailed: '앱을 다시 시작하지 못했습니다',
  },
  settings: {
    appearanceGroup: '화면 및 언어',
    editorGroup: '편집기',
    toolsGroup: '외부 도구',
    automationGroup: '자동 작업',
    environmentGroup: '시스템 환경',
    gitEnvironment: 'Git 실행 환경',
    gitVersion: '버전',
    gitPath: '실행 경로',
    gitCopy: '정보 복사',
    gitFailed: 'Git 실행 정보를 가져오지 못했습니다',
    general: '일반',
    title: '설정',
    language: '언어 (Language)',
    languageSystem: '시스템 언어 따름',
    languageKo: LANGUAGE_NAMES.ko,
    languageEn: LANGUAGE_NAMES.en,
    theme: '테마',
    themeSystem: '시스템',
    themeLight: '라이트',
    themeDark: '다크',
    // 터미널이 열려 있을 때만 보이는 안내 (언어를 바꾸면 화면을 다시 그린다)
    languageRestartsTerminals: '언어를 바꾸면 화면을 다시 그리면서 열린 터미널이 새로 시작됩니다.',
    // 자동 fetch 간격 (RM-02, 앱 전체 값 하나 — 저장소 탭·폴더 탭 공용)
    autoFetch: '자동 원격 정보 가져오기 간격',
    autoFetchOff: '끔',
    autoFetchMinutes: (n: number) => `${formatNumber(n)}분`,
    // 업데이트하지 않는 빌드에서는 보이지 않는다
    autoUpdate: '업데이트 자동 확인',
    // 코드 글꼴 (편집기·diff·병합·터미널). 글꼴 이름은 번역하지 않는다
    codeFont: '코드 글꼴',
    codeFontBuiltin: 'JetBrains Mono (내장)',
    codeFontSystem: '시스템 고정폭 (SF Mono)',
    codeFontMissing: (name: string) => `${name} (찾을 수 없음)`,
    codeFontFailed: (name: string) =>
      `글꼴 ${name} 을(를) 읽지 못해 JetBrains Mono 로 표시합니다. 설정은 그대로 둡니다.`,
    // 글자 크기 (px). 편집기 쪽은 배율 100% 일 때의 크기이고 편집기·diff·병합·미리보기·줄별 이력·읽기 전용 보기가 따른다
    editorFontSize: '편집기 글자 크기 (8–32)',
    terminalFontSize: '터미널 글자 크기 (8–32)',
    save: '저장',
  },
  external: {
    editor: '편집기',
    terminal: '터미널',
    // 편집기의 자동: PATH 의 code → idea → OS 기본 순서로 시도한다
    autoEditor: '자동 (PATH의 code → idea)',
    // 터미널의 자동: macOS 는 앱 안의 터미널, 그 밖은 OS 기본 터미널 (Windows Terminal)
    autoTerminal: (app: string) => `자동 (${app})`,
    vscode: 'Visual Studio Code',
    idea: 'IntelliJ IDEA',
    custom: '직접 입력',
    customEditor: '편집기 명령 (경로가 뒤에 붙음)',
    builtinTerminal: 'mGit 터미널',
    terminalApp: 'Terminal.app',
    iterm: 'iTerm',
    wt: 'Windows Terminal',
    customTerminal: '터미널 명령 (폴더가 뒤에 붙음)',
  },
  safety: {
    undo: '되돌리기',
    redo: '다시 실행',
    undoOf: (label: string) => `되돌리기: ${label}`,
    redoOf: (label: string) => `다시 실행: ${label}`,
    undoDone: (label: string) => `되돌렸습니다: ${label} (참조만 복원, 작업 트리는 그대로)`,
    nothingToUndo: '되돌릴 작업이 없습니다.',
    undoSkipped: '작업 뒤에 바뀐 참조는 건드리지 않았습니다.',
    backups: '백업',
    backupItem: (branch: string, when: string) => `${branch} · ${when}`,
    restoreAsBranch: '새 브랜치로 복원…',
    restoreBranch: (b: string) => `${b} 브랜치를 이 시점으로 되돌리기`,
    deleteBackup: '백업 삭제',
    restoreTitle: '백업 복원',
    restoreName: '새 브랜치 이름',
    reflog: 'Reflog…',
    reflogTitle: (r: string) => `reflog: ${r}`,
    reflogRef: '참조 (비우면 HEAD)',
    reflogRestore: '이 시점을 브랜치로…',
    reflogEmpty: 'reflog가 없습니다.',
    lock: '잠금…',
    unlock: '잠금 해제',
    lockTitle: '워크트리 잠금',
    lockReason: '이유 (선택)',
    prunable: (n: number) => `폴더가 사라진 워크트리 ${n}개 — 정리할까요?`,
    prune: '정리',
    ignore: 'Git 추적에서 제외',
    ignoreFile: (p: string) => `이 파일 (${p})`,
    ignoreExt: (e: string) => `확장자 (*.${e})`,
    ignoreDir: (d: string) => `이 폴더 (${d}/)`,
    template: '템플릿',
    templateNone: '템플릿 선택…',
    fileBackups: '폐기 백업…',
    fileBackupsTitle: '폐기 백업',
    fileBackupsHint: '되돌리기로 버린 파일의 폐기 직전 사본입니다. 최신 순입니다.',
    fileBackupsEmpty: '폐기 백업이 없습니다.',
    fileBackupRestore: '복구…',
    fileBackupRestoreTitle: (path: string) => `${path}을(를) 복구할까요?`,
    fileBackupRestoreMessage: '작업 트리의 현재 파일을 이 사본으로 덮어씁니다.',
    fileBackupRestored: (path: string) => `복구했습니다: ${path}`,
    // 폐기 백업 정리 (#26): 보관 기간 자동 정리 안내, 하나 지우기, 오래된 것 한꺼번에 지우기 (모두 되돌릴 수 없다)
    fileBackupsKeep: (days: number) =>
      `${formatNumber(days)}일이 지난 사본은 저장소를 열 때 하루 한 번 저절로 지웁니다.`,
    fileBackupDelete: '삭제…',
    fileBackupDeleteTitle: (path: string) => `${path}의 폐기 백업을 지울까요?`,
    fileBackupDeleteMessage: '지운 사본은 되돌릴 수 없습니다.',
    fileBackupDeleteConfirm: '삭제',
    fileBackupsPrune: '오래된 백업 삭제…',
    fileBackupsPruneTitle: '오래된 폐기 백업 삭제',
    fileBackupsPruneMessage:
      '정한 날 수보다 오래된 이 저장소의 사본을 모두 지웁니다. 지운 사본은 되돌릴 수 없습니다.',
    fileBackupsPruneDays: '며칠보다 오래된 사본 (0 = 전부)',
    fileBackupsPruneCount: (n: number, more: boolean) =>
      more ? `지울 사본 ${formatNumber(n)}개 이상` : `지울 사본 ${formatNumber(n)}개`,
    fileBackupsPruneNone: '지울 사본이 없습니다.',
    fileBackupsPruneInvalid: '0 이상의 정수를 입력하세요.',
    fileBackupsDeleted: (n: number) => `폐기 백업 ${formatNumber(n)}개를 지웠습니다.`,
    discardBackedUp: '폐기 백업에서 복구할 수 있습니다.',
  },
  rebase: {
    title: (onto: string) => `인터랙티브 리베이스 (${onto} 위로)`,
    titleRoot: '인터랙티브 리베이스 (루트부터)',
    empty: '리베이스할 커밋이 없습니다.',
    actions: {
      pick: 'pick',
      reword: 'reword (메시지 수정)',
      edit: 'edit (멈춰서 수정)',
      squash: 'squash (앞에 합침, 메시지 유지)',
      fixup: 'fixup (앞에 합침, 메시지 버림)',
      drop: 'drop (삭제)',
    },
    message: '새 메시지',
    autostash: '작업 중 변경을 스태시로 저장했다가 복원 (--autostash)',
    updateRefs: '사이에 있는 브랜치도 함께 옮김 (--update-refs)',
    exec: (cmd: string) => `단계마다 검증 명령 실행 (--exec): ${cmd}`,
    up: '위로',
    down: '아래로',
    run: '리베이스 실행',
    hint: '위가 먼저 적용됩니다. 줄을 끌어서 순서를 바꿀 수 있습니다.',
    firstCannotSquash: '첫 번째로 남길 커밋은 이전 커밋에 합칠 수 없습니다.',
    allDropped: '커밋을 전부 지울 수는 없습니다.',
    mergesFlattened:
      '선택 범위에 병합 커밋이 있습니다. 실행하면 병합 관계가 사라지고 선형 이력으로 바뀝니다.',
    messageLoading: '메시지를 불러오는 중…',
    stopped: 'edit 단계에서 멈췄습니다. 수정한 뒤 계속을 눌러 진행하세요.',
    /** 범위를 하나로 합치기 (MRG-07): 대화상자와 실행 전 검사의 사유 */
    squashRangeTitle: (n: number) => `커밋 ${n}개를 하나로 합치기`,
    squashRangeMessage: (older: string, newer: string) =>
      `${older}부터 ${newer}까지를 아래 메시지의 커밋 하나로 합칩니다. 작성자는 가장 오래된 커밋의 것을 남기고, 그 뒤 커밋들은 다시 쓰입니다.`,
    squashRangeRun: '합치기',
    squashRangeMerges:
      '범위나 그 위(HEAD까지)에 병합 커밋이 있어 하나로 합칠 수 없습니다. 이력을 펼치지 않으려면 병합 커밋 위의 커밋만 선택하세요.',
    squashRangeNotOnBranch: '범위가 현재 브랜치에 없습니다. 그 브랜치로 전환한 뒤 다시 시도하세요.',
    squashRangeMixed:
      '범위의 줄이 현재 브랜치의 이어진 커밋과 맞지 않습니다(다른 브랜치의 커밋이 끼었거나 필터로 가린 커밋이 있음). 현재 브랜치의 연속된 커밋만 선택하세요.',
  },
  dnd: {
    title: (from: string, head: string) => `${from} → ${head}`,
    choose: '동작',
    merge: '병합',
    mergeNoFf: 'merge --no-ff',
    mergeFfOnly: 'merge --ff-only',
    rebase: (head: string) => `${head}를 그 위로 리베이스`,
    run: '실행',
  },
  confirm: {
    showAllItems: (n: number) => `전체 ${n}개 보기`,
    collapseItems: '접기',
    ok: '확인',
    cancel: '취소',
    more: (n: number) => `… 외 ${n}개`,
  },
  // 여러 개 체크 목록의 전체 선택·해제 (필터 드롭다운의 체크 목록, 대화상자의 대상 저장소 묶음)
  selection: {
    all: '전체 선택',
    none: '전체 해제',
    // 묶음에서 체크한 칸의 수 (제목 줄 오른쪽)
    checked: (n: number) => `${formatNumber(n)}개 선택`,
  },
  panel: {
    sidebar: '브랜치·태그',
    detail: '상세',
    graphEmpty: '툴바의 "열기"로 Git 저장소를 선택하세요.',
    graphLoading: '그래프 불러오는 중…',
    graphNoCommits: '커밋이 없습니다.',
    graphNoMatch: '이 조건에 맞는 커밋이 없습니다. 필터를 바꾸거나 해제하세요.',
  },
  graph: {
    // 커밋 그래프 뷰 전체의 이름 (보조 기술, W19 ③)
    label: '커밋 로그',
    columns: {
      graph: '그래프',
      message: '메시지',
      author: '작성자',
      date: '날짜',
      hash: '해시',
    },
    headBadge: 'HEAD',
    // ref 라벨 (LG-03): 같은 커밋의 로컬 브랜치와 원격 짝은 한 라벨로 묶는다
    refs: {
      paired: (remote: string, branch: string) => `${remote} & ${branch}`,
      more: (n: number) => `+${n}`,
    },
    // 기본값이 아닌 보기 옵션의 이름 (로그 필터 바의 보기 옵션 단추, W26 — 옛 그래프 머리줄의 요약 글자)
    header: {
      summary: {
        hideRemotes: '원격 숨김',
        sortTopo: '토폴로지 순',
        firstParent: '첫 부모만',
        noMerges: '병합 커밋 제외',
      },
    },
    options: {
      sort: '정렬',
      sortTopo: '토폴로지 순',
      sortDate: '커밋 날짜순',
      filters: '옵션',
      firstParent: '첫 부모만',
      noMerges: '병합 커밋 제외',
      view: '보기',
      collapseLongEdges: '긴 엣지 접기',
      pinHead: '기본 브랜치 고정',
      refColors: '브랜치별 색',
      dimOffHead: '현재 브랜치 밖 흐리게',
    },
    queryAdjusted: '사라진 참조를 그래프 필터에서 뺐습니다.',
    filter: {
      customTitle: '그래프에 표시할 참조',
      customField: '참조 이름 (쉼표로 구분)',
      hideRemotes: '원격 숨기기',
      pathPlaceholder: '경로 범위 (쉼표로 구분, Enter)',
      columnsTitle: '그래프 열',
      avatar: '아바타',
    },
    perf: {
      title: (n: number) =>
        `추적 파일 ${formatNumber(n)}개: fsmonitor를 켜면 상태 조회가 빨라집니다`,
      enable: 'fsmonitor 켜기',
      dismiss: '닫기',
    },
    foldedLanes: (n: number) => `레인 ${n}개 접힘`,
  },
  // 파일 이력 탭: 왼쪽 커밋 목록 + 오른쪽 보기 방식(변경 / 줄별 이력 / 당시 내용)
  fileHistory: {
    tabTitle: (name: string) => `이력: ${name}`,
    tabTip: (repo: string, path: string) => `${repo}: ${path} 파일 이력`,
    views: '보기 방식',
    viewChanges: '변경',
    viewBlame: '줄별 이력',
    viewContent: '당시 내용',
    commits: '커밋 목록',
    count: (n: number) => `커밋 ${formatNumber(n)}개`,
    filter: '제목·작성자 거르기',
    filterEmpty: '거르기에 맞는 커밋이 없습니다.',
    truncated: (n: number) => `최근 ${formatNumber(n)}개만 표시`,
    loadMore: '더 불러오기',
    options: '옵션',
    includeMerges: '병합 커밋 포함',
    refresh: '이력 새로고침',
    workTree: '작업 트리',
    workTreeSubject: '커밋하지 않은 변경',
    workTreeChanges: 'HEAD 와 비교한 커밋하지 않은 변경입니다.',
    neverCommitted: '아직 커밋된 적이 없는 파일입니다.',
    files: (n: number) => `파일 ${formatNumber(n)}개`,
    showInLog: '로그에서 보기',
    copyHash: '해시 복사',
    notInLog: '지금 로그 필터에 없는 커밋입니다.',
    // 변경 파일 목록 위에 고정한 보던 파일 항목의 툴팁
    pinnedBack: '보던 파일로 돌아가기',
    resizeList: '커밋 목록 너비 조절',
    resizeFiles: '변경 파일 목록 너비 조절',
    contentDeleted: '이 커밋에서 지운 파일이라 내용이 없습니다.',
    contentUnreadable:
      '이 시점의 내용을 텍스트로 보일 수 없습니다. 이진 파일이거나 UTF-8 이 아니거나 이 시점에 없는 파일입니다.',
    contentWorkTree: '작업 트리의 지금 내용은 편집기에서 봅니다.',
    // 팔레트·단축키 설정에 보이는 화면 범위 명령 이름
    commandViewChanges: '파일 이력: 변경 보기',
    commandViewBlame: '파일 이력: 줄별 이력 보기',
    commandViewContent: '파일 이력: 당시 내용 보기',
    commandPinnedFile: '파일 이력: 보던 파일로 돌아가기',
    commandBlameBack: '파일 이력: 줄별 이력 시점 뒤로',
    commandBlameForward: '파일 이력: 줄별 이력 시점 앞으로',
    commandBlameBefore: '파일 이력: 이 변경 이전으로',
    // 줄별 이력(blame) 보기
    blame: {
      region: (path: string) => `줄별 이력: ${path}`,
      localChanges: '로컬 변경',
      boundary: '경계',
      // 묶음 메타의 상대 시각 (나이 띠의 색에만 기대지 않게 늘 글자로 둔다)
      ago: {
        now: '방금',
        minute: (n: number) => `${n}분 전`,
        hour: (n: number) => `${n}시간 전`,
        day: (n: number) => `${n}일 전`,
        week: (n: number) => `${n}주 전`,
        month: (n: number) => `${n}개월 전`,
        year: (n: number) => `${n}년 전`,
      },
      card: (hash: string) => `커밋 ${hash}`,
      cardLocal: '커밋하지 않은 변경',
      showChange: '이 줄의 변경 보기',
      before: '이 변경 이전으로',
      beforeNone: '이 줄을 처음 쓴 커밋이라 이전 시점이 없습니다.',
      beforeBoundary: '얕은 복제의 경계 커밋이라 이전 이력이 없습니다.',
      localOnly: '아직 커밋하지 않은 줄이라 로그에서 보기와 해시 복사는 쓸 수 없습니다.',
      copied: '해시를 복사했습니다.',
      back: '이전 시점으로',
      forward: '다음 시점으로',
      trail: '지나온 시점',
      beforeOf: (hash: string) => `${hash} 이전`,
      lineMissing: '이 줄은 이 시점에 없습니다. 가장 가까운 줄로 옮겼습니다.',
      empty: '빈 파일입니다.',
      unavailable:
        '이 시점에는 줄별 이력을 볼 수 없습니다. 이 시점에 없는 파일이거나 이진 파일입니다.',
      deleted: '이 커밋에서 지운 파일이라 줄별 이력이 없습니다.',
      optionsLabel: '줄별 이력',
      ignoreWhitespace: '공백 무시',
      detectMoves: '이동·복사 추적',
      surviving: (n: number) => `지금 파일에 ${formatNumber(n)}줄 남음`,
      survivingShow: (hash: string, n: number) =>
        `${hash}: 지금 파일에 ${formatNumber(n)}줄 남음. 줄별 이력에서 이 커밋의 줄 강조`,
      findBar: '줄별 이력에서 찾기',
      // 지금 보는 시점의 변경 표시 (범례를 겸한 요약과 삭제 자리의 설명)
      legendCommit: '이 커밋',
      legendLocal: '로컬 변경',
      legendAdded: (n: number) => `+${formatNumber(n)}줄`,
      legendDeleted: (n: number) => `−${formatNumber(n)}줄`,
      legendTip: '초록 바탕은 이 시점에 쓴 줄, 줄 사이의 빨간 띠는 이 시점에 지운 자리입니다.',
      deletedAbove: (n: number) => `이 줄 위에서 ${formatNumber(n)}줄 삭제`,
      deletedBelow: (n: number) => `파일 끝에서 ${formatNumber(n)}줄 삭제`,
    },
  },
  history: {
    historyTitle: (path: string) => `파일 이력: ${path}`,
    // 폴더 탭에서 연 대화상자·파일 이력 탭의 대상 저장소 (W13)
    inRepo: (repo: string) => `저장소 ${repo}`,
    renamedFrom: (p: string) => `(당시 경로 ${p})`,
    compareTitle: '두 시점 비교',
    compareA: '기준 (A)',
    compareB: '대상 (B)',
    threeDot: '공통 조상부터 비교 (A...B)',
    compareRun: '비교',
    pickFile: '파일을 선택하면 변경 내용이 표시됩니다.',
    noDiff: '차이 없음',
    close: '닫기',
    loading: '불러오는 중…',
    difftool: '외부 비교 도구',
  },
  assist: {
    blockClass: {
      identical: '양쪽 동일',
      oursOnly: '왼쪽만 변경 (ours)',
      theirsOnly: '오른쪽만 변경 (theirs)',
      whitespaceOnly: '공백만 다름',
      adjacent: '겹치지 않는 변경',
      real: '직접 해결 필요',
    },
    autoApply: (n: number) => `자동 결합 ${n}`,
    linePick: '줄 고르기',
    linePickTitle: (index: number) => `블록 #${index} 줄 고르기`,
    linePickOrder: '오른쪽 내용 먼저 (theirs)',
    linePickApply: '적용',
    linePickPreview: '결과 미리보기',
    linePickOrderLabel: '순서',
    linePickOursFirst: '왼쪽 먼저',
    linePickTheirsFirst: '오른쪽 먼저',
    linePickOursFirstTitle: '왼쪽 내용 먼저 (ours)',
    linePickMerge: '같은 줄 합치기',
    linePickMergeTitle:
      '양쪽에 같은 줄을 한 번만 넣습니다. 끄면 한쪽 뒤에 다른 쪽을 이어 붙입니다.',
    linePickOurs: '왼쪽',
    linePickTheirs: '오른쪽',
    linePickOursTag: '왼쪽 (ours)',
    linePickTheirsTag: '오른쪽 (theirs)',
    linePickAllOurs: '왼쪽 줄 모두 선택 (ours)',
    linePickAllTheirs: '오른쪽 줄 모두 선택 (theirs)',
    linePickCount: (n: number, total: number) => `${formatNumber(n)}/${formatNumber(total)}줄`,
    // 변경 머리 줄의 줄 번호 범위 (파일 기준). 한 줄이면 번호 하나
    linePickRange: (side: 'ours' | 'theirs', from: number, to: number) =>
      `${side === 'ours' ? '왼쪽' : '오른쪽'} ${from === to ? from : `${from}–${to}`}`,
    linePickRangeNone: (side: 'ours' | 'theirs') => `${side === 'ours' ? '왼쪽' : '오른쪽'} 없음`,
    linePickBoth: '둘 다',
    linePickNone: '없음',
    linePickInclude: '넣기',
    linePickChunkTitle: {
      ours: '이 변경에서 왼쪽 줄만 선택 (ours)',
      theirs: '이 변경에서 오른쪽 줄만 선택 (theirs)',
      both: '이 변경의 양쪽 줄 모두 선택',
      none: '이 변경의 줄 모두 빼기',
    },
    linePickCommon: '양쪽에 같은 줄 — 결과에 한 번 들어갑니다.',
    linePickSpaceOnly: '공백만 다름',
    linePickEmptySide: '이 블록에는 이쪽 줄이 없습니다.',
    linePickIdentical: '양쪽 내용이 같습니다. 적용하면 한 번만 넣습니다.',
    linePickResult: (total: number, ours: number, theirs: number, common: number) =>
      `${formatNumber(total)}줄 (왼쪽 ${formatNumber(ours)} · 오른쪽 ${formatNumber(theirs)} · 공통 ${formatNumber(common)})`,
    linePickResultEmpty: '고른 줄이 없습니다. 적용하면 이 블록이 결과에서 빠집니다.',
    linePickLineName: (side: 'ours' | 'theirs', line: number) =>
      `${side === 'ours' ? '왼쪽' : '오른쪽'} ${line}줄`,
    linePickResize: '결과 미리보기 높이 조절',
    linePickScrollOurs: '왼쪽 가로 스크롤',
    linePickScrollTheirs: '오른쪽 가로 스크롤',
    linePickUnaligned: '블록이 커서 줄을 맞추지 않고 보여 줍니다.',
    linePickApplyFailed: '이 블록에 적용하지 못했습니다.',
    linePickShowBase: '기준 보기',
    linePickBaseEmpty: '기준에는 이 블록의 줄이 없습니다.',
    linePickCommonName: '공통 줄',
    linePickStatus: (side: 'ours' | 'theirs', n: number, total: number, result: number) =>
      `${side === 'ours' ? '왼쪽' : '오른쪽'} ${formatNumber(n)}/${formatNumber(total)}줄, 결과 ${formatNumber(result)}줄`,
    linePickRestored: '앞서 고른 선택을 이어서 보여 줍니다.',
    linePickReset: '처음 상태로',
    linePickPrevBlock: '이전 충돌 블록',
    linePickNextBlock: '다음 충돌 블록',
    linePickPosition: (index: number, total: number, state: string) => `${index}/${total} ${state}`,
    // 블록의 해결 상태 (결과 칸의 지금 모습)
    linePickState: {
      unresolved: '미해결',
      ours: '왼쪽',
      theirs: '오른쪽',
      base: '기준',
      both: '둘 다',
      custom: '직접 고침',
    },
    linePickApplyNext: '적용하고 다음',
    linePickOverwrite: '이미 고친 블록입니다. 적용하면 지금 내용이 바뀝니다.',
    origins: '출처',
    originsEmpty: '이 파일을 건드린 커밋이 없습니다.',
    originsCurrent: '지금 적용 중',
    mergetool: (tool: string) => `외부 도구로 열기 (${tool})`,
    rerereResolved: 'rerere가 이전 해결을 적용했습니다.',
    rerereForget: '이 기록 잊기',
    rerereOn: 'rerere 켜짐',
    rerereOff: 'rerere 꺼짐',
    rerereHint: '충돌 해결을 기록해 같은 충돌을 자동으로 다시 해결합니다. 클릭해 켜기/끄기',
    renameButton: (n: number) => `이름 변경 충돌 ${n}`,
    renameTitle: '이름 변경 충돌',
    renameMessage:
      '기준 파일의 이름이 양쪽에서 다르게 변경되었습니다. 남길 경로를 선택한 뒤 해당 경로의 충돌을 편집기에서 해결하세요.',
    renameNone: '이름 변경 충돌이 없습니다.',
    renameKeep: (side: string, path: string) => `${side}: ${path}`,
    rulesButton: '규칙…',
    rulesTitle: '경로별 해결 규칙',
    rulesHint:
      'glob에 맞는 충돌 파일을 규칙대로 해결합니다. 명령은 sh -c로 실행하고 $MGIT_PATH에 경로가 옵니다. 0으로 끝나면 그 파일을 스테이징합니다.',
    ruleGlob: 'glob',
    ruleAction: '동작',
    ruleCmd: '명령',
    ruleAdd: '규칙 추가',
    ruleRemove: '삭제',
    rulesSave: '저장',
    applyRules: '규칙 적용',
    ruleActions: {
      ours: '왼쪽 내용 사용 (ours)',
      theirs: '오른쪽 내용 사용 (theirs)',
      union: '둘 다 (union)',
      command: '명령 실행',
    },
    rulesApplied: (ok: number, total: number) => `규칙 적용: ${total}개 중 ${ok}개 성공`,
    rulesNone: '맞는 규칙이 없습니다.',
    reviewMenu: '해결 내역 리뷰…',
    reviewTitle: '해결 내역 리뷰',
    reviewSubtitle: (path: string) => `${path}: Git 자동 병합 → 저장한 결과`,
    reviewSame: '저장한 결과가 Git의 자동 병합 결과와 같습니다.',
    reviewAutoConflicts: '자동 병합 결과에는 충돌 마커가 있었습니다 (- 줄)',
    remergeTitle: '병합 해결 변경 내용',
    remergeEmpty: '이 커밋은 자동 병합 결과와 차이가 없습니다.',
    reapplied: (n: number) => `보관된 해결 ${n}개를 다시 적용했습니다.`,
  },
  verify: {
    title: '검증 명령',
    ok: (ms: number) => `성공 (${ms}ms)`,
    failed: (status: number | null) => `실패 (종료 코드 ${status ?? '?'})`,
    timedOut: '시간 초과',
    run: '검증 실행',
    initTitle: '워크트리 초기화',
    initOk: '초기화 명령이 끝났습니다.',
    initFailed: '초기화 명령이 실패했습니다.',
  },
  terminal: {
    title: '터미널',
    empty: '열린 터미널이 없습니다.',
    open: '새 터미널',
    openHere: '터미널',
    verifyInTerminal: '터미널에서 검증',
    close: '닫기',
    exited: (code: number | null) => `종료됨 (${code ?? '?'})`,
  },
  preview: {
    title: '병합 미리보기',
    heading: (theirs: string) => `${theirs} → 현재 브랜치`,
    wip: '커밋하지 않은 변경 포함',
    wipIncluded: '작업 트리 변경 포함',
    clean: '충돌 없음 — 바로 병합할 수 있습니다.',
    cleanHint: '충돌이 없습니다.',
    conflicts: (n: number) => `충돌 파일 ${n}개`,
    simulate: '옵션 비교',
    simulating: '옵션별로 계산 중…',
    strategy: '옵션',
    strategyNone: '(기본)',
    conflictCount: '충돌 파일',
    runWith: '이 옵션으로 병합',
    run: '병합 실행',
    pickFile: '충돌 파일을 선택하면 병합 결과(마커 포함)를 표시합니다.',
    loading: '계산 중…',
    close: '닫기',
    rebaseTitle: '리베이스 예측',
    rebaseHeading: (onto: string) => `현재 브랜치의 커밋을 ${onto} 위로`,
    rebaseEmpty: '옮길 커밋이 없습니다.',
    rebaseClean: '모든 커밋을 충돌 없이 적용할 수 있습니다.',
    rebaseConflicts: (n: number, total: number) => `${total}개 중 ${n}개 커밋에서 충돌`,
    stepClean: '충돌 없음',
    stepConflict: (files: string) => `충돌: ${files}`,
    approximate: '앞 단계 충돌 뒤라 근사치',
    rebaseRun: '리베이스 실행',
    radar: '충돌 레이더',
    radarConflict: (n: number) => `지금 병합하면 충돌 ${n}개`,
    radarClean: '지금 병합해도 충돌 없음',
    isolatedTitle: '격리 병합',
    isolatedConfirm: (name: string) =>
      `${name}을(를) 임시 워크트리에서 병합합니다. 작업 트리는 그대로 두고, 결과를 확인한 뒤 메인에 반영하거나 버릴 수 있습니다.`,
    isolatedStart: '격리 병합 시작',
    isolatedBanner: (branch: string) => `격리 병합 중 (${branch})`,
    isolatedApply: '메인에 반영',
    isolatedApplyBlocked: '병합을 완료하고 변경 내용을 커밋한 뒤 반영할 수 있습니다.',
    isolatedDiscard: '버리기',
    isolatedDiscardConfirm: '격리 워크트리와 임시 브랜치를 삭제합니다. 해결한 내용은 사라집니다.',
    isolatedApplied: '격리 병합 결과를 메인 브랜치에 반영했습니다.',
    isolatedDiscarded: '격리 병합을 버렸습니다.',
    isolatedConflicts: '충돌이 있습니다. 새 탭에서 해결하고 커밋한 뒤 반영하세요.',
    isolatedClean: '충돌 없이 병합됐습니다. 새 탭에서 확인한 뒤 반영하세요.',
  },
  notify: {
    // 토스트 알림 영역의 이름 (보조 기술, W19 ③)
    region: '알림',
    opDone: (label: string) => `${label} 완료`,
    opFailed: (label: string) => `${label} 실패`,
    autoFetched: (n: number) => `원격에 새 커밋 (${n}개 브랜치)`,
  },
  repoSettings: {
    title: '저장소 설정',
    close: '닫기',
    user: '사용자',
    userName: '이름',
    userEmail: '이메일',
    userHint: '비워두면 전역 설정을 사용합니다. 흐리게 표시된 값은 현재 적용 중인 설정입니다.',
    save: '저장',
    signing: '커밋 서명',
    signingInfo: (format: string, key: string | null, on: boolean) =>
      `형식 ${format} · 키 ${key ?? '(없음)'} · commit.gpgSign ${on ? '켜짐' : '꺼짐'}`,
    hooks: 'Git 훅',
    noHooks: '설치된 훅 없음',
    notExecutable: '(실행 권한 없음)',
    openHook: '열기',
    saveGitignore: '.gitignore 저장',
    perf: '상태 조회 최적화',
    perfStatus: (n: number, fsmonitor: boolean, cache: boolean) =>
      `추적 파일 ${formatNumber(n)}개 · fsmonitor ${fsmonitor ? '켜짐' : '꺼짐'} · untrackedCache ${cache ? '켜짐' : '꺼짐'}`,
    shallow: '얕은 복제',
    shallowHint:
      '일부 이력만 가져온 저장소입니다. 전체 이력을 가져오면 줄별 수정 이력과 비교 결과를 더 정확하게 확인할 수 있습니다.',
    unshallow: '전체 이력 받기',
    profile: '작성자 프로필',
    profilePick: '프로필 선택',
    applyProfile: '적용',
    manageProfiles: '프로필 관리…',
    commands: '검증·초기화 명령',
    verifyCommand: '검증 명령',
    verifyHint:
      '충돌 해결 뒤 "검증 실행"과 리베이스 플랜의 --exec에 씁니다. 작업 트리에서 sh -c로 실행합니다.',
    runVerify: '검증 실행',
    initCommand: '워크트리 초기화 명령',
    initHint: '새 워크트리를 만든 직후 그 폴더에서 실행합니다 ($MGIT_WORKTREE, $MGIT_MAIN).',
    lfsNotInstalled: 'git-lfs가 설치돼 있지 않습니다 (https://git-lfs.com)',
    lfsVersion: (v: string) => `git-lfs ${v}`,
    lfsConfigured: '이 저장소에 설치됨',
    lfsNotConfigured: '이 저장소에 아직 설치 안 됨',
    lfsInstall: '이 저장소에 LFS 설치 (훅·필터)',
    lfsPattern: '추적 패턴',
    lfsTrack: '추적',
    lfsUntrack: '해제',
    lfsFiles: (n: number) => `LFS 파일 ${n}개`,
    lfsPointer: '(포인터만)',
    lfsLocks: '잠금',
    lfsLockPath: '잠글 파일',
    lfsLock: '잠금',
    lfsUnlock: '해제',
    lfsUnlockForce: '강제 해제',
    lfsLocksError: (e: string) => `잠금 조회 실패: ${e}`,
  },
  // 그리기 자가 진단의 화면 구석 표시와 팔레트 안내 (반응성 G, 개발·테스트 프로필만)
  perfSelftest: {
    waiting: '성능 자가 진단 — 앱이 잠잠해지길 기다리는 중',
    running: '성능 자가 진단 중 — 창을 가리거나 조작하지 마세요',
    done: '성능 자가 진단 끝남',
    unavailable: '성능 기록기가 꺼져 있습니다',
  },
  shortcuts: {
    change: '변경',
    search: '동작명 또는 단축키 검색',
    default: '기본값',
    custom: '사용자 지정',
    disabled: '해제',
    scope: '적용 영역',
    recording: '키를 누르세요 · Esc 취소',
    saveConflict: '이번에 바꾼 단축키가 다른 동작과 겹칩니다. 충돌을 해결한 뒤 저장하세요.',
    // 저장해 둔 재지정이 새 기본값과 겹친 충돌 (저장은 막지 않는다 — 겹친 키는 사용자 키가 먼저 실행된다)
    inheritedConflict:
      '저장된 단축키가 다른 동작의 기본 키와 겹칩니다. 저장할 수 있고, 겹친 키는 직접 지정한 동작이 실행됩니다.',
    clear: '해제',
    selectTarget: '해당 영역에서 동작에 맞는 대상을 선택하세요.',
    notReady: '현재 선택 대상 또는 작업 상태에서는 실행할 수 없습니다.',
    rewordTarget: (repo: string, hash: string) => `${repo} · ${hash}`,
    rewordChanged: '대상 커밋이나 브랜치가 변경되었습니다. 다시 선택해 주세요.',
    rewordFailed: '커밋 메시지를 수정하지 못했습니다.',
    rewordRunning: '커밋 메시지를 수정하는 중입니다.',
    rewordPublished: '원격 브랜치에 포함된 커밋은 메시지를 수정할 수 없습니다.',
    rewordRemoteUnknown:
      '원격 브랜치 포함 여부를 확인하지 못해 메시지 수정을 중단했습니다. 다시 시도하세요.',
    rewordBusy: '실행 중인 작업이 끝난 뒤 메시지를 수정하세요.',
    rewordDetached: '브랜치를 체크아웃한 뒤 메시지를 수정하세요.',
    rewordOutside: '현재 브랜치의 커밋만 수정할 수 있습니다.',
    rewordSelection: '수정할 커밋 하나를 선택하세요.',
    commitMissing: '현재 로그에서 커밋을 찾을 수 없습니다. 필터를 확인하세요.',
    commitLoadFailed: '커밋을 불러오지 못했습니다.',
    scopeGlobal: '앱 전체',
    scopeProject: '프로젝트',
    scopeLog: '커밋 로그',
    scopeFiles: '파일 목록',
    scopeDiff: '변경 비교',
    scopeCommit: '커밋 입력',
    scopeBranch: '브랜치',
    scopeEditor: '편집기',
    scopeHistory: '파일 이력',
    title: '단축키',
    hint: '변경을 누른 뒤 키를 입력하세요. Tab은 이동, 맨 Esc는 기록 취소입니다 (Shift 같은 수정키와 함께 누른 Esc는 기록됩니다).',
    none: '(없음)',
    press: '키를 누르세요',
    conflict: (names: string) => `충돌: ${names}`,
    reset: '기본값',
    resetAll: '모두 초기화',
    close: '닫기',
  },
  hosting: {
    accountsTitle: '호스팅 계정',
    credentialsTitle: '저장된 자격 증명',
    credentialsHint:
      'Git·SSH 인증 과정에서 키체인에 저장한 정보입니다. 삭제하면 해당 대상의 사용자 이름과 비밀번호가 함께 삭제됩니다.',
    credentialTarget: '대상 (예: https://github.com)',
    credentialForget: '지우기',
    addTitle: '계정 추가',
    kind: '종류',
    host: '호스트',
    token: '개인 액세스 토큰 (PAT)',
    tokenHelp: '토큰 만들기 페이지 열기',
    addPat: 'PAT로 추가',
    device: '브라우저로 로그인 (디바이스 플로우)',
    deviceNoClient: 'OAuth 앱의 client_id가 없어 PAT로만 추가할 수 있습니다.',
    deviceCode: '브라우저에서 이 코드를 입력하세요.',
    deviceWaiting: '승인을 기다리는 중…',
    openBrowser: '브라우저 열기',
    remove: '제거',
    noAccounts: '연결된 계정이 없습니다.',
    oauthTitle: 'OAuth 앱 (선택)',
    oauthHint:
      '브라우저 인증을 사용하려면 디바이스 플로우를 활성화한 GitHub OAuth 앱 또는 GitLab 비기밀 앱의 client_id를 입력하세요.',
    githubClientId: 'GitHub client_id',
    gitlabClientId: 'GitLab client_id',
    save: '저장',
    close: '닫기',
    profilesTitle: '작성자 프로필',
    profileName: '이름',
    userName: 'user.name',
    userEmail: 'user.email',
    signingKey: '서명 키',
    account: '계정',
    none: '(없음)',
    add: '추가',
    delete: '삭제',
    apply: '현재 저장소에 적용',
    applyHint: '먼저 저장하세요.',
    noProfiles: '프로필이 없습니다. 추가를 누르세요',
    sshTitle: 'SSH 키',
    sshNone: '~/.ssh에 공개 키가 없습니다.',
    copy: '공개 키 복사',
    copied: '복사됨',
    keyName: '파일 이름 (~/.ssh/)',
    keyComment: '주석',
    passphrase: '암호 (비워도 됨)',
    generate: 'ed25519 키 만들기',
    registerTitle: '호스팅에 등록',
    registerAt: (label: string) => `${label} 키 설정 페이지 열기`,
    reposTitle: '원격 저장소',
    search: '이름 검색 (Enter)',
    searchRun: '검색',
    nextPage: '다음 페이지',
    clone: '복제',
    protocol: '프로토콜',
    noRepos: '저장소가 없습니다.',
    private: '비공개',
    fork: '포크',
    noAccountHint: '먼저 호스팅 계정을 연결하세요 (팔레트: 호스팅 계정…)',
    loading: '불러오는 중…',
    // 여러 저장소를 골라 한꺼번에 복제 (체크한 저장소의 URL 로 여러 저장소 복제 창을 연다)
    pick: (name: string) => `${name} 고르기`,
    cloneSelected: (n: number) => `고른 저장소 ${n}개 복제…`,
  },
  pr: {
    title: (kind: string) => (kind === 'gitlab' ? '병합 요청' : '풀 리퀘스트'),
    reload: '새로고침',
    createAction: '만들기…',
    createTitle: 'PR/MR 만들기',
    head: '소스 브랜치',
    base: '대상 브랜치',
    prTitle: '제목',
    body: '본문',
    draft: '초안',
    create: '만들기',
    templateTitle: '본문 템플릿',
    template: '템플릿',
    pickTemplate: '선택',
    noAccount: '계정을 연결하면 PR을 볼 수 있습니다.',
    connect: '계정 연결…',
    empty: '열린 PR 없음',
    loading: '불러오는 중…',
    checkout: '브랜치로 전환',
    checkoutWorktree: '새 워크트리에서 열기…',
    openWeb: '브라우저에서 열기',
    worktreePath: '워크트리 경로',
    review: (r: string) =>
      r === 'approved'
        ? '승인됨'
        : r === 'changes_requested'
          ? '변경 요청'
          : r === 'review_required'
            ? '리뷰 필요'
            : r,
    checks: (c: string) => (c === 'success' ? '✓' : c === 'failure' ? '✗' : '…'),
    draftBadge: '초안',
    conflict: '충돌',
    created: (n: number) => `#${n}을(를) 만들었습니다.`,
    checkedOut: (b: string) => `${b} 브랜치로 전환했습니다.`,
  },
  modules: {
    all: '전체',
    add: '모듈 직접 추가…',
    addTitle: '모듈 직접 추가',
    name: '이름 (비우면 폴더 이름)',
    path: '경로',
    hide: '목록에서 숨기기',
    // 모듈 디렉터리 행의 우클릭 메뉴 (W25 — 옛 사이드바는 행을 누르면 범위가 바뀌었다)
    scopeTo: '이 모듈만 보기',
    clearScope: '범위 해제',
    reload: '다시 감지',
    scopeBadge: '범위',
  },
  error: {
    notARepository: 'Git 저장소가 아닙니다',
    multiRepoFolder: (path: string, repos: readonly string[]) =>
      `하위 저장소 ${repos.length}개가 있는 폴더입니다: ${path}. 폴더로 열거나 사용할 저장소를 선택하세요.`,
    gitNotFound: 'Git을 찾을 수 없습니다.',
    gitTooOld: (found: string, required: string) =>
      `git ${found}는 최소 버전 ${required} 미만입니다.`,
    sessionNotFound: '세션을 찾을 수 없습니다.',
    gitFailed: (args: readonly string[], stderr: string) =>
      `git ${args.join(' ')} 실패${stderr ? `: ${stderr.trim()}` : ''}`,
    /** push 를 서버가 거부했다 (`[remote rejected]`, hook 등). 강제 push 로 풀리지 않으니 사유만 보인다 (TG-02·07) */
    remoteRejected: (reason: string) => `서버가 거부함: ${reason}`,
    cancelled: '취소됨',
    conflictMarkers: (files: readonly string[]) => `충돌 마커가 남아 있습니다: ${files.join(', ')}`,
    nestedRepos: (paths: readonly string[]) => `하위 저장소가 있습니다: ${paths.join(', ')}`,
    localBranchTracksOther: (local: string) => `로컬 ${local}이(가) 다른 곳을 추적합니다.`,
    pushUpstreamMismatch: (local: string, remote: string, upstream: string) =>
      `${local}의 업스트림은 ${remote}/${upstream}입니다.`,
    reloadFailed: (message: string) => `그래프 갱신 실패: ${message}`,
    graphUnavailable:
      '폴더 화면이 연 저장소 세션은 그래프를 읽지 않습니다. 저장소 탭으로 열어 보세요.',
    lightSessionLimit: (limit: number) =>
      `폴더 하나에서 동시에 열 수 있는 저장소 세션은 ${limit}개입니다.`,
    unknown: '알 수 없는 오류',
  },
  // 가상 그룹 (MR-13): 흩어진 저장소를 묶어 폴더 탭처럼 여는 탭. 홈의 그룹 묶음·그룹 대화상자·팔레트·대시보드 누락 줄
  group: {
    kind: '그룹',
    section: '그룹',
    empty: '그룹이 없습니다. 여러 곳의 저장소를 한 탭에서 다루려면 새 그룹을 만드세요.',
    create: '새 그룹…',
    fromFolder: '이 폴더로 그룹 만들기…',
    edit: '그룹 편집…',
    openNamed: (name: string) => `그룹 열기: ${name}`,
    editNamed: (name: string) => `그룹 편집: ${name}`,
    remove: '그룹 지우기',
    removeConfirm: (name: string) => `그룹 "${name}"을(를) 지울까요? 저장소는 그대로 남습니다.`,
    memberCount: (n: number) => `저장소 ${n}개`,
    tabTitle: (name: string) => `그룹: ${name}`,
    rootDetail: (n: number) => `그룹 · 저장소 ${n}개`,
    createTitle: '새 그룹',
    editTitle: (name: string) => `그룹 편집: ${name}`,
    name: '이름',
    members: '저장소',
    alias: '별칭',
    path: '위치',
    addRepo: '저장소 추가…',
    addFromFolder: '폴더에서 추가…',
    relocate: '위치 다시 지정…',
    exclude: '빼기',
    save: '저장',
    createButton: '만들기',
    cancel: '취소',
    pickRepo: '그룹에 넣을 저장소 선택',
    pickFolder: '저장소를 찾을 폴더 선택',
    pickRelocate: (alias: string) => `${alias}의 새 위치 선택`,
    noMembers: '저장소를 하나 이상 넣으세요.',
    nameRequired: '이름을 입력하세요.',
    skipped: (n: number) => `${n}개는 넣지 못했습니다.`,
    issue: {
      missing: '경로가 없습니다',
      notRepo: '저장소가 아닙니다',
      duplicate: '이미 그룹에 있습니다',
      nested: '다른 저장소 안에 있거나 다른 저장소를 품습니다',
    },
    state: {
      missing: '찾을 수 없음',
      notRepo: '저장소 아님',
    },
    openNote: '열린 그룹은 탭을 연 채로 바뀝니다. 뺀 저장소의 파일 탭은 닫힙니다.',
    missingTitle: '찾을 수 없는 저장소',
    missingHint:
      '그룹에는 남아 있지만 지금 그 자리에 저장소가 없습니다. 위치를 다시 지정하거나 빼세요.',
    notRepoHint: '저장소가 아니라 펼칠 수 없습니다. 그룹 편집에서 위치를 다시 지정하거나 빼세요.',
    updateFailed: '그룹을 바꾸지 못했습니다',
    relocateNotRepo: '고른 폴더는 저장소의 맨 위가 아닙니다.',
    topReadOnly: '그룹 맨 위에는 파일을 만들 수 없습니다. 저장소 행 안에서 만드세요.',
    aliasInvalid: (alias: string) =>
      `별칭으로 쓸 수 없는 이름입니다: "${alias}" (비었거나 / \\ 포함, ., .., .git, 255바이트 초과)`,
    aliasDuplicate: (alias: string) => `별칭이 겹칩니다 (대소문자 무시): ${alias}`,
  },
} as const;
