import test from 'node:test';
import { deliveryMatrix } from './fixtures/feishu-delivery-classification.mjs';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fixture } from './fixtures/b1-mobile.mjs';
import { botEvent, fakeClock } from './fixtures/feishu-bot-offline.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { createFeishuBot } from '../sales-inbox/core/feishu-bot.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { lastCompletedDate } from '../sales-inbox/platform/sales-cohort.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { resolveBossScope } from '../sales-inbox/modules/read-tools/scope.mjs';
import { createBrainToolRegistry } from '../sales-inbox/modules/brain/tool-registry.mjs';
import { resolveBossChannel, resolveFeishuBossDmActor } from '../sales-inbox/modules/brain/channel-auth.mjs';
import { feishuBossBrainEntryEnabled, feishuBossBrainEnabled, brainSwitchHash } from '../sales-inbox/modules/brain/policy.mjs';
import { createBrainStore } from '../sales-inbox/modules/brain/store.mjs';
import { createBrainBudget } from '../sales-inbox/modules/brain/budget.mjs';
import { createBrainOrchestrator } from '../sales-inbox/modules/brain/orchestrator.mjs';
import { createFeishuBossDmQueue } from '../sales-inbox/modules/brain/feishu-dm-queue.mjs';
import { ensureBrainSchema } from '../sales-inbox/modules/brain/schema.mjs';

const profile = { timezone:'Asia/Shanghai', daily:{ cutoff:'22:00' } };
const identity = { tenantKey:'tenant', appId:'app', openId:'ou_boss' };
const say = content => ({ role:'assistant', content });
const ask = (name = 'sales_roster_v1') => ({ role:'assistant', tool_calls:[
  { id:'q', type:'function', function:{ name, arguments:'{}' } },
] });
const timeout = () => { throw new DOMException('timeout','TimeoutError'); };
const table = 'feishu_boss_dm_tasks';

