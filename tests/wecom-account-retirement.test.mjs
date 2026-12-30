import { join } from 'node:path';
import { openIntakeDatabase } from '../sales-inbox/modules/intake-master/schema.mjs';
import { createIntakeStore } from '../sales-inbox/modules/intake-master/store.mjs';
import { deletionEvidence } from '../sales-inbox/core/wecom-directory-sync.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { governance, tenantKey, corpId } from './fixtures/wecom-governance.mjs';
import { createAccountRetirement } from '../sales-inbox/core/account-retirement.mjs';
import { activeStreamsFor } from '../sales-inbox/modules/auth/active-streams.mjs';
import { createOffboarding } from '../sales-inbox/core/offboarding.mjs';

function fixture(t) {
  const f = governance(t), { storage, first, admin } = f;
  const env = { DSH_SALES_WECOM_ACCOUNT_RETIRE:'1' };
  const service = createAccountRetirement({ ...f, env, authorize: id => id===admin?'admin':'manager',
    pool:()=>lead=>lead.id!=='cold' });
  const input = { employeeId:first, corpId, userId:'one', reason:'voluntary_deprecated', note:'管理员核实停用' };
  const preview = () => service.preview(admin,input);
  const confirm = (p,extra) => service.confirm(admin,{...input,preview:p.preview,...extra});
  const ids = storage.read(db=>db.prepare('SELECT id FROM employee_wecom_accounts ORDER BY id').all().map(b=>b.id));
  return { ...f, input, service, preview, confirm, env, ids };
}

test('R57 preview counts union once and release revokes only the target sessions, codes and streams',t=>{
  const f=fixture(t), { storage, first, ids }=f;
  for(const id of ['hot','cold']) storage.insertCustomer({id,tenantKey,owner:{id:first},wecomOwnerId:first,initialOwnerId:first,
    wecom:{corpId,memberId:'one',externalId:id},events:[],nextAt:id==='hot'?'2026-12-05':''});
  const before=storage.getCustomer('hot');
  storage.doc('a-followup-plans-v1').set(JSON.stringify([tenantKey,corpId,'hot']),[{state:'open'},{state:'done'},{state:'retry'}]);
  storage.doc('customer-followup-bindings').set('hot|doc',{});
  const sessions=ids.map(bindingId=>({bindingId,tokenHash:String(bindingId),expiresAt:f.now()+60000}));
  storage.doc('sales-accounts').set(first,{mobileSessions:sessions});
  const streams=sessions.map(s=>activeStreamsFor(storage,f.now).register({...s,personId:first}));
  t.after(()=>streams.forEach(s=>s.release()));
  f.write(db=>{
    for(const bindingId of ids) db.prepare("INSERT INTO mobile_one_time VALUES(?,'exchange',?,?)")
      .run(String(bindingId),f.now()+60000,JSON.stringify({personId:first,bindingId}));
    const add=db.prepare(`INSERT INTO coach_chat_turns(scope,person_id,binding_id,customer_id,conversation_id,request_key,input_hash,at,body)
      VALUES('sales',?,?,?,'conv',?,'hash',0,'{}')`);
    add.run(first,ids[0],'hot','both');
    add.run(first,ids[0],null,'binding');
    add.run(first,null,'cold','pc');
    add.run(first,ids[1],'hot','other-account');
    add.run(first,ids[1],null,'unrelated');
  });
  const p=f.preview();
  assert.deepEqual([p.activeCustomers,p.historicalHold,p.coachTurns,p.removedCoachTurns,p.openPlans,p.archives],
    [1,1,4,2,3,1]);
  assert.equal(p.primary.userId,'two');
  assert.throws(()=>f.confirm(p),/军师/);
  f.confirm(p,{acceptCoachLoss:true});
  assert.deepEqual(storage.getCustomer('hot'),before);
  assert.deepEqual(storage.doc('sales-accounts').get(first).mobileSessions,[sessions[1]]);
  assert.deepEqual(streams.map(s=>s.signal.aborted),[true,false]);
  assert.deepEqual(storage.read(db=>db.prepare("SELECT payload->>'$.denial' d FROM mobile_one_time ORDER BY digest").all().map(r=>r.d)),
    ['MOBILE_BINDING_REVOKED',null]);
  assert.equal(storage.read(db=>db.prepare('SELECT count(*) n FROM coach_chat_turns').get().n),3);
  assert.deepEqual(f.directory.wecomAccounts(first).map(a=>[a.userId,a.primary]),[['two',true]]);
  assert.throws(()=>f.confirm(p,{acceptCoachLoss:true}),{status:409});
  f.input.userId='two';
  const last=f.preview();
  assert.equal(last.lastAccount,true);
  assert.throws(()=>f.confirm(last,{acceptCoachLoss:true}),/末号/);
  f.confirm(last,{acceptCoachLoss:true,acceptLastAccount:true});
  assert.deepEqual(f.directory.wecomAccounts(first),[]);
});

