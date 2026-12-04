import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanArtifacts, processAlive } from './artifacts.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JSON_MANIFESTS = [
  'package.json',
  'apps/desktop/package.json',
  'apps/desktop/src-tauri/tauri.conf.json',
  ...['ipc', 'ui', 'graph-view', 'diff-view', 'merge-editor', 'terminal', 'storage'].map(
    (name) => `packages/${name}/package.json`,
  ),
];
const MOCK_KEYS = ['VITE_MGIT_MOCK', 'VITE_MGIT_MOCK_SCENE'];
const TARGET = 'aarch64-apple-darwin';

/** 릴리스 버전은 macOS 메타데이터에 그대로 기록할 정규 X.Y.Z만 받는다. */
export function validateVersion(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version ?? ''))
    throw new Error('Version must be X.Y.Z without leading zeroes or prerelease/build suffixes.');
  return version;
}

/** 셸 해석 없이 명령을 실행하며 실패를 다음 단계로 넘기지 않는다. */
function command(program, args, options = {}) {
  const result = spawnSync(program, args, {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw new Error(`${program}: ${result.error.message}`);
  if (result.status !== 0)
    throw new Error(`${program} failed (${result.status}): ${(result.stderr ?? '').trim()}`);
  return (result.stdout ?? '').trim();
}

/** 필요한 TOML 구획만 읽어 의존성 버전과 주석을 보존한다. */
function section(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const start = new RegExp(`^\\[${escaped}\\][^\\r\\n]*\\r?\\n`, 'm').exec(text);
  if (!start) throw new Error(`Missing TOML section [${name}].`);
  const from = start.index + start[0].length;
  const next = /^\[/m.exec(text.slice(from));
  return { from, to: next ? from + next.index : text.length };
}

/** TOML 버전 필드 하나만 확인하거나 교체한다. */
function tomlVersion(text, sectionName, version) {
  const { from, to } = section(text, sectionName);
  const body = text.slice(from, to);
  const matches = [...body.matchAll(/^version\s*=\s*"([^"]+)"/gm)];
  if (matches.length !== 1) throw new Error(`Expected one version in [${sectionName}].`);
  if (version === undefined) return matches[0][1];
  const updated = body.replace(
    /^(version\s*=\s*")[^"]+(".*)$/m,
    (_match, before, after) => `${before}${version}${after}`,
  );
  return text.slice(0, from) + updated + text.slice(to);
}

/** 워크스페이스 내부 crate 이름을 실제 매니페스트에서 얻는다. */
function internalCrates(root) {
  const files = ['apps/desktop/src-tauri/Cargo.toml', 'bench/mgit-bench/Cargo.toml'];
  for (const entry of fs.readdirSync(path.join(root, 'crates'), { withFileTypes: true }))
    if (entry.isDirectory() && fs.existsSync(path.join(root, 'crates', entry.name, 'Cargo.toml')))
      files.push(`crates/${entry.name}/Cargo.toml`);
  return files.map((file) => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const bounds = section(text, 'package');
    const name = /^name\s*=\s*"([^"]+)"/m.exec(text.slice(bounds.from, bounds.to))?.[1];
    if (!name) throw new Error(`Missing package name: ${file}`);
    return name;
  });
}

/** Cargo.lock에서는 source 없는 내부 crate 버전만 갱신하며 외부 의존성은 그대로 둔다. */
export function syncCargoLock(text, names, version) {
  const found = new Set();
  const result = text.replace(
    /^\[\[package\]\][\s\S]*?(?=^\[\[package\]\]|$(?![\s\S]))/gm,
    (block) => {
      const name = /^name\s*=\s*"([^"]+)"/m.exec(block)?.[1];
      if (!names.includes(name) || /^source\s*=/m.test(block)) return block;
      if (found.has(name)) throw new Error(`Duplicate local Cargo.lock package: ${name}`);
      if ([...block.matchAll(/^version\s*=\s*"([^"]+)"/gm)].length !== 1)
        throw new Error(`Missing local Cargo.lock version: ${name}`);
      found.add(name);
      return block.replace(
        /^(version\s*=\s*")[^"]+(".*)$/m,
        (_match, before, after) => `${before}${version}${after}`,
      );
    },
  );
  for (const name of names)
    if (!found.has(name)) throw new Error(`Missing local Cargo.lock package: ${name}`);
  return result;
}

/** 버전 관련 파일을 미리 전부 검증한 뒤 변경 계획을 만든다. */
export function versionUpdates(root, version) {
  validateVersion(version);
  const updates = new Map();
  for (const file of JSON_MANIFESTS) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const data = JSON.parse(text);
    validateVersion(data.version);
    const fields = [...text.matchAll(/("version"\s*:\s*")[^"]*(")/g)];
    if (fields.length !== 1) throw new Error(`Ambiguous version field: ${file}`);
    updates.set(
      file,
      text.replace(
        /("version"\s*:\s*")[^"]*(")/,
        (_match, prefix, suffix) => `${prefix}${version}${suffix}`,
      ),
    );
  }
  for (const [file, name] of [
    ['Cargo.toml', 'workspace.package'],
    ['crates/mgit-syntax/Cargo.toml', 'package'],
  ]) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    validateVersion(tomlVersion(text, name));
    updates.set(file, tomlVersion(text, name, version));
  }
  updates.set(
    'Cargo.lock',
    syncCargoLock(
      fs.readFileSync(path.join(root, 'Cargo.lock'), 'utf8'),
      internalCrates(root),
      version,
    ),
  );
  return updates;
}

/** 태그를 만들거나 빌드하기 전에 모든 버전과 lockfile이 일치하는지 확인한다. */
export function checkVersions(root) {
  const version = validateVersion(
    JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  );
  const expected = versionUpdates(root, version);
  for (const [file, content] of expected) {
    const current = fs.readFileSync(path.join(root, file), 'utf8');
    if (file.endsWith('.json')) {
      if (JSON.parse(current).version !== version) throw new Error(`Version mismatch: ${file}`);
    } else if (current !== content) throw new Error(`Version mismatch: ${file}`);
  }
  return version;
}

/** 릴리스 화면에 mock 데이터가 포함되는 설정을 환경과 Vite 입력 파일 양쪽에서 차단한다. */
export function checkMock(root, env) {
  for (const key of MOCK_KEYS)
    if ((env[key] ?? '').trim()) throw new Error(`Unset ${key} before releasing.`);
  for (const dir of [root, path.join(root, 'apps/desktop')]) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        !entry.isFile() ||
        !/^\.env(?:\..*)?$/.test(entry.name) ||
        /\.(example|sample)$/.test(entry.name)
      )
        continue;
      const text = fs.readFileSync(path.join(dir, entry.name), 'utf8');
      if (/^\s*(?:export\s+)?VITE_MGIT_MOCK(?:_SCENE)?\s*=/m.test(text))
        throw new Error(
          `Mock setting in environment file: ${path.relative(root, path.join(dir, entry.name))}`,
        );
    }
  }
}

