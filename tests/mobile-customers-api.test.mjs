import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { dateInTimezone } from '../sales-inbox/business-clock.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createMobileAuthRoutes } from '../sales-inbox/modules/auth/mobile-auth-routes.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { legacyToCrmV2 } from '../sales-inbox/modules/crm-v2/legacy-mapping.mjs';
import { createMobileCustomersRoutes } from '../sales-inbox/modules/mobile-api/customers-routes.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const root = '/sales/m-api/customers';
const origin = 'https://mobile.example';
const corpId = 'wwFixture';
const today = '2026-12-08';

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'mobile-customers-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  let clock = Date.parse('2026-12-08T15:59:59Z');
  const now = () => clock;
  const office = { employeeRoles: {} };
  const accounts = createSalesAccounts({ storage, now, office });
  const sessions = createMobileSessions({ storage, accounts, now });
  function employee(userId, role, team, tenantKey = 'tenant') {
    const person = accounts.directory.login({ appId: 'app', tenantKey, userId, name: userId, openId: 'ou_' + userId });
    accounts.directory.bind(person.id, { userId, corpId });
    storage.transaction(() => storage.read(db => db.prepare('INSERT INTO people_access VALUES (?,?,?)')
      .run(person.id, JSON.stringify([role]), JSON.stringify([team]))));
    return { id: person.id, userId };
  }
  const seller = employee('seller', 'sales_rep', 'east');
  const manager = employee('manager', 'sales_manager', 'east');
  const other = employee('other', 'sales_rep', 'west');
  office.employeeRoles[manager.id] = { boss: 'boss' };
  const token = person => sessions.issue(person.id, { sessionKind: 'sales_wecom', corpId, userId: person.userId }).token;
  const sellerToken = token(seller);
  const boss = sessions.issue(manager.id, { sessionKind: 'boss_feishu' }).token;
  const chat = createChatWorkspace({ folder });
  const company = { tenantKey: 'tenant' };
  const { mobileAuth } = createMobileAuthRoutes({ storage, accounts, now, companyIdentity: () => company });
  const calls = [];
  const deals = createCustomerDeals({ storage, now, dateFor: dateInTimezone });
  const newHandler = () => createMobileCustomersRoutes({ storage, mobileAuth, now, deals, activeSalesMembers: accounts.activeSalesMembers,
    regrade: (_lead, apply) => apply ? 'queued' : 'dry-run', customerFactsCompact(lead) {
    calls.push(lead.id);
    return chat.customerFactsCompact(lead);
  } });
  let handle = newHandler();
  function add(id, crm = {}, extra = {}) {
    const lead = { id, name: id, owner: { id: seller.id, name: '销售' }, events: [], stage: '已跟进',
      wecom: { corpId, externalId: 'wm' + id }, ...extra };
    if (crm !== null) lead.crmV2 = { ...legacyToCrmV2({ lead, today }).crmV2, ...crm };
    return storage.insertCustomer(lead);
  }
  async function http(suffix = '', { auth = sellerToken, body, raw, type = 'application/json',
    method = body === undefined && raw === undefined ? 'GET' : 'POST', status = 200 } = {}) {
    const request = new Request(origin + root + suffix, { method,
      headers: { authorization: 'Bearer ' + auth, 'content-type': type }, body: raw ?? JSON.stringify(body),
      ...(raw instanceof ReadableStream && { duplex: 'half' }) });
    assert.equal(routeFor(new URL(request.url).pathname)?.path, suffix.endsWith('/deals') ? root + '/:id/deals' : root);
    const response = await handle(request);
    const data = await response.json();
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  return { folder, storage, company, office, employee, seller, manager, other, sellerToken, boss, sessions, token, calls, add, http, now,
    advance: ms => { clock += ms; }, restartRoutes: () => { handle = newHandler(); } };
}

