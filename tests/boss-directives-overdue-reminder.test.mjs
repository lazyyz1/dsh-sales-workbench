import test from 'node:test';
import { deliveryMatrix } from './fixtures/feishu-delivery-classification.mjs';
import assert from 'node:assert/strict';
import { setup } from './fixtures/boss-gateway.mjs';
import { manualCustomerId } from '../sales-inbox/customer-keys.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { createDirectiveBus } from '../sales-inbox/modules/directives/bus.mjs';
import { createSalesAdapter } from '../sales-inbox/modules/directives/adapters/sales.mjs';
import { createDirectiveFeishuCards } from '../sales-inbox/modules/directives/notifications/feishu-card.mjs';
import { buildOverdueReminderCard, createDirectiveOverdueReminders } from '../sales-inbox/modules/directives/notifications/overdue-reminder.mjs';

const publicOrigin = 'https://sales.example.com';
const switches = { DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_DIRECTIVES_OVERDUE_REMINDER:'1' };
const timer = 'directive-overdue-reminders';
const beijing = (clock, day='2026-12-29') => Date.parse(day+'T'+clock+'+08:00');

async function fixture(t, { firstCard=false, mapped=true, maxPerAssigneePerTick } = {}) {
  let time = beijing('10:00:00');
  const now = () => time;
  const f = await setup(t,{now,overrides:switches});
  const {accounts,storage,office,env} = f;
  const {directory} = accounts;
  env.DSH_BOSS_DIRECTIVES_EMPLOYEES = f.id;
  const addSeller = name => {
    const identity = {userId:name,name,tenantKey:'tenant'};
    const {id} = directory.login({...identity,appId:'login',openId:'ou_login_'+name});
    office.employeeRoles[id] = {sales:'sales'};
    if (mapped) assert.equal(directory.login({...identity,appId:'sender',openId:'ou_'+name}).id,id);
    return id;
  };
  const seller = addSeller('seller');
  const hooks = {}, calls = [], tokens = [];
  const api = createFeishuApi({appId:'sender',appSecret:'fake',now,async fetchImpl(url,options) {
    const body = JSON.parse(options.body);
    const {pathname,search} = new URL(url);
    if (pathname.endsWith('/tenant_access_token/internal')) {
      tokens.push(body.app_id);
      await hooks.token?.();
      return Response.json({code:0,tenant_access_token:'mock',expire:60});
    }
    calls.push({method:options.method,path:pathname+search,body,card:JSON.parse(body.content),
      inTransaction:storage.read(db => db.isTransaction)});
    return await hooks.message?.() ?? Response.json({code:0,data:{message_id:'om_'+calls.length}});
  }});
  const feishu = {configured:()=>true,appId:()=>'sender',tenantKey:()=>'tenant',application:()=>api};
  const deps = {storage,accounts,now,feishu,publicOrigin:()=>publicOrigin,enabled:()=>env.DSH_BOSS_DIRECTIVES==='1',
    sandbox:{settings:()=>({enabled:false})},validateDelivery:(db,row)=>bus.validateDelivery(db,row)};
  const cards = createDirectiveFeishuCards({...deps,directory});
  const bus = createDirectiveBus({storage,accounts,now,notifications:firstCard ? cards : undefined});
  bus.registerDepartmentAdapter(createSalesAdapter({storage,accounts,now,configuredCorps:()=>[],
    customerAccess:createCustomerAccess({storage,now})}));
  const restart = (extra={}) => createDirectiveOverdueReminders({...deps,sourceEnv:env,maxPerAssigneePerTick,
    companyIdentity:()=>({tenantKey:'tenant'}),explicitBoss:id=>office.employeeRoles[id]?.boss==='boss',...extra});
  const boss = {personId:f.id,tenantKey:'tenant',salesEpoch:directory.get(f.id).sales_epoch,reverify:()=>boss};
  const sales = {actor:actorContext(seller,'sales',()=>seller,{tenantId:'tenant'}),
    workspaceTenant:()=>'tenant',ownerTenantFor:id=>directory.get(id)?.feishu_tenant,
    session:{salesEpoch:directory.get(seller).sales_epoch,sessionKind:'sales_feishu'}};
  let seq = 0;
  const request = (expectedVersion=2) => ({idempotencyKey:'req-'+ ++seq,expectedVersion});
  const draft = extra => bus.createDraft(boss,{idempotencyKey:'req-'+ ++seq,assigneePersonId:seller,
    title:'核对资料',instruction:'请核对内部记录',actionType:'internal_check',dueAt:now()-1000,...extra}).directive.id;
  const dispatch = extra => {
    const id = draft(extra);
    bus.confirmDraft(boss,id,{...request(1),ackContactRestricted:true});
    return id;
  };
  const customer = (extra={}) => {
    const contextId = manualCustomerId();
    storage.insertCustomer({id:contextId,owner:{id:seller},name:'内部测试',tenantKey:'tenant',
      manualEntry:{origin:'manual'},events:[],crmV2:{},...extra});
    return {contextId,contextKind:'sales.customer'};
  };
  const update = (sql,...args) => storage.transaction(()=>storage.read(db=>db.prepare(sql).run(...args)));
  const get = (sql,...args) => storage.read(db=>db.prepare(sql).get(...args));
  const row = id => get('SELECT * FROM directive_overdue_reminders WHERE directive_id=? ORDER BY business_date DESC LIMIT 1',id);
  const first = id => get('SELECT * FROM directive_feishu_cards WHERE directive_id=?',id);
  const directive = id => get('SELECT * FROM directives WHERE id=?',id);
  const events = id => storage.read(db=>db.prepare(`SELECT event_type FROM directive_events
    WHERE directive_id=? AND actor_type='system' ORDER BY id`).all(id).map(r=>r.event_type));
  return {...f,...restart(),restart,bus,cards,calls,tokens,hooks,addSeller,seller,draft,dispatch,customer,
    update,get,row,first,directive,events,set:at=>{ time=at; },advance:ms=>{ time+=ms; },
    accept:id=>bus.acceptBySales(sales,id,request()),cancel:id=>bus.cancelByBoss(boss,id,request()),
    complete:id=>bus.completeBySales(sales,id,{...request(),receiptText:'已经完成核实'})};
}

