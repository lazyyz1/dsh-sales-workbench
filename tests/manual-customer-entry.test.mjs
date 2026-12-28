import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { localRequest, writeResponse } from '../sales-inbox/node-http.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { aiTableOutputColumns } from '../sales-inbox/ai-table-fill.mjs';
import { createManualCustomerNotices } from '../sales-inbox/manual-customer-notices.mjs';
import { revokeMobilePerson } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { activeStreamsFor } from '../sales-inbox/modules/auth/active-streams.mjs';
import { createFeishuServices } from '../sales-inbox/core/feishu.mjs';
import { collectSalesBoardV2Signals } from '../sales-inbox/platform/boss-board-v2-signals.mjs';
import { dailyInputs, dailyPreview, dailyWindow } from '../sales-inbox/daily-metrics.mjs';
import { checkEvidenceScope } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { isManualCustomerId, manualCustomerId, isManualCustomer, weComCustomerId } from '../sales-inbox/modules/shared/contracts.mjs';

const full = { name: ' 王老师 ', organization: '青山学院', contact: 'example123', sourceNote: '春季展会' };
const publicOrigin = 'https://sales.example.org';
const env = { DSH_SALES_FEISHU_APP_ID: 'cli_fixture', DSH_SALES_FEISHU_APP_SECRET: 'fixture',
  DSH_SALES_TABLE_ROWS_BY_INTAKE: '1' };

