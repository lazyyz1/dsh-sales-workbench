import assert from 'node:assert/strict';
import test from 'node:test';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { storePurchases } from '../sales-inbox/purchase-grading.mjs';
import { initialPurchaseMessages, responsesFor, workbenchProduct, course } from './fixtures/purchase-acceptance.mjs';

import { suggestPlans } from '../sales-inbox/modules/mobile-api/plan-suggestions.mjs';
import { projectPlans } from '../sales-inbox/modules/mobile-api/followup-plan-logic.mjs';

const queue = 'customers/followups';
const detail = id => 'customers/' + id + '/followups';
const today = '2026-12-10';
const call = { title: '回访报名问题', kind: 'call', day: today, start: '10:30', leadMinutes: 10 };
const create = (requestId, values = {}) => ({ action: 'create', requestId, ...call, ...values });
const change = ({ id, version }, requestId, action, values = {}) => ({ id, version, requestId, action, ...values });
const submit = (f, id, body, status = 200) => f.http(detail(id), { body, status });
const itemById = (page, id) => page.items.find(item => item.id === id);
const created = page => itemById(page, page.changedId);

test('真实路由绑定本人计划、按请求重试，未接通和未谈完都不写首联、评级和客户版本', async t => {
  const f = fixture(t);
  const original = f.customer('alpha');
  const cmd = create('one');
  const saved = await submit(f, 'alpha', cmd);
  const item = created(saved);
  assert.deepEqual([item.title,item.state,item.bucket,item.version,item.remindAt], [call.title,'open','soon',1,'2026-12-10T02:20:00.000Z']);
  const replay = await submit(f, 'alpha', cmd);
  assert.equal(replay.replayed, true);
  assert.equal(replay.items.length, 1);
  assert.equal((await submit(f, 'alpha', { ...cmd, title: '不一样' }, 409)).code, 'IDEMPOTENCY_KEY_REUSED');
  await submit(f, 'alpha', change(item,'bad','result',{ result: 'sent' }), 400);
  const miss = created(await submit(f, 'alpha', change(item,'miss','result',{ result: 'miss' })));
  assert.deepEqual([miss.state,miss.result,miss.version,miss.remindAt], ['retry','miss',2,undefined]);
  assert.equal(miss.lastAttemptAt, new Date(f.now()).toISOString());
  assert.equal(miss.lastConnectedAt, undefined);
  const repeated = created(await submit(f, 'alpha', change(item, 'miss', 'result', { result: 'miss' })));
  assert.equal(repeated.attemptCount, 1);
  assert.equal((await submit(f, 'alpha', change(item,'stale','result',{ result: 'talked' }), 409)).code, 'VERSION_CONFLICT');
  const partial = created(await submit(f,'alpha', change(miss,'partial','result',{ result: 'partial' })));
  assert.equal(partial.state,'retry');
  assert.equal(partial.attemptCount, 2);
  assert.equal(partial.lastConnectedAt, new Date(f.now()).toISOString());
  const next = created(await submit(f,'alpha', change(partial,'next','retry',{ title: '核对后续安排', kind: 'check', day: today })));
  assert.equal(next.bucket, 'free');
  const paused = created(await submit(f,'alpha', change(next,'hold','pause')));
  assert.equal(paused.holdCode, 'manual');
  const resumed = created(await submit(f,'alpha', change(paused,'resume','resume')));
  assert.equal(resumed.state,'open');
  const done = created(await submit(f,'alpha', change(resumed,'done','result',{ result: 'checked' })));
  assert.equal(done.state,'done');
  assert.equal((await f.http(queue + '?bucket=done')).counts.done, 1);
  assert.deepEqual(f.storage.getCustomer('alpha'), original);
  assert.equal((await submit(f, 'alpha', cmd)).items[0].state, 'done');
  f.advance(14 * 3600000);
  assert.equal((await f.http(queue)).counts.done,0);
  assert.equal((await f.http(detail('alpha'))).items[0].state,'done');
});

