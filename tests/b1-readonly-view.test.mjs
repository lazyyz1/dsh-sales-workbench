import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createWorkbenchProxy } from '../sales-inbox/plugin-proxy.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { pruneViewAudit } from '../sales-inbox/modules/mobile-api/view-audit.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

function raw(f, path, token, headers = {}) {
  const url = new URL(path, 'https://offline.example');
  return f.core.routes.get(routeFor(url.pathname).path)(new Request(url, { headers: { authorization: 'Bearer ' + token, ...headers } }));
}

function lead(f, externalId, owner = f.seller, corpId = f.corp, extra = {}) {
  const id = weComCustomerId(corpId, externalId);
  f.customer(id, owner, { wecom: { corpId, memberId: owner.name, externalId }, ...extra });
  return id;
}

test('名单为空、指定人或星号均不影响同租户查看与只读限制', async t => {
  const env = {}, f = fixture(t, { env }), id = lead(f, 'one');
  assert.deepEqual((await f.http('customers', { who: f.boss })).items, []);
  assert.equal((await f.http('customers/' + id + '/evidence', { who: f.boss })).readOnly, true);
  assert.equal((await f.http('customers/' + id)).customer.canEdit, true);
  env.DSH_SALES_READONLY_VIEWERS = 'unrelated';
  assert.equal((await f.http('customers/' + id, { who: f.boss })).readOnly, true);
  env.DSH_SALES_READONLY_VIEWERS = ' unrelated , ' + f.boss.id;
  assert.equal((await f.http('customers/' + id, { who: f.boss })).readOnly, true);
  assert.equal((await f.http('customers/' + id, { who: f.manager })).readOnly, true);
  env.DSH_SALES_READONLY_VIEWERS = '*';
  assert.equal((await f.http('customers/' + id, { who: f.manager })).readOnly, true);
  const other = lead(f, 'other', f.admin);
  assert.equal((await f.http('customers/' + other)).readOnly, true);
});

test('两家已登记企业可筛选，同名工作号、外租户和未登记企业互相隔离', async t => {
  const f = fixture(t, { env: { DSH_SALES_READONLY_VIEWERS: '*' } });
  f.directory.bind(f.seller.id, { corpId: 'wwSecond', userId: f.seller.name, name: '二号' });
  await f.http('wecom-accounts/wwSecond/seller', { who: f.admin, body: { displayName: '二号别名' } });
  const one = lead(f, 'same'), two = lead(f, 'same', f.seller, 'wwSecond'), three = lead(f, 'third', f.manager);
  f.employee('elsewhere', 'sales_rep', 'foreign', 'wwForeign');
  const hidden = [lead(f, 'foreign', f.seller, f.corp, { tenantKey: 'foreign' }), lead(f, 'badCorp', f.seller, 'wwForeign'),
    lead(f, 'orphan', f.seller, 'unregistered')];
  const who = f.boss;
  const get = path => f.http(path, { who });
  assert.deepEqual((await get('customers?scope=all')).items.map(x => x.id).sort(), [one,two,three].sort());
  assert.deepEqual((await get('customers?scope=all&ownerId=' + f.seller.id)).items.map(x => x.id).sort(), [one,two].sort());
  const { items: [item], nextCursor } = await get('customers?scope=all&wecomAccount=wwSecond%3Aseller&ownerId=' + f.seller.id);
  assert.deepEqual([item.id,item.ownerName,item.wecomAccountName,item.canEdit,item.readOnly,item.lastUploadedAt,
    item.customTags,item.productTags,nextCursor], [two,'seller','二号别名',false,true,null,[],[],null]);
  assert.deepEqual((await f.http('customers?ownerId=' + f.manager.id)).items, []);
  await f.http('customers?wecomAccount=seller', { who, status: 400 });
  const evidence = createEvidenceStore(f.storage.open(), { now: f.now });
  for (const [id, corp] of [[one,f.corp],[two,'wwSecond']]) {
    evidence.appendMessages([{ id: 'ev-' + id, tenantKey: 'tenant', corpId: corp, customerId: id,
      source: 'wecom_archive', direction: 'incoming', content: id, occurredAt: f.now() }]);
  }
  const detail = await get('customers/by-external?corpId=wwSecond&externalId=same');
  assert.equal(detail.customer.id, two);
  const page = await get('customers/' + two + '/evidence');
  assert.deepEqual([page.messages.map(x => x.content),page.canEdit,page.readOnly], [[two],false,true]);
  for (const id of hidden) {
    for (const suffix of ['', '/evidence', '/handoffs']) await f.http('customers/' + id + suffix, { who, status: 404 });
    await f.http('customers/' + id + '/crm', { who, body: {}, status: 404 });
  }
});

