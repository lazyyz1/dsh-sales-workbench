import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fixture } from './fixtures/b1-mobile.mjs';
import { feed } from './fixtures/cohort-feed.mjs';
import { manualCustomerId, weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { resolveDrilldown } from '../boss-board/drilldowns.mjs';
import { READ_TOOLS } from '../sales-inbox/modules/read-tools/registry.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';

const meta = 'https://offline.invalid/api/boss-board/v1/brain/meta';
const searchId = 'sales.customers.search.v1';
const cohortDate = '2026-12-23';
const names = ['sales_summary_v1','sales_cohort_v1','sales_focus_customers_v1',
  'sales_work_items_v1','sales_roster_v1','sales_customers_search_v1'];

async function setup(t, { intake = false } = {}) {
  const env = { DSH_BOSS_BRAIN:'1', DSH_SALES_COHORT:'1', DSH_SALES_READ_TOOLS:'1',
    DSH_SALES_READ_TOOL_COHORT:'1', DSH_SALES_READ_TOOL_SUMMARY:'1',
    DSH_SALES_READ_TOOL_FOCUS:'1', DSH_SALES_READ_TOOL_WORK_ITEMS:'1' };
  const source = feed(['mine','mine2']);
  const intakeMaster = intake ? { ownedCorpIds:['wwTest'], async fetchEvents(args) {
    const page = await source.fetchEvents(args);
    return { ...page, events:page.events.map(e => ({ ...e, corpId:'wwTest' })) };
  } } : undefined;
  const f = fixture(t, { env, intakeMaster });
  f.write(db => { ensureEvidenceSchema(db); setupSpeakerStore(db); });
  const { core, boss, office, accounts, seller, corp } = f;
  f.advance(Date.parse('2026-12-24T13:56:00Z') - f.now());
  office.employeeRoles[boss.id].sales = 'admin';
  env.DSH_BOSS_BRAIN_EMPLOYEES = env.DSH_SALES_READ_TOOLS_EMPLOYEES = boss.id;
  const cookie = accounts.loginCompanyFeishu({ appId:'app', tenantKey:'tenant', name:'boss',
    userId:'boss', openId:'ou_boss' }, { tenantKey:'tenant' }).headers.get('set-cookie').split(';')[0];
  const tools = core.brainTools;
  const request = () => new Request(meta, { headers:{ cookie } });
  const actor = await tools.resolveActor(request());
  const invoke = (id, args = {}) => tools.invokeTool(actor, id, args);
  const search = args => invoke(searchId, args);
  const ids = ['mine','mine2'].map(key => weComCustomerId(corp, key));
  if (intake) {
    f.write(db => db.exec("UPDATE employee_wecom_accounts SET bound_at='2026-12-20T00:00:00Z'"));
    for (const [i, id] of ids.entries()) f.customer(id, seller, { name:'同批' + i,
      wecom:{ corpId:corp, memberId:'seller', externalId:i ? 'mine2' : 'mine' } });
    await core.syncIntakeOnce();
  }
  return { ...f, env, cookie, tools, actor, invoke, search, request, ids };
}

test('4C Cookie 与真实 4B 双凭据路由逐字段对账，含同批和销售分组', async t => {
  const f = await setup(t, { intake:true });
  const { core, cookie, accounts, invoke, ids, storage } = f;
  storage.updateCustomer(ids[0], lead => ({ ...lead, crmV2:{ ...lead.crmV2, sabcGrade:'S' } }), { crmV2Written:true });
  const login = accounts.readTeamSession(cookie, 'app', 'tenant');
  const { token } = core.mobileLogin.issuePcSession(login, cookie.split('=')[1]);
  for (const [i, { id }] of READ_TOOLS.entries()) {
    const path = '/sales/m-api/read-tools/' + id;
    const args = i === 1 ? {} : { groupBy:'sales' };
    const response = await core.routes.get(path)(new Request('https://offline.invalid' + path, {
      method:'POST', headers:{ cookie, authorization:'Bearer ' + token, 'content-type':'application/json' },
      body:JSON.stringify(args),
    }));
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    const result = await invoke(names[i], args);
    for (const field of ['status','asOf','metricVersion','coverage','data']) assert.deepEqual(result[field], body[field], id + field);
    assert.deepEqual(result.caveats, body.semantics.caveats);
    assert.equal(result.toolId, id);
    if (i === 1) assert.equal(result.data.companyCohort.total, 2);
    if (i === 2) assert.equal(result.data.totalPipeline, 1);
  }
});

test('注册表双向映射、真实 meta 与动态裁剪，原 4B Schema 不变', async t => {
  const { tools, actor, core, env, request, invoke } = await setup(t);
  const response = await core.bossBusinessApi(request());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const { departments, tools:entries } = await response.json();
  assert.deepEqual(departments, ['sales']);
  assert.deepEqual(entries.map(e => e.modelToolName), names);
  for (const entry of entries) {
    assert.match(entry.modelToolName, /^[A-Za-z0-9_-]{1,64}$/);
    assert.equal(tools.resolveTool(entry.id), tools.resolveTool(entry.modelToolName));
    assert.deepEqual(entry.scopes, ['ALL']);
    assert.equal(entry.kind, 'read');
    assert.ok(entry.description && entry.sensitivity && entry.permission);
    assert.ok(!('inputSchema' in entry));
  }
  assert.ok(READ_TOOLS.every(tool => tool.inputSchema.properties.teamId));
  const schema = tools.listModelTools(actor);
  assert.deepEqual(schema.map(item => item.function.name), names);
  assert.doesNotMatch(JSON.stringify(schema), /teamId/);
  env.DSH_SALES_COHORT_EMPLOYEES = 'P-unapproved';
  assert.deepEqual((await (await core.bossBusinessApi(request())).json()).tools, entries.filter(e => e.id !== 'sales.cohort.v1'));
  await assert.rejects(invoke('sales_cohort_v1'), { status:403 });
  await assert.rejects(tools.invokeTool({ ...actor }, names[0], {}), { status:403 });
  assert.equal((await invoke('sales_work_items_v1', { categories:['cohortReview'] })).coverage.cohort, 'disabled');
});

test('拒绝重名、非法模型名、异步注册和写操作，拒绝 teamId、原型、未知参数及越界值', async t => {
  const { tools, actor, invoke } = await setup(t);
  const spec = { ...tools.resolveTool(names[0]), department:'media', permission:'boss:board',
    id:'media.query.v1', modelToolName:'media_query_v1', execute(ctx, args) {
      assert.equal(ctx.scopeLevel, 'ALL');
      assert.equal(ctx.deps, undefined);
      return { status:'ok', coverage:{ media:'ok' }, data:{ range:args.range } };
    } };
  const register = override => tools.registerDepartmentTools('media', [{ ...spec, ...override }]);
  for (const modelToolName of ['bad.name', '名', 'a'.repeat(65), names[1]]) assert.throws(() => register({ modelToolName }));
  for (const kind of ['confirm','cancel','send','complete','write']) {
    assert.throws(() => register({ kind }));
    assert.throws(() => register({ id:'media.' + kind + '.v1' }));
  }
  assert.throws(() => register({ execute:async () => ({}) }));
  register({});
  assert.deepEqual((await invoke('media_query_v1')).data, { range:'today' });
  assert.deepEqual(tools.listPublicMeta(actor).departments, ['sales','media']);
  assert.throws(() => register({ modelToolName:'other' }));
  for (const args of [null, [], 'x', 42, { query:' ' }, { query:'x'.repeat(61) }, { grades:[] }, { grades:['D'] },
    { grades:[{ teamId:'x' }] }, { grades:Object.assign(['S'], { teamId:'x' }) }, { teamId:null },
    { constructor:{} }, { prototype:1 }, JSON.parse('{"__proto__":{}}'), Object.create({ query:'abc' }),
    { get query() { throw Error('getter'); } }, { limit:0 }, { limit:21 }, { limit:1.5 }, { overdueOnly:1 },
    { uploadState:'unknown' }, { ownerPersonId:[] }, { cohortDate:'2026-02-29' }, { phone:'x' }])
    await assert.rejects(tools.invokeTool(actor, searchId, args), { status:400 });
  for (const name of names) await assert.rejects(invoke(name, { teamId:'east' }), { status:400 });
  await assert.rejects(invoke(names[1], { from:cohortDate, to:cohortDate }), { status:400 });
  await assert.rejects(invoke(names[4], { includeDisabled:false }), { status:400 });
});

test('同批复用已消费进线与进线后依据，过期、缺源或审批关闭绝不报零', async t => {
  const { ids, storage, search, env, advance } = await setup(t, { intake:true });
  const at = '2026-12-23T08:00:00Z';
  storage.updateCustomer(ids[0], lead => ({ ...lead, events:[{ id:'note', type:'follow', source:'note',
    at, recordedAt:at, text:'已跟进' }] }));
  const result = await search({ cohortDate });
  assert.equal(result.status, 'ok');
  assert.equal(result.data.totalMatched, 2);
  for (const [i, uploadState] of ['uploaded','unuploaded'].entries())
    assert.deepEqual((await search({ cohortDate, uploadState })).data.items.map(item => item.customerId), [ids[i]]);
  const earlier = await search({ cohortDate:'2026-12-22' });
  assert.equal(earlier.status, 'ok');
  assert.equal(earlier.data.totalMatched, 0);
  storage.updateCustomer(ids[1], lead => ({ ...lead, events:[{ id:'pending', type:'follow',
    source:'note', at, recordedAt:at, timeEstimated:true, text:'时间待核' }] }));
  assert.equal((await search({ cohortDate, uploadState:'unuploaded' })).data.totalMatched, 0);
  assert.equal((await search({ cohortDate })).data.items.find(i => i.customerId === ids[1]).uploadStatus, 'timePending');
  advance(91000);
  for (const mode of ['expired','disabled','missing']) {
    if (mode === 'disabled') env.DSH_SALES_COHORT = '0';
    if (mode === 'missing') {
      env.DSH_SALES_COHORT = '1';
      storage.transaction(() => storage.read(db => db.exec('DROP TABLE intake_event_facts')));
    }
    const missing = await search({ cohortDate });
    assert.equal(missing.status, 'unavailable');
    assert.equal(missing.coverage.cohort, 'unavailable');
    assert.equal(missing.data.totalMatched, null);
    assert.deepEqual(missing.data.items, []);
  }
});

test('名录只见同租户在职销售，排除撤岗、离职、占位和其他公司，姓名消歧', async t => {
  const { employee, invoke, seller, write, customer, search } = await setup(t);
  for (const [name, field] of [['removed','sales_removed=1'],['left',"status='disabled'"],
    ['dummy','placeholder=1'],['dismissed','roster_dismissed=1']]) {
    const person = employee(name, 'sales_rep');
    customer('hidden-' + name, person);
    write(db => db.prepare('UPDATE people SET ' + field + ' WHERE id=?').run(person.id));
  }
  const foreign = employee('other', 'sales_rep', 'outside', 'foreign');
  customer('hidden-cross', foreign);
  const data = (await invoke(names[4])).data;
  assert.ok(data.total >= 2);
  assert.equal(data.total, data.members.length);
  assert.doesNotMatch(JSON.stringify(data), /removed|left|dummy|dismissed|other|ou_|feishu|binding|session/i);
  assert.deepEqual((await invoke(names[4], { query:'Sell' })).data,
    { total:1, members:[{ personId:seller.id, name:'seller', department:'sales', active:true }] });
  assert.equal((await search({ query:'hidden' })).data.totalMatched, 0);
});

test('检索只读姓名与机构，手动和历史归档卡可见，禁查原文、联系方式、来源和同事详情留痕', async t => {
  const { storage, customer, seller, corp, search, write } = await setup(t);
  const manual = manualCustomerId(), wecom = weComCustomerId(corp, 'safe');
  const phone = '13912345678';
  customer(manual, seller, { name:'方校长' + phone, archived:true, phone,
    manualEntry:{ origin:'manual', contact:'WX_PRIVATE', organization:'文理学校' + phone, sourceNote:'SOURCE_PRIVATE' },
    wecom:{ corpId:corp, memberId:seller.name, externalId:null, remark:'REMARK_PRIVATE' },
    events:[{ type:'follow', source:'paste', text:'CHAT_PRIVATE' }], nextStep:'DRAFT_PRIVATE' });
  customer(wecom, seller, { name:'周老师', displayName:'周校', organization:'九章学堂', remark:'REMARK_PRIVATE',
    wechat:'WX_PRIVATE', private_reviews:['REVIEW_PRIVATE'], source:'SOURCE_PRIVATE', phone });
  customer('cross', seller, { tenantKey:'foreign' });
  customer('unknown', seller, { wecom:{ corpId:'unregistered', memberId:seller.name } });
  customer('deleted', seller, { deleted:true });
  customer('removed', seller, { wecom:{ corpId:corp, memberId:seller.name, removed:true } });
  customer('invalidOwner', { id:'missing' });
  customer('alias', seller, { name:'wxid_SUPERSECRET', organization:'139-1234-5678' });
  const views = () => storage.read(db => db.prepare('SELECT count(*) n FROM customer_view_audit').get().n);
  const before = views();
  const prepare = DatabaseSync.prototype.prepare;
  const reads = [];
  t.mock.method(DatabaseSync.prototype, 'prepare', function(sql, ...args) {
    reads.push(sql);
    return prepare.call(this, sql, ...args);
  });
  const result = await search({});
  assert.equal(result.status, 'ok');
  assert.equal(result.data.totalMatched, 3);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|13912345678|private_reviews|coach_chat_turns|sourceNote|remark|phone/);
  for (const item of result.data.items) {
    assert.deepEqual(Object.keys(item).sort(), ('customerId version displayName organization grade stage ownerPersonId ownerName ' +
      'sourceKind uploadStatus lastFollowAt nextFollowAt overdue contactRestricted fullDnd drilldown').split(' ').sort());
    assert.deepEqual(item.drilldown, resolveDrilldown({ target:'sales.customer', ref:item.customerId }, 'sales'));
  }
  assert.equal(result.drilldowns.length, 3);
  assert.doesNotMatch(JSON.stringify(result), /SUPERSECRET|139-1234-5678/);
  for (const query of ['方校长','文理学校','周老师','周校','九章学堂']) {
    const { items } = (await search({ query })).data;
    assert.equal(items.length, 1);
    if (items[0].customerId === manual) {
      assert.equal(items[0].sourceKind, 'manual');
      assert.equal(items[0].displayName, '方校长***');
      assert.equal(items[0].organization, '文理学校***');
    } else assert.equal(items[0].customerId, wecom);
  }
  for (const query of [phone, '9123456','WX_PRIVATE','SUPERSECRET','SOURCE_PRIVATE','REMARK_PRIVATE','CHAT_PRIVATE','DRAFT_PRIVATE'])
    assert.equal((await search({ query })).data.totalMatched, 0);
  assert.equal((await search({ ownerPersonId:'unknown' })).data.totalMatched, 0);
  assert.deepEqual((await search({ uploadState:'uploaded' })).data.items.map(i => i.customerId), [manual]);
  assert.equal(views(), before);
  assert.doesNotMatch(reads.join('\n'), /private_reviews|coach_chat_turns|chat-workspace|m\.content|select \* from customers/i);
});