test('分钟边界、提前和到点提醒、跨客户重叠、无提醒和所有权过滤', async t => {
  const f = fixture(t);
  for (const id of ['one','two','three']) f.customer(id);
  f.customer('other',f.manager,{ nextStep: '不能看到', nextAt: today });
  const a = created(await submit(f,'one',create('a',{ start:'11:01', end:'11:15', leadMinutes:15 })));
  await submit(f,'two',create('b',{ start:'11:15', leadMinutes:0 }));
  await submit(f,'three',create('c',{ start:'11:16', leadMinutes:null }));
  await submit(f,'one',create('d',{ start:null, leadMinutes:null }));
  const page = await f.http(queue);
  assert.deepEqual(page.counts,{ active:4,people:3,soon:0,late:0,later:3,free:1,review:0,retry:0,future:0,hold:0,done:0,conflict:2 });
  assert.deepEqual(page.due, { count:0, first:null });
  assert.equal(page.nextChangeAt,'2026-12-10T02:01:00.000Z');
  assert.equal(itemById(page,a.id).conflictCount,2);
  const conflicts = await f.http(queue + '?bucket=conflict&visible=one,other,three');
  assert.equal(conflicts.items.length,2);
  assert.deepEqual(Object.keys(conflicts.summaryByCustomer).sort(),['one','three']);
  assert.equal(conflicts.summaryByCustomer.one.count,2);
  assert.equal(conflicts.summaryByCustomer.one.first.id,a.id);
  assert.equal(conflicts.summaryByCustomer.one.first.customerName,undefined);
  await f.http(queue + '?visible=' + Array(51).fill('one').join(','),{status:400});
  assert.equal(itemById(await f.http(detail('one')),a.id).conflictCount,2);
  f.advance(60000);
  const step = await f.http(queue + '?bucket=late&limit=1');
  assert.equal(step.counts.soon,1);
  assert.equal(step.items.length,0);
  f.advance(45 * 60000);
  const hidden = await f.http(queue + '?bucket=review&q=unrelated&kind=check');
  assert.equal(hidden.counts.active,0);
  assert.equal(hidden.due.count,1);
  assert.equal(hidden.due.first.id,a.id);
  f.advance(29 * 60000 + 59999);
  assert.equal((await f.http(queue)).due.count,2);
  f.advance(1);
  const ended = await f.http(queue);
  assert.equal(ended.counts.late,2);
  assert.equal(ended.counts.conflict,0);
  assert.equal(ended.due.count,0);
});

test('旧入口只读，参数、游标和未授权访问受限', async t => {
  const f = fixture(t);
  f.customer('one',f.seller,{ nextAt: today, nextStep:'旧入口' });
  f.customer('two',f.seller,{ nextAt: today, nextStep:'另外' });
  const [old] = (await f.http(detail('one'))).items;
  assert.deepEqual([old.origin,old.readOnly,old.title],['legacy',true,'旧入口']);
  await submit(f,'one', change(old,'bad','cancel'),409);
  await submit(f,'one',create('double',{ title:old.title, start:null, leadMinutes:null }),409);
  for (const row of [{ day:'2026-12-09' },{ day:'2026-12-32' },{ day:null },{ start:'09:60' },{ start:null, end:'11:00' },
    { end:'10:15' },{ title:'  ' },{ title:'a'.repeat(121) },{ requestId:'含空格 ' },{ kind:'custom' },
    { leadMinutes:1441 },{ leadMinutes:-1 },{ version:1 },{ origin:'legacy' },{ customerId:'two' }]) {
    await submit(f,'one',create('invalid',row),400);
  }
  const page = await f.http(queue + '?limit=1');
  const second = await f.http(queue + '?limit=1&cursor=' + page.nextCursor);
  assert.notEqual(page.items[0].id,second.items[0].id);
  assert.equal(second.nextCursor, null);
  for (const query of ['limit=51', 'q='+'x'.repeat(41),'bucket=people','bucket=cancel','ownerId=other','kind=call&kind=check',
    'limit=1&cursor=' + page.nextCursor + 'x', 'kind=paper&limit=1&cursor=' + page.nextCursor]) {
    await f.http(queue + '?' + query, {status:400});
  }
  assert.equal((await f.http(queue + '?q=' + encodeURIComponent('旧入口'))).counts.people,1);
});

