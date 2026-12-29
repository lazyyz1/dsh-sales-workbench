import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { setup, openOffice, login, send, check, json, origin } from './fixtures/boss-gateway.mjs';
import { createMobileSessions } from '../sales-inbox/modules/auth/mobile-sessions.mjs';
import { manualCustomerId } from '../sales-inbox/customer-keys.mjs';

const bossPath = '/api/boss-board/v1/directives';
const salesPath = '/sales/m-api/directives';
const receiptText = '已核对完毕，资料齐全。';
const follow = { actionType:'customer_followup', channel:'wechat' };

async function fixture(t) {
  const f = await setup(t, {team:true});
  const { accounts, office, storage, now, env } = f;
  const gateway = await openOffice(f);
  const sessions = createMobileSessions({ accounts, storage, now });
  function person(name, role) {
    const { id } = accounts.directory.login({ userId:name, name, appId:'app', openId:'ou_' + name, tenantKey:'tenant' });
    office.employeeRoles[id] = role;
    return id;
  }
  const bossB = person('bossB',{boss:'boss', sales:'admin'});
  const seller = person('seller',{sales:'sales'});
  const other = person('other',{sales:'sales'});
  office.salesGovernance = { tenantKey:'tenant' };
  office.singleReception = { enabled:true, employeeIds:[seller,other] };
  Object.assign(env,{ DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_DIRECTIVES_EMPLOYEES:[f.id,bossB].join(',') });
  const host = new URL(origin).host;
  const call = (base, root, cookie, token) => (path='', body, status=200, code) => {
    const method = body === undefined ? 'GET' : root === bossPath && /^\/DIR-[a-f0-9]+$/.test(path) ? 'PATCH' : 'POST';
    return check(send(base, root+path, cookie, { method, body:JSON.stringify(body),
      headers:{host, ...(token && {authorization:'Bearer ' + token}), ...(body && {origin,...json})} }),status,code);
  };
  const boss = call(gateway.url,bossPath,f.cookie);
  const second = call(gateway.url,bossPath,login(accounts,'bossB'));
  const phone = (id,sessionKind='sales_feishu',options={}) => call(f.teamUrl,salesPath,null,
    sessions.issue(id,{sessionKind,...options}).token);
  const mobile = phone(seller);
  const pcCookie = login(accounts,'seller');
  const pcKey = accounts.teamSession(pcCookie,'app','tenant').key;
  const pcToken = sessions.issue(seller,{sessionKind:'sales_pc',origin:'pc',pcSessionKey:pcKey,parentToken:pcCookie.split('=')[1]}).token;
  const pc = call(gateway.url,salesPath,pcCookie,pcToken);
  let seq = 0;
  const key = () => 'request-' + ++seq;
  const input = (data={}) => ({ idempotencyKey:key(), assigneePersonId:seller, actionType:'internal_check',
    title:'核实资料', instruction:'请核对内部记录', ...data });
  const draft = async data => (await boss('/draft',input(data))).directive;
  const change = (expectedVersion,extra) => ({expectedVersion,idempotencyKey:key(),...extra});
  const dispatch = async data => {
    const { id } = await draft(data);
    return (await boss('/'+id+'/confirm',change(1))).directive;
  };
  const customer = (extra={}) => {
    const id = manualCustomerId();
    storage.insertCustomer({id, name:'客户13800000000', owner:{id:seller}, tenantKey:'tenant', manualEntry:{origin:'manual'},
      crmV2:{}, events:[], ...extra});
    return { contextKind:'sales.customer', contextId:id };
  };
  const sql = (statement,...args) => storage.read(db => db.prepare(statement).all(...args));
  const update = (statement,...args) => storage.transaction(() => storage.read(db => db.prepare(statement).run(...args)));
  return { ...f, gateway, seller, other, boss, second, mobile, pc, phone, pcCookie, pcToken, key,
    draft, change, dispatch, customer, sql, update, input };
}