test('待认领历史客户的拟修复不放权，已证明公司归属的新卡只读且查阅不认领', async t => {
  const f = fixture(t);
  const queue = (member, owner, tenant = 'tenant') => f.storage.transaction(() => f.storage.read(db =>
    db.prepare(`INSERT INTO unclaimed_wecom_accounts(corp_id,user_id,name,discovered_at,owner_key,tenant_key)
      VALUES(?,?,?,datetime('now'),?,?)`).run(corpId, member, '同名', owner, tenant)));
  function add(memberId, owner, externalId, extra = {}) {
    const id = weComCustomerId(corpId, externalId);
    f.add(id, {}, { wecom: { corpId, memberId, externalId }, owner: { id: owner }, ...extra });
    return id;
  }
  queue('queued', 'unclaimed-slot');
  queue('legacy', 'P-old', null);
  const a = add('queued', 'unclaimed-slot', 'wmOne');
  const b = add('legacy', 'P-old', 'wmTwo');
  const conflict = add('queued', 'P-previous', 'wmThree');
  const foreign = add('queued', 'unclaimed-slot', 'wmFour', { tenantKey: 'elsewhere' });
  f.add('wrong-id', {}, { wecom: { corpId, memberId: 'queued', externalId: 'wmOne' }, owner: { id: 'unclaimed-slot' } });
  assert.deepEqual((await f.http()).items, []);
  assert.deepEqual((await f.http('?scope=all')).items, []);
  for (const id of [a,b]) await f.http('/' + id, { status: 404 });
  const newCard = add('queued', 'unclaimed-slot', 'wmNew', { tenantKey: 'tenant' });
  assert.deepEqual((await f.http('?scope=all')).items.map(x => x.id), [newCard]);
  assert.equal((await f.http('/' + newCard)).canEdit, false);
  assert.equal((await f.http('/' + newCard)).readOnly, true);
  assert.equal((await f.http('/' + newCard + '/crm', { method: 'POST', status: 403 })).code, 'READ_ONLY');
  assert.equal(f.storage.getCustomer(newCard).body.owner.id, 'unclaimed-slot');
  assert.equal(f.storage.getCustomer(a).body.tenantKey, undefined);
  assert.equal(f.storage.read(db => db.prepare('SELECT count(*) n FROM customer_view_audit').get().n), 1);
  for (const id of [conflict, foreign, 'wrong-id']) await f.http('/' + id, { status: 404 });
  f.storage.transaction(() => f.storage.read(db => db.exec("UPDATE unclaimed_wecom_accounts SET ignored=1 WHERE user_id='queued'")));
  await f.http('/' + a, { status: 404 });
  queue('other-tenant', 'unclaimed-other', 'elsewhere');
  await f.http('/' + b, { status: 404 });
});

test('正式客户、归属范围、企微主体、迁移及会话类型通过同一入口校验', async t => {
  const f = fixture(t);
  f.add('mine');
  f.add('manager', {}, { owner: f.manager });
  f.add('outside', {}, { owner: f.other });
  f.add('foreign', {}, { wecom: { corpId: 'else' } });
  f.add('no-corp', {}, { wecom: {} });
  f.add('foreign-tenant', {}, { tenantKey: 'other' });
  f.add('legacy', null);
  f.add('TEST-demo');
  f.add('pilot', {}, { feishuPilot: true });
  assert.deepEqual((await f.http()).items.map(c => c.id), ['legacy', 'mine']);
  const legacy = await f.http('/legacy');
  assert.equal(legacy.access.readOnlyReason, 'restricted');
  assert.ok(Object.values(legacy.access.actions).every(value => value === false));
  assert.equal(f.storage.getCustomer('legacy').body.crmV2, undefined);
  const manager = f.token(f.manager);
  assert.deepEqual((await f.http('', { auth: manager })).items.map(c => c.id), ['manager']);
  assert.equal((await f.http('/outside')).readOnly, true);
  const notFound = await f.http('/absent', { status: 404 });
  for (const id of ['foreign', 'foreign-tenant', 'no-corp', 'TEST-demo', 'pilot']) {
    assert.deepEqual(await f.http('/' + id, { status: 404 }), notFound);
  }
  assert.equal((await f.http('', { auth: f.boss })).items[0].readOnly, true);
  assert.equal((await f.http('/mine', { auth: f.boss })).readOnly, true);
  await f.http('/by-external', { auth: f.boss, status: 400 });
  for (const path of ['/mine/crm', '/mine/crm/suggestion']) {
    assert.equal((await f.http(path, { auth: f.boss, method: 'POST', status: 403 })).code, 'READ_ONLY');
  }
  f.sessions.revoke(f.sellerToken);
  assert.equal((await f.http('/mine', { status: 401 })).code, 'MOBILE_SESSION_INVALID');
});

