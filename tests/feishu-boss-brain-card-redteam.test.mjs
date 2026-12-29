import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fixture } from './fixtures/b1-mobile.mjs';
import { botEvent, signedEventRequest } from './fixtures/feishu-bot-offline.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { createFeishuCardCallback } from '../sales-inbox/feishu-card-callback.mjs';
import { createFeishuCardEvents } from '../sales-inbox/store/feishu-card-events.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { createDirectiveBus } from '../sales-inbox/modules/directives/bus.mjs';
import { createSalesAdapter } from '../sales-inbox/modules/directives/adapters/sales.mjs';
import { createDirectiveFeishuCards } from '../sales-inbox/modules/directives/notifications/feishu-card.mjs';
import { resolveBossChannel } from '../sales-inbox/modules/brain/channel-auth.mjs';
import { resolveBossBrainActor } from '../sales-inbox/modules/brain/auth.mjs';
import { brainSwitchHash, feishuBossDirectivesEnabled, feishuBossDirectivesEntryEnabled } from '../sales-inbox/modules/brain/policy.mjs';
import { createBrainStore } from '../sales-inbox/modules/brain/store.mjs';
import { createBrainBudget } from '../sales-inbox/modules/brain/budget.mjs';
import { createBrainToolRegistry } from '../sales-inbox/modules/brain/tool-registry.mjs';
import { createBrainOrchestrator } from '../sales-inbox/modules/brain/orchestrator.mjs';
import { createFeishuBossDmQueue } from '../sales-inbox/modules/brain/feishu-dm-queue.mjs';
import { buildBossDraftPreviewCard, createFeishuBossDraftCards } from '../sales-inbox/modules/brain/feishu-draft-cards.mjs';
import { ensureBrainSchema } from '../sales-inbox/modules/brain/schema.mjs';

const identity = { tenantKey:'tenant', appId:'app', openId:'ou_boss' };
const origin = 'https://sales.example.com';
const confirm = 'boss-directive-confirm', cancel = 'boss-directive-cancel';
const callbackConfig = { enabled:true, encryptKey:'offline', verificationToken:'token' };
const values = card => card.body.elements.flatMap(e => e.behaviors ?? []).map(b => b.value).filter(Boolean);
const table = 'feishu_boss_draft_cards';

function setup(t) {
  const f = fixture(t);
  const { now, storage, accounts, office, boss, seller } = f;
  const db = storage.open();
  office.employeeRoles[boss.id].sales = 'admin';
  const env = { DSH_FEISHU_BOSS_BRAIN:'1', DSH_FEISHU_BOSS_BRAIN_EMPLOYEES:boss.id,
    DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_DIRECTIVES_EMPLOYEES:boss.id, DSH_FEISHU_BOSS_DIRECTIVES:'1' };
  const cfg = { mode:'ws', tenant:'tenant', appId:'app', allowDm:true, enabledAt:now()-1, botOpenId:'ou_bot' };
  const network = [], hooks = {}, locks = [];
  const api = createFeishuApi({ appId:'app',appSecret:'offline',now,async fetchImpl(url,options) {
    assert.equal(db.isTransaction,false);
    network.push({ path:new URL(url).pathname,method:options.method,body:JSON.parse(options.body) });
    if (url.endsWith('/internal')) {
      hooks.token?.();
      return Response.json({ code:0,tenant_access_token:'mock',expire:60 });
    }
    if (options.method === 'PATCH') hooks.patch?.();
    if (url.endsWith('/reply') && hooks.reply) return hooks.reply();
    return Response.json({ code:0,data:{ message_id:'om_reply_'+network.length } });
  } });
  const feishu = { application:() => api, configured:() => true, appId:() => 'app', tenantKey:() => 'tenant' };
  const deps = { accounts,storage,sourceEnv:env,now,companyIdentity:() => ({ tenantKey:'tenant' }),
    explicitBoss:id => office.employeeRoles[id]?.boss === 'boss',businessDate:() => '2026-12-10',
    configuredCorps:() => [f.corp],readProfile:() => ({ timezone:'Asia/Shanghai',daily:{cutoff:'22:00'} }),
    feishu,readBotConfig:() => cfg,enabled:() => true,sandbox:{settings:() => ({ enabled:false })},
    publicOrigin:() => origin,logger:{},directory:accounts.directory,hasModel:() => true,pauseAi:() => false,
    ai:{ admit:() => 1, settle() {} } };
  deps.customerAccess = createCustomerAccess(deps);
  const channel = (name='feishu_directive',extra) => resolveBossChannel(name,{ ...deps,...identity,...extra });
  const dm = () => channel('feishu_dm_readonly');
  const web = () => {
    const cookie = accounts.loginCompanyFeishu({ ...identity,name:'boss',userId:'boss' },{ tenantKey:'tenant' })
      .headers.get('set-cookie').split(';')[0];
    return resolveBossBrainActor({ request:new Request(origin,{headers:{ cookie }}),
      deps:{ ...deps,teamAppId:() => 'app' },env,requireSwitch:'directives' });
  };
  const sales = { actor:{tenantId:'tenant',realActorId:seller.id,assertCurrent() {}},
    session:{salesEpoch:accounts.directory.get(seller.id).sales_epoch} };
  const notifications = createDirectiveFeishuCards({ ...deps,validateDelivery:(db,row) => bus.validateDelivery(db,row) });
  const bus = createDirectiveBus({ ...deps,notifications });
  bus.registerDepartmentAdapter(createSalesAdapter(deps));
  const cards = createFeishuBossDraftCards({ ...deps,directiveBus:bus });
  const transaction = storage.transaction;
  storage.transaction = (work,options) => {
    locks.push({ nested:db.isTransaction,timeout:options?.busyTimeoutMs });
    return transaction(work,options);
  };
  const callback = (onBossDirectiveCard=cards.handleCardAction) => createFeishuCardCallback({
    ...deps,readConfig:() => ({ notify:{cardCallback:callbackConfig} }),appId:feishu.appId,
    processEvent:createFeishuCardEvents(storage,{}),onBossDirectiveCard });
  const handle = callback();
  const brainStore = createBrainStore(deps), tools = createBrainToolRegistry(deps);
  const script = [];
  const orchestrator = createBrainOrchestrator({ brainStore,brainTools:tools,budget:createBrainBudget(deps),
    directiveBus:bus,generate:async () => {
      assert.equal(db.isTransaction,false);
      return { message:script.shift() };
    } });
  const queue = createFeishuBossDmQueue({ ...deps,brainStore,directiveBus:bus,draftCards:cards,
    async orchestrator(...args) {
      const result = await orchestrator(...args);
      hooks.beforePlan?.(result);
      return result;
    } });
  const one = (sql,...args) => db.prepare(sql).get(...args);
  const count = name => one('SELECT count(*) n FROM '+name).n;
  const row = () => one('SELECT * FROM '+table+' ORDER BY rowid DESC LIMIT 1');
  const posts = () => network.filter(r => r.path.endsWith('/reply'));
  const patches = () => network.filter(r => r.method === 'PATCH');
  const draft = { assigneePersonId:seller.id, title:'核实资料',instruction:'请核对内部记录',actionType:'internal_check' };
  let seq = 0;
  async function ask({ customer, total=1, query=false, blocked=false, expected=blocked ? 'blocked' : 'sent' } = {}) {
    const call = (name,args = {}) => ({ id:'call-'+ ++seq,type:'function',function:{ name,arguments:JSON.stringify(args) } });
    const calls = [call('sales_roster_v1')];
    if (customer) calls.push(call('sales_customers_search_v1',{query:'客户甲'}));
    if (query) calls.push(call('directives_status_v1'));
    const drafts = Array.from({ length:total },(_,i) => call('directives_draft_v1',{ ...draft,title:draft.title+i,
      ...(customer && { contextKind:'sales.customer',contextId:customer }) }));
    script.push({ role:'assistant',tool_calls:calls },{ role:'assistant',tool_calls:drafts },{ role:'assistant',content:'已下发' });
    const text = '核对交办数量，再安排销售核对资料';
    const payload = botEvent(now(),text,{ type:'p2p',app:'app',msg:'om_'+seq,eventId:'event_'+seq });
    assert.equal(queue.handleIncoming({ cfg,header:payload.header,...payload.event,text,createdAt:now() }),true);
    const start = posts().length;
    await queue.tick();
    const task = one('SELECT * FROM feishu_boss_dm_tasks ORDER BY rowid DESC LIMIT 1');
    assert.equal(task.status,expected,task.last_error);
    const replies = posts().slice(start).map(p => JSON.parse(p.body.content));
    if (expected === 'sent') assert.equal(replies.length,total+Number(query),JSON.stringify(replies));
    return replies;
  }
  function event(card, action=confirm) {
    const value = values(card).find(v => v.action === action);
    assert.ok(value);
    const binding = one('SELECT * FROM '+table+' WHERE directive_id=?',value.directiveId);
    assert.ok(binding);
    return { schema:'2.0', header:{ event_id:'click_'+ ++seq,app_id:'app',tenant_key:'tenant',event_type:'card.action.trigger' },
      event:{ operator:{ tenant_key:'tenant', open_id:'ou_boss' }, action:{ value:{...value} },
        context:{ open_message_id:binding.open_message_id,open_chat_id:binding.chat_id } } };
  }
  return { ...f,db,env,api,network,hooks,locks,channel,dm,web,sales,notifications,bus,cards,callback,handle,brainStore,tools,queue,
    one,count,row,posts,patches,draft,ask,event,click:handle.handleWs };
}