test('全面勿扰、旧 D、渠道限制、SABC、逾期、有效豁免与截断', async t => {
  const { customer, storage, seller, search, http, env } = await setup(t);
  const add = (id, extra = {}, crm = {}) => {
    customer(id, seller, extra);
    storage.updateCustomer(id, lead => ({ ...lead, crmV2:{ ...lead.crmV2, stage:'contacting',
      nextFollowAt:'2026-12-22', sabcGrade:'B', ...crm } }), { crmV2Written:true });
  };
  add('oldD', { grade:'D' });
  add('stop', { contactRestriction:'不要再联系' });
  add('crm', {}, { contactRestricted:true });
  add('text', { contactRestriction:'只接受文字，不要打电话' });
  add('open', {}, { sabcGrade:'S' });
  add('waiver', {}, { nextFollowAt:'2026-12-26' });
  const all = (await search({})).data;
  assert.equal(all.totalMatched, 6);
  const byId = new Map(all.items.map(i => [i.customerId,i]));
  for (const id of ['oldD','stop','crm']) {
    assert.equal(byId.get(id).contactRestricted, true, id);
    assert.equal(byId.get(id).fullDnd, true, id);
    assert.equal(byId.get(id).overdue, false, id);
  }
  assert.equal(byId.get('text').fullDnd, false);
  assert.equal(byId.get('text').contactRestricted, true);
  assert.equal(byId.get('open').contactRestricted, false);
  const filtered = await search({ grades:['S','S','A'], ownerPersonId:seller.id, overdueOnly:true });
  assert.deepEqual(filtered.data.items.map(item => item.customerId), ['open']);
  const page = (await search({ limit:1 })).data;
  assert.deepEqual([page.totalMatched, page.returnedCount, page.truncated], [6,1,true]);
  env.DSH_SALES_DISPOSITION = env.DSH_SALES_DISPOSITION_APPLY = '1';
  await http('customers/waiver/disposition', { body:{ action:'waive', reasonCode:'non_buyer' } });
  assert.deepEqual((await search({ uploadState:'waived' })).data.items.map(i => i.customerId), ['waiver']);
});

