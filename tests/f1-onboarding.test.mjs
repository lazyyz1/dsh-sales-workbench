import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer as createHttp, get as httpGet } from 'node:http';
import { createServer as createHttps } from 'node:https';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setImmediate as defer } from 'node:timers/promises';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { staffQr } from '../sales-inbox/core/staff-qr.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createCollectorAssistant, loadDevice } from '../sales-inbox/collector/assistant.mjs';
import { collectorDeviceProtocolVersion } from '../sales-inbox/collector/protocol.mjs';
import { pinnedFetch, sha256 } from '../sales-inbox/collector/pinned-https.mjs';
import { createWeComSync } from '../sales-inbox/wecom-sync.mjs';
import { wecomRejectedIp } from '../sales-inbox/wecom-contact-api.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { makeCollectorPackage } from '../scripts/build-collector.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { createPeople, wecomMismatchMessage } from '../sales-inbox/people.mjs';
import { fixtureAt, fixtureOwn, fixturePeer, fixtureSource, syntheticArchive } from './archive-fixture.mjs';

const tenantKey = 'tenant_f1_fixture';
const appId = 'cli_f1Fixture';
const corpId = 'wwFixtureF1';
const secret = 'fixture-secret-for-onboarding';
const proxyToken = 'f1-fixture-proxy-token'.repeat(2);
const env = { DSH_SALES_CONFIG_KEY: '78'.repeat(32) };
const version = '1.1.0';
const nonce = () => randomBytes(32).toString('base64url');
const jsonFile = (file, data) => writeFileSync(file, JSON.stringify(data));
const ok = data => Response.json({ code: 0, data });
const wecom = data => Response.json({ errcode: 0, ...data });
const noNetwork = url => assert.fail('Unexpected fixture request: ' + new URL(url).pathname);

function temporary(t, stop = () => {}) {
  const folder = mkdtempSync(join(tmpdir(), 'f1-onboarding-'));
  t.after(async () => {
    await stop();
    rmSync(folder, { force: true, recursive: true });
  });
  jsonFile(join(folder, 'sales-feishu-company.json'), { tenantKey });
  jsonFile(join(folder, 'wecom-sync.config.json'), { corpId, secret, callGapMs: 0, notify: { enabled: false } });
  jsonFile(join(folder, 'wecom-sync.state.json'), { baselineDone: true, backfillDone: fixtureAt, seen: {} });
  return folder;
}

function simulatedClock() {
  let at = Date.parse(fixtureAt);
  const tasks = new Map();
  return {
    now: () => at,
    advance: ms => { at += ms; },
    setInterval(task, interval) { const key = Symbol(); tasks.set(key, { task, interval }); return key; },
    clearInterval: key => tasks.delete(key),
    run(interval) {
      const rows = [...tasks.values()].filter(row => row.interval === interval);
      assert.equal(rows.length, 1);
      rows[0].task();
    },
  };
}

async function readJson(response, expected = 200) {
  const result = await response;
  const body = await result.json();
  assert.equal(result.status, expected, JSON.stringify(body));
  return body;
}

function seedCustomer(storage, personId, externalId, name, minutes = 6) {
  const id = weComCustomerId(corpId, externalId);
  storage.insertCustomer({ id, owner: { id: personId, name: '合成归属' }, name, stage: '待首联',
    enteredAt: new Date(Date.parse(fixtureAt) - minutes * 60000).toISOString(),
    wecom: { corpId, externalId, name } });
  return id;
}

const roster = new Map([['staff', '测试销售'], ['boss', 'Boss'], ['wrong', 'Other'], ['later', 'Zed']]);
function wecomFixture(url) {
  assert.equal(url.hostname, 'qyapi.weixin.qq.com');
  if (url.pathname.endsWith('/gettoken')) return wecom({ access_token: 'fake-wecom-token', expires_in: 7200 });
  if (url.pathname.endsWith('/get_follow_user_list')) return wecom({ follow_user: ['later', 'staff', 'wrong', 'boss'] });
  if (url.pathname.endsWith('/user/get')) {
    const userid = url.searchParams.get('userid');
    if (!roster.has(userid)) return Response.json({ errcode: 60111 });
    return wecom({ userid, name: roster.get(userid), status: 1 });
  }
  return noNetwork(url);
}

