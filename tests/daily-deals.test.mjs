
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { actorContext } from '../sales-inbox/core/authorization.mjs';
import { updateNotificationSettings } from '../sales-inbox/core/notifications.mjs';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { createDailyChanges } from '../sales-inbox/daily-changes.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { createDailyUpload, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { createAppBaseCaller } from '../sales-inbox/feishu-app-base.mjs';
import { followStatus } from '../sales-inbox/follow-status.mjs';
import { businessDate, createSalesDaily, DailyError } from '../sales-inbox/sales-daily.mjs';

const day = '2026-11-26';
const today = '2026-11-27';
const now = () => Date.parse(today + 'T16:00:00+08:00');
const oldOwner = { id: 'former', name: '甲' };
const newOwner = { id: 'current', name: '乙' };
const dealInput = { date: day, product: '课程', amount: '10.30', paid: '1.50' };
const blankReport = { metrics: {}, activity: {} };

function memoryStorage() {
  const docs = new Map();
  return { transaction: fn => fn(), doc(name) {
    if (!docs.has(name)) docs.set(name, new Map());
    const data = docs.get(name);
    return { get: key => data.get(key), set: (key, value) => data.set(key, value), entries: () => [...data] };
  } };
}

function remoteTable(schema = dailyUploadFields) {
  const requests = [];
  const records = new Map();
  const fieldTypes = { text: 1, number: 2, datetime: 5 };
  let loseWriteReply = false;
  const app = { async authorized(path, options) {
    requests.push({ path, ...options });
    if (path.includes('/fields?')) return { data: { items: Object.entries(schema).map(([field_name, kind]) =>
      ({ field_name, type: fieldTypes[kind] })), has_more: false } };
    if (path.includes('/records/search?')) {
      const { field_names, filter } = options.payload;
      assert.ok(field_names.every(name => name in schema), 'only prepared fields are queried');
      const [{ value: [key], operator }] = filter.conditions;
      assert.equal(operator, 'is');
      const record = [...records.values()].find(row => row.fields.同步键 === key);
      if (!record) return { data: { total: 0, has_more: false } };
      return { data: { has_more: false, items: [{ record_id: record.record_id,
        fields: Object.fromEntries(field_names.map(name => [name, record.fields[name]])) }] } };
    }
    const record_id = options.method === 'PUT' ? path.split('/').at(-1) : 'rec' + (records.size + 1);
    const record = { record_id, fields: options.payload.fields };
    records.set(record_id, record);
    if (loseWriteReply) { loseWriteReply = false; throw new Error('mock lost response'); }
    return { data: { record } };
  } };
  return { requests, records, failNext: () => { loseWriteReply = true; },
    callFeishu: createAppBaseCaller({ app: () => app, base: () => 'dailyFixture' }) };
}

function uploader(t, remote, options = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'daily-deals-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const setup = { file: join(folder, 'personnel-feishu-sync.json'), table: 'tblDaily', url: 'https://fixture.test/base/daily?table=tblDaily',
    callFeishu: remote.callFeishu, dateFor: businessDate, ...options };
  return { service: createDailyUpload(setup), setup };
}

function salesFixture(options = {}) {
  const storage = options.storage || memoryStorage();
  const deals = createCustomerDeals({ storage, now, dateFor: businessDate, ErrorType: DailyError });
  const lead = { id: 'C-123', wecom:{corpId:'corp',memberId:'rep'}, owner: oldOwner, name: '客户', events: [] };
  const daily = createSalesDaily({ loadLeads: () => [lead], peopleFor: () => [oldOwner, newOwner],
    dailyPeople: () => ({ accounts: new Map([['WA-corp-rep', { employeeId:oldOwner.id }]]) }),
    readMessages: () => [], readRecordings: () => [], now, deals, ...options });
  const call = async (actor, body, query = '') => {
    const response = await daily(new Request('http://fixture.test/daily?' + query,
      body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) } : {}), actor);
    return { status: response.status, ...await response.json() };
  };
  return { lead, deals, call, daily };
}