test('S/A 下钻只接受仍有显式老板权限的看板会话，普通客户入口保留原权限', async t => {
  const f = fixture(t), query = '?focus=saPipeline';
  f.add('active', { sabcGrade: 'S', gradeSource: 'manual' });
  assert.deepEqual((await f.http()).items.map(item => item.id), ['active']);
  for (const auth of [f.sellerToken, f.token(f.manager), f.token(f.employee('legacy', 'boss', 'east'))]) {
    assert.equal((await f.http(query, { auth, status: 403 })).code, 'MOBILE_BOARD_FORBIDDEN');
  }
  for (const suffix of ['?focus=xxx', '?focus=', query + '&focus=saPipeline']) {
    assert.equal((await f.http(suffix, { auth: f.boss, status: 400 })).code, 'INVALID_ARGUMENT');
  }
  f.office.employeeRoles[f.manager.id].sales = null;
  assert.equal((await f.http(query, { auth: f.boss })).items[0].readOnly, true);
  assert.equal((await f.http('?scope=all', { auth: f.boss, status: 403 })).code, 'MOBILE_SALES_REVOKED');
  assert.equal((await f.http('/active' + query, { auth: f.boss, status: 403 })).code, 'MOBILE_SALES_REVOKED');
  delete f.office.employeeRoles[f.manager.id];
  assert.equal((await f.http(query, { auth: f.boss, status: 403 })).code, 'MOBILE_BOARD_FORBIDDEN');
  f.advance(12 * 3600000);
  assert.equal((await f.http(query, { auth: f.boss, status: 401 })).code, 'MOBILE_SESSION_EXPIRED');
});

test('S/A 下钻固定为全部范围，游标保留时点，不能与普通全量列表互用', async t => {
  const f = fixture(t), auth = f.boss;
  f.add('due', { sabcGrade: 'S', gradeSource: 'manual', nextFollowAt: today });
  f.add('later', { sabcGrade: 'A', gradeSource: 'manual' }, { owner: f.other });
  f.add('lower', { sabcGrade: 'B', gradeSource: 'manual' });
  f.add('decayed', { sabcGrade: 'A', gradeSource: 'ai', gradeLastCustomerAt: '2026-11-10T08:00:00Z' });
  f.add('legacy', null, { grade: 'S' });
  f.add('foreign', { sabcGrade: 'A' }, { tenantKey: 'elsewhere' });
  const query = '?focus=saPipeline&limit=1', all = '?scope=all&limit=1';
  const first = await f.http(query + '&scope=mine', { auth });
  assert.deepEqual(first.items.map(c => c.id), ['due']);
  assert.ok(first.nextCursor);
  const plain = await f.http(all, { auth });
  f.advance(2000);
  f.restartRoutes();
  const second = await f.http(query + '&cursor=' + first.nextCursor, { auth });
  assert.equal(second.asOf, first.asOf);
  assert.deepEqual(second.counts, first.counts);
  assert.deepEqual(second.items.map(c => c.id), ['later']);
  assert.equal(second.nextCursor, null);
  for (const path of [all + '&cursor=' + first.nextCursor, query + '&cursor=' + plain.nextCursor]) {
    assert.equal((await f.http(path, { auth, status: 400 })).code, 'CURSOR_INVALID');
  }
});

