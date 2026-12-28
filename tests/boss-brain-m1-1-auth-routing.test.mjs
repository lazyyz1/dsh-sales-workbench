import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createOfficeGateway, createHarnessPool } from '../deploy/linux/office-gateway.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { resolveBossBrainActor } from '../sales-inbox/modules/brain/auth.mjs';
import { bossBrainEntryEnabled, bossBrainEnabled, bossDirectivesEnabled } from '../sales-inbox/modules/brain/policy.mjs';

const origin = 'https://office.invalid';
const brain = '/api/boss-board/v1/brain';
const meta = brain + '/meta';
const directives = '/api/boss-board/v1/directives';

function login(accounts, name, tenantKey = 'tenant') {
  return accounts.loginCompanyFeishu({ appId:'app', tenantKey, name, userId:name, openId:'ou_' + name },
    { tenantKey }).headers.get('set-cookie').split(';')[0];
}

test('名单缺失、空、非法时关闭，两个开关互不放行', () => {
  for (const list of [undefined, '', ' ', '*', 'P-boss,', 'P-boss,bad']) {
    const env = { DSH_BOSS_BRAIN:'1', DSH_BOSS_BRAIN_EMPLOYEES:list };
    assert.equal(bossBrainEntryEnabled(env), false);
    assert.equal(bossBrainEnabled(env, 'P-boss'), false);
  }
  const env = { DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_DIRECTIVES_EMPLOYEES:'P-boss' };
  assert.equal(bossBrainEnabled(env, 'P-boss'), false);
  assert.equal(bossDirectivesEnabled(env, 'P-boss'), true);
  assert.equal(bossDirectivesEnabled(env, 'P-other'), false);
});

test('冻结的老板身份复验当前岗位、原会话、切日与开关，拒绝降级会话和非 ALL 范围', async t => {
  const { accounts, office, boss, seller, manager, admin, employee, advance, now } = fixture(t);
  const hr = employee('hr', 'hr_admin');
  const oldManager = employee('old_manager', 'manager'), owner = employee('old_owner', 'owner');
  const others = [hr, seller, manager, admin, oldManager, owner];
  advance(Date.parse('2026-12-10T13:59:00Z') - now());
  office.employeeRoles[hr.id] = { sales:'admin', boss:'hr' };
  const roles = office.employeeRoles[boss.id];
  roles.sales = 'admin';
  const env = { DSH_BOSS_BRAIN:'1', DSH_BOSS_BRAIN_EMPLOYEES:[boss, ...others].map(p => p.id).join(',') };
  const deps = { accounts, teamAppId:() => 'app', companyIdentity:() => ({ tenantKey:'tenant' }),
    explicitBoss:id => office.employeeRoles[id]?.boss === 'boss', businessDate:() => new Date(now()+36000000).toISOString().slice(0,10) };
  const cookie = login(accounts, 'boss');
  const resolve = (headers = {cookie}, overrides = {}) => resolveBossBrainActor({
    request:new Request(origin + meta, { headers }), env, deps:{...deps, ...overrides},
  });
  const ctx = await resolve();
  assert.ok(Object.isFrozen(ctx));
  assert.equal(ctx.personId, boss.id);
  assert.equal(ctx.scopeLevel, 'ALL');
  assert.ok(ctx.authVersion && ctx.switchHash);
  await ctx.reverify();
  for (const fields of [{placeholder:1}, {sales_removed:1}, {roster_dismissed:1}, {status:'disabled'},
    {sales_epoch:ctx.salesEpoch+1}, {feishu_tenant:'another'}]) {
    const directory = {get:id => ({...accounts.directory.get(id), ...fields})};
    await assert.rejects(resolve(undefined, {accounts:{...accounts, directory}}), { status:403 });
  }
  await assert.rejects(resolve(undefined, {accounts:{...accounts, officeRolesFor:() => ({boss:'boss'})}}), {status:403});
  const original = new Request(origin + meta, {headers:{cookie}});
  const bound = await resolveBossBrainActor({request:original, env, deps, touch:false});
  original.headers.set('cookie', login(accounts, 'boss'));
  await assert.rejects(bound.reverify(), {status:403});
  for (const person of others) await assert.rejects(resolve({cookie:login(accounts, person.name)}), {status:403});
  for (const headers of [{}, {cookie:cookie+'; '+cookie}, {cookie, authorization:'Bearer bad'}])
    await assert.rejects(resolve(headers));
  for (const flag of ['salesView','boardSummaryOnly','salesRevoked','boardReauthRequired']) {
    await assert.rejects(resolve(undefined, { accounts:{ ...accounts,
      teamSession:(...args) => ({...accounts.teamSession(...args), [flag]:true}) } }), { status:403 });
  }
  for (const limited of ['boss:board','sales:board:read']) {
    await assert.rejects(resolve(undefined, { accounts:{ ...accounts, boardActorFor:session =>
      ({ ...accounts.boardActorFor(session), permissions:['boss:board','sales:board:read'].filter(key => key !== limited) }) } }), { status:403 });
    await assert.rejects(resolve(undefined, { accounts:{ ...accounts, boardActorFor:session =>
      ({ ...accounts.boardActorFor(session), scopeOf:key => key === limited ? 'TEAM' : 'ALL' }) } }), { status:403 });
  }
  await assert.rejects(resolve(undefined, { teamAppId:() => 'other' }));
  await assert.rejects(resolve(undefined, { companyIdentity:() => ({tenantKey:'elsewhere'}) }));
  delete roles.boss;
  await assert.rejects(ctx.reverify(), {status:403});
  roles.boss = 'boss';
  env.DSH_BOSS_BRAIN = '0';
  await assert.rejects(ctx.reverify(), {status:404});
  env.DSH_BOSS_BRAIN = '1';
  advance(60000);
  await assert.rejects(ctx.reverify(), {status:403});
});

