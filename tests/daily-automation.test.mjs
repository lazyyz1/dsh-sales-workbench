import { eligibleForDailyReport } from '../sales-inbox/sales-role.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAppointmentReviews } from '../sales-inbox/appointment-review.mjs';
import { createCommunicationReviews } from '../sales-inbox/communication-review.mjs';
import { createDailyUpload, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { createDiagnosisReviews } from '../sales-inbox/diagnosis-review.mjs';
import { createDossierQueue } from '../sales-inbox/modules/dossier-queue.mjs';
import { businessDate, createSalesDaily, dailySettings, makeDailyReport } from '../sales-inbox/sales-daily.mjs';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { createReportServices } from '../sales-inbox/core/reports.mjs';

const date = '2026-11-23';
const time = clock => date + 'T' + clock + ':00+08:00';
const sales = { id: 'sales', name: '销售甲' };
const other = { id: 'other', name: '销售乙' };
const outgoing = (kind, at = time('09:00')) => ({ direction: 'outgoing', kind, text: '合成消息', at });
const follow = (channel, fields = {}) => ({ type: 'follow', employeeId: sales.id, actor: sales.name, channel, at: time('10:00'), ...fields });

test('daily follow-up unions outgoing chat and manual records while keeping source and phone counts', () => {
  const leads = [
    { id: 'both', events: [follow('电话'), follow('电话')], messages: [outgoing('text'), outgoing('link')] },
    { id: 'placeholder', messages: [outgoing('placeholder')] },
    { id: 'manual', events: [follow('其他')] },
    { id: 'incoming', messages: [{ ...outgoing('text'), direction: 'incoming' }],
      events: [follow('电话', { revokedAt: time('10:30') }), follow('电话', { actor: '企微归档' })] },
    { id: 'next-day', messages: [outgoing('link', '2026-11-23T16:00:00.000Z')] },
  ].map(lead => ({ ...lead, owner: sales }));
  const report = makeDailyReport(leads, [sales], time('20:30'), lead => lead.messages);
  const [row] = report.rows;
  assert.deepEqual([row.followed, row.chatFollowed, row.manualFollowed, row.followEvents, row.phoneCustomers], [3, 2, 2, 3, 1]);
  assert.deepEqual(report.total, { followed: 3, chatFollowed: 2, manualFollowed: 2, followEvents: 3,
    phoneCalls: 2, recordingsImported: 0, pending: 0 });
  assert.equal(row.automaticallyCounted, 2);
});

test('daily chat gives each actual sender credit across a handoff and deduplicates the team total', () => {
  const lead = { id: 'handoff', owner: other, events: [{ type: 'handoff', fromOwner: sales, at: time('10:00') }],
    profile: { chats: [
      { from: '我', at: time('09:00'), text: '转交前' }, { from: '我', at: time('11:00'), text: '转交后' },
      { ...outgoing('text', time('12:00')), senderOwnerId: 'unrelated' },
    ] } };
  const result = makeDailyReport([lead], [sales, other], time('20:30'));
  assert.deepEqual(result.rows.map(row => row.chatFollowed), [1, 1]);
  assert.equal(result.total.followed, 1);
});

function fixture(t, includeLead = () => true, readProfile, dailyOptions = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-daily-automation-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const corpId = 'wwFixture';
  const idle = { id: 'idle', name: '空闲销售' };
  const make = (person, id, limit = 4) => ({ id, name: '测试客户' + id, owner: person,
    wecom: { backfill: true, corpId, memberId: person.id }, messages: [
      { id: 'proposal', at: time('08:00'), from: '我', text: '约明天下午3点电话可以吗？' },
      { id: 'accepted', at: time('08:01'), from: '客户', text: '好，先谈具体实施方案。' },
      { id: 'finished', at: time('08:02'), from: '我', text: '诊断已完成，发现流程的卡点是审批。' },
    ].slice(0, limit) });
  const a = make(sales, 'one');
  const b = make(other, 'two', 1);
  const leads = [a, b];
  const people = [sales, other, idle];
  const readMessages = lead => lead.messages;
  const store = createDossierQueue(folder);
  const opts = { readMessages, dateFor: businessDate };
  let now = Date.parse(time('20:29'));
  let communicationStatus = 'insufficient';
  let modelCalls = 0;
  const config = { corpId, secret: 'fixture-secret', notify: { enabled: true, channel: 'wecom', agentId: 101, managerUserIds: ['boss'] },
    daily: {} };
  const reviews = {
    communicationReviews: createCommunicationReviews({ ...opts, file: join(folder, 'communication-reviews.json'),
      async generate() { modelCalls++; return { result: { status: communicationStatus, evidence: ['M2'], reason: '请核实是否有业务沟通' } }; } }),
    appointmentReviews: createAppointmentReviews({ ...opts, file: join(folder, 'appointment-reviews.json'),
      async generate() { modelCalls++; return { result: { status: 'ready', acceptedRef: 'M2', timeRefs: ['M1'],
        scheduledAt: '2026-11-24T15:00', evidence: ['M1', 'M2'], reason: '同意具体时间' } }; } }),
    diagnosisReviews: createDiagnosisReviews({ ...opts, file: join(folder, 'diagnosis-reviews.json'),
      async generate() { modelCalls++; return { result: { status: 'completed', completedRef: 'M3', findingRef: 'M3',
        completedOn: date, evidence: ['M3'], reason: '有完成与卡点证据' } }; } }),
  };
  const required = dailyUploadFields;
  const remote = new Map();
  const writes = [];
  const sent = [];
  const uploadErrors = [];
  let interceptLookup;
  let loseWriteResponse = false;
  const create = () => {
    const dailyUpload = createDailyUpload({ file: join(folder, 'personnel-feishu-sync.json'), url: 'https://fixture.test/base',
      table: 'fixture-only', dateFor: businessDate,
      async callFeishu(action, args, table) {
        assert.equal(table, 'fixture-only');
        if (action === '+field-list') return { fields: Object.entries(required).map(([name, type]) => ({ name, type })) };
        if (action === '+record-list') {
          interceptLookup?.();
          const key = JSON.parse(args[args.indexOf('--filter-json') + 1]).conditions[0][2];
          const found = remote.get(key);
          const fields = Object.keys(required);
          return { fields, record_id_list: found ? [found.id] : [], data: found ? [fields.map(name => found.fields[name])] : [] };
        }
        assert.equal(action, '+record-upsert');
        const fields = JSON.parse(args[args.indexOf('--json') + 1]);
        assert.deepEqual(Object.keys(fields).sort(), Object.keys(required).sort());
        const key = fields.同步键;
        assert.equal(args.includes('--record-id'), remote.has(key));
        const id = remote.get(key)?.id || 'rec' + String(remote.size + 1);
        remote.set(key, { id, fields });
        writes.push(fields);
        if (loseWriteResponse) {
          loseWriteResponse = false;
          throw new Error('fixture lost the write response');
        }
        return {};
      },
    });
    return createSalesDaily({ ...reviews, loadLeads: () => leads, peopleFor: () => people, readMessages, dailyUpload, includeLead,
      readDailyConfig: () => config.daily, readProfile, now: () => now, commitReviewChanges: store.commitCustomerAnalysis,
      reportUploadError: error => uploadErrors.push(error), ...dailyOptions });
  };
  const use = create();
  const notify = () => createNotifications({ folder, readConfig: () => config, loadLeads: () => leads, peopleFor: () => people,
    now: () => now, dailyReviewRows: use.reviewRows, overdueDailyRows: use.overdueRows,
    async fetchImpl(url, options) {
      if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fake' });
      assert.equal(url.pathname, '/cgi-bin/message/send');
      sent.push(JSON.parse(options.body));
      return Response.json({ errcode: 0 });
    } });
  const call = (actor, body, day = date, handle = use) => handle(new Request('https://fixture.test/daily?view=personnel-preview&date=' + day,
    body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}), actor);
  return { a, b, leads, use, create, notify, call, config, remote, writes, sent, uploadErrors, reviews,
    loseWriteResponse: () => { loseWriteResponse = true; },
    modelCalls: () => modelCalls, setCommunicationStatus: status => { communicationStatus = status; },
    clock: value => { now = Date.parse(value); }, intercept: fn => { interceptLookup = fn; } };
}