test('app adapter reads projected fields, writes datetime and rejects malformed response, filter and dates', async () => {
  const requests = [];
  let response = { data: { total: 0, has_more: false } };
  const call = createAppBaseCaller({ base: () => 'dailyFixture', app: () => ({ async authorized(path, options) {
    requests.push({ path, ...options });
    if (path.includes('/fields?')) return { data: { items: [{ field_name: '日期', type: 5 }] } };
    return response;
  } }) });
  const list = () => call('+record-list', ['--field-id', '日期', '--filter-json',
    JSON.stringify({ conditions: [['日期', '==', 'expected']] })], 'tblDaily');
  assert.deepEqual((await list()).data, []);
  assert.deepEqual(requests.at(-1).payload.filter.conditions, [{ field_name: '日期', operator: 'is', value: ['expected'] }]);
  for (const bad of [{}, { data: {} }, { data: { total: 0, has_more: true } }, { data: { items: 'bad', has_more: false } }]) {
    response = bad;
    await assert.rejects(list, { status: 502 });
  }
  await assert.rejects(call('+record-list', ['--filter-json', '{"conditions":[["日期","!=","x"]]}'], 'tblDaily'), { status: 400 });
  const upsert = (date, id) => call('+record-upsert', [...(id ? ['--record-id', id] : []),
    '--json', JSON.stringify({ 日期: date })], 'tblDaily');
  const writes = () => requests.filter(request => request.method === 'PUT' || request.path.endsWith('/records')).length;
  await assert.rejects(upsert('bad-date'), { status: 400, definitelyNotSent: true });
  assert.equal(writes(), 0);
  response = { data: { record: { record_id: 'recFresh' } } };
  assert.equal((await upsert(day + 'T00:00:00+08:00')).record_id, 'recFresh');
  assert.equal(requests.at(-1).payload.fields.日期, Date.parse(day + 'T00:00:00+08:00'));
  await assert.rejects(upsert(day, 'recDifferent'), { status: 502 });
  response = { data: { record: { record_id: 'wrong' } } };
  await assert.rejects(upsert(day), { status: 502 });
});

test('cold recovery prepares schema before reading an unknown write and checks dates', async t => {
  const remote = remoteTable();
  const { service, setup } = uploader(t, remote);
  remote.failNext();
  await assert.rejects(service.upload(oldOwner, day, () => blankReport), /结果待核对/);
  const stored = remote.records.get('rec1');
  const expected = stored.fields.日期;
  stored.fields.日期 = 'not-a-date';
  const recoveredService = createDailyUpload(setup);
  const readStart = remote.requests.length;
  assert.equal(await recoveredService.recover(oldOwner, day), null);
  assert.match(remote.requests[readStart].path, /\/fields\?/);
  stored.fields.日期 = expected;
  assert.equal((await recoveredService.recover(oldOwner, day)).recordId, 'rec1');
});

test('retired pipeline extras are never read and invalid dates cannot be verified as equal', async t => {
  const remote = remoteTable();
  const { service, setup } = uploader(t, remote, { extrasFor() { throw new Error('fixture read failed'); } });
  assert.equal(service.status(oldOwner, day, blankReport).receipt, null);
  const invalid = createDailyUpload({ ...setup, extrasFor: undefined, atDate: () => 'invalid-target-date' });
  await assert.rejects(invalid.upload(oldOwner, day, () => blankReport), /可以安全重试/);
  assert.equal(remote.records.size, 0);
  const cliRows = new Map();
  const cli = createDailyUpload({ ...setup, file: setup.file + '.cli', extrasFor: undefined,
    atDate: () => 'invalid-target-date', async callFeishu(action, args, table) {
      if (action === '+field-list') return { fields: Object.entries(dailyUploadFields)
        .map(([name, type]) => ({ name, type })) };
      if (action === '+record-upsert') { cliRows.set('recCli', JSON.parse(args.at(-1))); return { record_id: 'recCli' }; }
      const fields = args.flatMap((part, index) => part === '--field-id' ? [args[index + 1]] : []);
      return { fields, record_id_list: [...cliRows.keys()],
        data: [...cliRows.values()].map(row => fields.map(field => field === '日期' ? 'invalid-remote-date' : row[field])) };
    } });
  await assert.rejects(cli.upload(oldOwner, day, () => blankReport), /未读回/);
});