function http(data, at, { encrypted=true, signature } = {}) {
  const { encryptKey } = callbackConfig;
  const iv = randomBytes(16);
  const cipher = createCipheriv('aes-256-cbc',createHash('sha256').update(encryptKey).digest(),iv);
  const encrypt = Buffer.concat([iv,cipher.update(JSON.stringify(data)),cipher.final()]).toString('base64');
  return signedEventRequest(Buffer.from(JSON.stringify(encrypted ? {encrypt} : data)),{ at,encryptKey,signature });
}

function phoneDraft(f) {
  const customer = weComCustomerId(f.corp,'one');
  f.customer(customer,f.seller,{ name:'客户甲',wecom:{corpId:f.corp,memberId:'seller',externalId:'one'} });
  Object.assign(f.draft,{ actionType:'customer_followup',channel:'phone',priority:'high',
    title:'核实需求',instruction:'请确认客户意向',dueAt:Date.parse('2026-12-11T04:00:00Z') });
  return customer;
}

test('电话高优先级卡完整展示才允许确认，截断、脱敏、未知字段与购买事项仅网页确认', async t => {
  const f = setup(t), customer = phoneDraft(f);
  const [ordinary] = await f.ask({customer});
  const text = ordinary.body.elements[0].text.content;
  for (const field of ['核实需求','执行人','客户跟进','联系渠道　电话','优先级　高','客户甲','北京时间','12:00:00','请确认客户意向'])
    assert.ok(text.includes(field),field);
  assert.equal(f.row().web_only,0);
  assert.equal(f.click(f.event(ordinary)).toast.type,'success');
  for (const instruction of ['核'.repeat(400)+'未经同意不得联系','核对13800000000','核对ou_hidden']) {
    f.draft.instruction = instruction;
    const [preview] = await f.ask({customer});
    const body = JSON.stringify(preview);
    assert.match(body,/联系渠道　电话/);
    assert.match(body,/优先级　高/);
    assert.match(body,/前往网页端确认/);
    assert.doesNotMatch(body,/确认下发|未经同意|13800000000|ou_hidden/);
    assert.equal(preview.header.template,'orange');
    assert.deepEqual(values(preview).map(v => v.action),[cancel]);
    const row = f.row();
    assert.deepEqual([row.web_only,row.full_dnd,Object.keys(JSON.parse(row.action_token_hash))],[1,0,[cancel]]);
    const forged = f.event(preview,cancel);
    forged.event.action.value.action = confirm;
    assert.throws(() => f.click(forged),{status:409,code:'DIRECTIVE_INVALID_STATE'});
    assert.equal(f.row().card_status,'pending');
    assert.equal(f.one('SELECT status FROM directives WHERE id=?',row.directive_id).status,'draft');
    assert.equal(f.click(f.event(preview,cancel)).toast.type,'info');
  }
  const base = { ...f.draft,assigneeName:'销售甲',instruction:'核'.repeat(400),id:'d',version:1 };
  assert.deepEqual(values(buildBossDraftPreviewCard(base)).map(v => v.action),[confirm,cancel]);
  for (const patch of [{title:'查'.repeat(121)},{title:'核对13800000000'},{priority:'other'},
    {channel:'other'},{actionType:'other'},{purchaseItemId:'item-1'}]) {
    const card = buildBossDraftPreviewCard({...base,...patch});
    assert.deepEqual(values(card).map(v => v.action),[cancel]);
    if (patch.purchaseItemId) assert.match(JSON.stringify(card),/关联购买事项　item-1/);
  }
});