test('总开关和催办开关均为 1 才注册，默认关闭时直接调用没有读写或投递', async t => {
  for (const overrides of [{DSH_BOSS_DIRECTIVES:'1'}, {...switches,DSH_BOSS_DIRECTIVES:'0'},
    {...switches,DSH_BOSS_DIRECTIVES_OVERDUE_REMINDER:'true'},switches]) {
    const f = await setup(t,{overrides});
    assert.equal(f.service.health().scheduler.timers.includes(timer),overrides===switches);
  }
  const forbidden = new Proxy({}, { get(){ assert.fail('不应访问任何依赖'); } });
  for (const sourceEnv of [{DSH_BOSS_DIRECTIVES:'1'},{...switches,DSH_BOSS_DIRECTIVES:'0'}]) {
    const reminders = createDirectiveOverdueReminders({storage:forbidden,feishu:forbidden,accounts:forbidden,sandbox:forbidden,
      enabled:()=>sourceEnv.DSH_BOSS_DIRECTIVES==='1',sourceEnv});
    await reminders.tick();
    reminders.recover();
  }
});

test('按北京时间四个工作窗口边界扫描，草稿、未确认、未到期、刚到期及无期限均不发', async t => {
  const f = await fixture(t);
  f.set(beijing('08:59:59'));
  const early = f.dispatch();
  await f.tick();
  assert.equal(f.row(early),undefined);
  f.set(beijing('09:00:00'));
  await f.tick();
  assert.equal(f.row(early).business_date,'2026-12-29');
  f.set(beijing('20:59:59'));
  const late = f.dispatch();
  f.accept(late);
  f.draft();
  const unconfirmed = f.dispatch();
  f.update('UPDATE directives SET confirmed_at=NULL WHERE id=?',unconfirmed);
  for (const dueAt of [null,f.now(),f.now()+1000]) f.dispatch({dueAt});
  await f.tick();
  assert.equal(f.row(late).delivery_status,'sent');
  f.set(beijing('21:00:00'));
  const closed = f.dispatch();
  await f.tick();
  assert.equal(f.row(closed),undefined);
  assert.equal(f.calls.length,2);
  assert.equal(f.tokens.length,2);
});