async function setup(t, options = {}) {
  const f = fixture(t, { publicOrigin, ...options });
  if (options.at) f.advance(Date.parse(options.at) - f.now());
  const server = createServer(async (req, res) => {
    try {
      const request = localRequest(req);
      const spec = routeFor(new URL(request.url).pathname);
      await writeResponse(res, await f.core.routes.get(spec.path)(request), req.method);
    } catch (error) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: error.stack }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/sales/m-api/customers';
  const token = (person, sessionKind = 'sales_wecom') => f.sessions.issue(person.id, sessionKind === 'sales_wecom'
    ? { sessionKind, corpId: f.corp, userId: person.name } : { sessionKind }).token;
  const seller = token(f.seller);
  async function call(path = '', { auth = seller, body, raw, type, method = body || raw ? 'POST' : 'GET', status = 200 } = {}) {
    const response = await fetch(url + path, { method, headers: { authorization: 'Bearer ' + auth,
      ...(body || type ? { 'content-type': type || 'application/json' } : {}) }, body: raw ?? JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, path + ' ' + JSON.stringify(data));
    return data;
  }
  const create = (body, auth, status = 201) => call('', { body, auth, status });
  const remove = (id, status = 200, auth, body) => call('/' + id, { method: 'DELETE', status, auth, body });
  function daily(date) {
    const window = dailyWindow(date);
    return f.storage.read(db => dailyPreview({ date, window, people: [f.seller, f.manager],
      leads: f.storage.listCustomers().map(row => row.body), ...dailyInputs(db, 'tenant', window.start, window.end) }));
  }
  return { ...f, token, call, create, remove, daily };
}

test('手动标记、主绑定、独立名称、列表检索及重复请求', async t => {
  const f = await setup(t);
  const basic = await f.create({ name: '客户甲' });
  const { customer, access, canEdit, readOnly, feishuNotice } = await f.create({ ...full, idempotencyKey: 'abc' });
  assert.match(customer.id, /^MANUAL-[a-f0-9]{24}$/);
  assert.ok(isManualCustomerId(customer.id));
  assert.notEqual(basic.customer.id, customer.id);
  assert.equal(customer.name, '王老师');
  assert.equal(customer.manualEntry, true);
  assert.equal(customer.organization, full.organization);
  assert.equal(customer.contact, full.contact);
  assert.equal(customer.sourceNote, full.sourceNote);
  assert.ok(access.actions.deleteManualCustomer && access.actions.uploadScreenshot && access.actions.coach && canEdit && !readOnly);
  assert.deepEqual(feishuNotice, { queued: false, chatConfigured: false });
  const lead = f.storage.getCustomer(customer.id).body;
  assert.ok(isManualCustomer(lead));
  assert.equal(lead.initialOwnerId, f.seller.id);
  assert.equal(lead.wecom.memberId, 'seller');
  assert.equal(lead.wecom.externalId, null);
  assert.equal(lead.crmV2.stage, 'new');
  assert.equal(lead.events[0].source, 'manual');
  assert.equal((await f.call()).items.length, 2);
  for (const term of Object.values(full)) {
    for (const filter of ['', '&planBucket=all']) {
      const { items } = await f.call('?q=' + encodeURIComponent(term.trim()) + filter);
      assert.deepEqual(items.map(x => x.id), [customer.id]);
      assert.equal(items[0].organization, full.organization);
    }
  }
  assert.equal((await f.create({ ...full, idempotencyKey: 'abc' })).customer.id, customer.id);
  assert.equal((await f.create({ name: '其他', idempotencyKey: 'abc' }, undefined, 409)).code, 'IDEMPOTENCY_KEY_REUSED');
  assert.equal(f.storage.listCustomers().length, 2);
});

test('字段白名单、长度及每人滚动一分钟限额', async t => {
  const f = await setup(t);
  for (const body of [{}, { name: ' ' }, { name: 'a'.repeat(61) }, { ...full, id: manualCustomerId() },
    { ...full, manualEntry: {} }, { ...full, organization: 'x'.repeat(81) }, { ...full, contact: 123 },
    { ...full, sourceNote: 'x'.repeat(301) }, { ...full, idempotencyKey: '' }, { ...full, idempotencyKey: 'x'.repeat(129) }])
    assert.equal((await f.create(body, undefined, 400)).code, 'INVALID_ARGUMENT');
  for (let i = 0; i < 20; i++) await f.create({ name: '客户' + i });
  assert.equal((await f.create(full, undefined, 429)).code, 'RATE_LIMITED');
  await f.create(full, f.token(f.manager));
  f.advance(60_000);
  await f.create(full);
});

test('同事只读、老板禁止写入、冲突租户不可见', async t => {
  const f = await setup(t);
  const boss = f.token(f.boss, 'boss_feishu'), other = f.token(f.manager);
  const { customer: { id } } = await f.create({ ...full, sourceNote: '预算 37500 元' });
  await f.create(full, boss, 403);
  await f.remove(id, 403, boss);
  assert.equal((await f.call('', { auth: other })).items.length, 0);
  const [item] = (await f.call('?scope=all', { auth: other })).items;
  assert.equal(item.id, id);
  assert.equal(item.sourceNote, '［受限］');
  assert.equal((await f.call('?scope=all&q=37500', { auth: other })).items.length, 0);
  assert.ok(item.readOnly && !item.access.actions.deleteManualCustomer);
  assert.equal((await f.remove(id, 403, other)).code, 'READ_ONLY');
  const foreignOwner = f.employee('outside', 'sales_rep', 'foreign', 'externalCorp');
  f.storage.updateCustomer(id, lead => ({ ...lead, owner: { id: foreignOwner.id } }));
  await f.remove(id, 404);
  f.storage.updateCustomer(id, lead => ({ ...lead, owner: { id: f.seller.id }, tenantKey: 'foreign' }));
  await f.call('/' + id, { status: 404 });
  assert.equal((await f.remove(id, 404)).code, 'CUSTOMER_NOT_FOUND');
  assert.ok(f.storage.getCustomer(id));
});

test('撤权后删除隐藏客户存在性，不返回版本', async t => {
  const f = await setup(t);
  const { customer: { id } } = await f.create(full);
  revokeMobilePerson(f.storage, f.seller.id);
  const result = await f.remove(id + '?version=999', 404);
  assert.equal(result.code, 'CUSTOMER_NOT_FOUND');
  assert.equal(result.version, undefined);
  assert.ok(f.storage.getCustomer(id));
});

test('纯飞书销售无工作号也可添加、读取、速记、删除，截图仍要求绑定', async t => {
  const f = await setup(t);
  const person = f.directory.login({ userId: 'unbound', appId: 'app', tenantKey: 'tenant', openId: 'ou_unbound', name: '无绑定' });
  f.office.employeeRoles[person.id] = { sales: 'sales' };
  f.office.salesGovernance = { tenantKey: 'tenant' };
  f.office.singleReception = { enabled: true, employeeIds: [person.id] };
  const auth = f.token(person, 'sales_feishu');
  const { customer, version } = await f.create(full, auth);
  const day = dailyWindow('2026-12-10');
  const report = f.storage.read(db => dailyPreview({ date: '2026-12-10', window: day, people: [person],
    leads: [f.storage.getCustomer(customer.id).body], ...dailyInputs(db, 'tenant', day.start, day.end) }));
  assert.equal(report.rows[0].wechatAdded, 1);
  assert.equal(report.totals.wechatAdded, 1);
  assert.match(customer.wecom.corpId, /^manual-[a-f0-9]{16}$/);
  assert.equal(customer.access.actions.uploadScreenshot, false);
  const path = '/' + customer.id;
  assert.equal((await f.call(path, { auth })).canEdit, true);
  await f.call(path + '/quick-note', { auth, body: { version, text: '已沟通' } });
  await f.remove(customer.id, 200, auth);
});

test('企微、M1、历史、未迁移、伪造标记和外部联系人均不可删除', async t => {
  const f = await setup(t);
  for (const [id, extra] of [[weComCustomerId(f.corp, 'wx'), {}], [weComCustomerId(f.corp, 'm1'), { manualEntry: { origin: 'manual' } }],
    ['local-wecom-import', {}], ['history', {}], [manualCustomerId(), { wecom: { corpId: f.corp } }],
    [manualCustomerId(), { manualEntry: { origin: 'manual' } }]]) {
    f.customer(id, f.seller, extra);
    if (id === 'history') f.storage.updateCustomer(id, lead => ({ ...lead, crmV2: null }), { crmV2Written: true });
    const before = f.storage.getCustomer(id);
    assert.equal((await f.call('/' + id)).access.actions.deleteManualCustomer, false);
    assert.equal((await f.remove(id + '?version=999', 403)).code, 'MANUAL_CUSTOMER_ONLY');
    assert.throws(() => f.storage.deleteCustomer(id));
    assert.deepEqual(f.storage.getCustomer(id), before);
  }
});

test('成交保护先于版本冲突，撤销后可按版本删除并清理成交回执', async t => {
  const f = await setup(t);
  const { customer: { id }, version } = await f.create(full);
  const path = '/' + id + '/deals';
  const sale = await f.call(path, { body: { version, amount: 100, paid: 50, date: '2026-12-10', requestId: 'sale' } });
  assert.equal((await f.remove(id + '?version=999', 409)).code, 'ACTIVE_DEAL_BLOCKS_DELETE');
  const revoked = await f.call(path + '/revoke', { body: { version: sale.version, dealId: sale.deal.id, reason: '误录', requestId: 'undo' } });
  assert.equal((await f.remove(id, 409, undefined, { version })).code, 'VERSION_CONFLICT');
  assert.deepEqual(await f.remove(id + '?version=' + revoked.version), { deleted: true, id });
  for (const ns of ['customer-deals', 'mobile-deal-receipts', 'mobile-deal-revoke-receipts']) assert.deepEqual(f.storage.doc(ns).entries(), []);
});

test('22点切日、归原录入人、速记及删除后日报重算', async t => {
  const f = await setup(t, { at: '2026-12-10T14:00:00Z' });
  const { customer: { id }, version } = await f.create(full);
  assert.equal(f.daily('2026-12-10').totals.wechatAdded, 0);
  const daily = () => f.daily('2026-12-11');
  assert.equal(daily().rows[0].wechatAdded, 1);
  assert.equal(daily().totals.wechatAdded, 1);
  assert.equal(daily().acquisitions.first, 1);
  const board = { storage: f.storage, tenantKey: 'tenant', at: f.now(), dates: ['2026-12-11'],
    scoped: () => true, accounts: f.accounts, companyRollup: true };
  assert.equal(collectSalesBoardV2Signals(board).companyTotals.wechatAdded, 1);
  assert.equal(collectSalesBoardV2Signals({ ...board, onCohortWinner: () => assert.fail('不能混入M1') }).acquisitions.daily, 0);
  assert.equal(daily().acquisitions.unknownFirst, 0);
  assert.equal(daily().totals.communicationConfirmed, 0);
  await f.call('/' + id + '/quick-note', { body: { version, text: '已跟进', idempotencyKey: 'note' } });
  assert.equal(daily().totals.communicationConfirmed, 1);
  f.storage.updateCustomer(id, lead => ({ ...lead, owner: { id: f.manager.id, name: '接手人' } }));
  assert.equal(daily().rows[0].wechatAdded, 1);
  await f.remove(id, 200, f.token(f.manager));
  assert.equal(daily().totals.wechatAdded, 0);
  assert.equal(daily().totals.communicationConfirmed, 0);
  assert.equal(f.storage.doc('quick-note-receipts').entries().some(([key]) => key.includes(id)), false);
});

test('真实截图确认、录音、证据与计划清理，删除后无列表和详情，不误删邻户', async t => {
  const f = await setup(t, { screenshotFetch: async () => Response.json({ choices: [{ message: { content: JSON.stringify({
    chatPartnerTitle: '客户', messages: [{ direction: 'incoming', imageIndex: 0, content: '方便周六沟通吗' }],
  }) } }] }) });
  const { customer: { id } } = await f.create({ name: '客户' });
  checkEvidenceScope('tenant', f.corp, id);
  assert.throws(() => checkEvidenceScope('tenant', f.corp, id + 'x'));
  const path = '/' + id;
  const form = new FormData();
  form.append('images', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'image.png');
  const batch = await f.call(path + '/screenshots', { raw: form });
  await f.call(path + '/screenshots/confirm', { body: { pendingBatchId: batch.pendingBatchId,
    ...(batch.highRisk && { highRiskConfirmed: true, riskVersion: batch.riskVersion, confirmationSchema: 2,
      messages: batch.messages.map(row => ({ ...row, sourceIndex: row.index })) }) } });
  assert.equal(f.daily('2026-12-10').totals.communicationConfirmed, 1);
  const wav = Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000', 'hex'), Buffer.alloc(16000)]);
  await f.call(path + '/recordings?extension=wav', { raw: wav, type: 'audio/wav', status: 202 });
  const evidence = await f.call(path + '/evidence');
  assert.equal(evidence.messages.length, 1);
  assert.equal(evidence.recordings.length, 1);
  assert.equal(f.daily('2026-12-10').totals.phoneCalls, 1);
  const { customer: other } = await f.create({ name: '邻户' });
  const plans = f.storage.doc('a-followup-plans-v1');
  const planKey = value => JSON.stringify(['tenant', f.corp, value]);
  plans.set(planKey(id), []);
  plans.set(planKey(other.id), [{ title: id }]);
  f.storage.doc('customer-followup-bindings').set(id + '|target', { owner: f.seller.id });
  await f.remove(id);
  assert.equal(plans.get(planKey(id)), undefined);
  assert.equal(plans.get(planKey(other.id))[0].title, id);
  assert.equal(f.storage.doc('customer-followup-bindings').get(id + '|target'), undefined);
  assert.deepEqual((await f.call()).items.map(row => row.id), [other.id]);
  await f.call(path, { status: 404 });
  await f.remove(id, 404);
  await f.call(path + '/evidence', { status: 404 });
  for (const table of ['evidence_messages','confirmed_screenshot_batches','pending_screenshot_batches','phone_recordings','audio_transcription_jobs'])
    assert.equal(f.storage.read(db => db.prepare('SELECT count(*) n FROM ' + table + ' WHERE customer_id=?').get(id).n), 0, table);
  assert.equal(f.daily('2026-12-10').totals.phoneCalls, 0);
});

async function until(check) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await delay(20);
  }
  assert.fail('异步任务未按时完成');
}