test('租户越界对所有客户读写隐藏客户和版本', async t => {
  const f = fixture(t);
  const externalId = 'wmForeign', id = weComCustomerId(corpId, externalId);
  f.add(id, {}, { tenantKey: 'foreign', wecom: { corpId, externalId } });
  const absent = await f.http('/absent', { status: 404 });
  for (const [path, body] of [['/' + id], ['/by-external?corpId=' + corpId + '&externalId=' + externalId],
    ['/' + id + '/crm', { version: 999, patch: {} }], ['/' + id + '/crm/suggestion', { version: 999 }],
    ['/' + id + '/deals', {}], ['/' + id + '/handoffs'], ['/' + id + '/handoffs', { customerVersion: 1,
      idempotencyKey: 'key', promises: [] }]]) {
    assert.deepEqual(await f.http(path, { body, status: 404 }), absent);
  }
  f.add('legacy-tenant');
  f.company.tenantKey = 'foreign';
  assert.deepEqual(await f.http('/legacy-tenant', { status: 404 }), absent);
  assert.deepEqual(await f.http('', { status: 404 }), absent);
});

const chatAt = at => ({ profile: { chats: [{ at, from: '客户', text: '你好' }] } });
test('全范围销售只看到负责人可证实为本租户的历史卡', async t => {
  const f = fixture(t);
  const auth = f.token(f.employee('all', 'admin', 'east'));
  assert.equal(f.sessions.verify(auth).actor.dataScope, 'ALL');
  const foreign = f.employee('foreign-owner', 'sales_rep', 'east', 'other-tenant');
  f.add('z-local', {}, { owner: f.other });
  f.add('a-foreign', {}, { owner: foreign, tenantKey: null });
  f.add('b-unknown', {}, { owner: { id: 'missing-person' } });
  const page = await f.http('?scope=all&limit=1', { auth });
  assert.deepEqual(page.items.map(item => item.id), ['z-local']);
  assert.equal(page.counts.P2_WAITING, 1);
  assert.equal(page.nextCursor, null);
  const absent = await f.http('/absent', { auth, status: 404 });
  for (const id of ['a-foreign', 'b-unknown']) {
    assert.deepEqual(await f.http('/' + id, { auth, status: 404 }), absent);
    assert.deepEqual(await f.http('/' + id + '/crm', { auth, body: { version: 1, patch: { stage: 'proposal' } }, status: 404 }), absent);
    assert.equal(f.storage.getCustomer(id).version, 1);
  }
});

test('五组计数、日期/最近跟进/id 排序、跨上海午夜逐页与持久签名', async t => {
  const f = fixture(t);
  const ordered = ['urgent-a', 'urgent-b', 'urgent-old', 'over-early', 'over-late', 'due', 'waiting-date', 'waiting-null', 'closed'];
  f.add('closed', { stage: 'lost', terminalType: 'lost' });
  f.add('waiting-null');
  f.add('waiting-date', { nextFollowAt: '2026-12-10' });
  f.add('due', { nextFollowAt: today });
  f.add('over-late', { nextFollowAt: '2026-12-07' });
  f.add('over-early', { nextFollowAt: '2026-12-01' });
  f.add('urgent-old', { gradeReturnReason: '询问产品', lastTouchAt: '2026-12-01T01:00:00Z' }, chatAt('2026-12-07T01:00:00Z'));
  f.add('urgent-b', { gradeReturnReason: '询问产品', lastTouchAt: '2026-12-05T01:00:00Z' }, chatAt('2026-12-05T01:00:00Z'));
  f.add('urgent-a', { gradeReturnReason: '询问产品', lastTouchAt: '2026-12-05T01:00:00Z' }, chatAt('2026-12-05T01:00:00Z'));
  const all = await f.http('?limit=50');
  assert.deepEqual(all.items.map(c => c.id), ordered);
  assert.deepEqual(f.calls.toSorted(), ordered.toSorted());
  const tab = await f.http('?bucket=P1_DUE');
  assert.deepEqual(tab.counts, { P0_URGENT: 3, P1_OVERDUE: 2, P1_DUE: 1, P2_WAITING: 2, P3_CLOSED: 1, GRADE_UPDATE: 0 });
  assert.deepEqual(tab.items.map(c => c.id), ['due']);
  const first = await f.http('?limit=2');
  f.advance(2000);
  f.restartRoutes();
  const ids = first.items.map(c => c.id);
  let cursor = first.nextCursor;
  while (cursor) {
    const page = await f.http('?' + new URLSearchParams({ limit: '2', cursor, asOf: first.asOf }));
    assert.equal(page.asOf, first.asOf);
    assert.deepEqual(page.counts, first.counts);
    ids.push(...page.items.map(c => c.id));
    cursor = page.nextCursor;
  }
  assert.deepEqual(ids, ordered);
  assert.equal((await f.http()).counts.P1_DUE, 0);
});