test('同日并发、重复执行和重启只投一次，次日仍超期用新 UUID', async t => {
  const f = await fixture(t);
  const id = f.dispatch();
  await Promise.all([f.tick(),f.restart().tick()]);
  await f.tick();
  const first = f.row(id);
  assert.equal(first.delivery_status,'sent');
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].body.uuid,first.send_uuid);
  assert.equal(f.calls[0].body.receive_id,'ou_seller');
  assert.equal(f.calls[0].path,'/open-apis/im/v1/messages?receive_id_type=open_id');
  assert.equal(f.calls[0].inTransaction,false);
  f.set(beijing('09:00:00','2026-12-30'));
  await f.restart().tick();
  assert.equal(f.row(id).business_date,'2026-12-30');
  assert.notEqual(f.row(id).send_uuid,first.send_uuid);
  assert.equal(f.calls.length,2);
});

test('默认每人五条，覆盖为两条时不同销售独立计数，按到期顺序顺延', async t => {
  const f = await fixture(t);
  const second = f.addSeller('second');
  for (let i=0;i<8;i++) f.dispatch({dueAt:f.now()-100+i,title:'事项'+i});
  for (let i=0;i<3;i++) f.dispatch({assigneePersonId:second});
  const limited = f.restart({maxPerAssigneePerTick:2});
  const counts = () => ['ou_seller','ou_second'].map(id=>f.calls.filter(c=>c.body.receive_id===id).length);
  await limited.tick();
  assert.deepEqual(counts(),[2,2]);
  const sellerCalls = f.calls.filter(c=>c.body.receive_id==='ou_seller');
  assert.match(sellerCalls[0].card.body.elements[0].content,/事项0/);
  assert.match(sellerCalls[1].card.body.elements[0].content,/事项1/);
  await f.tick();
  assert.deepEqual(counts(),[7,3]);
  await f.tick();
  assert.deepEqual(counts(),[8,3]);
});

test('完成、撤回、删除、转交、出池、离职及老板失权均不触达', async t => {
  const f = await fixture(t);
  f.complete(f.dispatch());
  f.cancel(f.dispatch());
  for (const change of ['DELETE FROM customers WHERE id=?',"UPDATE customers SET owner_id='another' WHERE id=?",
    "UPDATE customers SET body=json_set(body,'$.wecom.removed',1) WHERE id=?"]) {
    const context = f.customer();
    const id = f.dispatch(context);
    f.update(change,context.contextId);
    assert.equal(f.directive(id).status,'cancelled');
  }
  const other = f.addSeller('former');
  f.dispatch({assigneePersonId:other});
  f.update("UPDATE people SET status='disabled' WHERE id=?",other);
  await f.tick();
  const id = f.dispatch();
  delete f.office.employeeRoles[f.id].boss;
  await f.tick();
  f.office.employeeRoles[f.id].boss='boss';
  f.env.DSH_BOSS_DIRECTIVES_EMPLOYEES='';
  await f.tick();
  f.env.DSH_BOSS_DIRECTIVES_EMPLOYEES=f.id;
  f.update('UPDATE directives SET issuer_epoch=issuer_epoch+1 WHERE id=?',id);
  await f.tick();
  assert.equal(f.row(id),undefined);
  assert.deepEqual([f.tokens,f.calls],[[],[]]);
});

test('内部核查可合法下发，最新全面勿扰和旧 D 级仍一律禁止自动催办', async t => {
  const f = await fixture(t);
  for (const fields of [{contactRestricted:true},{crmV2:{contactRestricted:true}},{contactRestriction:'全面禁联'},
    {fullDnd:true},{grade:'D'},{grade:{official:'D'}},{events:[{type:'grade',toGrade:'D'}]}]) {
    const id = f.dispatch(f.customer(fields));
    const row = f.directive(id);
    assert.equal(row.status,'dispatched');
    assert.equal(f.storage.read(db=>f.bus.validateDelivery(db,row)),true);
  }
  const context = f.customer();
  f.dispatch(context);
  f.update("UPDATE customers SET body=json_set(body,'$.contactRestricted',1) WHERE id=?",context.contextId);
  await f.tick();
  assert.deepEqual([f.tokens,f.calls],[[],[]]);
});

