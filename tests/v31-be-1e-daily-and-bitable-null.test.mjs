import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { once } from 'node:events';
import { request } from 'node:http';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { offlineDailyUpload } from './fixtures/daily-upload-offline.mjs';
import { createAiTableFill, aiTableUpdateFields } from '../sales-inbox/ai-table-fill.mjs';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { dailyAccountDirectory, dailyAccountId } from '../sales-inbox/daily-accounts.mjs';
import { createDailyChanges } from '../sales-inbox/daily-changes.mjs';
import { dailyUploadFields } from '../sales-inbox/daily-upload.mjs';
import { businessDate, createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const day = '2026-12-10';
const instant = (date, time) => date + 'T' + time + '+08:00';
const details = 'view=deal-details&date=' + day;
const zero = { sales: 0, payments: 0, saleAmount: 0, paymentAmount: 0 };

function team(f, name) {
  const identity = { tenantKey: 'tenant', appId: 'app', openId: 'ou_' + name, name, userId: name };
  const cookie = f.accounts.loginCompanyFeishu(identity, identity).headers.get('set-cookie').split(';')[0];
  return async (query, status = 200) => {
    const url = new URL('https://offline.example/sales/team-api/daily?' + query);
    const res = await f.core.routes.get('/sales/team-api')(new Request(url, { headers: { origin: url.origin, cookie } }));
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  };
}

test('真实团队入口按确认号和团队过滤，交接不转业绩，22 点边界和分币与工作号预览一致', async t => {
  const f = fixture(t), west = f.employee('west', 'sales_rep');
  f.write(db => {
    // The first deal is registered at the start of the business day.
    db.prepare('UPDATE employee_wecom_accounts SET bound_at=? WHERE corp_id=?').run(instant('2026-12-09','22:00:00'),f.corp);
    const update = db.prepare('UPDATE people_access SET teams=? WHERE person_id=?');
    for (const person of [f.seller, f.manager]) update.run('["east"]', person.id);
    update.run('["west"]', west.id);
  });
  const supervisor = team(f, 'supervisor'), admin = team(f, 'admin');
  const a = dailyAccountId(f.corp, 'seller'), b = dailyAccountId(f.corp, 'west');
  const id = weComCustomerId(f.corp, 'shared'), outside = weComCustomerId(f.corp, 'westCustomer');
  const self = weComCustomerId(f.corp, 'own'), foreign = weComCustomerId(f.corp, 'foreign');
  f.customer(id, west);
  f.customer(outside, west);
  f.customer(self, f.manager);
  f.customer(foreign, f.seller, { tenantKey: 'foreign' });
  const doc = f.storage.doc('customer-deals');
  const first = { customerId: id, ownerId: f.seller.id, ownerName: '原销售', wecomAccountId: a,
    status: 'confirmed', source: 'manual', date: '2026-11-20', amount: 0.1, paid: 0.1, product: '课程',
    confirmedAt: instant('2026-12-09', '22:00:00'), createdAt: instant('2026-12-09', '21:59:59') };
  doc.set('first', first);
  doc.set('last', { ...first, amount: 0.2, paid: 0.2, confirmedAt: undefined, createdAt: instant(day, '21:59:59') });
  doc.set('tomorrow', { ...first, confirmedAt: instant(day, '22:00:00') });
  doc.set('prior', { ...first, confirmedAt: first.createdAt });
  doc.set('revoked', { ...first, status: 'revoked' });
  doc.set('pending', { ...first, status: 'suggested' });
  doc.set('unconfirmed', { ...first, confirmedAt: undefined, source: 'ai', createdAt: first.confirmedAt });
  doc.set('outside', { ...first, customerId: outside, ownerId: west.id, wecomAccountId: b, amount: 999 });
  doc.set('foreign', { ...first, customerId: foreign });
  doc.set('own', { ...first, customerId: self, ownerId: f.manager.id, wecomAccountId: undefined, paid: 0 });
  const result = await supervisor(details + '&accountId=' + a);
  assert.deepEqual(result.summary, { sales: 2, payments: 2, saleAmount: 0.3, paymentAmount: 0.3 });
  assert.deepEqual(result.dealDetails.map(d => d.dealId).sort(), ['first', 'last']);
  for (const d of result.dealDetails) {
    assert.deepEqual([d.customerId, d.wecomAccountId, d.confirmedOwnerName, d.currentOwnerName, d.readOnly],
      [id, a, '原销售', 'west', true]);
  }
  const all = await supervisor(details);
  assert.equal(all.accountId, null);
  assert.deepEqual(all.summary, { sales: 3, payments: 2, saleAmount: 0.4, paymentAmount: 0.3 });
  assert.equal(all.dealDetails.find(d => d.dealId === 'own').readOnly, false);
  assert.equal(f.storage.read(db => db.prepare('SELECT count(*) n FROM customer_view_audit WHERE customer_id=?').get(id)).n, 1);
  const recent = await supervisor('view=deals');
  assert.ok(recent.recent.some(row => row.id === 'first'));
  assert.ok(!recent.recent.some(row => row.id === 'outside'));
  const preview = await supervisor('view=personnel-preview&date=' + day);
  for (const [key, value] of Object.entries(all.summary)) assert.equal(preview.totals[key], value, key);
  for (const view of [preview, await supervisor('')]) assert.ok(!view.rows.some(row => row.id === b));
  assert.equal((await admin(details + '&accountId=' + b)).summary.saleAmount, 999);
  await supervisor(details + '&accountId=' + b, 403);
  await team(f, 'seller')(details, 403);
  for (const tail of ['', '&date=2026-02-30', '&date=2026-12-11', '&date=' + day + '&accountId=']) {
    await supervisor('view=deal-details' + tail, 400);
  }
  f.advance(12 * 3600000);
  const tomorrow = await team(f, 'supervisor')('view=deal-details&date=2026-12-11');
  assert.deepEqual(tomorrow.dealDetails.map(d => d.dealId), ['tomorrow']);
});

function table(f, { leads, deals, columns, config = {}, error, existing = true }) {
  const writes = [], rows = new Map(), settings = { tenantKey: 'tenant', base: 'mock', table: 'table', ...config };
  if (existing) for (const lead of leads()) rows.set(lead.id, { record_id: 'row-' + lead.id, fields: { 客户编号: lead.id } });
  const app = { async authorized(path, options) {
    assert.equal(f.storage.read(db => db.isTransaction), false);
    if (path.includes('/fields?')) return { data: { items: columns.map(field_name => ({ field_name })), has_more: false } };
    if (path.includes('/records/search?')) return { data: { items: [...rows.values()], has_more: false } };
    const records = options.payload.records;
    writes.push(structuredClone(records));
    if (error) return error(path, records);
    return { data: { records: records.map(({ record_id, fields }) => {
      const id = record_id ? record_id.slice(4) : fields.客户编号;
      const row = { record_id: 'row-' + id, fields: { ...rows.get(id)?.fields, ...fields } };
      rows.set(id, row);
      return row;
    }) } };
  } };
  const start = () => createAiTableFill({ folder: f.folder, load: leads, deals, rowsByIntake: true,
    analysis: { latest: () => null }, readMessages: () => [], feishu: () => app, settings: () => settings, now: f.now, logger: {} });
  return { start, writes, rows, state: () => f.storage.doc('ai-table-fill').get('state') };
}

test('移动登记到撤销最后一笔，受保护总表显式清空，已上传日报十列按同一同步键归零', async t => {
  const f = fixture(t), { storage, now } = f;
  const id = weComCustomerId(f.corp, 'one'), account = dailyAccountId(f.corp, 'seller');
  const { version } = f.customer(id, f.seller, { nextAt: '2026-12-18', nextStep: '联系' });
  const path = 'customers/' + id + '/deals';
  const order = await f.http(path, { body: { version, amount: 0.3, paid: 0.2, requestId: 'paid' } });
  const leads = () => [storage.getCustomer(id).body];
  const deals = createCustomerDeals({ storage, now, dateFor: businessDate });
  const columns = ['客户编号', '负责销售', '从哪来', '加好友时间', '成交日期', '订单金额', '已收金额', '下次跟进日期', '下一步'];
  const remote = table(f, { leads, deals, columns, config: { fieldMap: { 成交金额: '订单金额', 销售定的下一步: '下一步' } } });
  const service = remote.start();
  assert.equal((await service.sync()).written, 1);
  assert.deepEqual(remote.writes[0][0].fields, { 成交日期: Date.parse(instant(day, '00:00:00')),
    订单金额: 0.3, 已收金额: 0.2, 下次跟进日期: null, 下一步: null });
  const dailyUpload = offlineDailyUpload(f.folder), changes = createDailyChanges(storage);
  const daily = createSalesDaily({ storage, loadLeads: leads, deals, now, changes, dailyUpload,
    peopleFor: () => [f.seller], readRecordings: () => [], readDailyConfig: () => ({ autoUpload: true }),
    dailyPeople: () => storage.read(db => dailyAccountDirectory(db, 'tenant', f.corp)) });
  f.advance(12 * 3600000);
  await daily.tick();
  const receipt = () => dailyUpload.receipt(account, day).confirmedFields;
  assert.deepEqual(Object.keys(receipt()).sort(), Object.keys(dailyUploadFields).sort());
  assert.equal(receipt().成交单数, 1);
  assert.equal(receipt().成交金额, 0.3);
  assert.equal(receipt().收款金额, 0.2);
  await f.http(path + '/revoke', { body: { version: order.version, dealId: order.deal.id, requestId: 'undo', reason: '取消' } });
  assert.deepEqual(changes.dirty(), [day]);
  await daily.tick();
  assert.deepEqual([receipt().同步键, receipt().成交单数, receipt().成交金额, receipt().收款金额], [day + '|' + account, 0, 0, 0]);
  assert.deepEqual((await team(f, 'admin')(details + '&accountId=' + account)).summary, zero);
  assert.equal((await service.sync()).written, 1);
  const { record_id, fields } = remote.writes[1][0];
  assert.deepEqual(fields, { 成交日期: null, 订单金额: null, 已收金额: null, 下次跟进日期: null, 下一步: null });
  assert.equal(remote.rows.get(id).fields.订单金额, null);
  const ordered = Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a < b ? -1 : 1));
  const hash = createHash('sha256').update(JSON.stringify([record_id, ordered])).digest('hex').slice(0, 32);
  assert.equal(remote.state().fingerprints[id], hash);
  storage.updateCustomer(id, lead => ({ ...lead, name: '表中没有此列', owner: { ...lead.owner, name: '保护列' } }));
  assert.equal((await remote.start().sync()).written, 0);
  columns.push('客户');
  assert.equal((await remote.start().sync()).written, 1);
  assert.equal(remote.writes.at(-1)[0].fields.客户, '表中没有此列');
});

