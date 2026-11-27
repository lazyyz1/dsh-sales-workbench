import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { runtimeCapabilities } from '../sales-inbox/core/runtime-capabilities.mjs';
import { createFeishuTargets } from '../sales-inbox/core/feishu-targets.mjs';
import { createFeishuServices } from '../sales-inbox/core/feishu.mjs';
import { createAiTableFill } from '../sales-inbox/ai-table-fill.mjs';
import { reconcileSetupTables } from '../sales-inbox/core/setup-tables.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const corpId = 'wwCloudFixture';
const secret = 'fixture-not-a-real-wecom-secret';
const tenantKey = 'tenant-cloud-fixture';
const quiet = { warn() {}, log() {}, error() {} };
const request = (path, body) => new Request('http://fixture.invalid' + path, body === undefined ? {} :
  { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const init = (t, worker = {}) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'batch2-runtime-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  writeFileSync(join(dataDir, 'wecom-sync.config.json'), JSON.stringify(worker));
  writeFileSync(join(dataDir, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  return dataDir;
};
const noChildren = t => {
  for (const name of ['execFileSync', 'execFile', 'spawn']) {
    t.mock.method(childProcess, name, () => assert.fail('unexpected child process: ' + name));
  }
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
};

test('cloud gates host archive, signed callbacks and collector release independently', () => {
  for (const [platform, cloud] of [['linux', false], ['win32', true]]) {
    let worker = { corpId, intake: { callback: { enabled: true } }, notify: { cardCallback: { enabled: true } } };
    const caps = runtimeCapabilities({ platform, config: { cloud, syncDaemon: false }, readWorker: () => worker,
      companyIdentity: () => ({ tenantKey }), feishuAppId: () => 'cli_test' });
    assert.equal(caps.hostArchiveCollection, false);
    assert.equal(caps.wecomApiSync, 'core');
    assert.equal(caps.signedCallbacks.wecom, false);
    assert.equal(caps.signedCallbacks.feishuCard, false);
    assert.equal(caps.collector.requireSignedRelease, true);
    worker = { ...worker, intake: { callback: { enabled: true, token: 'fixture', encodingAESKey: 'a'.repeat(43) } },
      notify: { cardCallback: { enabled: true, encryptKey: 'fixture', verificationToken: 'fixture' } } };
    assert.equal(caps.signedCallbacks.wecom, true);
    assert.equal(caps.signedCallbacks.feishuCard, true);
  }
  const local = runtimeCapabilities({ platform: 'win32', config: { syncDaemon: false } });
  assert.equal(local.hostArchiveCollection, true);
  assert.equal(local.wecomApiSync, 'disabled');
  assert.equal(local.collector.requireSignedRelease, false);
  assert.equal(runtimeCapabilities({ platform: 'win32' }).wecomApiSync, 'legacy-worker');
});

test('Linux core polls under the scheduler, releases SQLite before network, and never opens the host archive or launches a worker', async t => {
  noChildren(t);
  const dataDir = init(t, { corpId, secret, intervalSec: 30, callGapMs: 0 });
  const storage = initializeWorkbench(dataDir);
  let present = ['old'];
  let forbidden = false;
  let now = Date.parse('2026-11-27T09:00:00Z');
  let calls = 0;
  const timers = new Map();
  const core = createWorkbenchCore({ dataDir, config: { platform: 'linux', cloud: true, prepareHost: true, env: { DSH_SALES_CONFIG_KEY: 'b'.repeat(64) } }, logger: quiet,
    clock: { now: () => now, setInterval(fn) { timers.set(fn, fn); return fn; }, clearInterval(fn) { timers.delete(fn); } },
    async fetch(url) {
      calls++;
      // A separate writer can acquire the write lock before each external request.
      const reopened = new (await import('node:sqlite')).DatabaseSync(join(dataDir, 'workbench.sqlite'));
      try { reopened.exec('BEGIN IMMEDIATE; ROLLBACK'); } finally { reopened.close(); }
      const { pathname, searchParams } = new URL(url);
      assert.equal(new URL(url).hostname, 'qyapi.weixin.qq.com');
      if (pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fixture' });
      if (pathname.endsWith('/get_follow_user_list')) return Response.json({ errcode: 0, follow_user: ['owner', 'other'] });
      if (pathname.endsWith('/list')) {
        if (searchParams.get('userid') === 'other') return forbidden ? Response.json({ errcode: 84061 }) :
          Response.json({ errcode: 0, external_userid: [] });
        return Response.json({ errcode: 0, external_userid: present });
      }
      if (pathname.endsWith('/externalcontact/get')) {
        const id = searchParams.get('external_userid');
        return Response.json({ errcode: 0, external_contact: { external_userid: id, name: id },
          follow_user: [{ userid: 'owner', createtime: now / 1000 - 60, remark_mobiles: [] }] });
      }
      if (pathname.endsWith('/user/get')) return Response.json({ errcode: 0, name: 'Seller' });
      assert.fail(pathname);
    } });
  t.after(() => core.stop());
  await core.start();
  const heartbeat = async () => {
    const position = core.health().scheduler.timers.indexOf('wecom-api-sync');
    assert.notEqual(position, -1);
    now += 31000;
    [...timers.values()][position]();
    while (core.health().scheduler.inFlight) await new Promise(setImmediate);
  };
  const get = id => storage.getCustomer(weComCustomerId(corpId, id))?.body;
  await heartbeat();
  assert.ok(calls > 0);
  assert.equal(get('old'), undefined);
  assert.equal(core.health().wecomSync.mode, 'core');
  present.push('new');
  const manual = await core.routes.get('/sales/api/lead')(request('/sales/api/lead', { action: 'sync-now' }));
  assert.equal(manual.status, 200, await manual.clone().text());
  assert.equal(get('new').name, 'new');
  present = ['old'];
  forbidden = true;
  await heartbeat();
  await heartbeat();
  assert.equal(Boolean(get('new').wecom.removed), false);
  // Permission warnings suppress requests to the failing member until the next day.
  forbidden = false;
  now += 86400000;
  await heartbeat();
  assert.equal(Boolean(get('new').wecom.removed), false);
  await heartbeat();
  assert.equal(get('new').wecom.removed, true);
  assert.ok(get('new').events.some(row => row.type === 'wecom-removed' && row.id));
  const archives = await core.routes.get('/sales/api/archive')(request('/sales/api/archive'));
  assert.equal((await archives.json()).reason, 'host-archive-disabled');
  const summary = await core.routes.get('/sales/api/archive/summary')(request('/sales/api/archive/summary'));
  assert.equal((await summary.json()).disabled, true);
  const workspace = await core.routes.get('/api/sales/chat-workspace')(request('/api/sales/chat-workspace?view=archive-status'));
  assert.equal(workspace.status, 200);
  const desktop = await core.routes.get('/sales/desktop/wecom-onboarding')(request('/sales/desktop/wecom-onboarding'));
  assert.equal((await desktop.json()).reason, 'host-archive-disabled');
  for (const action of ['archive-collect', 'archive-export', 'chat-sync', 'repair']) {
    const result = await core.routes.get('/sales/api/lead')(request('/sales/api/lead', { action }));
    assert.equal(result.status, 409);
    assert.equal((await result.json()).disabled, true);
  }
  assert.equal(existsSync(join(dataDir, 'wecom-sync.pid')), false);
  await core.stop();
});

test('core intakeSince recovers qualifying cutover contacts in chronological order on the initial scan', async t => {
  const { createWeComApiSync } = await import('../sales-inbox/core/wecom-api-sync.mjs');
  const dataDir = init(t);
  const now = () => Date.parse('2026-11-27T09:00:00Z');
  const seen = [];
  const date = { early: 120, earlier: 180, older: 600 };
  const daemon = createWeComApiSync({ storage: initializeWorkbench(dataDir), now, logger: quiet, enabled: () => true,
    readConfig: () => ({ corpId, secret, callGapMs: 0, intakeSince: '2026-11-27T08:56:00Z' }),
    listLeads: () => [], ingestNewCustomer: body => { seen.push(body.externalId); return { created: true }; },
    applyLifecycle: () => assert.fail('no removal in cutoff mode'),
    async fetchImpl(raw) {
      const url = new URL(raw);
      const id = url.searchParams.get('external_userid');
      if (id) return Response.json({ errcode: 0, external_contact: { external_userid: id, name: id },
        follow_user: [{ userid: 'owner', createtime: now() / 1000 - date[id] }] });
      if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fixture' });
      if (url.pathname.endsWith('/get_follow_user_list')) return Response.json({ errcode: 0, follow_user: ['owner'] });
      if (url.pathname.endsWith('/list')) return Response.json({ errcode: 0, external_userid: Object.keys(date) });
      return Response.json({ errcode: 0, name: 'Seller' });
    } });
  daemon.start();
  await daemon.tick();
  assert.deepEqual(seen, ['earlier', 'early']);
  assert.equal(daemon.state().seen.older.baseline, true);
  await daemon.ensure();
  assert.deepEqual(seen, ['earlier', 'early']);
  await daemon.stop();
});

test('unchecked Feishu targets make zero calls and retired rules match tenant, base and table', async t => {
  const dataDir = init(t);
  let selected;
  let remote = 0;
  const reject = () => { remote++; assert.fail('remote call'); };
  const targets = createFeishuTargets({ readConfig: () => selected, tenantKey: () => tenantKey, legacy: false });
  const service = createAiTableFill({ folder: dataDir, settings: targets.aiTable, feishu: reject, load: reject });
  assert.deepEqual(await service.run(), { status: 'unconfigured' });
  selected = { tenantKey: 'different-tenant', retiredTables: [{ tenantKey: 'different-tenant', base: 'baseA', table: 'tableA' }],
    aiTable: { enabled: true, base: 'baseA', table: 'tableA', at: '18:30' },
    leads: { base: 'baseA', table: 'tableA' }, daily: { base: 'baseA', table: 'tableA' } };
  assert.deepEqual(await service.basics(), { status: 'unconfigured' });
  assert.equal(targets.retired('baseA', 'tableA').status, 'unconfigured');
  const feishu = createFeishuServices({ targets, env: targets.env, fetchImpl: reject, execute: reject });
  await assert.rejects(feishu.callFeishu('+record-list', [], 'tableA', 'baseA'), { status: 503, code: 'unconfigured' });
  selected.tenantKey = tenantKey;
  selected.retiredTables[0].tenantKey = tenantKey;
  assert.equal(targets.retired('baseB', 'tableA').status, 'unconfigured');
  await assert.rejects(feishu.callFeishu('+record-list', [], 'tableA', 'baseA'), { status: 410 });
  await reconcileSetupTables({ api: { authorized: reject }, config: { get: () => ({}) }, targets,
    provision: true, signal: new AbortController().signal });
  assert.equal(remote, 0);
});

test('AI runs honor the customer ID map and stop before writing a second batch after a target change', async t => {
  const folder = init(t);
  let settings = { base: 'baseA', table: 'tableA', at: '18:30', fieldMap: { 客户编号: 'Customer ID' } };
  const calls = [];
  const app = { async authorized(path, { payload }) {
    calls.push(path);
    if (path.includes('/search?')) {
      assert.deepEqual(payload.field_names, ['Customer ID']);
      return { data: { items: [], has_more: false } };
    }
    assert.equal(payload.records.length, 100);
    assert.ok(payload.records.every(record => record.fields['Customer ID'] && !Object.hasOwn(record.fields, '客户编号')));
    settings = { ...settings, table: 'tableB' };
    return { data: { records: payload.records.map((_, index) => ({ record_id: 'record-' + index })) } };
  } };
  const service = createAiTableFill({ folder, settings: () => settings, feishu: () => app, logger: quiet,
    load: () => Array.from({ length: 101 }, (_, i) => ({ id: 'C-' + i, name: 'Contact' })) });
  await service.basics();
  assert.equal(calls.length, 2);
  assert.ok(calls.every(path => path.includes('/tableA/')));
});