/** 개발·테스트 환경과 배포 설정 변경을 버전 파일·커밋·태그 변경 전에 차단한다. */
export function checkReleaseEnvironment(root, env) {
  const forbidden =
    /^(?:MGIT_(?:RUNTIME_.*|CHECKOUT_ROOT|WORKTREE_ID|TEST_RUN_ID)|VITE_MGIT_RUNTIME_.*|TAURI_CONFIG|TAURI_ENV_DEBUG)$/;
  for (const key of Object.keys(env)) {
    if (forbidden.test(key) && (env[key] ?? '').trim())
      throw new Error(`Unset ${key} before releasing.`);
  }
  for (const directory of [root, path.join(root, 'apps/desktop')]) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (
        !entry.isFile() ||
        !/^\.env(?:\..*)?$/.test(entry.name) ||
        /\.(example|sample)$/.test(entry.name)
      )
        continue;
      const content = fs.readFileSync(path.join(directory, entry.name), 'utf8');
      for (const match of content.matchAll(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=/gm)) {
        if (forbidden.test(match[1]))
          throw new Error(
            `Runtime setting in environment file: ${path.relative(root, path.join(directory, entry.name))}`,
          );
      }
    }
  }
  for (const name of ['tauri.conf.json', 'tauri.macos.conf.json']) {
    const file = path.join(root, 'apps/desktop/src-tauri', name);
    if (!fs.existsSync(file)) continue;
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (
      (config.identifier !== undefined && config.identifier !== 'io.github.motolies.mgit') ||
      (config.productName !== undefined && config.productName !== 'mGit') ||
      config.app?.windows?.some(
        (window) =>
          window.dataStoreIdentifier != null ||
          window.dataDirectory != null ||
          (window.title !== undefined && window.title !== 'mGit'),
      ) ||
      config.app?.appDirectoriesOverride != null
    ) {
      throw new Error(`Non-production Tauri runtime configuration: ${name}`);
    }
  }
  checkMock(root, env);
}

