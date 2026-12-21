import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createFeishuServices } from '../sales-inbox/core/feishu.mjs';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { contextHash } from '../sales-inbox/customer-ai-context.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { actorContext, can } from '../sales-inbox/platform/authorization.mjs';
import { bossSalesPath } from '../sales-inbox/platform/boss-board.mjs';
import { verifyDepartmentSnapshotRequest } from '../sales-inbox/platform/department-http-provider.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { withReadProjection, projectionValue } from '../sales-inbox/store/projection.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const at = Date.parse('2026-11-27T08:00:00.000Z');
const today = '2026-11-27';
const yesterday = '2026-11-26';
const corpId = 'wwbatch1';
const appId = 'cli_batch1';
const tenant = { tenantKey: 'tenant-batch1' };
const teamPath = '/sales/team-api';
const origin = 'https://batch1.example.test';
const stamp = ms => new Date(ms).toISOString();
const repoEnv = { DSH_SALES_CONFIG_KEY: 'ab'.repeat(32), DSH_SALES_FEISHU_BASE_TOKEN: 'fixture-base', DSH_SALES_FEISHU_DAILY_TABLE: 'tbl_fixture' };
const quiet = { error() {}, warn() {}, log() {} };

function temporary(t) {
  const folder = mkdtempSync(join(tmpdir(), 'dsh-batch1-'));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  return folder;
}

function fixture(t, { config, fetch = () => assert.fail('fixture should not use the network') } = {}) {
  const folder = temporary(t);
  let time = at;
  const now = () => time;
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify(tenant));
  writeFileSync(join(folder, 'wecom-sync.config.json'), JSON.stringify({ corpId }));
  const office = { employeeRoles: {} };
  const core = createWorkbenchCore({ dataDir: folder, clock: { now }, fetch, logger: quiet,
    config: { cloud: true, office, syncDaemon: false, env: repoEnv, createFeishuLogin: () => ({ teamAppId: () => appId }), ...config } });
  const storage = initializeWorkbench(folder);
  const accounts = createSalesAccounts({ storage, now });
  async function person(name, role = 'sales_rep') {
    const login = () => accounts.loginCompanyFeishu({ appId, tenantKey: tenant.tenantKey, openId: 'ou_' + name, name }, tenant, true);
    const { person } = await login().json();
    if ([role].flat().includes('boss')) office.employeeRoles[person.id] = { boss: 'boss' };
    accounts.directory.bind(person.id, { corpId, userId: name });
    storage.transaction(() => storage.read(db => db.prepare('INSERT INTO people_access VALUES (?, ?, ?)')
      .run(person.id, JSON.stringify([role].flat()), '[]')));
    return { ...person, cookie: login().headers.get('set-cookie').split(';')[0] };
  }
  return { core, storage, accounts, person, advance: ms => { time += ms; },
    request(path, person, { uncached = false, post } = {}) {
      const url = origin + path;
      const key = path.startsWith(teamPath + '/') ? teamPath : new URL(url).pathname;
      const request = new Request(url, {
        headers: { cookie: person?.cookie || '', ...(post && { origin, 'content-type': 'application/json' }) },
        ...(post && { method: 'POST', body: JSON.stringify(post) }),
      });
      return uncached ? core.platform.dispatch(key, request) : core.routes.get(key)(request);
    } };
}

function customer({ id, name }, index, extra = {}) {
  const externalId = 'customer-' + index;
  return { id: weComCustomerId(corpId, externalId), name: 'Customer ' + index, owner: { id, name }, source: '企微',
    enteredAt: stamp(at - 22 * 86400000), stage: '跟进中', grade: index % 3 === 0 ? 'A' : 'B',
    wecom: { corpId, externalId, memberId:name }, nextStep: '核对联系人', nextAt: yesterday, events: [], ...extra };
}