test('已掩码、上游清理及与当前姓名不符的身份只能网页确认，发卡后脱敏亦拒签，取消仍可用', async t => {
  const base = { id:'d',version:1,title:'核实',instruction:'核对资料',actionType:'internal_check',
    priority:'normal',assigneeName:'销售甲',contextId:'c',contextLabel:'客户甲' };
  for (const field of ['assigneeName','contextLabel']) for (const value of ['***','甲***','王*','张＊','＊＊＊','已脱敏','未核实','待核实','未知客户']) {
    const card = buildBossDraftPreviewCard({...base,[field]:value});
    assert.equal(card.header.template,'orange');
    assert.deepEqual(values(card).map(v=>v.action),[cancel]);
    assert.match(JSON.stringify(card),/姓名已脱敏/);
  }
  assert.equal(buildBossDraftPreviewCard(base,{identityRedacted:true}).header.template,'orange');
  const f = setup(t), customer = phoneDraft(f);
  const sellerName = f.accounts.directory.get(f.seller.id).name;
  for (const mutate of [
    () => f.db.exec("UPDATE directives SET context_label='甲***'"),
    () => f.db.exec("UPDATE directives SET context_label='王*'"),
    () => f.db.exec("UPDATE directives SET context_label='未核实'"),
    () => f.db.exec("UPDATE directives SET context_label='客户乙'"),
    () => f.db.exec("UPDATE customers SET body=json_set(body,'$.displayName','客户甲13800000000')"),
    () => f.db.exec("UPDATE customers SET body=json_set(body,'$.displayName','王*')"),
    () => f.db.exec("UPDATE customers SET body=json_set(body,'$.displayName','未核实')"),
    () => f.db.prepare("UPDATE people SET name=? WHERE id=?").run('甲13800000000',f.seller.id),
    () => f.db.prepare("UPDATE people SET name=? WHERE id=?").run('王*',f.seller.id),
    () => f.db.prepare("UPDATE people SET name=? WHERE id=?").run('未核实',f.seller.id),
  ]) {
    f.hooks.beforePlan = mutate;
    const [card] = await f.ask({customer});
    const row = f.row();
    assert.equal(f.bus.inspectDraftForBoss(f.dm(),row.directive_id).identityRedacted,true);
    assert.equal(card.header.template,'orange');
    assert.doesNotMatch(JSON.stringify(card),/确认下发|13800000000/);
    assert.deepEqual([row.web_only,Object.keys(JSON.parse(row.action_token_hash))],[1,[cancel]]);
    const forged = f.event(card,cancel);
    forged.event.action.value.action = confirm;
    assert.throws(()=>f.click(forged),{code:'DIRECTIVE_INVALID_STATE'});
    assert.equal(f.click(f.event(card,cancel)).toast.type,'info');
    f.db.exec("UPDATE customers SET body=json_remove(body,'$.displayName')");
    f.db.prepare("UPDATE people SET name=? WHERE id=?").run(sellerName,f.seller.id);
  }
  f.hooks.beforePlan = undefined;
  for (const postSendMutate of [
    () => f.db.prepare("UPDATE people SET name=? WHERE id=?").run('王*',f.seller.id),
    () => f.db.prepare("UPDATE people SET name=? WHERE id=?").run('未核实',f.seller.id),
    () => f.db.exec("UPDATE customers SET body=json_set(body,'$.displayName','王*')"),
    () => f.db.exec("UPDATE customers SET body=json_set(body,'$.displayName','未核实')"),
  ]) {
    const [card] = await f.ask({customer});
    const row = f.row();
    assert.equal(row.web_only,0);
    assert.deepEqual(values(card).map(v=>v.action),[confirm,cancel]);
    postSendMutate();
    assert.throws(() => f.click(f.event(card,confirm)),{code:'DIRECTIVE_INVALID_STATE'});
    assert.equal(f.one('SELECT status FROM directives WHERE id=?',row.directive_id).status,'draft');
    assert.equal(f.click(f.event(card,cancel)).toast.type,'info');
    f.db.exec("UPDATE customers SET body=json_remove(body,'$.displayName')");
    f.db.prepare("UPDATE people SET name=? WHERE id=?").run(sellerName,f.seller.id);
  }
});

test('构卡前实时复核勿扰、仅文字与主责，合法但限制变化也转网页，草稿原快照不变', async t => {
  const f = setup(t), customer = phoneDraft(f);
  for (const [channel,sql,fullDnd] of [
    ['phone',"json_set(body,'$.contactRestricted',1)",1],
    ['phone',"json_set(body,'$.contactRestriction','不要打电话')",0],
    ['wechat',"json_set(body,'$.contactRestriction','不要打电话')",0],
  ]) {
    f.draft.channel = channel;
    f.hooks.beforePlan = () => f.db.exec('UPDATE customers SET body='+sql);
    const [preview] = await f.ask({customer});
    assert.deepEqual(values(preview).map(v => v.action),[cancel]);
    assert.deepEqual([f.row().web_only,f.row().full_dnd],[1,fullDnd]);
    const before = f.one('SELECT total_changes() n').n;
    const check = f.bus.inspectDraftForBoss(f.dm(),f.row().directive_id);
    assert.equal(f.one('SELECT total_changes() n').n,before);
    assert.equal(check.valid,channel === 'wechat');
    assert.equal(check.restrictionChanged,true);
    assert.deepEqual(check.directive.restrictionSnapshot.blockedChannels,[]);
    const forged = f.event(preview,cancel);
    forged.event.action.value.action = confirm;
    assert.throws(() => f.click(forged),{code:fullDnd ? 'DIRECTIVE_DND_ACK_REQUIRED' : 'DIRECTIVE_INVALID_STATE'});
    f.db.exec("UPDATE customers SET body=json_remove(body,'$.contactRestricted','$.contactRestriction')");
  }
  f.hooks.beforePlan = () => f.db.exec("UPDATE customers SET owner_id='other'");
  await f.ask({customer,blocked:true});
  assert.equal(f.posts().length,3);
});