test('同公司同事和老板只读并跨人留痕，转交后原负责人退回只读，跨租户完全不可见', async t => {
  const f = fixture(t, { env:{ DSH_SALES_READONLY_VIEWERS:'*' } });
  f.customer('one');
  f.customer('foreign',f.seller,{tenantKey:'other'});
  const cmd = create('once');
  await submit(f,'one',cmd);
  const peer = await f.http(detail('one'),{who:f.manager});
  assert.equal(peer.canEdit,false);
  assert.equal((await f.http(detail('one'),{who:f.manager,body:cmd,status:403})).code, 'READ_ONLY');
  const seen = await f.http(detail('one'),{who:f.boss});
  assert.equal(seen.canEdit,false);
  assert.equal((await f.http(detail('one'),{who:f.boss,body:cmd,status:403})).code, 'READ_ONLY');
  assert.equal((await f.http(queue,{who:f.boss})).counts.active,0);
  assert.equal((await f.http('view-audit',{who:f.admin})).items.filter(r=>r.viewerId===f.boss.id && r.resourceId==='followups').length,1);
  await f.http(detail('foreign'),{status:404});
  f.storage.updateCustomer('one',lead=>({...lead,owner:{ id:f.manager.id, name:f.manager.name }}));
  await submit(f,'one',cmd,403);
  assert.equal((await f.http(detail('one'))).canEdit,false);
  assert.equal((await f.http(queue)).items.length,0);
  assert.equal((await f.http(queue,{who:f.manager})).counts.active,1);
});

test('原 sales_pc 会话保留本人编辑权，撤销销售资格后旧票失权', async t => {
  const env = { DSH_SALES_READONLY_VIEWERS: '*' }, f = fixture(t,{env});
  const login = { tenantKey:'tenant',appId:'app',openId:'ou_pc',name:'pc',userId:'pc' };
  const manager = f.directory.login(login);
  f.write(db=>db.prepare('INSERT INTO people_access VALUES (?,?,?)').run(manager.id,'["sales_manager"]','[]'));
  f.customer('one', manager);
  const cookie = f.accounts.loginCompanyFeishu(login,login).headers.get('set-cookie').split(';')[0];
  const session = f.accounts.teamSession(cookie,login.appId,login.tenantKey);
  const {token,sessionKind} = f.core.mobileLogin.issuePcSession(session,cookie.split('=')[1]);
  assert.equal(sessionKind,'sales_pc');
  const path = '/sales/m-api/' + detail('one');
  const send = () => f.core.routes.get(routeFor(path).path)(new Request('https://offline.example' + path,{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(create('pc')),
  }));
  assert.equal((await send()).status,200);
  f.write(db=>db.prepare('UPDATE people SET sales_removed=1 WHERE id=?').run(manager.id));
  const revoked = await send();
  assert.equal(revoked.status,403);
  assert.equal((await revoked.json()).code,'MOBILE_SALES_REVOKED');
});

test('待确认的回电提前暴露冲突，采纳前不占时段也不计入待办', async t => {
  const f = fixture(t);
  f.customer('own');
  await submit(f, 'own', create('slot', { start: '15:30' }));
  const { id, append } = sourced(f, 'other-lead');
  append('appointment', '今天 15:30 到 16:00 之间给我打电话');
  const draft = (await f.http(detail(id))).items.find(row => row.kind === 'call');
  assert.equal(draft.overlapCount, 1);
  const before = (await f.http(queue)).counts;
  assert.deepEqual([before.active, before.conflict, before.review], [1, 0, 1]);
  const accepted = created(await submit(f, id, change(draft, 'accept-slot', 'accept')));
  assert.equal(accepted.conflictCount, 2);
  const after = (await f.http(queue)).counts;
  assert.deepEqual([after.active, after.conflict, after.review], [2, 2, 0]);
});

function sourced(f, name) {
  const id = weComCustomerId(f.corp,name);
  f.customer(id,f.seller,{ wecom:{corpId:f.corp,memberId:f.seller.name,externalId:name} });
  const store = createEvidenceStore(f.storage.open(),{now:f.now});
  const append = (key,content) => store.insertMessage({ id:key, tenantKey:'tenant',corpId:f.corp,customerId:id,
    source:'screenshot_vlm',batchId:key,direction:'incoming',content,occurredAt:f.now(),timeEstimated:false });
  const revoke = batchId => store.revokeByBatchId({tenantKey:'tenant',corpId:f.corp,customerId:id,batchId});
  return {id,append,revoke};
}

