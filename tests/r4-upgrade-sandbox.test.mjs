import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createSandbox, SandboxBlocked } from '../sales-inbox/sandbox.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { createFeishuServices } from '../sales-inbox/core/feishu.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { upgrade3083 } from '../scripts/upgrade-3083.mjs';

const configEnv = { DSH_SALES_CONFIG_KEY: '54'.repeat(32) };
const temporary = t => {
  const folder = mkdtempSync(join(tmpdir(), 'r4-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  return folder;
};

test('sandbox intercepts all Feishu, WeCom, CLI and model write exits and logs full payloads without credentials', async t => {
  const folder = temporary(t);
  const storage = initializeWorkbench(folder);
  let settings = { enabled: true };
  const sandbox = createSandbox({ storage, readConfig: () => settings, now: () => 1 });
  const client = sandbox.guard((url, init) => {
    observed.push({ url: String(url), method: init.method });
    return Response.json({ ok: true });
  });
  const observed = [];
  const routes = [
    ['feishu', 'POST', 'https://open.feishu.cn/open-apis/bitable/v1/apps/base/tables/tbl/records', '写表格'],
    ['feishu', 'PUT', 'https://open.feishu.cn/open-apis/bitable/v1/apps/base/tables/tbl/records/rec', '写表格'],
    ['feishu', 'POST', 'https://open.feishu.cn/open-apis/bitable/v1/apps/base/tables/tbl/fields', '写表格'],
    ['feishu', 'POST', 'https://open.feishu.cn/open-apis/bitable/v1/apps/base/tables', '写表格'],
    ['feishu', 'POST', 'https://open.feishu.cn/open-apis/im/v1/chats', '写入数据'],
    ['feishu', 'POST', 'https://open.feishu.cn/open-apis/im/v1/messages', '发消息'],
    ['feishu', 'PATCH', 'https://open.feishu.cn/open-apis/im/v1/messages/om_test', '发消息'],
    ['wecom', 'POST', 'https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=credential', '发消息'],
    ['wecom', 'POST', 'https://qyapi.weixin.qq.com/cgi-bin/externalcontact/remark?access_token=credential', '写入数据'],
    ['wecom', 'GET', 'https://qyapi.weixin.qq.com/cgi-bin/externalcontact/del_follow_user', '写入数据'],
  ];
  const body = { text: 'fixture message', app_secret: 'use-only-in-test', nested: { rows: [['complete', 42]] } };
  for (const [, method, url] of routes) assert.throws(
    () => client(url, { method, ...(method !== 'GET' && { body: JSON.stringify(body) }) }), SandboxBlocked);
  const cli = createFeishuServices({ env: {}, sandbox, fetchImpl: client });
  await assert.rejects(async () => cli.callFeishuCli(['base', '+record-upsert', '--json', '{"complete":true}']), SandboxBlocked);
  await assert.rejects(async () => cli.callFeishuCli(['wiki', '+node-list']), SandboxBlocked);
  const wecomRead = 'https://qyapi.weixin.qq.com/cgi-bin/externalcontact/list?access_token=credential';
  const model = 'https://api.deepseek.com/chat/completions';
  assert.throws(() => client(wecomRead), SandboxBlocked);
  const listUrl = 'https://fixture.test/sales/team-api/sandbox-log';
  const page = sandbox.list(new URL(listUrl + '?limit=2'));
  assert.deepEqual(Object.keys(page).sort(), ['allowModel', 'allowReads', 'enabled', 'entries', 'next']);
  assert.equal(page.next, page.entries[1].id);
  const older = sandbox.list(new URL(listUrl + '?before=' + page.next));
  assert.equal(older.entries.length + page.entries.length, routes.length + 3);
  assert.ok(older.entries.every(row => Number(row.id) < Number(page.next)));
  const logs = older.entries.slice(-routes.length).reverse();
  assert.deepEqual(logs.map(row => [row.target, row.action]), routes.map(([target, , , action]) => [target, action]));
  for (const row of logs) {
    assert.deepEqual(Object.keys(row).sort(), ['action', 'at', 'id', 'payload', 'summary', 'target']);
    assert.equal(row.at, '1970-01-01T00:00:00.001Z');
  }
  assert.deepEqual(logs[0].payload.body, { ...body, app_secret: '[已隐藏]' });
  assert.equal(logs[7].payload.query.access_token, '[已隐藏]');
  assert.ok(!JSON.stringify(logs).includes('use-only-in-test'));
  assert.ok(!JSON.stringify(logs).includes('credential'));
  assert.equal(observed.length, 0);
  await client(model, { method: 'POST' });
  settings = { enabled: true, allowReads: true, allowModel: false };
  assert.throws(() => client(model, { method: 'POST' }), SandboxBlocked);
  await client(wecomRead);
  await client('https://open.feishu.cn/open-apis/bitable/v1/apps/base/tables/tbl/records/search', { method: 'POST' });
  assert.throws(() => client(routes[0][2], { method: 'POST' }), SandboxBlocked);
  assert.equal(observed.length, 3);
  settings = { enabled: false };
  assert.deepEqual(sandbox.list(new URL(listUrl)), { enabled: false, allowReads: false, allowModel: true, entries: [], next: null });
  await client(routes[0][2], { method: 'POST' });
  assert.equal(observed.length, 4);
});

test('只读沙箱放行两个 JS ticket GET，并拒绝其他 ticket 类型及 POST', () => {
  const sandbox = createSandbox({ storage: { readOnly: true }, readConfig: () => ({ enabled: true, allowReads: true }) });
  const read = sandbox.guard(() => 'ok');
  const base = 'https://qyapi.weixin.qq.com/cgi-bin/';
  for (const path of ['get_jsapi_ticket', 'ticket/get?type=agent_config']) {
    assert.equal(read(base + path), 'ok');
    assert.throws(() => read(base + path, { method: 'POST' }), SandboxBlocked);
  }
  for (const suffix of ['', '?type=other', '?type=agent_config&type=other']) {
    assert.throws(() => read(base + 'ticket/get' + suffix), SandboxBlocked);
  }
});

test('managed sync child uses the same sandbox log and local schedulers stay available', async t => {
  const folder = temporary(t);
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId: 'wwFixture',
    secret: 'r4-worker-fixture-secret' }));
  const proxyToken = 'sandbox-fixture-proxy-token-32-characters';
  // Linux defaults to in-process sync. Exercise the managed worker on both platforms.
  const service = await startWorkbenchServer({ dataDir: folder, config: { port: 0, proxyToken, platform: 'win32',
    env: { ...configEnv, DSH_SALES_SANDBOX: '1', DSH_SALES_SANDBOX_ALLOW_MODEL: '0' },
  }, fetch: () => assert.fail('Outbound request from core'), logger: { log() {}, warn() {}, error() {} } });
  try {
    assert.equal(service.health().scheduler.running, true);
    assert.ok(service.health().scheduler.timers.includes('notifications'));
    assert.ok(service.health().scheduler.timers.includes('wecom-sync'));
    assert.equal(service.health().wecomSync.status, 'running');
    const db = new DatabaseSync(join(folder, 'workbench.sqlite'), { readOnly: true });
    try {
      const blocked = db.prepare(`SELECT payload FROM sandbox_log WHERE target='wecom'
        AND json_extract(payload, '$.url')='https://qyapi.weixin.qq.com/cgi-bin/gettoken'
        AND json_extract(payload, '$.query.corpid')=?`);
      const expires = Date.now() + 5000;
      let entry = blocked.get('wwFixture');
      while (!entry && Date.now() < expires) {
        await new Promise(resolve => setTimeout(resolve, 25));
        entry = blocked.get('wwFixture');
      }
      assert.ok(entry, 'managed sync gettoken was not intercepted in the shared sandbox log');
      const payload = JSON.parse(entry.payload);
      assert.equal(payload.method, 'GET');
      assert.equal(payload.query.corpsecret, '[已隐藏]');
      assert.equal(service.health().scheduler.running, true);
    } finally { db.close(); }
  } finally {
    await service.stop();
  }
});