function insertMessages(storage, write) {
  const rows = [];
  write((legacySenderId, customerId, id, occurredAt, direction, content) => rows.push({
    ...tenant, corpId, customerId, nativeId: customerId + '-' + id, source: 'legacy_collector',
    legacySenderId, occurredAt, observedAt: occurredAt, direction, content,
  }));
  storage.transaction(() => storage.read(db => createEvidenceStore(db).appendMessages(rows)));
}

test('request-scoped projection matches uncached JSON for customers, daily reports and sales board ranges', async t => {
  const f = fixture(t);
  const boss = await f.person('boss', 'boss');
  const sales = await f.person('sales');
  const lead = customer(sales, 1, { profile: { chats: [{ from: '客户', at: stamp(at - 60000), text: '讨论预算' }] } });
  const other = customer(boss, 2);
  f.storage.insertCustomer(lead);
  f.storage.insertCustomer(other);
  insertMessages(f.storage, add => {
    add(sales.id, lead.id, 'incoming', stamp(at - 60000), 'incoming', '讨论预算');
    add(sales.id, lead.id, 'outgoing', stamp(at - 30000), 'outgoing', '我明天确认');
  });
  const paths = [
    teamPath + '/customers', teamPath + '/daily', teamPath + '/daily?view=personnel-preview&date=' + today,
    teamPath + '/daily?view=personnel-preview&date=' + yesterday, ...['today', 'week', 'month'].map(range => bossSalesPath + '?range=' + range),
  ];
  for (const path of paths) {
    const expected = await f.request(path, boss, { uncached: true });
    const optimized = await f.request(path, boss);
    assert.equal(expected.status, 200, path);
    assert.equal(optimized.status, expected.status, path);
    assert.equal(await optimized.text(), await expected.text(), path);
  }
  const full = await (await f.request(teamPath + '/chat?lead=' + lead.id, boss)).json();
  const single = await (await f.request(teamPath + '/chat?mode=single&lead=' + lead.id, boss)).json();
  assert.deepEqual(single.active, full.active);
  assert.equal(single.active.draftScope, contextHash([boss.id, lead.id]));
  assert.deepEqual(single.customers, full.customers.filter(row => row.id === lead.id));
  assert.ok(full.customers.length > single.customers.length);
  assert.equal((await f.request(teamPath + '/chat?mode=single&lead=' + other.id, sales)).status, 200);
  assert.equal((await f.request(teamPath + '/chat?mode=single&lead=missing', boss)).status, 404);
  const profile = await (await f.request(teamPath + '/customers', sales)).json();
  assert.equal(profile.leads[0].chatFacts.recent.length, 2);
  insertMessages(f.storage, add => add(sales.id, lead.id, 'new-incoming', stamp(at - 5), 'incoming', '新一条'));
  const next = await (await f.request(teamPath + '/customers', sales)).json();
  assert.equal(next.leads[0].chatFacts.recent.length, 3);
  assert.notEqual(next.leads[0].chatFacts.version, profile.leads[0].chatFacts.version);
});