test('截图只产生建议，采纳、原文撤销、人工恢复和勿扰保证互不误触', async t => {
  const f = fixture(t);
  const {id,append,revoke} = sourced(f,'evidence');
  append('m1','今天下午三点打电话给我');
  const review = (await f.http(queue+'?bucket=review')).items[0];
  assert.deepEqual([review.state,review.start,review.kind],['review','15:00','call']);
  assert.equal((await f.http(queue)).counts.active,0);
  const task = created(await submit(f,id,change(review,'confirm','accept')));
  assert.equal(task.state,'open');
  assert.equal(revoke('m1'),1);
  const held = itemById(await f.http(detail(id)),task.id);
  assert.deepEqual([held.state,held.holdCode,held.quote],['hold','source',undefined]);
  const resume = created(await submit(f,id,change(held,'resume','resume')));
  assert.equal(resume.state,'open');
  append('m2','请不要再联系我');
  const stopped = await f.http(detail(id));
  assert.equal(stopped.restriction,'stop');
  assert.equal(stopped.items[0].holdCode,'stop');
  assert.equal((await f.http(queue)).counts.active,0);
  await submit(f,id,create('blocked'),409);
  await submit(f,id,change(stopped.items[0],'blocked2','resume'),409);
  await submit(f,id,change(stopped.items[0],'cancel','cancel'));
  assert.equal((await f.http(queue)).counts.hold,0);
});

test('逾期已采纳任务保持原时间，明确改约冻结原计划并防止旧版本写入', async t => {
  const f = fixture(t);
  const {id,append} = sourced(f,'reschedule');
  append('s1','今天上午10:01给我打电话');
  const review = (await f.http(detail(id))).items[0];
  const original = created(await submit(f,id,change(review,'take','accept')));
  f.advance(120000);
  const late = itemById(await f.http(detail(id)),original.id);
  assert.deepEqual([late.kind,late.start,late.state,late.bucket],['call','10:01','open','late']);
  append('s2','电话改到明天下午三点');
  const changed = await f.http(detail(id));
  const held = itemById(changed,original.id);
  assert.equal(held.holdCode,'change');
  assert.notEqual(held.version,original.version);
  await submit(f,id,change(original,'stale','cancel'),409);
  const pending = changed.items.find(item=>item.state==='review');
  assert.equal(pending.change,'reschedule');
  await submit(f,id,change(pending,'changed','accept',{start:'15:10'}),400);
  const accepted = await submit(f,id,change(pending,'confirmed','accept',{start:'15:10',reason:'客户电话确认'}));
  assert.equal(created(accepted).state,'open');
  assert.equal(itemById(accepted,held.id).state,'hold');
  assert.equal((await f.http(queue)).counts.future,1);
  assert.equal((await f.http(queue)).counts.hold,1);
});

test('超过建议窗口的限制和依据不失效，手动暂停不会随限制消失而恢复', async t => {
  const f = fixture(t);
  const {id,append,revoke} = sourced(f,'history');
  append('prior','今天下午三点打电话');
  const review = (await f.http(detail(id))).items[0];
  const accepted = created(await submit(f,id,change(review,'take','accept')));
  const paused = created(await submit(f,id,change(accepted,'manual','pause')));
  f.advance(100);
  append('limit','等我回复');
  f.advance(100);
  for (let n=0;n<65;n++) append('h'+n,'收到' + n);
  const held = itemById(await f.http(detail(id)),paused.id);
  assert.deepEqual([held.state,held.holdCode],['hold','wait']);
  assert.notEqual(held.version,paused.version);
  await submit(f,id,create('blocked'),409);
  assert.equal(revoke('limit'),1);
  const restored = itemById(await f.http(detail(id)),paused.id);
  assert.deepEqual([restored.state,restored.holdCode],['hold','manual']);
  const choice = created(await submit(f,id,change(restored,'resume','resume')));
  assert.equal(choice.state,'open');
  append('new','明天给我发排期表');
  assert.equal((await f.http(queue)).counts.review,1);
  f.advance(31 * 86400000);
  assert.equal((await f.http(queue)).counts.review,0);
  assert.equal((await f.http(queue)).counts.late,1);
});

