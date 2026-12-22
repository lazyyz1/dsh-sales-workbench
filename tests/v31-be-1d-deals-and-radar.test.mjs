import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { actorContext } from '../sales-inbox/core/authorization.mjs';
import { createSalesDaily, DailyError } from '../sales-inbox/sales-daily.mjs';
import { createCustomerDeals } from '../sales-inbox/customer-deals.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { legacyToCrmV2 } from '../sales-inbox/modules/crm-v2/legacy-mapping.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const tenantKey = 'fixture', corpId = 'wwFixture', day = '2026-12-03';
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'v31-deals-'));
  let time = Date.parse(day + 'T10:00:00+08:00'), accounts;
  const now = () => time;
  const office = { employeeRoles: {} };
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId, secret: 'fixture' }));
  writeFileSync(join(folder, 'wecom-sync.state.json'), JSON.stringify({ warningDay: day,
    memberWarnings: { seller: { userId: 'seller', code: 84061 } } }));
  const options = { dataDir: folder, clock: { now }, fetch: () => assert.fail('unexpected network'),
    config: { office, workerHome: folder, prepareHost: false, syncDaemon: false, company: { tenantKey },
      env: { DSH_SALES_CONFIG_KEY: '23'.repeat(32) },
      createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => 'app' }; } } };
  let core = createWorkbenchCore(options);
  const storage = initializeWorkbench(folder);
  t.after(async () => { await core.stop(); storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const sessions = createMobileSessions({ storage, accounts, now });
  function employee(userId) {
    const { id } = accounts.directory.login({ appId: 'app', tenantKey, userId, name: userId, openId: 'ou_' + userId });
    accounts.directory.bind(id, { corpId, userId });
    office.employeeRoles[id] = { sales: 'sales', boss: 'boss' };
    return { id, name: userId, token: sessions.issue(id, { sessionKind: 'sales_wecom', corpId, userId }).token };
  }
  const owner = employee('seller'), other = employee('other');
  const boss = sessions.issue(owner.id, { sessionKind: 'boss_feishu' }).token;
  const add = (id, extra = {}, crm = {}) => {
    const lead = { id, name: id, owner: { id: owner.id, name: owner.name }, tenantKey, events: [], stage: '已跟进',
      wecom: { corpId, externalId: 'wm' + id, memberId: 'seller', memberName: '首接号' }, ...extra };
    if (crm) lead.crmV2 = { ...legacyToCrmV2({ lead, today: day }).crmV2, ...crm };
    return storage.insertCustomer(lead).version;
  };
  async function send(body, status = 200, token = owner.token, id = 'mine', action = body?.dealId ? 'deals/revoke' : 'deals') {
    const path = '/sales/m-api/customers/' + id + '/' + action;
    const spec = routeFor(path);
    if (action.startsWith('deals')) assert.equal(spec.path, '/sales/m-api/customers/:id/' + action);
    const response = await core.routes.get(spec.path)(new Request('https://local.example' + path, {
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    }));
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  return { storage, owner, other, boss, add, send, now, advance: ms => { time += ms; },
    board: () => core.bossBoardHost.readSalesBoard({ range: 'today', asOf: new Date(now()).toISOString(),
      timezone: 'Asia/Shanghai' }, actorContext(owner.id, ['boss'], undefined, { tenantId: tenantKey })),
    async restart() { await core.stop(); core = createWorkbenchCore(options); } };
}

test('多笔登记同键并发与版本竞争、逐笔撤销及重启后的回执', async t => {
  const f = fixture(t), { send, storage } = f;
  const version = f.add('mine');
  const a = { version, amount: '0.10', paid: 0.1, product: '定金', requestId: 'one' };
  const [one, replay] = await Promise.all([send(a), send(a)]);
  assert.deepEqual(replay, one);
  assert.equal((await send({ ...a, amount: 8 }, 409)).code, 'DEAL_REQUEST_CONFLICT');
  const b = { version: one.version, amount: 0.2, paid: '0.20', product: '尾款', requestId: 'two' };
  const [two, stale] = await Promise.all([send(b), send({ ...b, requestId: 'three' }, 409)]);
  assert.equal(stale.code, 'VERSION_CONFLICT');
  const view = await send();
  assert.deepEqual(view.items.map(row => row.id), [two.deal.id, one.deal.id]);
  assert.equal(view.items[0].wecomAccountName, '首接号');
  assert.deepEqual(view.summary, { count: 2, amount: 0.3, paid: 0.3, latest: view.items[0] });
  const revoke = { version: view.version, dealId: two.deal.id, requestId: 'r-1', reason: '  退款  ' };
  assert.equal((await send({ ...revoke, version }, 409)).code, 'VERSION_CONFLICT');
  const [first, retry] = await Promise.all([send(revoke), send({ ...revoke, reason: '退款' })]);
  assert.deepEqual(retry, first);
  assert.equal(first.deal.status, 'revoked');
  assert.equal(first.summary.latest.id, one.deal.id);
  assert.equal(first.customer.stage, 'won');
  assert.match(storage.getCustomer('mine').body.crmV2.terminalReason, /定金/);
  assert.equal(storage.doc('customer-deals').get(two.deal.id).revokedReason, '退款');
  for (const changes of [{ reason: '别的' }, { dealId: one.deal.id }]) {
    assert.equal((await send({ ...revoke, ...changes }, 409)).code, 'IDEMPOTENCY_KEY_REUSED');
  }
  assert.equal((await send({ ...revoke, requestId: 'different' }, 409)).code, 'ALREADY_RESOLVED');
  const last = await send({ ...revoke, version: first.version, requestId: 'r2', dealId: one.deal.id });
  assert.notEqual(last.customer.stage, 'won');
  assert.equal(last.version, version + 4);
  assert.deepEqual(last.summary, { count: 0, amount: 0, paid: 0, latest: null });
  assert.deepEqual((await send()).items, []);
  await f.restart();
  assert.deepEqual(await send(revoke), first);
  assert.deepEqual(await send(a), one);
  assert.equal(storage.doc('customer-deals').entries().length, 2);
});

test('先验权限再读回执，交接只移交撤销权，同事查阅五分钟去重，老板只读，跨租户和撤权隔离', async t => {
  const f = fixture(t), { storage, send, other, owner } = f;
  const a = { version: f.add('mine'), requestId: 'register', amount: 25 };
  const receipt = await send(a);
  const revoke = { version: receipt.version, requestId: 'cancel', dealId: receipt.deal.id, reason: '退订' };
  for (const token of [other.token, f.boss]) {
    const view = await send(undefined, 200, token);
    assert.deepEqual([view.canEdit, view.readOnly, view.items[0].canRevoke], [false, true, false]);
    for (const body of [a, revoke]) assert.equal((await send(body, 403, token)).code, 'READ_ONLY');
  }
  const audits = () => storage.read(db => db.prepare('SELECT count(*) n FROM customer_view_audit WHERE viewer_id=?').get(other.id).n);
  await send(undefined, 200, other.token);
  assert.equal(audits(), 1);
  f.advance(300000);
  await send(undefined, 200, other.token);
  assert.equal(audits(), 2);
  const handoff = storage.updateCustomer('mine', lead => ({ ...lead, owner: { id: other.id, name: other.name },
    wecom: { ...lead.wecom, memberId: 'other', memberName: '接手号' } }));
  assert.equal((await send(a, 403)).code, 'READ_ONLY');
  const view = await send(undefined, 200, other.token);
  assert.deepEqual([view.items[0].ownerName, view.items[0].wecomAccountName, view.items[0].canRevoke], ['seller', '首接号', true]);
  await send({ ...revoke, version: handoff.version }, 200, other.token);
  assert.equal((await send(revoke, 403)).code, 'READ_ONLY');
  storage.updateCustomer('mine', lead => ({ ...lead, tenantKey: 'foreign' }));
  for (const body of [undefined, a, revoke]) assert.equal((await send(body, 404, other.token)).code, 'CUSTOMER_NOT_FOUND');
  storage.open().prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(other.id);
  assert.equal((await send(revoke, 403, other.token)).code, 'MOBILE_SALES_REVOKED');
});

test('撤销校验、归属核对、未迁移与写回执失败时回滚成交和客户', async t => {
  const f = fixture(t), { storage, send } = f;
  const one = await send({ version: f.add('mine'), requestId: 'register', amount: 25 });
  const revoke = { version: one.version, dealId: one.deal.id, reason: '  ' + '🧾'.repeat(200) + '  ', requestId: 'R_1' };
  f.add('other');
  f.add('old', {}, null);
  assert.equal((await send(revoke, 409, undefined, 'old')).code, 'CRM_NOT_MIGRATED');
  assert.equal((await send(revoke, 404, undefined, 'other')).code, 'DEAL_NOT_FOUND');
  assert.equal((await send({ ...revoke, dealId: 'missing' }, 404)).code, 'DEAL_NOT_FOUND');
  for (const changes of [{ reason: ' ' }, { reason: 4 }, { reason: '🧾'.repeat(201) }, { requestId: '汉字' },
    { requestId: 'a'.repeat(129) }, { reason: undefined }, { version: -1 }]) {
    assert.equal((await send({ ...revoke, ...changes }, 400)).code, 'INVALID_ARGUMENT');
  }
  const before = storage.getCustomer('mine');
  storage.open().exec("CREATE TRIGGER fault BEFORE INSERT ON documents WHEN NEW.namespace='mobile-deal-revoke-receipts' BEGIN SELECT RAISE(ABORT,'fault'); END");
  assert.doesNotMatch((await send(revoke, 500)).error, /fault/);
  assert.deepEqual(storage.getCustomer('mine'), before);
  assert.equal(storage.doc('customer-deals').get(one.deal.id).status, 'confirmed');
  storage.open().exec('DROP TRIGGER fault');
  await send(revoke);
  assert.equal(storage.doc('customer-deals').get(one.deal.id).revokedReason, revoke.reason.trim());
});

test('历史建议冻结且不影响真实 Core 雷达的超期、未登录和企微权限告警', async t => {
  const { storage, send, add, board, now, owner } = fixture(t);
  const customerId = 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa';
  const version = add(customerId, { enteredAt: '2026-11-22T05:00:00Z' }, {
    sabcGrade: 'S', gradeSource: 'manual', gradeReviewAt: new Date(now()).toISOString(),
    aiPendingSuggestion: { type: 'won', signature: 'old' },
  });
  storage.open().prepare("INSERT INTO people(id,name,role,status,created_at,updated_at) VALUES ('P-pending','待登录','sales','pending-login',?,?)").run(day, day);
  storage.doc('wecom-api-sync').set(corpId, { warningDay: day, memberWarnings: { seller: { userId: 'seller', code: 84061 } } });
  const deals = createCustomerDeals({ storage, now, dateFor: () => day });
  const history = { customerId, status: 'suggested', ownerId: owner.id, date: day };
  storage.doc('customer-deals').set('ai-old', history);
  assert.equal(deals.pending(id => id.startsWith(owner.id)).length, 1);
  assert.equal((await send(undefined, 200, undefined, customerId)).summary.count, 0);
  assert.equal((await send({ version, decision: 'accept', signature: 'old' }, 409, undefined, customerId, 'crm/suggestion')).code, 'NO_SUGGESTION');
  const { alerts } = await board();
  const ids = alerts.map(row => row.id);
  for (const kind of ['customer:cold', 'system:login', 'system:denied']) {
    assert.ok(ids.some(id => id.startsWith('radar:' + kind + ':')), JSON.stringify(ids));
  }
  assert.ok(!ids.some(id => id.startsWith('radar:customer:deal:')));
  assert.deepEqual(storage.doc('customer-deals').get('ai-old'), history);
});

test('旧登记回执保留采纳标记，撤销非最新订单仍增加版本，旧日报与客户卡共享事务命令', async t => {
  const { add, send, storage, now, owner } = fixture(t);
  const body = { version: add('mine'), amount: 1, requestId: 'old', suggestionSignature: 'historical' };
  const old = { ...await send(body), suggestionResolved: true };
  storage.doc('mobile-deal-receipts').set(JSON.stringify(['mine', 'old']), old);
  const deals = createCustomerDeals({ storage, now, dateFor: () => day, ErrorType: DailyError });
  const daily = createSalesDaily({ storage, deals, now, transaction: storage.transaction,
    loadLeads: () => [storage.getCustomer('mine').body], peopleFor: () => [owner] });
  const legacy = async input => {
    const res = await daily(new Request('https://local.example/daily', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) }), owner.id);
    assert.equal(res.status, 200);
    return (await res.json()).deal;
  };
  const register = { action: 'deal-add', id: 'mine', date: day, amount: 5, requestId: 'daily' };
  const next = await legacy(register);
  assert.deepEqual(await legacy(register), next);
  assert.deepEqual(await send(body), old);
  const view = await send();
  assert.equal(view.version, old.version + 1);
  const older = await send({ version: view.version, requestId: 'r', dealId: old.deal.id, reason: '退' });
  assert.equal(older.version, view.version + 1);
  assert.equal(older.summary.latest.id, next.id);
  const revoke = { action: 'deal-revoke', dealId: next.id, reason: '退', requestId: 'daily-r' };
  assert.deepEqual(await legacy(revoke), await legacy(revoke));
  assert.equal((await send()).version, older.version + 1);
  assert.notEqual(storage.getCustomer('mine').body.crmV2.stage, 'won');
});
