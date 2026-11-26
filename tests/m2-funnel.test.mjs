import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createFunnelLedger } from '../sales-inbox/business-facts.mjs';
import { actorContext } from '../sales-inbox/core/authorization.mjs';
import { createFeishuServices } from '../sales-inbox/core/feishu.mjs';
import { createDailyUpload, dailyUploadFields, dailyFirstResponseFields } from '../sales-inbox/daily-upload.mjs';
import { createCommunicationReviews } from '../sales-inbox/communication-review.mjs';
import { businessDate, createSalesDaily, DailyError } from '../sales-inbox/sales-daily.mjs';
import { createFirstResponse } from '../sales-inbox/first-response.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';

const day = '2026-11-23';
const following = '2026-11-24';
const time = (clock, date = day) => date + 'T' + clock + ':00+08:00';
const former = { id: 'P-m2-test-former', name: '合成销售甲' };
const current = { id: 'P-m2-test-current', name: '合成销售乙' };
const boss = actorContext('P-m2-test-boss', 'admin');
const formerActor = actorContext(former.id, 'sales');
const currentActor = actorContext(current.id, 'sales');

function isolatedFeishu() {
  const resource = JSON.parse(readFileSync(process.env.M2_ISOLATED_FEISHU_FIXTURE, 'utf8'));
  assert.match(resource.base.name, /^M2 isolated daily acceptance /);
  assert.equal(resource.table.name, 'M2 synthetic acceptance');
  const url = new URL(resource.base.url);
  assert.ok(url.hostname.endsWith('.feishu.cn') && url.protocol === 'https:');
  return { table: resource.table.id, url: new URL('?table=' + resource.table.id, url).href,
    callFeishu: createFeishuServices({ env: { APPDATA: process.env.APPDATA, DSH_SALES_FEISHU_BASE_TOKEN: resource.base.base_token } }).callFeishu,
  };
}

function fakeFeishu() {
  const schema = { ...dailyUploadFields, ...dailyFirstResponseFields };
  const rows = new Map();
  return { table: 'tblM2Fixture', url: 'https://fixture.example/base/m2', async callFeishu(action, args) {
    const columns = Object.keys(schema);
    if (action === '+field-list') return { fields: columns.map(name => ({ name, type: schema[name] })) };
    if (action === '+record-upsert') {
      const fields = JSON.parse(args[args.indexOf('--json') + 1]);
      const previous = rows.get(fields.同步键);
      if (previous) assert.equal(args[args.indexOf('--record-id') + 1], previous.id);
      rows.set(fields.同步键, { id: previous?.id ?? 'recFixture' + rows.size, fields });
      return {};
    }
    assert.equal(action, '+record-list');
    const key = JSON.parse(args[args.indexOf('--filter-json') + 1]).conditions[0][2];
    const found = rows.get(key);
    return { fields: columns, record_id_list: found ? [found.id] : [],
      data: found ? [columns.map(name => found.fields[name])] : [] };
  } };
}