test('购买事项随计划保存并贯穿队列、状态变更、重放，拒绝事项不阻断另一产品', async t => {
  const f=fixture(t);
  const {id,append}=sourced(f,'multi');
  const classes=[['fit','AI课程需要提高课堂效率'],['stop','AI课程别再推荐']];
  const evidence=[...initialPurchaseMessages,...classes].map(([,text],i)=>({
    ref:'M'+i,evidenceId:'e'+i,text,at:new Date(f.now()-10000+i*1000).toISOString(),from:'客户',source:'企微聊天'
  }));
  const raw=responsesFor({messages:evidence},[{name:workbenchProduct,entries:initialPurchaseMessages},{name:course,entries:classes}]);
  const purchases=storePurchases({raw,evidence,all:evidence,lead:f.storage.getCustomer(id).body,
    signature:'multi',at:new Date(f.now()).toISOString(),today,auto:false});
  f.storage.doc('sales-grade-suggestions').set(id,{purchases});
  const page=await f.http(detail(id));
  assert.equal(page.purchases.length,2);
  const note={version:page.customerVersion,text:'已记录情况',idempotencyKey:'no-outreach'};
  const path='customers/'+id+'/quick-note';
  assert.equal((await f.http(path,{body:{...note,nextFollowAt:today},status:409})).code,'PURCHASE_SELECTION_REQUIRED');
  await f.http(path,{body:note});
  await f.http(path,{body:note});
  const work=page.purchases.find(p=>p.name===workbenchProduct).id;
  const denied=page.purchases.find(p=>p.name===course).id;
  const promote={kind:'message',actionType:'outreach',channel:'wecom_text',title:'发微信推介AI课程'};
  assert.equal((await submit(f,id,create('missing',promote),409)).code,'PURCHASE_SELECTION_REQUIRED');
  assert.equal((await submit(f,id,create('mismatch',{...promote,purchaseId:work}),409)).code,'PURCHASE_TARGET_MISMATCH');
  await submit(f,id,create('stop',{...promote,purchaseId:denied}),409);
  await submit(f,id,create('fake',{...promote,kind:'check',actionType:'internal_verify',channel:null}),409);
  await submit(f,id,create('wrong',{...promote,purchaseId:'foreign'}),409);
  await submit(f,id,create('weird',{...promote,actionType:'external'}),400);
  const cmd=create('ok',{...promote,purchaseId:work,title:'发微信确认销售工作台'});
  const task=created(await submit(f,id,cmd));
  assert.equal(task.purchaseId,work);
  assert.equal(task.channel,'wecom_text');
  assert.equal((await submit(f,id,cmd)).replayed,true);
  assert.equal((await submit(f,id,{...cmd,purchaseId:denied},409)).code,'IDEMPOTENCY_KEY_REUSED');
  await submit(f,id,change(task,'edit','edit',{...promote,day:today}),409);
  const paused=created(await submit(f,id,change(task,'p','pause')));
  append('stopWork','销售工作台别再推荐');
  await submit(f,id,change(paused,'resume','resume'),409);
  assert.equal((await f.http(queue)).counts.active,0);
});

test('仅文字客户不得把回电藏在资料计划，工作号与同事只读边界不变',async t=>{
  const f=fixture(t);
  const {id,append}=sourced(f,'only-text');
  const task=created(await submit(f,id,create('a')));
  const retry=created(await submit(f,id,change(task,'missed','result',{result:'miss'})));
  append('only-text-1','销售工作台不要电话联系');
  const latest=itemById(await f.http(detail(id)),retry.id);
  assert.equal(latest.state,'hold');
  await submit(f,id,change(latest,'again','retry',{kind:'call',title:'回电',day:today}),409);
  await submit(f,id,create('paper',{kind:'paper',title:'发送资料，然后致电客户'}),409);
  const current=await f.http(detail(id),{who:f.manager});
  assert.equal(current.canEdit,false);
  assert.equal(current.purchases,undefined);
  assert.equal((await f.http(detail(id),{who:f.manager,body:create('other'),status:403})).code,'READ_ONLY');
});

test('拒绝电话联系应同步阻断已有计划、提醒以及伪装成文字的回电，允许核实与否定提示', async t=>{
  const f=fixture(t);
  const {id,append}=sourced(f,'text-only');
  const previous=created(await submit(f,id,create('prior')));
  append('no-phone','销售工作台不要电话联系');
  const page=await f.http(detail(id));
  const {version}=f.storage.getCustomer(id);
  const legacy=await f.http('customers/'+id+'/crm',{body:{version,patch:{nextStep:'打电话确认',nextFollowAt:today}},status:409});
  assert.equal(legacy.code,'CONTACT_CHANNEL_BLOCKED');
  assert.equal(page.restriction,'text');
  assert.equal(itemById(page,previous.id).state,'hold');
  assert.equal((await f.http(queue)).counts.active,0);
  assert.equal((await submit(f,id,create('again'),409)).code,'CONTACT_RESTRICTED');
  await submit(f,id,create('false-message',{kind:'message',title:'打电话核实'}),409);
  await submit(f,id,create('fake-check',{kind:'check',title:'致电客户',actionType:'internal_verify',channel:null}),409);
  await submit(f,id,create('verify',{kind:'check',title:'内部核实订单',actionType:'internal_verify',channel:null}));
  await submit(f,id,create('valid',{kind:'message',title:'不打电话，微信文字答复',actionType:'outreach',channel:'wecom_text'}));
  await submit(f,id,create('unknown',{purchaseId:'foreign'}),409);
});