const proxyToken = 'P'.repeat(40);
const dedicated = 'D'.repeat(40);
const serviceHeaders = { 'x-office-boss-brain-auth':'Bearer ' + dedicated };

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function setup(t, { team = false } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'boss-brain-'));
  const storage = initializeWorkbench(dataDir);
  const office = {employeeRoles:{}};
  const now = () => Date.parse('2026-12-28T04:00:00Z');
  const accounts = createSalesAccounts({storage, office, now});
  const { id } = accounts.directory.login({userId:'boss', name:'boss', openId:'ou_boss', appId:'app', tenantKey:'tenant'});
  office.employeeRoles[id] = { boss:'boss', sales:'admin' };
  const cookie = login(accounts, 'boss');
  const env = {DSH_BOSS_BRAIN:'1', DSH_BOSS_BRAIN_EMPLOYEES:id, DSH_BOSS_BRAIN_PROXY_TOKEN:dedicated,
    DSH_SALES_CONFIG_KEY:'54'.repeat(32), DSH_OFFICE_PUBLIC_ORIGIN:origin};
  let service, gateway;
  if (team) {
    const probe = createServer();
    gateway = { origin, port:await listen(probe) };
    await new Promise(resolve => probe.close(resolve));
  }
  const servers = [];
  t.after(async () => {
    for (const server of servers) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await service?.stop();
    storage.close();
    rmSync(dataDir, { recursive:true, force:true });
  });
  service = await startWorkbenchServer({ dataDir, clock:{now, setInterval:() => 0, clearInterval() {}},
    fetch:() => { throw Error('offline'); },
    config:{env, office, proxyToken, gateway, port:0, cloud:true, syncDaemon:false,
      company:{tenantKey:'tenant'}, createFeishuLogin:() => ({ teamAppId:() => 'app' })} });
  const direct = (path, options = {}) => send(service.origin, path, cookie,
    { ...options, headers:{ ...serviceHeaders, ...options.headers } });
  return {env, office, id, cookie, service, direct, servers, teamUrl:gateway && 'http://127.0.0.1:' + gateway.port};
}