test('confirmed deals are the sole daily source and a deal-only day writes and verifies exactly 10 fields', async t => {
  const remote = remoteTable();
  const { service } = uploader(t, remote, { extrasFor: () => ({ pipeline: 2 }) });
  const legacy = { histories: [[{ eventId: 'old-sale', kind: 'sale', businessOwner: oldOwner.id, businessDate: day, status: 'confirmed' }],
    [{ eventId: 'old-payment', kind: 'payment', businessOwner: oldOwner.id, businessDate: day, status: 'confirmed' }]], coverage: {} };
  const { daily, lead, deals, call } = salesFixture({ dailyUpload: service, funnelLedger: { read: () => legacy },
    readDailyConfig: () => ({ autoUpload: true }) });
  deals.add(oldOwner.id, lead, { ...dealInput, amount: '0.10', paid: '0.10' });
  deals.add(oldOwner.id, lead, { ...dealInput, amount: '0.20', paid: '0.20' });
  const preview = await call(oldOwner.id, null, 'view=personnel-preview&date=' + today);
  assert.equal(preview.status, 200);
  assert.deepEqual(deals.summary(oldOwner.id, day), { count: 2, amount: 0.30, paid: 0.30 });
  assert.deepEqual([preview.rows[0].sales, preview.rows[0].saleAmount, preview.rows[0].payments, preview.rows[0].paymentAmount],
    [2, 0.30, 2, 0.30]);
  assert.equal(preview.activity[0].hasBusiness, true);
  await call(oldOwner.id, { action: 'daily-upload', date: today });
  const { fields } = remote.records.get('rec1');
  assert.equal(Object.keys(fields).length, 10);
  assert.deepEqual([fields.成交单数, fields.成交金额, fields.收款金额, fields.手上SA级客户], [2, 0.30, 0.30, undefined]);
  assert.equal(service.status(preview.rows[0], today, { metrics: preview.rows[0], activity: preview.activity[0] }).syncState, 'synced');
});

for (const scenario of ['直接回写', '失败重试', '手动锁定']) test('F15 唯一成交撤销后按号补零，卡片只发一次 · ' + scenario, async t => {
  const remote = remoteTable(), cards = [];
  let at = Date.parse(today + 'T22:00:00+08:00'), fail = false;
  const { service: dailyUpload, setup } = uploader(t, remote, {
    callFeishu(action, ...args) {
      if (action === '+record-upsert' && fail) throw Object.assign(Error('未发送'), { definitelyNotSent: true });
      return remote.callFeishu(action, ...args);
    },
  });
  const storage = workbenchFor(dirname(setup.file)), changes = createDailyChanges(storage);
  const { daily, lead, deals, call } = salesFixture({ dailyUpload, storage, changes, now: () => at,
    readDailyConfig: () => ({ autoUpload: true }), notifyDaily: date => cards.push(date) });
  const deal = deals.add(oldOwner.id, lead, { date: today, amount: 100, paid: 80 });
  await daily.tick();
  const fields = () => remote.records.get('rec1').fields;
  assert.deepEqual([fields().同步键, fields().成交金额], [today + '|WA-corp-rep', 100]);
  assert.deepEqual(changes.dirty(), []);
  const locked = scenario === '手动锁定';
  if (locked) assert.equal((await call(oldOwner.id, { action: 'daily-finalize', date: today })).receipt.mode, 'manual');
  deals.revoke(oldOwner.id, deal.id, '退款');
  assert.deepEqual(changes.dirty(), [today]);
  const [row] = daily.reviewRows(at, today);
  assert.deepEqual([row?.id, row?.hasBusiness, row?.dailyStatus], ['WA-corp-rep', false, locked ? '已手动锁定' : '有改动，要重新上传']);
  fail = scenario === '失败重试';
  await daily.tick();
  if (fail) {
    assert.deepEqual(changes.dirty(), [today]);
    assert.equal(fields().成交金额, 100);
    fail = false;
    at += 59999;
    await daily.tick();
    assert.deepEqual(changes.dirty(), [today]);
    at++;
    await daily.tick();
  }
  await daily.tick();
  assert.deepEqual(changes.dirty(), []);
  assert.equal(remote.records.size, 1);
  assert.equal(remote.requests.filter(r => r.method === 'PUT').length, locked ? 0 : 1);
  assert.deepEqual(['新加好友','有效沟通','打电话','成交单数','成交金额','收款金额'].map(k => fields()[k]),
    locked ? [0,0,0,1,100,80] : [0,0,0,0,0,0]);
  assert.deepEqual(cards, [today]);
});