test('首卡 pending、sending、unknown 时暂缓，sent 后才催办', async t => {
  const f = await fixture(t,{firstCard:true});
  const id = f.dispatch();
  for (const status of ['pending','sending','unknown']) {
    f.update('UPDATE directive_feishu_cards SET delivery_status=? WHERE directive_id=?',status,id);
    await f.tick();
    assert.equal(f.row(id),undefined);
  }
  assert.equal(f.tokens.length,0);
  f.update("UPDATE directive_feishu_cards SET delivery_status='sent',message_id='om_first' WHERE directive_id=?",id);
  await f.tick();
  assert.equal(f.row(id).delivery_status,'sent');
  assert.equal(f.calls.length,1);
});

test('没有当前发信应用个人映射、群编号或租户不符均 unmapped，绝不改发群', async t => {
  const f = await fixture(t,{mapped:false});
  const missing = f.dispatch();
  await f.tick();
  f.accounts.directory.login({userId:'seller',name:'seller',tenantKey:'tenant',appId:'sender',openId:'ou_valid'});
  const wrongTenant = f.dispatch();
  await f.restart({feishu:{configured:()=>true,appId:()=>'sender',tenantKey:()=>'other'}}).tick();
  f.update("UPDATE people_feishu SET open_id='oc_group' WHERE person_id=? AND app_id='sender'",f.seller);
  const invalid = f.dispatch();
  await f.tick();
  for (const id of [missing,invalid,wrongTenant]) {
    assert.equal(f.row(id).delivery_status,'unmapped');
    assert.equal(f.row(id).open_id,null);
    assert.equal(f.row(id).attempts,0);
  }
  assert.deepEqual([f.tokens,f.calls],[[],[]]);
});

test('异步取令牌后复验实时状态、授权、映射、勿扰、首卡、租约及工作窗口', async t => {
  const changes = {
    complete:(f,id)=>f.complete(id),
    cancel:(f,id)=>f.cancel(id),
    revoke:f=>{ delete f.office.employeeRoles[f.id].boss; },
    offboard:f=>f.update("UPDATE people SET status='disabled' WHERE id=?",f.seller),
    epoch:f=>f.update('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?',f.seller),
    remap:f=>f.update("UPDATE people_feishu SET open_id='ou_other' WHERE person_id=? AND app_id='sender'",f.seller),
    dnd:(f,id,customer)=>f.update("UPDATE customers SET body=json_set(body,'$.grade','D') WHERE id=?",customer),
    transfer:(f,id,customer)=>f.update("UPDATE customers SET owner_id='other' WHERE id=?",customer),
    firstCard:(f,id)=>f.update("UPDATE directive_feishu_cards SET delivery_status='unknown' WHERE directive_id=?",id),
    disabled:f=>{ f.env.DSH_BOSS_DIRECTIVES_OVERDUE_REMINDER='0'; },
    closed:f=>f.set(beijing('21:00:00')),
    expired:f=>f.advance(120000),
  };
  for (const [name,change] of Object.entries(changes)) await t.test(name,async t => {
    const f = await fixture(t,{firstCard:true});
    if (name==='closed') f.set(beijing('20:59:59'));
    const context = f.customer();
    const id = f.dispatch(context);
    f.update("UPDATE directive_feishu_cards SET delivery_status='sent',message_id='om_original' WHERE directive_id=?",id);
    f.hooks.token = async () => {
      await Promise.resolve();
      change(f,id,context.contextId);
    };
    await f.tick();
    assert.deepEqual(f.tokens,['sender']);
    assert.deepEqual(f.calls,[]);
    if (name==='complete') assert.equal(f.directive(id).status,'completed');
    if (name==='expired') f.recover();
    const status = {remap:'unmapped',firstCard:'pending',disabled:'pending',expired:'unknown'}[name] ?? 'suppressed';
    assert.equal(f.row(id).delivery_status,status);
    if (name==='firstCard') {
      delete f.hooks.token;
      f.update("UPDATE directive_feishu_cards SET delivery_status='sent' WHERE directive_id=?",id);
      await f.tick();
      assert.equal(f.row(id).delivery_status,'sent');
      assert.equal(f.row(id).attempts,1);
    }
  });
});