test('游标拒绝篡改、换查询、换员工和过期；搜索/显示等级/阶段先于计数', async t => {
  const f = fixture(t);
  for (const id of ['a', 'b', 'c']) f.add(id, { sabcGrade: 'S', gradeSource: 'ai', gradeLastCustomerAt: '2026-11-01T00:00:00Z' },
    { name: id === 'a' ? 'A B' : id, wecom: { corpId, remark: id === 'b' ? 'AB老师' : '' } });
  f.add('d', { stage: 'proposal', sabcGrade: 'A' }, { name: 'Ab' });
  const query = '?q=A%20b&grade=A&stage=contacting&limit=1';
  const { nextCursor, counts, items } = await f.http(query);
  assert.deepEqual(items.map(c => c.id), ['a']);
  assert.equal(counts.P2_WAITING, 2);
  assert.equal((await f.http(query + '&cursor=' + nextCursor)).items[0].id, 'b');
  const bad = async (path, auth) => assert.equal((await f.http(path, { status: 400, auth })).code, 'CURSOR_INVALID');
  await bad(query + '&cursor=' + (nextCursor[0] === 'A' ? 'B' : 'A') + nextCursor.slice(1));
  await bad(query + '&cursor=' + nextCursor.slice(0, -1) + (nextCursor.endsWith('B') ? 'A' : 'B'));
  for (const different of [query.replace('A%20b', 'Ac'), query.replace('grade=A', 'grade=S'),
    query.replace('contacting', 'new'), query + '&bucket=P2_WAITING', query.replace('limit=1', 'limit=2'),
    query + '&asOf=2026-12-01T00:00:00.000Z']) await bad(different + '&cursor=' + nextCursor);
  await bad(query + '&cursor=' + nextCursor, f.token(f.manager));
  f.advance(86_400_001);
  await bad(query + '&cursor=' + nextCursor, f.token(f.seller));
});

test('默认 20，最多 50，非法参数拒绝', async t => {
  const f = fixture(t);
  f.storage.transaction(() => { for (let i = 0; i < 56; i++) f.add('lead-' + i); });
  assert.equal((await f.http()).items.length, 20);
  assert.equal((await f.http('?limit=999')).items.length, 50);
  for (const query of ['bucket=P4', 'grade=D', 'stage=unknown', 'limit=-1', 'limit=1.5', 'limit=0', 'grade=A&grade=B',
    'q=' + '客'.repeat(41), 'asOf=tomorrow', 'unknown=value']) {
    assert.equal((await f.http('?' + query, { status: 400 })).code, 'INVALID_ARGUMENT');
  }
});