test('F15 只剩上传回执的号也保留零行，隔离人员行、其他日期、其他目标及无权查看的号', async t => {
  const remote = remoteTable(), { service, setup } = uploader(t, remote);
  const account = { id: 'WA-corp-former', name: '原工作号' };
  await service.upload(account, today, () => ({ metrics: { sales: 1, saleAmount: 100 }, activity: {} }));
  await service.upload(oldOwner, today, () => blankReport);
  await service.upload({ id: 'WA-corp-other', name: '昨日号' }, day, () => blankReport);
  const preview = async (dailyUpload, actor) => {
    const { call } = salesFixture({ dailyUpload, loadLeads: () => [], dailyPeople: () => ({ accounts: new Map() }) });
    return (await call(actor, null, 'view=personnel-preview&date=' + today)).rows;
  };
  const rows = await preview(createDailyUpload(setup), 'manager');
  assert.deepEqual(rows.map(r => [r.id, r.name, r.saleAmount]), [[account.id, account.name, 0]]);
  assert.deepEqual(await preview(service, oldOwner.id), []);
  assert.deepEqual(await preview(createDailyUpload({ ...setup, table: 'different' }), 'manager'), []);
});

test('F2 登记后客户换号，原号独立统计成交并在撤销后归零，其他活动留在当前号', async t => {
  const remote = remoteTable(), { service: dailyUpload } = uploader(t, remote);
  let at = now();
  const accounts = new Map([['WA-corp-rep', { employeeId: oldOwner.id, alias: '甲号' }],
    ['WA-corp-second', { employeeId: newOwner.id, alias: '乙号' }]]);
  const { lead, deals, call } = salesFixture({ dailyUpload, dailyPeople: () => ({ accounts }), now: () => at,
    readRecordings: () => [{ uploadedAt: new Date(now()).toISOString() }] });
  lead.enteredAt = new Date(now()).toISOString();
  lead.events.push({ at: lead.enteredAt, quickTags: ['已接通'] });
  const input = { date: today, amount: 100, paid: 50, requestId: 'first' };
  const order = deals.add(oldOwner.id, lead, input);
  assert.equal((await call(oldOwner.id, { action: 'daily-upload', date: today })).status, 200);
  at += 86400000;
  lead.wecom.memberId = 'second';
  lead.owner = newOwner;
  const rows = async actor => (await call(actor, null, 'view=personnel-preview&date=' + today)).rows
    .map(r => [r.name, r.wechatAdded, r.communicationConfirmed, r.phoneCalls, r.sales, r.saleAmount, r.paymentAmount]);
  assert.deepEqual(await rows(oldOwner.id), [['甲号', 0, 0, 0, 1, 100, 50]]);
  assert.deepEqual(await rows(newOwner.id), [['乙号', 1, 1, 1, 0, 0, 0]]);
  assert.equal(deals.add(newOwner.id, lead, input).wecomAccountId, 'WA-corp-rep');
  deals.revoke(newOwner.id, order.id, '退款');
  assert.deepEqual(await rows(oldOwner.id), [['甲号', 0, 0, 0, 0, 0, 0]]);
  assert.equal((await call(oldOwner.id, { action: 'daily-upload', date: today })).status, 200);
  assert.equal(remote.records.get('rec1').fields.成交金额, 0);
});