function setup(t) {
  const env = { DSH_FEISHU_BOSS_BRAIN:'1', DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_BRAIN:'1' };
  const f = fixture(t,{ env });
  const { accounts, office, boss, storage, now } = f;
  const db = storage.open();
  office.employeeRoles[boss.id].sales = 'admin';
  env.DSH_BOSS_DIRECTIVES_EMPLOYEES = env.DSH_FEISHU_BOSS_BRAIN_EMPLOYEES = env.DSH_BOSS_BRAIN_EMPLOYEES = boss.id;
  const state = { enabled:true, sandbox:false, version:1, generate:({ messages }) =>
    messages.at(-1).role === 'tool' ? say('已核对名录。') : ask() };
  const cfg = { mode:'callback', appId:'app', tenant:'tenant', allowDm:true, appSecret:'mock-secret',
    enabledAt:now()-1000, botOpenId:'ou_bot', chatIds:['oc_alerts'], verificationToken:'fake', encryptKey:'fake', aiMode:'rules' };
  const deps = { accounts, storage, now, sourceEnv:env, logger:{}, companyIdentity:() => ({ tenantKey:'tenant' }),
    explicitBoss:id => office.employeeRoles[id]?.boss === 'boss', configuredCorps:() => [f.corp], readProfile:() => profile,
    businessDate:(at = now()) => lastCompletedDate(at,profile), historyScope:() => state.version,
    enabled:() => state.enabled, sandbox:{ settings:() => ({ enabled:state.sandbox }) }, readBotConfig:() => cfg,
    pauseAi:() => false, hasModel:() => true, ai:{ admit:() => 1, settle() {} } };
  const actor = extra => resolveFeishuBossDmActor({ ...deps,...identity,...extra });
  const tools = createBrainToolRegistry({ ...deps, customerAccess:createCustomerAccess(deps) });
  const posts = [], prompts = [], transactions = [];
  const api = createFeishuApi({ ...cfg, now, async fetchImpl(url,options) {
    transactions.push(db.isTransaction);
    if (url.endsWith('/internal')) {
      state.token?.();
      return Response.json({ code:0, tenant_access_token:'test', expire:60 });
    }
    const body = JSON.parse(options.body);
    posts.push({ path:new URL(url).pathname, method:options.method, body, card:JSON.parse(body.content) });
    return state.post?.() ?? Response.json({ code:0,data:{ message_id:'om_reply' } });
  } });
  const feishu = { application:() => api, tenantKey:() => cfg.tenant, appId:() => cfg.appId };
  function restart(extra) {
    const brainStore = createBrainStore(deps), budget = createBrainBudget(deps);
    const orchestrator = createBrainOrchestrator({ brainStore, budget, brainTools:tools, async generate(input) {
      transactions.push(db.isTransaction);
      prompts.push(structuredClone(input.messages));
      return { message:await state.generate(input) };
    } });
    return { brainStore,budget,orchestrator,...createFeishuBossDmQueue({ ...deps,brainStore,orchestrator,feishu,...extra }) };
  }
  let sequence = 0;
  function event(text = '销售名录', options = {}) {
    const n = ++sequence;
    const payload = botEvent(now(),text,{ type:'p2p', app:'app', eventId:'evt_'+n, msg:'om_'+n,...options });
    return { cfg,header:payload.header,...payload.event,text,createdAt:now(),payload };
  }
  const row = () => db.prepare(`SELECT * FROM ${table} ORDER BY rowid DESC LIMIT 1`).get();
  const count = name => db.prepare(`SELECT count(*) n FROM ${name}`).get().n;
  const usage = () => storage.doc('boss-brain-daily-usage').get(JSON.stringify(['tenant',boss.id]))?.used;
  const web = () => {
    const cookie = accounts.loginCompanyFeishu({ ...identity, name:'boss', userId:'boss' },{ tenantKey:'tenant' })
      .headers.get('set-cookie').split(';')[0];
    return resolveBossChannel('web_boss',{ deps:{ ...deps,teamAppId:() => 'app' }, env,
      request:new Request('https://offline.invalid/meta',{ headers:{cookie} }) });
  };
  return { ...f, ...restart(),restart,api,cfg,db,env,state,deps,actor,web,event,tools,posts,prompts,transactions,row,count,usage };
}

test('2A 私聊独立名单默认关闭，缺项及非法名单整体拒绝，两项开关都改变指纹', () => {
  const env = { DSH_FEISHU_BOSS_BRAIN_EMPLOYEES:'P-a' };
  const off = brainSwitchHash(env);
  assert.equal(feishuBossBrainEntryEnabled(env),false);
  env.DSH_FEISHU_BOSS_BRAIN = '1';
  assert.notEqual(brainSwitchHash(env),off);
  const on = brainSwitchHash(env);
  assert.equal(feishuBossBrainEnabled(env,'P-a'),true);
  for (const list of [undefined,'',' ','*','P-a,','P-a,bad','P-a,,P-b']) {
    env.DSH_FEISHU_BOSS_BRAIN_EMPLOYEES = list;
    assert.notEqual(brainSwitchHash(env),on);
    assert.equal(feishuBossBrainEntryEnabled(env),false);
    assert.equal(feishuBossBrainEnabled(env,'P-a'),false);
  }
});

test('只读私聊与交办均要求反向映射存在且精确相符', t => {
  const f = setup(t);
  for (const channel of ['feishu_dm_readonly','feishu_directive']) {
    f.env.DSH_FEISHU_BOSS_DIRECTIVES = channel === 'feishu_directive' ? '1' : '0';
    const resolve = accounts => resolveBossChannel(channel,{ ...f.deps,...identity,accounts });
    assert.ok(resolve(f.accounts));
    for (const feishuOpenIdFor of [undefined,() => null,() => 'ou_other']) {
      const directory = Object.create(f.accounts.directory,{ feishuOpenIdFor:{ value:feishuOpenIdFor } });
      assert.equal(resolve({ ...f.accounts,directory }),null);
    }
  }
});

