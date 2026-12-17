import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { makeDailyReport } from '../sales-inbox/sales-daily.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { applyDealState } from '../sales-inbox/modules/crm-v2/sync.mjs';
import { prepareWeComImport } from '../sales-inbox/wecom-leads.mjs';
import { weComOwnerId } from '../sales-inbox/sales-wecom-login.mjs';

const day = '2026-11-24';
const corpId = 'wwFixture';
const at = clock => day + 'T' + clock + ':00+08:00';
const json = body => Response.json(body);
class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function customer(name, options = {}) {
  const externalId = Buffer.from(name).toString('hex');
  return prepareWeComImport({ corpId, externalId, name, enteredAt: at('09:00'),
    memberId: 'alice', ownerName: '相同的显示名', ...options }, at('09:00'), null, RequestError);
}
function setup(t, overrides = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-notify-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const config = { corpId, secret: 'fixture', collector: { mode: 'realtime' }, notify: { enabled: true, channel: 'wecom', enabledAt: '2026-11-23T20:00:00+08:00', agentId: 100001, managerUserIds: ['boss'], ...overrides } };
  const leads = [];
  const messages = new Map();
  const matched = new Set();
  const calls = [];
  const requests = [];
  let time = Date.parse(at('09:00'));
  let tokens = 0;
  let onToken = () => {};
  let send = () => json({ errcode: 0 });
  const create = () => createNotifications({
    folder, now: () => time, readConfig: () => config, loadLeads: () => leads,
    peopleFor: values => [...new Map(values.map(lead => [lead.owner.id, lead.owner])).values()],
    knownMembers: () => ['alice', 'bob'],
    fetchImpl(url, options) {
      requests.push(url.pathname);
      if (url.pathname.endsWith('/gettoken')) {
        onToken();
        return json({ errcode: 0, access_token: 'token-' + ++tokens, expires_in: 600 });
      }
      assert.equal(url.pathname, '/cgi-bin/message/send');
      assert.equal(options.method, 'POST');
      const payload = JSON.parse(options.body);
      calls.push({ payload, token: url.searchParams.get('access_token') });
      return send(payload);
    },
  });
  const clock = value => { time = Date.parse(value); };
  return { create, leads, messages, matched, calls, requests, clock, config,
    onSend: fn => { send = fn; }, onToken: fn => { onToken = fn; } };
}

test('new assignment sends once across restart and backfill never sends assignment or first response', async t => {
  const env = setup(t, { workbenchUrl: 'https://workbench.example.test/', workHours: '09:15-17:00' });
  env.leads.push(customer('新客户'), customer('存量客户', { backfill: true }));
  assert.equal(env.leads[1].source, '企微存量导入');
  assert.equal(env.leads[0].wecom.memberId, 'alice');
  await env.create().tick();
  assert.equal(env.calls.length, 0);
  env.clock(at('09:15'));
  await env.create().tick();
  await env.create().tick();
  assert.equal(env.calls.length, 1);
  assert.equal(env.calls[0].payload.textcard.title, '新客分配');
  env.clock(at('10:00'));
  await env.create().tick();
  assert.equal(env.create().status().recent.filter(row => row.lead === env.leads[1].id).length, 0);
});

test('先排期再成交不生成到期提醒，遗留排期的成交、流失客户也不提醒（休眠靠 nextAt 表达唤醒日，照常提醒）', async t => {
  const env = setup(t);
  const planned = { ...customer('成交前排期', { backfill: true }), nextAt: day, nextStep: '回访',
    crmV2: { stage: 'appointed', nextFollowAt: day, nextStep: '回访' } };
  const won = applyDealState(planned, { amount: 1200, confirmedAt: at('09:10') }, { now: Date.parse(at('09:10')) });
  env.leads.push(won);
  for (const terminalType of ['won', 'lost']) {
    env.leads.push({ ...customer(terminalType, { backfill: true }), nextAt: '2026-11-23', nextStep: '旧计划', crmV2: { terminalType } });
  }
  env.clock(at('09:31'));
  const notices = env.create();
  await notices.tick();
  assert.deepEqual(notices.status().recent.filter(row => ['due', 'overdue'].includes(row.type)), []);
  assert.equal(env.calls.length, 0);
});

test('F11 手机速记约定当天进入日报待跟进和企微到期提醒，休眠看唤醒日', async t => {
  const f = fixture(t), env = setup(t);
  const { version } = f.customer('lead', f.seller, { name: '速记客户', nextAt: '2026-12-20', nextStep: '回电' });
  await f.http('customers/lead/quick-note', { body: { version, text: '约好回电', nextFollowAt: '2026-12-14' } });
  const lead = f.storage.getCustomer('lead').body;
  env.config.corpId = f.corp;
  env.leads.push(lead, { ...lead, id: 'sleep', name: '休眠客户',
    crmV2: { terminalType: 'sleeping', nextFollowAt: null, wakeAt: '2026-12-14', nextStep: '唤醒回访' } });
  const pending = date => makeDailyReport(env.leads, [f.seller], date + 'T09:31:00+08:00').pending;
  assert.deepEqual(pending('2026-12-13'), []);
  assert.deepEqual(pending('2026-12-14').map(r => [r.id, r.nextAt, r.nextStep, r.overdue]), [
    ['lead', '2026-12-14', '回电', false], ['sleep', '2026-12-14', '唤醒回访', false],
  ]);
  env.clock('2026-12-14T09:31:00+08:00');
  await env.create().tick();
  assert.equal(env.calls.length, 1);
  assert.match(env.calls[0].payload.text.content, /到期 · 速记客户 2026-12-14/);
  assert.match(env.calls[0].payload.text.content, /到期 · 休眠客户 2026-12-14/);
});

