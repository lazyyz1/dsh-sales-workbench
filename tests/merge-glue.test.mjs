import { openLocalWeComDatabase } from '../scripts/legacy-chat-db.mjs';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createBossBoardPluginService } from '../boss-board/index.js';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { withReadProjection } from '../sales-inbox/store/projection.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { legacyToCrmV2 } from '../sales-inbox/modules/crm-v2/legacy-mapping.mjs';
import { createAccountHealthMonitor } from '../sales-inbox/modules/evidence-guard/account-health.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { checkPromisesFromRedlines, confirmedBatchFromEvidence } from '../sales-inbox/modules/merge/callbacks.mjs';
import { can } from '../sales-inbox/platform/authorization.mjs';
import { bossSalesPath } from '../sales-inbox/platform/boss-board.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const origin = 'https://mobile.example';
const api = '/sales/m-api';
const auth = api + '/auth/';
const corpId = 'wwMerge', userId = 'wx-member', tenantKey = 'tenant';
const appId = 'cli_mergeglue', next = '/sales/m/inbox?tab=open#latest';

function fixture(t, overrides = {}, timers = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'merge-glue-'));
  const write = (file, data) => writeFileSync(join(folder, file), JSON.stringify(data));
  write('wecom-sync.config.json', { corpId });
  write('sales-wecom-login.json', { agentId: '100001', agentSecret: 'local-fixture-only' });
  let time = Date.parse('2026-12-08T17:00:00Z');
  const now = () => time;
  let storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage, now });
  const person = accounts.directory.login({ appId, tenantKey, openId: 'ou_merge', userId: 'employee', name: '测试销售' });
  const member = { corpId, userId };
  const calls = [];
  const network = {};
  const options = { dataDir: folder, clock: { now, ...timers }, config: { workerHome: folder, archiveHome: folder, platform: 'linux',
    publicOrigin: origin, company: { tenantKey }, syncDaemon: false, env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32) },
    office: { employeeRoles: { [person.id]: { boss: 'boss', sales: 'sales' } } },
    feishuOAuth: { appId, appSecret: 'local-test-secret', mobileRedirect: origin + auth + 'feishu/callback',
      redirectUrl: origin + '/sales/feishu-return' }, ...overrides },
    async fetch(resource, init) {
      const path = new URL(resource).pathname;
      calls.push(path);
      assert.equal(storage.read(db => db.isTransaction), false);
      if (network[path]) return network[path](resource, init);
      const result = { '/cgi-bin/gettoken': { access_token: 'fake-token' }, '/cgi-bin/auth/getuserinfo': { userid: userId },
        '/cgi-bin/get_jsapi_ticket': { ticket: 'corp-ticket' }, '/cgi-bin/ticket/get': { ticket: 'agent-ticket' },
        '/open-apis/authen/v2/oauth/token': { code: 0, access_token: 'fake-feishu' },
        '/open-apis/authen/v1/user_info': { code: 0, data: { tenant_key: tenantKey, open_id: 'ou_merge', user_id: 'employee' } } }[path];
      assert.ok(result, path);
      return Response.json(result);
    } };
  let core = createWorkbenchCore(options);
  storage = initializeWorkbench(folder);
  t.after(async () => { await core.stop(); storage.close(); rmSync(folder, { force: true, recursive: true }); });
  async function http(path, { token, cookie, body, signal } = {}) {
    const url = new URL(path, origin);
    const form = body instanceof FormData;
    const request = new Request(url, { method: body ? 'POST' : 'GET', body: form ? body : body && JSON.stringify(body), signal,
      headers: { ...(token && { authorization: 'Bearer ' + token }), ...(cookie && { cookie }), ...(!form && { 'content-type': 'application/json' }) } });
    const result = await core.routes.get(routeFor(url.pathname).path)(request);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    return result;
  }
  async function start(provider = 'wecom', params = { next }, cookie) {
    const res = await http(auth + provider + '/start?' + new URLSearchParams(params), { cookie });
    assert.equal(res.status, 302);
    const url = new URL(res.headers.get('location'));
    const header = res.headers.get('set-cookie');
    assert.ok(header.includes('Path=' + auth + provider + '; HttpOnly; SameSite=Lax; Max-Age=300; Secure'));
    if (provider === 'wecom') {
      assert.ok(header.startsWith('sales_mobile_wecom_flow='));
      assert.equal(url.searchParams.get('redirect_uri'), origin + auth + 'wecom/callback');
    }
    return { provider, state: url.searchParams.get('state'), cookie: header.split(';')[0] };
  }
  const finish = ({ provider, state, cookie }) => http(auth + provider + '/callback?' + new URLSearchParams({ state, code: 'mock' }), { cookie });
  const exchange = async code => {
    const res = await http(auth + 'exchange', { body: { code } });
    assert.equal(res.status, 200);
    return res.json();
  };
  const token = async (sessionKind = 'sales_wecom') => (await exchange(core.mobileLogin.issueExchangeCode({ personId: person.id,
    sessionKind, ...(sessionKind === 'sales_wecom' && member) }))).token;
  return { http, start, finish, exchange, token, accounts, storage, person, calls, network, folder, now,
    bind: () => accounts.directory.bind(person.id, member), advance: ms => { time += ms; },
    get core() { return core; }, async restart() {
      await core.stop();
      core = createWorkbenchCore(options);
      storage = initializeWorkbench(folder);
    } };
}

async function loginError(res, status) {
  assert.equal(res.status, status);
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  assert.match(await res.text(), /返回工作台/);
}

test('企微已绑定员工可跨实例回调并换码；错配、缺 Cookie、重放、过期均被拒', async t => {
  const f = fixture(t);
  f.bind();
  const flow = await f.start();
  await loginError(await f.finish({ ...flow, state: 'mismatch' }), 400);
  await loginError(await f.finish({ ...flow, cookie: '' }), 400);
  assert.equal(f.calls.length, 0);
  await f.restart();
  const results = await Promise.all([f.finish(flow), f.finish(flow)]);
  assert.deepEqual(results.map(r => r.status).sort(), [303, 400]);
  const res = results.find(r => r.status === 303);
  assert.match(res.headers.get('set-cookie'), /Max-Age=0/);
  const destination = new URL(res.headers.get('location'), origin);
  const session = await f.exchange(destination.searchParams.get('code'));
  destination.searchParams.delete('code');
  assert.equal(destination.href, origin + next);
  assert.equal(session.sessionKind, 'sales_wecom');
  assert.equal(session.person.id, f.person.id);
  assert.match(session.token, /^dsh_m_/);
  const expired = await f.start();
  f.advance(300_000);
  await loginError(await f.finish(expired), 400);
  assert.deepEqual(f.calls, ['/cgi-bin/gettoken', '/cgi-bin/auth/getuserinfo']);
  const late = await f.start();
  f.network['/cgi-bin/auth/getuserinfo'] = () => {
    f.advance(300_000);
    return Response.json({ userid: userId });
  };
  await loginError(await f.finish(late), 410);
  const cancelled = await f.start();
  await loginError(await f.http(auth + 'wecom/callback?error=denied&state=' + cancelled.state, { cookie: cancelled.cookie }), 400);
  await loginError(await f.finish(cancelled), 400);
});

