
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { connectionStatus } from '../sales-inbox/status.mjs';
import { createAiTableFill } from '../sales-inbox/ai-table-fill.mjs';
import { createFeishuApi, createFeishuTransport } from '../sales-inbox/feishu-api.mjs';
import { createScheduler } from '../sales-inbox/core/scheduler.mjs';
import { resolveDailyTarget } from '../sales-inbox/core/feishu.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createFeishuTargets } from '../sales-inbox/core/feishu-targets.mjs';
import { reconcileSetupTables } from '../sales-inbox/core/setup-tables.mjs';
import { dailyUploadFields } from '../sales-inbox/daily-upload.mjs';

const fixtureLead = () => ({ id: 'C-1', name: '客户', owner: { id: 'P-1', name: '甲' } });
const matchesSearch = path => path.includes('/records/search?');
const deferred = () => Promise.withResolvers();

test('AI output mapping is normalized and rejects collisions with any default output column', () => {
  const aiTable = { enabled: true, base: 'aiBase', table: 'aiTable', at: '18:30' };
  const targets = createFeishuTargets({ readConfig: () => ({ tenantKey: 'tenant', aiTable }), tenantKey: () => 'tenant', legacy: false });
  for (const fieldMap of [{ 移交记录: '客户编号' }, { 移交记录: ' 客户编号 ' }, { 客户: '成交金额' },
    { 客户: '同一列 ', 等级: ' 同一列' }, { 客户: '   ' }]) {
    aiTable.fieldMap = fieldMap;
    assert.equal(targets.aiTable(), null, JSON.stringify(fieldMap));
  }
  aiTable.fieldMap = { 移交记录: ' 客户编号 ', 客户编号: ' 唯一 ID ' };
  assert.deepEqual(targets.aiTable().fieldMap, { 移交记录: '客户编号', 客户编号: '唯一 ID' });
});

function makeFixture(t, { leads = [fixtureLead()], existing = [], handle, deals, messages, readRecordings, analysis, hasModel = () => false, gradeView, rowsByIntake } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'ai-table-fill-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const requests = [];
  const rows = new Map(existing.map(id => [id, { record_id: 'rec_' + id, fields: { 客户编号: [{ text: id }], 成交金额: 500, 第一次回复: '历史值' } }]));
  const app = { async authorized(path, options) {
    requests.push({ path, ...options });
    const response = await handle?.(path, options);
    if (response !== undefined) return response;
    if (matchesSearch(path)) {
      assert.equal(options.method, 'POST');
      assert.deepEqual(options.payload, { field_names: ['客户编号'] });
      assert.equal(new URL(path, 'https://fixture.test').searchParams.get('page_size'), '500');
      return { data: { items: [...rows.values()], has_more: false } };
    }
    const records = options.payload.records.map(row => {
      const id = row.fields.客户编号 || [...rows].find(([, value]) => value.record_id === row.record_id)?.[0];
      const record = { record_id: row.record_id || 'rec_' + id, fields: { ...rows.get(id)?.fields, ...row.fields } };
      rows.set(id, record);
      return record;
    });
    return { data: { records } };
  } };
  let at = Date.parse('2026-11-27T18:30:00+08:00');
  const service = createAiTableFill({ folder, load: () => leads, analysis: analysis ?? { latest: () => null }, feishu: () => app,
    readMessages: messages || (() => [{ direction: 'incoming', text: '课程多少钱？', at: new Date(at).toISOString() }]),
    readRecordings, hasModel, now: () => at, dateFor: () => '2026-11-27', timezoneClock: () => '18:30',
    deals, gradeView, rowsByIntake, logger: {}, settings: () => ({ base: 'mockBase', table: 'tblMock', at: '18:30' }) });
  return { service, requests, rows, advance: minutes => { at += minutes * 60000; } };
}