async function feishu(t, { waitCreate, failSend = false, failTable = false, failDelete = false } = {}) {
  const requests = [];
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    const payload = init.body && JSON.parse(init.body);
    requests.push({ path, payload, method: init.method, transaction: f.storage.read(db => db.isTransaction) });
    const success = data => Response.json({ code: 0, data });
    if (path.endsWith('/internal')) return Response.json({ code: 0, tenant_access_token: 'fixture', expire: 7200 });
    if (path.endsWith('/fields')) return success({ items: aiTableOutputColumns.map(field_name => ({ field_name })), has_more: false });
    if (path.endsWith('/search')) return failTable ? Response.json({ code: 1001 }) : success({ items: [], has_more: false });
    if (path.endsWith('/batch_create')) {
      await waitCreate;
      return success({ records: [{ record_id: 'rec_fixture' }] });
    }
    if (path.endsWith('/messages')) {
      if (failSend) { failSend = false; return Response.json({ code: 1001 }); }
      return success({ message_id: 'om_sent', chat_id: payload.receive_id });
    }
    if (init.method === 'DELETE' && failDelete) return Response.json({ code: 1001 });
    if (init.method === 'DELETE') return success({ deleted: true, record_id: 'rec_fixture' });
    throw new Error('unexpected simulated endpoint: ' + path);
  };
  const f = await setup(t, { env: { ...env }, screenshotFetch: fetchImpl, feishuTargets: { tenantKey: 'tenant',
    groups: { newFriend: 'oc_sales' }, aiTable: { enabled: true, base: 'baseTest', table: 'tblTest', at: '18:30' } } });
  const calls = suffix => requests.filter(row => row.path.endsWith(suffix));
  const notice = id => f.storage.doc('manual-customer-notices').get(id);
  return { ...f, requests, calls, notice, fetchImpl };
}

