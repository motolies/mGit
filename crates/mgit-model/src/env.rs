/// `git rev-parse --local-env-vars` 가 돌려주는 변수들. hook 이나 터미널에서 앱을 띄우면
/// 상속되어 엉뚱한 저장소를 건드리므로 모든 명령에서 제거한다.
pub const LOCAL_ENV_VARS: &[&str] = &[
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_CONFIG",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_OBJECT_DIRECTORY",
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_IMPLICIT_WORK_TREE",
    "GIT_GRAFT_FILE",
    "GIT_INDEX_FILE",
    "GIT_NO_REPLACE_OBJECTS",
    "GIT_REPLACE_REF_BASE",
    "GIT_PREFIX",
    "GIT_SHALLOW_FILE",
    "GIT_COMMON_DIR",
];

/// `GIT_LITERAL_PATHSPECS` 를 붙이지 않는 명령. 붙이면 오히려 깨진다.
/// - 사용자 훅을 돌리는 명령: 설정이 훅으로 상속되어 훅 안의 `git diff -- '*.ts'` 가 조용히 빈 결과가 된다.
///   `checkout`·`restore` 는 경로를 고를 때도(`restore --staged` 처럼 index 만 바꿀 때도) `post-checkout` 훅을 돌린다.
///   `clone` 은 끝에 새 저장소를 checkout 하며(훅은 전역 `core.hooksPath`·템플릿에서 온다), `bisect reset` 은 원래 branch 로
///   돌아가는 `checkout` 을 자식으로 돌려 `post-checkout` 훅이 불린다. 둘 다 경로 인자가 없다
/// - `stash`: `-u` 가 내부에서 `git clean :/` 을 돌린다. 리터럴이면 untracked 가 지워지지 않는다
/// - `lfs`: 패턴 인자가 글롭이다
///
/// 이 명령들에 경로를 넘길 때는 경로마다 `:(literal)` 접두를 붙인다(`stash`·`checkout`·`restore`, stdin 으로 넘기는
/// `--pathspec-from-file` 항목도 같다). 붙이지 않으면 `app/[id]/x` 가 글롭으로 해석되어 `app/i/x` 까지 건드린다
pub const NON_LITERAL_COMMANDS: &[&str] = &[
    "commit",
    "merge",
    "rebase",
    "pull",
    "push",
    "cherry-pick",
    "revert",
    "am",
    "switch",
    "checkout",
    "restore",
    "clone",
    "bisect",
    "worktree",
    "stash",
    "lfs",
];

/// 앱이 쓰기 프로파일로 돌리는 병합류 명령에 주입하는 `core.commentString`.
/// 쓰기 프로파일은 편집기가 `true` 라 git 이 메시지를 "편집했다"고 보고 주석 줄을 지운다. 기본 `#` 이면
/// `#200 제목`·`#101` 처럼 `#` 로 시작하는 사용자 메시지 줄까지 지워지고, 스쿼시 메시지는 통째로 비어 중단된다.
/// - `#` 로 시작하므로 앱에서 시작한 작업을 터미널(기본 `#`)에서 마무리해도 git 이 남긴 힌트가 지워진다
/// - `#123`·`# 제목`·`##`·`#!` 처럼 사람이 쓰는 줄과 겹치지 않는다
/// - `core.commentString` 은 최소 지원 버전 git 2.45.0 에서 도입됐다
pub const APP_COMMENT_STRING: &str = "#;mgit;";

/// [`APP_COMMENT_STRING`] 을 주입하는 하위 명령. 메시지 틀을 만들거나(시작) 그 틀로 커밋하는(계속) 명령이다.
/// 시작과 계속이 같은 문자열을 써야 하므로 시작·계속·건너뛰기·중단 모두에 붙인다
pub const COMMENT_STRING_COMMANDS: &[&str] = &["merge", "rebase", "pull", "cherry-pick", "revert"];

/// 주입을 끄는 덮어쓰기. 앱 밖에서 다른 주석 문자로 시작한 작업을 계속할 때 요청에 붙이면
/// 저장소의 주석 설정(기본 `#`)이 그대로 쓰여 지금까지와 같게 동작한다
pub const KEEP_REPO_COMMENT_STRING: (&str, &str) = ("GIT_CONFIG_COUNT", "0");

/// 명령 용도별 환경 변수 프로파일 (명세 2.3 실행 환경 표)
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EnvProfile {
    /// 백그라운드 파싱 읽기: `LC_ALL=C`, `GIT_OPTIONAL_LOCKS=0`, `GIT_NO_LAZY_FETCH=1`
    ReadBackground,
    /// 사용자 새로고침 읽기: `LC_ALL=C`, `GIT_NO_LAZY_FETCH=1` (`GIT_OPTIONAL_LOCKS` 미설정)
    ReadInteractive,
    /// 쓰기(commit, merge, checkout …): `LC_ALL` 없음(hook 의 한글 출력 보호),
    /// 편집기는 `true` 로 대체해 메시지 입력 대기를 막는다
    Write,
    /// 네트워크(fetch, push, clone …): `Write` + askpass 헬퍼 (러너가 런타임에 추가)
    Network,
}

impl EnvProfile {
    /// 모든 프로파일에 공통으로 설정하는 변수
    pub const COMMON: &[(&str, &str)] = &[
        ("GIT_TERMINAL_PROMPT", "0"),
        ("GIT_PAGER", "cat"),
        // 경로 인자는 항상 글자 그대로다. 글롭이면 `app/[id]/x` 가 `app/i/x` 까지 건드린다
        ("GIT_LITERAL_PATHSPECS", "1"),
        // 힌트 분류가 영어 메시지 패턴이다. 메시지 언어만 고정하고 `LC_ALL` 은 건드리지 않는다
        // (쓰기 명령은 훅의 UTF-8 처리를 위해 사용자 로캘을 유지한다)
        ("LANGUAGE", "en"),
    ];

    /// 이 프로파일에서 추가로 설정하는 변수
    pub fn vars(self) -> &'static [(&'static str, &'static str)] {
        match self {
            EnvProfile::ReadBackground => &[
                ("LC_ALL", "C"),
                ("GIT_OPTIONAL_LOCKS", "0"),
                ("GIT_NO_LAZY_FETCH", "1"),
            ],
            EnvProfile::ReadInteractive => &[("LC_ALL", "C"), ("GIT_NO_LAZY_FETCH", "1")],
            EnvProfile::Write | EnvProfile::Network => {
                &[("GIT_EDITOR", "true"), ("GIT_SEQUENCE_EDITOR", "true")]
            }
        }
    }

    /// 저장소 상태를 바꾸는 프로파일인지 (명령 로그 영속화·쓰기 큐 대상)
    pub fn is_write(self) -> bool {
        matches!(self, EnvProfile::Write | EnvProfile::Network)
    }
}