/** 추적 파일과 추적되지 않은 일반 파일까지 확인해 태그와 다른 소스를 빌드하지 않는다. */
function cleanHead(run, root) {
  if (run('git', ['status', '--porcelain=v1', '--untracked-files=normal'], { cwd: root }))
    throw new Error('Release requires a clean working tree (including untracked files).');
  return run('git', ['rev-parse', 'HEAD'], { cwd: root });
}

/** HEAD의 릴리스 태그가 하나이며 annotated tag이고 버전이 일치하는지 확인한다. */
export function checkTag(run, root, version) {
  const tags = run('git', ['tag', '--points-at', 'HEAD'], { cwd: root })
    .split(/\r?\n/)
    .filter((tag) => /^v\d/.test(tag));
  if (tags.length !== 1 || tags[0] !== `v${version}`)
    throw new Error(`HEAD must have exactly one release tag: v${version}`);
  if (run('git', ['cat-file', '-t', `refs/tags/${tags[0]}`], { cwd: root }) !== 'tag')
    throw new Error(`${tags[0]} must be an annotated tag.`);
  return tags[0];
}

/** 공개 pin과 키체인의 실제 서명 identity를 대조하며 암호를 읽거나 출력하지 않는다. */
export function checkIdentity(run, root, now = new Date()) {
  const pin = JSON.parse(
    fs.readFileSync(path.join(root, 'packaging/signing-identity.json'), 'utf8'),
  );
  if (
    pin.schemaVersion !== 1 ||
    pin.commonName !== 'mGit' ||
    !/^[A-F0-9]{40}$/.test(pin.sha1) ||
    !/^[A-F0-9]{64}$/.test(pin.sha256)
  )
    throw new Error('Invalid signing identity pin. Run signing:setup first.');
  if (!(Date.parse(pin.notAfter) > now.getTime())) throw new Error('Signing identity has expired.');
  const state = JSON.parse(
    run('swift', ['-suppress-warnings', 'scripts/signing-identity.swift', 'status', '--json'], {
      cwd: root,
    }),
  );
  if (
    state.status !== 'ready' ||
    ['commonName', 'sha1', 'sha256', 'notAfter'].some((key) => state[key] !== pin[key])
  )
    throw new Error(
      'Signing identity is missing, ambiguous, untrusted, or does not match the pin.',
    );
  return pin;
}

/** 파일을 스트림 없이 해시하고 공개 검증용 SHA-256 문자열로 반환한다. */
function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/** 앱에 함께 싣는 라이선스·고지 파일 (tauri.conf.json 의 bundle.resources 와 같다) */
const NOTICES = ['LICENSE', 'THIRD-PARTY-NOTICES.md'];