test('领单后、取令牌前再查投递资格，不合格不请求令牌', async t => {
  const f = await fixture(t);
  const id = f.dispatch();
  let checks = 0;
  await f.restart({validateDelivery:(db,row)=>++checks===1 && f.bus.validateDelivery(db,row)}).tick();
  assert.equal(checks,2);
  assert.equal(f.row(id).delivery_status,'suppressed');
  assert.deepEqual([f.tokens,f.calls],[[],[]]);
});

test('超时、中止、断连、未知响应及含消息编号的拒收均记 unknown，重启和跨日不盲重发', async t => {
  const f = await fixture(t);
  const reasons = ['TimeoutError','AbortError','ECONNRESET','UND_ERR_HEADERS_TIMEOUT','UND_ERR_CONNECT_TIMEOUT',
    'invalid','missing','ambiguous','408'];
  for (const reason of reasons) {
    const id = f.dispatch();
    f.hooks.message = () => {
      if (reason==='invalid') return new Response('invalid');
      if (reason==='missing') return Response.json({code:0,data:{message_id:'wrong'}});
      if (reason==='ambiguous') return Response.json({code:1,data:{message_id:'om_possible'}},{status:503});
      if (reason==='408') return Response.json({code:1},{status:408});
      throw Object.assign(new Error('private'),{name:reason,code:reason});
    };
    await f.tick();
    f.advance(180000);
    await f.restart().tick();
    const row = f.row(id);
    assert.equal(row.delivery_status,'unknown',reason);
    assert.equal(row.last_error,'DELIVERY_UNKNOWN');
    assert.equal(row.lease_token,null);
    assert.equal(row.attempts,1);
    assert.deepEqual(f.events(id),['overdue_reminder_unknown']);
    assert.equal(f.calls.filter(c=>c.body.uuid===row.send_uuid).length,1);
  }
  f.set(beijing('09:00:00','2026-12-30'));
  await f.tick();
  assert.equal(f.calls.length,reasons.length);
});

test('统一外发矩阵 · 超期提醒', async t => {
  const f = await fixture(t);
  for (const { label,post,expected } of deliveryMatrix) {
    const id = f.dispatch();
    f.hooks.message = post;
    await f.tick();
    const row = f.row(id);
    assert.equal(row.delivery_status,expected === 'blocked' ? 'failed' : expected,label);
    if (expected === 'blocked') assert.deepEqual([row.last_error,row.next_attempt_at],
      ['PERMISSION_DENIED',Number.MAX_SAFE_INTEGER],label);
    f.advance(180000);
    await f.restart().tick();
    assert.equal(f.calls.filter(c => c.body.uuid === row.send_uuid).length,expected === 'failed' ? 2 : 1,label);
  }
});

test('明确拒收按 15 秒、30 秒退避，令牌失效和限流均不隐式重试，三次封顶', async t => {
  const f = await fixture(t);
  const id = f.dispatch();
  for (const [i,status] of [401,429,422].entries()) {
    f.hooks.message = () => Response.json({code:1},{status});
    await f.tick();
    const row = f.row(id);
    assert.equal(row.delivery_status,'failed');
    assert.equal(row.attempts,i+1);
    assert.equal(row.next_attempt_at,f.now()+15000*2**i);
    f.set(row.next_attempt_at-1);
    await f.tick();
    assert.equal(f.calls.length,i+1);
    f.advance(1);
  }
  await f.restart().tick();
  assert.equal(f.calls.length,3);
  assert.ok(f.calls.every(c=>c.body.uuid===f.row(id).send_uuid));
  const retry = f.dispatch();
  await f.tick();
  f.advance(15000);
  delete f.hooks.message;
  await f.tick();
  assert.equal(f.row(retry).delivery_status,'sent');
  assert.equal(f.row(retry).attempts,2);
});