test('提交后飞书建行和群卡片，重复提交只发一次，删除清空总表索引', async t => {
  const f = await feishu(t);
  const body = { ...full, idempotencyKey: 'request' };
  const { customer: { id }, feishuNotice } = await f.create(body);
  assert.deepEqual(feishuNotice, { queued: true, chatConfigured: true });
  await until(() => f.notice(id)?.status === 'sent');
  await f.create(body);
  const [create] = f.calls('/batch_create');
  assert.equal(f.calls('/batch_create').length, 1);
  const fields = create.payload.records[0].fields;
  assert.equal(fields.客户编号, id);
  assert.equal(fields.客户, '王老师 · 青山学院');
  assert.equal(fields.负责销售, 'seller');
  assert.equal(fields.从哪来, '手动添加 · 春季展会');
  assert.ok(fields.等级 && fields.跟进状态 && fields.加好友时间);
  assert.equal(f.calls('/messages').length, 1);
  const { receive_id, msg_type, content } = f.calls('/messages')[0].payload;
  assert.equal(receive_id, 'oc_sales');
  assert.equal(msg_type, 'interactive');
  const card = JSON.parse(content);
  assert.equal(card.schema, '2.0');
  assert.equal(card.header.title.content, '客资进入 · 手动添加');
  assert.ok(!content.includes('"tag":"div"'), 'Feishu Card 2.0 must not emit legacy div blocks');
  for (const value of ['负责销售','seller','客户称呼','王老师','<at id=all></at>',publicOrigin + '/sales/m/c/' + id,
    '查看客户总表','record=rec_fixture',full.organization,full.contact,full.sourceNote]) assert.ok(content.includes(value), value);
  await f.remove(id);
  await until(() => f.calls('/records/rec_fixture').length > 0);
  assert.equal(f.calls('/records/rec_fixture')[0].method, 'DELETE');
  await until(() => !JSON.stringify(f.storage.doc('ai-table-fill').entries()).includes(id));
  assert.ok(f.requests.every(r => !r.transaction));
});