test('confirm and upload validates every decision, commits the batch, and reuses the existing Feishu row', async t => {
  const env = fixture(t);
  for (const review of Object.values(env.reviews)) await review.suggest(env.a, date);
  const actor = sales.id;
  const view = async () => (await env.call(actor)).json();
  const pending = await view();
  assert.equal(pending.pendingReviews.length, 3);
  const request = { action: 'daily-confirm-upload', date, version: pending.batchVersion };
  assert.equal((await env.call('manager', request)).status, 403);
  assert.equal((await env.call(actor, { ...request, version: 'wrong' })).status, 409);
  assert.equal((await env.call(actor, { ...request, decisions: [{ kind: 'communication', id: env.b.id, decision: 'none' }] })).status, 400);
  assert.equal((await view()).pendingReviews.length, 3);
  assert.equal(env.writes.length, 0);
  const submit = await env.call(actor, { ...request, decisions: [{ kind: 'communication', id: env.a.id, decision: 'none' }] });
  assert.equal(submit.status, 200, await submit.text());
  const after = await view();
  assert.equal(after.pendingReviews.length, 0);
  assert.equal(after.activity[0].dailyStatus, '已上传');
  assert.deepEqual([after.reviews[0].sourceLabel, after.appointments[0].sourceLabel, after.diagnoses[0].sourceLabel],
    ['人工确认', '人工确认', '人工确认']);
  assert.deepEqual(env.writes.map(row => [row.有效沟通, row.约了时间, row.完成诊断, row.数据状态]), [[0, 1, 1, '已确认']]);
  assert.equal((await env.call(actor, request)).status, 409);
  assert.equal((await env.call(actor, { ...request, version: after.batchVersion })).status, 200);
  assert.equal(env.writes.length, 1);
  assert.equal(env.modelCalls(), 3);
  const client = readFileSync(new URL('../sales-inbox/client.js', import.meta.url), 'utf8');
  for (const label of ['上传日报到飞书', '日报状态', 'AI 识别', '项，可修改']) assert.ok(client.includes(label));
});

