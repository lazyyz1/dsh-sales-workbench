import test from 'node:test';
import assert from 'node:assert/strict';
import { governance, tenantKey, corpId } from './fixtures/wecom-governance.mjs';
import { dailyAccountDirectory, dailyAccountId } from '../sales-inbox/daily-accounts.mjs';
import { createSalesDaily } from '../sales-inbox/sales-daily.mjs';
import { actorContext } from '../sales-inbox/core/authorization.mjs';

const day='2026-12-03', id=dailyAccountId(corpId,'one');
const instant = time=>day+'T'+time+':00+08:00';
function fixture(t, change='22:00') {
  const f=governance(t);
  f.setTime(instant(change));
  f.directory.unbindWecom(f.first,'one',corpId);
  f.bind(f.next,'one');
  f.setTime('2026-12-04T23:00:00+08:00');
  const lead={id:'C',tenantKey,owner:{id:f.first},events:[],wecom:{corpId,memberId:'one',externalId:'ext'}};
  const deals=[], recordings=[], writes=[];
  const receipt={confirmedFields:{成交金额:500}};
  const upload={receipt:(key,date)=>key===id && date===day ? receipt:null,accountIds:()=>[id],
    async upload(row,date,read,options) {
      upload.interrupt?.();
      options.beforeWrite();
      writes.push([row.id,date,options.mode]);
      return receipt;
    }};
  const daily=createSalesDaily({storage:f.storage,now:f.now,tenantForDaily:f.tenant,
    dailyPeople:()=>f.storage.read(db=>dailyAccountDirectory(db,tenantKey,corpId)),
    loadLeads:()=>[lead],peopleFor:()=>[f.first,f.next].map(id=>({id,name:id})),
    readRecordings:()=>recordings, deals:{all:()=>deals},dailyUpload:upload, readDailyConfig:()=>({autoUpload:true}),
    changes:{dirty:()=>[day],watch:()=>1,current:()=>1,ack:()=>{}}
  });
  async function call(actor,view,action) {
    const response=await daily(new Request('https://fixture.test/daily?date='+day+'&view='+view,action?
      {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,date:day,accountId:id})}:{}),actor);
    return { status:response.status,...await response.json() };
  }
  const follow=(owner,at)=>lead.events.push({type:'follow',employeeId:owner,at:instant(at),text:'跟进',workMemberId:'one'});
  const sale=(owner,at)=>deals.push({id:'deal',customerId:lead.id,ownerId:owner,status:'confirmed',amount:500,paid:200,
    confirmedAt:instant(at),wecomAccountId:id});
  return {...f,call,lead,deals,sale,follow,recordings,writes,upload,receipt,daily};
}

test('R56 historical receipt, personnel, team details, reminder and four commands follow the Beijing 22:00 tenure',async t=>{
  const f=fixture(t);
  f.sale(f.first,'21:59');
  f.follow(f.next,'22:00');
  assert.deepEqual((await f.call(f.first,'receipt')).receipt,f.receipt);
  assert.equal((await f.call(f.next,'receipt')).receipt,null);
  assert.deepEqual((await f.call(f.next,'personnel-preview')).rows,[]);
  assert.equal((await f.call(f.first,'personnel-preview')).totals.saleAmount,500);
  const team = employee=>({...actorContext('team','sales_manager',()=>{},{
    tenantId:tenantKey,teamIds:['team'],teamsFor:key=>key===employee?['team']:[]}),
    customers:{access:()=>true,audit:()=>({readOnly:true})}});
  assert.equal((await f.call(team(f.next),'deal-details&accountId='+id)).status,403);
  assert.equal((await f.call(team(f.first),'deal-details&accountId='+id)).summary.saleAmount,500);
  assert.deepEqual(f.daily.reviewRows(f.now(),day,key=>key===f.next),[]);
  assert.equal(f.daily.reviewRows(f.now(),day)[0].employeeId,f.first);
  assert.equal(f.daily.reviewRows(f.now(),'2026-12-04')[0].employeeId,f.next);
  for(const action of ['daily-upload','daily-confirm-upload','daily-finalize','daily-withdraw'])
    assert.equal((await f.call(f.next,'',action)).status,403);
  assert.deepEqual(f.writes,[]);
  assert.equal((await f.call(f.first,'','daily-finalize')).status,200);
  f.upload.interrupt=()=>f.write(db=>db.prepare("UPDATE employee_wecom_accounts SET binding_status='mismatch' WHERE status='unbound'").run());
  assert.equal((await f.call(f.first,'','daily-upload')).status,409);
  assert.deepEqual(f.writes,[[id,day,'manual']]);
});

for(const fact of ['acquisition','follow','recording','deal','payment']) {
  test('mixed operators block personal financial access including '+fact,async t=>{
    const f=fixture(t,'12:00');
    f.follow(f.first,'11:00');
    if (fact==='acquisition') {
      f.lead.initialOwnerId=f.next;
      f.lead.wecom.addedAt=instant('12:00');
      f.lead.enteredAt=instant('12:00');
    }
    if (fact==='follow') f.follow(f.next,'12:00');
    if (fact==='recording') f.recordings.push({businessOwner:f.next,workMemberId:'one',uploadedAt:instant('12:00')});
    if (fact==='deal') f.sale(f.next,'12:00');
    if (fact==='payment') {
      f.sale(f.first,'11:30');
      f.deals[0].paymentOwnerId=f.next;
    }
    for(const actor of [f.first,f.next]){
      assert.equal((await f.call(actor,'receipt')).receipt,null);
      assert.deepEqual((await f.call(actor,'personnel-preview')).activity,[]);
      assert.equal((await f.call(actor,'','daily-withdraw')).status,403);
    }
    const company=await f.call('manager','personnel-preview');
    assert.equal(company.rows[0].mixedOperators,true);
    assert.deepEqual(company.activity[0].receipt,f.receipt);
    assert.equal(f.daily.aggregate([day]).reports[0].preview.rows.find(r=>r.id===f.first).communicationConfirmed,1);
  });
}

test('system upload remains authorized after reassignment, manual and withdrawn locks hold', async t=>{
  for(const mode of ['manual','withdrawn',undefined]) {
    const f=fixture(t);
    f.sale(f.first,'10:00');
    f.receipt.mode=mode;
    await f.daily.tick();
    assert.deepEqual(f.writes,mode ? [] : [[id,day,'automatic']]);
  }
});

test('a tenure gap does not authorize a receipt or an old fact for the next holder', async t=>{
  const f=fixture(t,'12:00');
  f.sale(f.next,'12:00');
  f.write(db=>db.prepare("UPDATE employee_wecom_accounts SET bound_at=? WHERE employee_id=?").run(instant('12:01'),f.next));
  assert.equal((await f.call(f.next,'receipt')).receipt,null);
  assert.equal((await f.call(f.next,'','daily-upload')).status,403);
  assert.equal((await f.call('manager','personnel-preview')).totals.saleAmount,500);
});