test('飞书短暂失败后重启投递器，tick 用原 UUID 重试，总表失败仍发卡', async t => {
  const f = await feishu(t, { failSend: true, failTable: true });
  const { customer: { id } } = await f.create(full);
  await until(() => f.notice(id)?.lastError);
  assert.equal(f.notice(id).status, 'pending');
  const { sendFeishuGroupText } = createFeishuServices({ env, now: f.now, fetchImpl: f.fetchImpl });
  const worker = createManualCustomerNotices({ storage: f.storage, now: f.now, sendFeishuGroupText,
    workbenchOrigin: () => '', businessLines: { chatFor: () => 'oc_sales' },
    aiTable: { recordUrl: () => '', basics: () => {} } });
  f.advance(60_000);
  await Promise.all([worker.tick(), worker.tick()]);
  assert.equal(f.notice(id).messageId, 'om_sent');
  assert.equal(f.notice(id).status, 'sent');
  const messages = f.calls('/messages');
  assert.equal(messages.length, 2);
  assert.ok(messages[0].payload.uuid);
  assert.equal(messages[0].payload.uuid, messages[1].payload.uuid);
  assert.ok(!messages[1].payload.content.includes('打开销售工作台'));
});

test('删除抢在建行回执之前，取消播报并清理迟到的行', async t => {
  const gate = Promise.withResolvers();
  const f = await feishu(t, { waitCreate: gate.promise });
  const { customer: { id } } = await f.create(full);
  await until(() => f.calls('/batch_create').length);
  try { await f.remove(id); } finally { gate.resolve(); }
  await until(() => f.calls('/records/rec_fixture').length);
  assert.equal(f.notice(id), undefined);
  assert.equal(f.calls('/messages').length, 0);
});