test('a stale batch cannot overwrite an intervening manual confirmation or upload', async t => {
  const env = fixture(t);
  env.setCommunicationStatus('effective');
  await env.reviews.communicationReviews.suggest(env.a, date);
  const preview = await (await env.call(sales.id)).json();
  env.reviews.communicationReviews.confirm(env.a, date, sales.id, { decision: 'none', version: preview.reviews[0].version });
  const response = await env.call(sales.id, { action: 'daily-confirm-upload', date, version: preview.batchVersion });
  assert.equal(response.status, 409);
  assert.equal(env.writes.length, 0);
  assert.equal((await (await env.call(sales.id)).json()).reviews[0].confirmation.decision, 'none');
  assert.equal(env.modelCalls(), 1);
});

test('batch confirmation re-reads only the included leads inside the transaction', async t => {
  const env = fixture(t, lead => !lead.excluded);
  env.setCommunicationStatus('effective');
  const excluded = { ...env.a, id: 'excluded', excluded: true };
  env.leads.push(excluded);
  for (const lead of [env.a, excluded]) {
    for (const review of Object.values(env.reviews)) await review.suggest(lead, date);
  }
  const preview = await (await env.call(sales.id)).json();
  assert.deepEqual(new Set(preview.pendingReviews.map(row => row.id)), new Set([env.a.id]));
  const response = await env.call(sales.id, { action: 'daily-confirm-upload', date, version: preview.batchVersion });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(env.writes.length, 1);
  for (const review of Object.values(env.reviews)) assert.equal(review.load()[date + '|' + excluded.id].businessEvents, undefined);
});