test('企微绑定票可由飞书绑定回调消费并换出销售会话；跨浏览器缺绑定 Cookie 被拒', async t => {
  const f = fixture(t);
  const response = await f.finish(await f.start());
  assert.equal(response.status, 303);
  const redirect = new URL(response.headers.get('location'), origin);
  assert.equal(redirect.pathname, '/sales/m/bind-feishu');
  const ticket = redirect.searchParams.get('ticket');
  const bindCookie = response.headers.getSetCookie().find(c => c.startsWith('sales_mobile_oauth='))?.split(';')[0];
  assert.ok(bindCookie, '企微回调应下发同浏览器绑定 Cookie');
  // 缺少绑定 Cookie 或携带错误 Cookie 的其他浏览器不能消费该绑定票。
  await loginError(await f.http(auth + 'feishu/start?' + new URLSearchParams({ purpose: 'bind', ticket })), 401);
  await loginError(await f.http(auth + 'feishu/start?' + new URLSearchParams({ purpose: 'bind', ticket }), { cookie: 'sales_mobile_oauth=wrong-cookie' }), 401);
  const completed = await f.finish(await f.start('feishu', { purpose: 'bind', ticket }, bindCookie));
  assert.equal(completed.status, 303);
  const code = new URL(completed.headers.get('location'), origin).searchParams.get('code');
  assert.equal((await f.exchange(code)).sessionKind, 'sales_wecom');
  await loginError(await f.http(auth + 'feishu/start?purpose=bind&ticket=' + ticket), 401);
});

test('沙箱禁读时签名和 OAuth 回调均返回本地拦截码', async t => {
  const f = fixture(t, { sandbox: { enabled: true, allowReads: false } });
  f.bind();
  const sign = await f.http(api + '/wecom/jssdk-sign?' + new URLSearchParams({ url: origin + '/sales/m/' }), { token: await f.token() });
  assert.equal(sign.status, 409);
  assert.equal((await sign.json()).code, 'SANDBOX_BLOCKED');
  const callback = await f.finish(await f.start());
  assert.equal(callback.status, 409);
  assert.match(await callback.text(), /SANDBOX_BLOCKED/);
  assert.deepEqual(f.calls, []);
});

test('企微 OAuth 发起后更换应用，回调消耗旧流程并要求重新授权', async t => {
  const wecom = { sidebarAgentId: '100002', sidebarAgentSecret: 'fixture-sidebar' };
  const f = fixture(t, { wecom });
  f.bind();
  const flow = await f.start();
  wecom.sidebarAgentId = '100003';
  const callback = await f.finish(flow);
  assert.equal(callback.status, 403);
  assert.match(await callback.text(), /WECOM_AGENT_CHANGED/);
  assert.equal(callback.headers.get('location'), null);
  assert.deepEqual(f.calls, []);
  await loginError(await f.finish(flow), 400);
  const late = await f.start();
  f.network['/cgi-bin/auth/getuserinfo'] = () => {
    wecom.sidebarAgentId = '100004';
    return Response.json({ userid: userId });
  };
  const changedWhileWaiting = await f.finish(late);
  assert.equal(changedWhileWaiting.status, 403);
  assert.match(await changedWhileWaiting.text(), /WECOM_AGENT_CHANGED/);
  delete f.network['/cgi-bin/auth/getuserinfo'];
  assert.equal((await f.finish(await f.start())).status, 303);
});

test('未核验与解绑均不发交换码；公开地址缺失与企微故障返回中文错误页', async t => {
  const f = fixture(t);
  f.bind();
  for (const sql of ["binding_status='pending-verify'", "status='unbound'"]) {
    f.storage.transaction(() => f.storage.read(db => db.exec('UPDATE employee_wecom_accounts SET ' + sql)));
    const res = await f.finish(await f.start());
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location'), /^\/sales\/m\/bind-feishu\?ticket=/);
  }
  assert.equal(f.storage.read(db => db.prepare("SELECT count(*) AS n FROM mobile_one_time WHERE kind='exchange'").get().n), 0);
  f.network['/cgi-bin/auth/getuserinfo'] = () => { throw new TypeError('offline'); };
  await loginError(await f.finish(await f.start()), 502);
  await loginError(await fixture(t, { publicOrigin: undefined }).http(auth + 'wecom/start'), 503);
});

test('成交事务返回首次卡片，复核权限、版本和金额；默认红线随交接草稿保存', async t => {
  const f = fixture(t);
  f.bind();
  const token = await f.token();
  const lead = { id: 'local', name: '客户', stage: '已跟进', owner: { id: f.person.id }, wecom: { corpId }, events: [] };
  lead.crmV2 = legacyToCrmV2({ lead, today: '2026-12-09' }).crmV2;
  const { version } = f.storage.insertCustomer(lead);
  const root = api + '/customers/local';
  const spec = routeFor(root + '/deals');
  assert.equal(spec.path, api + '/customers/:id/deals');
  assert.equal(spec.bodyLimit, 16384);
  const body = { version, requestId: 'receipt', amount: '1,020.50', paid: 120, product: ' 课程 ' };
  const send = (changes = {}, id = 'local', session = token) =>
    f.http(api + '/customers/' + id + '/deals', { token: session, body: { ...body, ...changes } });
  for (const changes of [{ paid: 9999 }, { requestId: null }, { requestId: undefined }, { amount: 0 }, { date: '2026-12-10' }]) {
    assert.equal((await send(changes)).status, 400);
  }
  const stale = await send({ version: version + 1 });
  assert.equal(stale.status, 409);
  assert.deepEqual(await stale.json(), { code: 'VERSION_CONFLICT', error: '客户已被更新，请刷新', version });
  assert.equal((await send({}, 'absent')).status, 404);
  assert.equal((await send({}, 'local', await f.token('boss_feishu'))).status, 403);
  f.storage.insertCustomer({ ...lead, id: 'foreign', wecom: { corpId: 'other' } });
  assert.equal((await (await send({}, 'foreign')).json()).code, 'CUSTOMER_NOT_FOUND');
  f.storage.insertCustomer({ ...lead, id: 'legacy', crmV2: undefined });
  assert.equal((await send({}, 'legacy')).status, 409);
  assert.equal(f.storage.doc('customer-deals').entries().length, 0);
  const first = await send();
  assert.equal(first.status, 200);
  const result = await first.json();
  assert.deepEqual(result.deal, { id: result.deal.id, amount: 1020.5, paid: 120, date: '2026-12-09', product: '课程' });
  assert.equal(result.customer.stage, 'won');
  assert.equal(result.version, version + 1);
  assert.equal(f.storage.getCustomer('local').body.crmV2.audit[0].source, 'deal');
  const draft = await f.http(root + '/handoffs', { token, body: { customerVersion: result.version, idempotencyKey: 'draft',
    promises: ['不能包过', '包过', '滚蛋'] } });
  assert.equal(draft.status, 201);
  assert.deepEqual((await draft.json()).body.redlineHits, [
    { index: 1, rule: 'illegal_promise', level: 'block' }, { index: 2, rule: 'service_attitude', level: 'warn' }]);
  f.storage.updateCustomer('local', row => ({ ...row, name: '更新后的名字' }));
  f.advance(86400000);
  const retry = await f.http(root + '/deals', { body, token: await f.token() });
  assert.deepEqual(await retry.json(), result);
  assert.equal(f.storage.doc('customer-deals').entries().length, 1);
  assert.equal((await send({ amount: 999 }, 'local', await f.token())).status, 409);
  f.storage.updateCustomer('local', row => ({ ...row, owner: { id: 'someone-else' } }));
  assert.equal((await send({}, 'local', await f.token())).status, 404);
});