test('F2 AI 建议按确认时的号入账，缺少企微号的登记不存快照，旧成交沿用当前号', async () => {
  const { lead, deals, call } = salesFixture();
  const suggested = deals.suggest(lead, { state: 'won', quote: '已付款', amount: 100 });
  lead.wecom.memberId = 'second-rep';
  const confirmed = deals.confirm(oldOwner.id, suggested.id, { date: today }, lead);
  assert.equal(confirmed.wecomAccountId, 'WA-corp-second%2Drep');
  const unlinked = deals.add(oldOwner.id, { ...lead, wecom: null }, { amount: 30, date: today });
  assert.equal(Object.hasOwn(unlinked, 'wecomAccountId'), false);
  lead.wecom.memberId = 'rep';
  const report = await call('manager', null, 'view=personnel-preview&date=' + today);
  assert.deepEqual(report.rows.map(r => [r.id, r.sales, r.saleAmount]), [
    ['WA-corp-rep', 1, 30], ['WA-corp-second%2Drep', 1, 100],
  ]);
  assert.equal(report.totals.saleAmount, 130);
});

test('deal registration validates Gregorian dates and strict currency and retries one request exactly once', async () => {
  const { call, lead, deals } = salesFixture();
  const add = fields => call(oldOwner.id, { action: 'deal-add', id: lead.id, ...dealInput, ...fields });
  for (const invalid of [{ date: '2026-02-30' }, { date: '2026-04-31' }, { date: '2026-11-28' },
    { amount: '1e3' }, { amount: 'Infinity' }, { amount: '' }, { paid: 'abc' }, { paid: '1e-1' },
    { paid: 'Infinity' }, { paid: true }, { paid: '-3' }, { paid: 11 }, { paid: '0.001' }]) {
    assert.equal((await add(invalid)).status, 400, JSON.stringify(invalid));
  }
  const raw = JSON.stringify({ action: 'deal-add', id: lead.id, ...dealInput }).replace('"10.30"', '1e1');
  assert.equal((await call(oldOwner.id, raw)).status, 400);
  const [first, retry] = await Promise.all([add({ requestId: 'form_1' }), add({ requestId: 'form_1' })]);
  assert.equal(first.status, 200);
  assert.equal(first.deal.id, retry.deal.id);
  assert.equal(retry.lead.id, lead.id);
  assert.equal(deals.all().length, 1);
  assert.equal((await add({ requestId: 'form_1', paid: '2.00' })).status, 409);
  const revoke = reason => call(oldOwner.id, { action: 'deal-revoke', dealId: first.deal.id, reason });
  assert.equal((await revoke('  ')).status, 400);
  const revoked = await revoke('退款');
  assert.equal(revoked.deal.status, 'revoked');
  assert.equal(revoked.lead.id, lead.id);
  assert.equal(deals.summary(oldOwner.id, day).count, 0);
});

