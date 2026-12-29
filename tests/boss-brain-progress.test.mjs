import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures/b1-mobile.mjs';
import { setup, openOffice, login, send, check, json, origin, serviceHeaders } from './fixtures/boss-gateway.mjs';
import { lastCompletedDate } from '../sales-inbox/platform/sales-cohort.mjs';
import { createBossBusinessApi } from '../sales-inbox/modules/brain/routes.mjs';
import { createBrainStore } from '../sales-inbox/modules/brain/store.mjs';
import { createBrainToolRegistry } from '../sales-inbox/modules/brain/tool-registry.mjs';
import { createBrainBudget } from '../sales-inbox/modules/brain/budget.mjs';
import { createBrainOrchestrator } from '../sales-inbox/modules/brain/orchestrator.mjs';
import { createBrainTurnProgress } from '../sales-inbox/modules/brain/turn-progress.mjs';

const root = '/api/boss-board/v1/brain';
const clientRequestId = 'req_stage-123';
const path = '/progress/' + clientRequestId;
const context = 'x-boss-brain-context';
const input = { clientRequestId, message:'查询机密客户名单', idempotencyKey:'key-private' };
const missing = { code:'NOT_FOUND', error:'找不到此操作' };
const call = (name, args = {}, id = 'call') => ({ id, type:'function', function:{ name, arguments:JSON.stringify(args) } });
const stages = ['verifying_scope','planning','calling_tools','synthesizing'];
const labels = ['核验老板权限与业务日','理解问题与规划查询','核对实时只读工具数据','汇总脱敏真数卡片'];

function gate() {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  return { entered:entered.promise, release:release.resolve, wait() { entered.resolve(); return release.promise; } };
}

async function request(api, cookie, suffix, status = 200, { method = 'GET', headers, body, signal } = {}) {
  const response = await api(new Request(origin + root + suffix, {
    method, headers:{ cookie, ...json, ...headers }, body:JSON.stringify(body), signal,
  }));
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  if (suffix.startsWith('/progress/')) {
    assert.doesNotMatch(JSON.stringify(data),
      /机密客户|CUST_PRIVATE|seller|9876543|隐藏推理|秘密草稿|key-private|unknown_secret|directives_draft|query|conversationId|authVersion|tenantKey/);
    if (status !== 200) assert.deepEqual(Object.keys(data).sort(), ['code','error']);
    if (status === 404) assert.deepEqual(data, missing);
  }
  return data;
}

function company(t, generateBrainTurn) {
  const env = { DSH_BOSS_BRAIN:'1' };
  const f = fixture(t, { env, generateBrainTurn });
  f.advance(Date.parse('2026-12-10T13:59:00Z') - f.now());
  const other = f.employee('other', 'boss');
  for (const p of [f.boss, other]) f.office.employeeRoles[p.id] = { boss:'boss', sales:'admin' };
  env.DSH_BOSS_BRAIN_EMPLOYEES = f.boss.id + ',' + other.id;
  const cookie = login(f.accounts, 'boss');
  const api = f.core.bossBusinessApi;
  return { ...f, env, cookie, api, get:(...args) => request(api, cookie, ...args),
    chat:(body = input, status = 200, signal) => request(api, cookie, '/chat', status, { method:'POST', body, signal }) };
}

// Keep the real grant, SQLite lease, budget ledger and tool snapshot. Pause
// only at asynchronous boundaries so polling can inspect each live phase.
function harness(f) {
  const { storage, env, now } = f;
  const touches = [];
  const accounts = { ...f.accounts, teamSession(...args) {
    touches.push(args[3].touch);
    return f.accounts.teamSession(...args);
  } };
  const readProfile = () => ({ timezone:'Asia/Shanghai', daily:{ cutoff:'22:00' } });
  const deps = { accounts, storage, now, sourceEnv:env, readProfile, configuredCorps:() => [f.corp],
    companyIdentity:() => ({ tenantKey:'tenant' }), explicitBoss:id => f.office.employeeRoles[id]?.boss === 'boss',
    businessDate:(at = now()) => lastCompletedDate(at, readProfile()), hasModel:() => true, teamAppId:() => 'app' };
  const registry = createBrainToolRegistry(deps);
  const budget = createBrainBudget({ ...deps, pauseAi:() => false, sandbox:{ settings:() => ({ enabled:false }) },
    ai:{ admit:() => 'test', settle() {} } });
  return { ...deps, budget, brainStore:createBrainStore(deps), brainTools:registry, touches };
}