test('双网关离线闭环：老板编辑确认，电脑、飞书 H5、企微 H5 凭各自会话读取并办理', async t => {
  const f = await fixture(t);
  const draft = await f.draft({ ...f.customer(), ...follow });
  assert.match(draft.id,/^DIR-[a-f0-9]{24}$/);
  assert.equal(draft.contextLabel,'客户***');
  assert.equal(draft.confirmedAt,null);
  assert.equal(draft.status,'draft');
  const path = '/' + draft.id;
  const edit = await f.boss(path,f.change(1,{ priority:'high',dueAt:f.now()-1 }));
  assert.equal(edit.directive.version,2);
  const sent = (await f.boss(path+'/confirm',f.change(2))).directive;
  assert.equal(sent.status,'dispatched');
  assert.equal(sent.cardVersion,1);
  assert.ok(sent.confirmedAt && sent.overdue);
  for (const read of [f.pc,f.mobile]) {
    const {items:[item]} = await read();
    assert.equal(item.id,draft.id);
    assert.equal(item.priority,'high');
    assert.equal(item.actionLinks.desktopHref,'/sales/team?directive='+draft.id);
    assert.equal(item.actionLinks.mobileHref,'/sales/m/#directives/'+draft.id);
    assert.equal(item.actionLinks.customer.webHref,'/sales/team?customer='+draft.contextId);
    assert.equal('conversationId' in item,false);
  }
  const accepted = (await f.pc(path+'/accept',f.change(3))).directive;
  assert.equal(accepted.status,'accepted');
  f.accounts.directory.bind(f.seller,{corpId:'wwTest',userId:'seller',name:'seller'});
  const wecom = f.phone(f.seller,'sales_wecom',{corpId:'wwTest',userId:'seller'});
  assert.equal((await wecom()).items[0].status,'accepted');
  const done = (await wecom(path+'/complete',f.change(4,{receiptText:'  '+receiptText+' '}))).directive;
  assert.equal(done.cardVersion,3);
  assert.equal(done.overdue,false);
  const [item] = (await f.boss('?status=completed')).items;
  assert.equal(item.receiptText,receiptText);
  assert.equal(item.status,'completed');
  assert.deepEqual(f.sql('SELECT * FROM directive_feishu_cards').map(r=>[r.delivery_status,r.message_id]),[['unmapped',null]]);
  assert.equal(f.gateway.harnessCalls(),0);
});

test('零草稿泄露，按发起人、执行人、会话种类、任期和开关隔离', async t => {
  const f = await fixture(t);
  const {id} = await f.draft();
  const path = '/'+id;
  assert.deepEqual((await f.second()).items,[]);
  for (const suffix of ['', '/confirm','/cancel'])
    await f.second(path+suffix,f.change(1),404,'DIRECTIVE_NOT_FOUND');
  assert.deepEqual((await f.mobile()).items,[]);
  await f.pc(path+'/accept',f.change(1),404,'DIRECTIVE_NOT_FOUND');
  const cancelled = (await f.boss(path+'/cancel',f.change(1))).directive;
  assert.equal(cancelled.confirmedAt,null);
  assert.equal(cancelled.cardVersion,0);
  assert.deepEqual((await f.pc('?status=cancelled')).items,[]);
  await f.mobile(path+'/complete',f.change(2,{receiptText}),404,'DIRECTIVE_NOT_FOUND');
  const sent = await f.dispatch();
  assert.equal(sent.actionLinks.customer,undefined);
  const other = f.phone(f.other);
  assert.deepEqual((await other()).items,[]);
  for (const op of ['accept','complete'])
    await other('/'+sent.id+'/'+op,f.change(2,op === 'complete' ? {receiptText} : {}),404,'DIRECTIVE_NOT_FOUND');
  const impostor = f.phone(f.id,'boss_feishu');
  await impostor('',undefined,403,'MOBILE_SCOPE_FORBIDDEN');
  await impostor('/'+sent.id+'/accept',f.change(2),403,'MOBILE_SCOPE_FORBIDDEN');
  await f.mobile('?assigneePersonId='+f.other,undefined,400);
  await f.boss('?teamId=other',undefined,400);
  const headers = { authorization:'Bearer '+f.pcToken };
  await check(send(f.gateway.url,salesPath,f.cookie,{headers}),403);
  await check(send(f.teamUrl,salesPath,null,{headers:{...headers,host:new URL(origin).host}}),403);
  f.env.DSH_BOSS_DIRECTIVES_EMPLOYEES = '';
  await f.boss('',undefined,404);
  assert.deepEqual((await f.pc()).items.map(d => d.id),[sent.id]);
  f.env.DSH_BOSS_DIRECTIVES = '0';
  await f.mobile('',undefined,404);
  await f.pc('/'+sent.id+'/accept',f.change(2),404);
  assert.equal(f.sql('SELECT status FROM directives WHERE id=?',sent.id)[0].status,'dispatched');
});