test('仅文字限制只拦电话，CRM 睡眠和勿扰不接受新任务，旧计划不进入活跃计数', async t => {
  const f = fixture(t);
  const { id,append } = sourced(f,'channels');
  append('c1','只接受文字');
  await submit(f,id,create('call'),409);
  const text = created(await submit(f,id,create('text',{kind:'message',title:'文字确认'})));
  await submit(f,id,change(text,'bad','result',{result:'talked'}),400);
  await submit(f,id,change(text,'sent','result',{result:'sent'}));
  f.customer('session',f.seller,{nextAt:today,nextStep:'回访'});
  for (const [mode, patch] of [['wait',{ stage:'sleeping' }],['closed',{ stage:'lost' }],['stop',{ contactRestricted:true }]]) {
    f.storage.updateCustomer('session',row=>({...row,crmV2:{...row.crmV2,...patch}}));
    const detailPage = await f.http(detail('session'));
    assert.equal(detailPage.restriction,mode);
    assert.equal(detailPage.items[0].state,'hold');
    assert.equal((await f.http(queue)).counts.active,0);
    await submit(f,'session',create(mode),409);
  }
});

test('录音按租户和转写版本核对，系统转写保护为复核，人工校对后可确认，撤回后冻结', async t => {
  const f = fixture(t);
  f.customer('audio');
  const occurred = new Date(f.now() - 30000).toISOString();
  const audio = { id:'rec',customerId:'audio',occurredAt:occurred,uploadedAt:occurred,manualCallId:'phone',
    state:'ready',transcriptVersion:1,transcript:{segments:[{text:'明天下午三点打电话',speaker:'客户',startSec:5}]} };
  function save(row, editor) {
    f.write(db=>{
      db.prepare('INSERT OR REPLACE INTO phone_recordings VALUES (?,?,?,?,?,?)').run('rec','audio','tenant','hash',occurred,JSON.stringify(row));
      db.prepare('INSERT OR REPLACE INTO audio_transcript_versions VALUES (?,?,?)').run('rec',row.transcriptVersion,JSON.stringify({editor}));
    });
  }
  save(audio,'system');
  assert.deepEqual((await f.http(detail('audio'))).items,[]);
  const [system] = suggestPlans({customerId:'audio', recordings:[{...audio,editor:'system'}], now:f.now()}).items;
  assert.equal(system.kind,'check');
  audio.transcriptVersion++;
  save(audio,f.seller.id);
  const corrected = (await f.http(detail('audio'))).items[0];
  assert.deepEqual([corrected.start,corrected.kind,corrected.sourceVersion],['15:00','call',2]);
  await submit(f,'audio',change(system,'old','accept'),409);
  const task = created(await submit(f,'audio',change(corrected,'confirm','accept')));
  save({...audio,revokedAt:occurred},f.seller.id);
  const held = itemById(await f.http(detail('audio')),task.id);
  assert.deepEqual([held.holdCode,held.quote],['source',undefined]);
});