/** 배포하는 사본마다 고지가 있어야 하는 구성 요소(내장 글꼴 OFL 등)가 있어, 앱 안의 고지가 저장소 원본과 같은지 확인한다. */
function verifyNotices(app, root) {
  for (const name of NOTICES) {
    const bundled = path.join(app, 'Contents/Resources', name);
    if (!fs.existsSync(bundled) || sha256(bundled) !== sha256(path.join(root, name)))
      throw new Error(`Bundled ${name} is missing or differs from the repository.`);
  }
}

/** 터미널 명령 `mgit` 이 저장소 원본 그대로, 실행 가능한 채로 앱에 들어 있는지 확인한다. */
function verifyLauncher(app, root) {
  const bundled = path.join(app, 'Contents/Resources/bin/mgit');
  if (
    !fs.existsSync(bundled) ||
    sha256(bundled) !== sha256(path.join(root, 'packaging/macos/mgit')) ||
    (fs.statSync(bundled).mode & 0o111) !== 0o111
  )
    throw new Error('Bundled mgit command is missing, not executable, or differs.');
}

/** 최종 앱의 버전·아키텍처·고지·터미널 명령·서명과 내장 leaf 인증서를 검증한다. */
export function verifyApp(run, app, expected, scratch) {
  const plist = path.join(app, 'Contents/Info.plist');
  const get = (key) => run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist]);
  for (const key of ['CFBundleShortVersionString', 'CFBundleVersion'])
    if (get(key) !== expected.version)
      throw new Error(`${key} does not match v${expected.version}.`);
  if (get('CFBundleIdentifier') !== 'io.github.motolies.mgit')
    throw new Error('Unexpected bundle identifier.');
  if (get('LSMinimumSystemVersion') !== '15.0')
    throw new Error('Unexpected minimum macOS version.');
  // `mgit` 명령은 폴더 열기 이벤트로 앱을 연다
  if (get('CFBundleDocumentTypes.0.LSItemContentTypes.0') !== 'public.folder')
    throw new Error('The app does not declare folders as an openable type.');
  const executable = get('CFBundleExecutable');
  if (executable !== 'mgit-desktop') throw new Error('Unexpected bundle executable.');
  const binary = path.join(app, 'Contents/MacOS', executable);
  if (run('/usr/bin/lipo', ['-archs', binary]).trim() !== 'arm64')
    throw new Error('Release must contain only arm64.');
  verifyNotices(app, expected.root);
  verifyLauncher(app, expected.root);
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  const prefix = path.join(fs.mkdtempSync(path.join(scratch, 'certificate-')), 'leaf-');
  run('/usr/bin/codesign', ['--display', `--extract-certificates=${prefix}`, app]);
  const cert = `${prefix}0`;
  if (!fs.existsSync(cert) || sha256(cert).toUpperCase() !== expected.identity.sha256)
    throw new Error('Embedded signing certificate does not match the pinned identity.');
  return { binarySha256: sha256(binary), bundleVersion: expected.version };
}

/** DMG를 읽기 전용으로 붙여 안에 든 앱까지 확인한 뒤 반드시 해제한다. */
export function verifyDmg(run, dmg, expected, scratch, appInfo) {
  run('/usr/bin/hdiutil', ['verify', dmg]);
  const mount = path.join(scratch, 'mount');
  fs.mkdirSync(mount);
  let mounted = false;
  try {
    run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mount, dmg]);
    mounted = true;
    if (fs.readlinkSync(path.join(mount, 'Applications')) !== '/Applications')
      throw new Error('DMG must contain an Applications link.');
    const contents = verifyApp(run, path.join(mount, 'mGit.app'), expected, scratch);
    if (contents.binarySha256 !== appInfo.binarySha256)
      throw new Error('DMG contains a different application binary.');
  } finally {
    if (mounted) run('/usr/bin/hdiutil', ['detach', mount]);
  }
}

