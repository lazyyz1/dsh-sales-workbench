import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDailyUpload, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { createAppBaseCaller } from '../sales-inbox/feishu-app-base.mjs';
import { dateInTimezone } from '../sales-inbox/business-clock.mjs';
import { createPulseDevices } from '../sales-inbox/work-pulse-bridge/devices.mjs';
import { bridgePrefix, createSalesWorkPulseBridge } from '../sales-inbox/work-pulse-bridge/index.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { actorContext, can } from '../sales-inbox/platform/authorization.mjs';
import { createOfficeGateway } from '../deploy/linux/office-gateway.mjs';
import { createSalesBridge, verifyGatewayIdentity } from '../integrations/work-pulse/adapter.mjs';
import { createBossBoardPluginService } from '../boss-board/service.mjs';
import { resolveDrilldown } from '../boss-board/drilldowns.mjs';
import { SALES_DAILY_ATTACH_FIELDS } from '../plugins/dsh-work-pulse/contracts/protocol.mjs';

const date = '2026-12-03';
const instant = date + 'T08:00:00Z';
const rep = { id: 'P-rep', name: '销售甲' };
const other = { id: 'P-other', name: '销售乙' };
const firstAccount = { id: 'WA-corp-a', name: '甲号' };
const secondAccount = { id: 'WA-corp-b', name: '乙号' };
const tenantId = 'wp-fixture';
const token = 'test-work-pulse-bridge'.padEnd(48, '0');
const grant = { tenantId, personId: rep.id, permissions: ['work-pulse:self'] };
const report = () => ({ metrics: {}, activity: {} });
const fields = { docTitle: '周四详报', docUrl: 'https://example.test/docx/day', activeHours: 0, headlineSummary: '完成交付' };
const values = { 工作详报: { text: fields.docTitle, link: fields.docUrl }, 有效办公时长: 0, 核心产出摘要: fields.headlineSummary };
function folder() { return mkdtempSync(join(tmpdir(), 'wp-w4-')); }

function tableFixture(dir, optional, options = {}) {
  const storage = initializeWorkbench(dir);
  storage.transaction(() => storage.read(db => {
    db.prepare(`INSERT OR IGNORE INTO people(id,name,role,status,feishu_tenant,feishu_app_id,feishu_open_id,created_at,updated_at)
      VALUES(?,?,'sales','active',?,'fixture','ou_rep',?,?)`).run(rep.id, rep.name, tenantId, instant, instant);
    for (const user of ['b', 'a']) db.prepare(`INSERT OR IGNORE INTO employee_wecom_accounts
      (employee_id,corp_id,user_id,name,is_primary,method,status,binding_status,bound_at)
      VALUES(?,'corp',?,?,?,'admin','active','verified',?)`).run(rep.id, user, user, Number(user === 'b'), instant);
  }));
  const schema = { ...dailyUploadFields, ...optional };
  const kinds = { text: 1, number: 2, datetime: 5, url: 15 };
  const records = new Map(), writes = [];
  const transport = { async authorized(path, { method, payload } = {}) {
    if (path.includes('/fields?')) return { data: { items: Object.entries(schema).map(([field_name, type]) =>
      ({ field_name, type: kinds[type] })), has_more: false } };
    if (path.includes('/records/search')) {
      const key = payload.filter.conditions[0].value[0];
      const items = [...records].filter(([, r]) => r.同步键 === key).map(([record_id, row]) => ({ record_id,
        fields: Object.fromEntries(payload.field_names.map(name => [name, row[name]])) }));
      return { data: { items, has_more: false } };
    }
    const id = method === 'PUT' ? path.split('/').pop() : 'rec' + (records.size + 1);
    assert.equal(method === 'PUT', records.has(id));
    writes.push({ method, fields: payload.fields, id });
    records.set(id, { ...records.get(id), ...payload.fields });
    return { data: { record: { record_id: id } } };
  } };
  const setup = { file: join(dir, 'personnel-feishu-sync.json'), url: 'https://example.test/base?table=tbl1', table: 'tbl1', attachmentTenant: tenantId,
    callFeishu: createAppBaseCaller({ app: () => transport, base: () => 'base' }), dateFor: dateInTimezone, ...options };
  return { setup, upload: createDailyUpload(setup), records, writes };
}