function platformFixture() {
  let subject = 'boss';
  const tables = new Map();
  const sent = [];
  return {
    subject: value => { subject = value; },
    sent,
    async fetch(input, init) {
      const url = new URL(input);
      const path = url.pathname;
      if (url.hostname === 'qyapi.weixin.qq.com') return wecomFixture(url);
      if (url.hostname === 'accounts.feishu.cn' && path.endsWith('/device_authorization')) {
        return Response.json({ device_code: subject, verification_uri_complete: 'https://accounts.feishu.cn/fixture', interval: 5 });
      }
      if (url.hostname === 'open.feishu.cn') {
        if (path.endsWith('/oauth/token')) return Response.json({ access_token: init.body.get('device_code'), token_type: 'bearer' });
        if (path.endsWith('/user_info')) {
          const id = init.headers.authorization.split(' ').at(-1);
          return ok({ tenant_key: tenantKey, open_id: 'ou_' + id, name: '飞书 ' + id });
        }
        if (path.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'fixture-tenant', expire: 7200 });
        if (path.endsWith('/tenant/query')) return ok({ tenant: { tenant_key: tenantKey } });
        if (path.endsWith('/bitable/v1/apps') && init.method === 'POST') return ok({ app: { app_token: 'fixtureBase' } });
        if (path.endsWith('/tables')) {
          if (init.method === 'GET') return ok({ items: [] });
          const id = 'tbl' + tables.size;
          tables.set(id, JSON.parse(init.body).table.fields);
          return ok({ table_id: id });
        }
        if (path.endsWith('/fields') && init.method === 'GET') return ok({ items: tables.get(path.split('/').at(-2)) });
        if (path.endsWith('/im/v1/messages')) {
          sent.push(JSON.parse(init.body));
          return ok({ message_id: 'om_fixture_' + sent.length });
        }
      }
      if (url.hostname === 'api.ipify.org') return new Response('203.0.113.1');
      return noNetwork(url);
    },
  };
}

function opensslCommand() {
  if (spawnSync('openssl', ['version'], { windowsHide: true }).status === 0) return 'openssl';
  const gitExec = execFileSync('git', ['--exec-path'], { encoding: 'utf8', windowsHide: true }).trim();
  return resolve(gitExec, '../../../usr/bin/openssl.exe');
}

function generateCertificates(folder) {
  const openssl = opensslCommand();
  const run = (...args) => execFileSync(openssl, args, { cwd: folder, stdio: 'pipe', windowsHide: true });
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=F1 temporary root',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
    '-keyout', 'root.key', '-out', 'root.pem');
  writeFileSync(join(folder, 'leaf.ext'), 'subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n');
  for (const leaf of ['gateway', 'other']) {
    run('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=' + leaf, '-keyout', leaf + '.key', '-out', leaf + '.csr');
    run('x509', '-req', '-in', leaf + '.csr', '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial',
      '-days', '1', '-extfile', 'leaf.ext', '-out', leaf + '.pem');
  }
  run('pkcs12', '-export', '-inkey', 'gateway.key', '-in', 'gateway.pem', '-certfile', 'root.pem', '-out', 'gateway.pfx', '-passout', 'pass:fixture');
  const pfx = join(folder, 'gateway.json');
  jsonFile(pfx, { pfx: readFileSync(join(folder, 'gateway.pfx')).toString('base64'), passphrase: 'fixture' });
  const root = new X509Certificate(readFileSync(join(folder, 'root.pem')));
  const leaf = new X509Certificate(readFileSync(join(folder, 'gateway.pem')));
  return { pfx, root, tls: { certificate: root.toString(), fingerprint: sha256(leaf.raw), rootSha256: sha256(root.raw) } };
}

const listen = (server, port = 0) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => resolve(server.address().port));
});
const close = server => new Promise(resolve => {
  server.close(resolve);
  server.closeAllConnections();
});
async function freePort() {
  const server = createHttp();
  const port = await listen(server);
  await close(server);
  return port;
}

function writeRelease(folder) {
  const release = join(folder, 'collector-release');
  mkdirSync(release);
  const archive = Buffer.from('synthetic archive fixture');
  const zip = makeCollectorPackage({ version, archive, archiveHash: sha256(archive),
    node: Buffer.from('synthetic node fixture'), nodeLicense: Buffer.from('synthetic license fixture') });
  writeFileSync(join(release, 'collector-' + version + '.zip'), zip);
  jsonFile(join(release, 'release.json'), { version, sha256: sha256(zip), staffInstaller: 1 });
  return release;
}

