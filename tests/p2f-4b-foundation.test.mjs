import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { databaseName } from '../sales-inbox/store/schema.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import './p2f-4b-http.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { createSalesReadTools } from '../sales-inbox/modules/read-tools/index.mjs';
import { READ_TOOLS_PATH, READ_TOOL_IDS, READ_TOOL_PATHS } from '../sales-inbox/modules/read-tools/registry.mjs';
import { validateArgs } from '../sales-inbox/modules/read-tools/schema.mjs';
import { runSnapshot } from '../sales-inbox/modules/read-tools/snapshot.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';

const [summary, cohort, focus, work] = READ_TOOL_IDS;
const flags = ['DSH_SALES_READ_TOOL_SUMMARY', 'DSH_SALES_READ_TOOL_COHORT',
  'DSH_SALES_READ_TOOL_FOCUS', 'DSH_SALES_READ_TOOL_WORK_ITEMS'];
const signature = 'PRIVATE_SQL_4B_CANARY';
function setup(t) {
  const env = Object.fromEntries([...flags, 'DSH_SALES_READ_TOOLS', 'DSH_SALES_COHORT',
    'DSH_SALES_TEAM_COHORT'].map(key => [key, '1']));
  const f = fixture(t, { env });
  const { core, office, accounts, boss, manager, seller, admin, write, storage, now } = f;
  office.employeeRoles[boss.id].sales = 'admin';
  const allow = (...people) => { env.DSH_SALES_READ_TOOLS_EMPLOYEES = people.map(p => p.id).join(','); };
  allow(boss, seller, manager, admin);
  const access = (who, teams, roles = f.directory.access(who.id).roles) =>
    write(db => db.prepare('UPDATE people_access SET teams=?,roles=? WHERE person_id=?')
      .run(JSON.stringify(teams), JSON.stringify(roles), who.id));
  access(manager, ['east']);
  access(seller, ['east']);
  access(admin, ['west']);
  const pc = (who = boss, view = false) => {
    const cookie = accounts.loginCompanyFeishu({ appId:'app', tenantKey:'tenant', name:who.name,
      userId:who.name, openId:'ou_' + who.name }, {tenantKey:'tenant'}).headers.get('set-cookie').split(';')[0];
    const read = () => accounts.readTeamSession(cookie, 'app', 'tenant');
    if (view) accounts.setSalesView(read(), true);
    return { cookie, ...core.mobileLogin.issuePcSession(read(), cookie.split('=')[1]) };
  };
  const logs = [];
  const deps = {
    storage, accounts, now, sourceEnv:env, mobileAuth:core.mobileAuth, readTeamSession:core.office.readTeamSession,
    companyIdentity:() => ({ tenantKey:'tenant' }), explicitBoss:id => office.employeeRoles[id]?.boss === 'boss',
    readProfile:() => ({ timezone:'Asia/Shanghai', daily:{cutoff:'22:00'} }),
    logger:{ info:row => logs.push(row), error:error => logs.push(error) },
  };
  const request = ({token,cookie}, tool = summary, args = {}) => {
    const path = READ_TOOLS_PATH + (tool ? '/' + tool : '');
    return new Request('https://offline.invalid' + path, { headers: {
      ...(token && { authorization:'Bearer ' + token }), ...(cookie && { cookie }), 'content-type':'application/json' },
      ...(tool && { method:'POST', body:JSON.stringify(args) }) });
  };
  async function check(login, tool = summary, status = 200, args = {}, routes = core.routes) {
    const req = request(login, tool, args);
    const path = new URL(req.url).pathname;
    const res = await routes.get(path)(req);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    const body = await res.json();
    assert.equal(res.status, status, JSON.stringify(body));
    const leaked = [signature, 'lastSeq', 'eventKey', 'instance_epoch',
      ...(!args?.groupBy || args.groupBy === 'none' ? [boss.id, seller.id, manager.id] : [])];
    for (const secret of leaked)
      assert.equal(JSON.stringify(body).includes(secret), false);
    if (status !== 200) {
      assert.equal(body.data, undefined);
      assert.notEqual(body.code, 'MOBILE_BOARD_FORBIDDEN');
      if (status === 400) assert.equal(body.code, 'INVALID_ARGUMENT');
    } else if (tool) {
      assert.ok(['ok', 'partial', 'unavailable'].includes(body.status));
      assert.equal(body.timezone, 'Asia/Shanghai');
      assert.equal(body.semantics.businessCutoff, '22:00');
      assert.equal(body.semantics.noRawContent, true);
      assert.equal(body.semantics.modelCalls, 0);
      assert.match(body.scope.scopeVersion, /^[a-f0-9]{64}$/);
      assert.ok(body.data && typeof body.data === 'object');
    }
    return body;
  }
  return { ...f, deps, logs, env, pc, check, allow, access, request };
}

