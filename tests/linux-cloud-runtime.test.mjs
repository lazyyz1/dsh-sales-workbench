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

test('企微网页扫码须显式复用同企业侧栏应用，保留独立登录配置和客户联系凭据', async t => {
  const sidebar = { corpId, sidebarAgentId: '1000004', sidebarAgentSecret: 'test-only-sidebar-credential', useSidebarForWebLogin: true };
  const gateway = { origin:'https://sales.example.com', port:3443 };
  const own = { agentId:'1000008',agentSecret:'test-only-office-credential',redirectUrl:'https://office.example.com/sales/wecom-return' };
  const setup = async (wecom, login, origin=gateway) => {
    const dataDir = init(t,{corpId,secret});
    if (login) writeFileSync(join(dataDir,'sales-wecom-login.json'),JSON.stringify(login));
    const core = createWorkbenchCore({dataDir, logger:quiet, fetch:async()=>assert.fail('unexpected network'),
      config:{platform:'linux',cloud:true,workerHome:dataDir,prepareHost:false,wecom,gateway:origin,
        env:{DSH_SALES_CONFIG_KEY:'a'.repeat(64)}}});
    try { return core.wecomLoginConfig(); } finally { await core.stop(); }
  };
  const active = await setup(sidebar);
  assert.equal(active.enabled,true);
  assert.equal(active.required,false);
  assert.equal(active.agentId,sidebar.sidebarAgentId);
  assert.equal(active.agentSecret,sidebar.sidebarAgentSecret);
  assert.equal(active.secret,secret);
  assert.equal(active.redirectUrl,gateway.origin+'/sales/wecom-return');
  for (const patch of [{useSidebarForWebLogin:false},{corpId:'wwOther'},{corpId:undefined},{sidebarAgentSecret:''},{sidebarAgentId:''}])
    assert.equal((await setup({...sidebar,...patch})).enabled,false);
  assert.equal((await setup(sidebar,null,null)).enabled,false);
  assert.equal((await setup(sidebar,own)).redirectUrl,own.redirectUrl);
  assert.equal((await setup(sidebar,{agentId:own.agentId})).enabled,false);
});

test('cloud gates local workers and signed callbacks independently', () => {
  for (const [platform, cloud] of [['linux', false], ['win32', true]]) {
    let worker = { corpId, intake: { callback: { enabled: true } }, notify: { cardCallback: { enabled: true } } };
    const caps = runtimeCapabilities({ platform, config: { cloud, syncDaemon: false }, readWorker: () => worker,
      companyIdentity: () => ({ tenantKey }), feishuAppId: () => 'cli_test' });
    assert.equal(caps.hostArchiveCollection, false);
    assert.equal(caps.wecomApiSync, 'core');
    assert.equal(caps.signedCallbacks.wecom, false);
    assert.equal(caps.signedCallbacks.feishuCard, false);
    worker = { ...worker, intake: { callback: { enabled: true, token: 'fixture', encodingAESKey: 'a'.repeat(43) } },
      notify: { cardCallback: { enabled: true, encryptKey: 'fixture', verificationToken: 'fixture' } } };
    assert.equal(caps.signedCallbacks.wecom, true);
    assert.equal(caps.signedCallbacks.feishuCard, true);
  }
  const local = runtimeCapabilities({ platform: 'win32', config: { syncDaemon: false } });
  assert.equal(local.hostArchiveCollection, true);
  assert.equal(local.wecomApiSync, 'disabled');
  assert.equal(runtimeCapabilities({ platform: 'win32' }).wecomApiSync, 'legacy-worker');
});

test('云端连接检查使用显式的三个知识节点，行业文档无权读取时显示拒绝', async t => {
  const dataDir = init(t);
  const nodes = [];
  const core = createWorkbenchCore({ dataDir, logger: quiet, config: {
    cloud: true, platform: 'linux', env: { DSH_SALES_CONFIG_KEY: 'b'.repeat(64),
      DSH_SALES_FEISHU_APP_ID: 'cli_fixture', DSH_SALES_FEISHU_APP_SECRET: 'fixture' },
    feishuTargets: { tenantKey, knowledge: { product: 'product', principles: 'principles', industry: 'industry' } },
  }, async fetch(path) {
    const url = new URL(path);
    if (url.pathname.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 7200 });
    if (url.pathname.endsWith('/get_node')) {
      const token = url.searchParams.get('token');
      nodes.push(token);
      if (token === 'industry') return Response.json({ code: 99991679 }, { status: 403 });
      return Response.json({ code: 0, data: { node: { obj_token: token, obj_type: 'docx' } } });
    }
    if (url.pathname.endsWith('/blocks')) return Response.json({ code: 0, data: {
      items: [{ block_id: 'para', text: { elements: [{ text_run: { content: '销售知识正文' } }] } }], has_more: false,
    } });
    if (url.pathname.includes('/docx/v1/documents/')) return Response.json({ code: 0, data: { document: { revision_id: 1 } } });
    throw new Error('测试未配置此服务');
  } });
  t.after(() => core.stop());
  const route = '/sales/api/status';
  const res = await core.routes.get(route)(request(route));
  assert.equal(res.status, 200);
  assert.equal((await res.json()).feishu.knowledgePermission, 'denied');
  assert.deepEqual(nodes.sort(), ['industry', 'principles', 'product']);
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
  assert.equal(core.routes.has('/sales/api/archive'), false);
  assert.equal(core.routes.has('/sales/api/archive/summary'), false);
  const desktop = await core.routes.get('/sales/desktop/wecom-onboarding')(request('/sales/desktop/wecom-onboarding'));
  assert.equal(desktop.status, 409);
  assert.equal((await desktop.json()).code, 'COLLECTOR_DISABLED');
  const workspace = await core.routes.get('/api/sales/chat-workspace')(request('/api/sales/chat-workspace?view=archive-status'));
  assert.equal(workspace.status, 200);
  assert.deepEqual(await workspace.json(), { readable: false, linkedCustomers: 0, messageCount: 0 });
  const repair = await core.routes.get('/sales/api/lead')(request('/sales/api/lead', { action: 'repair' }));
  assert.equal(repair.status, 409);
  assert.equal((await repair.json()).disabled, true);
  assert.equal(existsSync(join(dataDir, 'wecom-sync.pid')), false);
  await core.stop();
});

