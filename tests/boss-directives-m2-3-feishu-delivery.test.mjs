import assert from 'node:assert/strict';
import test from 'node:test';
import { deliveryMatrix } from './fixtures/feishu-delivery-classification.mjs';
import { setup, openOffice, check, send, json, origin } from './fixtures/boss-gateway.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { manualCustomerId } from '../sales-inbox/customer-keys.mjs';
import { buildDirectiveCard } from '../sales-inbox/modules/directives/notifications/feishu-card.mjs';

const publicOrigin = 'https://sales.example.com';
const id = 'DIR-abcdefabcdefabcdefabcdef';

test('Card 2.0 仅展示脱敏白名单，内部核查、回执、撤回和双端直达', () => {
  const input = { id, title:'[核实](链接)', issuerName:'*老板*', contextLabel:'客户13800000000',
    instruction:'<at id=all>123456789012345678901234' + '核'.repeat(410), dueAt:Date.UTC(2026,11,28,4),
    actionType:'internal_check', receiptText:'已核对13812345678' + '验'.repeat(310),
    contextId:'secret', rawChat:'secret', token:'secret', assigneeName:'secret', cancelReason:'customer_deleted' };
  const build = (status, origin=publicOrigin) => buildDirectiveCard({...input,status},{publicOrigin:origin});
  const card = build('dispatched');
  assert.equal(card.schema,'2.0');
  assert.equal(card.header.template,'blue');
  assert.equal(card.header.title.content,'📌 收到新的上级交办');
  const [md,button] = card.body.elements;
  assert.equal(md.tag,'markdown');
  assert.ok(md.content.includes('\\[核实\\]\\(链接\\)'));
  assert.ok(md.content.includes('\\*老板\\*'));
  assert.match(md.content,/仅限内部核查 · 禁止对外联系/);
  assert.match(md.content,/2026.*12.*28.*12:00/);
  assert.doesNotMatch(md.content,/核{401}|已核对/);
  assert.equal(button.tag,'button');
  const pc = publicOrigin+'/sales/team?directive='+id;
  const phone = publicOrigin+'/sales/m/#directives/'+id;
  assert.deepEqual(button.behaviors,[{type:'open_url',default_url:pc,pc_url:pc,ios_url:phone,android_url:phone}]);
  assert.equal(build('accepted').header.title.content,'📌 上级交办处理中');
  const done = build('completed');
  assert.equal(done.header.template,'green');
  assert.match(done.body.elements[0].content,/已核对/);
  assert.doesNotMatch(done.body.elements[0].content,/验{301}/);
  const cancelled = build('cancelled');
  assert.equal(cancelled.header.template,'grey');
  assert.match(cancelled.body.elements[0].content,/客户已删除/);
  assert.equal(cancelled.body.elements.length,1);
  assert.doesNotMatch(JSON.stringify([card,done,cancelled]),/secret|\d{11}|<at|"div"/);
  for (const origin of ['', 'http://sales.example.com','https://user@host.com','https://localhost',
    'https://192.168.1.1','https://sales.example.com/a','https://sales.example.com?ticket=abc'])
    assert.equal(build('accepted',origin).body.elements.length,1);
});