test('按企微定位与按 ID 详情一致；时间线最近 20 条，屏蔽原始字段', async t => {
  const f = fixture(t);
  const externalId = 'wmSide', id = weComCustomerId(corpId, externalId);
  const events = Array.from({ length: 23 }, (_, i) => ({ type: 'follow', at: new Date(f.now() - i * 1000).toISOString(),
    actor: '甲', text: '手机 13912345678', privateNote: 'private-marker' })).reverse();
  const row = f.add(id, { audit: ['private-marker'] }, { source: '企业微信', enteredAt: events[0].at,
    wecom: { corpId, externalId, remark_mobiles: ['13912345678'] }, phone: '13912345678', events });
  const detail = await f.http('/' + id);
  assert.deepEqual(await f.http('/by-external?' + new URLSearchParams({ corpId, externalId })), detail);
  assert.deepEqual(detail.customer.wecom, { corpId, externalId });
  assert.equal(detail.version, row.version);
  assert.equal(detail.evidenceCoverage, 'none');
  assert.equal(detail.customer.source, '企业微信');
  assert.equal(detail.customer.enteredAt, events[0].at);
  assert.deepEqual(detail.customer.events.map(e => e.at), events.toReversed().slice(0, 20).map(e => e.at));
  assert.deepEqual(Object.keys(detail.customer.events[0]).sort(), ['actor', 'at', 'text', 'type']);
  assert.doesNotMatch(JSON.stringify(detail), /audit|private-marker|13912345678|remark_mobiles/);
  const missing = await f.http('/absent', { status: 404 });
  for (const query of ['corpId=other&externalId=wmSide', 'corpId=' + corpId + '&externalId=missing']) {
    assert.deepEqual(await f.http('/by-external?' + query, { status: 404 }), missing);
  }
  assert.equal((await f.http('/by-external?corpId=x', { status: 400 })).code, 'INVALID_ARGUMENT');
});

test('状态写入、旧字段同步、乐观锁与范围先于版本检查', async t => {
  const f = fixture(t);
  const row = f.add('mine', { tags: [{ kind: 'channel', value: '企微' }] });
  const write = (version, patch, status = 200) => f.http('/mine/crm', { body: { version, patch }, status });
  const first = await write(row.version, { stage: 'proposal', nextFollowAt: '2026-12-10', nextStep: '发报价' });
  assert.equal(first.version, row.version + 1);
  assert.equal(first.customer.stage, 'proposal');
  const old = f.storage.getCustomer('mine').body;
  assert.deepEqual([old.queueOverride, old.nextAt, old.nextStep], ['following', '2026-12-10', '发报价']);
  const conflict = await write(row.version, { nextStep: '覆盖' }, 409);
  assert.equal(conflict.code, 'VERSION_CONFLICT');
  assert.equal(conflict.version, first.version);
  const kept = await write(first.version, { stage: 'appointed' });
  assert.deepEqual([kept.customer.nextFollowAt, kept.customer.nextStep], ['2026-12-10', '发报价']);
  const cleared = await write(kept.version, { nextFollowAt: null, nextStep: null, tags: null });
  assert.deepEqual([cleared.customer.nextFollowAt, cleared.customer.nextStep, cleared.customer.tags], [null, '', []]);
  assert.equal(f.storage.getCustomer('mine').body.nextAt, '');
  for (const patch of [{ stage: 'won' }, { stage: 'won', dealId: ' ' }]) {
    assert.equal((await write(cleared.version, patch, 409)).code, 'DEAL_REQUIRED');
  }
  const restricted = f.add('restricted', { contactRestricted: true });
  assert.equal((await f.http('/restricted/crm', { body: { version: restricted.version, patch: { nextFollowAt: today } }, status: 409 })).code, 'CONTACT_RESTRICTED');
  const legacy = f.add('legacy', null);
  assert.equal((await f.http('/legacy/crm', { body: { version: legacy.version, patch: {} }, status: 409 })).code, 'CRM_NOT_MIGRATED');
  f.add('outside', {}, { owner: f.other });
  f.add('foreign', {}, { wecom: { corpId: 'foreign' } });
  const missing = await f.http('/absent', { status: 404 });
  for (const version of [row.version, 999]) {
    assert.equal((await f.http('/outside/crm', { body: { version, patch: {} }, status: 403 })).code, 'READ_ONLY');
  }
  for (const id of ['foreign', 'absent']) for (const version of [row.version, 999]) {
    assert.deepEqual(await f.http('/' + id + '/crm', { body: { version, patch: {} }, status: 404 }), missing);
  }
});