test('旧客户端批量上传在证据变化后仍保留已有的人工否决', async t => {
  const env = fixture(t);
  env.setCommunicationStatus('effective');
  await env.reviews.communicationReviews.suggest(env.a, date);
  const view = async () => (await env.call(sales.id)).json();
  let record = (await view()).reviews[0];
  const denied = await env.call(sales.id, { action: 'communication-confirm', date, id: env.a.id,
    decision: 'none', version: record.version });
  assert.equal(denied.status, 200);
  env.a.messages[1].text += ' 请介绍收费方式。';
  await env.reviews.communicationReviews.suggest(env.a, date);
  const updated = await view();
  assert.equal(updated.reviews[0].stale, true);
  assert.equal(updated.reviews[0].suggestion.status, 'effective');
  assert.ok(!updated.pendingReviews.some(item => item.kind === 'communication'));
  const response = await env.call(sales.id, { action: 'daily-confirm-upload', date, version: updated.batchVersion });
  assert.equal(response.status, 200, await response.clone().text());
  record = (await view()).reviews[0];
  assert.equal(record.confirmation.decision, 'none');
  assert.equal(record.factHistory.length, 1);
  assert.equal(env.writes[0].有效沟通, 0);
});

function clearFirstCustomer(env) {
  makeManual(env, 'communicationReviews', { decision: 'none' });
  makeManual(env, 'appointmentReviews', { decision: 'none' });
  makeManual(env, 'diagnosisReviews', { decision: 'none' });
}

function makeManual(env, service, fields) {
  env.reviews[service].confirm(env.a, date, sales.id, { ...fields, manual: true, occurredAt: time('08:03'), reason: '已核对实际结果' });
}

test('纯企微人员的 AI 正项自动上传并播报，人工否决后在补传窗口之外重传同一行', async t => {
  const profile = { timezone: 'Asia/Shanghai', revision: 1, automation: { autoUploadDaily: true },
    daily: { catchupDays: 1, cutoff: '19:00', uploadAt: '10:00' } };
  const notices = [];
  const corrections = new Map();
  const env = fixture(t, undefined, () => profile, { collectionFor: () => undefined, corrections,
    notifyDaily: (_, day, receipt) => notices.push([day, receipt.confirmedFields]) });
  env.leads.pop();
  env.setCommunicationStatus('effective');
  for (const review of Object.values(env.reviews)) await review.suggest(env.a, date);
  const dayFields = fields => [fields.有效沟通, fields.约了时间, fields.完成诊断, fields.数据状态];
  await env.use.tick();
  const initial = await (await env.call(sales.id)).json();
  assert.equal(initial.activity[0].aiRecognized, 3);
  assert.deepEqual(env.writes.map(dayFields), [[1, 1, 1, 'AI 识别 3 项，可修改']]);
  assert.deepEqual(notices.map(([, fields]) => dayFields(fields)), env.writes.map(dayFields));
  assert.equal((await env.call(sales.id, { action: 'daily-upload', date })).status, 200);

  env.clock('2026-12-02T12:00:00+08:00');
  const update = await env.call(sales.id, { action: 'communication-confirm', id: env.a.id, date,
    decision: 'none', version: initial.reviews[0].version });
  assert.equal(update.status, 200, await update.clone().text());
  assert.equal((await (await env.call(sales.id)).json()).activity[0].syncState, 'updated');
  const reopened = env.create();
  await reopened.tick();
  await reopened.tick();
  assert.deepEqual(env.writes.map(dayFields), [[1, 1, 1, 'AI 识别 3 项，可修改'], [0, 1, 1, 'AI 识别 2 项，可修改']]);
  assert.equal(notices.at(-1)[1].有效沟通, 0);
  assert.equal(env.remote.size, 1);
  assert.equal(corrections.size, 0);
});

test('无设备、无首次整理的在职销售在日报截点正常上传且不重复', async t => {
  const profile = { timezone: 'Asia/Shanghai', revision: 1, automation: { autoUploadDaily: true },
    daily: { catchupDays: 2, cutoff: '19:00', uploadAt: '11:15' } };
  const member = { id: sales.id, status: 'active' };
  assert.equal(eligibleForDailyReport('unclaimed-member', member), false);
  for (const status of ['unclaimed', 'disabled', 'dismissed', 'placeholder']) {
    assert.equal(eligibleForDailyReport(sales.id, { status }), false);
  }
  assert.equal(eligibleForDailyReport(sales.id, { ...member, sales_removed: 1 }), false);
  const env = fixture(t, undefined, () => profile, { dailyAllowed: id => eligibleForDailyReport(id, member) });
  env.leads.pop();
  env.clock(time('18:59'));
  await env.use.tick();
  assert.equal(env.writes.length, 0);
  env.clock(time('19:00'));
  await env.use.tick();
  await env.use.tick();
  assert.deepEqual(env.writes.map(row => row.同步键), [date + '|' + sales.id]);
});