async function fixture(t, { mapped=true, sandbox=false, enabled=true, configured=true } = {}) {
  let time = Date.now();
  const now = () => time;
  const calls = [], auth = [];
  const hooks = {};
  const overrides = { DSH_BOSS_DIRECTIVES:enabled ? '1':'0',
    ...(configured && {DSH_SALES_FEISHU_APP_ID:'sender',DSH_SALES_FEISHU_APP_SECRET:'fake'}) };
  const f = await setup(t,{team:true,now,overrides,sandbox:{enabled:sandbox},async fetchImpl(url,options) {
    const {pathname,search} = new URL(url);
    const body = JSON.parse(options.body);
    if (pathname.endsWith('/tenant_access_token/internal')) {
      auth.push(body.app_id);
      await hooks.token?.();
      return Response.json({code:0,tenant_access_token:'mock',expire:7200});
    }
    const call = {path:pathname+search,method:options.method,body,card:JSON.parse(body.content)};
    calls.push(call);
    return await hooks.message?.(call) ?? Response.json({code:0,data:{message_id:'om_sent'}});
  }});
  f.env.DSH_BOSS_DIRECTIVES_EMPLOYEES = f.id;
  const {accounts,storage,office} = f;
  const identity = {name:'seller',userId:'seller',tenantKey:'tenant'};
  const {id:seller} = accounts.directory.login({...identity,appId:'app',openId:'ou_login'});
  office.employeeRoles[seller] = {sales:'sales'};
  office.salesGovernance = {tenantKey:'tenant'};
  office.singleReception = {enabled:true, employeeIds:[seller]};
  const bind = () => assert.equal(accounts.directory.login({...identity,appId:'sender',openId:'ou_target'}).id,seller);
  if (mapped) bind();
  const token = createMobileSessions({accounts,storage,now}).issue(seller,{sessionKind:'sales_feishu'}).token;
  let key = 0;
  const options = body => body ? {method:'POST',body:JSON.stringify({idempotencyKey:'req-'+ ++key,...body}),
    headers:{origin,...json}} : {};
  const gateway = await openOffice(f);
  const boss = (path,body,status=200) => {
    const opts = options(body);
    return check(send(gateway.url,'/api/boss-board/v1/directives'+path,f.cookie,{...opts,
      headers:{...opts.headers,host:new URL(origin).host}}),status);
  };
  const sales = (path='',body) => {
    const opts = options(body);
    return check(send(f.teamUrl,'/sales/m-api/directives'+path,null,{...opts,
      headers:{...opts.headers,host:new URL(origin).host,authorization:'Bearer '+token}}),200);
  };
  const draft = async (extra={}) => (await boss('/draft',{assigneePersonId:seller,title:'核实资料',
    instruction:'请核对内部记录',actionType:'internal_check',...extra})).directive.id;
  const dispatch = async extra => {
    const id = await draft(extra);
    return (await boss('/'+id+'/confirm',{expectedVersion:1})).directive.id;
  };
  const customer = () => {
    const contextId = manualCustomerId();
    storage.insertCustomer({id:contextId,owner:{id:seller},name:'客户13812345678',tenantKey:'tenant',
      manualEntry:{origin:'manual'},events:[],crmV2:{}});
    return {contextId,contextKind:'sales.customer'};
  };
  const update = (sql,...args) => storage.transaction(()=>storage.read(db=>db.prepare(sql).run(...args)));
  const row = id => storage.read(db=>db.prepare('SELECT * FROM directive_feishu_cards WHERE directive_id=?').get(id));
  const events = id => storage.read(db=>db.prepare("SELECT event_type FROM directive_events WHERE directive_id=? AND actor_type='system' ORDER BY id")
    .all(id).map(r=>r.event_type));
  return {...f, seller, bind, hooks, calls, auth, boss, sales, draft, dispatch, customer, update, row, events,
    tick:()=>f.service.tickDirectiveFeishuCards(), advance:ms=>{ time+=ms; }};
}

test('登录应用映射不可代替发信应用，站内确认与未绑定事件同事务提交', async t => {
  const f = await fixture(t,{mapped:false});
  const id = await f.dispatch();
  const row = f.row(id);
  assert.equal(row.delivery_status,'unmapped');
  assert.equal(row.app_id,'sender');
  assert.equal(row.open_id,null);
  assert.equal(row.last_error,'OPEN_ID_UNMAPPED');
  assert.deepEqual(f.events(id),['feishu_unmapped']);
  const [sellerView] = (await f.sales()).items;
  assert.equal(sellerView.id,id);
  assert.equal('deliveryStatus' in sellerView,false);
  const [bossView] = (await f.boss('')).items;
  assert.equal(bossView.deliveryStatus,'unmapped');
  assert.doesNotMatch(JSON.stringify(bossView),/ou_login|send_uuid|open_id/);
  await f.tick();
  assert.deepEqual([f.auth,f.calls],[[],[]]);
});