function inspectInstaller(folder, bytes) {
  const source = bytes.toString('ascii');
  const separator = '\r\n::SALES-WORKBENCH-ZIP::\r\n';
  const [head, payload] = source.split(separator);
  assert.match(head, /-WhatIf/);
  assert.ok(payload);
  const bootstrap = Buffer.from(/-EncodedCommand ([A-Za-z0-9+/=]+)/.exec(head)[1], 'base64').toString('utf16le');
  const zip = join(folder, 'decoded.zip');
  const destination = join(folder, 'decoded');
  writeFileSync(zip, Buffer.from(payload, 'base64'));
  mkdirSync(destination);
  const windows = process.platform === 'win32';
  const extracted = windows
    ? spawnSync(join(process.env.SystemRoot, 'System32/tar.exe'), ['-xf', zip, '-C', destination], { windowsHide: true, encoding: 'utf8' })
    : spawnSync('unzip', ['-oq', zip, '-d', destination], { encoding: 'utf8' });
  assert.equal(extracted.status, 0, extracted.stderr);
  for (const file of ['node.exe', 'archive/WeComArchive.exe', 'tools/tray.ps1', 'app/pinned-https.mjs', 'tools/卸载采集助手.cmd']) {
    assert.ok(existsSync(join(destination, file)), file);
  }
  assert.equal(existsSync(join(destination, '安装销售工作台.cmd')), false);
  const config = JSON.parse(readFileSync(join(destination, 'collector.json'), 'utf8'));
  assert.ok(!Object.hasOwn(config, 'pairingCode'));
  assert.ok(!Object.hasOwn(config, 'token'));
  if (windows) {
    const bootstrapFile = join(destination, 'bootstrap.ps1');
    writeFileSync(bootstrapFile, bootstrap);
    const local = join(folder, 'whatif-local');
    mkdirSync(local);
    const installer = join(folder, '安装销售工作台.cmd');
    writeFileSync(installer, bytes);
    const code = [
      '$ErrorActionPreference = "Stop"',
      'foreach ($path in @($env:F1_INSTALL_SCRIPT, $env:F1_BOOTSTRAP)) {',
      '  $tokens = $errors = $null',
      '  [void][System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errors)',
      '  if ($errors.Count) { throw ($errors | Out-String) }',
      '}',
      '& $env:F1_INSTALLER -WhatIf',
      'exit $LASTEXITCODE',
    ].join('\n');
    const preview = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(code, 'utf16le').toString('base64')], { windowsHide: true, encoding: 'utf8', timeout: 20000,
      env: { ...process.env, LOCALAPPDATA: local, F1_INSTALLER: installer, F1_BOOTSTRAP: bootstrapFile,
        F1_INSTALL_SCRIPT: join(destination, 'tools', 'install.ps1') } });
    assert.equal(preview.status, 0, preview.stderr || preview.error?.message);
    assert.match(preview.stdout, /What if|WhatIf/i);
    assert.equal(existsSync(join(local, 'SalesCollector')), false);
  }
  return { config, certificate: readFileSync(join(destination, 'office-root.cer')) };
}

