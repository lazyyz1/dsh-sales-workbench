import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { openIntakeDatabase } from '../sales-inbox/modules/intake-master/schema.mjs';
import { createIntakeStore } from '../sales-inbox/modules/intake-master/store.mjs';
import { relationKey } from '../sales-inbox/modules/shared/contracts.mjs';

function sample(t) {
  const f=fixture(t), {folder,storage,corp,admin,seller,now}=f;
  const file=join(folder,'intake-master.sqlite');
  const db=openIntakeDatabase(file);
  const store=createIntakeStore(db,{now});
  store.upsertCorp({corpId:corp});
  const directory=createSalesAccounts({storage,now,claimDatabase:()=>file,tenantKey:()=> 'tenant'}).directory;
  const user='old-number';
  const slot=directory.leadOwner(corp,user,'老号');
  const id=external=>weComCustomerId(corp,external);
  const seen=new Set();
  let seq=0;
  function add(external,member=user) {
    seen.add(relationKey(corp,external,member));
    store.recordRelationEvent({eventKey:'delivery-'+ ++seq,type:'added',corpId:corp,externalId:external,
      followUserId:member,occurredAt:now(),enteredAt:now(),addWay:16});
  }
  const scan=(skipped=new Set())=>store.finishScan(corp,store.watermark(),seen,[],skipped,new Set([user,'another']));
  function card(external) {
    storage.insertCustomer({id:id(external),owner:slot,events:[],wecom:{corpId:corp,externalId:external,memberId:user}});
  }
  const bind=()=>directory.bind(seller.id,{corpId:corp,userId:user});
  const args=[corp,user,seller.id,admin.id];
  const preview=(selective=true)=>directory.previewClaim(...args,selective);
  const submit=(p,keys)=>directory.assignUnclaimed(...args,p.preview,keys);
  return {...f,store,db,id,add,card,scan,slot,bind,preview,submit,user};
}

test('历史卡缺少关系字段时以 M1 为准，106 户中排除全部 10 户多人接待和无活动关系',t=>{
  const f=sample(t);
  for(let i=0;i<106;i++){f.card('x'+i);f.add('x'+i);if(i<10)f.add('x'+i,'another')}
  f.card('absent');
  f.scan();f.bind();
  const p=f.preview();
  assert.deepEqual([p.eligible,p.excluded,p.choices.length],[96,11,96]);
  const bulk=f.preview(false);
  assert.equal(f.submit(bulk).transferred,96);
  for(let i=0;i<10;i++)assert.equal(f.storage.getCustomer(f.id('x'+i)).owner_id,f.slot.id);
  assert.equal(f.storage.getCustomer(f.id('absent')).owner_id,f.slot.id);
  f.db.close();
});

test('预览后新增接待人、核验超时、工作号不可见或未完成轮询均不得认领',t=>{
  const f=sample(t);
  f.card('one');f.add('one');f.bind();
  assert.throws(()=>f.preview(),{status:409});
  f.scan();const p=f.preview();
  f.add('one','another');
  assert.throws(()=>f.submit(p,[p.choices[0].key]),{status:409});
  f.scan();assert.equal(f.preview().eligible,0);
  f.card('two');f.add('two');f.scan();const next=f.preview(false);
  f.advance(301000);assert.throws(()=>f.submit(next),{status:409});
  assert.throws(()=>f.preview(),{status:409});
  f.scan(new Set([f.user]));assert.equal(f.preview().eligible,0);
  f.db.close();
});

test('其他工作号未完成轮询也保留待核，完整轮询恢复后允许勾选并幂等重试',t=>{
  const f=sample(t);
  try {
    f.card('single');f.add('single');f.bind();
    f.scan(new Set(['another']));
    assert.equal(f.preview().eligible,0);
    f.scan();
    const preview=f.preview();
    const chosen=preview.choices.map(item=>item.key);
    assert.equal(chosen.length,1);
    f.scan();
    assert.equal(f.submit(preview,chosen).transferred,1);
    assert.equal(f.submit(preview,chosen).transferred,1);
    assert.equal(f.storage.getCustomer(f.id('single')).body.events.length,1);
  } finally { f.db.close(); }
});