test('transfer routes pending to the current owner, keeps attributed confirmed history visible and checks revoke permission', async () => {
  const { call, lead, deals } = salesFixture();
  const earlier = deals.add(oldOwner.id, lead, { ...dealInput, date: '2026-09-01' });
  const recent = deals.add(oldOwner.id, lead, dealInput);
  const suggested = deals.suggest(lead, { state: 'won', at: day + 'T16:00:00+08:00', quote: '已付款', evidenceId: 'm-1' });
  lead.owner = newOwner;
  const view = actor => call(actor, null, 'view=deals');
  assert.equal((await view(oldOwner.id)).pending.length, 0);
  assert.equal((await view(newOwner.id)).pending[0].ownerId, newOwner.id);
  assert.equal((await view(oldOwner.id)).recent[0].id, recent.id);
  assert.equal((await view(newOwner.id)).recent[0].canRevoke, true);
  const confirm = actor => call(actor, { action: 'deal-confirm', dealId: suggested.id, ...dealInput });
  assert.equal((await confirm(oldOwner.id)).status, 403);
  const confirmed = await confirm(newOwner.id);
  assert.equal(confirmed.deal.ownerId, newOwner.id);
  assert.equal(confirmed.lead.owner.id, newOwner.id);
  const history = await call(newOwner.id, null, 'view=deals&id=' + lead.id);
  assert.equal(history.deals.find(row => row.id === earlier.id).canRevoke, true);
  const revoke = actor => call(actor, { action: 'deal-revoke', dealId: earlier.id, reason: '退款' });
  assert.equal((await revoke(actorContext('visitor', 'sales'))).status, 403);
  assert.equal((await revoke(newOwner.id)).deal.status, 'revoked');
  const legacyRevoked = await call(oldOwner.id, { action: 'deal-revoke', dealId: recent.id, reason: '退款' });
  assert.equal(legacyRevoked.status, 403);
  assert.equal(legacyRevoked.lead, undefined);
  assert.equal((await view(oldOwner.id)).recent.find(row => row.id === recent.id).canRevoke, false);
});

test('evidence IDs dedupe edits and allow repeat purchases, and dismissal and revocation suppress only their evidence', async () => {
  const { lead, deals, call } = salesFixture();
  const at = today + 'T13:00:00+08:00';
  const outcome = { state: 'won', quote: '付了第一单', at, evidenceId: 'message-1' };
  const first = deals.suggest(lead, outcome);
  assert.equal((await call(oldOwner.id, { action: 'deal-dismiss', dealId: first.id })).lead.id, lead.id);
  assert.equal(deals.evidenceMatch(lead.id, outcome).status, 'dismissed');
  assert.equal(deals.suggest(lead, { ...outcome, quote: '同一条消息改写' }), null);
  const second = { ...outcome, quote: '付了第二单', evidenceId: 'message-2' };
  const later = deals.suggest(lead, second);
  deals.confirm(oldOwner.id, later.id, { ...dealInput, date: today });
  const third = { ...outcome, quote: '又付了第三单', evidenceId: 'message-3' };
  assert.ok(deals.suggest(lead, third), 'earlier confirmation does not suppress another evidence ID');
  deals.revoke(oldOwner.id, later.id, '退款');
  assert.equal(deals.suggest(lead, second), null);
  assert.equal(deals.evidenceMatch(lead.id, second).status, 'revoked');

  for (const card of [outcome, second]) {
    const status = followStatus({ lead, facts: { lastIncomingAt: at }, lastActivityAt: at, outcome: card,
      outcomeStatus: deals.evidenceMatch(lead.id, card).status, now: now() });
    assert.equal(status.queueStatus, 'following');
    assert.doesNotMatch(status.reason, /可能成交/);
  }
  assert.match(followStatus({ lead, facts: { lastIncomingAt: at }, lastActivityAt: at, outcome: third, now: now() }).reason, /可能成交/);
});

test('new inbound chat on the deal day reopens follow-up from confirmation time', () => {
  const deal = { ...dealInput, date: today, amount: 10, confirmedAt: today + 'T12:00:00+08:00' };
  for (const [at, status] of [['11:59', 'closed'], ['12:01', 'following']]) {
    const lastIncomingAt = today + 'T' + at + ':00+08:00';
    assert.equal(followStatus({ facts: { lastIncomingAt }, lastActivityAt: lastIncomingAt, deal, now: now() }).queueStatus, status);
  }
  const backfill = { ...deal, date: day };
  const lastIncomingAt = today + 'T09:00:00+08:00';
  assert.equal(followStatus({ facts: { lastIncomingAt }, lastActivityAt: lastIncomingAt, deal: backfill, now: now() }).queueStatus, 'following');
});