test('老板使用 B 会话进入销售看板，沿用租户、权限和撤权检查', async t => {
  const f = fixture(t);
  f.bind();
  const boss = await f.token('boss_feishu');
  const resolve = token => f.core.bossBoardHost.resolveTeamActor(new Request(origin + bossSalesPath,
    { headers: { authorization: 'Bearer ' + token } }));
  const actor = await resolve(boss);
  assert.equal(actor.realActorId, f.person.id);
  assert.equal(actor.tenantId, tenantKey);
  assert.ok(can(actor, 'boss:board') && can(actor, 'sales:board:read'));
  actor.assertCurrent();
  assert.equal((await resolve(await f.token())).status, 403);
  await f.http(auth + 'logout', { token: boss, body: {} });
  assert.throws(() => actor.assertCurrent(), { status: 401 });
  assert.equal((await resolve(boss)).status, 401);
});

test('JS-SDK 签名复用双票据并拦截签名期间撤权，错误分为输入、会话和上游', async t => {
  const f = fixture(t);
  f.bind();
  const token = await f.token();
  const page = origin + next.split('#')[0];
  const sign = (url, session) => f.http(api + '/wecom/jssdk-sign?' + new URLSearchParams({ url }), { token: session });
  assert.equal((await sign(page)).status, 401);
  assert.equal((await sign(page, await f.token('boss_feishu'))).status, 403);
  for (const invalid of [page + '#hash', 'https://other.test/sales/m/', origin + '/sales/team']) {
    assert.equal((await sign(invalid, token)).status, 400);
  }
  const res = await sign(page, token);
  assert.equal(res.status, 200);
  const signed = await res.json();
  assert.equal(signed.corpId, corpId);
  assert.equal(signed.agentId, '100001');
  for (const name of ['signature', 'agentSignature']) assert.match(signed[name], /^[a-f0-9]{40}$/);
  assert.equal((await sign(page, token)).status, 200);
  assert.equal(f.calls.length, 3);
  f.advance(7200000);
  f.network['/cgi-bin/get_jsapi_ticket'] = () => Response.json({ errcode: 42 });
  assert.equal((await sign(page, token)).status, 502);
  f.network['/cgi-bin/get_jsapi_ticket'] = async () => {
    await f.http(auth + 'logout', { token, body: {} });
    return Response.json({ ticket: 'late' });
  };
  assert.equal((await sign(page, token)).status, 403);
});

test('证据批次按卡片主体和回执顺序拼接，空批次及预期拒绝均返回 null', () => {
  const input = { personId: 'staff', bindingId: 7, customerId: 'card', batchId: 'batch' };
  let rows = [{ direction: 'incoming', content: '问题' }, { direction: 'outgoing', content: '答复' }];
  const store = { getCustomer(id) { assert.equal(id, input.customerId); return { body: { wecom: { corpId } } }; },
    getConfirmedBatch(options) {
      assert.deepEqual(options, { tenantKey, corpId, ...input });
      if (rows instanceof Error) throw rows;
      return rows;
    } };
  const read = confirmedBatchFromEvidence(store, { tenantKey });
  assert.deepEqual(read(input), { text: '客户：问题\n我方：答复' });
  for (rows of [null, [], ...[400, 403].map(status => Object.assign(new Error(), { status }))]) assert.equal(read(input), null);
  rows = Object.assign(new Error(), { status: 500 });
  assert.throws(() => read(input), { status: 500 });
  assert.deepEqual(checkPromisesFromRedlines(['普通承诺']), []);
});

test('A 的 SQLite 证据库按保存的消息顺序读取，撤销后同一批次不可用', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = createEvidenceStore(db);
  const customerId = weComCustomerId(corpId, 'external');
  const input = { personId: 'sales', bindingId: 7, customerId, batchId: 'ordered' };
  const scope = { tenantKey, corpId, customerId, batchId: input.batchId };
  store.appendMessages([
    { ...scope, id: 'a', source: 'screenshot_vlm', direction: 'outgoing', content: '答复' },
    { ...scope, id: 'b', source: 'screenshot_vlm', direction: 'incoming', content: '问题' },
  ]);
  const read = confirmedBatchFromEvidence(store, { tenantKey, getCustomer: () => ({ wecom: { corpId } }) });
  assert.equal(read(input), null);
  assert.equal(store.getConfirmedBatch(scope), null);
  assert.equal(store.getConfirmedBatch(scope, { allowUnscopedSystem: true }), null);
  db.prepare(`INSERT INTO confirmed_screenshot_batches
    (batch_id, tenant_id, corp_id, customer_id, evidence_ids_json, committed_at) VALUES (?,?,?,?,?,?)`)
    .run(input.batchId, tenantKey, corpId, customerId, JSON.stringify(['b', 'a']), Date.now());
  assert.equal(read(input), null);
  db.prepare('UPDATE confirmed_screenshot_batches SET person_id=?, binding_id=? WHERE batch_id=?')
    .run(input.personId, String(input.bindingId), input.batchId);
  for (const change of [{ personId: 'other' }, { bindingId: 8 }, { bindingId: undefined }, { batchId: 'other' },
    { customerId: weComCustomerId(corpId, 'other') }]) assert.equal(read({ ...input, ...change }), null);
  assert.equal(read(input).text, '客户：问题\n我方：答复');
  assert.equal(store.getConfirmedBatch(scope), null);
  assert.deepEqual(store.getConfirmedBatch({ ...scope, personId: input.personId }).map(row => row.id), ['b', 'a']);
  store.revokeByBatchId(scope);
  assert.equal(read(input), null);
});

const screenshotVlm = { apiBaseUrl: 'https://vision.example/v1', model: 'fixture-vision', apiKey: 'fixture-key' };
function evidenceCustomer(f, externalId = 'partner') {
  const id = weComCustomerId(corpId, externalId);
  const lead = { id, name: '张老师', stage: '已跟进', tenantKey, owner: { id: f.person.id },
    wecom: { corpId, externalId }, events: [] };
  lead.crmV2 = legacyToCrmV2({ lead, today: '2026-12-09' }).crmV2;
  f.storage.insertCustomer(lead);
  return { id, path: api + '/customers/' + id };
}

function images(count = 1, bytes = 8) {
  const buffer = Buffer.alloc(bytes);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(buffer);
  const form = new FormData();
  for (let i = 0; i < count; i++) form.append('images', new Blob([buffer], { type: 'image/png' }), 'chat.png');
  return form;
}