test('总表字段三态、映射保护、缺列、空投影与新建省略空值', async t => {
  const columns = new Set(['客户编号', '负责销售', '已收金额', '成交日期', '最新跟进', '下一步', '客户来源', '客户身份']);
  const fields = { 客户编号: 'x', 负责销售: null, 已收金额: 0, 成交日期: null, 最新跟进: undefined, 下一步: null,
    未知列: '缺列', 别名: '禁止覆盖', 客户身份: null };
  assert.deepEqual(aiTableUpdateFields(fields, { 别名: '客户来源' }, columns, true), { 已收金额: 0, 成交日期: null, 下一步: null });
  assert.deepEqual(aiTableUpdateFields({ 最新跟进: null }, {}, columns, true), { 最新跟进: null });
  const f = fixture(t), lead = { id: 'local', name: '新建用户', latest: null, nextAt: null };
  const remote = table(f, { leads: () => [lead], columns: [...columns], existing: false });
  await remote.start().basics();
  assert.equal(remote.writes.length, 1);
  assert.ok(Object.values(remote.writes[0][0].fields).every(v => v !== null && v !== undefined));
});

test('元数据不完整时阻断写入，未知回执不记指纹，重启后禁止自动重发', async t => {
  const f = fixture(t), lead = { id: weComCustomerId(f.corp, 'protected'), nextAt: null };
  const columns = [], leads = () => [lead];
  const remote = table(f, { leads, columns, error: () => ({ data: { records: [{ record_id: 'wrong' }] } }) });
  assert.match((await remote.start().sync()).lastError, /没有有效列/);
  columns.push('客户编号');
  assert.equal((await remote.start().sync()).written, 0);
  assert.equal(remote.writes.length, 0);
  columns.push('下次跟进日期');
  assert.match((await remote.start().sync()).lastError, /编号有误/);
  assert.equal(remote.state().fingerprints[lead.id], undefined);
  assert.match((await remote.start().sync()).lastError, /未获完整确认/);
  assert.equal(remote.writes.length, 1);
});