test('F1 rehearsal on loopback: installer, Feishu scan, member selection, assistant pairing, collection and readiness', async t => {
  let service;
  const folder = temporary(t, () => service?.stop());
  const cert = generateCertificates(folder);
  const release = writeRelease(folder);
  const port = await freePort();
  const installerPort = await freePort();
  const origin = 'https://127.0.0.1:' + port;
  const installUrl = 'http://127.0.0.1:' + installerPort + '/install';
  jsonFile(join(folder, 'sales-team-access.json'), { origin, port, lan: {
    host: '127.0.0.1', subnet: '127.0.0.1', prefix: 32, certificate: cert.pfx, installerPort,
  } });
  const clock = simulatedClock();
  const platforms = platformFixture();
  service = await startWorkbenchServer({ dataDir: folder, clock, fetch: platforms.fetch,
    config: { port: 0, proxyToken, syncDaemon: false, env } });
  const https = pinnedFetch(origin, cert.tls);
  const browser = (path, { cookie, body } = {}) => https(origin + path, {
    method: body !== undefined ? 'POST' : 'GET',
    headers: { ...(cookie && { cookie }), ...(body !== undefined && { origin, 'content-type': 'application/json' }) },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  const team = (path, options) => browser('/sales/team-api/' + path, options);
  // 设了超级管理员之后，Harness 浏览器里还要带着超级管理员的销售飞书登录
  let hostCookie;
  const host = (path, body) => fetch(service.origin + '/api/sales/' + path, { method: body ? 'POST' : 'GET',
    headers: { authorization: 'Bearer ' + proxyToken, 'content-type': 'application/json', ...(hostCookie && { cookie: hostCookie }) },
    ...(body && { body: JSON.stringify(body) }) });
  const store = workbenchFor(folder);
  const directory = createPeople(store, clock.now);
  const placeholder = directory.forWeCom(corpId, 'staff', '测试销售');
  const first = seedCustomer(store, placeholder.id, fixturePeer, '测试客户');
  seedCustomer(store, placeholder.id, 'fixture-second', '陌生会话');
  const companySettings = await readJson(host('setup'));
  await readJson(host('setup', { action: 'save', step: 'feishu', version: companySettings.steps.find(row => row.id === 'feishu').version,
    values: { appId, appSecret: secret } }));
  assert.equal((await readJson(host('session-info'))).setupComplete, false);

  const page = await fetch(installUrl);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('set-cookie'), null);
  assert.match(await page.text(), /安装销售工作台\.cmd/);
  const endpoints = [
    ['/sales/team-api/customers', 'GET', 404],
    ['/install', 'POST', 405],
    ['/install/download', 'HEAD', 200],
  ];
  for (const [path, method, status] of endpoints) {
    const denied = await fetch(new URL(path, installUrl), { method, headers: { cookie: 'sales_workbench=ignored' } });
    assert.equal(denied.status, status);
    assert.equal(denied.headers.get('set-cookie'), null);
    await denied.arrayBuffer();
  }
  const foreign = await new Promise((resolve, reject) => {
    httpGet(installUrl, { localAddress: '127.0.0.2' }, result => {
      result.resume();
      resolve(result.statusCode);
    }).on('error', reject);
  });
  assert.equal(foreign, 403);
  const staff = (await readJson(host('setup'))).steps.find(row => row.id === 'staff');
  assert.equal(staff.status, 'ok');
  assert.equal(staff.copy[0].value, installUrl);
  assert.equal(staff.qr, staffQr(installUrl));
  t.diagnostic('01 GET /install → 200，静态三步；业务 404，POST 405，网段外 403，响应无 Cookie');

  const download = await fetch(installUrl + '/download');
  assert.equal(download.status, 200);
  assert.match(decodeURIComponent(download.headers.get('content-disposition')), /安装销售工作台\.cmd/);
  const bytes = Buffer.from(await download.arrayBuffer());
  assert.equal(staff.copy.find(item => item.label === '安装文件 SHA-256').value, sha256(bytes));
  const installed = inspectInstaller(folder, bytes);
  assert.deepEqual(installed.config, { origin, tls: cert.tls });
  assert.deepEqual(installed.certificate, cert.root.raw);
  t.diagnostic('02 GET /install/download → 200，解码 ZIP、证书、SHA-256、助手和启动脚本均通过，Windows CMD -WhatIf 无安装写入');

  let tlsRequests = 0;
  const wrongTls = createHttps({ key: readFileSync(join(folder, 'other.key')), cert: readFileSync(join(folder, 'other.pem')) },
    (_req, res) => { tlsRequests++; res.end('unexpected'); });
  const wrongPort = await listen(wrongTls);
  try {
    const badOrigin = 'https://127.0.0.1:' + wrongPort;
    await assert.rejects(pinnedFetch(badOrigin, installed.config.tls)(badOrigin, { method: 'POST', body: 'still secret' }),
      { code: 'COLLECTOR_CERTIFICATE_MISMATCH' });
    assert.equal(tlsRequests, 0);
  } finally { await close(wrongTls); }

  const archive = syntheticArchive(t);
  archive.message('message-1', { from: fixturePeer, at: new Date(Date.parse(fixtureAt) - 86400000).toISOString() });
  archive.message('message-2', { from: fixtureOwn, direction: 'outgoing' });
  archive.message('message-3', { from: '12345678901234567', conversation: 'unknown' });
  jsonFile(join(archive.folder, 'collector.json'), installed.config);
  let persisted;
  const deviceStorage = { read: async () => persisted, async write(row) { persisted = structuredClone(row); } };
  const device = await loadDevice(archive.folder, deviceStorage);
  assert.equal(device.tls.fingerprint, cert.tls.fingerprint);
  device.name = 'F1-LOOPBACK-PC';
  let opened;
  let collections = 0;
  const agent = createCollectorAssistant({ root: archive.folder, archiveHome: archive.archiveHome, device, storage: deviceStorage,
    version, checkClient: async () => ({ running: true, loggedIn: true }), checkCollector: async () => 'idle',
    discoverAccounts: () => [{ id: fixtureSource, directory: 'fixture' }],
    collect: async () => archive.collected('fixture-batch-' + ++collections, new Date(clock.now()).toISOString()),
    openBrowser: url => { opened = new URL(url); }, now: clock.now,
  });
  await agent.tick();
  assert.equal(agent.status, 'pairing');
  assert.equal(opened.pathname, '/sales/team');
  const pairId = opened.searchParams.get('collectorPair');
  assert.match(pairId, /^[a-f0-9-]{36}$/);
  assert.equal((await browser(opened.pathname + opened.search)).status, 200);
  assert.equal((await team('collector?pair=' + pairId)).status, 401);
  t.diagnostic('03 POST collector-device begin/claim → 200 pending；助手自动打开 /sales/team?collectorPair=…，未登录读取配对 401');

  async function logIn(subject) {
    platforms.subject(subject);
    const begin = await team('feishu-start', { body: {} });
    assert.equal(begin.status, 200);
    assert.equal((await begin.json()).phase, 'scan');
    const flow = begin.headers.getSetCookie()[0].split(';')[0];
    clock.advance(5000);
    const poll = await team('feishu-poll', { cookie: flow, body: {} });
    assert.equal(poll.status, 200);
    const logged = await poll.json();
    const cookie = poll.headers.getSetCookie().find(value => value.startsWith('sales_workbench=')).split(';')[0];
    return { cookie, person: logged.person };
  }
  const employee = await logIn('employee');
  assert.notEqual(employee.person.id, placeholder.id);
  assert.equal((await readJson(team('customers', employee), 409)).code, 'WECOM_BINDING_REQUIRED');
  const before = await readJson(team('onboarding?collectorPair=' + pairId, employee));
  assert.equal(before.steps.find(step => step.id === 'installer').status, 'done');
  assert.deepEqual(before.steps.find(step => step.id === 'wecom').action, { type: 'choose-wecom', url: opened.pathname + opened.search });
  t.diagnostic('04 POST feishu-start、feishu-poll → 200，假飞书租户内新销售获得会话；绑定前 GET customers → 409');

  const status = await readJson(team('wecom-status', employee));
  assert.equal(status.enabled, false);
  assert.equal(status.selectionEnabled, true);
  const { members } = await readJson(team('wecom-members', employee));
  assert.equal(members.find(row => row.userId === 'staff').selectable, true);
  await readJson(team('wecom-select', { ...employee, body: { userId: 'staff' } }));
  const pending = await readJson(team('customers', employee));
  assert.equal(pending.person.id, placeholder.id);
  assert.equal(pending.wecomBindingStatus, 'pending-verify');
  assert.equal(pending.leads.length, 0);
  assert.equal((await readJson(team('chat', employee), 403)).code, 'WECOM_VERIFICATION_REQUIRED');
  const downloadStep = (await readJson(team('onboarding', employee))).steps.find(step => step.id === 'installer');
  assert.equal(downloadStep.action.type, 'download');
  assert.equal(downloadStep.action.format, 'zip');
  assert.equal(downloadStep.action.filename, 'SalesCollector.zip');
  const personalZip = await team('collector?download=1', employee);
  assert.equal(personalZip.status, 200);
  assert.equal(personalZip.headers.get('content-type'), 'application/zip');
  assert.equal(Buffer.from(await personalZip.arrayBuffer()).readUInt32LE(0), 0x04034b50);
  t.diagnostic('05 GET wecom-members / POST wecom-select → 200，合并到占位人员；GET customers → 200 pending-verify');

  assert.equal((await readJson(team('collector?pair=' + pairId, employee))).confirmed, false);
  assert.equal((await readJson(team('collector', { ...employee, body: { action: 'pair', id: pairId } }))).confirmed, true);
  clock.advance(3000);
  await agent.tick();
  assert.ok(persisted.token);
  const paired = await readJson(team('onboarding?device=' + pairId, employee));
  assert.equal(paired.steps.find(step => step.id === 'wecom').status, 'pending-verify');
  assert.equal(paired.steps.find(step => step.id === 'collector').device.name, 'F1-LOOPBACK-PC');
  t.diagnostic('06 GET collector?pair=… / POST collector pair / POST collector-device claim → 200，助手取得设备令牌');

  clock.advance(60000);
  await agent.tick(true);
  assert.equal(collections, 1);
  assert.equal(agent.status, 'ok');
  assert.equal((await readJson(team('wecom-status', employee))).bindingStatus, 'verified');
  const customerList = await readJson(team('customers', employee));
  assert.ok(customerList.leads.some(row => row.id === first));
  const db = new DatabaseSync(join(folder, 'workbench.sqlite'), { readOnly: true });
  try {
    assert.ok(db.prepare('SELECT COUNT(*) AS count FROM local_chat_messages').get().count > 0);
  } finally { db.close(); }
  t.diagnostic('07 POST collector-device verify/onboard/report → 成功，合成聊天入库，绑定 verified，工作台可读所属客户');

  const ready = await readJson(team('onboarding?device=' + pairId, employee));
  assert.deepEqual(ready.steps.map(row => [row.id, row.status, row.action]),
    [['feishu', 'done', null], ['wecom', 'verified', null], ['installer', 'done', null], ['collector', ready.batch.state === 'organising' ? 'done' : 'todo', null], ['ready', 'todo', null]]);
  clock.advance(600001);
  const offline = await readJson(team('onboarding?device=' + pairId, employee));
  assert.equal(offline.steps.at(-1).status, 'todo');
  assert.equal(offline.steps.find(step => step.id === 'collector').device.state, 'offline');
  const anotherBrowser = await readJson(team('onboarding', employee));
  assert.equal(anotherBrowser.steps.find(step => step.id === 'installer').status, 'done');
  assert.equal(anotherBrowser.batch.id, ready.batch.id);
  assert.equal(anotherBrowser.steps.at(-1).status, 'todo');
  t.diagnostic('08 离线保留首次整理进度；新浏览器沿用本人已配对电脑');

  const boss = await logIn('boss');
  await readJson(team('wecom-select', { ...boss, body: { userId: 'boss' } }));
  assert.equal((await team('collector?pair=' + pairId, boss)).status, 404);
  assert.equal((await team('collector', { ...boss, body: { action: 'revoke', id: pairId } })).status, 404);
  assert.equal((await readJson(team('onboarding?device=' + pairId, boss))).steps.find(step => step.id === 'collector').device, undefined);
  await readJson(host('sales-accounts', { action: 'set-team-owner', id: boss.person.id }));
  const ownerOnly = await host('session-info');
  assert.equal(ownerOnly.status, 403);
  assert.equal((await ownerOnly.json()).code, 'SALES_ADMIN_REQUIRED');
  hostCookie = employee.cookie;
  assert.equal((await host('session-info')).status, 403);
  hostCookie = boss.cookie;
  for (const step of ['feishu', 'wecom']) {
    assert.equal((await readJson(host('setup', { action: 'check', step }))).status, 'ok');
    assert.equal((await readJson(host('session-info'))).setupComplete, false);
  }
  assert.equal((await readJson(host('setup', { action: 'provision-tables' }))).status, 'ok');
  assert.equal((await readJson(host('session-info'))).setupComplete, true);
  assert.equal((await readJson(team('customers', boss))).setupComplete, true);
  const manifest = join(release, 'release.json');
  const manifestData = readFileSync(manifest);
  rmSync(manifest);
  assert.equal((await readJson(host('session-info'))).setupComplete, false);
  assert.equal((await fetch(installUrl + '/download')).status, 503);
  const missing = (await readJson(team('onboarding', employee))).steps.find(step => step.id === 'installer');
  assert.equal(missing.action, null);
  assert.match(missing.message, /尚未发布/);
  const missingZip = await team('collector?download=1', employee);
  assert.equal(missingZip.status, 503);
  assert.equal(missingZip.headers.get('content-disposition'), null);
  writeFileSync(manifest, manifestData);
  const settings = createWorkbenchConfig(folder, { env });
  settings.setMany({ feishu: { ...settings.stored('feishu'), dailyTable: 'changedTable' } });
  assert.equal((await readJson(host('session-info'))).setupComplete, false);
  t.diagnostic('09 设置只在四项必做检测通过时使 session-info 与 customers 的 setupComplete 同为 true，移除包或改表均回退');
});

function directCore(t, network) {
  let core;
  const folder = temporary(t, () => core?.stop());
  const clock = simulatedClock();
  let accounts;
  core = createWorkbenchCore({
    dataDir: folder, clock, fetch: network,
    config: { env, prepareHost: false, syncDaemon: false, createFeishuLogin(args) {
      accounts = args.accounts;
      return { teamAppId: () => appId };
    } },
    logger: { log() {}, warn() {}, error: assert.fail },
  });
  const storage = workbenchFor(folder);
  const settings = createWorkbenchConfig(folder, { env });
  const origin = 'http://127.0.0.1:3097';
  function team(path, { cookie, body, token } = {}) {
    return core.routes.get('/sales/team-api')(new Request(origin + '/sales/team-api/' + path, {
      headers: { 'content-type': 'application/json', origin,
        ...(cookie && { cookie }), ...(token && { authorization: 'Bearer ' + token }) },
      ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
    }));
  }
  function login(key, linked, admin) {
    const response = accounts.loginCompanyFeishu({ appId, tenantKey, openId: 'ou_' + key, name: key }, { tenantKey }, false);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, appId, tenantKey);
    if (linked) accounts.linkWeCom(session, { corpId, userId: linked, name: roster.get(linked) });
    if (admin) assert.equal(accounts.setTeamOwner(session.person.id, appId, tenantKey), true);
    return { cookie, id: session.person.id };
  }
  const device = (action, fields, token) => team('collector-device', { token,
    body: { action, collectorProtocolVersion: collectorDeviceProtocolVersion, ...fields } });
  const select = (user, userId) => team('wecom-select', { ...user, body: { userId } });
  return { core, folder, clock, accounts, settings, storage, team, login, device, select };
}