function send(base, path, cookie, {method='GET', headers={}, body, chunked=false} = {}) {
  return new Promise((resolve, reject) => {
    const req = request(base + path, {method, headers:{...(cookie && {cookie}), ...headers,
      ...(body !== undefined && (chunked ? {'transfer-encoding':'chunked'} : {'content-length':Buffer.byteLength(body)}))}},
    res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('error', reject);
      res.on('end', () => resolve({status:res.statusCode, headers:res.headers, text}));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function check(promise, status, code) {
  const res = await promise;
  assert.equal(res.status, status, res.text);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  const data = JSON.parse(res.text);
  if (code) assert.equal(data.code, code);
  return data;
}

const json = { 'content-type':'application/json' };
const payload = bytes => '{"message":"test","idempotencyKey":"size-test"}'.padEnd(bytes);

test('Core 专属代理与员工双验，动态会话、指令路径与 16 KiB 字节边界', async t => {
  const {direct, service, cookie, env, id, office} = await setup(t);
  for (const path of [brain, meta, directives, directives + '/draft']) {
    for (const headers of [{authorization:'Bearer ' + proxyToken}, {'x-office-boss-brain-auth':'Bearer ' + proxyToken}])
      await check(send(service.origin, path, cookie, {headers}), 401);
  }
  await check(send(service.origin, meta, null, {headers:serviceHeaders}), 401);
  await check(direct(meta, {headers:{authorization:'Bearer bad'}}), 403);
  await check(direct(meta, {headers:{'sec-fetch-site':'same-origin'}}), 403);
  await check(direct(meta, {headers:{cookie:cookie+'; '+cookie}}), 403);
  const data = await check(direct(meta), 200);
  const {quickPrompts, tools, contextId, ...fields} = data;
  assert.match(contextId, /^[a-f0-9]{64}$/);
  assert.deepEqual(fields, {schemaVersion:1, enabled:true, scopeLevel:'ALL', modelConfigured:false,
    departments:['sales']});
  assert.deepEqual(tools.map(tool => tool.id), ['sales.summary.v1','sales.focusCustomers.v1',
    'sales.workItems.v1','sales.roster.v1','sales.customers.search.v1']);
  assert.ok(Array.isArray(quickPrompts) && quickPrompts.length && quickPrompts.every(item => typeof item === 'string'));
  await check(direct(meta + '?teamId='), 400, 'INVALID_ARGUMENT');
  const list = brain + '/conversations';
  assert.deepEqual(await check(direct(list), 200), {schemaVersion:1, conversations:[]});
  await check(direct(list + '/one'), 404);
  await check(direct(list + '/one', {method:'DELETE'}), 404);
  await check(direct(list + '/one', {method:'POST'}), 405);
  await check(direct(brain + '/chat'), 405);
  const chat = (body, headers = json, chunked = false) => direct(brain + '/chat', {method:'POST', body, headers, chunked});
  await check(chat('{"nested":[{"teamId":null}]}'), 400, 'INVALID_ARGUMENT');
  await check(chat('{'), 400);
  await check(chat('{}', {'content-type':'text/plain'}), 415);
  for (const size of [12288, 16384]) await check(chat(payload(size)), 503, 'BOSS_BRAIN_UNAVAILABLE');
  for (const chunked of [true,false]) await check(chat(payload(16385), json, chunked), 413, 'BODY_TOO_LARGE');
  await check(direct(directives), 404);
  env.DSH_BOSS_BRAIN_EMPLOYEES = 'P-other';
  await check(direct(meta), 404);
  Object.assign(env, {DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_DIRECTIVES_EMPLOYEES:id, DSH_BOSS_BRAIN:'0'});
  await check(direct(meta), 404);
  await check(direct(directives), 503);
  await check(direct(directives + '/id', {method:'POST'}), 405);
  delete office.employeeRoles[id].boss;
  await check(direct(directives), 403);
});

async function openOffice(f, env = f.env) {
  const forwarded = [];
  let harnessCalls = 0;
  const server = createOfficeGateway({
    coreUrl:f.service.origin, coreProxyToken:proxyToken, publicHost:new URL(origin).host, env,
    pool:{stats:() => ({}), ensure() { harnessCalls++; throw Error('unexpected Harness'); }},
    fetchImpl(url, init) {
      forwarded.push({path:new URL(url).pathname, headers:new Headers(init.headers), signal:init.signal});
      return fetch(url, init);
    },
  });
  f.servers.push(server);
  return { url:'http://127.0.0.1:' + await listen(server), forwarded, harnessCalls:() => harnessCalls };
}

test('办公网关用独立服务头直连，剥离浏览器内部头，Core 停止后仅旧入口保留热缓存', async t => {
  const f = await setup(t);
  const office = await openOffice(f);
  const {url, forwarded} = office;
  const forged = {'x-office-boss-brain-auth':'Bearer forged', 'x-sales-employee-id':'forged',
    'x-dsh-role':'boss', 'x-forwarded-host':'attacker.invalid', 'x-office-user':'admin'};
  await check(send(url, meta, 'unrelated=x; ' + f.cookie, {headers:forged}), 200);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].path, meta);
  assert.deepEqual(Object.fromEntries(forwarded[0].headers), {cookie:f.cookie, ...serviceHeaders});
  assert.ok(forwarded[0].signal instanceof AbortSignal);
  for (const token of [undefined, proxyToken, 'short']) {
    const off = await openOffice(f, {...f.env, DSH_BOSS_BRAIN_PROXY_TOKEN:token});
    await check(send(off.url, meta, f.cookie, {headers:serviceHeaders}), 503, 'UPSTREAM_UNAVAILABLE');
    assert.equal(off.forwarded.length, 0);
  }
  const health = () => send(url, '/office-healthz', f.cookie);
  assert.equal((await health()).status, 200);
  await f.service.stop();
  assert.equal((await health()).status, 200, '确认通用入口已命中宽限缓存');
  for (const path of [brain, meta, directives, directives + '/id', '/sales/m-api/directives', '/sales/m-api/directives/id']) {
    const options = path === directives + '/id' ? {method:'PATCH', headers:{origin,...json}, body:'{}'} : {};
    await check(send(url, path, f.cookie, options), 503, 'UPSTREAM_UNAVAILABLE');
    assert.equal(forwarded.at(-1).path, path);
  }
  assert.equal(office.harnessCalls(), 0);
});

for (const team of [false, true]) test((team ? '销售可信网关' : '办公网关') + '校验原始 Origin、Cookie、方法和实际字节数', async t => {
  const f = await setup(t, {team});
  const base = team ? f.teamUrl : (await openOffice(f)).url;
  const call = (path, method='GET', headers={}, body, chunked=false) => send(base, path, f.cookie,
    { method, body, chunked, headers:{ host:new URL(origin).host, ...headers } });
  const { contextId } = await check(call(meta), 200);
  await check(call(brain + '/conversations', 'GET', {'x-boss-brain-context':contextId}), 200);
  await check(call(brain + '/chat', 'POST', {origin,...json,'x-boss-brain-context':'0'.repeat(64)},
    JSON.stringify({ message:'旧账号草稿', idempotencyKey:'old-session' })), 403, 'FORBIDDEN_SCOPE');
  await check(call(meta, 'GET', {cookie:f.cookie + '; sales_workbench=bad'}), 403);
  await check(call(meta, 'GET', {authorization:'Bearer fake'}), 403);
  Object.assign(f.env, {DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_DIRECTIVES_EMPLOYEES:f.id});
  const chat = brain + '/chat';
  for (const [path, method] of [[chat, 'POST'], [directives + '/id', 'PATCH'], [brain + '/conversations/id', 'DELETE']]) {
    for (const headers of [{}, {origin:'null'}, {origin:'https://other.invalid'}, {origin:origin+'/'},
      {origin,'sec-fetch-site':'cross-site'}, {origin, authorization:'Bearer fake'}, {origin,cookie:f.cookie+'; '+f.cookie}])
      await check(call(path, method, {...json, ...headers}, '{}'), 403);
    await check(call(path, method, {origin, 'content-type':'text/plain'}, '{}'), 415);
    await check(call(path, method, {origin, ...json}, payload(16385), true), 413, 'BODY_TOO_LARGE');
    await check(call(path, method, {origin, ...json}, '{"teamId":"x"}'), 400, 'INVALID_ARGUMENT');
    await check(call(path, method, {origin, ...json}, payload(12288)), method === 'DELETE' ? 404 : 503,
      path === chat ? 'BOSS_BRAIN_UNAVAILABLE' : undefined);
  }
  await check(call(chat, 'POST', {origin,...json}, '{"q":"' + '中'.repeat(5500) + '"}'), 413);
  await check(call(chat, 'POST', {origin,...json}, payload(16384), true), 503, 'BOSS_BRAIN_UNAVAILABLE');
  await check(call(meta, 'POST', {origin,...json}, '{}'), 405);
  await check(call(meta, 'POST', {origin}), 405);
  await check(call(directives + '/draft', 'POST', {origin,...json}, '{}'), 503);
  for (const action of ['confirm','cancel'])
    await check(call(directives + '/id/' + action, 'POST', {origin,...json}, '{}'), 503);
  for (const key of ['board', 'departments']) {
    const path = '/api/boss-board/v1/' + key;
    if (team) assert.equal((await call(path)).status, 200);
    assert.equal((await call(path, 'POST', {origin,...json}, '{}')).status, 405);
  }
});

test('专属令牌不能与其他服务共用，也不能传入个人配置及 Harness 子进程', async t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'boss-token-'));
  t.after(() => rmSync(dataDir, {recursive:true, force:true}));
  for (const token of ['a'.repeat(31), 'a'.repeat(257), 'a'.repeat(32)+'!'])
    await assert.rejects(startWorkbenchServer({dataDir, config:{env:{DSH_BOSS_BRAIN_PROXY_TOKEN:token}}}), /32/);
  await assert.rejects(startWorkbenchServer({dataDir, config:{proxyToken,env:{DSH_BOSS_BRAIN_PROXY_TOKEN:proxyToken}}}), /独立密钥/);
  for (const key of ['DSH_SALES_CORE_PROXY_TOKEN','DSH_SALES_ASR_BRIDGE_TOKEN','DSH_SALES_FOLLOWUP_BRIDGE_TOKEN',
    'WORK_PULSE_SALES_BRIDGE_TOKEN','DSH_SALES_WORK_PULSE_BRIDGE_TOKEN','WORK_PULSE_PROXY_TOKEN'])
    await assert.rejects(startWorkbenchServer({dataDir, config:{env:{[key]:dedicated,
      DSH_BOSS_BRAIN_PROXY_TOKEN:dedicated}}}), /独立密钥/);
  const env = {DSH_BOSS_BRAIN_PROXY_TOKEN:dedicated, DSH_SALES_CORE_PROXY_TOKEN:proxyToken};
  const seen = [];
  const pool = createHarnessPool({ env, coreUrl:'http://localhost', logger:{log() {}},
    prepareProfileImpl(options) { seen.push(options.env); return {dshHome:'test', workspace:'test'}; },
    spawnImpl(node, args, options) { seen.push(options.env); throw Error('test stop'); },
  });
  t.after(() => pool.shutdown());
  await assert.rejects(pool.ensure({personId:'P-boss', plugins:['boss']}), /test stop/);
  assert.equal(seen.length, 2);
  for (const child of seen) {
    assert.equal(child.DSH_BOSS_BRAIN_PROXY_TOKEN, undefined);
    assert.equal(child.DSH_SALES_CORE_PROXY_TOKEN, proxyToken);
  }
});

test('请求在途撤销老板角色或中止请求时，Core 不返回旧结果', async t => {
  const env = {DSH_BOSS_BRAIN:'1'};
  const { core, accounts, office, boss } = fixture(t, {env});
  env.DSH_BOSS_BRAIN_EMPLOYEES = boss.id;
  const roles = office.employeeRoles[boss.id];
  roles.sales = 'admin';
  const cookie = login(accounts, 'boss');
  const invoke = (path, options = {}) => core.bossBusinessApi(new Request(origin + brain + path,
    {headers:{cookie,...json}, ...options}));
  const controller = new AbortController();
  const pending = invoke('/meta', {signal:controller.signal});
  controller.abort();
  const aborted = await pending;
  assert.equal(aborted.status, 503);
  assert.equal(aborted.headers.get('cache-control'), 'private, no-store');
  const body = new ReadableStream({
    pull(stream) {
      delete roles.boss;
      stream.enqueue(new TextEncoder().encode('{}'));
      stream.close();
    },
  }, {highWaterMark:0});
  const result = await invoke('/chat', {method:'POST', body, duplex:'half'});
  assert.equal(result.status, 403);
  assert.equal((await result.json()).code, 'FORBIDDEN_SCOPE');
});