test('2A 精确三元组、独立授权、同步和异步复验，预留渠道拒绝', async t => {
  const f = setup(t);
  delete f.env.DSH_BOSS_BRAIN;
  const actor = resolveBossChannel('feishu_dm_readonly',{ ...f.deps,...identity });
  assert.ok(Object.isFrozen(actor) && Object.isFrozen(actor.boardActor));
  assert.deepEqual([actor.channel,actor.sessionKind,actor.readOnlyChannel],['feishu_dm','feishu_dm',true]);
  assert.equal(actor.reverify({snapshot:true}),actor);
  assert.equal(await actor.reverify(),actor);
  assert.equal(resolveBossChannel('feishu_directive',{ ...f.deps,...identity }),null);
  for (const patch of [{ appId:'other' },{ tenantKey:'other' },{ openId:'ou_other', userId:'boss' },
    { explicitBoss:() => 1 },{ accounts:{ ...f.accounts, boardRolesFor:() => ['admin'] } },
    { accounts:{ ...f.accounts, officeRolesFor:() => ({}) } }]) assert.equal(f.actor(patch),null);
  for (const patch of ['placeholder=1','sales_removed=1','roster_dismissed=1',"status='disabled'",
    'sales_epoch=-1','sales_epoch=1.5',"company_departure_source='feishu'"]) {
    f.db.exec('SAVEPOINT revoke');
    f.db.prepare('UPDATE people SET '+patch+' WHERE id=?').run(f.boss.id);
    assert.equal(f.actor(),null);
    f.db.exec('ROLLBACK TO revoke; RELEASE revoke');
  }
  f.state.version++;
  assert.throws(() => actor.reverify({snapshot:true}),{status:403});
  await assert.rejects(actor.reverify(),{status:403});
});

test('2A 入队同步 ACK，群聊、非老板、跨应用 union_id、关闭回落；推理不阻塞普通 drain', async t => {
  const f = setup(t), clock = fakeClock(f.now()), replies = [];
  const bot = createFeishuBot({ storage:f.storage,accounts:f.accounts,now:f.now,clock,readConfig:() => f.cfg,
    editable:() => true,isSandbox:() => false,load:() => [],onBossDm:f.handleIncoming,
    ai:{ wrapModel:() => assert.fail },
    replyMessage:async id => { replies.push(id); return 'om_ordinary'; } });
  t.after(() => bot.stop());
  bot.start();
  const dm = f.event();
  for (const mutate of [p => p.schema='1.0',p => p.header.tenant_key='x',p => p.header.app_id='other',
    p => p.event.message.create_time=String(f.now()-310000),p => p.event.message.content='{}',
    p => p.event.message.message_type='image',p => p.event.sender.sender_type='app']) {
    const p = structuredClone(dm.payload);
    mutate(p);
    assert.equal(bot.ingest(p,'callback'),false);
  }
  assert.equal(bot.ingest(dm.payload,'callback'),true);
  assert.equal(bot.ingest(dm.payload,'callback'),true);
  assert.equal(f.count(table),1);
  assert.equal(f.count('feishu_bot_events'),0);
  assert.equal(f.prompts.length,0);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  f.state.generate = () => { started.resolve(); return release.promise; };
  const work = f.tick();
  await started.promise;
  const ordinary = [f.event('/帮助',{type:'group'}),f.event('/帮助',{openId:'ou_seller'})];
  f.directory.login({ ...identity,userId:'boss',unionId:'on_exact',name:'boss' });
  const cross = f.event('/帮助',{ openId:'ou_different' });
  cross.sender.sender_id.union_id = 'on_exact';
  for (const e of [...ordinary,cross]) assert.equal(bot.ingest(e.payload,'callback'),true);
  await clock.advance(1000);
  assert.equal(replies.length,3);
  release.resolve(say('没有数据'));
  await work;
  f.env.DSH_FEISHU_BOSS_BRAIN = '0';
  const previous = f.event('/帮助');
  assert.equal(bot.ingest(previous.payload,'callback'),true);
  bot.ingest(dm.payload,'callback');
  f.env.DSH_FEISHU_BOSS_BRAIN = '1';
  bot.ingest(previous.payload,'callback');
  assert.equal(f.count('feishu_bot_events'),4);
  assert.equal(f.count(table),1);
});