test('确认只入队，按发信应用单发一次，接单和完成合并刷新绿色回执', async t => {
  const f = await fixture(t);
  assert.ok(f.service.health().scheduler.timers.includes('directive-feishu-cards'));
  const id = await f.dispatch(f.customer());
  assert.deepEqual(f.calls,[]);
  const before = f.row(id);
  assert.equal(before.open_id,'ou_target');
  assert.equal(before.target_card_version,1);
  assert.equal(before.synced_card_version,0);
  assert.equal(before.next_attempt_at,f.now());
  assert.match(before.send_uuid,/^[a-f0-9]{48}$/);
  await Promise.all([f.tick(),f.tick()]);
  assert.deepEqual(f.auth,['sender']);
  assert.equal(f.calls.length,1);
  const [post] = f.calls;
  assert.equal(post.path,'/open-apis/im/v1/messages?receive_id_type=open_id');
  assert.equal(post.method,'POST');
  assert.equal(post.body.uuid,before.send_uuid);
  assert.equal(post.body.msg_type,'interactive');
  assert.equal(post.body.receive_id,'ou_target');
  assert.match(post.card.body.elements[0].content,/boss/);
  assert.doesNotMatch(post.body.content,/13812345678/);
  assert.equal(f.row(id).message_id,'om_sent');
  await f.sales('/'+id+'/accept',{expectedVersion:2});
  await f.sales('/'+id+'/complete',{expectedVersion:3,receiptText:'已核实13812345678，资料齐全'});
  await Promise.all([f.tick(),f.tick()]);
  assert.equal(f.calls.length,2);
  const patch = f.calls[1];
  assert.equal(patch.path,'/open-apis/im/v1/messages/om_sent');
  assert.equal(patch.method,'PATCH');
  assert.equal(patch.card.header.template,'green');
  assert.match(patch.body.content,/资料齐全/);
  assert.doesNotMatch(patch.body.content,/13812345678/);
  assert.deepEqual(f.events(id),['feishu_sent','feishu_patched']);
  const after = f.row(id);
  assert.equal(after.delivery_status,'sent');
  assert.equal(after.synced_card_version,3);
  assert.equal(after.target_card_version,3);
  assert.equal(after.lease_token,null);
  await f.service.stop();
  assert.deepEqual(f.service.health().scheduler.timers,[]);
});

test('统一外发矩阵 · 交办首发卡', async t => {
  const f = await fixture(t);
  for (const { label,post,expected } of deliveryMatrix) {
    const id = await f.dispatch();
    f.hooks.message = post;
    await f.tick();
    const row = f.row(id);
    assert.equal(row.delivery_status,expected === 'blocked' ? 'failed' : expected,label);
    if (expected === 'blocked') assert.deepEqual([row.last_error,row.next_attempt_at],
      ['PERMISSION_DENIED',Number.MAX_SAFE_INTEGER],label);
    f.advance(180000);
    await f.tick();
    assert.equal(f.calls.filter(c => c.body.uuid === row.send_uuid).length,expected === 'failed' ? 2 : 1,label);
  }
});

test('明确拒绝、限流、凭证过期、建连失败只用外层预算，复用 UUID，第三次停止', async t => {
  const f = await fixture(t);
  const id = await f.dispatch();
  f.hooks.message = () => Response.json({code:1},{status:422});
  await f.tick();
  const first = f.row(id);
  assert.equal(first.delivery_status,'failed');
  assert.equal(first.attempts,1);
  assert.ok(first.next_attempt_at>f.now());
  await f.tick();
  assert.equal(f.calls.length,1);
  f.advance(first.next_attempt_at-f.now());
  delete f.hooks.message;
  await f.tick();
  assert.deepEqual(f.calls.map(c=>c.body.uuid),[first.send_uuid,first.send_uuid]);
  assert.equal(f.row(id).delivery_status,'sent');

  for (const code of [400,429,404,401,'ENOTFOUND','ECONNREFUSED']) {
    const failed = await f.dispatch();
    f.hooks.message = () => {
      if (typeof code === 'number') return Response.json({code:1},{status:code});
      throw Object.assign(new Error('private'),{cause:{code}});
    };
    for (let i=1;i<=3;i++) {
      await f.tick();
      const row = f.row(failed);
      assert.equal(row.delivery_status,'failed',String(code));
      assert.equal(row.attempts,i);
      assert.equal(f.calls.filter(c=>c.body.uuid===row.send_uuid).length,i);
      f.advance(120000);
    }
    await f.tick();
    assert.equal(f.calls.filter(c=>c.body.uuid===f.row(failed).send_uuid).length,3);
    assert.equal(f.events(failed).at(-1),'feishu_failed');
  }
});

