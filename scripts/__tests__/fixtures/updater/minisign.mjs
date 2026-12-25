import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const base64 = (value) => Buffer.from(value).toString('base64');

/** Tauri CLI 없이 같은 형식(minisign)의 키를 만든다. secret 은 가짜 명령끼리만 알아보는 표식이다. */
export function createKey() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const id = randomBytes(8);
  const keyId = Buffer.from(id).reverse().toString('hex').toUpperCase();
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const body = base64(Buffer.concat([Buffer.from('Ed'), id, raw]));
  return {
    keyId,
    publicKey: base64(`untrusted comment: minisign public key: ${keyId}\n${body}\n`),
    secret: base64(`secret of ${keyId} ${randomBytes(16).toString('hex')}`),
    /** 데이터를 서명해 `.sig` 파일의 내용을 만든다. 키 id 만 속이는 경우도 만들 수 있다. */
    sign(data, comment, signedId = keyId) {
      const signature = sign(null, createHash('blake2b512').update(data).digest(), privateKey);
      const global = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
      const head = Buffer.concat([
        Buffer.from('ED'),
        Buffer.from(signedId, 'hex').reverse(),
        signature,
      ]);
      return base64(
        `untrusted comment: signature from tauri secret key\n${base64(head)}\ntrusted comment: ${comment}\n${base64(global)}\n`,
      );
    },
  };
}