test('只读查看在客户写入口检查版本、请求内容和模型之前返回 READ_ONLY', async t => {
  const f = fixture(t, { env: { DSH_SALES_READONLY_VIEWERS: '*' } }), id = lead(f, 'writes');
  for (const who of [f.boss, f.admin, f.manager]) {
    for (const route of ['crm', 'crm/confirm-grade', 'crm/regrade', 'crm/suggestion', 'quick-note', 'deals', 'handoffs',
      'screenshots', 'screenshots/confirm', 'screenshots/discard']) {
      const res = await f.http('customers/' + id + '/' + route, { who, body: {}, status: 403 });
      assert.deepEqual([res.code,res.readOnly,res.canEdit], ['READ_ONLY',true,false], route);
    }
  }
  await f.http('customers/' + id + '/evidence');
  const store = createEvidenceStore(f.storage.open(), { now: f.now });
  store.insertMessage({ id: 'ev', tenantKey: 'tenant', corpId: f.corp, customerId: id,
    source: 'wecom_archive', direction: 'outgoing', content: '保证通过', occurredAt: f.now() });
  f.write(db => db.prepare(`INSERT INTO redline_alerts(id,tenant_key,corp_id,customer_id,owner_id,level,
    category,evidence_id,quote_redacted,reason,created_at) VALUES (?,?,?,?,?,'P0','test','ev','','','2026-12-10')`)
    .run('alert', 'tenant', f.corp, id, f.seller.id));
  const body = { action: 'confirm', expectedVersion: 1, expectedEvidenceVersion: 1 };
  assert.equal((await f.http('redline/alerts/alert/resolve', { body, status: 403 })).code, 'FORBIDDEN_SCOPE');
  const resolved = await f.http('redline/alerts/alert/resolve', { who: f.boss, body });
  assert.deepEqual([resolved.status, resolved.resolvedBy], ['confirmed', f.boss.id]);
  assert.equal(f.storage.getCustomer(id).version, 1);
});

test('红线列表、分级计数和处置均排除外租户、未登记企业与错绑客户', async t => {
  const f = fixture(t), who = f.manager;
  const local = lead(f, 'local'), foreign = lead(f, 'foreign', f.seller, f.corp, { tenantKey: 'foreign' });
  const unknown = lead(f, 'unknown', f.seller, 'unregistered');
  await f.http('redline/alerts', { who });
  f.write(db => {
    const add = db.prepare(`INSERT INTO redline_alerts(id,tenant_key,corp_id,customer_id,owner_id,level,
      category,evidence_id,quote_redacted,reason,created_at) VALUES (?,?,?,?,?,'P0','test',?,'','','2026-12-10')`);
    for (const [id, tenant, corp, customer] of [
      ['ok', 'tenant', f.corp, local], ['foreign-alert', 'foreign', f.corp, local],
      ['foreign-customer', 'tenant', f.corp, foreign], ['unknown', 'tenant', 'unregistered', unknown],
      ['mismatch', 'tenant', 'other', local], ['missing', 'tenant', f.corp, 'missing'],
    ]) add.run(id, tenant, corp, customer, f.seller.id, id);
  });
  const page = await f.http('redline/alerts?paged=1&limit=1&ownerId=' + f.seller.id, { who });
  assert.deepEqual(page.items.map(row => row.id), ['ok']);
  assert.deepEqual(page.counts, { P0: 1, P1: 0, P2: 0 });
  assert.equal(page.nextCursor, null);
  assert.deepEqual((await f.http('redline/alerts', { who })).map(row => row.id), ['ok']);
  const body = { action: 'confirm', expectedVersion: 1, expectedEvidenceVersion: 1 };
  for (const id of ['foreign-alert', 'foreign-customer', 'unknown', 'mismatch', 'missing']) {
    const denied = await f.http('redline/alerts/' + id + '/resolve', { who, body, status: 404 });
    assert.equal(denied.code, 'CUSTOMER_NOT_FOUND');
  }
  assert.equal(f.storage.read(db => db.prepare("SELECT count(*) AS n FROM redline_alerts WHERE status='open'").get().n), 6);
});