function tracked(folder) {
  return Object.fromEntries(readdirSync(folder, { withFileTypes: true })
    .filter(row => row.isFile()).map(row => [row.name, readFileSync(join(folder, row.name))]));
}

test('upgrade imports trusted deployment settings, snapshots before publish, rolls back and reapplies idempotently', t => {
  const root = temporary(t);
  const source = join(root, 'source');
  const dataDir = join(root, 'data');
  mkdirSync(source);
  mkdirSync(dataDir);
  writeFileSync(join(source, 'deployment-overrides.local.mjs'),
    'export const deployment = Object.freeze({ baseToken: "fixtureBase", dailyTable: "tblDaily", productNode: "wikiProduct" });');
  writeFileSync(join(source, 'wecom-sync.config.json'), '{"corpId":"wwFixture","secret":"synthetic-credentials-for-r4"}');
  writeFileSync(join(source, 'wecom-sync.state.json'), '{"baselineDone":true,"seen":{"fixture":{"baseline":true}}}');
  writeFileSync(join(dataDir, 'leads.json'), JSON.stringify([{ id: weComCustomerId('wwFixture', 'fixture'), name: '合成客户',
    owner: { id: 'P-test', name: '合成销售' }, wecom: { corpId: 'wwFixture', externalId: 'fixture' } }]));
  const initial = tracked(dataDir);
  const options = { source, dataDir, env: configEnv };
  const preview = upgrade3083(options);
  assert.equal(preview.backup, null);
  assert.deepEqual(tracked(dataDir), initial);
  assert.equal(preview.report.backfill.remaining, 1);
  assert.equal(preview.report.before.contacts, 1);
  assert.equal(preview.report.after.contacts, 1);
  assert.throws(() => upgrade3083({ ...options, apply: true, beforePublish(index) {
    if (index === 1) throw new Error('publish failure fixture');
  } }), /publish failure fixture/);
  assert.deepEqual(tracked(dataDir), initial);
  const applied = upgrade3083({ ...options, apply: true });
  assert.ok(existsSync(join(applied.backup, 'manifest.json')));
  const settings = createWorkbenchConfig(dataDir, { readOnly: true, env: configEnv });
  assert.equal(settings.get('feishu').base, 'fixtureBase');
  assert.equal(settings.get('feishu').dailyTable, 'tblDaily');
  assert.equal(settings.get('feishu').product, 'wikiProduct');
  assert.equal(settings.get('worker').secret, 'synthetic-credentials-for-r4');
  assert.equal(existsSync(join(dataDir, 'wecom-sync.config.json')), false);
  const bytes = tracked(dataDir);
  assert.equal(upgrade3083({ ...options, apply: true }).report.alreadyApplied, 1);
  assert.deepEqual(tracked(dataDir), bytes);
  assert.deepEqual(upgrade3083({ ...options, rollback: applied.backup }).report, { restoredFiles: 1 });
  assert.deepEqual(tracked(dataDir), initial);
  assert.deepEqual(upgrade3083({ ...options, apply: true }).report, applied.report);
});

