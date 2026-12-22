
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { connectionStatus } from '../sales-inbox/status.mjs';
import { aiTableOutputColumns, createAiTableFill } from '../sales-inbox/ai-table-fill.mjs';
import { createFeishuApi, createFeishuTransport } from '../sales-inbox/feishu-api.mjs';
import { createScheduler } from '../sales-inbox/core/scheduler.mjs';
import { resolveDailyTarget } from '../sales-inbox/core/feishu.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createFeishuTargets } from '../sales-inbox/core/feishu-targets.mjs';
import { reconcileSetupTables } from '../sales-inbox/core/setup-tables.mjs';
import { dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { fixture as mobileFixture } from './fixtures/b1-mobile.mjs';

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

function makeFixture(t, { leads = [fixtureLead()], existing = [], handle, deals = { latestConfirmed: () => null }, messages, readRecordings, analysis, hasModel = () => false,
  gradeView, rowsByIntake, followupUrls, settings, isManagedByIntakeMaster, deferred, logger = {}, folder = mkdtempSync(join(tmpdir(), 'ai-table-fill-')) } = {}) {
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const requests = [];
  const rows = new Map(existing.map(id => [id, { record_id: 'rec_' + id, fields: { 客户编号: [{ text: id }], 成交金额: 500, 第一次回复: '历史值' } }]));
  const app = { async authorized(path, options) {
    requests.push({ path, ...options });
    const response = await handle?.(path, options);
    if (response !== undefined) return response;
    if (path.includes('/fields?')) return { data: { items: aiTableOutputColumns.map(field_name => ({ field_name })), has_more: false } };
    if (matchesSearch(path)) {
      assert.equal(options.method, 'POST');
      if (rowsByIntake && options.payload.field_names.length > 1) {
        assert.equal(options.payload.field_names[0], '客户编号');
        assert.ok(options.payload.field_names.slice(1).every(name => ['客户', '跟进档案', '销售定的下一步'].includes(name)));
      } else assert.deepEqual(options.payload, { field_names: ['客户编号'] });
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
    deals, gradeView, rowsByIntake, followupUrls, isManagedByIntakeMaster, deferred, logger,
    settings: settings || (() => ({ base: 'mockBase', table: 'tblMock', at: '18:30' })) });
  return { service, requests, rows, folder, state: () => workbenchFor(folder).doc('ai-table-fill').get('state'),
    advance: minutes => { at += minutes * 60000; } };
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
  const report = await service.run({ reason: 'manual' });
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
  assert.equal((await service.run({ reason: 'manual' })).written, 2);
  assert.equal(requests.filter(row => row.path.includes('page_token=nextPage')).length, 1);
  assert.equal(rows.get('C-1').fields.成交金额, null);
  assert.equal(rows.get('C-1').fields.第一次回复, '历史值');
  assert.ok(requests.flatMap(request => request.payload?.records ?? []).every(row => !Object.hasOwn(row.fields, '第一次回复')));
  assert.equal(rows.get('C-1').fields.成交日期, null);
  assert.equal(Object.hasOwn(rows.get('C-2').fields, '成交金额'), false);
  assert.equal(Object.hasOwn(rows.get('C-2').fields, '成交日期'), false);
  await service.tick(() => false);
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
    await assert.rejects(service.run({ reason: 'manual' }), message);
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
  const run = service.run({ reason: 'manual' });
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
  await service.run({ reason: 'manual' });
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
  const full = service.run({ reason: 'manual' });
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
    if (path.endsWith('batch_update') && rejectWrite) throw Object.assign(new Error('mock write failure'), { definitelyNotSent: true });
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
    if (reject) throw Object.assign(new Error('mock write failed'), { definitelyNotSent: true });
    return { data: { records: [] } };
  } });
  await assert.rejects(failure.service.run({ reason: 'manual' }), /mock write failed/);
  reject = false;
  await assert.rejects(failure.service.run({ reason: 'manual' }), /批次未获完整确认/);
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
  await service.run({ reason: 'manual' });
  const update = requests.find(row => row.path.endsWith('/batch_update'));
  assert.equal(update.payload.records[0].fields.等级, '待评估');
});