test('获取飞书令牌时客户改为勿扰或拒绝电话，HTTP 写入前阻断过时确认卡', async t => {
  const f = setup(t), customer = phoneDraft(f);
  for (const sql of ["json_set(body,'$.contactRestricted',1)","json_set(body,'$.contactRestriction','不要打电话')"]) {
    f.hooks.token = () => f.db.exec('UPDATE customers SET body='+sql);
    await f.ask({customer,blocked:true});
    const row = f.one('SELECT * FROM feishu_boss_dm_deliveries ORDER BY rowid DESC LIMIT 1');
    assert.deepEqual([row.status,row.web_only],['blocked',0]);
    f.db.exec("UPDATE customers SET body=json_remove(body,'$.contactRestricted','$.contactRestriction')");
  }
  assert.equal(f.posts().length,0);
  assert.equal(f.count(table),0);
});


test('两张草稿加汇总先全部登记意图，第二张 503 独立未知，第一张仍可确认且不重发', async t => {
  const f = setup(t);
  const rows = () => f.db.prepare('SELECT * FROM feishu_boss_dm_deliveries ORDER BY seq').all();
  const snapshots = [];
  f.hooks.reply = () => {
    snapshots.push(rows());
    return snapshots.length === 1 ? Response.json({code:0,data:{message_id:'om_first'}})
      : Response.json({code:503},{status:503});
  };
  const [first] = await f.ask({total:2,query:true,expected:'unknown'});
  const [initial,next] = snapshots;
  assert.deepEqual(initial.map(r => [r.kind,r.status]),[['draft','sending'],['draft','pending'],['summary','pending']]);
  assert.equal(new Set(initial.map(r => r.send_uuid)).size,3);
  assert.ok(initial.every(r => r.card_json && !r.card_json.includes('actionToken')));
  assert.ok(initial.slice(0,2).every(r => JSON.parse(r.action_token_hash)[confirm].length === 64));
  assert.equal(initial[0].lease_until,f.now()+60000);
  assert.notEqual(initial[0].lease_token,next[1].lease_token);
  assert.deepEqual(next.map(r => r.status),['sent','sending','pending']);
  assert.deepEqual(rows().map(r => r.status),['sent','unknown','blocked']);
  assert.equal(f.one('SELECT reply_message_id FROM feishu_boss_dm_tasks').reply_message_id,'om_first');
  assert.equal(f.row().open_message_id,'om_first');
  assert.equal(f.count(table),1);
  assert.equal(f.click(f.event(first)).toast.type,'success');
  f.advance(61000);
  await f.queue.tick();
  assert.equal(f.posts().length,2);
});

test('第二张发送租约过期不影响已登记首卡，网页确认卡仅能以取消令牌补登', async t => {
  const f = setup(t);
  f.draft.instruction = '查'.repeat(401);
  f.hooks.reply = () => {
    if (f.posts().length === 2) f.advance(60000);
    return Response.json({code:0,data:{message_id:'om_receipt_'+f.posts().length}});
  };
  const [first,second] = await f.ask({total:2,expected:'replying'});
  await f.queue.tick();
  const rows = () => f.db.prepare('SELECT * FROM feishu_boss_dm_deliveries ORDER BY seq').all();
  assert.deepEqual(rows().map(r => r.status),['sent','unknown']);
  const parent = f.one('SELECT * FROM feishu_boss_dm_tasks');
  assert.deepEqual([parent.status,parent.reply_message_id],['unknown','om_receipt_1']);
  const cmd = { ...values(second)[0],tenantKey:'tenant',appId:'app',operatorOpenId:'ou_boss',
    chatId:parent.chat_id,openMessageId:'om_receipt_2' };
  assert.equal(cmd.action,cancel);
  assert.throws(() => f.write(() => f.cards.handleCardAction({...cmd,action:confirm})),{code:'DIRECTIVE_INVALID_STATE'});
  assert.throws(() => f.write(() => f.cards.handleCardAction({...cmd,openMessageId:'om_receipt_1'})),{code:'FORBIDDEN_SCOPE'});
  assert.equal(rows()[1].status,'unknown');
  assert.equal(f.write(() => f.cards.handleCardAction(cmd)).toast.type,'info');
  assert.deepEqual(rows().map(r => r.status),['sent','sent']);
  assert.equal(f.one('SELECT status FROM feishu_boss_dm_tasks').status,'sent');
  assert.equal(f.click(f.event(first,cancel)).toast.type,'info');
  assert.equal(f.posts().length,2);
});


test('远端收件后本地租约失效，只有同会话真实令牌可原子补登，伪造、跨卡与重放失败', async t => {
  const f = setup(t);
  const child = () => f.one('SELECT * FROM feishu_boss_dm_deliveries WHERE seq=0');
  f.hooks.reply = () => {
    f.advance(60000);
    return Response.json({code:0,data:{message_id:'om_lost'}});
  };
  const [card] = await f.ask({total:2,query:true,expected:'replying'});
  assert.equal(child().status,'sending');
  assert.equal(f.count(table),0);
  await f.queue.tick();
  assert.deepEqual(f.db.prepare('SELECT status FROM feishu_boss_dm_deliveries ORDER BY seq').all().map(r => r.status),
    ['unknown','blocked','blocked']);
  const parent = f.one('SELECT * FROM feishu_boss_dm_tasks');
  assert.equal(parent.status,'unknown');
  assert.equal(child().reply_message_id,null);
  const cmd = { ...values(card)[0],tenantKey:'tenant',appId:'app',operatorOpenId:'ou_boss',
    chatId:parent.chat_id,openMessageId:'om_lost' };
  const click = patch => f.write(() => f.cards.handleCardAction({...cmd,...patch}));
  for (const patch of [{chatId:'oc_wrong'},{chatId:undefined},{operatorOpenId:'ou_other'},{action:cancel},
    {actionToken:randomBytes(32).toString('base64url')},{expectedVersion:2},{expiresAt:cmd.expiresAt+1}]) {
    assert.throws(() => click(patch),{code:'FORBIDDEN_SCOPE'});
    assert.equal(child().status,'unknown');
    assert.equal(f.count(table),0);
  }
  f.db.exec("CREATE TRIGGER rollback_card BEFORE UPDATE OF card_status ON feishu_boss_draft_cards BEGIN SELECT RAISE(ABORT,'rollback'); END");
  assert.throws(() => click(),/rollback/);
  assert.equal(child().status,'unknown');
  assert.equal(f.count(table),0);
  assert.equal(f.count('directive_feishu_cards'),0);
  f.db.exec('DROP TRIGGER rollback_card');
  assert.equal(click().toast.type,'success');
  assert.deepEqual([child().status,child().reply_message_id,f.row().card_status],['sent','om_lost','confirmed']);
  assert.equal(f.one('SELECT reply_message_id FROM feishu_boss_dm_tasks').reply_message_id,'om_lost');
  assert.throws(() => click(),{code:'DIRECTIVE_INVALID_STATE'});
  assert.throws(() => click({openMessageId:'om_other'}),{code:'FORBIDDEN_SCOPE'});
  assert.equal(f.count('directive_feishu_cards'),1);
  assert.equal(f.posts().length,1);
});