test('start-sandbox copies source including nested and hidden files without modifying originals', { skip: process.platform !== 'win32' }, t => {
  const root = temporary(t);
  const source = join(root, 'source');
  const scripts = join(root, 'scripts');
  mkdirSync(source);
  mkdirSync(scripts);
  mkdirSync(join(source, 'nested'));
  writeFileSync(join(source, '.private-marker'), 'private fixture');
  writeFileSync(join(source, 'nested', 'data.json'), '{"fixture":1}');
  const launcher = join(scripts, 'start-sandbox.ps1');
  cpSync(fileURLToPath(new URL('../scripts/start-sandbox.ps1', import.meta.url)), launcher);
  const command = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcher,
    '-DataDir', source, '-PrepareOnly'];
  const snapshot = () => [readFileSync(join(source, '.private-marker')), readFileSync(join(source, 'nested', 'data.json'))];
  const before = snapshot();
  const result = spawnSync('powershell.exe', command, { windowsHide: true, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /127\.0\.0\.1:3097\/sales\/team/);
  const destination = join(root, '.local', 'sandbox-data');
  assert.deepEqual([readFileSync(join(destination, '.private-marker')), readFileSync(join(destination, 'nested', 'data.json'))], before);
  assert.deepEqual(snapshot(), before);
  const exists = spawnSync('powershell.exe', command, { windowsHide: true, encoding: 'utf8' });
  assert.notEqual(exists.status, 0);
  assert.deepEqual(snapshot(), before);
});