test('a failed daily analysis waits 30 minutes before the scheduled tick tries again', async t => {
  let attempts = 0;
  const { service, requests, advance } = makeFixture(t, { hasModel: () => true,
    analysis: { latest() { attempts++; throw new Error('failed to read analysis'); } } });
  await assert.rejects(service.tick(() => false), /failed to read analysis/);
  advance(29);
  await service.tick(() => false);
  assert.equal(attempts, 1);
  advance(2);
  await assert.rejects(service.tick(() => false), /failed to read analysis/);
  assert.equal(attempts, 2);
  assert.equal(requests.length, 0);
  assert.equal(service.status().lastRunDate, undefined);
});

test('with rowsByIntake, unactivated WeCom customers only get rows from M1', async t => {
  const fresh = { ...fixtureLead(), id: 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa' };
  const known = { ...fixtureLead(), id: 'WECOM-bbbbbbbbbbbbbbbbbbbbbbbb' };
  const manual = { ...fixtureLead(), id: 'C-manual' };
  const { service, requests, rows } = makeFixture(t, { leads: [fresh, known, manual], existing: [known.id], rowsByIntake: true });
  Object.assign(rows.get(known.id).fields,{负责销售:'人工指定',从哪来:'首次进线',渠道活码:'原始渠道'});
  await service.basics(() => false);
  await service.run({ reason: 'manual' });
  const created = requests.filter(row => row.path.includes('batch_create')).flatMap(row => row.payload.records.map(r => r.fields.客户编号));
  assert.equal(created.includes(fresh.id), false);
  assert.equal(created.includes(known.id), false);
  assert.ok(created.includes(manual.id));
  assert.equal(rows.has(fresh.id), false);
  assert.ok(requests.some(row => row.path.includes('batch_update') &&
    row.payload.records.some(record => record.record_id === 'rec_' + known.id)));
  assert.equal(rows.get(known.id).fields.负责销售, '人工指定');
  assert.equal(rows.get(known.id).fields.从哪来, '首次进线');
  assert.equal(rows.get(known.id).fields.渠道活码, '原始渠道');
});

const fixedChat = () => [{ direction: 'incoming', text: '课程多少钱？', at: '2026-11-27T01:00:00Z' }];
const customers = count => Array.from({ length: count }, (_, index) => ({ ...fixtureLead(), id: 'C-' + index }));
const updatesOf = fixture => fixture.requests.filter(request => request.path.endsWith('/batch_update'));

test('总表时间跳过截图估时，保留消息内容和条数，来源清空后增量更新写 null', async t => {
  const lead = { ...fixtureLead(), nextAt: '2026-12-01', enteredAt: '2026-11-20T02:00:00Z' };
  const messages = [
    { direction: 'incoming', text: '确认需求', at: '2026-11-24T10:00:00Z' },
    { direction: 'outgoing', text: '介绍方案', at: '2026-11-25T10:00:00Z' },
    { direction: 'incoming', text: '截图里的回复', at: '2026-11-27T09:00:00Z', timeEstimated: true },
    { direction: 'outgoing', text: '截图里的回答', at: '2026-11-27T10:00:00Z', timeEstimated: true },
  ];
  const f = makeFixture(t, { leads: [lead], existing: [lead.id], messages: () => messages });
  await f.service.sync();
  const first = f.rows.get(lead.id).fields;
  assert.deepEqual([first.客户最后回复, first.几天没回, first.我们最后发消息, first.下次跟进日期],
    [Date.parse(messages[0].at), 3, Date.parse(messages[1].at), Date.parse(lead.nextAt)]);
  assert.deepEqual([first.聊天条数, first.客户说了几句, first.客户最近说的话], [4, 2, '截图里的回复']);
  messages.splice(0, 2);
  lead.nextAt = '';
  lead.enteredAt = null;
  assert.equal((await f.service.sync()).written, 1);
  const fields = updatesOf(f).at(-1).payload.records[0].fields;
  for (const name of ['下次跟进日期', '客户最后回复', '几天没回', '我们最后发消息', '加好友时间']) assert.equal(fields[name], null, name);
  assert.equal(fields.热度, '温', '时间字段清空不改变原有热度判定');
  assert.equal((await f.service.sync()).written, 0);
});

test('F11 总表识别手机速记单独写入的跟进日，CRM 清空后不回填旧日期', async t => {
  const mobile = mobileFixture(t);
  const { version } = mobile.customer('lead', mobile.seller, { nextAt: '2026-12-20' });
  await mobile.http('customers/lead/quick-note', { body: { version, text: '约好回电', nextFollowAt: '2026-12-14' } });
  const lead = mobile.storage.getCustomer('lead').body;
  const f = makeFixture(t, { leads: [lead], existing: [lead.id] });
  await f.service.sync();
  assert.equal(f.rows.get(lead.id).fields.下次跟进日期, Date.parse('2026-12-14'));
  lead.crmV2.nextFollowAt = null;
  await f.service.sync();
  assert.equal(f.rows.get(lead.id).fields.下次跟进日期, null);
});

test('手动刷新无消息的旧行清空日期，读取失败保留已知时间，新建行省略空字段', async t => {
  const leads = customers(3);
  leads[0].nextAt = null;
  const f = makeFixture(t, { leads, existing: ['C-0', 'C-1'], messages: lead => {
    if (lead.id === 'C-1') throw Error('聊天不可读');
    return lead.id === 'C-2' ? [{ ...fixedChat()[0], timeEstimated: true }] : [];
  } });
  const names = ['下次跟进日期', '客户最后回复', '几天没回', '我们最后发消息'];
  for (const row of f.rows.values()) for (const name of names) row.fields[name] = 123;
  await f.service.run({ reason: 'manual' });
  for (const name of names) {
    assert.equal(f.rows.get('C-0').fields[name], null, name);
    assert.equal(Object.hasOwn(f.rows.get('C-2').fields, name), false, name);
  }
  assert.equal(f.rows.get('C-1').fields.客户最后回复, 123);
});

test('sync persists only confirmed hashes, skips unchanged rows across restart and notices changed fields and dates', async t => {
  const leads = customers(2), logs = [];
  const options = { leads, existing: leads.map(lead => lead.id), messages: fixedChat,
    hasModel: () => assert.fail('sync checked the model'), logger: { info: (...args) => logs.push(args) } };
  const first = makeFixture(t, options);
  assert.equal((await first.service.sync()).written, 2);
  assert.deepEqual(Object.keys(first.state().fingerprints).sort(), options.existing);
  assert.ok(Object.values(first.state().fingerprints).every(hash => /^[a-f0-9]{32}$/.test(hash)));
  assert.ok(updatesOf(first)[0].payload.records.every(record => !Object.hasOwn(record.fields, 'AI更新时间')));
  first.advance(2);
  assert.equal((await first.service.sync()).written, 0);
  assert.equal(logs.length, 1);
  const restarted = makeFixture(t, { ...options, folder: first.folder });
  assert.equal((await restarted.service.sync()).written, 0);
  Object.assign(leads[1], { grade: 'A', nextAt: '2026-12-01T01:00:00Z' });
  const changed = await restarted.service.sync();
  assert.equal(changed.written, 1);
  assert.deepEqual(changed, restarted.service.status().incremental);
  assert.deepEqual(updatesOf(restarted)[0].payload.records.map(r => [r.record_id, r.fields.等级, r.fields.下次跟进日期]),
    [['rec_C-1', 'A', Date.parse(leads[1].nextAt)]]);
  restarted.advance(24 * 60);
  assert.equal((await restarted.service.sync()).written, 2);
  assert.equal(restarted.rows.get('C-0').fields.几天没回, 1);
});

test('M1 missing rows share a negative index cache with basics, and newly seen IDs trigger one refresh', async t => {
  const id = 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa', leads = [{ ...fixtureLead(), id }];
  const f = makeFixture(t, { leads, rowsByIntake: true, messages: fixedChat });
  assert.equal((await f.service.sync()).written, 0);
  await f.service.basics();
  f.advance(2);
  assert.equal((await f.service.sync()).lastError, null);
  assert.equal(f.requests.length, 1);
  leads.push({ ...fixtureLead(), id: 'WECOM-bbbbbbbbbbbbbbbbbbbbbbbb' });
  await f.service.sync();
  assert.equal(f.requests.filter(r => matchesSearch(r.path)).length, 2);
  f.rows.set(id, { record_id: 'rec_new', fields: { 客户编号: id } });
  f.advance(11);
  assert.equal((await f.service.sync()).written, 1);
  assert.equal(f.requests.filter(r => matchesSearch(r.path) && r.payload.field_names.length === 1).length, 3);
  assert.equal(f.requests.filter(r => matchesSearch(r.path) && r.payload.field_names.length > 1).length, 1);
  assert.ok(f.requests.every(r => !r.path.endsWith('/batch_create')));
});

test('unconfirmed batch keeps the first 100 hashes and requires targeted manual reconciliation', async t => {
  const leads = customers(105), warnings = [];
  let reject = true;
  const f = makeFixture(t, { leads, existing: leads.map(lead => lead.id), messages: fixedChat,
    logger: { warn: (...args) => warnings.push(args) },
    handle(path, options) {
      if (reject && path.endsWith('/batch_update') && options.payload.records.length === 5) return { data: { records: [] } };
    } });
  const first = await f.service.sync();
  assert.equal(first.written, 100);
  assert.equal(first.pending, 5);
  assert.match(first.lastError, /未获完整确认/);
  assert.equal(Object.keys(f.state().fingerprints).length, 100);
  assert.match((await f.service.sync()).lastError, /未获完整确认/);
  f.advance(12);
  reject = false;
  const held = await f.service.sync();
  assert.deepEqual([held.written, held.pending], [0, 5]);
  assert.deepEqual(updatesOf(f).map(r => r.payload.records.length), [100, 5]);
  const recovered = await f.service.run({ reason: 'manual', onlyIds: leads.slice(100).map(lead => lead.id) });
  assert.equal(recovered.written, 5);
  assert.deepEqual(updatesOf(f).map(r => r.payload.records.length), [100, 5, 5]);
  assert.equal(Object.keys(f.state().fingerprints).length, 105);
  assert.equal(warnings.length, 3);
});

test('changing base or table starts an independent set of fingerprints', async t => {
  const leads = customers(2);
  let config = { base: 'first', table: 'table1', at: '18:30' };
  const f = makeFixture(t, { leads, existing: leads.map(lead => lead.id), settings: () => config, messages: fixedChat });
  await f.service.sync();
  const oldTarget = f.state().fingerprintTarget;
  leads.pop();
  config = { ...config, table: 'table2' };
  assert.equal(f.service.status().incremental.lastRunAt, null);
  assert.equal((await f.service.sync()).written, 1);
  assert.notEqual(f.state().fingerprintTarget, oldTarget);
  assert.deepEqual(Object.keys(f.state().fingerprints), ['C-0']);
  config = { ...config, base: 'second' };
  assert.equal((await f.service.sync()).written, 1);
  assert.match(updatesOf(f).at(-1).path, /second\/tables\/table2/);
  config = { ...config, at: '19:15' };
  assert.equal((await f.service.sync()).written, 0);
});

test('scheduled analysis selects stale, missing and incomplete cards, excludes sync while running, and only manual IDs write immediately', async t => {
  const leads = customers(4), entered = deferred(), resume = deferred(), analyzed = [];
  const result = { signature: 'ok', at: fixedChat()[0].at, portrait: { card: { outcome: '继续沟通' } } };
  const results = new Map([['C-0', result], ['C-1', { ...result, signature: 'old' }], ['C-2', { ...result, portrait: {} }]]);
  const f = makeFixture(t, { leads, messages: fixedChat, existing: leads.map(lead => lead.id), hasModel: () => true,
    analysis: { latest: lead => results.get(lead.id), signature: () => 'ok', async analyze(lead, _, options) {
      analyzed.push([lead.id, options.force]);
      entered.resolve();
      await resume.promise;
      if (lead.id === 'C-3') throw new Error('mock analysis failed');
      results.set(lead.id, result);
      return result;
    } } });
  const scheduled = f.service.tick(() => false);
  await entered.promise;
  await f.service.sync();
  assert.equal(f.service.status().incremental.lastRunAt, null);
  resume.resolve();
  await scheduled;
  assert.deepEqual(analyzed, [['C-1', false], ['C-2', true], ['C-3', true]]);
  const { last } = f.service.status();
  assert.deepEqual([last.mode, last.analyzed, last.failed.length, last.written], ['analysis-only', 2, 1, 0]);
  assert.equal(f.requests.length, 0);
  const manual = await f.service.run({ reason: 'manual', onlyIds: ['C-1'] });
  assert.equal(manual.written, 1);
  assert.deepEqual(Object.keys(f.state().fingerprints), ['C-1']);
  assert.equal(f.rows.get('C-1').fields.AI更新时间, Date.parse(result.at));
  assert.equal((await f.service.sync()).written, 3);
  assert.equal((await f.service.sync()).written, 0);
});

test('a scheduled run with no model records completion without reading chats or contacting Feishu', async t => {
  const f = makeFixture(t, { messages: () => assert.fail('unexpected chat read') });
  await f.service.tick(() => false);
  assert.equal(f.service.status().lastRunDate, '2026-11-27');
  assert.deepEqual([f.service.status().last.mode, f.service.status().last.analyzed], ['analysis-only', 0]);
  assert.equal(f.requests.length, 0);
});

test('sync excludes deferred customers but updates existing M1 rows', async t => {
  const leads = customers(3), scanned = [];
  const f = makeFixture(t, { leads, existing: leads.map(lead => lead.id), deferred: lead => lead.id === 'C-1',
    isManagedByIntakeMaster: lead => lead.id === 'C-2', messages: lead => { scanned.push(lead.id); return fixedChat(); } });
  const report = await f.service.sync();
  assert.deepEqual([scanned, report.scanned, report.written], [['C-0', 'C-2'], 2, 2]);
});

test('400 customers yield at least every 20 reads and drain the 300-row write budget over two rounds', async t => {
  const leads = customers(400), slices = [];
  let reads = 0, handle, started;
  const sample = () => {
    if (reads) slices.push({ reads, ms: performance.now() - started });
    reads = 0;
    handle = setImmediate(sample);
  };
  const f = makeFixture(t, { leads, existing: leads.map(lead => lead.id), messages() {
    if (!reads++) started = performance.now();
    return fixedChat();
  } });
  handle = setImmediate(sample);
  let first;
  try { first = await f.service.sync(); } finally { clearImmediate(handle); }
  assert.equal(slices.reduce((sum, s) => sum + s.reads, 0), 400);
  assert.ok(slices.length >= 400 / 20);
  assert.ok(slices.every(s => s.reads <= 20));
  t.diagnostic(`400 mock customers: ${slices.length} read slices, max ${Math.max(...slices.map(s => s.ms)).toFixed(2)} ms`);
  assert.deepEqual([first.scanned, first.written, first.pending], [400, 300, 100]);
  const second = await f.service.sync();
  assert.deepEqual([second.scanned, second.written, second.pending], [400, 100, 0]);
  assert.deepEqual(updatesOf(f).map(r => r.payload.records.length), [100, 100, 100, 100]);
});

test('M1 keeps new leads, activated older contacts get one row and protected updates', async t => {
  const old = '2026-11-01T00:00:00Z', recent = '2026-11-27T10:29:00Z';
  const leads = [old, old, recent, old, recent].map((enteredAt, index) =>
    ({ ...fixtureLead(), id: 'WECOM-' + String(index).repeat(24), enteredAt, wecom: { addedAt: index === 3 ? recent : enteredAt } }));
  const docs = new Map([0, 2, 3].map(i => [leads[i].id, 'https://example.org/doc']));
  const { service, requests, rows } = makeFixture(t, { leads, rowsByIntake: true, isManagedByIntakeMaster: () => true,
    followupUrls: () => docs, handle: path => path.includes('/fields') ? { data: { has_more: false,
      items: ['客户编号', '客户', '负责销售', '跟进档案', '等级'].map(field_name => ({ field_name })) } } : undefined });
  await service.basics();
  await service.basics();
  assert.equal((await service.sync()).written, 1);
  await service.run({ reason: 'manual' });
  assert.deepEqual([...rows.keys()], [leads[0].id]);
  assert.equal(requests.filter(r => r.path.endsWith('batch_create')).length, 1);
  const updates = requests.filter(r => r.path.endsWith('batch_update'));
  assert.equal(updates.length, 2);
  for (const { payload } of updates) {
    const fields = payload.records[0].fields;
    assert.equal(rows.get(leads[0].id).fields.跟进档案.link,docs.get(leads[0].id));
    assert.ok(!Object.hasOwn(fields,'跟进档案'),'已填链接不重复写入');
    for (const key of ['负责销售', '接待企微账号', '客户编号', '加好友时间', '聊天条数']) assert.ok(!(key in fields));
  }
});

test('run 首次为已激活企微老客建行时补齐受保护字段和档案', async t => {
  const addedAt = '2026-11-01T00:00:00Z';
  const leads = ['a', 'b'].map((key, i) => ({ ...fixtureLead(), id: 'WECOM-' + key.repeat(24),
    source: '线下活动', wecom: { addedAt }, enteredAt: i ? '2026-11-02T00:00:00Z' : undefined }));
  const docs = new Map(leads.map(lead => [lead.id, 'https://example.test/' + lead.id]));
  const f = makeFixture(t, { leads, rowsByIntake: true, followupUrls: () => docs,
    messages: lead => lead.id === leads[0].id ? [] : [{ direction: 'incoming', text: '有线下课吗？' }] });
  await f.service.run({ reason: 'manual' });
  const records = f.requests.find(r => r.path.endsWith('batch_create')).payload.records;
  assert.equal(records.length, 2);
  for (const lead of leads) {
    const { fields } = records.find(r => r.fields.客户编号 === lead.id);
    assert.equal(fields.加好友时间, Date.parse(lead.enteredAt || addedAt));
    assert.equal(fields.从哪来, lead.source);
    assert.equal(fields.负责销售, lead.owner.name);
    assert.deepEqual(fields.跟进档案, { link: docs.get(lead.id), text: '打开跟进档案' });
  }
});

test('activation rechecks missing rows after cached misses and binding changes', async t => {
  const id = 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa', docs = new Map();
  const lead = { ...fixtureLead(), id, enteredAt: '2026-11-27T10:21:00Z', source: '转介绍' };
  const f = makeFixture(t, { leads: [lead], rowsByIntake: true, followupUrls: () => docs, messages: () => [] });
  await f.service.basics();
  docs.set(id, 'https://example.test/dossier');
  await f.service.basics();
  assert.equal(f.rows.size, 0);
  f.advance(1);
  f.rows.set(id, { record_id: 'm1', fields: { 客户编号: id } });
  await f.service.basics();
  assert.ok(!f.requests.some(r => r.path.endsWith('batch_create')));
  f.rows.clear();
  await f.service.run({ reason: 'manual' });
  const { fields } = f.rows.get(id);
  assert.equal(fields.加好友时间, Date.parse(lead.enteredAt));
  assert.equal(fields.从哪来, lead.source);
  assert.equal(fields.负责销售, lead.owner.name);
  assert.deepEqual(fields.跟进档案, { link: docs.get(id), text: '打开跟进档案' });
});

test('当前总表只补空白客户名和档案地址，保留人工名称、链接和已排计划',async t=>{
  const leads=['a','b'].map(c=>({...fixtureLead(),id:'WECOM-'+c.repeat(24)}));
  const docs=new Map(leads.map((l,i)=>[l.id,'https://fixture.feishu.cn/wiki/original'+i]));
  const f=makeFixture(t,{leads,rowsByIntake:true,existing:leads.map(l=>l.id),followupUrls:()=>docs,
    handle(path,options){
      if(path.includes('/fields?'))return {data:{has_more:false,items:['客户编号','客户','跟进档案','销售定的下一步','等级'].map(field_name=>({field_name}))}};
      if(matchesSearch(path))return {data:{has_more:false,items:[...f.rows.values()].map(r=>({record_id:r.record_id,
        fields:Object.fromEntries(options.payload.field_names.map(k=>[k,r.fields[k]]))}))}};
    }});
  const manual={客户:'人工客户名',跟进档案:{link:'https://fixture.feishu.cn/wiki/human'},销售定的下一步:'人工回访计划'};
  Object.assign(f.rows.get(leads[0].id).fields,manual);
  await f.service.sync(()=>false);
  const first=f.rows.get(leads[0].id).fields,second=f.rows.get(leads[1].id).fields;
  for(const [k,v] of Object.entries(manual))assert.deepEqual(first[k],v);
  assert.equal(second.客户,'客户');
  assert.equal(second.跟进档案.link,docs.get(leads[1].id));
  assert.equal(f.rows.size,2);
  assert.ok(!f.requests.some(r=>r.path.endsWith('batch_create')));
});