test('建议签名、忽略和采纳复用 CRM 命令', async t => {
  const f = fixture(t);
  for (const decision of ['accept', 'dismiss']) {
    const suggestion = { type: 'sleeping', signature: 'signed-' + decision, wakeAt: '2026-12-15' };
    const row = f.add(decision, { aiPendingSuggestion: suggestion });
    const path = '/' + decision + '/crm/suggestion';
    const body = { version: row.version, decision, signature: suggestion.signature };
    assert.equal((await f.http(path, { body: { ...body, signature: 'stale' }, status: 409 })).code, 'SUGGESTION_CHANGED');
    const changed = await f.http(path, { body });
    assert.equal(changed.version, row.version + 1);
    assert.equal(changed.customer.aiPendingSuggestion, null);
    assert.equal(changed.customer.stage, decision === 'accept' ? 'sleeping' : 'contacting');
    assert.equal(changed.customer.wakeAt, decision === 'accept' ? suggestion.wakeAt : null);
    assert.equal((await f.http(path, { body: { ...body, version: changed.version }, status: 409 })).code, 'NO_SUGGESTION');
    assert.equal((await f.http(path, { body, status: 409 })).version, changed.version);
  }
});

test('JSON 类型、编码和 16 KiB 字节边界；读请求体期间撤销 token', async t => {
  const f = fixture(t);
  const { version } = f.add('mine');
  const path = '/mine/crm';
  const raw = JSON.stringify({ version, patch: { nextStep: '回访' } });
  for (const input of [{ raw, type: 'text/plain' }, { raw: '' }, { raw: '[' }, { raw: '[]' },
    { raw: Uint8Array.of(0xff) }]) await f.http(path, { ...input, status: 400 });
  const padded = raw + ' '.repeat(16 * 1024 - Buffer.byteLength(raw));
  assert.equal((await f.http(path, { raw: padded })).version, version + 1);
  assert.equal((await f.http(path, { raw: padded + ' ', status: 413 })).code, 'BODY_TOO_LARGE');
  let controller;
  const stream = new ReadableStream({ start(input) { controller = input; } });
  const pending = f.http(path, { raw: stream, status: 401 });
  f.sessions.revoke(f.sellerToken);
  controller.enqueue(Buffer.from(JSON.stringify({ version: version + 1, patch: { stage: 'proposal' } })));
  controller.close();
  assert.equal((await pending).code, 'MOBILE_SESSION_INVALID');
  assert.equal(f.storage.getCustomer('mine').version, version + 1);
});

test('真实 core 分发手机认证与客户详情', async t => {
  const f = fixture(t);
  f.add('mine');
  const core = createWorkbenchCore({ dataDir: f.folder, clock: { now: f.now },
    config: { company: { tenantKey: 'tenant' }, workerHome: f.folder, platform: 'linux', syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: '54'.repeat(32) } },
    fetch: () => { throw Error('禁止联网'); } });
  try {
    const response = await core.routes.get(root)(new Request(origin + root + '/mine', { headers: { authorization: 'Bearer ' + f.sellerToken } }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).customer.id, 'mine');
  } finally { await core.stop(); }
});