test('客户卡和 S/A 雷达共用最近跟进时间，无记录的雷达从加好友时起算', async t => {
  const f = fixture(t);
  const boss = await f.person('boss', 'boss');
  const sales = await f.person('sales');
  const ago = days => stamp(at - days * 86400000);
  const crm = { sabcGrade: 'A', gradeSource: 'manual' };
  const leads = [
    customer(sales, 1, { crmV2: crm, enteredAt: ago(5) }),
    customer(sales, 2, { crmV2: { ...crm, lastTouchAt: ago(5) }, events: [
      { type: 'touch', occurredAt: ago(3), at: ago(0) }, { type: 'follow', at: ago(1), revokedAt: ago(0) },
      { type: 'grade', at: ago(0) }] }),
    customer(sales, 3, { crmV2: crm, events: [{ type: 'follow', at: ago(1) }] }),
    customer(sales, 4, { crmV2: { ...crm, lastTouchAt: Date.parse(ago(2)) } }),
    customer(sales, 5, { crmV2: crm }),
    customer(sales, 6, { crmV2: crm }),
  ];
  for (const lead of leads) f.storage.insertCustomer(lead);
  insertMessages(f.storage, add => {
    add(sales.id, leads[1].id, 'older', ago(6), 'outgoing', '跟进前的消息');
    add(sales.id, leads[4].id, 'incoming', ago(4), 'incoming', '客户消息');
    add(sales.id, leads[5].id, 'outgoing', ago(4), 'outgoing', '销售消息');
  });
  const response = await f.request(teamPath + '/customers', sales);
  assert.equal(response.status, 200);
  const cards = (await response.json()).leads;
  const reasons = ['加了 5 天还没有跟进记录', '3 天没有新的跟进记录', '1 天前有跟进',
    '2 天前有跟进', '4 天没有新的跟进记录', '4 天没有新的跟进记录'];
  for (const [i, lead] of leads.entries()) {
    const card = cards.find(row => row.id === lead.id);
    assert.equal(card.statusReason, reasons[i]);
    assert.equal(Object.hasOwn(card, 'statusUncertain'), false);
  }
  const board = await (await f.request(bossSalesPath + '?range=today', boss)).json();
  const cold = board.alerts.filter(row => row.id.startsWith('radar:customer:cold:'));
  assert.equal(cold.length, 4);
  for (const [i, days] of [[0, 5], [1, 3], [4, 4], [5, 4]]) {
    const alert = cold.find(row => row.drilldown.ref === leads[i].id);
    assert.ok(alert.id.endsWith(ago(days)));
    assert.match(alert.label, new RegExp('已经 ' + days + ' 天没人跟'));
  }
});

test('bootstrap omits customer projections and date receipt returns the same metadata without preparing a report', async t => {
  const f = fixture(t);
  const sales = await f.person('sales');
  f.storage.insertCustomer(customer(sales, 1));
  const receipt = { version: 'original-version', recordId: 'rec-day', at: stamp(at), mode: 'manual', confirmedFields: { 跟进客户: 2 } };
  f.storage.doc('personnel-feishu-sync').set(yesterday + '|WA-' + corpId + '-sales', { receipt });
  const bootstrap = await (await f.request(teamPath + '/customers?view=bootstrap', sales)).json();
  assert.equal(bootstrap.bootstrap, true);
  assert.equal(bootstrap.person.id, sales.id);
  assert.equal(bootstrap.wecomSetup.bindingStatus, 'verified');
  assert.equal(bootstrap.person.capabilities.uploadDaily, true);
  assert.equal(bootstrap.leads, undefined);
  assert.equal(bootstrap.firstResponseToday, undefined);
  const preview = await (await f.request(teamPath + '/daily?view=personnel-preview&date=' + yesterday, sales)).json();
  const light = await (await f.request(teamPath + '/daily?view=receipt&date=' + yesterday, sales)).json();
  assert.deepEqual(light, { date: yesterday, receipt: preview.receipt });
  assert.deepEqual(light.receipt, { ...receipt, confirmedFields: {} });
  assert.equal((await f.request(teamPath + '/daily?view=receipt&date=2026-11-28', sales)).status, 400);
});