test('F11 只有缺少新排期键时沿用旧计划，清空、终态和结案不再到期', () => {
  const lead = { ...customer('回访'), nextAt: day, nextStep: '旧计划' };
  const leads = [{}, { crmV2: {} }, { crmV2: { nextFollowAt: day, nextStep: '新计划' } },
    { crmV2: { nextFollowAt: null } }, { crmV2: { terminalType: 'won' } },
    { crmV2: { terminalType: 'lost', nextFollowAt: day } }, { queueOverride: 'closed', crmV2: { nextFollowAt: day } },
    { crmV2: { stage: 'won', nextFollowAt: day } }, { crmV2: { stage: 'lost' } }]
    .map((fields, i) => ({ ...lead, id: String(i), ...fields }));
  const { pending } = makeDailyReport(leads, [lead.owner], at('09:31'));
  assert.deepEqual(pending.map(row => [row.id, row.nextStep]), [['0', '旧计划'], ['1', '旧计划'], ['2', '新计划']]);
});

test('daily digest groups by owner ID, uses report pending and sends once per business day', async t => {
  const env = setup(t);
  const plan = (name, nextAt, options = {}) => ({ ...customer(name, { backfill: true, ...options }), nextAt });
  env.leads.push(plan('甲今日', day), plan('甲昨日', '2026-11-23'), plan('乙昨日', '2026-11-23', { memberId: 'bob' }),
    { ...plan('已结束', day), queueOverride: 'closed' });
  env.clock(at('09:29'));
  await env.create().tick();
  assert.equal(env.calls.length, 0);
  env.clock(at('09:30'));
  await env.create().tick();
  await env.create().tick();
  const byUser = Object.fromEntries(env.calls.map(({ payload }) => [payload.touser, payload.text.content]));
  assert.equal(env.calls.length, 3);
  assert.match(byUser.alice, /甲今日[\s\S]*甲昨日|甲昨日[\s\S]*甲今日/);
  assert.doesNotMatch(byUser.alice, /乙昨日|已结束/);
  assert.match(byUser.bob, /乙昨日/);
  assert.match(byUser.boss, /甲昨日[\s\S]*乙昨日/);
  assert.doesNotMatch(byUser.boss, /甲今日/);
});

test('dry run records without any request and unknown recipient is skipped while known hashes resolve', async t => {
  const env = setup(t, { enabled: false });
  const unknown = customer('无法解析');
  delete unknown.events[0].wecomNotice;
  unknown.owner.id = weComOwnerId(corpId, 'not-listed');
  delete unknown.wecom.memberId;
  unknown.nextAt = day;
  const known = customer('旧客户', { backfill: true, memberId: 'bob' });
  delete known.wecom.memberId;
  known.wecomOwnerId = known.owner.id;
  known.owner.id = 'linked-account';
  known.nextAt = day;
  env.leads.push(customer('新客'), unknown, known);
  env.clock(at('09:31'));
  await env.create().tick();
  assert.equal(env.calls.length, 0);
  const rows = env.create().status().recent;
  assert.deepEqual(env.requests, []);
  assert.ok(rows.some(row => row.type === 'assigned' && row.status === 'dry-run'));
  assert.ok(rows.some(row => row.type === 'due' && row.recipient === 'bob' && row.status === 'dry-run'));
  assert.ok(rows.some(row => row.status === 'skipped' && row.reason === '无法确定收件人'));
});

test('confirmed failures retry after 1, 5 and 30 minutes then stop; ambiguous delivery never retries', async t => {
  const env = setup(t);
  env.leads.push(customer('新客'));
  env.onSend(() => { throw Object.assign(new Error('fixture failure'), { cause: { code: 'ECONNREFUSED' } }); });
  for (const [clock, count] of [['09:00', 1], ['09:01', 2], ['09:05', 2], ['09:06', 3], ['09:35', 3], ['09:36', 4], ['10:40', 4]]) {
    env.clock(at(clock));
    env.leads[0].firstFollowAt = at('09:00');
    await env.create().tick();
    assert.equal(env.calls.length, count);
  }
  assert.equal(env.create().status().recent[0].attempts, 4);
  const fresh = customer('断线', { enteredAt: at('10:40') });
  fresh.firstFollowAt = at('10:40');
  env.leads.push(fresh);
  env.onSend(() => { throw Object.assign(new Error('fixture failure'), { cause: { code: 'ECONNRESET' } }); });
  await env.create().tick();
  env.clock(at('12:00'));
  await env.create().tick();
  assert.equal(env.calls.length, 5);
  assert.match(env.create().status().recent[0].reason, /送达结果待核对/);
});

test('expired token refreshes once and permanent errcode stops immediately', async t => {
  const env = setup(t);
  env.leads.push(customer('新客'));
  env.leads[0].firstFollowAt = at('09:00');
  env.onSend(() => json({ errcode: env.calls.length === 1 ? 42001 : 48002 }));
  const notify = env.create();
  await notify.tick();
  env.clock(at('12:00'));
  await notify.tick();
  assert.deepEqual(env.calls.map(row => row.token), ['token-1', 'token-2']);
  assert.match(notify.status().recent[0].reason, /48002/);
});

test('an enabled notifier records an unresolved owner as skipped without fetching a token', async t => {
  const env = setup(t, { managerUserIds: [] });
  const lead = customer('旧记录');
  delete lead.wecom.memberId;
  lead.owner.id = weComOwnerId(corpId, 'unknown-user');
  env.leads.push(lead);
  env.clock(at('09:31'));
  await env.create().tick();
  assert.deepEqual(env.requests, []);
  const [entry] = env.create().status().recent;
  assert.equal(entry.status, 'skipped');
  assert.equal(entry.reason, '无法确定收件人');
});
