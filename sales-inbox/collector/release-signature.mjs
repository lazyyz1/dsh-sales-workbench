import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { packageHashPattern, versionPattern } from './protocol.mjs';

function message({ version, sha256 }) {
  if (!versionPattern.test(version || '') || !packageHashPattern.test(sha256 || '')) throw new Error('采集助手版本或哈希无效');
  return Buffer.from('DSH-SALES-COLLECTOR-RELEASE-V1\n' + version + '\n' + sha256 + '\n');
}

export function collectorReleaseKey(pem) {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('采集助手发布公钥须为 Ed25519');
  return key;
}

export function signRelease(release, pem) {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('采集助手发布私钥须为 Ed25519');
  return sign(null, message(release), key).toString('base64url');
}

export function verifyRelease(release, key) {
  return typeof release?.signature === 'string' && /^[A-Za-z0-9_-]{86}$/.test(release.signature) &&
    verify(null, message(release), key, Buffer.from(release.signature, 'base64url'));
}