test('authenticated daily routes credit receiving accounts, enforce tenant and active bindings, and combine ignored activity', async t => {
  const f = fixture(t);
  const rep = await f.person('x'), boss = await f.person('boss','boss'), manager = await f.person('supervisor','sales_manager');
  f.accounts.directory.bind(rep.id,{corpId,userId:'second',name:'副号'});
  const queue = { id:'unclaimed-y', name:'队列负责人' };
  f.storage.transaction(() => f.storage.read(db => {
    const add = db.prepare(`INSERT INTO unclaimed_wecom_accounts
      (corp_id,user_id,name,discovered_at,owner_key,ignored,tenant_key) VALUES (?,?,?,?,?,?,?)`);
    for (const [user, ignored] of [['y',0],['ignored',1]])
      add.run(corpId,user,'工作号' + user,stamp(at),queue.id + user,ignored,tenant.tenantKey);
    db.prepare(`INSERT INTO wecom_account_profiles (corp_id,user_id,display_name,updated_at,updated_by)
      VALUES (?,?,?,?,?)`).run(corpId,'y','管理员别名',stamp(at),boss.id);
  }));
  for (const [i, [owner, memberId, tenantKey]] of [
    [queue,'y'], [rep,'y'], [queue,'x'], [queue,'second'], [rep,'ignored'], [rep,null], [rep,'y','foreign'],
  ].entries()) f.storage.insertCustomer(customer(owner,i,{ enteredAt:stamp(at), tenantKey: tenantKey || tenant.tenantKey,
    wecom: memberId ? {corpId,memberId} : undefined }));
  const path = teamPath + '/daily';
  const full = await (await f.request(path + '?view=personnel-preview', boss)).json();
  assert.deepEqual(full.rows.map(r => [r.name,r.wechatAdded]).sort(), [['x',1],['副号',1],['其他来源',2],['管理员别名',2]].sort());
  assert.equal(full.totals.wechatAdded, 6);
  const checkTeam = async expected => {
    for (const view of ['', '?view=personnel-preview']) {
      const response = await f.request(path + view, manager);
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).rows.map(r => [r.name, r.wechatAdded]).sort(), expected);
    }
  };
  await checkTeam([]);
  f.storage.transaction(() => f.storage.read(db =>
    db.prepare('UPDATE people_access SET teams=? WHERE person_id IN (?,?)').run('["east"]', rep.id, manager.id)));
  await checkTeam([['x',1],['副号',1]].sort());
  for (const view of ['', '?view=personnel-preview']) {
    const result = await (await f.request(path + view,rep)).json();
    assert.deepEqual(result.rows.map(r => [r.id,r.wechatAdded]), [['WA-' + corpId + '-second',1],['WA-' + corpId + '-x',1]]);
  }
  f.storage.transaction(() => f.storage.read(db =>
    db.prepare("UPDATE employee_wecom_accounts SET status='unbound' WHERE employee_id=?").run(rep.id)));
  await checkTeam([]);
  for (const options of [{}, {post:{action:'daily-upload',date:today}}]) {
    const res = await f.request(path,rep,options);
    assert.equal(res.status,200);
    assert.deepEqual((await res.json()).rows,[]);
  }
});

test('former owner history uses the actual handoff time before applying the message limit', async t => {
  const f = fixture(t);
  const before = await f.person('before');
  const after = await f.person('after');
  const current = await f.person('current');
  const lead = customer(current, 1, { events: [
    { type: 'handoff', actor: '企业微信', fromOwner: after, toOwner: current, at: stamp(at + 10_000), text: 'private later handoff' },
    { type: 'handoff', actor: '企业微信', fromOwner: before, toOwner: after, at: stamp(at + 20_000), handoffAt: stamp(at) },
  ] });
  f.storage.insertCustomer(lead);
  insertMessages(f.storage, add => {
    add(before.id, lead.id, 'pre', stamp(at - 1), 'incoming', 'pre-handoff');
    add(before.id, lead.id, 'at', stamp(at), 'outgoing', 'at-handoff');
    for (let i = 1; i <= 10; i++) add(after.id, lead.id, 'post-' + i, stamp(at + i), 'outgoing', 'private later chat');
  });
  f.storage.transaction(() => f.storage.read(db => createEvidenceStore(db).insertMessage({ ...tenant, corpId, customerId: lead.id,
    source: 'screenshot_vlm', direction: 'incoming', content: 'private later upload',
    occurredAt: stamp(at - 3), observedAt: stamp(at + 1) })));
  const former = await (await f.request(teamPath + '/customers', before)).json();
  assert.deepEqual(former.leads.map(item => [item.id, item.readOnly]), [[lead.id, true]]);
  assert.deepEqual(former.transferredAway[0].messages.map(row => row.text), ['pre-handoff', 'at-handoff']);
  assert.equal(former.transferredAway[0].to, after.name);
  assert.equal(former.transferredAway[0].at, stamp(at));
  assert.doesNotMatch(JSON.stringify(former.transferredAway), /private later/);
  assert.equal((await f.request(teamPath + '/chat?mode=single&lead=' + lead.id, before)).status, 200);
  assert.equal((await f.request(teamPath + '/followup?lead=' + lead.id, before)).status, 200);
  const present = await (await f.request(teamPath + '/chat?mode=single&lead=' + lead.id, current)).json();
  assert.equal(present.active.messages.length, 13);
});