test('跟进状态按 newDays 和 waitDays 分界，保留成交和 AI 结论的优先级', () => {
  const at = now();
  const ago = days => new Date(at - days * 86400000).toISOString();
  const status = input => followStatus({ now: at, rules: { newDays: 3, waitDays: 4 }, ...input });
  for (const [enteredAt, lastActivityAt, queueStatus, reason] of [
    [undefined, null, 'first', '刚加上，还没聊过'],
    [ago(0), null, 'first', '今天刚加'],
    [ago(2), null, 'first', '加了 2 天，还没聊过'],
    [ago(3), null, 'reactivate', '加了 3 天还没有跟进记录'],
    [ago(8), at, 'following', '今天有跟进'],
    [ago(8), ago(3), 'following', '3 天前有跟进'],
    [ago(8), ago(4), 'reactivate', '4 天没有新的跟进记录'],
  ]) assert.deepEqual(status({ lead: { enteredAt }, lastActivityAt }), { queueStatus, reason });

  const outcome = { at: ago(1), quote: '原话' };
  assert.deepEqual(status({ lead: { wecom: { removed: true } }, lastActivityAt: at }), { queueStatus: 'closed', reason: '客户删了好友' });
  assert.deepEqual(status({ deal: { ...dealInput, date: today } }), { queueStatus: 'closed', reason: '已成交 ¥10.30（课程）', won: true });
  assert.deepEqual(status({ outcome: { ...outcome, state: 'closed' } }), { queueStatus: 'closed', reason: '客户说「原话」', ai: true });
  assert.deepEqual(status({ outcome: { ...outcome, state: 'later' } }), { queueStatus: 'reactivate', reason: '客户说「原话」', ai: true });
  assert.deepEqual(status({ outcome: { ...outcome, state: 'later', until: today } }),
    { queueStatus: 'reactivate', reason: '客户说「原话」，11/27 再联系', ai: true, suggestedNextAt: today });
  for (const state of ['closed', 'won', 'later']) {
    assert.deepEqual(status({ outcome: { ...outcome, state }, facts: { lastIncomingAt: ago(0) }, lastActivityAt: at }),
      { queueStatus: 'following', reason: '今天有跟进' });
  }
});

test('group settings default off, preserve the configured group on old clients and validate both selections', () => {
  const at = now();
  const input = { enabled: false, channel: 'wecom', chatId: '' };
  assert.equal(updateNotificationSettings({}, input, at).notify.feishu.dailyChatId, '');
  const configured = updateNotificationSettings({}, { ...input, dailyChatId: 'oc_daily_fixture' }, at);
  assert.equal(updateNotificationSettings(configured, input, at).notify.feishu.dailyChatId, 'oc_daily_fixture');
  assert.equal(updateNotificationSettings(configured, { ...input, dailyChatId: '' }, at).notify.feishu.dailyChatId, '');
  assert.throws(() => updateNotificationSettings({}, { ...input, dailyChatId: 'wrong' }, at), { status: 400 });
});

test('manual upload, revision and withdrawal read back one table row without sending cards', async t => {
  const remote = remoteTable();
  const { service } = uploader(t, remote);
  const { call, deals, lead } = salesFixture({ dailyUpload: service, notifyDaily: () => assert.fail('manual group notice') });
  const upload = (action = 'daily-upload') => call(oldOwner.id, { action, date: today });
  lead.enteredAt = day + 'T10:00:00+08:00';
  const first = await upload();
  assert.equal(first.status, 200);
  deals.add(oldOwner.id, lead, dealInput);
  const revision = await upload();
  assert.equal(revision.receipt.recordId, first.receipt.recordId);
  assert.notEqual(revision.receipt.version, first.receipt.version);
  assert.equal((await upload('daily-withdraw')).receipt.confirmedFields.数据状态, '已撤回');
  assert.equal(remote.records.size, 1);
});