test('交办列表在单次快照只准备一次画像查询，逐条查客户并复验联系限制和主责', async t => {
  const f = await fixture(t);
  const a = f.customer(), b = f.customer(), moved = f.customer();
  const first = await f.dispatch(a);
  const second = await f.dispatch(b);
  const third = await f.dispatch(a);
  await f.dispatch(moved);
  f.update("UPDATE customers SET body=json_set(body,'$.contactRestricted',1) WHERE id=?", b.contextId);
  f.update('UPDATE customers SET owner_id=? WHERE id=?', f.other, moved.contextId);
  const prepare = DatabaseSync.prototype.prepare;
  const queries = [];
  t.mock.method(DatabaseSync.prototype, 'prepare', function(sql, ...args) {
    const stmt = prepare.call(this, sql, ...args);
    if (sql === "SELECT body FROM documents WHERE namespace='sales-grade-suggestions' AND key=?")
      queries.push(t.mock.method(stmt, 'get'));
    return stmt;
  });
  for (const read of [f.pc, f.mobile]) {
    const { items } = await read();
    assert.deepEqual(new Map(items.map(item => [item.id, item.restrictionSnapshot.fullDnd])),
      new Map([[first.id, false], [second.id, true], [third.id, false]]));
    assert.equal(queries.length, 1);
    assert.deepEqual(queries.pop().mock.calls.map(call => call.arguments[0]).sort(),
      [a.contextId, a.contextId, b.contextId].sort());
  }
});

test('核验主责、租户、全面勿扰、旧 D 级、拒电和伪装成核查的对客指令，确认时重新判断', async t => {
  const f = await fixture(t);
  const deny = (data,code) => f.boss('/draft',f.input(data),409,code);
  await deny({assigneePersonId:'unclaimed-1'},'DIRECTIVE_ASSIGNEE_INVALID');
  for (const data of [{tenantKey:'foreign'},{owner:{id:f.other}},{deleted:true},{wecom:{removed:1}}])
    await deny(f.customer(data),'DIRECTIVE_CONTEXT_INVALID');
  for (const data of [{contactRestricted:1},{crmV2:{contactRestricted:true}},{grade:'D'},{contactRestriction:'请不要再联系我'}]) {
    const ctx = f.customer(data);
    await deny({...ctx,...follow},'DIRECTIVE_DND_BLOCKS_FOLLOWUP');
    const d = await f.draft(ctx);
    assert.equal(d.restrictionSnapshot.fullDnd,true);
    assert.ok(d.restrictionSnapshot.warnings.length);
    const path = '/'+d.id+'/confirm';
    await f.boss(path,f.change(1),409,'DIRECTIVE_DND_ACK_REQUIRED');
    const {directive} = await f.boss(path,f.change(1,{ackContactRestricted:true}));
    assert.equal(directive.status,'dispatched');
    assert.equal(directive.actionLinks.customer,undefined);
  }
  const ctx = f.customer({contactRestriction:'不要打电话'});
  await deny({...ctx,...follow,channel:'phone'},'DIRECTIVE_CHANNEL_BLOCKED');
  await deny({...ctx,...follow,instruction:'请打电话邀约'},'DIRECTIVE_CHANNEL_BLOCKED');
  await deny({...ctx,instruction:'请回电'},'DIRECTIVE_CHANNEL_BLOCKED');
  await f.boss('/draft',f.input({...ctx,channel:'wechat'}),400,'INVALID_ARGUMENT');
  const d = await f.draft({...ctx,...follow});
  assert.deepEqual(d.restrictionSnapshot.blockedChannels,['phone']);
  f.update("UPDATE customers SET body=json_set(body,'$.contactRestricted',1) WHERE id=?",ctx.contextId);
  await f.boss('/'+d.id+'/confirm',f.change(1,{ackContactRestricted:true}),409,'DIRECTIVE_DND_BLOCKS_FOLLOWUP');
  const pending = await f.draft(ctx);
  f.update('UPDATE customers SET owner_id=? WHERE id=?',f.other,ctx.contextId);
  await f.boss('/'+pending.id+'/confirm',f.change(1,{ackContactRestricted:true}),409,'DIRECTIVE_CONTEXT_INVALID');
});