test('4B · 显式老板原企微派生票保持原种类，只开放聚合与已批准目录', async t => {
  const f = setup(t), login = f.pc();
  assert.equal(login.sessionKind, 'sales_wecom');
  const catalog = await f.check(login, null);
  assert.deepEqual(catalog.tools.map(row => row.id), READ_TOOL_IDS);
  for (const item of catalog.tools) {
    assert.equal(item.inputSchema.additionalProperties, false);
    assert.equal(item.modelCalls, 0);
    assert.equal((await f.check(login, item.id)).scope.level, 'ALL');
  }
  assert.equal(f.core.mobileAuth(f.request(login)).session.sessionKind, 'sales_wecom');
  for (const path of [READ_TOOLS_PATH, ...READ_TOOL_PATHS]) assert.equal(routeFor(path).kind, 'exact');
  await f.check(login, summary, 404, {teamId:'east'});
  f.env.DSH_SALES_READ_TOOL_TEAM_SCOPE = '1';
  assert.equal((await f.check(login, summary, 200, {teamId:'east'})).scope.level, 'TEAM');
  await f.check(login, summary, 403, {teamId:'unknown'});
});

test('4B · 无绑定老板使用电脑看板派生票', async t => {
  const f = setup(t);
  const unbound = f.directory.login({ appId:'app', tenantKey:'tenant', userId:'unbound',
    openId:'ou_unbound', name:'unbound' });
  f.office.employeeRoles[unbound.id] = { boss:'boss', sales:'admin' };
  f.allow(unbound);
  const login = f.pc(unbound);
  assert.equal(login.sessionKind, 'boss_feishu');
  assert.equal((await f.check(login)).scope.level, 'ALL');
});

test('4B · 多号老板保留全部绑定，新增副号改变版本', async t => {
  const f = setup(t);
  const login = f.pc();
  const before = await f.check(login);
  f.directory.bind(f.boss.id, {corpId:f.corp, userId:'second', name:'副号'});
  assert.equal(login.sessionKind, 'sales_wecom');
  assert.notEqual((await f.check(login)).scope.scopeVersion, before.scope.scopeVersion);
  assert.equal(f.directory.get(f.boss.id).wecomAccounts.filter(r => r.status === 'active').length, 2);
});

test('4B · 仅配置显式老板的企微票提供聚合读取权限，执行器不持有父票或原始会话', async t => {
  const f = setup(t);
  f.access(f.boss, [], ['sales_rep']);
  const login = f.pc();
  const request = f.request(login);
  const original = f.core.mobileAuth(request);
  assert.equal(original.actor.roles.includes('boss'), false);
  await runSnapshot({request, tool:cohort, args:{}, deps:f.deps}, ({context}) => {
    assert.equal(context.actor.sessionKind, 'sales_wecom');
    assert.equal(context.actor.scopeOf('boss:board'), 'ALL');
    assert.equal(context.actor.scopeOf('sales:board:read'), 'ALL');
    assert.equal(context.actor.scopeOf('customers:write'), undefined);
    assert.equal(context.identity, undefined);
    assert.equal(context.desktop, undefined);
    assert.equal(context.scopeLevel, 'ALL');
    return null;
  });
  assert.deepEqual(f.core.mobileAuth(request).actor.roles, original.actor.roles);
});

test('4B · 销售视图不继承老板管理权', async t => {
  const f = setup(t);
  const login = f.pc(f.boss, true);
  assert.equal(f.core.mobileAuth(f.request(login)).session.salesView, true);
  await f.check(login, summary, 403);
});

test('4B · 纯汇总老板仍由原 mobileAuth 直接阻断', async t => {
  const f = setup(t);
  f.write(db => db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(f.boss.id));
  const login = f.pc();
  assert.equal(login.boardSummaryOnly, true);
  for (const tool of [null, summary]) {
    assert.throws(() => f.core.mobileAuth(f.request(login, tool)), {status:403, code:'MOBILE_SCOPE_FORBIDDEN'});
    assert.equal((await f.check(login, tool, 403)).code, 'FORBIDDEN_SCOPE');
  }
});