test('PATCH 临时停机、开关与沙箱暂停不消耗重试，恢复后补齐，权限撤销不再领取', async t => {
  const f = setup(t), [card,other] = await f.ask({total:2});
  f.click(f.event(card,cancel));
  const row = () => f.one('SELECT * FROM feishu_boss_draft_cards WHERE directive_id=?',values(card)[0].directiveId);
  const paused = () => assert.deepEqual([row().patch_status,row().last_error,row().patch_attempts,row().patch_lease_token],
    ['paused','DELIVERY_PAUSED',0,null]);
  await f.cards.tick(() => true);
  paused();
  f.env.DSH_SALES_SANDBOX = '1';
  await f.cards.tick();
  paused();
  delete f.env.DSH_SALES_SANDBOX;
  f.hooks.token = () => { f.env.DSH_FEISHU_BOSS_DIRECTIVES = '0'; };
  await f.cards.tick();
  paused();
  assert.equal(f.patches().length,0);
  delete f.hooks.token;
  f.env.DSH_FEISHU_BOSS_DIRECTIVES = '1';
  await f.cards.tick();
  assert.equal(row().patch_status,'synced');
  assert.match(f.patches()[0].body.content,/已取消草稿/);
  f.click(f.event(other,cancel));
  delete f.office.employeeRoles[f.boss.id].boss;
  await f.cards.tick();
  assert.deepEqual([f.row().patch_status,f.row().last_error],['revoked','AUTH_REVOKED']);
  f.office.employeeRoles[f.boss.id].boss = 'boss';
  f.advance(90000);
  await f.cards.tick();
  assert.equal(f.patches().length,1);
});


test('默认关闭与双名单交集，DM 枚举/执行、回调凭证和实时撤权相互隔离', async t => {
  const f = setup(t);
  const [preview] = await f.ask();
  const event = f.event(preview);
  const actor = f.channel(), dm = f.dm(), hash = brainSwitchHash(f.env);
  assert.ok(Object.isFrozen(actor) && Object.isFrozen(actor.boardActor));
  assert.deepEqual([actor.channel,actor.sessionKind],['feishu_directive','feishu_dm']);
  assert.equal(actor.reverify({snapshot:true}),actor);
  assert.equal(await actor.reverify(),actor);
  assert.throws(() => f.tools.listTools(actor),{ status:403 });
  for (const caller of [actor,dm]) for (const action of ['confirmDraft','cancelByBoss'])
    assert.throws(() => f.bus[action](caller,f.row().directive_id,{expectedVersion:1,idempotencyKey:'wrong-channel'}),{ status:403 });
  assert.ok(f.tools.listTools(dm).some(tool => tool.kind === 'draft'));
  assert.equal(dm.readOnlyChannel,false);
  assert.equal(f.channel(undefined,{ accounts:{ ...f.accounts,directory:{ ...f.directory,feishuOpenIdFor:() => 'ou_wrong' } } }),null);
  for (const key of ['DSH_FEISHU_BOSS_DIRECTIVES','DSH_FEISHU_BOSS_BRAIN','DSH_BOSS_DIRECTIVES',
    'DSH_FEISHU_BOSS_BRAIN_EMPLOYEES','DSH_BOSS_DIRECTIVES_EMPLOYEES']) {
    const saved = f.env[key];
    delete f.env[key];
    assert.equal(feishuBossDirectivesEntryEnabled(f.env),false);
    assert.equal(feishuBossDirectivesEnabled(f.env,f.boss.id),false);
    assert.equal(f.channel(),null);
    assert.notEqual(brainSwitchHash(f.env),hash);
    assert.throws(() => actor.reverify({snapshot:true}),{ status:403 });
    await assert.rejects(actor.reverify(),{ status:403 });
    assert.throws(() => f.click(event),{ status:403 });
    if (key === 'DSH_FEISHU_BOSS_DIRECTIVES') {
      const read = f.dm();
      assert.equal(read.directivesDraftAllowed,false);
      assert.equal(read.readOnlyChannel,true);
      assert.notEqual(read.authVersion,dm.authVersion);
      assert.ok(f.tools.listTools(read).every(tool => tool.kind === 'read'));
      for (const grant of [read,dm]) await assert.rejects(f.tools.invokeTool(grant,'directives_draft_v1',{}),{ status:403 });
    }
    f.env[key] = saved;
  }
  assert.throws(() => f.callback(null).handleWs(event),{ status:403 });
  assert.equal(f.count('feishu_card_events'),0);
});

test('实际 SQLite 写锁竞争 800ms 快速失败，外层限时和嵌套事务复用，回调零网络', async t => {
  const f = setup(t);
  const [card] = await f.ask(), event = f.event(card);
  const before = f.network.length;
  const second = new DatabaseSync(f.storage.filename);
  f.locks.length = 0;
  const timeout = () => f.one('PRAGMA busy_timeout').timeout;
  const original = timeout();
  try {
    second.exec('BEGIN IMMEDIATE');
    const start = performance.now();
    assert.match(f.click(event).toast.content,/繁忙/);
    const elapsed = performance.now()-start;
    t.diagnostic('SQLite busy '+Math.round(elapsed)+' ms');
    assert.ok(elapsed < 2500);
    assert.deepEqual(f.locks,[{ nested:false,timeout:800 }]);
    assert.equal(timeout(),original);
    assert.equal(f.count('feishu_card_events'),0);
  } finally { second.close(); }
  f.locks.length = 0;
  assert.equal(f.click(event).toast.type,'success');
  assert.deepEqual(f.locks.filter(l => !l.nested),[{ nested:false,timeout:800 }]);
  assert.ok(f.locks.some(l => l.nested));
  assert.equal(f.network.length,before);
  assert.equal(f.count('directive_feishu_cards'),1);
});