test('到上传时间自动提交有业务的日报，原待核对事项不阻塞，已上传人员不进入逾期汇总', async t => {
  const env = fixture(t);
  assert.deepEqual(dailySettings({ reviewAt: '99:00' }), { autoAdopt: true, reviewAt: '20:30', autoUpload: false, autoUploadAt: '10:00' });
  clearFirstCustomer(env);
  const today = '2026-11-24';
  env.clock(today + 'T10:00:00+08:00');
  await env.use.tick();
  assert.equal(env.writes.length, 0);
  env.config.daily.autoUpload = true;
  env.clock(today + 'T09:59:59+08:00');
  await env.use.tick();
  assert.equal(env.writes.length, 0);
  env.clock(today + 'T10:00:00+08:00');
  await Promise.all([env.use.tick(), env.use.tick()]);
  await env.create().tick();
  assert.deepEqual(env.writes.map(row => row.同步键), [date + '|' + sales.id, date + '|' + other.id]);
  const results = await (await env.call('manager')).json();
  assert.deepEqual(results.activity.map(row => [row.id, row.dailyStatus]),
    [[sales.id, '已上传'], [other.id, '已上传'], ['idle', '今天没业务']]);
  const current = await (await env.call('manager', null, today)).json();
  assert.deepEqual(current.overdueDaily, []);
  const employee = await (await env.call(sales.id, null, today)).json();
  assert.deepEqual(employee.overdueDaily, []);
  assert.equal(env.modelCalls(), 0);
});

test('automatic upload rechecks evidence immediately before writing after a remote lookup', async t => {
  const env = fixture(t);
  clearFirstCustomer(env);
  env.config.daily.autoUpload = true;
  env.clock('2026-11-24T10:00:00+08:00');
  env.intercept(() => {
    env.intercept(undefined);
    env.leads.push({ ...env.a, id: 'just-arrived', messages: [{ id: 'arrival', at: time('08:00'), from: '客户', text: '我有具体需求' }] });
  });
  await env.use.tick();
  assert.deepEqual(env.writes.map(row => row.销售), [other.name]);
  assert.equal(env.uploadErrors.length, 1);
  assert.match(env.uploadErrors[0].message, /日报证据有更新/);
  await env.create().tick();
  assert.deepEqual(env.writes.map(row => row.销售), [other.name, sales.name]);
});

test('manual finalization locks a recovered automatic daily row without rewriting matching fields', async t => {
  const profile = { timezone: 'Asia/Shanghai', revision: 1, automation: { autoUploadDaily: true },
    daily: { catchupDays: 1, cutoff: '23:00', uploadAt: '10:00' } };
  const env = fixture(t, undefined, () => profile);
  env.leads.pop();
  clearFirstCustomer(env);
  env.clock('2026-11-24T10:00:00+08:00');
  env.loseWriteResponse();
  await env.use.tick();
  assert.equal(env.writes.length, 1);
  assert.equal(env.uploadErrors.length, 1);
  const activity = async (handle = env.use) => (await (await env.call('manager', null, date, handle)).json()).activity.find(row => row.id === sales.id);
  assert.equal((await activity()).syncState, 'needs-review');
  const finalize = await env.call(sales.id, { action: 'daily-finalize', date });
  assert.equal(finalize.status, 200, await finalize.clone().text());
  const { receipt } = await finalize.json();
  assert.equal(receipt.mode, 'manual');
  assert.equal(receipt.written, false);
  assert.equal(env.writes.length, 1);
  const reopened = env.create();
  assert.equal((await activity(reopened)).receipt.mode, 'manual');
  env.a.events = [follow('电话')];
  assert.equal((await activity(reopened)).syncState, 'updated');
  await reopened.tick();
  assert.equal(env.writes.length, 1);
  assert.equal((await activity(reopened)).receipt.mode, 'manual');
});