test('默认装配在主库保留截图待扫记录，重启补扫后老板销售看板返回十项 V2 指标（含上传情况）', async t => {
  const f = fixture(t, { screenshotVlm, mobileAi: { enabled: true },
    intakeMaster: { fetchEvents: () => ({ instanceEpoch: 'test', watermark: 0, events: [] }) } }, { setInterval, clearInterval });
  f.bind();
  const token = await f.token();
  const boss = await f.token('boss_feishu');
  const { path, id } = evidenceCustomer(f);
  f.storage.updateCustomer(id, lead => ({ ...lead, firstContacted: true,
    crmV2: { ...lead.crmV2, stage: 'contacting', sabcGrade: 'A', nextFollowAt: '2026-12-01' } }));
  const second = evidenceCustomer(f, 'second').id;
  f.storage.updateCustomer(second, lead => ({ ...lead, firstContacted: false,
    crmV2: { ...lead.crmV2, stage: 'new', sabcGrade: 'S', identity:'teacher' } }));
  f.storage.transaction(() => f.storage.read(db => {
    createAccountHealthMonitor(db);
    const at = new Date(f.now()).toISOString();
    db.prepare("INSERT INTO account_health(corp_id,userid,status,updated_at) VALUES(?,?,'danger',?)").run(corpId, userId, at);
    const fact = db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,owner_id,
      event_type,occurred_at,business_date,created_at) VALUES(?,?,?,?,?,?,?,?,'2026-12-09',?)`);
    for (const [customer, type] of [[id, 'added'], [second, 'added'], [second, 'deleted_by_customer']])
      fact.run(customer + type, tenantKey, corpId, customer, userId, f.person.id, type, at, at);
  }));
  const messages = [{ direction: 'incoming', content: '能通过吗' }, { direction: 'outgoing', content: '保证通过' }];
  f.network['/v1/chat/completions'] = () => Response.json({ choices: [{ message: {
    content: JSON.stringify({ chatPartnerTitle: '其他姓名', messages }) } }] });
  const upload = await f.http(path + '/screenshots', { token, body: images() });
  assert.equal(upload.status, 200);
  const { pendingBatchId, riskVersion, messages: staged } = await upload.json();
  assert.ok(pendingBatchId);

  // 模拟提交后进程退出，原实例没有机会执行提交后的异步回调。
  const deferred = t.mock.method(globalThis, 'setImmediate', () => {});
  try {
    const confirmed = await f.http(path + '/screenshots/confirm', { token, body: { pendingBatchId, riskVersion,
      highRiskConfirmed: true, confirmationSchema: 2, messages: staged.map(row => ({ ...row, sourceIndex: row.index })) } });
    assert.equal(confirmed.status, 200);
    assert.equal((await confirmed.json()).insertedCount, 2);
  } finally { deferred.mock.restore(); }

  const reader = new DatabaseSync(f.storage.filename, { readOnly: true });
  try {
    const queue = reader.prepare(`SELECT q.status, q.owner_id, e.direction, e.content FROM redline_pending_scans q
      JOIN evidence_messages e ON e.id=q.evidence_id AND e.version=q.evidence_version WHERE e.batch_id=?`);
    const alerts = reader.prepare('SELECT category FROM redline_alerts WHERE customer_id=?');
    const expected = { owner_id: f.person.id, direction: 'outgoing', content: '保证通过' };
    const statuses = () => queue.all(pendingBatchId).map(row => ({ ...row }));
    assert.deepEqual(statuses(), [{ ...expected, status: 'pending' }]);
    assert.deepEqual(alerts.all(id), []);
    await f.restart();
    assert.deepEqual(statuses(), [{ ...expected, status: 'pending' }]);
    const info = t.mock.method(console, 'info', () => {});
    await f.core.start();
    assert.deepEqual(info.mock.calls.map(call => call.arguments[0]).filter(line =>
      typeof line === 'string' && line.startsWith('截图识别服务：')), ['截图识别服务：screenshot-vlm / fixture-vision']);
    await new Promise(setImmediate);
    assert.deepEqual(statuses(), [{ ...expected, status: 'done' }]);
    assert.deepEqual(alerts.all(id).map(row => row.category), ['illegal_promise']);
  } finally { reader.close(); }

  const board = createBossBoardPluginService({ getHost: () => f.core.bossBoardHost, now: f.now });
  const response = await board.handleWeb(new Request(origin + bossSalesPath, { headers: { authorization: 'Bearer ' + boss } }));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).v2Summary, { newCustomers: 2, deletedByCustomer: 1, singleDeleteRate: 0.5,
    // 逾期客户今天刚确认截图入档 → 今日已跟进，不再计入逾期。
    p0Urgent: 1, p1Overdue: 0, saPipeline: 2, saTeachers: 1, saOverdue: 0, saHealth: 1, uploadSuggested: 1, uploadWeekDone: 1, redlineOpen: 1, riskyAccounts: 1 });
});

test('手机与 PC 证据分页保留历史来源，详情时间线和画像不透出证据枚举，聊天沿用原来源', async t => {
  const f = fixture(t);
  f.bind();
  const { id, path } = evidenceCustomer(f);
  const login = { appId, tenantKey, openId: 'ou_merge', userId: 'employee', name: '测试销售' };
  const cookie = f.accounts.loginCompanyFeishu(login, login).headers.get('set-cookie').split(';')[0];
  const session = f.accounts.teamSession(cookie, appId, tenantKey);
  const pc = f.core.mobileLogin.issuePcSession(session, cookie.split('=')[1]);
  const store = createEvidenceStore(f.storage.open());
  store.appendMessages([1, 2].map(i => ({ tenantKey, corpId, customerId: id, nativeId: 'old' + i,
    source: 'legacy_collector', direction: 'incoming', content: '我想先了解儿童编程' + i, occurredAt: Date.UTC(2026, 11, i) })));
  for (const token of [await f.token(), pc.token]) {
    const get = async url => {
      const response = await f.http(url, { token });
      assert.equal(response.status, 200, url);
      return response.json();
    };
    const first = await get(path + '/evidence?limit=1');
    const last = await get(path + '/evidence?limit=1&cursor=' + first.nextCursor);
    for (const page of [first, last]) {
      assert.equal(page.messages[0].source, 'legacy_collector');
      assert.equal(page.latestActive.source, 'legacy_collector');
      assert.equal(page.latestActive.nativeId, 'old2');
      assert.equal(Object.hasOwn(page.messages[0], 'legacy_sent_at'), false);
    }
    assert.equal(last.messages[0].nativeId, 'old1');
    for (const url of [api + '/customers', path, path + '/portrait',
      api + '/customers/by-external?corpId=' + corpId + '&externalId=partner']) {
      assert.doesNotMatch(JSON.stringify(await get(url)), /legacy_collector/);
    }
  }
  const response = await f.core.routes.get('/api/sales/chat-workspace')(
    new Request(origin + '/api/sales/chat-workspace?mode=single&lead=' + id));
  const chat = await response.json();
  assert.deepEqual(chat.active.messages.map(row => row.source), ['employee-local', 'employee-local']);
  assert.doesNotMatch(JSON.stringify(chat), /legacy_collector/);
  for (const [route, query] of [['daily', '?view=customer-dossier&id=' + id], ['followup', '?lead=' + id]]) {
    const url = '/api/sales/' + route;
    const result = await f.core.routes.get(url)(new Request(origin + url + query));
    assert.equal(result.status, 200, url);
    assert.doesNotMatch(JSON.stringify(await result.json()), /legacy_collector/);
  }
});

test('证据分页使用主库；转交后只读，跨租户和未登记主体返回同一 404', async t => {
  const f = fixture(t);
  f.bind();
  const token = await f.token();
  const { id, path } = evidenceCustomer(f);
  const list = query => f.http(path + '/evidence' + query, { token });
  const { canEdit, readOnly, access, ...empty } = await (await list('')).json();
  assert.deepEqual(empty, { messages: [], nextCursor: null, coverage: 'none', latestActive: null });
  assert.deepEqual([canEdit,readOnly,access.relation], [true,false,'owner']);
  const db = f.storage.open();
  const store = createEvidenceStore(db);
  f.storage.transaction(() => {
    assert.equal(f.storage.read(conn => conn), db);
    store.appendMessages([1, 2].map(i => ({ tenantKey, corpId, customerId: id, id: 'ev' + i, direction: 'incoming',
      source: 'wecom_archive', content: '证据' + i, occurredAt: Date.UTC(2026, 0, i) })));
  });
  const first = await (await list('?limit=1')).json();
  assert.equal(first.coverage, 'covered');
  assert.equal(first.messages[0].id, 'ev2');
  const last = await (await list('?limit=1&cursor=' + first.nextCursor)).json();
  assert.deepEqual(last.messages.map(row => row.id), ['ev1']);
  assert.equal(last.nextCursor, null);
  f.storage.updateCustomer(id, row => ({ ...row, owner: { id: 'other' } }));
  const transferred = await (await list('')).json();
  assert.equal(transferred.readOnly, true);
  assert.deepEqual(transferred.messages.map(row => row.id), ['ev2', 'ev1']);
  for (const change of [{ wecom: { corpId: 'other' } }, { tenantKey: 'other' }]) {
    f.storage.updateCustomer(id, row => ({ ...row, wecom: { corpId }, tenantKey, owner: { id: f.person.id }, ...change }));
    const denied = await list('');
    assert.equal(denied.status, 404);
    assert.equal((await denied.json()).code, 'CUSTOMER_NOT_FOUND');
  }
});

test('截图模型缺失与大小限制在发起模型调用前返回，确认 JSON 限 5 MiB', async t => {
  const f = fixture(t, { mobileAi: { enabled: true } });
  f.bind();
  const token = await f.token();
  const { path } = evidenceCustomer(f);
  const absent = await f.http(path + '/screenshots', { token, body: images() });
  assert.equal(absent.status, 503);
  assert.equal((await absent.json()).code, 'VLM_UNCONFIGURED');
  assert.equal(f.calls.length, 0);
  const configured = fixture(t, { screenshotVlm, mobileAi: { enabled: true } });
  configured.bind();
  const options = { token: await configured.token() };
  const url = evidenceCustomer(configured).path + '/screenshots';
  for (const [endpoint, body] of [[url, images(10)], [url, images(1, 10 * 1024 ** 2 + 1)],
    [url + '/confirm', { pendingBatchId: 'x'.repeat(5 * 1024 * 1024) }]]) {
    const res = await configured.http(endpoint, { ...options, body });
    assert.equal(res.status, 413);
    assert.equal((await res.json()).code, 'BODY_TOO_LARGE');
  }
  assert.equal(configured.calls.length, 0);
});

test('截图复用当前 DeepSeek 模型或单独指定模型（缺省、全空同样复用），只扣全局额度', async t => {
  for (const [screenshotVlm, expected] of [[undefined, 'workbench-test-model'], [{ apiBaseUrl: ' ', apiKey: '', model: '' }, 'workbench-test-model'],
    [{ model: 'fixture-screenshot-model' }, 'fixture-screenshot-model']]) {
    const f = fixture(t, { mobileAi: { enabled: true, dailyLimit: 0 }, modelQuota: 1,
      screenshotVlm,
      env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32), DEEPSEEK_API_KEY: 'workbench-test-key', SALES_PROFILE_MODEL: 'workbench-test-model' } });
    f.bind();
    const token = await f.token();
    const { path } = evidenceCustomer(f);
    const upload = () => f.http(path + '/screenshots', { token, body: images() });
    f.network['/chat/completions'] = (url, init) => {
      assert.equal(String(url), 'https://api.deepseek.com/chat/completions');
      assert.equal(init.headers.authorization, 'Bearer workbench-test-key');
      const { model, messages } = JSON.parse(init.body);
      assert.equal(model, expected);
      const [instruction, image] = messages[0].content;
      assert.equal(instruction.type, 'text');
      assert.ok(instruction.text.length);
      assert.deepEqual(image, { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } });
      return Response.json({ choices: [{ message: { content: JSON.stringify({ chatPartnerTitle: '张老师',
        messages: [{ direction: 'incoming', content: '你好' }] }) } }] });
    };
    const first = await upload();
    assert.equal(first.status, 200);
    assert.equal((await first.json()).status, 'pending_confirmation');
    const retry = images();
    retry.append('forceRecognize','1');
    const limited = await f.http(path + '/screenshots', { token, body: retry });
    assert.equal(limited.status, 429);
    assert.equal((await limited.json()).code, 'MODEL_LIMIT');
    assert.deepEqual(f.calls, ['/chat/completions']);
    assert.deepEqual(f.storage.doc('mobile-ai-daily-usage').entries(), []);
    const receipts = f.storage.doc('model-task-receipts').entries();
    assert.equal(receipts.length, 1);
    assert.equal(receipts[0][1].state, 'success');
  }
});

test('截图覆盖地址只支持 HTTPS 且地址密钥模型须配齐', async t => {
  for (const override of [{ apiBaseUrl: 'http://vision.example', model: 'm', apiKey: 'k' },
    { apiBaseUrl: screenshotVlm.apiBaseUrl }, { apiKey: 'k' }, { apiKey: 'k', model: 'm' },
    { apiBaseUrl: screenshotVlm.apiBaseUrl, apiKey: 'k' }]) {
    const f = fixture(t, { screenshotVlm: override, mobileAi: { enabled: true },
      env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32), DEEPSEEK_API_KEY: 'fixture-default' } });
    f.bind();
    const res = await f.http(evidenceCustomer(f).path + '/screenshots', { token: await f.token(), body: images() });
    assert.equal(res.status, 503);
    assert.equal((await res.json()).code, 'VLM_CONFIG_INVALID');
    assert.deepEqual(f.calls, []);
  }
});

test('截图按企业、租户和主客户标题复核，不读取完整客户列表', async t => {
  const f = fixture(t, { screenshotVlm, mobileAi: { enabled: true } });
  f.bind();
  const token = await f.token();
  const { id, path } = evidenceCustomer(f);
  const name = '张老师 Li';
  f.storage.updateCustomer(id, row => ({ ...row, name, wecom: { ...row.wecom, name: '["别名"]' } }));
  const foreignOwner = f.accounts.directory.login({ appId, tenantKey: 'foreign', openId: 'ou_foreign', name: '外租户销售' });
  const base = { name, wecom: { corpId }, tenantKey, owner: { id: f.person.id } };
  for (const excluded of [{ id: 'DEMO-card' }, { id: 'TEST-card' }, { id: 'invalid id' }, { id: 'pilot', feishuPilot: true }]) {
    f.storage.insertCustomer({ ...base, ...excluded });
  }
  const other = evidenceCustomer(f, 'second');
  f.network['/v1/chat/completions'] = () => Response.json({ choices: [{ message: {
    content: JSON.stringify({ chatPartnerTitle: name, messages: [{ content: '你好' }] }) } }] });
  const list = t.mock.method(f.storage, 'listCustomers');
  for (const [label, change, ambiguous] of [
    ['空标题、自身和非主客户', { name: '　' }, false],
    ['企业不同', { wecom: { corpId: 'foreign' } }, false],
    ['缺少企业', { wecom: {} }, false],
    ['企业为空字符串', { wecom: { corpId: '' } }, false],
    ['显式外租户优先于负责人', { tenantKey: 'foreign' }, false],
    ['历史卡本租户负责人', { tenantKey: undefined }, true],
    ['历史卡外租户负责人', { tenantKey: undefined, owner: { id: foreignOwner.id } }, false],
    ['姓名全角、大小写和空白', { name: '张 老师　ｌＩ' }, true],
    ['企微名', { name: '其他', wecom: { corpId, name } }, true],
    ['企微备注', { name: '其他', wecom: { corpId, remark: name } }, true],
    ['普通备注回退', { name: '其他', remark: name, wecom: { corpId, remark: null } }, true],
    ['企微空备注优先', { name: '其他', remark: name, wecom: { corpId, remark: '' } }, false],
    ['非字符串标题', { name: ['别名'] }, false],
  ]) {
    f.storage.updateCustomer(other.id, row => ({ ...row, ...base, remark: undefined, ...change }));
    f.advance(61_000); // 每次上传分处不同的限流窗口。
    const body = images();
    body.append('forceRecognize','1');
    const response = await f.http(path + '/screenshots', { token, body });
    assert.equal(response.status, 200, label);
    const result = await response.json();
    assert.equal(result.status, 'pending_confirmation', label);
    assert.equal(result.mismatchWarning, ambiguous, label);
    if (ambiguous) assert.equal(result.mismatchReason, 'ambiguous_name', label);
  }
  assert.equal(list.mock.callCount(), 0);
});

test('识别期间新增同名客户或客户改名，截图只进入待确认批次', async t => {
  for (const change of ['duplicate', 'rename', 'wecom-name', 'remark']) {
    const f = fixture(t, { screenshotVlm, mobileAi: { enabled: true } });
    f.bind();
    const token = await f.token();
    const { path, id } = evidenceCustomer(f);
    f.network['/v1/chat/completions'] = () => {
      if (change === 'duplicate') evidenceCustomer(f, 'second');
      else if (change === 'rename') f.storage.updateCustomer(id, lead => ({ ...lead, name: '李老师' }));
      else f.storage.updateCustomer(id, lead => ({ ...lead, wecom: { ...lead.wecom, [change === 'remark' ? 'remark' : 'name']: '李老师' } }));
      return Response.json({ choices: [{ message: { content: JSON.stringify({ chatPartnerTitle: '张老师',
        messages: [{ direction: 'incoming', content: '你好' }] }) } }] });
    };
    const response = await f.http(path + '/screenshots', { token, body: images() });
    assert.equal(response.status, 200);
    const batch = await response.json();
    assert.equal(batch.status, 'pending_confirmation');
    assert.equal(batch.mismatchReason, change === 'duplicate' ? 'ambiguous_name' : 'title_mismatch');
    assert.equal(batch.customerName, change === 'rename' ? '李老师' : '张老师');
    assert.deepEqual((await (await f.http(path + '/evidence', { token })).json()).messages, []);
    assert.equal((await (await f.http(path + '/screenshots/confirm', { token, body: { pendingBatchId: batch.pendingBatchId,
      highRiskConfirmed: true, riskVersion: batch.riskVersion, confirmationSchema: 2,
      messages: batch.messages.map(row => ({ ...row, sourceIndex: row.index })) } })).json()).status, 'committed');
  }
});

test('截图外发关闭、沙箱禁用模型、全局熔断时保留各自错误码', async t => {
  for (const [code, status, config] of [
    ['AI_DISABLED', 503, { mobileAi: { enabled: false } }],
    ['SANDBOX_BLOCKED', 409, { mobileAi: { enabled: true }, sandbox: { enabled: true, allowModel: false } }],
    ['MODEL_PAUSED', 503, { mobileAi: { enabled: true } }],
  ]) {
    const f = fixture(t, { screenshotVlm, ...config });
    f.bind();
    const token = await f.token();
    const { path } = evidenceCustomer(f);
    if (code === 'MODEL_PAUSED') f.storage.doc('model-usage').set('circuit', { pausedUntil: Date.UTC(2027, 0, 1) });
    const res = await f.http(path + '/screenshots', { token, body: images() });
    assert.equal(res.status, status);
    assert.equal((await res.json()).code, code);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.storage.doc('model-task-receipts').entries(), []);
  }
});

test('截图确认后可被 coach 读取，红线按销售、团队主管及老板权限处置', async t => {
  const f = fixture(t, { screenshotVlm, mobileAi: { enabled: true },
    env: { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32), DEEPSEEK_API_KEY: 'fake-coach-key' } });
  f.bind();
  const token = await f.token();
  const { path, id } = evidenceCustomer(f);
  const text = '保证通过，请扫我的微信收款';
  const messages = [{ direction: 'incoming', content: '有保障吗' }, { direction: 'outgoing', content: text }];
  f.network['/v1/chat/completions'] = (url, init) => {
    assert.equal(String(url), 'https://vision.example/v1/chat/completions');
    assert.equal(init.headers.authorization, 'Bearer fixture-key');
    assert.ok(init.signal instanceof AbortSignal);
    const body = JSON.parse(init.body);
    assert.equal(body.model, 'fixture-vision');
    assert.match(body.messages[0].content[1].image_url.url, /^data:image\/png;base64,/);
    return Response.json({ choices: [{ message: { content: JSON.stringify({ chatPartnerTitle: '其他姓名', messages }) } }] });
  };
  const uploaded = await f.http(path + '/screenshots', { token, body: images() });
  assert.equal(uploaded.status, 200);
  const { status, pendingBatchId, riskVersion, messages: staged } = await uploaded.json();
  assert.equal(status, 'pending_confirmation');
  assert.ok(existsSync(join(f.folder, 'sales-screenshots', 'screenshot-' + pendingBatchId, '1.png')));
  const coach = () => f.http(api + '/sidebar/coach', { token, body: { customerId: id, batchIds: [pendingBatchId] } });
  assert.equal((await (await coach()).json()).code, 'BATCH_NOT_CONFIRMED');
  const confirmed = await f.http(path + '/screenshots/confirm', { token, body: { pendingBatchId, riskVersion,
    highRiskConfirmed: true, confirmationSchema: 2, messages: staged.map(row => ({ ...row, sourceIndex: row.index })) } });
  assert.equal(confirmed.status, 200);
  assert.equal((await confirmed.json()).batchId, pendingBatchId);
  f.network['/chat/completions'] = (_, init) => {
    const context = JSON.parse(JSON.parse(init.body).messages[1].content);
    assert.deepEqual(context.screenshots, ['客户：有保障吗\n我方：' + text]);
    const rows = [{ section: 'diagnosis' }, { delta: '客户需要保障' }, { section: 'approach' }, { delta: '解释服务边界' },
      { drafts: [{ text: '可以说明服务范围', refs: [] }, { text: '先了解需求', refs: [] }] }];
    const frame = { choices: [{ delta: { content: rows.map(row => JSON.stringify(row)).join('\n') } }] };
    return new Response('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n');
  };
  const coached = await coach();
  assert.equal(coached.status, 200);
  assert.match(await coached.text(), /event: done/);
  await new Promise(resolve => setImmediate(resolve));
  const alerts = api + '/redline/alerts';
  assert.equal((await f.http(alerts, { token })).status, 403);
  const boss = await f.token('boss_feishu');
  const [alert] = await (await f.http(alerts + '?status=open&limit=1', { token: boss })).json();
  assert.equal(alert.customerId, id);
  const act = (token, changes) => f.http(alerts + '/' + alert.id + '/resolve', { token, body: {
    expectedVersion: alert.version, expectedEvidenceVersion: alert.evidenceVersion, action: 'confirm', ...changes } });
  const denied = await act(token);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, 'FORBIDDEN_SCOPE');
  assert.equal((await (await act(boss, { expectedVersion: 7 })).json()).code, 'VERSION_CONFLICT');
  assert.equal((await (await act(boss, { expectedEvidenceVersion: 7 })).json()).code, 'EVIDENCE_REVOKED');
  const supervisor = f.accounts.directory.login({ appId, tenantKey, openId: 'ou_sup', userId: 'sup', name: '主管' });
  f.accounts.directory.bind(supervisor.id, { corpId, userId: 'sup' });
  const access = (id, role, team) => f.storage.transaction(() => f.storage.read(db =>
    db.prepare('INSERT OR REPLACE INTO people_access VALUES (?,?,?)').run(id, JSON.stringify([role]), JSON.stringify([team]))));
  access(f.person.id, 'sales_rep', 'east');
  access(supervisor.id, 'sales_manager', 'west');
  const manager = (await f.exchange(f.core.mobileLogin.issueExchangeCode({ personId: supervisor.id, sessionKind: 'sales_wecom',
    corpId, userId: 'sup' }))).token;
  assert.equal((await (await f.http(alerts, { token: manager })).json())[0].id, alert.id);
  const reviewed = await act(manager);
  assert.equal(reviewed.status, 200);
  const reviewedAlert = await reviewed.json();
  assert.deepEqual([reviewedAlert.status, reviewedAlert.resolvedBy], ['confirmed', supervisor.id]);
  assert.equal((await act(boss)).status, 409);
  const [remaining] = await (await f.http(alerts, { token: boss })).json();
  const resolved = await f.http(alerts + '/' + remaining.id + '/resolve', { token: boss, body: {
    expectedVersion: remaining.version, expectedEvidenceVersion: remaining.evidenceVersion, action: 'remediate', note: '已复核' } });
  assert.equal(resolved.status, 200);
  assert.equal((await resolved.json()).status, 'remediated');
});

test('上传取消传到视觉模型，取消后没有待确认批次或证据', { timeout: 15000 }, async t => {
  const f = fixture(t, { screenshotVlm, mobileAi: { enabled: true } });
  f.bind();
  const token = await f.token();
  const { path } = evidenceCustomer(f);
  const client = new AbortController(), started = Promise.withResolvers();
  f.network['/v1/chat/completions'] = (_, { signal }) => new Promise((_resolve, reject) => {
    started.resolve();
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const uploading = f.http(path + '/screenshots', { token, body: images(), signal: client.signal });
  await started.promise;
  client.abort();
  const cancelled = await uploading;
  assert.equal(cancelled.status, 499);
  assert.equal((await cancelled.json()).code, 'CLIENT_DISCONNECTED');
  assert.equal(f.storage.read(db => db.prepare('SELECT count(*) AS n FROM pending_screenshot_batches').get().n), 0);
  assert.deepEqual((await (await f.http(path + '/evidence', { token })).json()).messages, []);
});

test('侧边栏应用覆盖授权和签名；缺少配对密钥时回退登录应用', async t => {
  for (const [wecom, expected] of [[{ sidebarAgentId: '100002', sidebarAgentSecret: 'sidebar-test' }, '100002'],
    [{ sidebarAgentId: '100002' }, '100001']]) {
    const f = fixture(t, { wecom });
    f.bind();
    const start = await f.http(auth + 'wecom/start');
    assert.equal(new URL(start.headers.get('location')).searchParams.get('agentid'), expected);
    f.network['/cgi-bin/gettoken'] = resource => {
      assert.equal(new URL(resource).searchParams.get('corpsecret'), expected === '100002' ? 'sidebar-test' : 'local-fixture-only');
      return Response.json({ access_token: 'fake-token' });
    };
    const signed = await f.http(api + '/wecom/jssdk-sign?' + new URLSearchParams({ url: origin + '/sales/m/' }), { token: await f.token() });
    assert.equal((await signed.json()).agentId, expected);
  }
});

test('服务重复启动仅各登记一次截图和老板大脑清理，两个计时器均 unref 并在停止时清除', async t => {
  const timers = new Set();
  const f = fixture(t, {}, { setInterval(callback, interval) {
    const handle = { callback, interval, unref() { this.unreferenced = true; } };
    timers.add(handle);
    return handle;
  }, clearInterval(handle) { timers.delete(handle); } });
  await f.core.start();
  const initial = [...timers].filter(handle => handle.interval === 3600_000);
  await f.core.start();
  const names = f.core.health().scheduler.timers;
  const cleanups = ['screenshot-cleanup', 'boss-brain-cleanup'];
  for (const task of cleanups) assert.equal(names.filter(name => name === task).length, 1, task);
  const handles = [...timers].filter(handle => handle.interval === 3600_000);
  assert.equal(handles.length, cleanups.length);
  assert.deepEqual(handles, initial);
  for (const handle of handles) assert.equal(handle.unreferenced, true);
  await f.core.stop();
  for (const handle of handles) assert.equal(timers.has(handle), false);
});

test('确认截图刷新旧工作区、档案队列、飞书文字时间线及两端客户卡', async t => {
  const f = fixture(t, { screenshotVlm, mobileAi: { enabled: true } });
  f.bind();
  const token = await f.token();
  const { id, path } = evidenceCustomer(f);
  f.storage.updateCustomer(id, row => ({ ...row, crmV2: { ...row.crmV2, stage: 'contacting',
    sabcGrade: 'A', gradeSource: 'manual', gradeReviewAt: new Date(f.now() - 86400000).toISOString() } }));
  const login = f.accounts.loginCompanyFeishu({ appId, tenantKey, openId: 'ou_merge', userId: 'employee' }, { tenantKey }, true);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const workspace = async () => {
    const request = new Request(origin + '/api/sales/chat-workspace?mode=single&lead=' + id);
    const result = await f.core.routes.get('/api/sales/chat-workspace')(request);
    assert.equal(result.status, 200);
    return (await result.json()).active.messages;
  };
  const cards = async expected => {
    const mobile = await (await f.http(path, { token })).json();
    const list = await (await f.http(api + '/customers', { token })).json();
    const pc = await (await f.http('/sales/team-api/customers?view=list', { cookie })).json();
    for (const card of [mobile.customer, list.items.find(c => c.id === id), pc.leads.find(c => c.id === id),
      (await (await f.http('/sales/team-api/customers?view=detail&id=' + id, { cookie })).json()).lead]) {
      assert.deepEqual(card.screenshotUpload, expected);
    }
  };
  const reviewList = async () => (await (await f.http(api + '/customers?bucket=GRADE_UPDATE', { token })).json()).items.map(card => card.id);
  assert.ok((await reviewList()).includes(id));
  await cards({ suggested: true, lastUploadedAt: null });
  f.network['/v1/chat/completions'] = () => Response.json({ choices: [{ message: { content: JSON.stringify({
    chatPartnerTitle: '张老师', messages: [{ direction: 'incoming', content: '想了解课程', timeText: '昨天 10:21' },
      { direction: 'unknown', content: '方向不明' }] }) } }] });
  const upload = async () => (await f.http(path + '/screenshots', { token, body: images() })).json();
  const draft = await upload();
  const discarded = await f.http(path + '/screenshots/discard', { token, body: { pendingBatchId: draft.pendingBatchId } });
  assert.deepEqual(await discarded.json(), { status: 'discarded' });
  const { pendingBatchId, messages } = await upload();
  await withReadProjection(async () => {
    assert.deepEqual(await workspace(), []);
    const invalid = await f.http(path + '/screenshots/confirm', { token, body: { pendingBatchId } });
    assert.equal((await invalid.json()).code, 'DIRECTION_REQUIRED');
    const result = await f.http(path + '/screenshots/confirm', { token, body: {
      pendingBatchId, confirmationSchema: 2, messages: [{ ...messages[0], sourceIndex: 0 }] } });
    assert.deepEqual(await result.json(), { status: 'committed', batchId: pendingBatchId,
      insertedCount: 1, dedupedCount: 0, dedupSkippedCount: 0, customerId: id, customerVersion: f.storage.getCustomer(id).version,
      coachEligible: true });
    assert.deepEqual(await workspace(), [{ id: 'shot-' + pendingBatchId + '-00000000', at: '2026-12-08T02:21:00.000Z',
      direction: 'incoming', text: '想了解课程', source: '截图', type: 'text', timeEstimated: false, observedAt: new Date(f.now()).toISOString() }]);
  });
  assert.equal((await reviewList()).includes(id), false);
  assert.equal(f.storage.getCustomer(id).body.crmV2.gradeReviewAt, new Date(f.now()).toISOString());
  const db = f.storage.open();
  assert.ok(db.prepare('SELECT generation FROM customer_dossier_jobs WHERE lead=?').get(id).generation > 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM evidence_messages WHERE direction='unknown'").get().n, 0);
  const task = f.core.followup.requestTask(id, f.person.id);
  const handle = f.core.followup.claim(task.id);
  const sources = f.core.followup.service.context(handle, {}).units.flatMap(unit => unit.sources);
  assert.deepEqual(sources.map(s => [s.source, s.from, s.text]), [['截图', '客户', '想了解课程']]);
  assert.ok(sources.every(s => !Object.hasOwn(s, 'mediaRef')));
  await cards({ suggested: false, lastUploadedAt: new Date(f.now()).toISOString() });
  createEvidenceStore(db).revokeBatch({ tenantKey, corpId, customerId: id, batchId: pendingBatchId });
  assert.deepEqual(await workspace(), []);
  await cards({ suggested: true, lastUploadedAt: null });
});

test('识图未配置、上游错误、超时、非 JSON、空消息均清除原图且无草稿证据', async t => {
  for (const [code, status, mode] of [
    ['VLM_UNCONFIGURED',503,'missing'], ['VLM_UPSTREAM_ERROR',502,'upstream'], ['VLM_TIMEOUT',504,'timeout'],
    ['AI_OUTPUT_INVALID',422,'malformed'], ['EMPTY_EXTRACTION',422,'empty'],
  ]) {
    const f = fixture(t, { screenshotVlm: mode === 'missing' ? undefined : screenshotVlm, mobileAi: { enabled: true } });
    f.bind();
    const { path } = evidenceCustomer(f);
    const token = await f.token();
    let timer;
    if (mode === 'timeout') {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      timer = t.mock.method(AbortSignal, 'timeout', ms => timeout(ms === 60000 ? 1 : ms));
    }
    f.network['/v1/chat/completions'] = (_, { signal }) => {
      if (mode === 'upstream') return new Response('', { status: 502 });
      if (mode === 'timeout') return new Promise((_, reject) => {
        const hold = setTimeout(() => reject(new Error('deadline not applied')), 1000);
        signal.addEventListener('abort', () => { clearTimeout(hold); reject(signal.reason); }, { once: true });
      });
      return Response.json({ choices: [{ message: { content: mode === 'empty' ? '{"messages":[]}' : '无法辨认' } }] });
    };
    let result;
    try { result = await f.http(path + '/screenshots', { token, body: images() }); }
    finally { timer?.mock.restore(); }
    assert.equal(result.status, status, mode);
    assert.equal((await result.json()).code, code);
    const directory = join(f.folder, 'sales-screenshots');
    assert.deepEqual(existsSync(directory) ? readdirSync(directory) : [], []);
    for (const table of ['evidence_messages','confirmed_screenshot_batches','pending_screenshot_batches']) {
      assert.equal(f.storage.open().prepare('SELECT count(*) AS n FROM ' + table).get().n, 0);
    }
  }
});

test('五分钟扫描与投递重试从主库恢复，处置回调只在成功提交后执行', async t => {
  const timers = new Map(), sent = [], resolved = [];
  const f = fixture(t, { screenshotVlm, mobileAi: { enabled: true }, alertDeliveryIntervalMs: 12345,
    redlineOnAlert(row) { sent.push(row.id); if (sent.length === 1) throw Error('暂时失败'); return 'sent-card'; },
    redlineOnResolve(row) { resolved.push([row.status, f.storage.open().isTransaction]); },
  }, { setInterval(fn, interval) { timers.set(interval, fn); return { unref() {} }; }, clearInterval() {} });
  f.bind();
  const { path } = evidenceCustomer(f);
  const token = await f.token();
  await f.core.start();
  await new Promise(setImmediate);
  f.network['/v1/chat/completions'] = () => Response.json({ choices: [{ message: { content:
    '{"chatPartnerTitle":"张老师","messages":[{"direction":"outgoing","content":"保证通过"}]}' } }] });
  const draft = await (await f.http(path + '/screenshots', { token, body: images() })).json();
  const deferred = t.mock.method(globalThis, 'setImmediate', () => {});
  try {
    assert.equal((await f.http(path + '/screenshots/confirm', { token, body: { pendingBatchId: draft.pendingBatchId } })).status, 200);
  } finally { deferred.mock.restore(); }
  assert.deepEqual(sent, []);
  timers.get(300000)();
  await new Promise(setImmediate);
  const alert = () => f.storage.open().prepare('SELECT * FROM redline_alerts').get();
  assert.equal(alert().delivery_status, 'failed');
  f.advance(30001);
  timers.get(12345)();
  await new Promise(setImmediate);
  assert.deepEqual(sent, [alert().id, alert().id]);
  assert.equal(alert().delivery_message_id, 'sent-card');
  const boss = await f.token('boss_feishu');
  const resolve = () => f.http(api + '/redline/alerts/' + alert().id + '/resolve', { token: boss,
    body: { expectedVersion: 1, expectedEvidenceVersion: 1, action: 'confirm' } });
  assert.equal((await resolve()).status, 200);
  assert.equal((await resolve()).status, 409);
  assert.deepEqual(resolved, [['confirmed', false]]);
});

test('确认路由接收超过旧上限的预览修改，忽略本地同指纹消息', async t => {
  const f = fixture(t, { screenshotVlm, mobileAi: { enabled: true } });
  f.bind();
  const token = await f.token();
  const { id, path } = evidenceCustomer(f);
  f.network['/v1/chat/completions'] = () => Response.json({ choices: [{ message: { content: '{"chatPartnerTitle":"张老师","messages":[{"content":"草稿"}]}' } }] });
  const { pendingBatchId } = await (await f.http(path + '/screenshots', { token, body: images() })).json();
  const occurredAt = new Date(f.now()).toISOString();
  const messages = Array.from({ length: 10 }, (_, i) => ({ direction: 'incoming', content: i + '字'.repeat(1000), occurredAt }));
  messages[0].content = '已有记录';
  const confirm = body => f.http(path + '/screenshots/confirm', { token, body: { pendingBatchId, messages: body } });
  assert.equal((await (await confirm([{ ...messages[0], direction: 'unknown' }])).json()).code, 'DIRECTION_REQUIRED');
  const result = await confirm(messages);
  assert.equal(result.status, 200);
  assert.equal((await result.json()).insertedCount, messages.length);
  openLocalWeComDatabase(f.storage.filename).close();
  f.storage.open().prepare('INSERT INTO local_chat_messages (owner,lead,id,sent_at,direction,body) VALUES (?,?,?,?,?,?)')
    .run(f.person.id, id, 'existing', occurredAt, 'incoming', messages[0].content);
  const request = new Request(origin + '/api/sales/chat-workspace?mode=single&lead=' + id);
  const view = await (await f.core.routes.get('/api/sales/chat-workspace')(request)).json();
  assert.equal(view.active.messages.length, messages.length);
  assert.equal(view.active.messages.filter(m => m.text === '已有记录').length, 1);
  assert.equal(view.active.messages.filter(m => m.source === '截图').length, 10);
});