test('HTTP 签名、时间窗、AES 和 token 缺一不可，WS 可缺 token 但拒绝错值，异步回调回滚', async t => {
  const f = setup(t), [first,second] = await f.ask({total:2});
  const ws = f.event(first,cancel), data = f.event(second,cancel);
  await assert.rejects(f.handle(http(data,f.now())),{status:403});
  data.header.token = 'token';
  for (const req of [http(data,f.now(),{ encrypted:false }),http(data,f.now(),{signature:'bad'}),
    http(data,f.now()-301000),http(data,f.now(),{signature:''})]) await assert.rejects(f.handle(req),{ status:403 });
  ws.header.token = 'wrong';
  assert.throws(() => f.click(ws),{status:403});
  delete ws.header.token;
  assert.throws(() => f.callback(async () => {}).handleWs(ws),TypeError);
  assert.throws(() => f.callback(cmd => Promise.resolve(f.cards.handleCardAction(cmd))).handleWs(ws),TypeError);
  assert.equal(f.count('feishu_card_events'),0);
  assert.equal(f.click(ws).toast.type,'info');
  assert.equal((await (await f.handle(http(data,f.now()))).json()).toast.type,'info');
  for (const row of f.db.prepare('SELECT * FROM directives').all())
    assert.deepEqual([row.status,row.cancel_reason,row.confirmed_at,row.card_version],['cancelled','boss_cancelled',null,0]);
  assert.equal(f.count('directive_feishu_cards'),0);
  await f.cards.tick();
  assert.match(f.patches()[0].body.content,/已取消草稿/);
});

test('十项绑定、跨卡、代点、令牌及过期攻击均零写入', async t => {
  const f = setup(t);
  const other = f.employee('bossB','boss');
  f.office.employeeRoles[other.id] = { boss:'boss',sales:'admin' };
  for (const key of ['DSH_FEISHU_BOSS_BRAIN_EMPLOYEES','DSH_BOSS_DIRECTIVES_EMPLOYEES']) f.env[key] += ','+other.id;
  assert.ok(f.channel(undefined,{openId:'ou_bossB'}));
  const [first,second] = await f.ask({ total:2 });
  const base = f.event(first), otherEvent = f.event(second);
  const before = f.network.length;
  const writes = () => f.one('SELECT total_changes() n').n;
  function reject(data) {
    const n = writes();
    assert.throws(() => f.click(data),err => [400,403,409].includes(err.status));
    assert.equal(writes(),n);
  }
  for (const change of [
    d => d.header.tenant_key=d.event.operator.tenant_key='other',
    d => d.header.app_id='wrong',d => d.header.event_id='',d => d.event.operator.open_id='ou_seller',
    d => d.event.operator.open_id='ou_bossB',d => d.event.context.open_message_id=otherEvent.event.context.open_message_id,
    d => d.event.context.open_chat_id='oc_other',d => d.event.context.open_message_id='invalid',
  ]) {
    const data = structuredClone(base);
    change(data);
    reject(data);
  }
  for (const patch of [{ directiveId:values(second)[0].directiveId },{ directiveId:'DIR-bad' },{ expectedVersion:2 },
    { expectedVersion:0 },{ action:cancel },{ action:'invalid' },{ actionToken:'wrong' },{ actionToken:' ' },
    { expiresAt:f.now()+1 },{ expiresAt:Number.MAX_SAFE_INTEGER+1 }]) {
    const data = structuredClone(base);
    Object.assign(data.event.action.value,patch);
    reject(data);
  }
  f.write(db => {
    for (const sql of ["issuer_person_id='wrong'",'issuer_epoch=issuer_epoch+1',"issuer_open_id='ou_wrong'"]) {
      db.exec('SAVEPOINT change_binding; UPDATE '+table+' SET '+sql);
      reject(base);
      db.exec('ROLLBACK TO change_binding; RELEASE change_binding');
    }
    db.exec('SAVEPOINT epoch');
    db.prepare('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?').run(f.boss.id);
    reject(base);
    db.exec('ROLLBACK TO epoch; RELEASE epoch');
  });
  f.advance(30*60_000);
  reject(base);
  assert.equal(f.count('feishu_card_events'),0);
  assert.equal(f.count('directive_feishu_cards'),0);
  assert.equal(f.network.length,before);
  await f.cards.tick();
  assert.match(f.patches()[0].body.content,/失效/);
});

test('网页已下发、接单、完成、取消和编辑后原卡片两种操作均拒绝，不能误撤', async t => {
  const f = setup(t), web = await f.web();
  const [card,other] = await f.ask({total:2});
  const [id,id2] = [card,other].map(c => values(c)[0].directiveId);
  const change = expectedVersion => ({ expectedVersion,idempotencyKey:'test-'+expectedVersion });
  function reject(card,state,code='DIRECTIVE_INVALID_STATE') {
    const row = () => f.one('SELECT * FROM directives WHERE id=?',values(card)[0].directiveId);
    const before = row();
    assert.equal(before.status,state);
    for (const action of [cancel,confirm]) assert.throws(() => f.click(f.event(card,action)),{status:409,code});
    assert.deepEqual(row(),before);
  }
  f.bus.confirmDraft(web,id,change(1));
  reject(card,'dispatched');
  f.bus.acceptBySales(f.sales,id,change(2));
  reject(card,'accepted');
  f.bus.completeBySales(f.sales,id,{ ...change(3),receiptText:'内部核查已完成' });
  reject(card,'completed');
  f.bus.editDraft(web,id2,{ ...change(1),title:'重新核查资料' });
  reject(other,'draft','DIRECTIVE_VERSION_CONFLICT');
  f.bus.cancelByBoss(web,id2,change(2));
  reject(other,'cancelled');
  assert.equal(f.count('feishu_card_events'),0);
  assert.equal(f.count('directive_feishu_cards'),1);
});