test('粘贴触发事实和私人复盘，模拟军师流及历史在删除后清理', async t => {
  const f = await setup(t, { customerFacts: { mode: 'on' },
    env: { DEEPSEEK_API_KEY: 'fixture', DSH_SALES_PRIVATE_REVIEW: '1' },
    screenshotFetch: async (_url, init) => {
      const context = JSON.parse(JSON.parse(init.body).messages[1].content);
      const value = context.mode === 'understanding' ? { query: '', products: [], all: false, price: false,
        draft: false, custom: false, discovery: false, objection: false } : { text: '先了解需求。', refs: [], drafts: [] };
      const data = JSON.stringify({ choices: [{ delta: { content: JSON.stringify(value) } }] });
      return new Response('data: ' + data + '\n\ndata: [DONE]\n\n');
    } });
  f.office.employeeRoles[f.seller.id] = { sales: 'sales' };
  const { customer: { id }, version } = await f.create(full);
  await f.call('/' + id + '/quick-note', { body: { version, source: 'paste', text: '客户说周末可以再沟通。' } });
  await f.call('/' + id + '/profile');
  const path = '/sales/m-api/coach/chat';
  const res = await f.core.routes.get(path)(new Request(publicOrigin + path, { method: 'POST',
    headers: { authorization: 'Bearer ' + f.token(f.seller), 'content-type': 'application/json' },
    body: JSON.stringify({ customerId: id, requestId: 'ask', question: '下次如何跟进？' }) }));
  const stream = await res.text();
  assert.equal(res.status, 200, stream);
  assert.match(stream, /event: answer/);
  const related = () => f.storage.read(db => ['customer_fact_segments', 'sales_private_reviews', 'coach_chat_turns']
    .map(table => db.prepare('SELECT count(*) n FROM ' + table + ' WHERE ' +
      (table === 'customer_fact_segments' ? 'customer' : 'customer_id') + '=?').get(id).n));
  assert.ok(related().every(Boolean), JSON.stringify(related()));
  const live = activeStreamsFor(f.storage).register({ personId: f.seller.id, tokenHash: 'synthetic', customerId: id });
  await f.remove(id);
  assert.equal(live.signal.reason, 'CUSTOMER_ACCESS_REVOKED');
  assert.deepEqual(related(), [0, 0, 0]);
});