test('event-time ownership, delegation, late revisions and personal/team/Feishu readback agree on an isolated snapshot', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'm2-funnel-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const storage = workbenchFor(folder);
  const wecom = { corpId: 'wwM2Only', externalId: 'fixture' };
  const id = weComCustomerId(wecom.corpId, wecom.externalId);
  const lead = { id, owner: former, name: '合成客户', enteredAt: time('09:00'), wecom,
    events: [], messages: [{ from: '我', at: time('09:04'), text: '合成证据' }] };
  const another = { ...lead, id: 'excluded', owner: current, messages: [] };
  const readMessages = item => item.messages;
  const reviews = createCommunicationReviews({ file: join(folder, 'communication-reviews.json'), readMessages, dateFor: businessDate });
  const ledger = createFunnelLedger({ storage, dateFor: businessDate, ErrorType: DailyError });
  const target = process.env.M2_ISOLATED_FEISHU_FIXTURE ? isolatedFeishu() : fakeFeishu();
  const dailyUpload = createDailyUpload({ ...target, file: join(folder, 'personnel-feishu-sync.json'),
    dateFor: businessDate, firstResponseColumns: true });
  const now = () => Date.parse(time('16:00', following));
  const firstResponse = createFirstResponse({ readConfig: () => ({ notify: { enabledAt: time('08:00') } }),
    readLocalEvidence: () => ({ unmatched: new Map(), byTarget: new Map([[JSON.stringify([former.id, id]),
      { matched: true, messages: lead.messages }]]) }), collectionEmployees: () => [], now });
  const daily = createSalesDaily({ loadLeads: () => [lead, another], includeLead: item => item !== another, readMessages,
    peopleFor: () => [former, current], transaction: storage.transaction, communicationReviews: reviews, funnelLedger: ledger,
    firstResponse, dailyUpload, now, dossiers: { view() { assert.fail('cross-scope dossier read'); } }, customerMaster: {} });
  const call = (actor, body, view = 'personnel-preview&date=' + day) => daily(new Request('https://fixture.test/daily?view=' + view,
    body ? { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}), actor);
  const ok = async (actor, body, view) => {
    const response = await call(actor, body, view);
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  const record = (kind, source, extra = {}) => ({ action: 'funnel-fact', id, kind, source, ...extra });
  const preview = await ok(formerActor);
  assert.equal(preview.totals.wechatAdded, 1);
  assert.equal(preview.totals.newLeads, 0);
  assert.deepEqual(preview.coverage.lead, { start: null, missing: true });
  await ok(boss, { action: 'funnel-coverage', kind: 'lead', start: following });
  assert.equal((await call(formerActor, { action: 'funnel-coverage', kind: 'sale', start: day })).status, 403);
  const leadInput = record('lead', { type: 'form', id: 'synthetic-form-1' }, { occurredAt: time('08:00') });
  const { fact: originalLead } = await ok(formerActor, leadInput);
  assert.equal(originalLead.historicalCoverageMissing, true);
  assert.equal(originalLead.coverageStart, following);
  assert.equal((await ok(formerActor, leadInput)).fact.revision, 1);
  assert.equal((await call(formerActor, record('lead', { type: 'wechat-add', id: 'bad-source' }, { occurredAt: time('09:00') }))).status, 400);

  lead.owner = current;
  lead.events.unshift({ type: 'handoff', at: time('13:15'), handoffAt: time('13:00'), fromOwner: former, toOwner: current });
  const raw = await call(formerActor, null, 'customer-dossier&id=' + id);
  assert.equal(raw.status, 403);
  assert.equal((await call(formerActor, null, 'funnel-facts&date=' + day + '&id=' + id)).status, 403);
  assert.deepEqual((await ok(formerActor, null, 'funnel-facts&date=' + day)).events, []);
  const manual = { action: 'communication-confirm', id, date: day, manual: true, decision: 'effective',
    reason: '已核对原销售记录', occurredAt: time('09:45') };
  assert.equal((await call(boss, manual)).status, 403);
  await ok(boss, { ...manual, onBehalfOf: current.id });
  const event = reviews.load()[day + '|' + id].businessEvents[0];
  assert.deepEqual([event.realActorId, event.by, event.onBehalfOf, event.businessOwner], [boss.realActorId, boss.realActorId, current.id, former.id]);

  const purchase = { opportunityId: 'synthetic-offer-1', occurredAt: time('10:00'), leadEventId: originalLead.eventId };
  const sale = (await ok(boss, record('sale', { type: 'contract', id: 'synthetic-contract' }, { ...purchase, onBehalfOf: current.id }))).fact;
  const payment = (await ok(currentActor, record('payment', { type: 'payment', id: 'synthetic-payment' }, purchase))).fact;
  assert.equal(sale.businessOwner, former.id);
  assert.equal(payment.verifiedAt, new Date(now()).toISOString());
  assert.equal((await call(formerActor, record('sale', { type: 'contract', id: 'forbidden' }, purchase))).status, 403);

  async function compare() {
    const personal = await ok(formerActor);
    const team = await ok(boss);
    const reportRow = personal.rows[0];
    assert.deepEqual(reportRow, team.rows.find(row => row.id === former.id));
    assert.deepEqual(personal.activity[0].firstResponse, team.activity.find(row => row.id === former.id).firstResponse);
    assert.equal(personal.reviews.length, 0);
    assert.equal(team.reviews[0].confirmation.businessOwner, former.id);
    assert.equal(personal.totals.communicationConfirmed, 1);
    assert.equal((await ok(currentActor)).totals.communicationConfirmed, 0);
    assert.equal(personal.leadCohort.added, 1);
    const { receipt } = await ok(formerActor, { action: 'daily-upload', date: day });
    assert.deepEqual({ ...receipt.confirmedFields, 统计日期: businessDate(receipt.confirmedFields.统计日期) }, {
      同步键: day + '|' + former.id, 销售: former.name, 统计日期: day,
      成功加微: reportRow.wechatAdded, 有效沟通: reportRow.communicationConfirmed, 预约: reportRow.appointmentConfirmed,
      实际完成诊断: reportRow.diagnosisConfirmed, 新增线索: reportRow.newLeads, 成交: reportRow.sales, 付款: reportRow.payments,
      退款: reportRow.refunds, 事实版本: reportRow.factVersion, 跟进记录: 0, 电话客户: 0, 统计状态: '已核', 待核及复核: 0,
      来源说明: '新增线索缺来源（覆盖自 2026-11-24）；成交缺来源（覆盖自 未登记）；付款缺来源（覆盖自 未登记）',
      已首响数: 1, 平均首响分钟: 4, 首响中位分钟: 4, 首响超时数: 0, 首响未知数: 0,
      首响进线批次: 1, 首响接管批次: 0, 首响按时批次: 1, 首响未达标批次: 0,
    });
    return { receipt, reportRow };
  }
  const first = await compare();
  assert.deepEqual([first.reportRow.newLeads, first.reportRow.sales, first.reportRow.payments], [1, 1, 1]);
  const lateContract = record('sale', { type: 'contract', id: 'synthetic-contract-revised' }, {
    ...purchase, eventId: sale.eventId, operation: 'revise', revision: 1, occurredAt: time('10:25'), reason: '迟到签署凭证校正成交时刻',
  });
  const revisedSale = (await ok(currentActor, lateContract)).fact;
  assert.equal(revisedSale.businessOwner, former.id);
  assert.deepEqual(revisedSale.changes.occurredAt, {
    from: new Date(purchase.occurredAt).toISOString(), to: new Date(lateContract.occurredAt).toISOString(),
  });
  assert.equal((await call(currentActor, { ...lateContract, occurredAt: time('10:45') })).status, 409);

  const refund = record('payment', { type: 'payment', id: 'synthetic-refund' }, {
    opportunityId: purchase.opportunityId, eventId: payment.eventId, revision: 1,
    operation: 'refund', adjustmentAt: time('11:00', following), reason: '已核对退款凭证',
  });
  const refunded = (await ok(currentActor, refund)).fact;
  assert.deepEqual(refunded.changes.status, { from: 'confirmed', to: 'refunded' });
  assert.equal((await ok(currentActor, refund)).fact.revision, 2);
  assert.equal((await ok(formerActor, null, 'personnel-preview&date=' + following)).totals.refunds, 1);
  const revoked = (await ok(currentActor, record('sale', { type: 'contract', id: 'synthetic-cancellation' }, {
    ...purchase, eventId: sale.eventId, operation: 'revoke', revision: 2, reason: '合同撤销',
  }))).fact;
  assert.equal(revoked.businessOwner, former.id);
  assert.equal(revoked.changes.status.to, 'revoked');
  assert.equal((await ok(formerActor)).activity[0].syncState, 'updated');
  const revised = await compare();
  assert.equal(revised.receipt.recordId, first.receipt.recordId);
  assert.notEqual(revised.receipt.version, first.receipt.version);
  assert.equal(revised.reportRow.sales, 0);
  assert.equal(ledger.read().histories.find(history => history[0].eventId === payment.eventId).length, 2);
  const { events } = await ok(currentActor, null, 'funnel-facts&date=' + day + '&id=' + id);
  assert.deepEqual(events.find(history => history[0].eventId === sale.eventId).map(row => row.status), ['confirmed', 'confirmed', 'revoked']);
  if (process.env.M2_ISOLATED_FEISHU_FIXTURE) t.diagnostic('Verified 26 fields on ' + revised.receipt.url);
});