test('a ready phone transcript is enough to analyze and write a customer with no chat history', async t => {
  const lead = fixtureLead();
  const other = { ...lead, id: 'C-2' };
  const ready = { state: 'ready', transcript: { text: '客户在电话中确认下周三试用。' } };
  const ignored = [{ ...ready, revokedAt: '2026-11-27T12:00:00Z' }, { ...ready, state: 'running' },
    { ...ready, transcript: { text: '   ' } }];
  const analyzed = [];
  const { service, rows } = makeFixture(t, {
    leads: [lead, other], messages: () => [], hasModel: () => true,
    readRecordings: customer => customer.id === lead.id ? [...ignored, ready] : ignored,
    analysis: { latest: () => null, async analyze(customer) {
      analyzed.push(customer.id);
      return { summary: ready.transcript.text };
    } },
  });
  const report = await service.run();
  assert.deepEqual(analyzed, [lead.id]);
  assert.equal(report.analyzed, 1);
  assert.equal(report.written, 1);
  assert.equal(report.skipped, 1);
  assert.equal(rows.get(lead.id).fields.一句话画像, ready.transcript.text);
  assert.equal(rows.has(other.id), false);
});

test('pagination only projects customer IDs, and only an update sends null deal fields', async t => {
  const other = { ...fixtureLead(), id: 'C-2' };
  const { service, requests, rows } = makeFixture(t, { leads: [fixtureLead(), other], existing: ['C-1'],
    handle(path, options) {
      if (!matchesSearch(path)) return;
      assert.deepEqual(options.payload, { field_names: ['客户编号'] });
      const params = new URL(path, 'https://fixture.test').searchParams;
      assert.equal(params.get('page_size'), '500');
      return params.has('page_token') ? { data: { total: 0, has_more: false } } :
        { data: { items: [{ record_id: 'rec_C-1', fields: { 客户编号: [{ text: 'C-1' }] } }], has_more: true, page_token: 'nextPage' } };
    } });
  assert.equal((await service.run()).written, 2);
  assert.equal(requests.filter(row => row.path.includes('page_token=nextPage')).length, 1);
  assert.equal(rows.get('C-1').fields.成交金额, null);
  assert.equal(rows.get('C-1').fields.第一次回复, '历史值');
  assert.ok(requests.flatMap(request => request.payload?.records ?? []).every(row => !Object.hasOwn(row.fields, '第一次回复')));
  assert.equal(rows.get('C-1').fields.成交日期, null);
  assert.equal(Object.hasOwn(rows.get('C-2').fields, '成交金额'), false);
  assert.equal(Object.hasOwn(rows.get('C-2').fields, '成交日期'), false);
  assert.equal(service.status().lastRunDate, '2026-11-27');
});

test('an invalid or ambiguous index stops all writes and leaves the daily run incomplete', async t => {
  const item = { record_id: 'rec1', fields: { 客户编号: 'C-1' } };
  const cases = [
    [{}, /data\/items/],
    [{ data: { has_more: false } }, /data\/items/],
    [{ data: { total: 1, items: 'bad', has_more: false } }, /data\/items/],
    [{ data: { items: [item], has_more: true } }, /分页/],
    [{ data: { items: [], has_more: true, page_token: 'same' } }, /分页/],
    [{ data: { items: [item, { ...item, record_id: 'rec2' }], has_more: false } }, /重复客户编号/],
  ];
  for (const [response, message] of cases) {
    const { service, requests } = makeFixture(t, { handle: () => response });
    await assert.rejects(service.run(), message);
    assert.ok(requests.every(row => matchesSearch(row.path)));
    assert.equal(service.status().lastRunDate, undefined);
  }
});

test('concurrent basics and full fill serialize index and creation for the same lead', async t => {
  const entered = deferred();
  const read = deferred();
  let held = false;
  const { service, requests } = makeFixture(t, { async handle(path) {
    if (matchesSearch(path) && !held) {
      held = true;
      entered.resolve();
      await read.promise;
    }
  } });
  const basics = service.basics();
  await entered.promise;
  const run = service.run();
  assert.equal(service.status().running, true);
  const another = service.basics();
  assert.equal(requests.length, 1);
  read.resolve();
  await Promise.all([basics, run, another]);
  assert.equal(requests.filter(row => row.path.endsWith('/batch_create')).length, 1);
  assert.equal(requests.filter(row => row.path.endsWith('/batch_update')).length, 1);
});