function checkCancelled(f,id,reason) {
  const [d] = f.sql('SELECT * FROM directives WHERE id=?',id);
  assert.equal(d.status,'cancelled');
  assert.equal(d.assignee_person_id,f.seller);
  assert.equal(d.cancel_reason,reason);
  assert.ok(d.cancelled_at && d.updated_at === d.cancelled_at);
  assert.equal(d.version,d.accepted_at ? 4 : 3);
  assert.equal(d.card_version,d.version-1);
  const events = f.sql("SELECT * FROM directive_events WHERE directive_id=? AND actor_type='system' AND event_type='cancelled'",id);
  assert.equal(events.length,1);
  assert.equal(JSON.parse(events[0].detail_json).reason,reason);
}

test('转交、出池、软删、硬删和全面勿扰自动取消，停待发、推进已发卡片，保留历史且不转派', async t => {
  const f = await fixture(t);
  const cases = [
    ['DELETE FROM customers','customer_deleted'],
    ["UPDATE customers SET body=json_set(body,'$.deleted',1)",'customer_deleted'],
    ["UPDATE customers SET body=json_set(body,'$.wecom.removed',1)",'pool_exited'],
    ["UPDATE customers SET owner_id='new-owner'",'customer_transferred'],
    ["UPDATE customers SET body=json_set(body,'$.crmV2.contactRestricted',1)",'dnd_restricted'],
    ["UPDATE customers SET body=json_set(body,'$.grade','D')",'dnd_restricted'],
    ["UPDATE customers SET body=json_set(body,'$.grade',json_object('official','D'))",'dnd_restricted'],
    ["UPDATE customers SET body=json_set(body,'$.contactRestriction','请不要再联系我')",'dnd_restricted'],
  ];
  for (const [sql,reason] of cases) {
    const ctx = f.customer();
    const d = await f.dispatch({...ctx,...follow});
    const internal = await f.dispatch(ctx);
    await f.mobile('/'+d.id+'/accept',f.change(2));
    for (const status of ['pending','sent']) f.update(`INSERT INTO directive_feishu_cards
      (directive_id,tenant_key,app_id,assignee_person_id,assignee_epoch,send_uuid,delivery_status,
      target_card_version,synced_card_version,next_attempt_at,updated_at)
      SELECT id,tenant_key,?,assignee_person_id,assignee_epoch,?,?,2,1,0,0 FROM directives WHERE id=?`,status,status,status,d.id);
    f.update(sql+' WHERE id=?',ctx.contextId);
    checkCancelled(f,d.id,reason);
    if (reason !== 'dnd_restricted') checkCancelled(f,internal.id,reason);
    else assert.equal(f.sql('SELECT status FROM directives WHERE id=?',internal.id)[0].status,'dispatched');
    const [unmapped,stopped,sent] = f.sql('SELECT * FROM directive_feishu_cards WHERE directive_id=? ORDER BY app_id',d.id);
    assert.equal(unmapped.delivery_status,'unmapped');
    assert.equal(stopped.delivery_status,'failed');
    assert.equal(sent.delivery_status,'sent');
    assert.equal(sent.target_card_version,3);
    assert.equal(sent.synced_card_version,1);
  }
  assert.deepEqual((await f.phone(f.other)()).items,[]);
  const ctx = f.customer();
  f.update("INSERT INTO brain_conversations (id,tenant_key,person_id,sales_epoch,auth_version,title,created_at,updated_at,expires_at) VALUES ('conv','tenant',?,0,'version','title',0,0,?)",f.id,f.now()+60000);
  const sent = await f.dispatch({...ctx,conversationId:'conv'});
  f.update("DELETE FROM brain_conversations WHERE id='conv'");
  assert.equal(f.sql('SELECT status FROM directives WHERE id=?',sent.id)[0].status,'dispatched');
  await f.mobile('/'+sent.id+'/complete',f.change(2,{receiptText}));
  f.update('DELETE FROM customers WHERE id=?',ctx.contextId);
  assert.equal(f.sql('SELECT status FROM directives WHERE id=?',sent.id)[0].status,'completed');
});