test('超时、中止、响应断连、成功响应缺合法回执均为 unknown，后续不重发', async t => {
  const f = await fixture(t);
  for (const code of ['TimeoutError','AbortError','ECONNRESET','UND_ERR_HEADERS_TIMEOUT','bad','empty','json','no-id','ambiguous']) {
    const id = await f.dispatch();
    f.hooks.message = () => {
      if (code==='bad') return Response.json({code:0,data:{message_id:'oc_wrong'}});
      if (code==='empty') return Response.json({code:0});
      if (code==='json') return new Response('broken');
      if (code==='no-id') return Response.json({code:1255001});
      if (code==='ambiguous') return Response.json({code:1,data:{message_id:'om_received'}},{status:503});
      throw Object.assign(new Error('secret'),{name:code,code});
    };
    await f.tick();
    f.advance(180000);
    await f.tick();
    const row = f.row(id);
    assert.equal(row.delivery_status,'unknown',code);
    assert.equal(row.message_id,null);
    assert.equal(row.lease_token,null);
    assert.doesNotMatch(row.last_error,/secret/);
    assert.deepEqual(f.events(id),['feishu_delivery_unknown']);
    assert.equal(f.calls.filter(c=>c.body.uuid===row.send_uuid).length,1);
  }
});

test('过期或无期限的 POST 租约停止重发，PATCH 租约可回收，旧租约迟到不能覆盖新结果', async t => {
  const f = await fixture(t);
  const post = await f.dispatch();
  const missing = await f.dispatch();
  const patch = await f.dispatch();
  f.update("UPDATE directive_feishu_cards SET delivery_status='sending',lease_token='stale',lease_until=?",f.now());
  f.update('UPDATE directive_feishu_cards SET lease_until=NULL WHERE directive_id=?',missing);
  f.update("UPDATE directive_feishu_cards SET message_id='om_old',attempts=1 WHERE directive_id=?",patch);
  await f.tick();
  await f.tick();
  for (const id of [post,missing]) {
    assert.equal(f.row(id).delivery_status,'unknown');
    assert.equal(f.row(id).lease_token,null);
    assert.deepEqual(f.events(id),['feishu_delivery_unknown']);
  }
  assert.equal(f.row(patch).synced_card_version,1);
  assert.deepEqual(f.calls.map(c=>c.method),['PATCH']);
  const late = await f.dispatch();
  f.hooks.message = async () => {
    f.advance(300000);
    await f.tick();
  };
  await f.tick();
  assert.equal(f.row(late).delivery_status,'unknown');
  assert.equal(f.row(late).message_id,null);
  assert.deepEqual(f.events(late),['feishu_delivery_unknown']);
  assert.equal(f.calls.length,2);
});

test('POST 在途完成或撤回，同一轮立即更新；PATCH 响应断连保持 sent 退避后重试', async t => {
  const f = await fixture(t);
  for (const completed of [true,false]) {
    const id = await f.dispatch();
    f.hooks.message = async ({method}) => {
      if (method==='POST') {
        if (completed) await f.sales('/'+id+'/complete',{expectedVersion:2,receiptText:'已完成内部核实'});
        else await f.boss('/'+id+'/cancel',{expectedVersion:2});
      } else if (!completed) throw Object.assign(Error(),{code:'ECONNRESET'});
    };
    await f.tick();
    assert.deepEqual(f.calls.slice(-2).map(c=>c.method),['POST','PATCH']);
    assert.equal(f.calls.at(-1).card.header.template,completed?'green':'grey');
    const row = f.row(id);
    assert.equal(row.delivery_status,'sent');
    assert.equal(row.target_card_version,2);
    assert.equal(row.synced_card_version,completed?2:1);
    if (!completed) {
      assert.equal(row.attempts,2);
      assert.ok(row.next_attempt_at>f.now());
      await f.tick();
      assert.equal(f.calls.length,4);
      delete f.hooks.message;
      f.advance(row.next_attempt_at-f.now());
      await f.tick();
      assert.equal(f.calls.at(-1).method,'PATCH');
      assert.deepEqual(f.events(id),['feishu_sent','feishu_patch_failed','feishu_patched']);
      assert.equal(f.row(id).synced_card_version,2);
    }
  }
});

test('删户、转交、离职时停止待发，已发卡原地变灰且不泄露原任务', async t => {
  const f = await fixture(t);
  for (const action of ['delete','transfer','offboard']) {
    const customer = f.customer();
    const sent = await f.dispatch(customer);
    await f.tick();
    const pending = await f.dispatch(customer);
    const count = f.calls.length;
    if (action==='delete') f.update('DELETE FROM customers WHERE id=?',customer.contextId);
    if (action==='transfer') f.update("UPDATE customers SET owner_id='other' WHERE id=?",customer.contextId);
    if (action==='offboard') f.update("UPDATE people SET status='disabled' WHERE id=?",f.seller);
    f.advance(30000);
    await f.tick();
    await f.tick();
    assert.equal(f.row(pending).delivery_status,'failed');
    assert.equal(f.calls.length,count+1);
    assert.equal(f.calls.at(-1).method,'PATCH');
    assert.equal(f.calls.at(-1).card.header.template,'grey');
    assert.doesNotMatch(f.calls.at(-1).body.content,/核实资料|核对内部记录|open_url/);
    assert.equal(f.row(sent).synced_card_version,2);
  }
});

