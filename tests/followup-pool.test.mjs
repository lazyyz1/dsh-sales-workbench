import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { followupPool } from '../sales-inbox/followup-pool.mjs';

const id='WECOM-1234567890abcdef12345678';
const lead={id, tenantKey:'sales', wecom:{corpId:'company'}};
const scope={tenant:'sales',corp:'company',ids:[id],since:'2026-12-23T04:02:00Z',afterSeq:822};
function fixture(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(`
    CREATE TABLE documents(namespace,key,body);
    CREATE TABLE intake_event_facts(customer_id,tenant_key,corp_id,source_seq,state_changed,event_type);
    CREATE TABLE evidence_messages(customer_id,tenant_key,corp_id,observed_at,revoked_at);
  `);
  return {db,read:f=>f(db)};
}
test('跟进池只影响核准的客户、租户与企业，撤掉配置立即恢复，底账不变',t=>{
  const s=fixture(t);
  const filter=followupPool(s,scope);
  assert.equal(filter(lead),false);
  assert.equal(filter({...lead,tenantKey:null}),false);
  assert.equal(filter({...lead,tenantKey:'another'}),true);
  assert.equal(filter({...lead,wecom:{corpId:'elsewhere'}}),true);
  assert.equal(filter({...lead,id:id+'1'}),true);
  assert.equal(followupPool(s,null)(lead),true);
  assert.equal(s.db.prepare('select total_changes() n').get().n,0);
});
test('重放边界、仅刷新资料及其他企业事件不能恢复，确认加回后自动恢复',t=>{
  const s=fixture(t);
  const insert=s.db.prepare('INSERT INTO intake_event_facts VALUES(?,?,?,?,?,?)');
  insert.run(id,'sales','company',822,1,'added');
  insert.run(id,'sales','company',823,1,'profile_updated');
  insert.run(id,'sales','other',824,1,'added');
  insert.run(id,'sales','company',825,0,'re_added');
  assert.equal(followupPool(s,scope)(lead),false);
  insert.run(id,'sales','company',826,1,'re_added');
  assert.equal(followupPool(s,scope)(lead),true);
});
test('跟进、材料、新计划和新证据恢复客户，系统降级不恢复',t=>{
  const s=fixture(t);
  const filter=followupPool(s,scope);
  assert.equal(filter({...lead,events:[{type:'grade-downgrade',at:scope.since}]}),false);
  assert.equal(filter({...lead,events:[{type:'follow',at:scope.since}]}),true);
  const insert=s.db.prepare('INSERT INTO documents VALUES(?,?,?)');
  for(const [ns,key] of [['customer-followup',id],['a-followup-plans-v1',JSON.stringify(['sales','company',id])]]) {
    insert.run(ns,key,'{}');
    assert.equal(followupPool(s,scope)(lead),true);
    s.db.exec('DELETE FROM documents');
  }
  const msg=s.db.prepare('INSERT INTO evidence_messages VALUES(?,?,?,?,NULL)');
  msg.run(id,'sales','company','2026-12-22T04:00:00Z');
  assert.equal(followupPool(s,scope)(lead),false);
  msg.run(id,'sales','company',scope.since);
  assert.equal(followupPool(s,scope)(lead),true);
});

test('连续两次静默交接不唤醒，普通交接或真实跟进仍唤醒，撤销不算',t=>{
  const filter=followupPool(fixture(t),scope);
  const silent=['account-inventory-claim','account-seat-reassign'].map(handoffKind=>({type:'handoff',handoffKind,at:scope.since}));
  assert.equal(filter({...lead,events:silent}),false);
  for(const type of ['follow','touch','attempt','handoff']) {
    const real={type,at:scope.since};
    assert.equal(filter({...lead,events:[...silent,real]}),true);
    assert.equal(filter({...lead,events:[{...real,revokedAt:scope.since},...silent]}),false);
  }
});