test('全面勿扰 DM 仅可取消或转可信网页，伪造确认、传入网页确认参数和临时新增勿扰均被拦截', async t => {
  const f = setup(t);
  const customer = weComCustomerId(f.corp,'one');
  f.customer(customer,f.seller,{ name:'客户甲13800000000',contactRestricted:1,
    wecom:{corpId:f.corp,memberId:'seller',externalId:'one'} });
  const [preview] = await f.ask({customer});
  assert.equal(preview.config.enable_forward,false);
  assert.deepEqual(values(preview).map(v => v.action),[cancel]);
  assert.match(JSON.stringify(preview),/全面勿扰/);
  assert.doesNotMatch(JSON.stringify(preview),/13800000000|boss-directive-confirm/);
  assert.equal(preview.body.elements[2].behaviors[0].default_url,origin+'/boss-board');
  const forged = f.event(preview,cancel);
  forged.event.action.value.action = confirm;
  const denial = {status:409,code:'DIRECTIVE_DND_ACK_REQUIRED'};
  assert.throws(() => f.click(forged),denial);
  assert.throws(() => f.bus.confirmDraftFromCard(f.channel(),f.row().directive_id,
    { expectedVersion:1,idempotencyKey:'bypass',ackContactRestricted:true }),denial);
  assert.equal(f.click(f.event(preview,cancel)).toast.type,'info');
  // 普通卡需要完整的客户姓名，单独验证发卡后才新增的勿扰。
  f.db.exec("UPDATE customers SET body=json_set(body,'$.contactRestricted',0,'$.name','客户甲')");
  const [ordinary] = await f.ask({customer});
  f.db.exec("UPDATE customers SET body=json_set(body,'$.contactRestricted',1)");
  assert.throws(() => f.click(f.event(ordinary)),denial);
  f.db.exec("UPDATE customers SET owner_id='new'");
  assert.throws(() => f.click(f.event(ordinary)),{code:'DIRECTIVE_CONTEXT_INVALID'});
  assert.equal(f.count('directive_feishu_cards'),0);
});

test('确认前执行人撤岗、换任期、本人被撤销显式老板均拒绝，后续草稿逐条发前复验', async t => {
  const f = setup(t), [card] = await f.ask();
  const event = f.event(card);
  delete f.office.employeeRoles[f.boss.id].boss;
  assert.throws(() => f.click(event),{status:403});
  f.office.employeeRoles[f.boss.id].boss = 'boss';
  for (const sql of ['sales_removed=1','sales_epoch=sales_epoch+1']) {
    f.write(db => {
      db.exec('SAVEPOINT revoke');
      db.prepare('UPDATE people SET '+sql+' WHERE id=?').run(f.seller.id);
      assert.throws(() => f.click(event),{status:409,code:'DIRECTIVE_ASSIGNEE_INVALID'});
      db.exec('ROLLBACK TO revoke; RELEASE revoke');
    });
  }
  assert.equal(f.count('directive_feishu_cards'),0);
  assert.equal(f.count('feishu_card_events'),0);
  let tokens = 0;
  f.hooks.token = () => { if (++tokens === 2) f.env.DSH_FEISHU_BOSS_DIRECTIVES = '0'; };
  await f.ask({total:2,blocked:true});
  assert.equal(f.count(table),2);
  assert.equal(f.posts().length,2);
});

test('卡面脱敏、400 字截断，内网与含凭证地址不可跳转，PATCH 校验消息和卡片', async t => {
  const f = setup(t);
  const directive = { id:'DIR-'+'f'.repeat(24),version:1,restrictionSnapshot:{fullDnd:true},assigneeName:'小张13800000000',
    contextLabel:'客户13800000000',contextId:'secret',instruction:'查'.repeat(405),title:'<at id=all>核实' };
  for (const publicOrigin of ['https://127.0.0.1','http://example.com','https://user@site.com','https://host.local']) {
    const card = buildBossDraftPreviewCard(directive,{publicOrigin});
    assert.doesNotMatch(JSON.stringify(card),/open_url|13800000000|secret|<at|查{401}/);
    assert.match(JSON.stringify(card),/查{400}/);
  }
  await assert.rejects(f.api.patchCardMessage('om_../',{card:{schema:'2.0'}}),{status:400});
  await assert.rejects(f.api.patchCardMessage('om_123',{card:{schema:'1.0'}}),{status:400});
  assert.equal(f.network.length,0);
});

test('真实编排问数与两份草稿逐卡登记，确认事务回滚、幂等、独立 PATCH 退避恢复、送达接单与完成', async t => {
  const f = setup(t);
  const [preview,second,summary] = await f.ask({total:2,query:true});
  assert.match(JSON.stringify(summary),/交办总数/);
  assert.equal(f.count(table),2);
  assert.equal(new Set(f.posts().map(p => p.body.uuid)).size,3);
  assert.equal(f.count('directive_feishu_cards'),0);
  const event = f.event(preview), { directiveId:id, actionToken } = event.event.action.value;
  const binding = () => f.one('SELECT * FROM '+table+' WHERE directive_id=?',id);
  const job = binding();
  assert.equal(job.expires_at-job.created_at,30*60_000);
  assert.ok(!job.action_token_hash.includes(actionToken));
  assert.notEqual(job.open_message_id,f.event(second).event.context.open_message_id);
  f.db.exec("CREATE TRIGGER rollback_event BEFORE INSERT ON feishu_card_events BEGIN SELECT RAISE(ABORT,'boom'); END");
  assert.throws(() => f.click(event),/boom/);
  assert.equal(f.count('directive_feishu_cards'),0);
  assert.equal(binding().card_status,'pending');
  f.db.exec('DROP TRIGGER rollback_event');
  const before = f.network.length;
  const result = f.click(event);
  assert.match(result.toast.content,/已落库并进入飞书推卡队列/);
  assert.deepEqual(f.click(event),result);
  assert.throws(() => f.click(f.event(preview,cancel)),{status:409});
  assert.throws(() => f.click(f.event(preview)),{status:409});
  assert.equal(f.network.length,before);
  assert.equal(f.one("SELECT request_key FROM directive_idempotency WHERE op_type='confirm'").request_key,
    ['feishu-card','app',job.open_message_id,id,confirm,'v1'].join(':'));
  assert.equal(binding().patch_status,'pending');
  f.hooks.patch = () => { throw new DOMException('timeout','TimeoutError'); };
  for (const ms of [15000,30000]) {
    await Promise.all([f.cards.tick(),f.cards.tick()]);
    assert.equal(binding().patch_next_attempt_at,f.now()+ms);
    f.advance(ms-1);
    await f.cards.tick();
    assert.equal(binding().patch_status,'pending');
    f.advance(1);
  }
  delete f.hooks.patch;
  await f.cards.tick();
  assert.equal(binding().patch_status,'synced');
  assert.equal(f.patches().length,3);
  assert.equal(f.count('directive_feishu_cards'),1);
  assert.equal(f.one("SELECT count(*) n FROM directive_events WHERE event_type='dispatched'").n,1);
  assert.equal(f.one('SELECT delivery_status FROM directive_feishu_cards').delivery_status,'pending');
  function check(pattern) {
    const {path,body} = f.patches().at(-1);
    assert.equal(path,'/open-apis/im/v1/messages/'+job.open_message_id);
    assert.match(body.content,pattern);
    assert.doesNotMatch(body.content,/button|actionToken|behaviors/);
  }
  check(/已入队等待飞书送达/);
  await f.notifications.tick();
  await f.cards.tick();
  check(/飞书已送达/);
  f.bus.acceptBySales(f.sales,id,{expectedVersion:2,idempotencyKey:'accept'});
  await f.cards.tick();
  check(/执行人已接单/);
  f.bus.completeBySales(f.sales,id,{expectedVersion:3,idempotencyKey:'complete',receiptText:'内部核查已完成'});
  await f.cards.tick();
  check(/已完成/);
  assert.equal(f.network.filter(r => r.method==='POST' && r.path.endsWith('/messages')).length,1);
  assert.equal(f.count('directive_feishu_cards'),1);
});

