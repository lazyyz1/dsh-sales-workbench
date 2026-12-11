import { eligibleForDailyReport } from '../sales-inbox/sales-role.mjs';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCommunicationReviews } from '../sales-inbox/communication-review.mjs';
import { createDailyUpload, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { businessDate, createSalesDaily, makeDailyReport } from '../sales-inbox/sales-daily.mjs';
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
  const make = (person, id, limit = 4) => ({ id, name: '测试客户' + id, owner: person, enteredAt:'2026-11-20T08:00:00+08:00',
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
  const opts = { readMessages, dateFor: businessDate };
  let now = Date.parse(time('20:29'));
  let modelCalls = 0;
  const config = { corpId, secret: 'fixture-secret', notify: { enabled: true, channel: 'wecom', agentId: 101, managerUserIds: ['boss'] },
    daily: {} };
  const reviews = {
    communicationReviews: createCommunicationReviews({ ...opts, file: join(folder, 'communication-reviews.json'),
      async generate() { modelCalls++; return { result: { status: 'insufficient', evidence: ['M2'], reason: '请核实是否有业务沟通' } }; } }),
  };
  const required = dailyUploadFields;
  const remote = new Map();
  const writes = [];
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
    return createSalesDaily({ dailyPeople: () => ({ accounts: new Map(people.map(p => ['WA-wwFixture-' + p.id, {employeeId:p.id, name:p.name}])) }), ...reviews, loadLeads: () => leads, peopleFor: () => people, readMessages, dailyUpload, includeLead,
      readDailyConfig: () => config.daily, readProfile, now: () => now,
      reportUploadError: error => uploadErrors.push(error), ...dailyOptions });
  };
  const use = create();
  const call = (actor, body, day = date, handle = use) => handle(new Request('https://fixture.test/daily?view=personnel-preview&date=' + day,
    body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}), actor);
  return { a, leads, use, create, call, config, writes, reviews,
    loseWriteResponse: () => { loseWriteResponse = true; },
    modelCalls: () => modelCalls,
    clock: value => { now = Date.parse(value); }, intercept: fn => { interceptLookup = fn; } };
}

test('客户 AI 建议和老客户端决策不会写入截图日报', async t => {
  const env = fixture(t);
  await env.reviews.communicationReviews.suggest(env.a, date);
  const view = await (await env.call(sales.id)).json();
  assert.deepEqual(view.pendingReviews, []);
  assert.equal(view.rows[0].communicationConfirmed, 0);
  const old = await env.call(sales.id, { action: 'daily-confirm-upload', date, decisions: [{ kind: 'communication' }] });
  assert.equal(old.status, 409);
  assert.equal(env.writes.length, 0);
  for (let i = 0; i < 2; i++) assert.equal((await env.call(sales.id, { action: 'daily-upload', date })).status, 200);
  assert.equal(env.writes.length, 1);
  assert.equal(env.writes[0].有效沟通, 0);
  assert.equal(env.writes[0].数据状态, '已确认');
  assert.equal(env.modelCalls(), 1);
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
  assert.deepEqual(env.writes.map(row => row.同步键), [date + '|WA-wwFixture-sales']);
});

test('manual upload rejects a changed input before writing', async t => {
  const env = fixture(t);
  env.intercept(() => { env.intercept(undefined); env.a.enteredAt = time('08:00'); });
  const result = await env.call(sales.id, { action: 'daily-upload', date });
  assert.equal(result.status, 409);
  assert.equal(env.writes.length, 0);
  assert.equal((await env.call(sales.id, { action: 'daily-upload', date })).status, 200);
  assert.equal(env.writes[0].新加好友, 1);
});

test('finalization recovers an unknown write, protects matching fields and retains withdrawal', async t => {
  const env = fixture(t);
  env.loseWriteResponse();
  const submit = action => env.call(sales.id, { action, date });
  assert.equal((await submit('daily-upload')).ok, false);
  const locked = await submit('daily-finalize');
  assert.equal(locked.status, 200);
  assert.equal((await locked.json()).receipt.mode, 'manual');
  assert.equal(env.writes.length, 1);
  env.config.daily.autoUpload = true;
  env.clock(time('22:00'));
  await env.create().tick();
  assert.equal(env.writes.filter(r => r.销售 === sales.name).length, 1);
  assert.equal((await submit('daily-withdraw')).status, 200);
  assert.equal(env.writes.at(-1).数据状态, '已撤回');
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