for (const change of ['撤权','切日','主责','版本','审批']) {
  test('快照投影完成后' + change + '变化，丢弃检索结果并返回 403', async t => {
    const f = await setup(t);
    f.customer('current');
    const exec = DatabaseSync.prototype.exec;
    let changed = false;
    t.mock.method(DatabaseSync.prototype, 'exec', function(sql) {
      const result = exec.call(this, sql);
      if (sql === 'ROLLBACK' && !changed) {
        changed = true;
        if (change === '撤权') delete f.office.employeeRoles[f.boss.id].boss;
        if (change === '切日') f.advance(4 * 60000);
        if (change === '主责') f.storage.updateCustomer('current', l => ({ ...l, owner:{ id:f.admin.id } }));
        if (change === '版本') f.storage.updateCustomer('current', l => ({ ...l, name:'新名字' }));
        if (change === '审批') f.env.DSH_SALES_COHORT = '0';
      }
      return result;
    });
    await assert.rejects(f.search({}), { status:403, code:'FORBIDDEN_SCOPE' });
    assert.ok(changed);
  });
}

test('4B 入口关闭时 4C 仍逐次鉴权，独立快照只读且不加载移动票或私有表', async t => {
  const { env, invoke, customer, core, cookie, search } = await setup(t);
  env.DSH_SALES_READ_TOOLS = '0';
  customer('readable');
  const route = '/sales/m-api/read-tools/sales.summary.v1';
  const closed = await core.routes.get(route)(new Request('https://offline.invalid' + route,
    { method:'POST', headers:{ cookie }, body:'{}' }));
  assert.equal(closed.status, 404);
  const { exec, prepare } = DatabaseSync.prototype;
  let active, count = 0;
  const statements = [];
  t.mock.method(DatabaseSync.prototype, 'exec', function(sql) {
    if (sql === 'BEGIN') {
      assert.ok(!this.isTransaction && !active);
      active = this;
      exec.call(this, 'PRAGMA query_only=ON');
      count++;
    }
    if (sql === 'ROLLBACK') {
      assert.equal(this, active);
      active = null;
    }
    return exec.call(this, sql);
  });
  t.mock.method(DatabaseSync.prototype, 'prepare', function(sql) {
    if (active) assert.equal(this, active);
    statements.push(sql);
    return prepare.call(this, sql);
  });
  assert.equal((await search({})).data.totalMatched, 1);
  assert.ok((await invoke(names[4])).data.total);
  assert.equal(count, 2);
  assert.equal(active, null);
  assert.doesNotMatch(statements.join('\n'), /mobile_session_index|private_reviews|coach_chat_turns|customer_view_audit|\b(?:insert|update|delete)\s/i);
});

test('缺材料表时名单仍可查，未知上传状态不进未上传名单', async t => {
  const { customer, search, write } = await setup(t);
  customer('legacy');
  write(db => db.exec('DROP TABLE speaker_reviews'));
  const result = await search({});
  assert.equal(result.status, 'partial');
  assert.equal(result.data.items[0].uploadStatus, null);
  const filtered = await search({ uploadState:'unuploaded' });
  assert.equal(filtered.status, 'unavailable');
  assert.equal(filtered.data.totalMatched, null);
});

test('快照内切换老板资格，即使退出前恢复也须拒绝', async t => {
  const { office, boss, search } = await setup(t);
  const { exec } = DatabaseSync.prototype;
  const role = office.employeeRoles[boss.id];
  let entered = false;
  t.mock.method(DatabaseSync.prototype, 'exec', function(sql) {
    if (sql === 'BEGIN') {
      entered = true;
      delete role.boss;
    } else if (sql === 'ROLLBACK') role.boss = 'boss';
    return exec.call(this, sql);
  });
  await assert.rejects(search({}), { status:403 });
  assert.ok(entered);
  assert.equal(role.boss, 'boss');
});