test('模拟进程中断，重启回收过期 sending，迟到回执不得覆盖 unknown', async t => {
  const f = await fixture(t);
  const id = f.dispatch();
  const restarted = f.restart();
  const states = [];
  f.hooks.message = () => {
    states.push(f.row(id).delivery_status);
    restarted.recover();
    states.push(f.row(id).delivery_status);
    f.advance(120000);
    restarted.recover();
    states.push(f.row(id).delivery_status);
  };
  await f.tick();
  await restarted.tick();
  assert.deepEqual(states,['sending','sending','unknown']);
  assert.equal(f.row(id).delivery_status,'unknown');
  assert.equal(f.row(id).message_id,null);
  assert.equal(f.row(id).lease_token,null);
  assert.deepEqual(f.events(id),['overdue_reminder_unknown']);
  assert.equal(f.calls.length,1);
});

test('独立催办不改变原始交办和首卡，完成与取消仍只 PATCH 原消息', async t => {
  const f = await fixture(t,{firstCard:true});
  for (const [action,color] of [['complete','green'],['cancel','grey']]) {
    const id = f.dispatch();
    await f.cards.tick();
    const first = f.first(id), directive = f.directive(id);
    assert.equal(first.delivery_status,'sent');
    await f.tick();
    assert.deepEqual(f.first(id),first);
    assert.deepEqual(f.directive(id),directive);
    assert.equal(f.calls.at(-1).card.header.template,'orange');
    assert.notEqual(f.row(id).message_id,first.message_id);
    assert.notEqual(f.row(id).send_uuid,first.send_uuid);
    f[action](id);
    const pending = f.first(id);
    await f.tick();
    assert.deepEqual(f.first(id),pending);
    await f.cards.tick();
    const patch = f.calls.at(-1);
    assert.equal(patch.path,'/open-apis/im/v1/messages/'+first.message_id);
    assert.equal(patch.card.header.template,color);
    assert.equal(f.first(id).synced_card_version,2);
    assert.equal(f.row(id).delivery_status,'sent');
  }
  assert.deepEqual(f.calls.map(c=>c.method),['POST','POST','PATCH','POST','POST','PATCH']);
});

test('橙色 Card 2.0 转义标题、遮蔽号码，只用公开域名和不透明编号直达', () => {
  const id = 'DIR-abcdefabcdefabcdefabcdef';
  const item = {id,title:'[核实](链接)<at id=all>13812345678',actionType:'internal_check',
    instruction:'private',contextId:'private',dueAt:beijing('09:00:00')};
  const card = buildOverdueReminderCard(item,{publicOrigin});
  assert.equal(card.schema,'2.0');
  assert.equal(card.header.template,'orange');
  assert.equal(card.header.title.content,'⏰ 上级交办已超期提醒');
  const [md,button] = card.body.elements;
  assert.equal(md.tag,'markdown');
  assert.ok(md.content.includes('\\[核实\\]\\(链接\\)'));
  assert.match(md.content,/仅限内部核查/);
  assert.match(md.content,/09:00/);
  assert.doesNotMatch(JSON.stringify(card),/private|13812345678|<at/);
  const pc = publicOrigin+'/sales/team?directive='+id;
  const mobile = publicOrigin+'/sales/m/#directives/'+id;
  assert.equal(button.tag,'button');
  assert.deepEqual(button.behaviors,[{type:'open_url',default_url:pc,pc_url:pc,ios_url:mobile,android_url:mobile}]);
  for (const origin of ['http://sales.example.com','https://localhost','https://192.168.1.1',publicOrigin+'?ticket=x'])
    assert.equal(buildOverdueReminderCard(item,{publicOrigin:origin}).body.elements.length,1);
  assert.equal(buildOverdueReminderCard({...item,id:id+'&other=x'},{publicOrigin}).body.elements.length,1);
});