test('未绑定不报送达，PATCH 过期租约可回收，失败三次后停止，不重跑确认或个人投递', async t => {
  const f = setup(t), [card] = await f.ask();
  f.db.prepare("UPDATE people_feishu SET open_id='invalid' WHERE person_id=?").run(f.seller.id);
  assert.match(f.click(f.event(card)).toast.content,/站内已达，飞书未绑定/);
  f.db.exec("UPDATE feishu_boss_draft_cards SET patch_status='patching',patch_lease_until=0,patch_lease_token='dead'");
  f.hooks.patch = () => { throw Error('offline'); };
  for (let i=0;i<5;i++) {
    await f.cards.tick();
    f.advance(60000);
  }
  assert.equal(f.row().patch_status,'failed');
  assert.equal(f.row().last_error,'PATCH_FAILED');
  assert.equal(f.row().patch_attempts,3);
  assert.equal(f.patches().length,3);
  assert.equal(f.count('directive_feishu_cards'),1);
  assert.equal(f.one("SELECT count(*) n FROM directive_events WHERE event_type='dispatched'").n,1);
  assert.equal(f.network.filter(r => r.method==='POST' && r.path.endsWith('/messages')).length,0);
});

test('等待 PATCH 令牌时撤岗，旧租约不能复活；私聊拟稿崩溃回收未确认草稿和保留键', async t => {
  const f = setup(t);
  const dm = f.dm();
  const lease = f.brainStore.claim(dm,{ message:'核查',chatId:'oc_test',idempotencyKey:'interrupted' },() => {});
  f.bus.createDraft(dm,{ ...f.draft,conversationId:lease.conversationId,idempotencyKey:'brain-draft:'+lease.requestId+':1' },lease);
  assert.equal(f.count('directives'),1);
  f.advance(46000);
  f.brainStore.cleanup();
  for (const name of ['directives','directive_idempotency','directive_events']) assert.equal(f.count(name),0);
  const [card] = await f.ask();
  f.click(f.event(card));
  f.hooks.token = () => f.db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(f.boss.id);
  await f.cards.tick();
  assert.equal(f.patches().length,0);
  assert.equal(f.row().card_status,'confirmed');
  assert.equal(f.row().patch_status,'revoked');
  assert.equal(f.row().last_error,'AUTH_REVOKED');
  assert.equal(f.row().patch_lease_token,null);
});

test('旧库两次升级替换两个 Wave 2 触发器，停用、撤岗、离职、换任期和删除立即阻断并清租约', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE people(id PRIMARY KEY,status,sales_removed,roster_dismissed,placeholder,sales_epoch,feishu_tenant,company_departure_source);
    INSERT INTO people VALUES('P-a','active',0,0,0,1,'t',NULL);
    CREATE TABLE feishu_boss_dm_tasks(tenant_key,app_id,message_id,person_id,status,question_text,card_json,
      lease_token,lease_until,next_attempt_at);
    CREATE TRIGGER brain_offboard AFTER UPDATE ON people BEGIN DELETE FROM feishu_boss_dm_tasks WHERE person_id=OLD.id; END;
    CREATE TRIGGER brain_person_delete AFTER DELETE ON people BEGIN DELETE FROM feishu_boss_dm_tasks WHERE person_id=OLD.id; END;`);
  ensureBrainSchema(db);
  ensureBrainSchema(db);
  for (const trigger of ['brain_offboard','brain_person_delete'])
    assert.match(db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(trigger).sql,/feishu_boss_draft_cards/);
  db.exec(`INSERT INTO feishu_boss_draft_cards(tenant_key,app_id,open_message_id,directive_id,chat_id,issuer_person_id,
    issuer_epoch,issuer_open_id,expected_version,action_token_hash,expires_at,created_at,updated_at,patch_status,patch_lease_token,patch_lease_until)
    VALUES('t','a','om_1','d','oc_1','P-a',1,'ou_a',1,'{}',5,1,1,'patching','old',3)`);
  for (const sql of ["status='disabled'",'sales_removed=1','roster_dismissed=1','placeholder=1',
    "company_departure_source='feishu'",'sales_epoch=2',"feishu_tenant='new'",null]) {
    db.exec('SAVEPOINT revoke');
    db.exec(sql ? 'UPDATE people SET '+sql : 'DELETE FROM people');
    const row = db.prepare('SELECT * FROM '+table).get();
    assert.deepEqual([row.card_status,row.patch_status,row.patch_lease_token,row.patch_lease_until],['blocked','revoked',null,null]);
    db.exec('ROLLBACK TO revoke; RELEASE revoke');
  }
});