test('meta 开关、请求字段、严格路径和方法，关闭时聊天仍可用', async t => {
  const f = company(t, () => ({ content:'请说明指标' }));
  assert.equal((await f.get('/meta')).turnProgressEnabled, true);
  const deps = harness(f);
  for (const turnProgress of [null, false]) {
    const api = createBossBusinessApi({ ...deps, turnProgress, generate:() => ({ message:{ content:'请说明指标' } }) }, f.env);
    assert.equal((await request(api, f.cookie, '/meta')).turnProgressEnabled, false);
    await request(api, f.cookie, '/chat', 200, { method:'POST', body:input });
    await request(api, f.cookie, path, 404);
  }
  for (const id of [null, true, 12345678, ['abcdefgh'], '', 'short', 'a'.repeat(129), '1234567!', '12345678\n'])
    assert.equal((await f.chat({ ...input, clientRequestId:id }, 400)).code, 'INVALID_ARGUMENT');
  for (const extra of [{ other:true }, { teamId:'x' }, { message:[{ nested:{ teamId:'x' } }] }])
    assert.equal((await f.chat({ ...input, ...extra }, 400)).code, 'INVALID_ARGUMENT');
  await f.get(path, 404);
  for (const suffix of ['?foo=1','?teamId=x']) await f.get(path + suffix, 400);
  for (const method of ['POST','DELETE']) await f.get(path, 405, { method });
  for (const id of ['','short','abcde%20fg','a'.repeat(129),'12345678/sub']) await f.get('/progress/' + id, 404);
});

test('并发轮询观察真实四阶段，注册表工具与两轮模型共用一次预算，重放不计关联 ID', async t => {
  const f = company(t);
  const deps = harness(f);
  const pauses = stages.map(gate);
  const progress = createBrainTurnProgress({ now:f.now });
  let verifying = false, rounds = 0;
  const api = createBossBusinessApi({ ...deps, turnProgress:progress,
    teamAppId:async () => {
      if (verifying) {
        verifying = false;
        await pauses[0].wait();
      }
      return 'app';
    },
    brainStore:{ ...deps.brainStore, claim(...args) {
      const lease = deps.brainStore.claim(...args);
      verifying = true;
      return lease;
    } },
    brainTools:{ ...deps.brainTools, async invokeTool(...args) {
      await pauses[2].wait();
      return deps.brainTools.invokeTool(...args);
    } },
    async generate({ messages }) {
      if (++rounds === 1) {
        await pauses[1].wait();
        return { message:{ tool_calls:[call('unknown_secret'), call('directives_draft_v1', {
          title:'秘密草稿', contextId:'CUST_PRIVATE' }, 'draft'), call('sales_roster_v1', { query:'seller' }, 'real')] } };
      }
      await pauses[3].wait();
      assert.match(messages.at(-1).content, /seller/);
      return { message:{ content:'隐藏推理 9876543' } };
    },
  }, f.env);
  const meta = await request(api, f.cookie, '/meta');
  const headers = { [context]:meta.contextId };
  const post = body => request(api, f.cookie, '/chat', 200, { method:'POST', body, headers });
  const poll = () => request(api, f.cookie, path, 200, { headers });
  const used = () => f.storage.doc('boss-brain-daily-usage').get(JSON.stringify(['tenant',f.boss.id]))?.used ?? 0;
  const changes = () => f.storage.read(db => db.prepare('SELECT total_changes() AS n').get().n);
  const pending = post(input);
  const tool = meta.tools.find(item => item.id === 'sales.roster.v1');
  for (const [i, pause] of pauses.entries()) {
    await Promise.race([pause.entered, pending.then(() => assert.fail('提前结束'))]);
    deps.touches.length = 0;
    const before = changes();
    const step = await poll();
    assert.deepEqual(deps.touches, [false,false,false]);
    const steps = stages.map((stage, j) => ({ stage, label:labels[j],
      status:j < i ? 'done' : j === i ? 'active' : 'pending' }));
    if (i >= 2) steps[2].tools = [{ toolId:tool.id, department:tool.department, title:tool.title,
      status:i === 2 ? 'running' : 'done' }];
    assert.deepEqual(step, { schemaVersion:1, clientRequestId, state:'running', stage:stages[i],
      round:[0,1,1,2][i], steps, updatedAt:f.now() });
    f.advance(1000);
    assert.deepEqual(await poll(), step);
    assert.equal(changes(), before);
    assert.equal(used(), i ? 1 : 0);
    assert.equal(rounds, step.round);
    pause.release();
  }
  const result = await pending;
  assert.equal(result.cards[0].data.total, 1);
  const done = await poll();
  assert.equal(done.state, 'completed');
  assert.ok(done.steps.every(step => step.status === 'done'));
  assert.deepEqual(await post({ ...input, clientRequestId:'another_id' }), result);
  assert.equal(rounds, 2);
  assert.equal(used(), 1);
  assert.equal(f.storage.read(db => db.prepare('SELECT COUNT(*) AS n FROM brain_budget_charges').get().n), 1);
  f.advance(5000);
  await request(api, f.cookie, path, 404, { headers });
});