/** 지정 identity로 빌드하고 Finder를 여는 DMG 레이아웃 단계는 생략한다. */
function buildEnvironment(env, identity, targetDir) {
  const result = {
    ...env,
    APPLE_SIGNING_IDENTITY: identity.sha1,
    CARGO_TARGET_DIR: targetDir,
    CI: 'true',
    TAURI_BUNDLER_DMG_IGNORE_CI: 'false',
  };
  for (const key of [
    ...MOCK_KEYS,
    'TAURI_CONFIG',
    'TAURI_ENV_DEBUG',
    'APPLE_CERTIFICATE',
    'APPLE_CERTIFICATE_PASSWORD',
    'APPLE_ID',
    'APPLE_PASSWORD',
    'APPLE_TEAM_ID',
    'APPLE_API_KEY',
    'APPLE_API_ISSUER',
    'APPLE_API_KEY_PATH',
  ])
    delete result[key];
  return result;
}

/**
 * 릴리스 잠금을 잡고 { fd, lock }을 돌려준다. 잠금 파일에는 이 프로세스의 PID를 적는다.
 * 남은 잠금의 PID가 끝난 프로세스면 잠금을 넘겨받고, 살아 있거나 PID를 읽을 수 없으면(옛 빈 잠금 포함)
 * 지우지 않고 PID와 경로를 담아 실패한다. 잠금을 잡은 뒤에는 남은 `.staging-*` 폴더를 지운다:
 * staging 은 잠금 안에서만 만들므로 지금 남은 것은 끝난 실행의 찌꺼기다.
 */