test('HR can read its scoped directory and cannot disable, edit or rebind sales accounts', async t => {
  const f = fixture(t);
  const hr = await f.person('hr', 'hr_admin');
  const sales = await f.person('sales');
  const actor = actorContext(hr.id, 'hr_admin');
  assert.equal(can(actor, 'people:manage'), false);
  assert.equal(can(actor, 'hr:board:read'), true);
  assert.equal(can(actor, 'hr:people:read'), true);
  const listing = await (await f.request(teamPath + '/people', hr)).json();
  assert.equal(listing.rolesEditable, false);
  assert.equal(listing.people.find(row => row.id === sales.id).customerCount, undefined);
  for (const action of ['disable', 'role', 'access', 'rebind', 'unbind']) {
    assert.equal((await f.request(teamPath + '/people', hr, { post: { action, id: sales.id, userId: 'other', role: 'manager' } })).status, 403);
  }
  const boss = await f.person('boss', 'boss');
  assert.equal(can(actorContext(boss.id, 'boss'), 'people:manage'), true);
  assert.equal((await f.request(teamPath + '/people', boss, { post: { action: 'disable', id: sales.id } })).status, 200);
});

test('team routes register HR over HTTP with credentials drawn from trusted server config', async t => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const requests = [];
  const url = 'https://hr.example.test/internal/boss-board/v1/departments/hr/snapshot';
  const f = fixture(t, {
    config: { env: { ...repoEnv, DSH_FIXTURE_HR_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }) },
      departmentHttp: [{ id: 'hr', url, issuer: 'fixture', audience: 'hr', kid: 'key', privateKeyEnv: 'DSH_FIXTURE_HR_KEY' }] },
    fetch: (target, init) => {
      assert.equal(target, url);
      const { query } = verifyDepartmentSnapshotRequest({ authorization: init.headers.Authorization, body: init.body,
        issuer: 'fixture', audience: 'hr', tenantId: tenant.tenantKey, department: 'hr', keyFor: () => publicKey, now: () => at });
      requests.push(query);
      return Response.json({ schemaVersion: 1, department: 'hr', status: 'ok', watermark: query.asOf,
        coverage: { sampleSize: query.personIds.length }, metrics: [],
        members: query.personIds.map(personId => ({ personId, attendance: 'late' })) });
    },
  });
  const boss = await f.person('boss', 'boss');
  const sales = await f.person('sales');
  f.storage.insertCustomer(customer(sales, 1));
  const readBoard = (path, actor = boss) => f.request(teamPath + path, actor);
  assert.equal((await readBoard('/boss-board', sales)).status, 403);
  const cold = await (await readBoard('/boss-board-sales')).json();
  assert.equal(cold.members.find(row => row.personId === sales.id).attendance, 'unknown');
  assert.equal(requests.length, 0);
  const full = await (await readBoard('/boss-board?range=week&tenantId=untrusted')).json();
  assert.equal(full.departments.find(row => row.department === 'hr').status, 'ok');
  assert.equal(requests[0].tenantId, tenant.tenantKey);
  assert.equal(requests[0].to, today);
  const month = await (await readBoard('/boss-board-sales?range=month')).json();
  assert.equal(month.members.find(row => row.personId === sales.id).attendance, 'late');
  assert.equal(requests.length, 1);
});