test('真实 Core 工具取数后模型超时，降级进度只展示已核验元数据', async t => {
  const pause = gate();
  let rounds = 0;
  const f = company(t, async () => {
    if (++rounds === 1) return { tool_calls:[call('sales_roster_v1', { query:'seller' })] };
    await pause.wait();
    throw new DOMException('隐藏推理 9876543', 'TimeoutError');
  });
  const pending = f.chat();
  await Promise.race([pause.entered, pending.then(() => assert.fail('提前结束'))]);
  assert.equal((await f.get(path)).stage, 'synthesizing');
  pause.release();
  const result = await pending;
  assert.equal(result.degraded, true);
  assert.equal(result.cards[0].data.total, 1);
  const data = await f.get(path);
  assert.equal(data.state, 'degraded');
  assert.equal(data.stage, 'synthesizing');
  assert.equal(data.steps[2].tools[0].status, 'done');
  assert.equal(rounds, 2);
});

test('同号隔离、换登录上下文、撤权、失效会话、开关变化及北京 22 点切日', async t => {
  const pause = gate();
  const f = company(t, async () => { await pause.wait(); return { content:'隐藏推理' }; });
  const headers = { [context]:(await f.get('/meta')).contextId };
  const pending = f.chat(input, 403);
  await pause.entered;
  await f.get(path, 200, { headers });
  await request(f.api, login(f.accounts, 'other'), path, 404);
  const newLogin = login(f.accounts, 'boss');
  await request(f.api, newLogin, path, 404);
  f.accounts.logout(f.accounts.readTeamSession(newLogin, 'app', 'tenant'));
  await request(f.api, newLogin, path, 401);
  await f.get(path, 403, { headers:{ [context]:'f'.repeat(64) } });
  const roles = f.office.employeeRoles[f.boss.id];
  delete roles.boss;
  await f.get(path, 403, { headers });
  roles.boss = 'boss';
  f.env.DSH_BOSS_BRAIN = '0';
  await f.get(path, 404);
  f.env.DSH_BOSS_BRAIN = '1';
  await f.get(path, 200, { headers });
  f.advance(60000);
  await f.get(path, 404, { headers });
  pause.release();
  await pending;
  f.advance(-60000);
  await f.get(path, 404);
});

test('真实未确认草稿只在聊天返回，进度仅含注册表元数据', async t => {
  let round = 0;
  const f = company(t, () => {
    if (++round === 1) return { tool_calls:[call('sales_roster_v1', { query:'seller' })] };
    if (round === 2) return { tool_calls:[call('directives_draft_v1', { assigneePersonId:f.seller.id,
      actionType:'internal_check', title:'秘密草稿', instruction:'请核实机密客户档期 9876543' })] };
    return { content:'隐藏推理' };
  });
  Object.assign(f.env, { DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_DIRECTIVES_EMPLOYEES:f.boss.id });
  const result = await f.chat();
  const [draft] = result.draftDirectives;
  assert.equal(draft.status, 'draft');
  assert.equal(draft.title, '秘密草稿');
  const data = await f.get(path);
  assert.equal(data.state, 'completed');
  assert.deepEqual(data.steps[2].tools.at(-1), { toolId:'directives.draft.v1', department:'directives',
    title:'拟定交办草稿', status:'done' });
  for (const secret of [draft.id, f.seller.id, result.conversationId, result.requestId])
    assert.equal(JSON.stringify(data).includes(secret), false);
});

test('飞书渠道即使可拟稿也不追踪，禁止自由数字，允许程序生成确认提示', async () => {
  const actor = { channel:'feishu_dm', readOnlyChannel:false, reverify:() => actor };
  for (const draft of [false,true]) {
    const name = draft ? 'directives_draft_v1' : 'sales_roster_v1';
    let rounds = 0;
    const chat = createBrainOrchestrator({
      turnProgress:{ begin:() => assert.fail('飞书不应登记进度') },
      brainStore:{ claim:() => ({ history:[] }), complete:(_actor, _lease, _message, result) => result, fail() {} },
      brainTools:{ listModelTools:() => [{ function:{ name } }], invokeTool(_actor, _name, _args, turn) {
        if (draft) turn.drafts.push({ title:'秘密草稿' });
        return draft ? { status:'unavailable' } : { status:'ok', toolId:'sales.roster.v1', data:{ total:1 } };
      } },
      budget:{ run:(_actor, _round, generate) => generate() },
      generate({ messages }) {
        assert.match(messages[0].content, /不复述数字/);
        return ++rounds === 1 ? { tool_calls:[call(name)] } : { content:'共 9876543 项' };
      },
    });
    const result = await chat(actor, input, new Request(origin));
    assert.doesNotMatch(result.answer, /9876543/);
    assert.match(result.answer, draft ? /确认下发/ : /本轮已核实/);
  }
});