test('2A/2B 飞书名录和客户检索带姓名指纹，枚举与执行拒绝草稿和复制凭证', async t => {
  const f = setup(t), actor = f.actor();
  const scope = boss => resolveBossScope({ boss, deps:f.deps, at:new Date(f.now()) });
  const before = scope(actor);
  assert.equal(before.actor.sessionKind,'feishu_dm');
  assert.equal(before.nameOf(f.seller.id),'seller');
  assert.throws(() => scope({ ...actor,sessionKind:'sales_pc' }),{status:403});
  f.db.prepare("UPDATE people SET name='小王' WHERE id=?").run(f.seller.id);
  assert.notEqual(before.scopeVersion,scope(actor).scopeVersion);
  assert.ok(f.tools.listTools(actor).every(tool => tool.kind === 'read'));
  assert.ok(f.tools.listTools(await f.web()).some(tool => tool.id === 'directives.draft.v1'));
  for (const name of ['directives.draft.v1','directives_draft_v1'])
    await assert.rejects(f.tools.invokeTool(actor,name,{}),{status:403});
  await assert.rejects(f.tools.invokeTool({ ...actor },'sales_roster_v1',{}),{status:403});
  const roster = await f.tools.invokeTool(actor,'sales_roster_v1',{query:'小王'});
  assert.equal(roster.data.members[0].name,'小王');
  f.customer(weComCustomerId(f.corp,'one'),f.seller,{ name:'客户甲',wecom:{corpId:f.corp,memberId:'seller',externalId:'one'} });
  const search = await f.tools.invokeTool(actor,'sales_customers_search_v1',{ query:'客户甲' });
  assert.equal(search.data.items[0].ownerName,'小王');
  assert.equal(f.count('customer_view_audit'),0);
});

test('2A Card 2.0 独立回复、同消息去重，模型、取令牌、发送均在事务外', async t => {
  const f = setup(t), e = f.event();
  assert.equal(f.handleIncoming(e),true);
  await Promise.all([f.tick(),f.restart().tick()]);
  assert.equal(f.row().status,'sent');
  assert.equal(f.row().reply_message_id,'om_reply');
  assert.equal(f.row().question_text,null);
  assert.equal(f.row().card_json,null);
  assert.equal(f.transactions.length,4);
  assert.ok(f.transactions.every(value => value === false));
  const [{ path,method,body,card }] = f.posts;
  assert.deepEqual([path,method,body.msg_type,body.reply_in_thread,body.uuid,card.schema],
    ['/open-apis/im/v1/messages/om_1/reply','POST','interactive',false,f.row().reply_uuid,'2.0']);
  assert.match(body.content,/匹配在职销售/);
  assert.ok(!body.content.includes(f.boss.id));
  assert.equal(f.handleIncoming(e),true);
  await f.tick();
  assert.equal(f.posts.length,1);
  assert.equal(f.usage(),1);
});