test('customer and daily report services pass action, parameters, table and their configured Base separately', async t => {
  assert.doesNotMatch(createReportServices.toString(), /callFeishu\(\.\.\./);
  const folder = mkdtempSync(join(tmpdir(), 'report-base-routing-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const calls = [];
  const dailyRows = new Map();
  const service = createReportServices({ folder, env: { DSH_SALES_FEISHU_MASTER_TABLE: 'masterTable' },
    feishuConfig: { base: 'fallbackBase', url: 'https://fixture.test/base/fallbackBase' },
    masterTarget: { base: 'masterBase', url: 'https://fixture.test/base/masterBase' },
    dailyTarget: { base: 'dailyBase', table: 'dailyTable', url: 'https://fixture.test/base/dailyBase' },
    targets: { legacyEnabled: () => false, retired: () => ({ status: 'unconfigured' }) },
    dossierQueue: {}, dossiers: {}, gradeSuggestions: { inspect: () => ({}) },
    storage: { readOnly: true, readFile: (_path, fallback) => fallback },
    firstResponseColumns: false,
    getLead: id => ({ id, name: 'Fixture', owner: sales }),
    async callFeishu(action, args, table, base) {
      calls.push([action, table, base]);
      if (action === '+field-list') return { fields: Object.entries(dailyUploadFields).map(([name, type]) => ({ name, type })) };
      if (action === '+record-upsert') {
        const fields = JSON.parse(args[args.indexOf('--json') + 1]);
        dailyRows.set(fields.同步键, fields);
        return {};
      }
      assert.equal(action, '+record-list');
      const fields = args.flatMap((arg, i) => arg === '--field-id' ? [args[i + 1]] : []);
      const key = JSON.parse(args[args.indexOf('--filter-json') + 1]).conditions[0][2];
      const found = dailyRows.get(key);
      return { fields, record_id_list: found ? ['rec_fixture'] : [], data: found ? [fields.map(name => found[name])] : [] };
    } });
  assert.equal((await service.customerMaster.preview('C-fixture')).linked, false);
  assert.equal((await service.dailyUpload.upload(sales, date, () => ({ metrics: {}, activity: {} }))).recordId, 'rec_fixture');
  assert.deepEqual(calls, [['+record-list', 'masterTable', 'masterBase'], ...
    ['+field-list', '+record-list', '+record-upsert', '+record-list'].map(action => [action, 'dailyTable', 'dailyBase'])]);
});

test('daily-review sends once per employee per business day with the matching wording and manager overdue digest', async t => {
  const env = fixture(t);
  clearFirstCustomer(env);
  await env.notify().tick();
  assert.deepEqual(env.sent, []);
  env.clock(time('20:30'));
  const service = env.notify();
  await service.tick();
  await service.tick();
  await env.notify().tick();
  assert.deepEqual(env.sent.map(item => [item.touser, item.text.content]), [
    [sales.id, '今日日报\n今天 1 位客户已自动统计。'],
    [other.id, '今日日报\n今天 1 位客户已自动统计。'],
  ]);
  assert.equal(service.status().recent.filter(row => row.type === 'daily-review' && row.status === 'sent').length, 2);
  env.config.daily.autoUpload = true;
  env.clock('2026-11-24T10:00:00+08:00');
  await env.notify().tick();
  await env.notify().tick();
  assert.equal(env.sent.length, 3);
  assert.equal(env.sent[2].touser, 'boss');
  assert.match(env.sent[2].text.content, /销售乙 · 待上传/);
  assert.match(env.sent[2].text.content, /销售甲 · 待上传/);
  assert.doesNotMatch(env.sent[2].text.content, /空闲销售/);
});

test('configured reminder and auto-upload times use the same business-day clock', async t => {
  const env = fixture(t);
  clearFirstCustomer(env);
  Object.assign(env.config.daily, { reviewAt: '21:00', autoUpload: true, autoUploadAt: '11:00' });
  env.clock(time('20:59'));
  await env.notify().tick();
  assert.equal(env.sent.length, 0);
  env.clock(time('21:00'));
  await env.notify().tick();
  assert.equal(env.sent.length, 2);
  env.clock('2026-11-24T10:59:59+08:00');
  await env.use.tick();
  assert.equal(env.writes.length, 0);
  env.clock('2026-11-24T11:00:00+08:00');
  await env.use.tick();
  assert.deepEqual(env.writes.map(row => row.同步键), [date + '|' + sales.id, date + '|' + other.id]);
});