test('离职、撤销销售资格、名册停用、任期及租户变化即时触发系统取消', async t => {
  const f = await fixture(t);
  for (const assignment of ["status='disabled'",'sales_removed=1','roster_dismissed=1',
    'sales_epoch=sales_epoch+1',"feishu_tenant='elsewhere'"]) {
    const d = await f.dispatch();
    const [before] = f.sql('SELECT * FROM people WHERE id=?',f.seller);
    f.update('UPDATE people SET '+assignment+' WHERE id=?',f.seller);
    checkCancelled(f,d.id,'assignee_offboarded');
    f.update('UPDATE people SET status=?,sales_removed=0,roster_dismissed=0,sales_epoch=?,feishu_tenant=? WHERE id=?',
      before.status,before.sales_epoch,before.feishu_tenant,f.seller);
  }
});

test('全操作同参重放、异参拒绝、错版本、回执边界和完成终态', async t => {
  const f = await fixture(t);
  async function apply(call,path,body,changed) {
    if (body.expectedVersion) await call(path,{...body,expectedVersion:99},409,'DIRECTIVE_VERSION_CONFLICT');
    const first = await call(path,body);
    assert.deepEqual(await call(path,Object.fromEntries(Object.entries(body).reverse())),first);
    await call(path,{...body,...changed},409,'IDEMPOTENCY_CONFLICT');
    return first.directive;
  }
  const d = await apply(f.boss,'/draft',f.input(),{title:'不同内容'});
  const path = '/'+d.id;
  await apply(f.boss,path,f.change(1,{title:'修订'}),{title:'再修订'});
  await apply(f.boss,path+'/confirm',f.change(2),{ackContactRestricted:true});
  await apply(f.pc,path+'/accept',f.change(3),{expectedVersion:2});
  for (const receiptText of [undefined,'   四个汉字   ','🧾'.repeat(501)])
    await f.mobile(path+'/complete',f.change(4,{receiptText}),400,'DIRECTIVE_RECEIPT_REQUIRED');
  await apply(f.mobile,path+'/complete',f.change(4,{receiptText}),{receiptText:'已经重新核对'});
  await f.boss(path+'/cancel',f.change(5),409,'DIRECTIVE_INVALID_STATE');
  const other = await f.dispatch();
  await apply(f.boss,'/'+other.id+'/cancel',f.change(2),{expectedVersion:1});
  assert.equal(f.sql("SELECT * FROM directive_events WHERE event_type<>'feishu_unmapped'").length,8);
  assert.equal(f.sql("SELECT * FROM directive_events WHERE event_type='feishu_unmapped'").length,2);
  assert.equal(f.sql('SELECT * FROM directive_idempotency').length,8);
});