test('2B 跨渠道同键、同一授权版本仍隔离，会话限同应用、同 chat、同日，追问仅带最近六条', async t => {
  const f = setup(t), web = await f.web(), dm = f.actor();
  const { brainStore:store, budget } = f;
  const webTurn = store.claim(web,{ message:'网页私有',idempotencyKey:'feishu-dm:app:om_1' },budget.checkBudget);
  store.complete(web,webTurn,'网页私有',{ answer:'网页回复' });
  for (let n = 0; n < 5; n++) {
    f.handleIncoming(f.event('追问'+n));
    await f.tick();
    assert.equal(f.row().status,'sent');
  }
  const old = f.row().conversation_id;
  assert.equal(f.count('brain_conversations'),2);
  assert.deepEqual(f.prompts.at(-2).map(m => m.content).slice(1),[
    '追问1','已核对名录。','追问2','已核对名录。','追问3','已核对名录。','追问4',
  ]);
  assert.deepEqual(store.list(web).map(c => c.id),[webTurn.conversationId]);
  assert.deepEqual(store.list(dm).map(c => c.id),[old]);
  assert.equal(store.findChannelConversation(dm,'oc_alerts'),old);
  assert.equal(store.findChannelConversation(dm,'oc_another'),null);
  assert.throws(() => store.detail({ ...dm,appId:'other' },old),{status:404});
  assert.throws(() => store.detail({ ...web,authVersion:dm.authVersion },old),{status:404});
  assert.throws(() => store.remove(web,old),{status:404});
  assert.throws(() => store.detail(dm,webTurn.conversationId),{status:404});
  assert.throws(() => store.claim(dm,{ conversationId:old,chatId:'oc_other',message:'X',idempotencyKey:'other' },
    budget.checkBudget),{status:404});
  f.advance(Date.parse('2026-12-10T14:00:00Z')-f.now());
  await assert.rejects(dm.reverify(),{status:403});
  assert.equal(store.findChannelConversation(f.actor(),'oc_alerts'),null);
  assert.deepEqual(store.list(f.actor()),[]);
  f.handleIncoming(f.event('新业务日'));
  await f.tick();
  assert.notEqual(f.row().conversation_id,old);
  assert.equal(f.prompts.at(-2).length,2);
  assert.equal(f.usage(),1);
  const previous = f.row().conversation_id;
  f.state.version++;
  f.handleIncoming(f.event('授权变化'));
  await f.tick();
  assert.notEqual(f.row().conversation_id,previous);
  assert.equal(f.prompts.at(-2).length,2);
});

test('2B 共用单并发与 120 次预算，跨进程回收第 120 次推理租约仍只记一次', async t => {
  const f = setup(t), web = await f.web(), dm = f.actor();
  const { brainStore:store,budget } = f;
  const webInput = { message:'网页',idempotencyKey:'web-claim' };
  const lock = store.claim(web,webInput,budget.checkBudget);
  const input = { message:'推理中断',chatId:'oc_alerts',idempotencyKey:'feishu-dm:app:om_2' };
  assert.throws(() => store.claim(dm,input,budget.checkBudget),{code:'BOSS_BRAIN_BUSY'});
  f.handleIncoming(f.event());
  await f.tick();
  assert.match(f.posts[0].body.content,/处理中/);
  assert.equal(f.prompts.length,0);
  const charge = (actor,requestId) => budget.run(actor,0,async () => ({ message:say('核准') }),
    new AbortController().signal,{ requestId });
  f.storage.doc('boss-brain-daily-usage').set(JSON.stringify(['tenant',f.boss.id]),{day:f.deps.businessDate(),used:118});
  await charge(web,lock.requestId);
  store.complete(web,lock,webInput.message,{answer:'核准'});
  assert.equal(f.usage(),119);
  f.handleIncoming(f.event(input.message));
  f.db.prepare(`UPDATE ${table} SET status='running',lease_token='dead',lease_until=?,attempts=1 WHERE status='pending'`)
    .run(f.now()+60000);
  const lease = store.claim(dm,input,budget.checkBudget);
  assert.throws(() => store.claim(web,{...webInput,idempotencyKey:'web-next'},budget.checkBudget),{code:'BOSS_BRAIN_BUSY'});
  await charge(dm,lease.requestId);
  assert.equal(f.usage(),120);
  f.advance(60000);
  const restarted = f.restart();
  await restarted.tick();
  assert.equal(f.row().status,'sent');
  assert.equal(f.row().request_id,lease.requestId);
  assert.equal(f.row().attempts,2);
  assert.match(f.posts.at(-1).body.content,/匹配在职销售/);
  assert.equal(f.usage(),120);
  assert.equal(f.count('brain_budget_charges'),2);
  assert.throws(() => store.claim(web,{...webInput,idempotencyKey:'web-next'},budget.checkBudget),{code:'BOSS_BRAIN_RATE_LIMITED'});
  f.handleIncoming(f.event('再查'));
  await f.tick();
  assert.match(f.posts.at(-1).body.content,/已达上限/);
  assert.equal(f.prompts.length,2);
});

