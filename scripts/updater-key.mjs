// 앱 업데이트 파일에 쓰는 서명 키를 만들고 검사·백업·복원한다. 개인키는 명령 인자·출력·오류 문구에 싣지 않는다.
import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECURITY = '/usr/bin/security';
const PIN = 'packaging/updater-key.json';
/** 로그인 키체인에서 이 키를 찾는 이름. 계정 칸에는 키 id 를 적는다. */
const SERVICE = 'io.github.motolies.mgit.updater-key';
/** Ed25519 공개키 32바이트를 Node 가 읽는 DER SPKI 로 만드는 접두 */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const UNTRUSTED = 'untrusted comment: ';
const TRUSTED = 'trusted comment: ';

/** 셸 해석 없이 명령을 실행하며 실패를 다음 단계로 넘기지 않는다. */
export function command(program, args, options = {}) {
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

/** 군더더기 없는 base64 만 받는다. 줄바꿈 하나만 섞여도 앱의 업데이터가 읽지 못하기 때문이다. */
function decodeBase64(text, label) {
  const bytes = Buffer.from(text, 'base64');
  if (!bytes.length || bytes.toString('base64') !== text)
    throw new Error(`${label} is not valid base64.`);
  return bytes;
}

/** minisign 은 키 id 8바이트를 리틀 엔디언 숫자로 보고 16진수로 적는다. */
function formatKeyId(bytes) {
  return Buffer.from(bytes).reverse().toString('hex').toUpperCase();
}

/** Tauri 의 pubkey 값(base64 한 줄)에서 키 id 와 검증용 공개키를 얻는다. */
export function parsePublicKey(publicKey) {
  const lines = decodeBase64(publicKey, 'Updater public key')
    .toString('utf8')
    .trimEnd()
    .split('\n');
  if (lines.length !== 2 || !lines[0].startsWith(UNTRUSTED))
    throw new Error('Updater public key is not a minisign public key.');
  const bytes = decodeBase64(lines[1], 'Updater public key');
  if (bytes.length !== 42 || bytes.toString('latin1', 0, 2) !== 'Ed')
    throw new Error('Updater public key is not a minisign Ed25519 key.');
  return {
    keyId: formatKeyId(bytes.subarray(2, 10)),
    key: createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, bytes.subarray(10)]),
      format: 'der',
      type: 'spki',
    }),
  };
}

/** trusted comment 의 탭으로 나뉜 `이름:값` 을 객체로 바꾼다(timestamp·file·version). */
export function parseTrustedComment(comment) {
  return Object.fromEntries(
    comment.split('\t').map((field) => {
      const colon = field.indexOf(':');
      return colon < 0 ? [field, ''] : [field.slice(0, colon), field.slice(colon + 1)];
    }),
  );
}

/**
 * `.sig` 파일의 내용을 공개키로 검증하고 키 id 와 trusted comment 의 값을 돌려준다.
 * 파일 서명과, 서명·trusted comment 를 함께 묶은 전역 서명이 모두 맞아야 한다.
 */
export function verifySignature(data, signature, publicKey) {
  const expected = parsePublicKey(publicKey);
  const lines = decodeBase64(signature, 'Updater signature').toString('utf8').trimEnd().split('\n');
  if (lines.length !== 4 || !lines[0].startsWith(UNTRUSTED) || !lines[2].startsWith(TRUSTED))
    throw new Error('Updater signature is not a minisign signature.');
  const signed = decodeBase64(lines[1], 'Updater signature');
  const globalSignature = decodeBase64(lines[3], 'Updater signature');
  if (
    signed.length !== 74 ||
    globalSignature.length !== 64 ||
    signed.toString('latin1', 0, 2) !== 'ED'
  )
    throw new Error('Updater signature is not a prehashed minisign signature.');
  const keyId = formatKeyId(signed.subarray(2, 10));
  if (keyId !== expected.keyId)
    throw new Error(`Updater signature was made with a different key: ${keyId}`);
  const body = signed.subarray(10);
  if (!verify(null, createHash('blake2b512').update(data).digest(), expected.key, body))
    throw new Error('Updater signature does not match the file.');
  const comment = lines[2].slice(TRUSTED.length);
  if (!verify(null, Buffer.concat([body, Buffer.from(comment)]), expected.key, globalSignature))
    throw new Error('Updater signature does not match its trusted comment.');
  return { keyId, ...parseTrustedComment(comment) };
}