test('每日上传按北京自然日和开始钟点过滤，精确到七天，未核对的 11 分钟录音不产生核对项', () => {
  const morning = Date.parse('2026-12-10T10:00:00+08:00');
  const lead = { id:'h',wecom:{} };
  const shot = (content, time=morning) => ({id:'shot',source:'screenshot_vlm',direction:'incoming',
    occurredAt:new Date(time).toISOString(),timeEstimated:false,content});
  const pending = (message, at=morning, extra={}) => projectPlans({lead,saved:[],messages:[message],recordings:[],...extra},at).pending;
  for (const text of ['今天下午三点打电话','我下午三点有空 可以打电话','我下午三点有空，可以打电话','我下午三点有空，可以给我回电','15:00给我电话','今天15:00到16:00回电']) {
    const [item]=pending(shot(text));
    assert.equal(item.start,'15:00',text);
    assert.ok(!('hasIssue' in item || 'sourceDay' in item));
    assert.equal(pending(shot(text),morning+5*3600000-1).length,1);
    assert.equal(pending(shot(text),morning+5*3600000).length,0);
    assert.equal(pending(shot(text),morning+10*3600000).length,0);
  }
  for(const text of ['今天发份资料','回头再聊','改天电话','明天下午回电','明天有空再回电','明天可能打电话','3点回电','明天打电话吗？'])
    assert.deepEqual(pending(shot(text)),[],text);
  for(const text of ['明天发排期表','明天15:00打电话','下周一发方案','明天发微信'])
    assert.equal(pending(shot(text)).length,1,text);
  assert.equal(pending(shot('明天下午三点回电',morning-86400000)).length,1);
  assert.equal(pending(shot('12月20日回电',morning-7*86400000)).length,1);
  assert.equal(pending(shot('12月20日回电',morning-7*86400000-1)).length,0);
  assert.deepEqual(pending(shot('明天回电'),morning,{older:new Set(['shot'])}),[]);
  const audio = {id:'r',duration:660,state:'ready',editor:'system',occurredAtConfirmed:true,
    occurredAt:new Date(morning+3600001).toISOString(),transcriptVersion:1,
    transcript:{segments:['明天回电','回头再聊','有空电话','明天下午三点打电话'].map((text,i)=>({text,speaker:'客户',startSec:i*150}))}};
  const later=morning+10*3600000;
  assert.deepEqual(pending(shot('今天下午三点打电话'),later,{recordings:[audio]}),[]);
  assert.equal(pending(shot('明天回电'),later,{recordings:[audio]}).length,1);
  const verified = {...audio,editor:'owner',transcript:{segments:[{text:'收到',speaker:'客户'}]}};
  assert.deepEqual(pending(shot('明天回电'),later,{recordings:[verified]}),[]);
  assert.equal(pending(shot('明天回电',morning+1),later,{recordings:[verified]}).length,1);
  assert.equal(pending(shot('明天发资料'),later,{recordings:[verified]}).length,1);
});

test('省略今天的截图采纳后过期仍保留原话，真撤销才冻结',async t=>{
  const f=fixture(t);
  const {id,append,revoke}=sourced(f,'day-link');
  append('bound','我下午三点有空 可以打电话');
  const [review]=(await f.http(detail(id))).items;
  const saved=created(await submit(f,id,change(review,'take','accept')));
  f.advance(10*3600000);
  const late=itemById(await f.http(detail(id)),saved.id);
  assert.deepEqual([late.state,late.bucket,late.holdCode,late.quote],['open','late',undefined,review.quote]);
  assert.equal(revoke('bound'),1);
  const held=itemById(await f.http(detail(id)),saved.id);
  assert.deepEqual([held.state,held.holdCode,held.quote],['hold','source',undefined]);
});

test('已保存回电的当日取消、过时改约仍须处理',async t=>{
  const f=fixture(t);
  for (const [key,text] of [['cancel','取消回电'],['reschedule','电话改到今天上午九点']]) {
    const {id,append}=sourced(f,key);
    const saved=created(await submit(f,id,create(key)));
    f.advance(1000);
    append(key,text);
    const page=await f.http(detail(id));
    assert.equal(itemById(page,saved.id).holdCode,'change');
    assert.equal(page.items.find(it=>it.state==='review').change,key);
  }
});

test('晚到的重复截图不替换已采纳依据，不重复提醒，也不能掩盖原件撤销',()=>{
  const at=Date.parse('2026-12-10T10:00:00+08:00');
  const shot={id:'b',source:'screenshot_vlm',content:'明天回电',direction:'incoming',timeEstimated:false,occurredAt:new Date(at).toISOString()};
  const input={lead:{id:'c',wecom:{}},saved:[],messages:[shot],recordings:[]};
  const [original]=projectPlans(input,at).pending;
  input.saved.push({...original,state:'open'});
  input.messages.push({...shot,id:'a'});
  const current=projectPlans(input,at);
  assert.deepEqual(current.pending,[]);
  assert.equal(current.items[0].state,'open');
  assert.equal(current.items[0].quote,shot.content);
  shot.revokedAt=new Date(at).toISOString();
  assert.equal(projectPlans(input,at).items[0].holdCode,'source');
});