test('2B 已落库未发卡时重启，复用请求、结果与会话，不重复生成', async t => {
  const f = setup(t), e = f.event('名录');
  f.handleIncoming(e);
  const result = await f.orchestrator(f.actor(),{ message:e.text,chatId:e.message.chat_id,
    idempotencyKey:'feishu-dm:app:om_1' },{ signal:new AbortController().signal });
  f.db.exec(`UPDATE ${table} SET status='running',lease_token='dead',lease_until=0`);
  await f.restart().tick();
  assert.equal(f.row().request_id,result.requestId);
  assert.equal(f.row().conversation_id,result.conversationId);
  assert.equal(f.row().status,'sent');
  assert.equal(f.count('brain_turns'),2);
  assert.equal(f.prompts.length,2);
  assert.equal(f.usage(),1);
});

test('2B 超时有真数才降级，空轮、伪造数字和非法草稿均不可用', async t => {
  const f = setup(t);
  f.state.generate = ({ messages }) => messages.at(-1).role === 'tool' ? timeout() : ask();
  const roster = await f.tools.invokeTool(f.actor(),'sales_roster_v1',{});
  f.handleIncoming(f.event());
  await f.tick();
  assert.match(f.posts[0].body.content,/AI 总结暂时不可用/);
  assert.ok(f.posts[0].body.content.includes('匹配在职销售 '+roster.data.total));
  for (const generate of [timeout,() => say('今日成交 777'),() => ask('directives_draft_v1')]) {
    f.state.generate = generate;
    f.handleIncoming(f.event());
    await f.tick();
    assert.match(f.posts.at(-1).body.content,/暂时无法回答/);
    assert.doesNotMatch(f.posts.at(-1).body.content,/777|已生成|已下发|匹配在职销售/);
  }
  assert.equal(f.count('directives'),0);
  assert.equal(f.count('brain_turns'),2);
  f.state.generate = ({ messages }) => messages.at(-1).role === 'tool' ? say('今日成交 777') : ask();
  f.handleIncoming(f.event());
  await f.tick();
  assert.doesNotMatch(f.posts.at(-1).body.content,/777/);
  assert.match(f.posts.at(-1).body.content,/匹配在职销售/);
});

test('2B 令牌期间撤权、换绑、切日、离职、沙箱及关闭私聊均不发卡', async t => {
  const f = setup(t);
  for (const change of [
    () => { f.state.enabled = false; },
    () => { f.state.sandbox = true; },
    () => { f.env.DSH_FEISHU_BOSS_BRAIN = '0'; },
    () => { f.cfg.allowDm = false; },
    () => { delete f.office.employeeRoles[f.boss.id].boss; },
    () => f.db.prepare("UPDATE people_feishu SET open_id='ou_replaced' WHERE person_id=?").run(f.boss.id),
    () => f.db.prepare('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?').run(f.boss.id),
    () => f.db.prepare("UPDATE people SET status='disabled' WHERE id=?").run(f.boss.id),
    () => f.advance(2000),
  ]) {
    f.advance(Date.parse('2026-12-10T13:59:59Z')-f.now());
    f.state.token = change;
    const e = f.event();
    assert.equal(f.handleIncoming(e),true);
    await f.tick();
    assert.ok(['blocked','unknown'].includes(f.row().status));
    assert.equal(f.row().card_json,null);
    assert.equal(f.row().question_text,null);
    assert.equal(f.posts.length,0);
    f.state.sandbox = false;
    f.state.enabled = f.cfg.allowDm = true;
    f.env.DSH_FEISHU_BOSS_BRAIN = '1';
    f.office.employeeRoles[f.boss.id].boss = 'boss';
    f.db.prepare("UPDATE people_feishu SET open_id='ou_boss' WHERE person_id=?").run(f.boss.id);
    f.db.prepare("UPDATE people SET status='active' WHERE id=?").run(f.boss.id);
  }
  assert.equal(f.transactions.length,27);
});