test('a confirmed create remains linked while the next search still returns an empty index', async t => {
  const { service, requests } = makeFixture(t, { handle: path => matchesSearch(path)
    ? { data: { items: [], has_more: false } } : undefined });
  await service.run();
  await service.basics();
  assert.equal(requests.filter(row => row.path.endsWith('/batch_create')).length, 1);
  assert.match(service.recordUrl('C-1'), /record=rec_C-1$/);
});

test('basics creates a new arrival while the full fill is waiting for analysis', async t => {
  const entered = deferred(), resume = deferred();
  const leads = [fixtureLead()];
  const { service, requests } = makeFixture(t, { leads, hasModel: () => true, analysis: {
    latest: () => null, async analyze() { entered.resolve(); await resume.promise; return {}; },
  } });
  const full = service.run();
  await entered.promise;
  leads.push({ ...fixtureLead(), id: 'C-2' });
  await service.basics();
  assert.match(service.recordUrl('C-2'), /record=rec_C-2$/);
  assert.equal(service.status().running, true);
  resume.resolve();
  await full;
  assert.equal(requests.filter(row => row.path.endsWith('/batch_create')).length, 1);
  assert.match(service.recordUrl('C-1'), /record=rec_C-1$/);
});

test('basics backs off after failed reads, resets after success, and retries a failed transfer update', async t => {
  const lead = fixtureLead();
  let rejectRead = true, rejectWrite = false;
  const { service, requests, rows, advance } = makeFixture(t, { leads: [lead], existing: [lead.id], handle(path) {
    if (matchesSearch(path) && rejectRead) throw new Error('mock read failure');
    if (path.endsWith('batch_update') && rejectWrite) throw new Error('mock write failure');
  } });
  await assert.rejects(service.basics(), /mock read failure/);
  advance(1);
  await service.basics();
  assert.equal(requests.length, 1);
  advance(1);
  await assert.rejects(service.basics(), /mock read failure/);
  advance(3);
  await service.basics();
  assert.equal(requests.length, 2);
  advance(1);
  rejectRead = false;
  await service.basics();
  lead.owner = { id: 'P-2', name: '乙' };
  rejectWrite = true;
  await assert.rejects(service.basics(), /mock write failure/);
  rejectWrite = false;
  await service.basics();
  assert.equal(rows.get(lead.id).fields.负责销售, '乙');
  lead.owner = { id: 'P-3', name: '丙' };
  rejectRead = true;
  await assert.rejects(service.basics(), /mock read failure/);
  advance(2);
  rejectRead = false;
  await service.basics();
  assert.equal(rows.get(lead.id).fields.负责销售, '丙');
});

test('a stopped run and a failed or unconfirmed batch never mark the schedule complete', async t => {
  const stoppedRun = makeFixture(t, { existing: ['C-1'] });
  assert.equal((await stoppedRun.service.run({ stopped: () => true })).stopped, true);
  assert.equal(stoppedRun.service.status().lastRunDate, undefined);
  assert.ok(stoppedRun.requests.every(row => matchesSearch(row.path)));
  let reject = true;
  const failure = makeFixture(t, { existing: ['C-1'], handle(path) {
    if (!path.endsWith('batch_update')) return;
    if (reject) throw new Error('mock write failed');
    return { data: { records: [] } };
  } });
  await assert.rejects(failure.service.run(), /mock write failed/);
  reject = false;
  await assert.rejects(failure.service.run(), /批次未获完整确认/);
  assert.equal(failure.service.status().lastRunDate, undefined);
});