test('WeCom sync state is empty before a corp is configured instead of failing the notification task', async t => {
  const { createWeComApiSync } = await import('../sales-inbox/core/wecom-api-sync.mjs');
  const dataDir = init(t);
  const daemon = createWeComApiSync({ storage: initializeWorkbench(dataDir), now: Date.now, logger: quiet, enabled: () => false,
    readConfig: () => ({}), listLeads: () => [], ingestNewCustomer: () => ({}), applyLifecycle: () => ({}), fetchImpl: () => assert.fail('remote call') });
  assert.deepEqual(daemon.state(), {});
});

test('core intakeSince recovers qualifying contacts after a baseline and when the cutoff moves earlier', async t => {
  const { createWeComApiSync } = await import('../sales-inbox/core/wecom-api-sync.mjs');
  const dataDir = init(t);
  const now = () => Date.parse('2026-11-27T09:00:00Z');
  const seen = [];
  let intakeSince;
  const date = { early: 120, earlier: 180, older: 600 };
  const daemon = createWeComApiSync({ storage: initializeWorkbench(dataDir), now, logger: quiet, enabled: () => true,
    readConfig: () => ({ corpId, secret, callGapMs: 0, intakeSince }),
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
  assert.deepEqual(seen, []);
  assert.equal(daemon.state().baselineDone, true);
  assert.equal(daemon.state().seen.early.baseline, true);
  intakeSince = '2026-11-27T08:56:00Z';
  await daemon.ensure();
  assert.deepEqual(seen, ['earlier', 'early']);
  assert.equal(daemon.state().seen.older.baseline, true);
  assert.equal(daemon.state().intakeSinceApplied, intakeSince);
  await daemon.ensure();
  assert.deepEqual(seen, ['earlier', 'early']);
  intakeSince = '2026-11-27T08:50:00Z';
  await daemon.ensure();
  assert.deepEqual(seen, ['earlier', 'early', 'older']);
  assert.equal(daemon.state().intakeSinceApplied, intakeSince);
  assert.deepEqual(daemon.state().pending, {});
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

test('the second missing scan cannot remove a customer restored by a WeCom callback during the scan', { timeout: 8000 }, async t => {
  const dataDir = init(t, { corpId, secret, intervalSec: 30, callGapMs: 0,
    intake: { callback: { enabled: true, token: 'fixture', encodingAESKey: 'a'.repeat(43) } } });
  const storage = initializeWorkbench(dataDir);
  const state = () => storage.doc('wecom-api-sync').get(corpId);
  const events = storage.doc('wecom-callback-events');
  const timers = new Map();
  const externalId = 'recovering';
  const customerId = weComCustomerId(corpId, externalId);
  let at = Date.parse('2026-11-27T09:00:00Z');
  let present = [];
  let detailVisible = true;
  let pauseScan = false;
  const scanning = Promise.withResolvers();
  const finishScan = Promise.withResolvers();
  const core = createWorkbenchCore({ dataDir, logger: quiet,
    config: { cloud: true, platform: 'linux', env: { DSH_SALES_CONFIG_KEY: 'b'.repeat(64) } },
    clock: { now: () => at, setInterval(fn) { timers.set(fn, fn); return fn; }, clearInterval(fn) { timers.delete(fn); } },
    async fetch(raw) {
      const url = new URL(raw);
      if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fixture' });
      if (url.pathname.endsWith('/get_follow_user_list')) return Response.json({ errcode: 0, follow_user: ['owner'] });
      if (url.pathname.endsWith('/list')) {
        if (pauseScan) { scanning.resolve(); await finishScan.promise; }
        return Response.json({ errcode: 0, external_userid: present });
      }
      if (url.pathname.endsWith('/externalcontact/get')) return Response.json(detailVisible ? {
        errcode: 0, external_contact: { external_userid: externalId, name: 'Fixture' },
        follow_user: [{ userid: 'owner', createtime: at / 1000 - 60 }],
      } : { errcode: 60136 });
      if (url.pathname.endsWith('/user/get')) return Response.json({ errcode: 0, name: 'Seller' });
      assert.fail(url.href);
    } });
  t.after(async () => { finishScan.resolve(); await core.stop(); });
  await core.start();
  async function scan() {
    const result = await core.routes.get('/sales/api/lead')(request('/sales/api/lead', { action: 'sync-now' }));
    assert.equal(result.status, 200, await result.clone().text());
  }
  const lead = () => storage.getCustomer(customerId)?.body;
  await scan();
  present = [externalId];
  await scan();
  assert.equal(lead().name, 'Fixture');
  present = [];
  await scan();
  assert.equal(state().missing[externalId].count, 1);
  pauseScan = true;
  const second = scan();
  await scanning.promise;
  const observed = async (id, type, visible) => {
    detailVisible = visible;
    at += 1000;
    events.set(id, { event: { id, corpId, externalId, memberId: 'owner', type, occurred: at / 1000 }, attempts: 0, next: at });
    const timer = [...timers.values()][core.health().scheduler.timers.indexOf('intake')];
    timer();
    while ((events.get(id)?.doneAt ?? 0) === 0 && events.get(id)?.attempts === 0) await new Promise(setImmediate);
    assert.equal(events.get(id).doneAt, at);
  };
  await observed('fixture-delete', 'del_external_contact', false);
  assert.equal(lead().wecom.removed, true);
  await observed('fixture-restore', 'add_external_contact', true);
  assert.equal(lead().wecom.removed, false);
  assert.equal(lead().wecom.observedAt, at);
  finishScan.resolve();
  await second;
  assert.equal(lead().wecom.removed, false);
  assert.equal(lead().queueOverride, 'following');
  assert.equal(lead().events.filter(row => row.type === 'wecom-removed').length, 1);
  assert.equal(state().missing[externalId], undefined);
  await core.stop();
});

test('AI runs honor the customer ID map and stop before writing a second batch after a target change', async t => {
  const folder = init(t);
  let settings = { base: 'baseA', table: 'tableA', at: '18:30', fieldMap: { 客户编号: 'Customer ID' } };
  const calls = [];
  const app = { async authorized(path, { payload } = {}) {
    calls.push(path);
    if (path.includes('/fields?')) return { data: { items: [{ field_name: 'Customer ID' }], has_more: false } };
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
  assert.equal(calls.length, 3);
  assert.ok(calls.every(path => path.includes('/tableA/')));
});

test('云端开启 M1 事件后不并行启动旧进线轮询，来源失联不自动回切，仅读库时不切换来源',async t=>{
  for (const enabled of [false,true]) {
    const dataDir=init(t,{corpId,secret});
    const intakeMaster={claimDbFile:join(dataDir,'intake-master.sqlite')};
    if(enabled)Object.assign(intakeMaster,{eventsUrl:'http://127.0.0.1:8091/internal/intake/events',internalToken:'local-test'});
    const core=createWorkbenchCore({dataDir,logger:quiet,
      config:{platform:'linux',cloud:true,prepareHost:false,intakeMaster,env:{DSH_SALES_CONFIG_KEY:'b'.repeat(64)}},
      clock:{now:Date.now,setInterval:()=>({unref(){}}),clearInterval(){}},
      fetch:async url=>{assert.equal(new URL(url).pathname,'/internal/intake/events');return new Response(null,{status:503})}});
    try {
      await core.start();
      const timers=core.health().scheduler.timers;
      assert.equal(timers.includes('intake-consumer'),enabled);
      assert.equal(timers.includes('wecom-api-sync'),!enabled);
      assert.equal(core.health().wecomSync.running,!enabled);
      if(enabled){
        await assert.rejects(core.syncIntakeOnce(),/503/);
        assert.equal(core.health().wecomSync.running,false);
      }
    } finally { await core.stop(); }
  }
});

test('M1 事件凭据可从指定环境读取，未就绪或非本机入口不得启动', async t=>{
  const {readServiceConfig}=await import('../sales-inbox/service-config.mjs');
  const config=join(init(t),'service.json');
  const target='http://127.0.0.1:8091/internal/intake/events';
  const env={DSH_SALES_INTAKE_EVENT_TOKEN:'local-fixture'};
  const configure=eventsUrl=>writeFileSync(config,JSON.stringify({cloud:true,intakeMaster:{eventsUrl}}));
  configure(target);
  assert.throws(()=>readServiceConfig(config,{}),/M1/);
  assert.equal(readServiceConfig(config,env).intakeMaster.internalToken,env.DSH_SALES_INTAKE_EVENT_TOKEN);
  for(const invalid of ['https://example.invalid/internal/intake/events',target+'?corp=1',target+'/other']){
    configure(invalid);
    assert.throws(()=>readServiceConfig(config,env),/M1/);
  }
});