test('统一外发矩阵 · 老板私聊回复', async t => {
  const f = setup(t);
  for (const { label,post,expected } of deliveryMatrix) {
    f.state.post = post;
    const before = f.posts.length;
    f.handleIncoming(f.event());
    await f.tick();
    f.advance(180000);
    await f.restart().tick();
    assert.equal(f.row().status,expected,label);
    const child = f.db.prepare('SELECT * FROM feishu_boss_dm_deliveries WHERE message_id=?').get(f.row().message_id);
    if (expected === 'blocked') assert.deepEqual([child.last_error,f.row().last_error],
      ['PERMISSION_DENIED','PERMISSION_DENIED'],label);
    assert.deepEqual([child.kind,child.send_uuid,child.status,child.reply_message_id,child.lease_token,child.card_json],
      ['summary',f.row().reply_uuid,expected,f.row().reply_message_id,null,null],label);
    assert.equal(f.posts.length,before+1,label);
  }
});

test('2B 回复租约到期、迟到回执、无效回执及超时转 unknown，禁止重发', async t => {
  const f = setup(t);
  for (const [post,status] of [
    [() => { f.advance(60000); },'unknown'],
    [() => Response.json({ code:0,data:{ message_id:'invalid' } }),'unknown'],
    [timeout,'unknown'],
    [() => Response.json({ code:99991663 },{ status:401 }),'failed'],
    [() => Response.json({ code:99991400 },{ status:429 }),'failed'],
  ]) {
    f.state.post = post;
    const before = f.posts.length;
    f.handleIncoming(f.event());
    await f.tick();
    await f.restart().tick();
    await f.tick();
    assert.equal(f.row().status,status);
    assert.equal(f.row().reply_message_id,null);
    assert.equal(f.posts.length,before+1);
  }
  f.state.token = () => f.advance(60000);
  f.handleIncoming(f.event());
  await f.tick();
  await f.restart().tick();
  assert.equal(f.row().status,'unknown');
  assert.equal(f.posts.length,5);
});

test('2B 拒绝事务内启动、停止调度、过期与失权的排队请求，发前失租不覆盖新租约', async t => {
  const f = setup(t);
  assert.equal(f.handleIncoming(f.event('群聊',{type:'group'})),false);
  f.handleIncoming(f.event());
  await f.tick(() => true);
  await f.write(() => { void f.tick(); });
  assert.equal(f.row().status,'pending');
  f.advance(300001);
  await f.tick();
  assert.equal(f.row().status,'blocked');
  f.handleIncoming(f.event());
  f.state.version++;
  await f.tick();
  assert.equal(f.row().status,'blocked');
  assert.equal(f.prompts.length,0);
  f.handleIncoming(f.event());
  f.state.token = () => f.db.exec("UPDATE feishu_boss_dm_tasks SET lease_token='replacement' WHERE status='replying'");
  await f.tick();
  assert.equal(f.posts.length,0);
  assert.equal(f.row().lease_token,'replacement');
  assert.equal(f.row().status,'replying');
  f.advance(60000);
  await f.tick();
  assert.equal(f.row().status,'unknown');
  assert.equal(f.posts.length,0);
});

