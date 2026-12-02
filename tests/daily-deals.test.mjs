
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { actorContext } from '../sales-inbox/core/authorization.mjs';
import { updateNotificationSettings } from '../sales-inbox/core/notifications.mjs';
import { createDailyGroupNotice } from '../sales-inbox/core/reports.mjs';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { createDailyUpload, dailyFirstResponseFields, dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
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

function remoteTable(schema = { ...dailyUploadFields, ...dailyFirstResponseFields }) {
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
  const lead = { id: 'C-123', owner: oldOwner, name: '客户', events: [] };
  const daily = createSalesDaily({ loadLeads: () => [lead], peopleFor: () => [oldOwner, newOwner],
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
  const remote = remoteTable({ 同步键: 'text', 日期: 'datetime', 销售: 'text' });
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

test('bad extras prevent any table call and invalid dates cannot be verified as equal', async t => {
  const remote = remoteTable();
  const { service, setup } = uploader(t, remote, { extrasFor() { throw new Error('fixture read failed'); } });
  assert.throws(() => service.upload(oldOwner, day, () => blankReport), { status: 500 });
  assert.equal(remote.requests.length, 0);
  const invalid = createDailyUpload({ ...setup, extrasFor: undefined, atDate: () => 'invalid-target-date' });
  await assert.rejects(invalid.upload(oldOwner, day, () => blankReport), /可以安全重试/);
  assert.equal(remote.records.size, 0);
  const cliRows = new Map();
  const cli = createDailyUpload({ ...setup, file: setup.file + '.cli', extrasFor: undefined,
    atDate: () => 'invalid-target-date', async callFeishu(action, args, table) {
      if (action === '+field-list') return { fields: Object.entries({ ...dailyUploadFields, ...dailyFirstResponseFields })
        .map(([name, type]) => ({ name, type })) };
      if (action === '+record-upsert') { cliRows.set('recCli', JSON.parse(args.at(-1))); return { record_id: 'recCli' }; }
      const fields = args.flatMap((part, index) => part === '--field-id' ? [args[index + 1]] : []);
      return { fields, record_id_list: [...cliRows.keys()],
        data: [...cliRows.values()].map(row => fields.map(field => field === '日期' ? 'invalid-remote-date' : row[field])) };
    } });
  await assert.rejects(cli.upload(oldOwner, day, () => blankReport), /未读回/);
});

test('confirmed deals are the sole daily source and a deal-only day writes and verifies exactly 19 fields', async t => {
  const remote = remoteTable();
  const { service } = uploader(t, remote, { extrasFor: () => ({ pipeline: 2 }) });
  const legacy = { histories: [[{ eventId: 'old-sale', kind: 'sale', businessOwner: oldOwner.id, businessDate: day, status: 'confirmed' }],
    [{ eventId: 'old-payment', kind: 'payment', businessOwner: oldOwner.id, businessDate: day, status: 'confirmed' }]], coverage: {} };
  const { daily, lead, deals, call } = salesFixture({ dailyUpload: service, funnelLedger: { read: () => legacy },
    readDailyConfig: () => ({ autoUpload: true }),
    firstResponse: { stats: (_leads, people) => people.map(() => ({ averageMinutes: 3, replied: 0, overdue: 0 })) } });
  deals.add(oldOwner.id, lead, { ...dealInput, amount: '0.10', paid: '0.10' });
  deals.add(oldOwner.id, lead, { ...dealInput, amount: '0.20', paid: '0.20' });
  const preview = await call(oldOwner.id, null, 'view=personnel-preview&date=' + day);
  assert.equal(preview.status, 200);
  assert.deepEqual(deals.summary(oldOwner.id, day), { count: 2, amount: 0.30, paid: 0.30 });
  assert.deepEqual([preview.rows[0].sales, preview.rows[0].saleAmount, preview.rows[0].payments, preview.rows[0].paymentAmount],
    [2, 0.30, 2, 0.30]);
  assert.equal(preview.activity[0].hasBusiness, true);
  await daily.tick();
  const { fields } = remote.records.get('rec1');
  assert.equal(Object.keys(fields).length, 19);
  assert.deepEqual([fields.成交单数, fields.成交金额, fields.收款金额, fields.手上SA级客户], [2, 0.30, 0.30, 2]);
  assert.equal(service.status(oldOwner, day, { metrics: preview.rows[0], activity: preview.activity[0] }).syncState, 'synced');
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
  assert.equal(legacyRevoked.status, 200);
  assert.equal(legacyRevoked.lead, null);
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
    const status = followStatus({ lead, facts: { lastIncomingAt: at }, outcome: card,
      outcomeStatus: deals.evidenceMatch(lead.id, card).status, now: now() });
    assert.equal(status.queueStatus, 'following');
    assert.doesNotMatch(status.reason, /可能成交/);
  }
  assert.match(followStatus({ lead, facts: { lastIncomingAt: at }, outcome: third, now: now() }).reason, /可能成交/);
});

test('new inbound chat on the deal day reopens follow-up from confirmation time', () => {
  const deal = { ...dealInput, date: today, amount: 10, confirmedAt: today + 'T12:00:00+08:00' };
  for (const [at, status] of [['11:59', 'closed'], ['12:01', 'following']]) {
    assert.equal(followStatus({ facts: { lastIncomingAt: today + 'T' + at + ':00+08:00' }, deal, now: now() }).queueStatus, status);
  }
  const backfill = { ...deal, date: day };
  assert.equal(followStatus({ facts: { lastIncomingAt: today + 'T09:00:00+08:00' }, deal: backfill, now: now() }).queueStatus, 'following');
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

test('group notice runs after readback, survives send failure, dedupes versions and skips withdrawal', async t => {
  const storage = memoryStorage();
  const remote = remoteTable();
  const { service } = uploader(t, remote);
  const sent = [], warnings = [];
  let fail = true;
  let chatId = 'oc_daily_fixture';
  let clock = now();
  const config = { storage, now: () => clock, readSyncConfig: () => ({ notify: { feishu: { dailyChatId: chatId } } }),
    logger: { warn: (...args) => warnings.push(args) }, async sendFeishuGroupText(args) {
      assert.match(remote.requests.at(-1).path, /\/records\/search\?/);
      sent.push(args);
      if (fail) throw new Error('mock send failure');
    } };
  const { call, deals, lead } = salesFixture({ storage, dailyUpload: service, notifyDaily: createDailyGroupNotice(config) });
  const upload = (action = 'daily-upload') => call(oldOwner.id, { action, date: day });
  deals.add(oldOwner.id, lead, dealInput);
  const first = await upload();
  assert.equal(first.status, 200);
  assert.deepEqual(first.groupNotice, { ok: false, error: 'mock send failure' });
  assert.equal(first.receipt.recordId, 'rec1');
  assert.equal(warnings.length, 1);
  fail = false;
  const resumed = salesFixture({ storage, dailyUpload: service, notifyDaily: createDailyGroupNotice(config) });
  await resumed.daily.tick();
  assert.equal(sent.length, 1);
  clock += 60000;
  await resumed.daily.tick();
  await resumed.daily.tick();
  assert.equal(sent.length, 2);
  const retried = await upload();
  assert.deepEqual(retried.groupNotice, { ok: true });
  assert.equal(retried.receipt.version, first.receipt.version);
  assert.equal(sent[0].idempotencyKey, sent[1].idempotencyKey);
  const key = createHash('sha256').update(chatId + '|' + oldOwner.id + '|' + day + '|' + first.receipt.version).digest('hex').slice(0, 32);
  assert.equal(sent[1].idempotencyKey, 'daily-upload-' + key);
  assert.equal(storage.doc('daily-group-notices').get(sent[1].idempotencyKey).version, first.receipt.version);
  for (const text of [day, '甲', '新加好友', '跟进客户', '有效沟通', '约了时间', '完成诊断', '成交 1 单', '¥10.3', '¥1.5',
    '已回复新客户', '平均回复', '超时没回', 'https://fixture.test/base/daily?table=tblDaily']) assert.ok(sent[1].text.includes(text));
  await Promise.all([upload(), createDailyGroupNotice(config)(oldOwner, day, first.receipt)]);
  assert.equal(sent.length, 2);
  deals.add(oldOwner.id, lead, dealInput);
  const revision = await upload();
  assert.notEqual(revision.receipt.version, first.receipt.version);
  assert.notEqual(sent[2].idempotencyKey, sent[1].idempotencyKey);
  assert.equal((await upload('daily-withdraw')).groupNotice, undefined);
  chatId = '';
  assert.equal((await upload()).groupNotice, undefined);
  assert.equal(sent.length, 3);
});

test('unconfirmed daily group delivery past the UUID window stays visible and is never posted again', async () => {
  const storage = memoryStorage();
  let at = now(), calls = 0;
  const config = { storage, now: () => at, logger: {}, readSyncConfig: () => ({ notify: { feishu: { dailyChatId: 'oc_daily' } } }),
    async sendFeishuGroupText() { calls++; throw Error('回执超时'); } };
  const receipt = { version: 'v1', target: 'daily', confirmedFields: {} };
  const notice = createDailyGroupNotice(config);
  await notice(oldOwner, day, receipt);
  assert.equal(notice.status(oldOwner.id, day, receipt.version), 'pending');
  at += 60 * 60000;
  await notice.retry(() => false, () => receipt);
  assert.equal(notice.status(oldOwner.id, day, receipt.version), 'failed');
  await notice(oldOwner, day, receipt);
  assert.equal(calls, 1);
});