test('未配置应用、非法 open_id 和等待令牌时映射撤销，均不投递', async t => {
  const unconfigured = await fixture(t,{configured:false});
  assert.equal(unconfigured.row(await unconfigured.dispatch()).delivery_status,'unmapped');
  await unconfigured.tick();
  assert.deepEqual(unconfigured.auth,[]);
  const f = await fixture(t);
  const map = openId => f.update("UPDATE people_feishu SET open_id=? WHERE person_id=? AND app_id='sender'",openId,f.seller);
  map('oc_wrong');
  const bad = await f.dispatch();
  assert.equal(f.row(bad).delivery_status,'unmapped');
  assert.equal(f.row(bad).open_id,null);
  map('ou_target');
  const changed = await f.dispatch();
  f.hooks.token = () => map('ou_replaced');
  await f.tick();
  assert.equal(f.row(changed).delivery_status,'unmapped');
  assert.equal(f.row(changed).open_id,null);
  assert.deepEqual(f.events(changed),['feishu_unmapped']);
  assert.deepEqual(f.calls,[]);
});

test('开关关闭、沙箱与等待令牌时撤权，阻断投递', async t => {
  const disabled = await fixture(t,{enabled:false});
  assert.ok(!disabled.service.health().scheduler.timers.includes('directive-feishu-cards'));
  const sandbox = await fixture(t,{sandbox:true});
  await sandbox.dispatch();
  const f = await fixture(t);
  const id = await f.dispatch();
  f.env.DSH_BOSS_DIRECTIVES='0';
  for (const item of [disabled,sandbox,f]) {
    await item.tick();
    assert.deepEqual([item.auth,item.calls],[[],[]]);
  }
  f.env.DSH_BOSS_DIRECTIVES='1';
  f.hooks.token = () => f.update('UPDATE people SET sales_epoch=sales_epoch+1 WHERE id=?',f.seller);
  await f.tick();
  assert.equal(f.row(id).delivery_status,'failed');
  assert.deepEqual(f.calls,[]);
});

test('确认写幂等记录失败，指令、事件及队列一同回滚', async t => {
  const f = await fixture(t,{mapped:false});
  const id = await f.draft();
  f.update(`CREATE TRIGGER fail_confirmation BEFORE INSERT ON directive_idempotency
    WHEN NEW.op_type='confirm' BEGIN SELECT RAISE(ABORT,'rollback'); END`);
  await f.boss('/'+id+'/confirm',{expectedVersion:1},503);
  assert.equal(f.row(id),undefined);
  assert.deepEqual(f.events(id),[]);
  assert.equal((await f.boss('')).items[0].status,'draft');
  assert.deepEqual((await f.sales()).items,[]);
});

test('接单 PATCH 在途又完成时刷新最新版本，更新失败达到总计数 6 后停止', async t => {
  const f = await fixture(t);
  const id = await f.dispatch();
  await f.tick();
  await f.sales('/'+id+'/accept',{expectedVersion:2});
  f.hooks.message = async () => {
    delete f.hooks.message;
    await f.sales('/'+id+'/complete',{expectedVersion:3,receiptText:'已复核所有信息'});
  };
  await f.tick();
  assert.deepEqual(f.calls.map(c=>[c.method,c.card.header.template]),[['POST','blue'],['PATCH','blue'],['PATCH','green']]);
  assert.equal(f.row(id).synced_card_version,3);
  const stuck = await f.dispatch();
  await f.tick();
  await f.boss('/'+stuck+'/cancel',{expectedVersion:2});
  f.hooks.message = () => Response.json({code:1},{status:503});
  for (let n=0;n<7;n++) {
    await f.tick();
    f.advance(600000);
  }
  const row = f.row(stuck);
  assert.equal(row.attempts,6);
  assert.equal(row.delivery_status,'sent');
  assert.equal(row.synced_card_version,1);
  assert.equal(row.target_card_version,2);
  assert.equal(f.events(stuck).filter(e=>e==='feishu_patch_failed').length,5);
  assert.equal(f.calls.length,9);
});