test('2B 旧库显式升级并可重复执行，旧网页数据保留，停用、撤岗、换任期、换租户及删人同步清理', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE people(id PRIMARY KEY,status,sales_removed,roster_dismissed,placeholder,sales_epoch,feishu_tenant);
    INSERT INTO people VALUES('P-a','active',0,0,0,1,'t');
    CREATE TABLE brain_conversations(id PRIMARY KEY,tenant_key,person_id,sales_epoch,auth_version,title,created_at,updated_at,expires_at);
    INSERT INTO brain_conversations VALUES('c','t','P-a',1,'v','旧会话',1,2,3);
    CREATE TABLE brain_requests(id PRIMARY KEY,tenant_key,person_id,conversation_id,request_key,input_hash,status,
      lease_token,lease_until,response_json,created_at,updated_at);
    INSERT INTO brain_requests VALUES('r','t','P-a','c','k','h','succeeded',NULL,NULL,NULL,1,2);
    CREATE UNIQUE INDEX brain_requests_idem ON brain_requests(tenant_key,person_id,request_key);
    CREATE TRIGGER brain_offboard AFTER UPDATE ON people BEGIN DELETE FROM brain_conversations WHERE person_id=OLD.id; END;
    CREATE TRIGGER brain_person_delete AFTER DELETE ON people BEGIN DELETE FROM brain_requests WHERE person_id=OLD.id; END;`);
  ensureBrainSchema(db);
  db.exec('ALTER TABLE people ADD COLUMN company_departure_source TEXT');
  ensureBrainSchema(db);
  const version = () => db.prepare('PRAGMA schema_version').get().schema_version;
  const upgraded = version();
  ensureBrainSchema(db);
  assert.equal(version(),upgraded);
  for (const name of ['brain_requests','brain_conversations']) {
    const row = db.prepare('SELECT * FROM '+name).get();
    assert.equal(row.channel,'web');
    assert.equal(row.channel_app_id,'');
  }
  db.exec(`INSERT INTO feishu_boss_dm_tasks(tenant_key,app_id,message_id,event_id,chat_id,open_id,person_id,sales_epoch,
      question_text,status,reply_uuid,card_json,next_attempt_at,created_at,expires_at,updated_at)
    VALUES('t','a','om_a','e','oc_c','ou_a','P-a',1,'敏感问题','running','u','{}',0,0,1,0)`);
  const insert = db.prepare(`INSERT INTO feishu_boss_dm_deliveries
    (tenant_key,app_id,message_id,seq,kind,send_uuid,card_json,created_at,expires_at,action_token_hash,
      status,reply_message_id,lease_token,lease_until,updated_at)
    VALUES('t','a','om_a',?,'draft',?,'{}',0,100,'hash',?,?,?,?,0)`);
  insert.run(0,'first','sent','om_ok',null,null);
  insert.run(1,'second','sending',null,'lease',90);
  insert.run(2,'third','pending',null,null,null);
  db.exec(`INSERT INTO feishu_boss_draft_cards(tenant_key,app_id,open_message_id,directive_id,chat_id,issuer_person_id,
    issuer_epoch,issuer_open_id,expected_version,action_token_hash,patch_status,patch_lease_token,patch_lease_until,
    expires_at,created_at,updated_at)
    VALUES('t','a','om_a','d','oc_c','P-a',1,'ou_a',1,'hash','patching','lease',1,1,0,0)`);
  for (const patch of ["company_departure_source='feishu'","status='disabled'",'sales_removed=1','placeholder=1','roster_dismissed=1',
    'sales_epoch=2',"feishu_tenant='new'",null]) {
    db.exec('SAVEPOINT revoke');
    db.exec(patch ? 'UPDATE people SET '+patch : 'DELETE FROM people');
    const row = db.prepare('SELECT * FROM '+table).get();
    assert.equal(row.status,'blocked');
    assert.equal(row.question_text,null);
    assert.equal(row.card_json,null);
    const deliveries = db.prepare('SELECT * FROM feishu_boss_dm_deliveries ORDER BY seq').all();
    assert.deepEqual(deliveries.map(r => r.status),['sent','unknown','blocked']);
    assert.equal(deliveries[0].reply_message_id,'om_ok');
    for (const r of deliveries)
      assert.deepEqual([r.card_json,r.action_token_hash,r.lease_token,r.lease_until],[null,null,null,null]);
    const card = db.prepare('SELECT * FROM feishu_boss_draft_cards').get();
    assert.deepEqual([card.card_status,card.patch_status,card.patch_lease_token,card.patch_lease_until],
      ['blocked','revoked',null,null]);
    assert.equal(db.prepare('SELECT count(*) n FROM brain_requests').get().n,0);
    assert.equal(db.prepare('SELECT count(*) n FROM brain_conversations').get().n,0);
    db.exec('ROLLBACK TO revoke; RELEASE revoke');
  }
});