test('成交登记按当前签名采纳并只写一次审计，旧客户端两次调用也可重试', async t => {
  const f = fixture(t);
  for (const mode of ['match', 'different', 'absent', 'legacy']) {
    const suggestion = { type: 'won', signature: 'win-' + mode };
    const { version } = f.add(mode, mode === 'absent' ? {} : { aiPendingSuggestion: suggestion });
    const path = '/' + mode;
    const body = { version, requestId: 'registration', amount: 25,
      ...(mode !== 'legacy' && { suggestionSignature: mode === 'different' ? 'other' : suggestion.signature }) };
    const receipt = await f.http(path + '/deals', { body });
    assert.equal(receipt.suggestionResolved, mode === 'match');
    assert.equal(receipt.customer.stage, 'won');
    assert.deepEqual(await f.http(path + '/deals', { body }), receipt);
    const audits = () => f.storage.getCustomer(mode).body.crmV2.audit.filter(e => e.decision === 'accept');
    assert.equal(audits().length, Number(mode === 'match'));
    if (mode === 'different' || mode === 'absent') continue;
    const follow = { version: mode === 'legacy' ? version : receipt.version, ...(mode !== 'legacy' && { dealId: receipt.deal.id }), decision: 'accept', signature: suggestion.signature };
    const reply = await f.http(path + '/crm/suggestion', { body: follow });
    assert.deepEqual(await f.http(path + '/crm/suggestion', { body: { ...follow, version } }), reply);
    assert.equal(audits().length, 1);
    const [entry] = audits();
    assert.deepEqual([entry.actorId, entry.source, entry.signature, entry.dealId, entry.changes.aiPendingSuggestion],
      [f.seller.id, 'command', suggestion.signature, receipt.deal.id, [suggestion, null]]);
  }
});

test('成交回执落库失败时，成交、客户推进和采纳审计一起回滚', async t => {
  const f = fixture(t);
  const suggestion = { type: 'won', signature: 'atomic' };
  const row = f.add('mine', { aiPendingSuggestion: suggestion });
  f.storage.open().exec(`CREATE TRIGGER fail_receipt BEFORE INSERT ON documents
    WHEN NEW.namespace='mobile-deal-receipts' BEGIN SELECT RAISE(ABORT,'receipt failed'); END`);
  const body = { version: row.version, requestId: 'retry', amount: 25, suggestionSignature: suggestion.signature };
  await assert.rejects(f.http('/mine/deals', { body }), /receipt failed/);
  assert.deepEqual(f.storage.getCustomer('mine'), row);
  assert.deepEqual(f.storage.doc('customer-deals').entries(), []);
  f.storage.open().exec('DROP TRIGGER fail_receipt');
  assert.equal((await f.http('/mine/deals', { body })).suggestionResolved, true);
});

test('待更新的同级连锁在前，只有负责人可以确认，非目标不进入 S/A 筛选', async t => {
  const f = fixture(t);
  const due = { sabcGrade: 'A', gradeReviewAt: '2026-12-07T10:00:00+08:00', gradeSource: 'manual' };
  f.add('a', due);
  f.add('z', { ...due, scale: 'chain' });
  f.add('parent', { ...due, nonTarget: true });
  const page = await f.http('?bucket=GRADE_UPDATE&grade=A');
  assert.deepEqual(page.items.map(row => row.id), ['z','a']);
  assert.equal(page.counts.GRADE_UPDATE, 2);
  const version = (await f.http('/z')).version;
  for (const other of [f.other, f.manager]) {
    assert.equal((await f.http('/z/crm/confirm-grade', { auth: f.token(other), body: { version }, status: 403 })).code, 'READ_ONLY');
  }
  await f.http('/z/crm/confirm-grade', { body: { version } });
  assert.deepEqual((await f.http('?bucket=GRADE_UPDATE&grade=A')).items.map(row => row.id), ['a']);
  await f.http('/a/crm/regrade', { body: { apply: true }, status: 403 });
  const employee = f.employee('grading-admin', 'admin', 'east');
  const admin = f.token(employee);
  assert.equal((await f.http('/a/crm/regrade', { auth: admin, body: { apply: false }, status: 403 })).code, 'READ_ONLY');
  f.storage.updateCustomer('a', lead => ({ ...lead, owner: employee }));
  assert.equal((await f.http('/a/crm/regrade', { auth: admin, body: { apply: false } })).status, 'dry-run');
});