test('禁用外发、事务回滚和已删除的待发项均不发送', async t => {
  const f = await setup(t);
  const { customer: { id } } = await f.create(full);
  const lead = f.storage.getCustomer(id).body;
  const calls = [];
  let disabled = true;
  const notices = createManualCustomerNotices({ storage: f.storage, now: f.now, disabled: () => disabled,
    businessLines: { chatFor: () => 'oc_business' }, workbenchOrigin: () => '',
    aiTable: { recordUrl: () => '', basics: () => calls.push('table'), deleteRow: () => calls.push('delete') },
    sendFeishuGroupText: () => calls.push('send') });
  assert.equal(notices.enqueue(lead).queued, false);
  notices.deleted(id);
  await notices.tick();
  disabled = false;
  assert.throws(() => f.storage.transaction(() => {
    notices.enqueue(lead);
    throw Error('rollback');
  }), /rollback/);
  const ledger = f.storage.doc('manual-customer-notices');
  assert.equal(ledger.get(id).status, 'skipped');
  const queued = { ...ledger.get(id), status: 'pending', nextAttemptAt: f.now() };
  await f.remove(id);
  ledger.set(id, queued);
  await notices.tick();
  assert.deepEqual(calls, []);
  assert.equal(ledger.get(id), undefined);
});

test('独立电脑网关透传无号销售的父会话、版本请求体和空 DELETE', async t => {
  const f = await createSalesFixture(t);
  const cookie = f.cookies.unbound;
  const { token, sessionKind } = await f.issue(cookie);
  assert.equal(sessionKind, 'sales_pc');
  const root = '/sales/m-api/customers';
  const created = await f.send(root, cookie, full, { token });
  const data = await created.json();
  assert.equal(created.status, 201, JSON.stringify(data));
  const path = root + '/' + data.customer.id;
  const options = { token, method: 'DELETE' };
  const conflict = await f.send(path, cookie, { version: data.version + 1 }, options);
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, 'VERSION_CONFLICT');
  const success = await f.send(path, cookie, undefined, options);
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { deleted: true, id: data.customer.id });
  assert.equal(f.stats.external, 0);
  assert.equal(f.stats.model, 0);
});

test('飞书删行失败仅清理本地索引，不影响已提交的删除', async t => {
  const f = await feishu(t, { failDelete: true });
  const { customer: { id }, version } = await f.create(full);
  await until(() => f.notice(id)?.status === 'sent');
  assert.deepEqual(await f.remove(id, 200, undefined, { version }), { deleted: true, id });
  await until(() => f.calls('/records/rec_fixture').length && !JSON.stringify(f.storage.doc('ai-table-fill').entries()).includes(id));
  assert.equal(f.storage.getCustomer(id), undefined);
});

test('业务线群优先，辅助表报错整体回滚', async t => {
  const f = await setup(t);
  const { customer: { id } } = await f.create(full);
  const record = f.storage.getCustomer(id);
  const messages = [];
  const notices = createManualCustomerNotices({ storage: f.storage, now: f.now,
    businessLines: { chatFor: owner => owner === f.seller.id ? 'oc_line' : '' },
    feishuTargets: { group: () => 'oc_default' }, readSyncConfig: () => ({}),
    workbenchOrigin: () => '', aiTable: { recordUrl: () => '', basics: () => {} },
    sendFeishuGroupText: message => { messages.push(message); return 'om_line'; } });
  f.storage.transaction(() => notices.enqueue(record.body));
  const ledger = f.storage.doc('manual-customer-notices');
  await until(() => ledger.get(id)?.status === 'sent');
  assert.deepEqual(messages.map(m => m.chatId), ['oc_line']);
  f.write(db => db.exec(`CREATE TRIGGER fail_delete BEFORE DELETE ON documents
    WHEN OLD.namespace='manual-customer-notices' BEGIN SELECT RAISE(ABORT,'rollback'); END`));
  assert.throws(() => f.storage.deleteCustomer(id), /rollback/);
  assert.deepEqual(f.storage.getCustomer(id), record);
  assert.equal(ledger.get(id).messageId, 'om_line');
});