test('4B · 一线、旧角色与销售部门管理员均不能借用管理权限', async t => {
  const f = setup(t);
  f.env.DSH_SALES_READ_TOOL_TEAM_SCOPE = '1';
  const oldManager = f.employee('formerManager', 'manager'), owner = f.employee('owner', 'owner');
  const department = f.employee('department', 'sales_rep');
  f.office.employeeRoles[department.id] = { sales:'admin' };
  const people = [f.seller, f.admin, oldManager, owner, department];
  f.allow(...people);
  for (const who of people) {
    f.access(who, ['east']);
    const login = f.pc(who);
    assert.equal((await f.check(login, null, 403)).code, 'FORBIDDEN_SCOPE');
    await f.check(login, summary, 403);
  }
});

test('4B · 手机老板票、企微侧栏票、单独 Cookie、错人和同人错父票均拒绝', async t => {
  const f = setup(t), login = f.pc();
  for (const grant of [{sessionKind:'boss_feishu'}, {sessionKind:'sales_wecom',corpId:f.corp,userId:'boss'}])
    await f.check({...login, token:f.sessions.issue(f.boss.id, grant).token}, summary, 403);
  await f.check({cookie:login.cookie}, null, 401);
  for (const cookie of [undefined, f.pc(f.manager).cookie, f.pc().cookie]) {
    await f.check({...login, cookie}, summary, 403);
  }
  assert.equal(f.accounts.readTeamSession(login.cookie, 'wrong', 'tenant'), null);
  assert.equal(f.accounts.readTeamSession(login.cookie, 'app', 'wrong'), null);
});

for (const roles of [['sales_manager'], ['sales_manager','admin']]) {
  test('4B · ' + roles.join('+') + ' 按开关限制在实时授权团队，禁止混入公司池', async t => {
    const f = setup(t);
    f.access(f.manager, ['east'], roles);
    const login = f.pc(f.manager);
    await f.check(login, null, 404);
    await f.check(login, summary, 404);
    f.env.DSH_SALES_READ_TOOL_TEAM_SCOPE = '1';
    assert.equal((await f.check(login)).scope.level, 'TEAM');
    const scoped = await runSnapshot({ request:f.request(login), tool:summary, args:{}, deps:f.deps },
      ({context}) => ({members:[...context.allowedPersonIds], full:context.fullDirectory, company:context.companyRollup}));
    assert.deepEqual(scoped, {members:[f.manager.id,f.seller.id].sort(), full:false, company:false});
    await f.check(login, summary, 403, { teamId:'west' });
    await f.check(login, cohort, 200, { from:'2026-11-09', to:'2026-12-09', includeTeamBreakdown:true });
    assert.equal(Object.hasOwn((await f.check(login, work)).data, 'ownershipAndIntake'), false);
    f.env.DSH_SALES_TEAM_COHORT = '0';
    await f.check(login, cohort, 404);
    assert.equal((await f.check(login, work)).coverage.cohort, 'disabled');
  });
}

test('4B · 空团队、越界及非法团队列表拒绝', async t => {
  const f = setup(t), login = f.pc(f.manager);
  f.env.DSH_SALES_READ_TOOL_TEAM_SCOPE = '1';
  for (const teams of [[], ['east','bad.group'], [''], [42], {}, 42, null, ['x'.repeat(65)]]) {
    f.access(f.manager, teams);
    await f.check(login, summary, 403);
  }
});

test('4B · 飞书离职与复职后旧票均不复活', async t => {
  const f = setup(t), login = f.pc();
  f.directory.offboard(f.boss.id, f.admin.id, 'offboarding-revoke', {source:'feishu-event'});
  for (const restore of [false,true]) {
    if (restore) f.directory.restoreEmployment(f.boss.id, 'feishu-event');
    const response = await f.core.routes.get(READ_TOOLS_PATH)(f.request(login, null));
    assert.ok([401,403].includes(response.status));
    assert.equal((await response.json()).tools, undefined);
  }
});

