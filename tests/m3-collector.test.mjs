import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { pinnedFetch, sha256 } from '../sales-inbox/collector/pinned-https.mjs';
import { collectorReleaseKey, signRelease } from '../sales-inbox/collector/release-signature.mjs';
import { stageUpdate } from '../sales-inbox/collector/update.mjs';
import { makeCollectorPackage } from '../scripts/build-collector.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

function temporary(t) {
  const path = mkdtempSync(join(tmpdir(), 'collector-m3-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('HTTPS enforces hostname and trust chain with overlapping CA and SPKI rotation', async t => {
  const folder = temporary(t);
  const openssl = spawnSync('openssl', ['version'], { windowsHide: true }).status === 0 ? 'openssl' :
    resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim(), '../../../usr/bin/openssl.exe');
  const servers = [];
  t.after(() => Promise.all(servers.map(server => new Promise(resolve => server.close(resolve)))));
  const cas = [];
  const pins = [];
  for (const label of ['previous', 'next']) {
    execFileSync(openssl, ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
      '-nodes', '-days', '1', '-subj', '/CN=' + label, '-addext', 'subjectAltName=IP:127.0.0.1',
      '-keyout', label + '.key', '-out', label + '.pem'], { cwd: folder, stdio: 'pipe', windowsHide: true });
    const cert = readFileSync(join(folder, label + '.pem'), 'utf8');
    cas.push(cert);
    pins.push(sha256(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })));
    const server = createServer({ cert, key: readFileSync(join(folder, label + '.key')) }, (_req, res) => res.end(label));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    servers.push(server);
  }
  const origin = index => 'https://127.0.0.1:' + servers[index].address().port;
  const privateTls = { mode: 'private', cas, pins };
  for (const [index, label] of ['previous', 'next'].entries()) {
    assert.equal(await (await pinnedFetch(origin(index), privateTls)(origin(index))).text(), label);
  }
  await assert.rejects(pinnedFetch(origin(1), { ...privateTls, pins: [pins[0]] })(origin(1)),
    { code: 'COLLECTOR_CERTIFICATE_MISMATCH' });
  await assert.rejects(pinnedFetch(origin(1), { ...privateTls, cas: [cas[0]] })(origin(1)));
  const wrongHost = origin(0).replace('127.0.0.1', 'localhost');
  await assert.rejects(pinnedFetch(wrongHost, privateTls)(wrongHost), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  await assert.rejects(pinnedFetch(origin(0), { mode: 'public' })(origin(0)));

  const module = new URL('../sales-inbox/collector/pinned-https.mjs', import.meta.url).href;
  const script = `import { pinnedFetch } from ${JSON.stringify(module)};
    console.log(await (await pinnedFetch(process.argv[1], { mode: 'public' })(process.argv[1])).text());`;
  await new Promise((resolve, reject) => {
    execFile(process.execPath, ['--input-type=module', '-e', script, origin(0)], {
      env: { ...process.env, NODE_EXTRA_CA_CERTS: join(folder, 'previous.pem') }, windowsHide: true, timeout: 10000,
    }, (error, stdout) => {
      if (error) return reject(error);
      try { assert.equal(stdout.trim(), 'previous'); resolve(); } catch (failure) { reject(failure); }
    });
  });
});

test('collector independently verifies signed releases and rejects stale or tampered update metadata', async t => {
  const folder = temporary(t);
  const releaseDir = join(folder, 'release');
  mkdirSync(releaseDir);
  const storage = initializeWorkbench(folder);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { format: 'pem', type: 'spki' }, privateKeyEncoding: { format: 'pem', type: 'pkcs8' },
  });
  const releaseKey = collectorReleaseKey(publicKey);
  const archive = Buffer.from('fixture collector');
  const zip = makeCollectorPackage({ version: '2.0.0', node: Buffer.from('fixture node'),
    nodeLicense: Buffer.from('fixture license'), archive, archiveHash: sha256(archive) });
  const manifest = { version: '2.0.0', sha256: sha256(zip), staffInstaller: 1, inlineInstaller: 1 };
  manifest.signature = signRelease(manifest, privateKey);
  writeFileSync(join(releaseDir, 'collector-2.0.0.zip'), zip);
  const manifestPath = join(releaseDir, 'release.json');
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const file = join(folder, 'release-key.pem');
  writeFileSync(file, publicKey);
  const verify = spawnSync(process.execPath, ['scripts/build-collector.mjs', '--out', releaseDir, '--verify-key', file],
    { windowsHide: true, encoding: 'utf8' });
  assert.equal(verify.status, 0, verify.stderr);
  const release = manifest;
  const download = async () => new Response(zip);
  assert.equal(await stageUpdate({ root: folder, version: '2.0.0', release, releaseKey, download }), false);
  await assert.rejects(stageUpdate({ root: folder, version: '1.9.0', release: { ...release, version: '2.1.0' }, releaseKey,
    download: () => assert.fail('downloaded before signature validation') }), /签名/);
  assert.equal(await stageUpdate({ root: folder, version: '1.9.0', release, releaseKey, download }), true);
  assert.deepEqual(readFileSync(join(folder, 'update.zip')), zip);
  writeFileSync(manifestPath, JSON.stringify({ ...manifest, signature: undefined }));
});