test('历史代管数据在有效期内和到期后都只可查看，跨企业同名工作号各自留痕', async t => {
  const env = {}, f = fixture(t, { env }), who = f.seller;
  f.directory.bind(f.manager.id, { corpId: 'wwSecond', userId: f.manager.name, name: '二号' });
  const id = lead(f, 'entrusted', f.manager, 'wwSecond'), unrelated = lead(f, 'sameUser', f.manager);
  const end = f.now() + 60_000;
  f.legacyDeputy('wwSecond', 'supervisor', who.id, new Date(end).toISOString());
  assert.equal((await f.http('customers/' + id)).readOnly, true);
  env.DSH_SALES_READONLY_VIEWERS = who.id;
  assert.deepEqual((await f.http('customers')).items, []);
  const { items } = await f.http('customers?scope=all&ownerId=' + f.manager.id);
  assert.deepEqual(items.map(x => [x.id,x.canEdit,x.readOnly]), [id, unrelated].sort().map(key => [key,false,true]));
  assert.equal((await f.http('customers/' + id)).customer.canEdit, false);
  assert.equal((await f.http('customers/' + id + '/evidence')).canEdit, false);
  assert.equal((await f.http('customers/' + unrelated)).readOnly, true);
  assert.deepEqual((await f.http('customers?ownerId=' + f.manager.id)).items, []);
  const note = () => f.http('customers/' + id + '/quick-note', { body: { text: '托管跟进', version: 1 }, status: 403 });
  assert.equal((await note()).code, 'READ_ONLY');
  assert.equal(f.storage.getCustomer(id).body.owner.id, f.manager.id);
  assert.equal((await f.http('view-audit', { who: f.admin })).items.length, 3);
  f.advance(60_000);
  assert.deepEqual((await f.http('customers')).items, []);
  for (const suffix of ['', '/evidence', '/handoffs']) assert.equal((await f.http('customers/' + id + suffix)).readOnly, true);
  assert.equal((await note()).code, 'READ_ONLY');
  assert.equal(f.storage.getCustomer(id).version, 1);
});

test('未绑企微主管通过实际 PC 换票查看客户，名单变动不影响旧票', async t => {
  const env = {}, f = fixture(t, { env }), id = lead(f, 'pc');
  const login = { tenantKey: 'tenant', appId: 'app', openId: 'ou_pc', name: 'pc', userId: 'pc' };
  const manager = f.directory.login(login);
  f.write(db => db.prepare('INSERT INTO people_access VALUES (?,?,?)').run(manager.id, '["sales_manager"]', '[]'));
  const cookie = f.accounts.loginCompanyFeishu(login, login).headers.get('set-cookie').split(';')[0];
  const session = f.accounts.teamSession(cookie, login.appId, login.tenantKey);
  const issued = f.core.mobileLogin.issuePcSession(session, cookie.split('=')[1]);
  assert.equal(issued.sessionKind, 'sales_pc');
  const path = '/sales/m-api/customers/' + id;
  assert.equal((await raw(f, path, issued.token)).status, 200);
  env.DSH_SALES_READONLY_VIEWERS = manager.id;
  const result = await raw(f, path, issued.token);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).customer.canEdit, false);
  assert.equal((await raw(f, path + '/evidence', issued.token)).status, 200);
  env.DSH_SALES_READONLY_VIEWERS = '';
  assert.equal((await raw(f, path, issued.token)).status, 200);
});

test('跨企业负责人截图按客户企业落库并记录本人真实绑定，拒绝历史代管人', async t => {
  const f = fixture(t, { env: { DSH_SALES_READONLY_VIEWERS: '*' }, screenshotFetch: () => Response.json({
    choices: [{ message: { content: JSON.stringify({ chatPartnerTitle: '客户',
      messages: [{ direction: 'incoming', content: '托管截图', imageIndex: 0 }] }) } }] }) });
  const corp = 'wwSecond', id = lead(f, 'photo', f.manager, corp, { name: '客户' });
  f.directory.bind(f.manager.id, { corpId: corp, userId: 'supervisor', name: '二号' });
  f.legacyDeputy(corp, 'supervisor', f.seller.id);
  assert.equal((await f.http('customers/' + id + '/screenshots', { body: {}, status: 403 })).code, 'READ_ONLY');
  const { token } = f.sessions.issue(f.manager.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: 'supervisor' });
  const form = new FormData();
  form.append('images', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'image.png');
  const path = '/sales/m-api/customers/' + id + '/screenshots';
  const response = await f.core.routes.get(routeFor(path).path)(new Request('https://offline.example' + path,
    { method: 'POST', headers: { authorization: 'Bearer ' + token }, body: form }));
  const pending = await response.json();
  assert.equal(response.status, 200, JSON.stringify(pending));
  const receipt = await f.http('customers/' + id + '/screenshots/confirm', { who: f.manager, body: { pendingBatchId: pending.pendingBatchId } });
  assert.equal(receipt.insertedCount, 1);
  const saved = f.storage.read(db => db.prepare('SELECT * FROM confirmed_screenshot_batches WHERE batch_id=?').get(receipt.batchId));
  assert.deepEqual([saved.corp_id,saved.customer_id,saved.person_id,saved.owner_id,String(saved.binding_id)],
    [corp,id,f.manager.id,f.manager.id,String(f.sessions.verify(token).session.bindingId)]);
});

