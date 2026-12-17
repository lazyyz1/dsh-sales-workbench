import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { collectorReleaseKey, signRelease, verifyRelease } from '../sales-inbox/collector/release-signature.mjs';
import { makeCollectorPackage } from '../scripts/build-collector.mjs';

test('Work Pulse verifies signed releases and rejects tampered metadata', t => {
  const releaseDir = mkdtempSync(join(tmpdir(), 'pulse-release-'));
  t.after(() => rmSync(releaseDir, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { format: 'pem', type: 'spki' }, privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  });
  const releaseKey = collectorReleaseKey(publicKey);
  const zip = makeCollectorPackage({ version: '2.0.0', mode: 'pulse-only', node: Buffer.from('fixture node'),
    nodeLicense: Buffer.from('fixture license') });
  const manifest = { version: '2.0.0', sha256: createHash('sha256').update(zip).digest('hex'), mode: 'pulse-only' };
  manifest.signature = signRelease(manifest, privateKey);
  assert.equal(verifyRelease(manifest, releaseKey), true);
  assert.equal(verifyRelease({ ...manifest, version: '2.1.0' }, releaseKey), false);
  assert.equal(verifyRelease({ ...manifest, signature: undefined }, releaseKey), false);
  writeFileSync(join(releaseDir, 'collector-2.0.0.zip'), zip);
  const manifestPath = join(releaseDir, 'release.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const file = join(releaseDir, 'release-key.pem');
  writeFileSync(file, publicKey);
  const verify = spawnSync(process.execPath, ['scripts/build-collector.mjs', '--out', releaseDir, '--verify-key', file],
    { windowsHide: true, encoding: 'utf8' });
  assert.equal(verify.status, 0, verify.error?.message || verify.stderr);
});