test('session hash index stays synchronized and sliding touches avoid writes for five minutes', async t => {
  const f = fixture(t);
  const sales = await f.person('sales');
  const hash = createHash('sha256').update(sales.cookie.split('=')[1]).digest('hex');
  const doc = f.storage.doc('sales-accounts');
  const expires = () => doc.get(sales.id).sessions.find(row => row.key === hash)?.until;
  const byHash = () => f.storage.read(db => db.prepare('SELECT person_id FROM sales_session_index WHERE session_key = ?').get(hash)?.person_id);
  const loggedIn = () => f.accounts.teamSession(sales.cookie, appId, tenant.tenantKey);
  const original = expires();
  assert.equal(byHash(), sales.id);
  f.advance(299_999);
  assert.equal(loggedIn().person.id, sales.id);
  assert.equal(expires(), original);
  f.advance(1);
  assert.equal(loggedIn().person.id, sales.id);
  assert.equal(expires(), original + 300_000);
  f.advance(1);
  assert.equal(loggedIn().person.id, sales.id);
  assert.equal(expires(), original + 300_000);
  f.accounts.logout(loggedIn(), true);
  assert.equal(byHash(), undefined);
  assert.equal(loggedIn(), null);
});

test('request caches are discarded on completion and owner filters keep row order', async t => {
  const f = fixture(t);
  const people = [{ id: 'P-a', name: 'A' }, { id: 'P-b', name: 'B' }];
  const customers = [customer(people[0], 1), customer(people[1], 2), customer(people[0], 3)];
  customers.forEach(row => f.storage.insertCustomer(row));
  const ids = options => f.storage.listCustomers(options).map(row => row.id);
  assert.deepEqual(ids({ ownerIds: ['P-b', 'P-a', 'P-b'] }), customers.map(row => row.id));
  assert.deepEqual(ids({ ownerId: 'P-a' }), [customers[0].id, customers[2].id]);
  assert.deepEqual(ids({ ownerIds: [] }), []);
  let computations = 0;
  const read = () => projectionValue(['fixture'], () => ++computations);
  await Promise.all([1, 2].map(() => withReadProjection(async () => {
    const first = read();
    await Promise.resolve();
    assert.equal(read(), first);
  })));
  assert.equal(computations, 2);
  assert.equal(read(), 3);
});

test('Feishu catalog and excerpt have separate TTL, error handling and scoped single-flight reads', async t => {
  const folder = temporary(t);
  const cli = join(folder, 'fixture-cli.js');
  writeFileSync(cli, '');
  let time = at;
  let revision = 1;
  let rejectExcerpt = false;
  const calls = [];
  const feishu = createFeishuServices({
    env: { DSH_SALES_LARK_CLI_JS: cli, DSH_SALES_FEISHU_WIKI_SPACE: 'fixture' }, now: () => time,
    readProfile: () => ({ revision, companyName: '公司', departmentName: '销售', products: [{ knowledgeNode: 'node1' }],
      knowledge: { wikiUrl: 'https://knowledge.example.test' } }),
    execute: async (_node, args) => {
      calls.push(args[2]);
      if (args[2] === '+fetch' && rejectExcerpt) throw new Error('unavailable');
      return { stdout: JSON.stringify({ ok: true, data: args[2] === '+node-list'
        ? { nodes: [{ node_token: 'home', title: '首页', has_child: true }], has_more: true }
        : { document: { content: '<fragment>摘录</fragment>' } } }) };
    },
  });
  const scope = { tenantId: 'tenant-a', permission: 'knowledge:read', scope: 'SELF', personId: 'P-a' };
  const [first, same] = await Promise.all([feishu.loadSalesKnowledge(scope), feishu.loadSalesKnowledge(scope)]);
  assert.deepEqual(first, same);
  assert.equal(first.hasMore, true);
  assert.equal(first.sample.content, '摘录');
  assert.deepEqual(calls, ['+node-list', '+fetch']);
  await feishu.loadSalesKnowledge({ ...scope, tenantId: 'tenant-b' });
  await feishu.loadSalesKnowledge({ ...scope, personId: 'P-b' });
  assert.equal(calls.length, 6);
  time += 60_001;
  rejectExcerpt = true;
  assert.equal((await feishu.loadSalesKnowledge(scope)).sample, null);
  rejectExcerpt = false;
  assert.equal((await feishu.loadSalesKnowledge(scope)).sample.content, '摘录');
  assert.equal(calls.length, 9);
  revision++;
  await feishu.loadSalesKnowledge(scope);
  assert.equal(calls.length, 11);
});