test('两端同版本并发接单只有一个成功，重放同键不重复记账', async t => {
  const f = await fixture(t);
  const d = await f.dispatch();
  const path = '/'+d.id+'/accept';
  const results = await Promise.all([f.gateway.url,f.teamUrl].map(base => send(base,salesPath+path,f.pcCookie,{
    method:'POST',headers:{origin,...json,host:new URL(origin).host,authorization:'Bearer '+f.pcToken},body:JSON.stringify(f.change(2)),
  })));
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal(JSON.parse(results.find(r=>r.status===409).text).code,'DIRECTIVE_VERSION_CONFLICT');
  const body = f.change(3,{receiptText});
  const [a,b] = await Promise.all([f.mobile('/'+d.id+'/complete',body),f.pc('/'+d.id+'/complete',body)]);
  assert.deepEqual(a,b);
  assert.equal(f.sql("SELECT * FROM directive_events WHERE event_type<>'feishu_unmapped'").length,4);
  assert.equal(f.sql("SELECT * FROM directive_events WHERE event_type='feishu_unmapped'").length,1);
});

test('办公网关热缓存不能替代即时鉴权，双网关拒绝伪造来源、重复 Cookie 及超限正文', async t => {
  const f = await fixture(t);
  const d = await f.dispatch();
  const body = JSON.stringify(f.change(2));
  for (const base of [f.gateway.url,f.teamUrl]) {
    const path = salesPath+'/'+d.id+'/accept';
    const call = (headers,data=body) => send(base,path,f.pcCookie,{method:'POST',body:data,
      headers:{...json,authorization:'Bearer '+f.pcToken,host:new URL(origin).host,...headers}});
    for (const headers of [{},{origin:'null'},{origin:'https://other.invalid'},{origin,'sec-fetch-site':'cross-site'},
      {origin,cookie:f.pcCookie+'; '+f.pcCookie}]) await check(call(headers),403);
    await check(call({origin},body.padEnd(16385)),413);
  }
  const health = () => send(f.gateway.url,'/office-healthz',f.cookie);
  assert.equal((await health()).status,200);
  await f.pc();
  await f.service.stop();
  assert.equal((await health()).status,200);
  await f.boss('',undefined,503,'UPSTREAM_UNAVAILABLE');
  await f.pc('',undefined,503,'UPSTREAM_UNAVAILABLE');
  assert.equal(f.gateway.harnessCalls(),0);
});

test('事务末尾写幂等记录失败时，状态、审计和卡片目标版本全部回滚，原键可以重试', async t => {
  const f = await fixture(t);
  const d = await f.dispatch();
  f.update(`INSERT INTO directive_feishu_cards
    (directive_id,tenant_key,app_id,assignee_person_id,assignee_epoch,send_uuid,delivery_status,next_attempt_at,updated_at)
    SELECT id,tenant_key,'app',assignee_person_id,assignee_epoch,'send','pending',0,0 FROM directives WHERE id=?`,d.id);
  f.update(`CREATE TRIGGER simulate_failure BEFORE INSERT ON directive_idempotency
    WHEN NEW.op_type='cancel' BEGIN SELECT RAISE(ABORT,'test rollback'); END`);
  const body = f.change(2);
  await f.boss('/'+d.id+'/cancel',body,503);
  assert.equal(f.sql('SELECT status FROM directives')[0].status,'dispatched');
  assert.deepEqual(f.sql('SELECT event_type FROM directive_events ORDER BY id').map(r=>r.event_type),
    ['created','dispatched','feishu_unmapped']);
  assert.equal(f.sql('SELECT * FROM directive_idempotency').length,2);
  const [card] = f.sql("SELECT * FROM directive_feishu_cards WHERE app_id='app'");
  assert.equal(card.delivery_status,'pending');
  assert.equal(card.target_card_version,1);
  f.update('DROP TRIGGER simulate_failure');
  await f.boss('/'+d.id+'/cancel',body);
  assert.equal((await f.pc('?status=cancelled')).items[0].id,d.id);
  assert.equal(f.sql("SELECT delivery_status FROM directive_feishu_cards WHERE app_id='app'")[0].delivery_status,'failed');
});