/** 커밋된 공개 정보를 읽어 형식을 검사한다. 파일이 없으면 undefined 를 돌려준다. */
function readPin(root) {
  const file = path.join(root, PIN);
  if (!fs.existsSync(file)) return undefined;
  const { schemaVersion, keyId, publicKey } = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (
    schemaVersion !== 1 ||
    typeof publicKey !== 'string' ||
    parsePublicKey(publicKey).keyId !== keyId
  )
    throw new Error(`Invalid updater key pin: ${PIN}`);
  return { keyId, publicKey };
}

/** 상속된 서명 변수를 지우고, 키를 주면 그 키와 빈 암호만 넣은 자식 프로세스 환경을 만든다. */
export function signingEnvironment(env, secret) {
  const result = Object.fromEntries(
    Object.entries(env).filter(([key]) => !key.startsWith('TAURI_SIGNING_')),
  );
  if (secret !== undefined) {
    result.TAURI_SIGNING_PRIVATE_KEY = secret;
    result.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '';
  }
  return result;
}

/** 비밀을 다루는 명령의 오류에 비밀이 섞여 나오지 않게 가린다. 원래 오류를 cause 로도 남기지 않는다. */
function guarded(secret, action) {
  try {
    return action();
  } catch (error) {
    throw new Error(String(error?.message ?? error).replaceAll(secret, '[hidden]'));
  }
}

/** 키체인 항목이 있는지 본다. "없음"(44)만 false 이고, 잠김 같은 다른 오류는 그대로 올린다. */
function hasKeychainItem(ctx, keyId) {
  const account = keyId === undefined ? [] : ['-a', keyId];
  try {
    ctx.run(SECURITY, ['find-generic-password', '-s', ctx.service, ...account, ctx.keychain]);
    return true;
  } catch (error) {
    if (/failed \(44\)/.test(error.message)) return false;
    throw error;
  }
}

/** 키체인에서 개인키를 읽는다. 돌려준 값은 자식 프로세스의 환경이나 백업 파일에만 쓴다. */
function readKeychainItem(ctx, keyId) {
  return ctx.run(SECURITY, [
    'find-generic-password',
    '-s',
    ctx.service,
    '-a',
    keyId,
    '-w',
    ctx.keychain,
  ]);
}

/**
 * 개인키를 키체인에 새로 넣는다. 인자로 넘기면 다른 프로세스가 `ps` 로 볼 수 있어 명령을 표준 입력으로 준다.
 * 덮어쓰기(-U)를 쓰지 않으므로 같은 항목이 이미 있으면 security 가 실패한다.
 */
function addKeychainItem(ctx, keyId, secret) {
  const input = `add-generic-password -s "${ctx.service}" -a "${keyId}" -l "mGit updater key" -w "${secret}" "${ctx.keychain}"\n`;
  guarded(secret, () => ctx.run(SECURITY, ['-i'], { input }));
}