test('synthetic 168-customer workload measures authenticated projection paths', async t => {
  const f = fixture(t);
  const boss = await f.person('boss', ['boss', 'platform_admin']);
  const sales = [];
  for (let n = 0; n < 5; n++) sales.push(await f.person('sales' + n));
  const leads = Array.from({ length: 168 }, (_, i) => customer(sales[i % sales.length], i));
  f.storage.transaction(() => leads.forEach(lead => f.storage.insertCustomer(lead)));
  insertMessages(f.storage, add => {
    for (const lead of leads) {
      for (let m = 0; m < 50; m++) add(lead.owner.id, lead.id, 'message-' + m, stamp(at - m * 8 * 3600000),
        m % 2 ? 'incoming' : 'outgoing', m % 2 ? '我想了解交易费用和产品资料。' : '已将产品资料发给你。');
    }
  });
  for (const [name, path, user] of [
    ['bootstrap', teamPath + '/customers?view=bootstrap', boss],
    ['customers', teamPath + '/customers', boss],
    ['daily', teamPath + '/daily', boss],
    ['personnel today', teamPath + '/daily?view=personnel-preview', boss],
    ['personnel yesterday', teamPath + '/daily?view=personnel-preview&date=' + yesterday, boss],
    ['sales month', bossSalesPath + '?range=month', boss],
    ['single chat', teamPath + '/chat?mode=single&lead=' + leads[0].id, boss],
    ['receipt', teamPath + '/daily?view=receipt&date=' + yesterday, sales[0]],
    ['setup', teamPath + '/setup', boss],
  ]) {
    const timings = [];
    for (let trial = 0; trial < 3; trial++) {
      const start = performance.now();
      const response = await f.request(path, user);
      const body = await response.json();
      timings.push(performance.now() - start);
      assert.equal(response.status, 200, name + ' ' + JSON.stringify(body).slice(0, 200));
    }
    t.diagnostic(name + ' median ' + timings.sort((a, b) => a - b)[1].toFixed(1) + ' ms');
  }
});

test('日报号名单的 includes 在读库连接关闭后仍可调用（旧客户卡无租户）', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { dailyAccountDirectory } = await import('../sales-inbox/daily-accounts.mjs');
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE customers (id TEXT, body TEXT); CREATE TABLE people (id TEXT, feishu_tenant TEXT)");
  db.prepare('INSERT INTO customers VALUES (?, ?)').run('C1', JSON.stringify({ tenantKey: 'T1', wecom: { corpId: 'wwA', memberId: 'u1' } }));
  const directory = dailyAccountDirectory(db, 'T1', 'wwA');
  db.close();
  assert.equal(directory.includes({ id: 'C2', wecom: { corpId: 'wwA', memberId: 'u2' } }), true);
  assert.equal(directory.includes({ id: 'C3', wecom: { corpId: 'wwB', memberId: 'u3' } }), true);
});