test('进度读取后撤权被返回前复核拦截，中止即时清除，模型失败只标记失败', async t => {
  const f = company(t, () => { throw Error('隐藏推理'); });
  const deps = harness(f);
  const roles = f.office.employeeRoles[f.boss.id];
  const api = createBossBusinessApi({ ...deps, turnProgress:{ read() {
    delete roles.boss;
    return { state:'running' };
  } } }, f.env);
  await request(api, f.cookie, path, 403);
  roles.boss = 'boss';
  const pause = gate();
  const controller = new AbortController();
  const active = createBossBusinessApi({ ...deps, generate:async () => {
    await pause.wait();
    return { message:{ content:'隐藏推理' } };
  } }, f.env);
  const pending = request(active, f.cookie, '/chat', 403, { method:'POST', body:input, signal:controller.signal });
  await pause.entered;
  await request(active, f.cookie, path);
  controller.abort();
  await request(active, f.cookie, path, 404);
  pause.release();
  await pending;
  await f.chat({ ...input, idempotencyKey:'second-key' }, 503);
  const failed = await f.get(path);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.steps[1].status, 'failed');
  assert.deepEqual(failed.steps.slice(2).map(s => s.status), ['pending','pending']);
});

test('内存条目逐字段绑定、同人冲突与跨人复用、容量、超时回收及旧回调隔离', () => {
  let at = 1;
  const tracker = createBrainTurnProgress({ now:() => at, maxActiveMs:100, terminalTtlMs:10000 });
  const actor = { tenantKey:'tenant', personId:'P-boss', salesEpoch:1, authVersion:'auth', contextId:'login',
    businessDate:'2026-12-29', switchHash:'on' };
  const old = tracker.begin(actor, input);
  old.stage('planning', 1);
  for (const key of Object.keys(actor)) assert.equal(tracker.read({ ...actor, [key]:'changed' }, clientRequestId), null);
  assert.equal(tracker.begin({ ...actor, contextId:'login2' }, { ...input, conversationId:'new' }), null);
  const other = { ...actor, personId:'P-other' };
  tracker.begin(other, input);
  assert.equal(tracker.read(other, clientRequestId).stage, 'verifying_scope');
  assert.equal(tracker.read(actor, clientRequestId).stage, 'planning');
  for (let i = 0; i < 254; i++) assert.ok(tracker.begin(actor, { clientRequestId:'another_' + i }));
  assert.equal(tracker.begin(actor, { clientRequestId:'overflow' }), null);
  at += 100;
  assert.equal(tracker.read(actor, clientRequestId), null);
  const active = tracker.begin(actor, input);
  old.finish('failed');
  old.purge();
  assert.equal(tracker.read(actor, clientRequestId).state, 'running');
  active.finish('completed');
  at += 4999;
  assert.equal(tracker.read(actor, clientRequestId).state, 'completed');
  at++;
  assert.equal(tracker.read(actor, clientRequestId), null);
});

test('实际销售与办公网关共享进度，Cookie 和上下文双透传，拒绝 GET 正文和错误方法', async t => {
  const pause = gate();
  const f = await setup(t, { team:true, overrides:{ DEEPSEEK_API_KEY:'offline' }, fetchImpl:async () => {
    await pause.wait();
    return Response.json({ choices:[{ message:{ content:'请说明指标' }, finish_reason:'stop' }] });
  } });
  const office = await openOffice(f);
  const host = new URL(origin).host;
  const meta = await check(send(f.teamUrl, root + '/meta', f.cookie, { headers:{ host } }), 200);
  const headers = { [context]:meta.contextId };
  const pending = check(send(f.teamUrl, root + '/chat', f.cookie, {
    method:'POST', headers:{ host, origin, ...json, ...headers }, body:JSON.stringify(input),
  }), 200);
  await Promise.race([pause.entered, pending.then(() => assert.fail('提前结束'))]);
  try {
    for (const base of [f.teamUrl,office.url]) {
      const poll = opts => send(base, root + path, f.cookie, { ...opts, headers:{ host, ...headers, ...opts?.headers } });
      assert.equal((await check(poll(), 200)).stage, 'planning');
      await check(poll({ headers:{ [context]:'0'.repeat(64) } }), 403, 'FORBIDDEN_SCOPE');
      await check(poll({ body:'{}' }), 400, 'INVALID_ARGUMENT');
      await check(poll({ method:'POST', headers:{ origin, ...json }, body:'{}' }), 405, 'METHOD_NOT_ALLOWED');
      await check(send(base, root + path, null, { headers:{ host, ...headers } }), 401);
    }
    assert.deepEqual(Object.fromEntries(office.forwarded[0].headers), { cookie:f.cookie, ...headers, ...serviceHeaders });
    assert.equal(office.harnessCalls(), 0);
  } finally {
    pause.release();
    await pending;
  }
});