test('retirement checks flag, super-admin, expiry, changed evidence, affected screenshots and reason',t=>{
  const f=fixture(t);
  for(const invalid of [1,'true',undefined,'0']){
    f.env.DSH_SALES_WECOM_ACCOUNT_RETIRE=invalid;
    assert.throws(f.preview,{status:404});
  }
  f.env.DSH_SALES_WECOM_ACCOUNT_RETIRE='1';
  assert.throws(()=>f.service.preview(f.next,f.input),{status:403});
  assert.throws(()=>f.service.preview(f.admin,{...f.input,reason:'confirmed_deleted',note:'60111'}),/删除回执/);
  const expired=f.preview();
  f.advance(301000);
  assert.throws(()=>f.confirm(expired),/重新预览/);
  const p=f.preview();
  f.write(db=>db.prepare("UPDATE employee_wecom_accounts SET name='变更' WHERE id=?").run(f.ids[0]));
  assert.throws(()=>f.confirm(p),/范围已变化/);
  f.write(db=>{
    db.exec('CREATE TABLE IF NOT EXISTS pending_screenshot_batches(batch_id TEXT,person_id TEXT,binding_id TEXT,tenant_key TEXT,corp_id TEXT,customer_id TEXT,confirmed_at INTEGER,expires_at INTEGER)');
    db.prepare(`INSERT INTO pending_screenshot_batches(batch_id,person_id,binding_id,tenant_key,corp_id,customer_id,expires_at)
      VALUES('b',?,?,?,?,'c',?)`).run(f.first,String(f.ids[0]),tenantKey,corpId,f.now()+30000);
  });
  const blocked=f.preview();
  assert.equal(blocked.pendingScreenshots,1);
  assert.throws(()=>f.confirm(blocked),/截图/);
  assert.equal(f.directory.wecomAccounts(f.first).length,2);
});

test('voluntary retirement stays distinct during offboarding and official deletion still applies',t=>{
  const f=fixture(t);
  f.confirm(f.preview());
  const service=createOffboarding({...f,settings:{get:()=>null},appId:()=>'cli_test',rolesFor:()=>({sales:'sales'}),platforms:{}});
  service.feishuEvent({schema:'2.0',header:{tenant_key:tenantKey,app_id:'cli_test',event_id:'event',event_type:'contact.user.deleted_v3'},
    event:{object:{user_id:'first'}}});
  const group=()=>f.storage.doc('office-offboarding').entries()[0][1].groups.find(g=>g.userId==='one');
  assert.equal(group().deleted,false);
  assert.equal(group().mode,'reuse');
  service.wecomDeleted({corpId,memberId:'one',id:'delete',occurred:f.now()/1000});
  assert.equal(group().deleted,true);
});

test('confirmed deletion requires an official event from this tenure and does not consume the callback',t=>{
  let db;
  t.after(()=>db?.close());
  const f=fixture(t);
  const file=join(f.folder,'m1.sqlite');
  db=openIntakeDatabase(file);
  const store=createIntakeStore(db,{now:f.now});
  store.upsertCorp({corpId});
  const service=createAccountRetirement({...f,authorize:()=> 'admin',
    deletion:binding=>deletionEvidence(f.storage,binding,()=>file,f.now())});
  const input={...f.input,reason:'confirmed_deleted'};
  const add=(eventId,offset)=>store.enqueueDirectoryEvent({eventId,corpId,eventType:'delete_user',
    memberId:'one',occurred:f.now()/1000+offset});
  add('old',-1);
  assert.throws(()=>service.preview(f.admin,input),/删除回执/);
  add('current',0);
  const {preview}=service.preview(f.admin,input);
  service.confirm(f.admin,{...input,preview});
  assert.equal(store.listDueDirectoryEvents().length,2);
  const receipt=f.storage.doc('wecom-account-retirements').entries()[0][1];
  assert.equal(receipt.reason,'confirmed_deleted');
  assert.equal(receipt.evidence.eventId,'current');
});