for (const count of [0, 1, 2, 3]) test('existing Sales daily with ' + count + ' matching optional columns', async () => {
  const dir = folder();
  try {
    const columns = Object.entries(SALES_DAILY_ATTACH_FIELDS).slice(0, count);
    const { upload, records, writes } = tableFixture(dir, Object.fromEntries(columns));
    const base = await upload.upload(secondAccount, date, report);
    assert.equal(Object.keys(writes[0].fields).length, 10);
    const before = { ...records.get(base.recordId) };
    const result = await upload.attachExtensions(rep, date, fields);
    assert.equal(result.status, count ? 'attached' : 'skipped-no-columns');
    const extra = Object.fromEntries(columns.map(([name]) => [name, values[name]]));
    assert.deepEqual(records.get(base.recordId), { ...before, ...extra });
    assert.equal(writes.length, count ? 2 : 1);
    if (count) assert.deepEqual(writes[1], { id: base.recordId, method: 'PUT', fields: extra });
    assert.deepEqual(upload.receipt(secondAccount.id, date), base);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('F17 两个号反序上传仍只挂在首号，重复 commandKey 不重写，旧人员行不接收详报', async () => {
  const dir = folder();
  try {
    const { upload, records, writes, setup } = tableFixture(dir, SALES_DAILY_ATTACH_FIELDS);
    const legacy = await upload.upload(rep, date, report);
    const second = await upload.upload(secondAccount, date, report);
    const first = await upload.upload(firstAccount, date, report);
    const request = { commandKey: 'attachment-1' };
    const attached = await upload.attachExtensions(rep, date, fields, request);
    assert.deepEqual(attached, { status: 'attached', recordId: first.recordId });
    assert.deepEqual(await createDailyUpload(setup).attachExtensions(rep, date, fields, request), attached);
    assert.equal(writes.length, 4);
    assert.deepEqual(records.get(first.recordId).工作详报, values.工作详报);
    assert.equal(records.get(second.recordId).工作详报, undefined);
    assert.equal(records.get(legacy.recordId).工作详报, undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('F17 补写任务重启后按当天回执选行，其他日期和旧人员行不触发补写', async () => {
  const dir = folder();
  try {
    const { upload, setup, writes, records } = tableFixture(dir, SALES_DAILY_ATTACH_FIELDS);
    await upload.upload(rep, date, report);
    await upload.upload(firstAccount, '2026-12-02', report);
    const command = { commandKey: 'job-2' };
    assert.deepEqual(await upload.attachExtensions(rep, date, fields, command), { status: 'queued-awaiting-base-row' });
    const next = createDailyUpload(setup);
    await next.retryAttachments(() => false);
    assert.equal(writes.length, 2);
    // 模拟另一个进程先完成基础上传，随后由原队列的定时任务补写。
    const base = await createDailyUpload({ ...setup, attachmentTenant: '' }).upload(secondAccount, date, report);
    assert.equal(writes.length, 3);
    await next.retryAttachments(() => false);
    await next.retryAttachments(() => false);
    assert.equal(writes.length, 4);
    assert.deepEqual(records.get(base.recordId).工作详报, values.工作详报);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('queued fields drain after restart, skip wrong types, preserve omitted fields and honor account locks', async () => {
  const dir = folder();
  try {
    const { setup, upload, records, writes } = tableFixture(dir, { ...SALES_DAILY_ATTACH_FIELDS, 有效办公时长: 'text' },
      { aliasesFor: id => id === rep.id ? [other.id] : [] });
    const legacy = await upload.upload(rep, date, report);
    assert.deepEqual(await upload.attachExtensions(other, date, fields), { status: 'queued-awaiting-base-row' });
    assert.equal(writes.length, 1);
    const next = createDailyUpload(setup);
    assert.deepEqual(await next.attachExtensions(rep, date, { headlineSummary: '补充结果' }), { status: 'queued-awaiting-base-row' });
    assert.equal(records.get(legacy.recordId).工作详报, undefined);
    const receipt = await next.upload(firstAccount, date, report);
    assert.deepEqual(writes.map(w => Object.keys(w.fields).length), [10, 10, 2, 1]);
    assert.deepEqual(writes[2].fields, { 工作详报: values.工作详报, 核心产出摘要: values.核心产出摘要 });
    assert.deepEqual(writes.at(-1).fields, { 核心产出摘要: '补充结果' });
    assert.deepEqual(records.get(receipt.recordId).工作详报, values.工作详报);
    for (const mode of ['manual', 'withdrawn']) {
      await next.upload(firstAccount, date, report, { mode });
      const count = writes.length;
      assert.equal((await next.attachExtensions(rep, date, fields)).status, 'skipped-locked');
      assert.equal(writes.length, count);
      const override = await next.attachExtensions(rep, date, { docUrl: fields.docUrl }, { allowLocked: true });
      assert.equal(override.recordId, receipt.recordId);
      assert.deepEqual(records.get(receipt.recordId).工作详报, { text: '查看工作详报', link: fields.docUrl });
    }
    const changedTarget = tableFixture(dir, {});
    assert.equal((await changedTarget.upload.attachExtensions(rep, date, fields)).status, 'skipped-no-columns');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

async function listen(server) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}

test('attachment command replays a queued receipt after base creation and converts publisher seconds to hours once', async () => {
  const dir = folder();
  try {
    const table = tableFixture(dir, SALES_DAILY_ATTACH_FIELDS);
    const storage = initializeWorkbench(dir);
    const handler = createSalesWorkPulseBridge({ storage, tenantId: () => tenantId,
      personFor: id => id === rep.id && rep, attachDaily: table.upload.attachExtensions });
    const adapter = createSalesBridge({ token, salesCoreUrl: 'http://127.0.0.1:3093', fetchImpl: (url, options) => {
      assert.equal(url.pathname, bridgePrefix + 'attach-daily');
      return handler(new Request(url, options));
    } });
    const payload = { tenantId, personId: rep.id, businessDate: date, reportId: 'report1', revision: 1,
      activeSeconds: 5400, headline: fields.headlineSummary, docUrl: fields.docUrl };
    const queued = await Promise.all([adapter.attachDaily(payload), adapter.attachDaily(payload)]);
    assert.deepEqual(queued.map(r => r.status), ['queued-awaiting-base-row', 'queued-awaiting-base-row']);
    const base = await table.upload.upload(firstAccount, date, report);
    assert.deepEqual(await adapter.attachDaily(payload), { status: 'attached', recordId: base.recordId });
    assert.equal(table.writes.length, 2);
    assert.equal(table.records.get(base.recordId).有效办公时长, 1.5);
    assert.equal(storage.doc('work-pulse-daily-attachments').entries().length, 0);
    await assert.rejects(adapter.attachDaily({ ...payload, activeSeconds: 1 }), { status: 409 });
    assert.equal(table.writes.length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
async function close(server) {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
function request(origin, path, method = 'GET', headers = {}, body = '') {
  const { hostname, port } = new URL(origin);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, method, path, headers }, async res => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() });
    });
    req.once('error', reject);
    req.end(body);
  });
}

test('agent, OAuth and authenticated APIs reach Core directly with separate header allowlists', async () => {
  let ensures = 0, checks = 0;
  const seen = [];
  const verify = verifyGatewayIdentity(token);
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    seen.push({ url: req.url, headers: req.headers, body });
    if (req.url === '/internal/work-pulse/v1/session-exchange') {
      assert.deepEqual(verify(JSON.parse(body), req.headers), { tenantId, personId: rep.id, employmentEpoch: 7 });
      res.end(JSON.stringify({ token: 'exchanged', expiresAt: Date.now() + 60000 }));
    } else {
      res.setHeader('set-cookie', ['wp_session=native; HttpOnly', 'office_hr=wrong']);
      res.end('ok');
    }
  });
  const workPulseCoreUrl = await listen(upstream);
  const gateway = createOfficeGateway({ coreUrl: 'http://sales.invalid', workPulseCoreUrl, workPulseProxyToken: token,
    coreProxyToken: 'gateway', publicHost: 'office.example', fetchImpl: async (url, options) => {
      if (!String(url).startsWith('http://sales.invalid')) return fetch(url, options);
      checks++;
      return Response.json({ personId: rep.id, tenantId, employmentEpoch: 7, pluginRoles: { 'work-pulse': 'employee' } });
    }, pool: { ensure() { ensures++; throw Error('unexpected Harness startup'); } } });
  const origin = await listen(gateway);
  try {
    for (const action of ['begin', 'claim', 'heartbeat', 'batches', 'vision-summarize']) {
      const url = '/work-pulse/api/agent/v1/' + action;
      const result = await request(origin, url, 'POST', { authorization: 'Bearer device', cookie: 'sales_workbench=browser',
        'x-wp-signature': 'signed', 'x-work-pulse-person-id': 'spoof', 'x-forwarded-for': 'untrusted', 'content-type': 'application/octet-stream' }, 'signed bytes');
      assert.equal(result.status, 200);
      assert.equal(result.headers['set-cookie'], undefined);
      assert.equal(seen.at(-1).headers.authorization, 'Bearer device');
      assert.equal(seen.at(-1).headers['x-wp-signature'], 'signed');
      assert.equal(seen.at(-1).body, 'signed bytes');
      for (const h of ['cookie', 'x-work-pulse-person-id', 'x-forwarded-for']) assert.equal(seen.at(-1).headers[h], undefined);
    }
    for (const path of ['/work-pulse/api/agent/v1/batches%2f..', '/work-pulse/api/agent/v1/batches/extra',
      '/work-pulse/api/agent/v1/batches?token=bad', '/internal/work-pulse/v1/session-exchange',
      '/work-pulse/api/v1/%69nternal/secret', '/work-pulse/api/agent/v1/../v1/batches']) {
      assert.equal((await request(origin, path, 'POST', { cookie: 'sales_workbench=browser' })).status, 404);
    }
    const oauth = await request(origin, '/work-pulse/auth/callback?code=ok&state=bound', 'GET', { cookie: 'wp_oauth=state; sales_workbench=browser' });
    assert.equal(oauth.status, 302);
    assert.equal(oauth.headers.location, '/office-login?next=%2Fwork-pulse');
    assert.equal((await request(origin, '/work-pulse/api/v1/me', 'GET', { cookie: 'wp_session=native' })).status, 401);
    assert.equal(checks, 0);
    assert.equal(ensures, 0);
    assert.equal((await request(origin, '/work-pulse/api/v1/me', 'GET', { 'x-work-pulse-person-id': 'spoof' })).status, 401);
    assert.equal((await request(origin, '/work-pulse/api/v1/me', 'GET', { cookie: 'sales_workbench=verified' })).status, 200);
    assert.equal(seen.at(-1).headers.authorization, 'Bearer exchanged');
    assert.equal(checks, 1);
    assert.equal(ensures, 0);
    const standalone = createOfficeGateway({ workPulseCoreUrl, officePublicOrigin: 'https://office.example' });
    const standaloneOrigin = await listen(standalone);
    try {
      const handoff = await request(standaloneOrigin, '/work-pulse/auth/start');
      assert.equal(handoff.status, 302);
      assert.equal(handoff.headers.location, 'https://office.example/work-pulse');
      const before = seen.length;
      assert.equal((await request(standaloneOrigin, '/work-pulse/api/v1/me', 'GET', {
        cookie: 'sales_workbench=unused; wp_session=native' })).status, 401);
      assert.equal(seen.length, before);
    } finally { await close(standalone); }
  } finally { await close(gateway); await close(upstream); }
});

test('Boss Board merges scalar member attributes, enforces grants and prioritizes dedicated business providers', async () => {
  const attrs = { 'wp.active_seconds': 4321, 'wp.headline': '报告完成', 'wp.report_ref': 'report-7' };
  const member = { personId: rep.id, name: rep.name };
  const snapshot = (attributes, attendance = 'unknown') => ({ status: 'ok', metrics: [], members: [{ ...member, attributes, attendance }] });
  const host = { people: () => [member], readSalesBoard: () => snapshot({ 'sales.deals': 3 }),
    departments: [{ id: 'am', read: () => snapshot({ 'am.renewed': true }) }] };
  const providers = [{ id: 'hr', read: () => snapshot({ 'hr.late_minutes': 8 }, 'late') },
    { id: 'work-pulse', read: () => snapshot(attrs) },
    { id: 'am', source: 'work-pulse', read: () => assert.fail('shadowed business provider') }];
  const service = createBossBoardPluginService({ getHost: () => host, httpProviders: providers });
  const url = new Request('http://localhost/api/boss-board/v1/board');
  const board = await (await service.handleApi(url, actorContext('boss', 'boss'))).json();
  assert.equal(board.members[0].attendance, 'late');
  assert.deepEqual(board.members[0].attributes, { ...attrs, 'hr.late_minutes': 8, 'sales.deals': 3, 'am.renewed': true });
  assert.ok(can(actorContext('id', 'boss'), 'work-pulse:board:read'));
  for (const role of ['admin', 'owner', 'manager', 'super_admin']) assert.equal(can(actorContext('id', role), 'work-pulse:board:read'), false);
  for (const role of ['hr_admin', 'sales_rep', 'platform_admin']) assert.equal(can(actorContext('id', role), 'work-pulse:board:read'), false);
  const hr = await (await service.handleApi(url, actorContext('id', 'hr_admin'))).json();
  assert.equal(hr.departments.find(d => d.department === 'work-pulse').status, 'forbidden');
  assert.equal(hr.members[0].attributes['wp.headline'], undefined);
  assert.equal(resolveDrilldown({ target: 'work-pulse.report', ref: 'report-7' }, 'work-pulse').webHref, '/work-pulse?report=report-7');
  for (const ref of ['../report', '//example.test', 'a%2fb', 'https://example.test']) {
    assert.equal(resolveDrilldown({ target: 'work-pulse.report', ref }, 'work-pulse'), null);
  }
});

test('internal Sales HTTP bridge paginates objective facts, persists commands and guards plan ownership', async () => {
  const dir = folder();
  const env = { DSH_SALES_CONFIG_KEY: 'a'.repeat(64), WORK_PULSE_SALES_BRIDGE_TOKEN: token };
  writeFileSync(join(dir, 'sales-feishu-company.json'), JSON.stringify({ tenantKey: tenantId }));
  const config = { port: 0, syncDaemon: false, cloud: true, env };
  const clock = { now: () => Date.parse(instant), setInterval: () => Symbol(), clearInterval() {} };
  let server;
  try {
    const start = () => startWorkbenchServer({ dataDir: dir, config, clock, fetch: async () => { throw Error('unexpected external request'); } });
    server = await start();
    const prefix = '/internal/sales/work-pulse-bridge/';
    const adapter = () => createSalesBridge({ salesCoreUrl: server.origin, token });
    assert.deepEqual(await adapter().capabilities(), { connected: true, version: 1,
      features: ['daily-attach', 'sales-facts', 'plan-sync', 'device-status', 'sales-report-context'] });
    assert.equal((await request(server.origin, prefix + 'capabilities')).status, 401);
    assert.equal((await request(server.origin, prefix + 'capabilities', 'GET', { authorization: 'Bearer ' + token, cookie: 'browser=1' })).status, 404);
    assert.equal((await request(server.origin, '/sales/team-api/work-pulse-bridge/capabilities', 'GET',
      { authorization: 'Bearer ' + token })).status, 403);
    const storage = initializeWorkbench(dir);
    const customer = 'WECOM-' + 'a'.repeat(24);
    const lead = { id: customer, name: '客户', owner: rep, tenantKey: tenantId, enteredAt: instant, wecom: { externalId: 'external' },
      events: [{ type: 'grade', at: instant, toGrade: 'S', text: 'private chat fragment' }] };
    storage.transaction(() => storage.read(db => {
      for (const p of [rep, other]) db.prepare(`INSERT INTO people(id,name,role,status,feishu_tenant,feishu_app_id,feishu_open_id,created_at,updated_at)
        VALUES(?,?,'sales','active',?,'fixture',?,?,?)`).run(p.id,p.name,tenantId,'ou_' + p.id,instant,instant);
      db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)').run('call1', customer, tenantId, 'audio-hash', instant,
        JSON.stringify({ state: 'ready', transcriptVersion: 2, businessOwner: rep.id, transcript: 'private audio fragment' }));
    }));
    storage.insertCustomer(lead);
    storage.doc('customer-deals').set('deal1', { customerId: customer, ownerId: rep.id, date, status: 'confirmed', confirmedAt: instant,
      quote: 'private deal fragment' });
    storage.doc('customer-followup').set(customer, { actions: [{ id: 'action-A', type: 'plan', state: 'pending', text: '确认交付日期' }] });
    const first = await adapter().readChanges({ tenantId, limit: 2 });
    const second = await adapter().readChanges({ tenantId, cursor: first.nextCursor, limit: 2 });
    const events = [...first.events, ...second.events];
    assert.equal(events.length, 4);
    assert.equal(new Set(events.map(e => e.sourceId)).size, 4);
    for (const e of events) {
      assert.equal(e.businessDate, date);
      assert.equal(e.personId, rep.id);
      assert.equal(e.revoked, false);
      assert.equal(e.refUrl, '/sales/team?customer=' + customer);
    }
    assert.doesNotMatch(JSON.stringify(events), /private|audio-hash|transcript|externalId/);
    assert.deepEqual(await adapter().readChanges({ tenantId, limit: 2 }), first);
    await assert.rejects(adapter().readChanges({ tenantId: 'unrelated' }), { status: 403 });
    storage.doc('customer-deals').update('deal1', d => ({ ...d, status: 'revoked', revokedAt: instant }));
    const delta = await adapter().readChanges({ tenantId, cursor: second.nextCursor });
    assert.equal(delta.events.length, 1);
    assert.equal(delta.events[0].sourceId, events.find(e => e.sourceId.startsWith('deal:')).sourceId);
    assert.equal(delta.events[0].revoked, true);
    storage.insertCustomer({ ...lead, id: 'WECOM-' + 'b'.repeat(24), enteredAt: '2026-11-01T12:00:00Z', events: [] });
    const backfill = await adapter().readChanges({ tenantId, cursor: delta.nextCursor });
    assert.deepEqual(backfill.events.map(e => e.businessDate), ['2026-11-01']);
    const context = await adapter().readFacts({ tenantId, personId: rep.id, from: date, to: date });
    assert.deepEqual(context.metrics, { newLeads: 1, completedCalls: 1, progressions: 1, confirmedDeals: 0 });
    const [plan] = context.plans;
    const command = { tenantId, actorGrant: grant, commandId: 'complete-1', expectedVersion: plan.version, externalRef: plan.externalRef,
      status: 'done', proof: '确认交付' };
    await assert.rejects(adapter().applyPlan({ ...command, expectedVersion: 0 }), { status: 409 });
    await assert.rejects(adapter().applyPlan({ ...command, origin: 'sales' }), { status: 409 });
    await assert.rejects(adapter().applyPlan({ ...command, actorGrant: { ...grant, permissions: [] } }), { status: 403 });
    storage.updateCustomer(customer, row => ({ ...row, owner: other }));
    await assert.rejects(adapter().applyPlan(command), { status: 409 });
    storage.updateCustomer(customer, row => ({ ...row, owner: rep }));
    const result = await adapter().applyPlan(command);
    assert.equal(result.version, 2);
    assert.equal(storage.doc('customer-followup').get(customer).actions[0].state, 'completed');
    await server.stop();
    server = await start();
    assert.deepEqual(await adapter().applyPlan(command), result);
    await assert.rejects(adapter().applyPlan({ ...command, proof: 'changed' }), { status: 409 });
    storage.updateCustomer(customer, row => ({ ...row, owner: other }));
    await assert.rejects(adapter().applyPlan(command), { status: 409 });
    storage.updateCustomer(customer, row => ({ ...row, owner: rep }));
    storage.updateCustomer(customer, row => ({ ...row, nextStep: '安排交付', nextAt: date }));
    const findNative = async () => (await adapter().readFacts({ tenantId, personId: rep.id, date })).plans
      .find(p => p.externalRef !== plan.externalRef);
    const native = await findNative();
    const reschedule = { ...command, commandId: 'reschedule-native', externalRef: native.externalRef,
      expectedVersion: native.version, title: '更新交付安排', dueAt: '2026-12-05', status: 'doing' };
    const moved = await adapter().applyPlan(reschedule);
    const saved = await findNative();
    assert.equal(saved.externalRef, native.externalRef);
    assert.equal(saved.version, moved.version);
    assert.equal(saved.lastCommandId, reschedule.commandId);
    assert.equal(storage.getCustomer(customer).body.nextAt, '2026-12-05');
    storage.updateCustomer(customer, row => ({ ...row, nextStep: '销售已手动调整' }));
    await assert.rejects(adapter().applyPlan({ ...reschedule, commandId: 'stale-native', expectedVersion: saved.version }), { status: 409 });

    const devices = [{ personId: rep.id, deviceId: 'D1', lastHeartbeatAt: instant, online: true, paused: true, l1Enabled: false,
      l2Enabled: false, l2Status: 'paused' }];
    await adapter().publishDeviceStatus({ tenantId, devices: devices.map(d => ({ ...d, token: 'private device secret' })) });
    assert.deepEqual(await adapter().readDeviceStatus({ tenantId }), { devices });
    const cache = createPulseDevices({ storage, now: clock.now });
    assert.deepEqual(cache.devices(tenantId), devices);
    assert.deepEqual(cache.devices('other-tenant'), []);
  } finally { await server?.stop(); rmSync(dir, { recursive: true, force: true }); }
});