test('本机 HTTP 网关向 Core 转发客户卡三条路由和团队日报明细，撤销后即时对账', async t => {
  const f = fixture(t), id = weComCustomerId(f.corp, 'throughgateway');
  const { version } = f.customer(id);
  const origin = new URL('https://offline.example');
  const gateway = createSalesGateway({ readConfig: () => ({ origin }), upstream: origin.origin,
    fetchImpl: (url, init) => f.core.routes.get(routeFor(new URL(url).pathname).path)(new Request(url, init)) });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => gateway.close());
  const identity = { tenantKey: 'tenant', appId: 'app', openId: 'ou_admin', name: 'admin', userId: 'admin' };
  const cookie = f.accounts.loginCompanyFeishu(identity, identity).headers.get('set-cookie').split(';')[0];
  const { token } = f.sessions.issue(f.seller.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: f.seller.name });
  const path = '/sales/m-api/customers/' + id + '/deals';
  async function call(url, body) {
    const req = request({ hostname: '127.0.0.1', port: gateway.address().port, agent: false, path: url,
      method: body ? 'POST' : 'GET', headers: { host: origin.host, origin: origin.origin, 'content-type': 'application/json',
        ...(url === path || url === path + '/revoke' ? { authorization: 'Bearer ' + token } : { cookie }) } });
    req.end(JSON.stringify(body));
    const [res] = await once(req, 'response');
    let text = '';
    for await (const chunk of res) text += chunk;
    assert.equal(res.statusCode, 200, text);
    return JSON.parse(text);
  }
  const daily = '/sales/team-api/daily?' + details;
  const result = await call(path, { version, amount: 1, requestId: 'gateway' });
  const view = await call(path);
  assert.equal(view.items[0].id, result.deal.id);
  assert.equal((await call(daily)).dealDetails[0].dealId, result.deal.id);
  await call(path + '/revoke', { version: view.version, dealId: view.items[0].id, requestId: 'reverse', reason: '撤单' });
  assert.deepEqual((await call(daily)).summary, zero);
});

test('总表回执丢失保留旧指纹并冻结，明确未发出的失败仍可重试', async t => {
  const f = fixture(t), lead = { id: weComCustomerId(f.corp, 'retry'), nextAt: '2026-12-11' };
  let mode = 'offline';
  const remote = table(f, { leads: () => [lead], columns: ['客户编号', '下次跟进日期'], error: (_path, records) => {
    if (mode === 'offline') throw Object.assign(new Error('未连接'), { definitelyNotSent: true });
    if (mode === 'unknown') throw new Error('回执丢失');
    return { data: { records } };
  } });
  assert.match((await remote.start().sync()).lastError, /未连接/);
  mode = 'ok';
  assert.equal((await remote.start().sync()).written, 1);
  const mark = remote.state().fingerprints[lead.id];
  mode = 'unknown';
  lead.nextAt = null;
  assert.match((await remote.start().sync()).lastError, /回执丢失/);
  assert.equal(remote.state().fingerprints[lead.id], mark);
  assert.equal((await remote.start().sync()).pending, 1);
  assert.equal(remote.writes.length, 3);
});