test('4B · 开关、员工白名单和底层审批相互独立，目录随权限减少', async t => {
  const f = setup(t), login = f.pc();
  for (const raw of [undefined, '', '*', f.boss.id + ',bad', f.boss.id + ',', f.manager.id]) {
    f.env.DSH_SALES_READ_TOOLS_EMPLOYEES = raw;
    await f.check(login, null, 404);
    await f.check(login, summary, 404);
  }
  f.allow(f.boss);
  for (const [index, key] of flags.entries()) {
    f.env[key] = '0';
    const id = READ_TOOL_IDS[index];
    await f.check(login, id, 404);
    assert.deepEqual((await f.check(login, null)).tools.map(item => item.id), READ_TOOL_IDS.filter(v => v !== id));
    f.env[key] = '1';
  }
  f.env.DSH_SALES_COHORT_EMPLOYEES = f.manager.id;
  await f.check(login, cohort, 404);
  assert.equal((await f.check(login, work)).coverage.cohort, 'disabled');
  delete f.env.DSH_SALES_COHORT_EMPLOYEES;
  f.env.DSH_SALES_COHORT = '0';
  await f.check(login, cohort, 404);
  assert.equal((await f.check(login, work, 200, {categories:['cohortReview']})).coverage.cohort, 'disabled');
  f.env.DSH_SALES_READ_TOOLS = '0';
  await f.check(login, null, 404);
  for (const tool of READ_TOOL_IDS) await f.check(login, tool, 404);
});

test('4B · 越权键、原型键、未知筛选、无效组合和非纯对象统一拒绝', async t => {
  const f = setup(t), login = f.pc();
  for (const tool of READ_TOOL_IDS) {
    for (const key of ['tenantId','tenantKey','personId','ownerId','actorId','scope','asOf','unknown',
      'grades','stages','__proto__','constructor']) {
      await f.check(login, tool, 400, { [key]:signature });
    }
  }
  for (const obj of [null, false, 'string', [], new Date(), Object.create({scope:'ALL'}), Object.create(null)])
    assert.throws(() => validateArgs(summary, obj), {status:400,code:'INVALID_ARGUMENT'});
  for (const args of [{range:'custom'},{groupBy:'grade'},{teamId:'a.b'},{teamId:''},{teamId:'a'.repeat(65)}])
    await f.check(login, summary, 400, args);
  for (const args of [{date:'2026-02-29'},{date:'2026-12-08'},{date:'2026-12-10'},{from:'2026-12-09'},
    {from:'2026-12-09',to:'2026-12-09'},{includeTeamBreakdown:true},{includeTeamBreakdown:'false'}])
    await f.check(login, cohort, 400, args);
  await f.check(login, cohort, 200, {date:'2026-12-09'});
  f.env.DSH_SALES_READ_TOOL_TEAM_SCOPE = '1';
  for (const args of [{to:'2026-12-10'}, {from:'2026-11-08',to:'2026-12-09'},
    {date:'2026-12-09',from:'2026-12-09',to:'2026-12-09'}, {from:'2026-12-09',to:'2026-12-08'}])
    await f.check(login, cohort, 400, {...args,teamId:'east'});
  for (const categories of [[],['scheduledPlans','scheduledPlans'],['madeUp'],[false],'cohortReview'])
    await f.check(login, work, 400, {categories});
  await f.check(login, focus, 400, {groupBy:'wecomAccount'});
  assert.deepEqual(validateArgs(summary, {}), {range:'today',groupBy:'none'});
  assert.deepEqual(validateArgs(cohort, {}), {includeTeamBreakdown:false});
  assert.deepEqual(validateArgs(focus, {}), {groupBy:'none'});
  assert.deepEqual(validateArgs(work, {}), {groupBy:'none'});
  await f.check(login, summary, 200, {range:'month',groupBy:'wecomAccount'});
});