/** `target/tmp` 아래 임시 폴더에서 작업하고 반드시 지운다. */
function withScratch(root, action) {
  const parent = path.join(root, 'target/tmp');
  fs.mkdirSync(parent, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(parent, 'updater-key-'));
  try {
    return action(scratch);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** 개인키로 임시 파일을 실제로 서명해 공개키로 검증되는지 본다. 서명 명령 자체의 실패는 오류로 올린다. */
function keysMatch(ctx, secret, publicKey) {
  return withScratch(ctx.root, (scratch) => {
    const file = path.join(scratch, 'probe');
    const data = randomBytes(32);
    fs.writeFileSync(file, data);
    guarded(secret, () =>
      ctx.run('pnpm', ['-F', '@mgit/desktop', 'exec', 'tauri', 'signer', 'sign', file], {
        cwd: ctx.root,
        env: signingEnvironment(ctx.env, secret),
      }),
    );
    const signature = fs.readFileSync(`${file}.sig`, 'utf8');
    try {
      verifySignature(data, signature, publicKey);
      return true;
    } catch {
      return false;
    }
  });
}

/** 주입하지 않은 실행 환경을 기본값으로 채운다. */
function context(options) {
  return {
    root: ROOT,
    run: command,
    env: process.env,
    now: new Date(),
    service: SERVICE,
    keychain: path.join(os.homedir(), 'Library/Keychains/login.keychain-db'),
    ...options,
  };
}

/** 고정한 공개키와 키체인의 개인키가 짝인지 판정한다. 결과에는 공개 정보만 담는다. */
export function keyStatus(options = {}) {
  const ctx = context(options);
  const pin = readPin(ctx.root);
  if (!pin) return { status: 'missing', reason: `${PIN} does not exist.` };
  if (!hasKeychainItem(ctx, pin.keyId))
    return { status: 'missing', ...pin, reason: 'The private key is not in the login keychain.' };
  if (!keysMatch(ctx, readKeychainItem(ctx, pin.keyId), pin.publicKey))
    return {
      status: 'mismatch',
      ...pin,
      reason: 'The keychain key does not match the pinned public key.',
    };
  return { status: 'ready', ...pin };
}

/** 빌드에 넘길 개인키를 읽는다. 준비 상태는 호출하는 쪽이 keyStatus 로 먼저 확인한다. */
export function readPrivateKey(keyId, options = {}) {
  return readKeychainItem(context(options), keyId);
}

/** 백업 묶음 폴더를 본인만 읽을 수 있게 새로 만든다. */
function createBundle(ctx, name) {
  const parent = path.join(ctx.root, 'signing');
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const time = ctx.now.toISOString().replace(/[-:]|\.\d+/g, '');
  const bundle = path.join(
    parent,
    `mGit-updater-${name}-${time}-${randomBytes(4).toString('hex')}`,
  );
  fs.mkdirSync(bundle, { mode: 0o700 });
  return bundle;
}

/** 키 파일의 내용을 읽는다. 한 줄 base64 가 아니면 키체인 명령에 넣지 않는다. */
function readKeyFile(file) {
  const text = fs.readFileSync(file, 'utf8').trim();
  decodeBase64(text, path.basename(file));
  return text;
}

/** 키를 만들어 백업·고정 파일·키체인에 차례로 둔다. 이미 쓰는 키가 있으면 아무것도 바꾸지 않는다. */
function setup(ctx) {
  if (fs.existsSync(path.join(ctx.root, PIN)))
    throw new Error(`${PIN} already exists. Restore the key with updater:import.`);
  if (hasKeychainItem(ctx)) throw new Error('An updater key already exists in the login keychain.');
  let bundle = createBundle(ctx, 'new');
  let secret;
  let publicKey;
  let keyId;
  try {
    const file = path.join(bundle, 'updater.key');
    ctx.run(
      'pnpm',
      ['-F', '@mgit/desktop', 'exec', 'tauri', 'signer', 'generate', '-w', file, '--ci'],
      { cwd: ctx.root, env: signingEnvironment(ctx.env) },
    );
    for (const name of [file, `${file}.pub`]) fs.chmodSync(name, 0o600);
    secret = readKeyFile(file);
    publicKey = readKeyFile(`${file}.pub`);
    ({ keyId } = parsePublicKey(publicKey));
    if (!keysMatch(ctx, secret, publicKey))
      throw new Error('The generated updater key failed its signing check.');
    const named = path.join(
      path.dirname(bundle),
      path.basename(bundle).replace('-new-', `-${keyId}-`),
    );
    fs.renameSync(bundle, named);
    bundle = named;
  } catch (error) {
    // 아직 어디에도 등록하지 않은 키라서 남기지 않는다
    fs.rmSync(bundle, { recursive: true, force: true });
    throw error;
  }
  // 키체인 단계에서 멈춰도 같은 백업을 import 해 이어 갈 수 있도록 공개키를 먼저 고정한다
  fs.writeFileSync(
    path.join(ctx.root, PIN),
    `${JSON.stringify({ schemaVersion: 1, keyId, publicKey }, null, 2)}\n`,
    { flag: 'wx' },
  );
  const relative = path.relative(ctx.root, bundle);
  try {
    addKeychainItem(ctx, keyId, secret);
    requireReady(ctx);
  } catch (error) {
    throw new Error(
      `${error.message}\nThe key is kept in ${relative}. Continue with: pnpm updater:import --bundle ${relative}`,
    );
  }
  return { action: 'setup', status: 'ready', keyId, pin: PIN, bundle: relative };
}

/** 준비된 키가 아니면 이유를 담아 중단한다. */
function requireReady(ctx) {
  const state = keyStatus(ctx);
  if (state.status !== 'ready')
    throw new Error(`Updater key is not ready (${state.status}): ${state.reason}`);
  return state;
}

/** 키체인의 키와 고정한 공개키로 새 백업 묶음을 만든다. */
function exportKey(ctx) {
  const { keyId, publicKey } = requireReady(ctx);
  const secret = readKeychainItem(ctx, keyId);
  const bundle = createBundle(ctx, keyId);
  const write = { flag: 'wx', mode: 0o600 };
  fs.writeFileSync(path.join(bundle, 'updater.key'), secret, write);
  fs.writeFileSync(path.join(bundle, 'updater.key.pub'), publicKey, write);
  return { action: 'export', keyId, bundle: path.relative(ctx.root, bundle) };
}

/** 백업의 파일이 링크가 아닌 일반 파일이고 다른 사용자가 읽을 수 없는지 확인한다. */
function requirePrivateFile(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`Missing backup file: ${file}`);
  if (stat.mode & 0o077) throw new Error(`Backup file must have mode 0600: ${file}`);
}

/** 고정한 공개키와 짝인 백업만 키체인에 넣는다. 쓰기 전에 확인하므로 다르면 기존 항목은 그대로다. */
function importKey(ctx, bundle) {
  const pin = readPin(ctx.root);
  if (!pin) throw new Error(`${PIN} does not exist, so the backup cannot be checked.`);
  const file = path.join(bundle, 'updater.key');
  for (const name of [file, `${file}.pub`]) requirePrivateFile(name);
  if (readKeyFile(`${file}.pub`) !== pin.publicKey)
    throw new Error(`The backup public key does not match ${PIN}.`);
  const secret = readKeyFile(file);
  if (!keysMatch(ctx, secret, pin.publicKey))
    throw new Error('The backup private key does not match its public key.');
  const exists = hasKeychainItem(ctx, pin.keyId);
  if (exists && readKeychainItem(ctx, pin.keyId) !== secret)
    throw new Error(
      `A different key is stored for ${pin.keyId}. Remove it in Keychain Access before importing.`,
    );
  if (!exists) addKeychainItem(ctx, pin.keyId, secret);
  requireReady(ctx);
  return { action: 'import', status: 'ready', keyId: pin.keyId, added: !exists };
}

/** 키 도구의 공통 진입점이다. 결과에는 공개 정보와 백업 경로만 담는다. */
export function main(args, options = {}) {
  const ctx = context(options);
  const [action, ...rest] = args;
  if (action === 'status' && (!rest.length || (rest.length === 1 && rest[0] === '--json')))
    return { action, ...keyStatus(ctx) };
  if (action === 'setup' && !rest.length) return setup(ctx);
  if (action === 'export' && !rest.length) return exportKey(ctx);
  if (action === 'import' && rest.length === 2 && rest[0] === '--bundle' && rest[1])
    return importKey(ctx, path.resolve(ctx.root, rest[1]));
  throw new Error('Usage: updater-key.mjs setup|status [--json]|export|import --bundle DIRECTORY');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    const result = main(args);
    if (result.action === 'status' && !args.includes('--json'))
      console.log(
        [`Updater key: ${result.status}`, result.keyId, result.reason].filter(Boolean).join('\n'),
      );
    else console.log(JSON.stringify(result, null, 2));
    if (result.action === 'status' && result.status !== 'ready') process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