function acquireReleaseLock(releases) {
  const lock = path.join(releases, '.release.lock');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let fd;
    try {
      fd = fs.openSync(lock, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    if (fd !== undefined) {
      try {
        fs.writeSync(fd, `${process.pid}\n`);
        for (const name of fs.readdirSync(releases))
          if (name.startsWith('.staging-'))
            fs.rmSync(path.join(releases, name), { recursive: true, force: true });
      } catch (error) {
        fs.closeSync(fd);
        fs.unlinkSync(lock);
        throw error;
      }
      return { fd, lock };
    }
    let text;
    try {
      text = fs.readFileSync(lock, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') continue; // 방금 풀렸다
      throw error;
    }
    const owner = /^([1-9]\d*)\n?$/.exec(text)?.[1];
    if (owner === undefined)
      throw new Error(
        `Release lock has no owner PID: ${lock}. Remove it only if no release is running.`,
      );
    if (processAlive(Number(owner)))
      throw new Error(`Another release is running (PID ${owner}): ${lock}`);
    fs.rmSync(lock, { force: true });
  }
  throw new Error(`Could not take over the release lock: ${lock}`);
}

/** 검증된 결과를 임시 폴더에서 완성한 뒤 버전 디렉터리로 한 번만 게시한다. */
function packageMacos(ctx, info) {
  const { root, run, env } = ctx;
  const releases = path.join(root, 'release');
  fs.mkdirSync(releases, { recursive: true });
  const output = path.join(releases, info.tag);
  if (fs.existsSync(output)) throw new Error(`Release already exists: release/${info.tag}`);
  const { fd, lock } = acquireReleaseLock(releases);
  let stage;
  try {
    stage = fs.mkdtempSync(path.join(releases, `.staging-${info.tag}-`));
    const buildRoot = path.join(root, 'target');
    const bundle = path.join(buildRoot, TARGET, 'release/bundle');
    fs.rmSync(bundle, { recursive: true, force: true });
    run(
      'pnpm',
      [
        '-F',
        '@mgit/desktop',
        'tauri',
        'build',
        '--target',
        TARGET,
        '--bundles',
        'app,dmg',
        '--config',
        JSON.stringify({ bundle: { macOS: { signingIdentity: info.identity.sha1 } } }),
        '--',
        '--locked',
      ],
      {
        cwd: root,
        env: buildEnvironment(env, info.identity, buildRoot),
        stdio: 'inherit',
      },
    );
    const app = path.join(stage, 'mGit.app');
    const dmgName = `mGit_${info.version}_aarch64.dmg`;
    fs.cpSync(path.join(bundle, 'macos/mGit.app'), app, {
      recursive: true,
      preserveTimestamps: true,
      dereference: false,
      verbatimSymlinks: true,
      errorOnExist: true,
    });
    fs.copyFileSync(
      path.join(bundle, 'dmg', dmgName),
      path.join(stage, dmgName),
      fs.constants.COPYFILE_EXCL,
    );
    const scratchRoot = path.join(root, 'target/tmp');
    fs.mkdirSync(scratchRoot, { recursive: true });
    const scratch = fs.mkdtempSync(path.join(scratchRoot, 'release-verify-'));
    let appInfo;
    try {
      const expected = { ...info, root };
      appInfo = verifyApp(run, app, expected, scratch);
      verifyDmg(run, path.join(stage, dmgName), expected, scratch, appInfo);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
    if (
      cleanHead(run, root) !== info.commit ||
      checkTag(run, root, checkVersions(root)) !== info.tag
    )
      throw new Error('Source changed during the release build.');
    const manifest = {
      schemaVersion: 1,
      product: 'mGit',
      version: info.version,
      tag: info.tag,
      commit: info.commit,
      target: TARGET,
      bundleIdentifier: 'io.github.motolies.mgit',
      minimumSystemVersion: '15.0',
      signing: info.identity,
      notarized: false,
      executableSha256: appInfo.binarySha256,
      dmgSha256: sha256(path.join(stage, dmgName)),
    };
    fs.writeFileSync(path.join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    fs.writeFileSync(
      path.join(stage, 'SHA256SUMS'),
      `${manifest.dmgSha256}  ${dmgName}\n${sha256(path.join(stage, 'manifest.json'))}  manifest.json\n${appInfo.binarySha256}  mGit.app/Contents/MacOS/mgit-desktop\n`,
    );
    if (fs.existsSync(output)) throw new Error(`Release already exists: release/${info.tag}`);
    fs.renameSync(stage, output);
    stage = undefined;
    return { ...info, output: path.relative(root, output) };
  } finally {
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

/** 릴리스 뒤 전체 정리의 기본 구현. 항목 줄은 stderr 로 보내 stdout 의 JSON 결과를 지킨다. */
function cleanReleaseArtifacts(root) {
  const { mode, deleted, deletedKB, skipped, skippedKB, failed } = cleanArtifacts({
    root,
    all: true,
    log: (line) => console.error(line),
  });
  if (failed) console.error(`Warning: ${failed} build artifact items could not be removed.`);
  return { mode, deleted, deletedKB, skipped, skippedKB, failed };
}

/** 게시를 마친 checkout 의 `target/` 을 정리한다. 실패해도 이미 게시한 릴리스는 성공으로 두고 경고만 남긴다. */
function cleanAfterRelease(ctx) {
  try {
    return ctx.clean(ctx.root);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Warning: build artifact cleanup failed: ${message}`);
    return { error: message };
  }
}

/** 버전 변경만 커밋하고 기존 검증·태그·패키징 단계를 순서대로 재사용한다. */
function releaseAll(ctx, requested, dryRun, keepArtifacts) {
  const version = requested === undefined ? checkVersions(ctx.root) : validateVersion(requested);
  cleanHead(ctx.run, ctx.root);
  if (ctx.platform !== 'darwin' || ctx.arch !== 'arm64')
    throw new Error('Release requires a native Apple Silicon macOS host.');
  checkIdentity(ctx.run, ctx.root, ctx.now);
  const tag = `v${version}`;
  if (fs.existsSync(path.join(ctx.root, 'release', tag)))
    throw new Error(`Release already exists: release/${tag}`);
  const updates = versionUpdates(ctx.root, version);
  const changed = [...updates.keys()].filter(
    (file) => fs.readFileSync(path.join(ctx.root, file), 'utf8') !== updates.get(file),
  );
  const exists = ctx.run('git', ['tag', '--list', tag], { cwd: ctx.root }) !== '';
  if (exists) {
    if (changed.length) throw new Error(`Tag already exists: ${tag}`);
    checkTag(ctx.run, ctx.root, version);
  } else if (!changed.length) {
    const headTags = ctx.run('git', ['tag', '--points-at', 'HEAD'], { cwd: ctx.root });
    if (headTags.split(/\r?\n/).some((name) => /^v\d/.test(name)))
      throw new Error('HEAD already has a release tag.');
  }
  if (dryRun)
    return {
      action: 'all',
      version,
      tag,
      dryRun,
      files: changed,
      steps: [
        ...(changed.length ? ['prepare', 'commit'] : []),
        ...(exists ? [] : ['tag']),
        'check',
        'macos',
      ],
    };
  if (changed.length) {
    main(['prepare', version], ctx);
    ctx.run('git', ['add', '--', ...changed], { cwd: ctx.root });
    ctx.run('git', ['commit', '-m', `릴리스 버전 ${tag} 준비`], { cwd: ctx.root });
  }
  if (!exists) main(['tag'], ctx);
  main(['check'], ctx);
  return main(keepArtifacts ? ['macos', '--keep-artifacts'] : ['macos'], ctx);
}

/** 릴리스 준비·검사·로컬 태그·macOS 패키징의 공통 진입점이다. */
export function main(args, options = {}) {
  const ctx = {
    root: ROOT,
    run: command,
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    now: new Date(),
    clean: cleanReleaseArtifacts,
    ...options,
  };
  const dryRun = args.includes('--dry-run');
  const keepArtifacts = args.includes('--keep-artifacts');
  const values = args.filter((value) => value !== '--dry-run' && value !== '--keep-artifacts');
  const [action, versionArg, ...rest] = values;
  if (
    !['prepare', 'check', 'tag', 'macos', 'all'].includes(action) ||
    rest.length ||
    (!['prepare', 'all'].includes(action) && versionArg !== undefined)
  )
    throw new Error(
      'Usage: release.mjs prepare X.Y.Z|check|tag|macos|all [X.Y.Z] [--dry-run] [--keep-artifacts]',
    );
  checkReleaseEnvironment(ctx.root, ctx.env);
  if (action === 'all') return releaseAll(ctx, versionArg, dryRun, keepArtifacts);
  if (action === 'prepare') {
    const updates = versionUpdates(ctx.root, versionArg);
    if (!dryRun) {
      cleanHead(ctx.run, ctx.root);
      for (const [file, text] of updates) fs.writeFileSync(path.join(ctx.root, file), text);
    }
    return { action, version: versionArg, dryRun, files: [...updates.keys()] };
  }
  const version = checkVersions(ctx.root);
  const commit = cleanHead(ctx.run, ctx.root);
  if (action === 'tag') {
    const tag = `v${version}`;
    const existing = ctx.run('git', ['tag', '--list', tag], { cwd: ctx.root });
    if (existing) throw new Error(`Tag already exists: ${tag}`);
    const headTags = ctx
      .run('git', ['tag', '--points-at', 'HEAD'], { cwd: ctx.root })
      .split(/\r?\n/)
      .filter((name) => /^v\d/.test(name));
    if (headTags.length) throw new Error('HEAD already has a release tag.');
    if (!dryRun)
      ctx.run('git', ['-c', 'tag.gpgSign=false', 'tag', '-a', tag, '-m', `mGit ${tag}`, commit], {
        cwd: ctx.root,
      });
    return { action, version, tag, commit, dryRun, pushed: false };
  }
  const tag = checkTag(ctx.run, ctx.root, version);
  if (ctx.platform !== 'darwin' || ctx.arch !== 'arm64')
    throw new Error('Release requires a native Apple Silicon macOS host.');
  const identity = checkIdentity(ctx.run, ctx.root, ctx.now);
  const info = { action, version, tag, commit, identity, dryRun };
  if (action === 'check' || dryRun) return { ...info, output: `release/${tag}`, target: TARGET };
  // 정리는 게시와 릴리스 잠금 해제가 끝난 뒤에 한 번만 한다
  const result = packageMacos(ctx, info);
  return keepArtifacts ? result : { ...result, artifacts: cleanAfterRelease(ctx) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