test('审计按租户/人/客户/资源滚动五分钟去重，仅 settings:manage 可查询', async t => {
  const f = fixture(t, { env: { DSH_SALES_READONLY_VIEWERS: '*' } }), id = lead(f, 'audit');
  const admin = { who: f.admin }, boss = { who: f.boss }, path = 'customers/' + id;
  await f.http('customers', boss);
  await f.http(path);
  await f.http(path + '/evidence');
  const query = 'view-audit?customerId=' + id + '&viewerId=' + f.boss.id;
  assert.deepEqual((await f.http(query, admin)).items, []);
  for (const who of [f.seller, f.boss, f.manager]) await f.http('view-audit', { who, status: 403 });
  await f.http(path, boss);
  await f.http(path + '/evidence', boss);
  f.advance(299999);
  await f.http(path, boss);
  await f.http(path + '/evidence', boss);
  assert.deepEqual((await f.http(query, admin)).items.map(r => r.resourceType), ['evidence','detail']);
  f.advance(1);
  await f.http(path, boss);
  const latest = (await f.http(query + '&limit=1', admin)).items;
  assert.equal(latest.length, 1);
  assert.deepEqual([latest[0].sessionKind, latest[0].viewerId,latest[0].customerId,latest[0].at],
    ['boss_feishu', f.boss.id,id,new Date(f.now()).toISOString()]);
  f.write(db => db.prepare(`INSERT INTO customer_view_audit(tenant_key,viewer_id,session_kind,customer_id,resource_type,resource_id,at)
    VALUES ('foreign',?,'boss_feishu',?,'detail','',?)`).run(f.boss.id, id, f.now()));
  assert.equal((await f.http(query, admin)).items.length, 3);
  f.advance(180 * 86400000);
  assert.equal(pruneViewAudit(f.storage, f.now()), 2);
  assert.equal((await f.http(query, admin)).items.length, 1);
});

test('录音地址验证当前会话、客户、资源、过期和撤销，Range 播放成功才记审计', async t => {
  const f = fixture(t, { env: { DSH_SALES_READONLY_VIEWERS: '*' } });
  const id = lead(f, 'audio'), other = lead(f, 'another');
  const data = Buffer.from('offline fixture audio'), hash = v => createHash('sha256').update(v).digest('hex');
  const sha256 = hash(data), dir = join(f.folder, 'recordings', hash('tenant'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, sha256), data);
  const row = { id: 'recording1', customerId: id, tenant: 'tenant', size: data.length, sha256,
    occurredAt: new Date(f.now()).toISOString(), type: 'audio/mp4', extension: 'm4a', duration: 3 };
  f.write(db => db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)')
    .run(row.id,id,'tenant',sha256,row.occurredAt,JSON.stringify(row)));
  const token = f.sessions.issue(f.boss.id, { sessionKind: 'boss_feishu' }).token;
  const evidence = '/sales/m-api/customers/' + id + '/evidence';
  const page = await (await raw(f, evidence, token)).json();
  const url = page.recordings[0].mediaUrl;
  const secondToken = f.sessions.issue(f.boss.id, { sessionKind: 'boss_feishu' }).token;
  assert.equal((await raw(f, url, secondToken)).status, 403);
  for (const mismatch of [url.replace(id,other),url.replace('recording1','recording2'),url.replace('expires=', 'expires=9')]) {
    assert.equal((await raw(f, mismatch, token)).status, 403);
  }
  const proxy = createWorkbenchProxy('http://127.0.0.1:3093', 'x'.repeat(32), (target, init) => {
    const req = new Request(target, init);
    return f.core.routes.get(routeFor(new URL(req.url).pathname).path)(req);
  });
  const request = new Request(new URL(url, 'https://offline.example'), { headers: { authorization: 'Bearer ' + token, range: 'bytes=0-3' } });
  const playback = await proxy(routeFor(new URL(request.url).pathname), request);
  assert.equal(playback.status, 206);
  assert.equal(playback.headers.get('x-customer-read-only'), 'true');
  assert.equal(await playback.text(), 'offl');
  f.advance(300000);
  assert.equal((await raw(f, url, token)).status, 403);
  const fresh = (await (await raw(f, evidence, token)).json()).recordings[0].mediaUrl;
  f.write(db => db.prepare("UPDATE phone_recordings SET body=json_set(body,'$.revokedAt',?) WHERE recording_id=?").run(row.occurredAt, row.id));
  assert.equal((await raw(f, fresh, token)).status, 410);
  const entries = (await f.http('view-audit', { who: f.admin })).items.filter(x => x.resourceType === 'recording');
  assert.deepEqual(entries.map(x => [x.customerId,x.resourceId]), [[id,row.id]]);
});