test('4B · 退出快照后的再次验权丢弃已投影结果，覆盖撤权、转组、主责、绑定和开关', async t => {
  const f = setup(t);
  f.customer('customer_' + signature, f.seller);
  const login = f.pc();
  const request = f.request(login);
  const options = { request, tool:summary, args:{}, deps:f.deps };
  const events = [];
  const probe = change => runSnapshot(options, ({db}) => {
    assert.equal(db.isTransaction, true);
    events.push('snapshot');
    change();
    return {secret:signature};
  });
  const mobileAuth = f.deps.mobileAuth;
  f.deps.mobileAuth = req => {
    f.storage.read(db => assert.equal(db.isTransaction, false));
    events.push('live');
    return mobileAuth(req);
  };
  const deny = async (change, status = 403) => {
    events.length = 0;
    await assert.rejects(probe(change), status === 403 ? {status,code:'FORBIDDEN_SCOPE'} : {status});
    assert.deepEqual(events, status === 404 ? ['live','snapshot'] : ['live','snapshot','live']);
  };
  await deny(() => { f.env.DSH_SALES_READ_TOOL_SUMMARY = '0'; }, 404);
  f.env.DSH_SALES_READ_TOOL_SUMMARY = '1';
  await deny(() => f.allow(f.manager), 404);
  f.allow(f.boss);
  await deny(() => f.allow(f.boss, f.admin));
  await deny(() => { delete f.office.employeeRoles[f.boss.id].boss; });
  f.office.employeeRoles[f.boss.id].boss = 'boss';
  // A separate connection commits after projection. The read-only transaction
  // must be gone before the next verification can see that commit.
  const postCommit = async change => {
    let turn = 0;
    const prior = f.deps.mobileAuth;
    f.deps.mobileAuth = req => {
      if (++turn === 2) change();
      return prior(req);
    };
    try { await deny(() => {}); } finally { f.deps.mobileAuth = prior; }
  };
  await postCommit(() => f.access(f.seller, ['west']));
  await postCommit(() => f.storage.updateCustomer('customer_' + signature,
    lead => ({...lead, owner:{ id:f.manager.id, name:f.manager.name }}), {crmV2Written:true}));
  await postCommit(() => f.directory.bind(f.seller.id, {corpId:f.corp,userId:'second',name:'副号'}));
  await postCommit(() => f.directory.unbindWecom(f.seller.id, 'second', f.corp));
  await postCommit(() => f.write(db => db.prepare(
    "UPDATE employee_wecom_accounts SET binding_status='pending-verify' WHERE employee_id=?").run(f.boss.id)));
});

test('4B · SQLite 快照内并发换组不可见，回滚退出后立即拒绝', async t => {
  const f = setup(t);
  const login = f.pc(f.manager);
  f.env.DSH_SALES_READ_TOOL_TEAM_SCOPE = '1';
  const read = { request:f.request(login), tool:summary, args:{}, deps:f.deps };
  const pending = f.storage.read(db => f.storage.runOn(db, () => {
    db.exec('BEGIN');
    try { return runSnapshot(read, () => assert.fail('不得复用嵌套事务')); }
    finally { db.exec('ROLLBACK'); }
  }));
  await assert.rejects(pending, {status:503});
  await assert.rejects(runSnapshot(read, ({db}) => {
    const teams = () => db.prepare('SELECT teams FROM people_access WHERE person_id=?').get(f.manager.id).teams;
    const previous = teams();
    const other = new DatabaseSync(join(f.folder, databaseName));
    try {
      other.prepare('UPDATE people_access SET teams=? WHERE person_id=?').run('["west"]', f.manager.id);
    } finally { other.close(); }
    assert.equal(teams(), previous);
    return signature;
  }), {status:403,code:'FORBIDDEN_SCOPE'});
});

test('4B · 北京时间 22 点切日，复验不得沿用旧结果', async t => {
  const f = setup(t);
  f.advance(Date.parse('2026-12-10T13:59:59.999Z') - f.now());
  const login = f.pc();
  await assert.rejects(runSnapshot({request:f.request(login), tool:summary, args:{}, deps:f.deps}, ({context}) => {
    assert.equal(context.businessDate, '2026-12-09');
    f.advance(1);
    return signature;
  }), {status:403,code:'FORBIDDEN_SCOPE'});
  await f.check(login, cohort, 200, {date:'2026-12-10'});
});

test('4B · 目录失败、未知异常及带敏感消息的已知异常均脱敏，日志仅保留假名', async t => {
  const f = setup(t), login = f.pc();
  const service = createSalesReadTools(f.deps);
  const routes = new Map(service.routes);
  await f.check(login, summary, 200, {}, routes);
  assert.match(f.logs[0].actorRef, /^[a-f0-9]{64}$/);
  const secret = 'SELECT * FROM customers ' + signature + ' ' + f.boss.id;
  for (const [error, status] of [[new Error(secret),503],[new RequestError(503, secret),503],
    [new RequestError(403, secret, {code:signature}),403]]) {
    f.deps.accounts = {...f.accounts, activeSalesMembers:() => { throw error; }};
    await f.check(login, summary, status, {}, routes);
    await f.check(login, null, status, {}, routes);
  }
  assert.deepEqual(f.logs.map(row => row.status), [200,503,503,503,503,403,403]);
  assert.equal(f.logs.every(row => row.event === 'sales_read_tool' && row.modelCalls === 0), true);
  for (const token of [signature, 'SELECT', f.boss.id, login.token, login.cookie])
    assert.equal(JSON.stringify(f.logs).includes(token), false);
});