test('F1 selection cache, unique claims, mismatch upload freeze, correction and administrator audit', async t => {
  const calls = [];
  const app = directCore(t, url => {
    calls.push(new URL(url).pathname);
    return wecomFixture(new URL(url));
  });
  const boss = app.login('boss', 'boss', true);
  const staff = app.login('employee');
  const other = app.login('other');
  const placeholder = app.accounts.directory.forWeCom(corpId, 'wrong', 'Other');
  const oldCustomer = seedCustomer(app.storage, placeholder.id, 'other-customer', '他人客户');
  assert.equal((await app.team('wecom-members')).status, 401);
  const views = await Promise.all([readJson(app.team('wecom-members', staff)), readJson(app.team('wecom-members', other))]);
  assert.deepEqual(views[0], views[1]);
  assert.deepEqual(views[0].members.map(row => row.name), [...roster.values()].sort((a, b) => a.localeCompare(b, 'zh-CN')));
  assert.equal(views[0].members.find(row => row.userId === 'boss').selectable, false);
  assert.equal(views[0].members.find(row => row.userId === 'wrong').selectable, true);
  assert.equal(calls.filter(path => path.endsWith('/get_follow_user_list')).length, 1);
  assert.equal((await app.select(staff, 'not-in-list')).status, 409);
  const selects = await Promise.all([app.select(staff, 'wrong'), app.select(other, 'wrong')]);
  assert.deepEqual(selects.map(row => row.status), [200, 409]);
  assert.equal((await readJson(app.team('wecom-members', other))).members.find(row => row.userId === 'wrong').selectable, false);
  app.clock.advance(600001);
  app.settings.setMany({ login: { agentId: '1000009', redirectUrl: 'https://sales.example.test/sales/wecom-return' } });
  await readJson(app.team('wecom-members', other));
  assert.equal(calls.filter(path => path.endsWith('/get_follow_user_list')).length, 2);
  const withScan = await readJson(app.team('wecom-status', other));
  assert.equal(withScan.enabled, true);
  assert.equal(withScan.selectionEnabled, true);
  assert.match((await readJson(app.team('wecom-start', { ...other, body: {} }))).url, /^https:\/\/open\.work\.weixin\.qq\.com\//);
  assert.equal((await readJson(app.team('customers', staff))).person.id, placeholder.id);

  const proof = nonce();
  const { id } = await readJson(app.device('begin', { nonce: proof, name: 'Fixture PC' }));
  assert.equal((await readJson(app.device('begin', { nonce: proof, name: 'Fixture PC' }))).id, id);
  assert.equal((await app.team('collector', { ...other, body: { action: 'pair', id } })).status, 409);
  await readJson(app.team('collector', { ...staff, body: { action: 'pair', id } }));
  assert.equal((await app.device('claim', { id, nonce: nonce() })).status, 410);
  const { token } = await readJson(app.device('claim', { id, nonce: proof }));
  const source = 'a'.repeat(64);
  const rejected = await readJson(app.device('verify', { source, observed: {
    userId: 'staff', name: '测试销售', customers: ['测试客户', '陌生会话'],
  } }, token));
  assert.equal(rejected.message, wecomMismatchMessage);
  const mismatch = await readJson(app.team('onboarding', staff));
  assert.equal(mismatch.steps[1].status, 'mismatch');
  assert.equal(mismatch.steps[1].message, wecomMismatchMessage);
  assert.equal(mismatch.steps[3].status, 'error');
  assert.equal(mismatch.steps[3].action.type, 'choose-wecom');
  const rosterView = await readJson(app.team('people', boss));
  const blocked = rosterView.people.find(row => row.id === placeholder.id);
  assert.equal(blocked.wecomBindingStatus, 'mismatch');
  assert.equal(blocked.wecomMessage, wecomMismatchMessage);
  assert.equal((await app.device('onboard', { payload: { action: 'confirm', source, collectorProtocolVersion: 2 } }, token)).status, 403);
  assert.equal((await app.device('report', { state: 'ok', uploaded: 1, pendingClaim: 0 }, token)).status, 403);
  assert.equal((await app.team('local-wecom', { ...staff, body: {} })).status, 403);

  const correct = app.accounts.directory.forWeCom(corpId, 'staff', '测试销售');
  seedCustomer(app.storage, correct.id, 'staff-a', '测试客户');
  seedCustomer(app.storage, correct.id, 'staff-b', '陌生会话');
  await readJson(app.select(staff, 'staff'));
  assert.equal((await app.team('customers', staff)).status, 401);
  const renewed = app.login('employee');
  assert.equal((await readJson(app.team('customers', renewed))).person.id, correct.id);
  assert.equal(app.accounts.directory.get(placeholder.id).status, 'pending-login');
  assert.equal(app.storage.getCustomer(oldCustomer).owner_id, placeholder.id);
  assert.equal((await app.device('onboard', { payload: { action: 'confirm', source, collectorProtocolVersion: 2 } }, token)).status, 401);
  assert.equal((await app.device('claim', { id, nonce: proof })).status, 410);
  const newProof = nonce();
  const { id: newDevice } = await readJson(app.device('begin', { nonce: newProof, name: 'Fixture PC' }));
  await readJson(app.team('collector', { ...renewed, body: { action: 'pair', id: newDevice } }));
  const { token: newToken } = await readJson(app.device('claim', { id: newDevice, nonce: newProof }));
  const accepted = await readJson(app.device('verify', { source, observed: { name: '测试销售', customers: ['测试客户', '陌生会话'] } }, newToken));
  assert.equal(accepted.state, 'ok');
  assert.equal((await readJson(app.team('wecom-status', renewed))).bindingStatus, 'pending-verify');
  assert.equal((await app.device('report', { state: 'ok', uploaded: 0, pendingClaim: 0 }, newToken)).status, 409);
  await readJson(app.device('onboard', { payload: { action: 'confirm', source, collectorProtocolVersion: 2 } }, newToken));
  await readJson(app.device('report', { state: 'ok', uploaded: 0, pendingClaim: 0,
    firstBackfill: { ...accepted.firstBackfill, receiptId: randomUUID() } }, newToken));
  assert.equal((await readJson(app.team('wecom-status', renewed))).bindingStatus, 'verified');
  assert.equal((await app.select(renewed, 'later')).status, 409);

  await readJson(app.select(other, 'later'));
  assert.equal((await app.team('people', { ...other, body: { action: 'confirm-wecom', id: other.id } })).status, 403);
  const manage = (action, extra) => app.team('people', { ...boss, body: { action, id: other.id, ...extra } });
  assert.equal((await readJson(manage('confirm-wecom'))).people.find(row => row.id === other.id).wecomBindingStatus, 'verified');
  assert.equal((await readJson(manage('rebind', { userId: 'unavailable' }), 409)).error.includes('权限'), true);
  assert.equal((await readJson(manage('rebind', { userId: 'staff' }), 409)).error.includes('已被'), true);
  const unclaimed = app.login('third');
  await readJson(app.select(unclaimed, 'wrong'));
  // Unbind the new claimant before the administrator assigns that member to someone else.
  const third = (await readJson(app.team('customers', unclaimed))).person.id;
  await readJson(app.team('people', { ...boss, body: { action: 'unbind', id: third } }));
  assert.equal((await readJson(manage('rebind', { userId: 'wrong' }))).people.find(row => row.id === other.id).wecomUserId, 'wrong');
  assert.equal((await readJson(manage('unbind'))).people.find(row => row.id === other.id).wecomBindingStatus, 'todo');
  const audit = app.storage.read(db => db.prepare('SELECT person_id, actor_id, type, detail FROM people_events').all());
  assert.ok(audit.some(row => row.type === 'wecom-mismatch' && row.person_id === placeholder.id));
  assert.ok(audit.some(row => row.type === 'wecom-reselect' && row.person_id === placeholder.id));
  assert.ok(audit.some(row => row.type === 'wecom-verified' && row.actor_id === boss.id && JSON.parse(row.detail).manual));
  assert.ok(audit.some(row => row.type === 'rebind' && row.actor_id === boss.id));
  assert.ok(audit.some(row => row.type === 'unbind' && row.actor_id === boss.id));
});

test('F1 records trusted-IP failures, displays the address and sends each change once through the Feishu ledger', async t => {
  assert.equal(wecomRejectedIp('req 10.0.0.1, invalid ip, from ip: 203.0.113.10, more info 2.2.2.2'), '203.0.113.10');
  assert.equal(wecomRejectedIp('invalid ip, from ip：[2001:DB8::1]'), '2001:db8::1');
  assert.equal(wecomRejectedIp('invalid ip, host 192.0.2.1, from ip: 999.2.3.4'), undefined);
  const platforms = platformFixture();
  const app = directCore(t, platforms.fetch);
  const boss = app.login('boss', 'boss', true);
  const statePath = join(app.folder, 'wecom-sync.state.json');
  let badIp = '203.0.113.10';
  let tokenRejected = true;
  const sync = createWeComSync({ config: { corpId, secret, callGapMs: 0 }, statePath,
    workbenchOrigin: 'https://loopback.invalid',
    workbenchRequest: url => {
      assert.equal(url, 'https://loopback.invalid/sales/api/lead');
      return Response.json({ leads: [] });
    },
    fetchImpl(input) {
      const url = new URL(input);
      assert.equal(url.hostname, 'qyapi.weixin.qq.com');
      if (url.pathname.endsWith('/gettoken') && (!badIp || !tokenRejected)) return wecom({ access_token: 'fixture', expires_in: 7200 });
      if (badIp) return Response.json({ errcode: 60020, errmsg: 'invalid ip, from ip: ' + badIp + ', more info' });
      if (url.pathname.endsWith('/get_follow_user_list')) return wecom({ follow_user: [] });
      return noNetwork(url);
    }, now: app.clock.now, log() {}, warn() {},
  });
  const syncState = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const noticeRows = () => {
    const db = new DatabaseSync(join(app.folder, 'wecom-notifications.sqlite'), { readOnly: true });
    try {
      return db.prepare("SELECT lead, recipient, status, channel FROM wecom_notifications WHERE type = 'trusted-ip-changed' ORDER BY rowid").all()
        .map(row => ({ ...row }));
    } finally { db.close(); }
  };
  async function notifications() {
    app.clock.run(15000);
    await defer();
    while (app.core.health().scheduler.inFlight) await defer();
  }
  app.core.start();
  await assert.rejects(sync.tick(), { code: 60020 });
  await assert.rejects(sync.tick(), { code: 60020 });
  assert.equal(syncState().trustedIpChanges.length, 1);
  const setting = (await readJson(app.team('setup', boss))).steps.find(row => row.id === 'wecom');
  assert.equal(setting.copy.find(row => row.label === '当前出口 IP').value, badIp);
  assert.equal(setting.checks.find(row => row.id === 'ip').status, 'error');
  assert.match(setting.checks.find(row => row.id === 'ip').message, /203\.0\.113\.10.*可信 IP/);
  assert.match(setting.checks.find(row => row.id === 'ip').fix, /应用管理 → 自建应用 → 企业可信 IP/);
  await notifications();
  assert.deepEqual(noticeRows(), [{ lead: badIp, recipient: boss.id, status: 'dry-run', channel: 'feishu' }]);
  assert.equal(platforms.sent.length, 0);

  app.settings.setMany({ worker: { ...app.settings.stored('worker'),
    notify: { enabled: true, channel: 'wecom', feishu: { appId, appSecret: secret } } } });
  tokenRejected = false;
  badIp = '203.0.113.11';
  await assert.rejects(sync.tick(), { code: 60020 });
  await assert.rejects(sync.tick(), { code: 60020 });
  await notifications();
  await notifications();
  assert.equal(platforms.sent.length, 1);
  assert.match(platforms.sent[0].content, /203\.0\.113\.11/);
  assert.deepEqual(noticeRows().map(row => [row.lead, row.status, row.channel]),
    [['203.0.113.10', 'dry-run', 'feishu'], ['203.0.113.11', 'sent', 'feishu']]);
  badIp = null;
  await sync.tick();
  assert.equal(syncState().trustedIp.status, 'ok');
  assert.equal((await readJson(app.team('setup', boss))).steps.find(row => row.id === 'wecom').checks[1].status, 'todo');
});