test('Feishu fetch and JSON errors retain only redacted diagnostics and scheduler logs those fields', async () => {
  const auth = () => Response.json({ code: 0, tenant_access_token: 'fake-token', expire: 7200 });
  const target = '/bitable/v1/apps/privateBase/tables/privateTable/records/search?page_token=privateCursor';
  let mode = 'fetch';
  let time = 0;
  const api = createFeishuApi({ appId: 'fake', appSecret: 'fake', now: () => time, async fetchImpl(path) {
    if (path.includes('/auth/')) return auth();
    time += 23;
    if (mode === 'fetch') throw new TypeError('hidden error text', { cause: Object.assign(new Error('hidden host'), { code: 'ECONNREFUSED' }) });
    return new Response('hidden response', { status: 502, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-tt-logid': 'request-123' } });
  } });
  const call = () => api.authorized(target, { method: 'POST' });
  let first;
  await assert.rejects(call, error => {
    first = error;
    assert.equal(error.definitelyNotSent, true);
    assert.deepEqual(error.diagnostic, { method: 'POST', path: '/bitable/v1/apps/:id/tables/:id/records/search',
      elapsedMs: 23, stage: 'fetch', causeCode: 'ECONNREFUSED', causeName: 'Error' });
    return true;
  });
  mode = 'json';
  await assert.rejects(call, error => {
    assert.deepEqual(error.diagnostic, { method: 'POST', path: '/bitable/v1/apps/:id/tables/:id/records/search',
      elapsedMs: 23, stage: 'json', httpStatus: 502, contentType: 'text/plain', requestId: 'request-123', bodyLength: 15 });
    assert.doesNotMatch(JSON.stringify(error), /hidden|private|fake-token/);
    return true;
  });
  const logs = [];
  let tick;
  const scheduler = createScheduler([['basics', 100, () => { throw first; }, 'mock basics']], {
    clock: { setInterval(callback) { tick = callback; return 1; }, clearInterval() {} },
    logger: { error: (...args) => logs.push(args) },
  });
  scheduler.start();
  tick();
  await new Promise(resolve => setImmediate(resolve));
  await scheduler.stop();
  assert.equal(logs[0][1], 'mock basics');
  assert.deepEqual(JSON.parse(logs[0].at(-1)), first.diagnostic);
});

test('manual table fill rejects invalid or mistaken JSON before starting any work', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ai-table-route-'));
  const remote = [];
  const core = createWorkbenchCore({ dataDir, config: { cloud: true, workerHome: dataDir,
    env: { DSH_SALES_CONFIG_KEY: 'f'.repeat(64), DSH_SALES_FEISHU_APP_ID: 'fake', DSH_SALES_FEISHU_APP_SECRET: 'fake' } },
    fetch: async (...args) => { remote.push(args); throw new Error('unexpected external call'); } });
  t.after(async () => { await core.stop(); rmSync(dataDir, { recursive: true, force: true }); });
  const call = core.routes.get('/api/sales/ai-table-fill');
  const url = 'http://fixture.test/api/sales/ai-table-fill';
  for (const body of ['{', '[]', 'null', '{"ids":"wrong"}', '{"ids":[3]}']) {
    const response = await call(new Request(url, { method: 'POST', body, headers: { 'content-type': 'application/json' } }));
    assert.equal(response.status, 400, body);
  }
  const status = await (await call(new Request(url))).json();
  assert.equal(status.running, false);
  assert.equal(remote.length, 0);
});

test('setup checks an independent daily Base even when the primary Base is absent', async () => {
  const paths = [];
  const result = await reconcileSetupTables({ api: { async authorized(path) {
    paths.push(path);
    const types = { text: 1, number: 2, datetime: 5 };
    return { data: { items: Object.entries(dailyUploadFields)
      .map(([field_name, type]) => ({ field_name, type: types[type] })), has_more: false } };
  } }, config: { get: key => key === 'feishu' ? { dailyBase: 'daily', dailyTable: 'tblDaily' } : null },
  provision: false, signal: new AbortController().signal });
  assert.deepEqual(paths, ['/bitable/v1/apps/daily/tables/tblDaily/fields?page_size=100']);
  assert.deepEqual(result, ['还没有连接数据表', '', '还没有连接数据表']);
});

test('aiTable connection counts only failed writes and uses the last confirmed batch timestamp', async () => {
  const leads = ['同步中', '已同步', '权限不足'].map(feishuSync => ({ wecom: {}, feishuSync, events: [{ at: '2026-12-02' }] }));
  const status = aiTable => connectionStatus({ leads, aiTable, hostCollection: false, readSyncConfig: () => ({}) });
  assert.deepEqual((await status({})).feishu, { leads: 3, synced: 1, failed: 1, lastWrite: null });
  assert.equal((await status({ lastWrite: '2026-11-30' })).feishu.lastWrite, '2026-11-30');
});

test('connection checks use the separate daily Base and the daily table gets its own linked URL', async () => {
  const daily = resolveDailyTarget({ base: 'master', dailyBase: 'daily', dailyTable: 'tblDaily', url: 'https://fixture.test/base/master' });
  assert.deepEqual(daily, { base: 'daily', table: 'tblDaily', url: 'https://fixture.test/base/daily?table=tblDaily' });
  const paths = [];
  const transport = createFeishuTransport({ env: { DSH_SALES_FEISHU_APP_ID: 'fake', DSH_SALES_FEISHU_APP_SECRET: 'fake' },
    async fetchImpl(url) {
      paths.push(new URL(url).pathname);
      return Response.json(url.includes('/auth/') ? { code: 0, tenant_access_token: 'fixture', expire: 7200 } :
        { code: 0, data: { items: [], has_more: false } });
    } });
  const target = { baseToken: 'master', tables: ['tblMaster'], tableTargets: [daily] };
  await transport.check(target);
  await transport.check(target);
  assert.deepEqual(paths.slice(1).sort(), ['/open-apis/bitable/v1/apps/daily/tables/tblDaily/fields',
    '/open-apis/bitable/v1/apps/master/tables/tblMaster/fields']);
});

test('the new-customer notice can link straight to the customer row in the master table', async t => {
  const { service } = makeFixture(t, { leads: [fixtureLead(), { ...fixtureLead(), id: 'C-2' }], existing: ['C-2'] });
  assert.equal(service.recordUrl('C-1'), '');
  await service.basics();
  assert.equal(service.recordUrl('C-1'), 'https://feishu.cn/base/mockBase?table=tblMock&record=rec_C-1');
  assert.equal(service.recordUrl('C-2'), 'https://feishu.cn/base/mockBase?table=tblMock&record=rec_C-2');
  assert.equal(service.recordUrl('C-9'), '');
});

test('customers without chats get their current grade instead of keeping the imported placeholder', async t => {
  const { service, requests } = makeFixture(t, { existing: ['C-1'], messages: () => [],
    gradeView: () => ({ grade: '待评估' }) });
  await service.run();
  const update = requests.find(row => row.path.endsWith('/batch_update'));
  assert.equal(update.payload.records[0].fields.等级, '待评估');
});

test('a failed daily fill waits 30 minutes before the scheduled tick rebuilds every customer again', async t => {
  const item = { record_id: 'rec1', fields: { 客户编号: 'C-1' } };
  const { service, requests, advance } = makeFixture(t, {
    handle: () => ({ data: { items: [item, { ...item, record_id: 'rec2' }], has_more: false } }) });
  await assert.rejects(service.tick(() => false), /重复客户编号 C-1/);
  const searched = requests.length;
  advance(29);
  await service.tick(() => false);
  assert.equal(requests.length, searched);
  advance(2);
  await assert.rejects(service.tick(() => false), /重复客户编号/);
  assert.ok(requests.length > searched);
  assert.equal(service.status().lastRunDate, undefined);
});

test('with rowsByIntake, WeCom intake customers only get rows from M1: the workbench updates existing rows and never creates them', async t => {
  const fresh = { ...fixtureLead(), id: 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa' };
  const known = { ...fixtureLead(), id: 'WECOM-bbbbbbbbbbbbbbbbbbbbbbbb' };
  const manual = { ...fixtureLead(), id: 'C-manual' };
  const { service, requests, rows } = makeFixture(t, { leads: [fresh, known, manual], existing: [known.id], rowsByIntake: true });
  await service.basics(() => false);
  await service.run();
  const created = requests.filter(row => row.path.includes('batch_create')).flatMap(row => row.payload.records.map(r => r.fields.客户编号));
  assert.equal(created.includes(fresh.id), false);
  assert.equal(created.includes(known.id), false);
  assert.ok(created.includes(manual.id));
  assert.equal(rows.has(fresh.id), false);
  assert.ok(requests.some(row => row.path.includes('batch_update') &&
    row.payload.records.some(record => record.record_id === 'rec_' + known.id)));
  assert.equal(rows.get(known.id).fields.负责销售, '甲');
});
