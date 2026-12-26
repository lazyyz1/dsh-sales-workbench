import test from 'node:test';
import assert from 'node:assert/strict';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { materialFocusEnabled } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { collectMaterialFocus } from '../sales-inbox/modules/merge/material-focus.mjs';
import { MATERIAL_FOCUS_PATH } from '../sales-inbox/modules/shared/contracts.mjs';

const tenant = 'synthetic-sales', corp = 'wwSynthetic';
const at = (seconds = 0) => new Date(Date.parse('2026-12-25T01:00:00Z') + seconds * 1000).toISOString();
const write = (f, fn) => f.storage.transaction(() => f.storage.read(fn));

test('P1-A 仅字符串 1 开启，可选整表严格校验', () => {
  const id = 'P-one';
  for (const value of [undefined, null, true, 1, ' 1', 'true', '0'])
    assert.equal(materialFocusEnabled({ DSH_SALES_MATERIAL_FOCUS:value }, id), false);
  const env = { DSH_SALES_MATERIAL_FOCUS:'1' };
  for (const who of [null, 0, '', '  ']) assert.equal(materialFocusEnabled(env,who), false);
  assert.equal(materialFocusEnabled(env,id), true);
  for (const value of ['', 'P-one,', 'P-one,other', 'P-other', null, 'P-one,P-' + 'a'.repeat(121)])
    assert.equal(materialFocusEnabled({ ...env, DSH_SALES_MATERIAL_FOCUS_EMPLOYEES:value }, id), false);
  assert.equal(materialFocusEnabled({ ...env, DSH_SALES_MATERIAL_FOCUS_EMPLOYEES:'P-two, P-one ' }, id), true);
});

test('P1-A 复验本人、租户、读写、绑定和父票，返回前失权或关停不交付快照', () => {
  const person = { id:'P-one', feishu_tenant:tenant };
  const actor = { realActorId:person.id, tenantId:tenant, assertCurrent() {},
    permissions:['customers:read','customers:write'] };
  const session = { origin:'pc', pcSessionKey:'parent', sessionKind:'sales_pc' };
  const sourceEnv = { DSH_SALES_MATERIAL_FOCUS:'1' };
  const run = (overrides, snapshot = () => assert.fail('拒绝越权请求前不应读取材料')) =>
    collectMaterialFocus({ identity:{ person, actor, session, workspaceTenant:()=>tenant, ...overrides },
      sourceEnv, matchesLogin:()=>true, mobile:{ snapshot } });
  const denied = { status:403, code:'MOBILE_SCOPE_FORBIDDEN' };
  for (const override of [
    { person:{...person,id:'P-other'} }, { person:{...person,feishu_tenant:'other'} },
    { workspaceTenant:()=>null }, { actor:{...actor,boardSummaryOnly:true} },
    { actor:{...actor,permissions:['customers:read']} }, { actor:{...actor,permissions:['customers:write']} },
    { session:{...session,pcSessionKey:null} }, { session:{...session,sessionKind:'sales_wecom'} },
    { session:{...session,sessionKind:'sales_feishu'} },
  ]) assert.throws(()=>run(override),denied);
  assert.throws(()=>run({},()=>{ actor.permissions.pop(); return {}; }),denied);
  actor.permissions.push('customers:write');
  assert.throws(()=>run({},()=>{ sourceEnv.DSH_SALES_MATERIAL_FOCUS='0'; return {}; }),{status:404});
});

async function setup(t, options) {
  const f = await createSalesFixture(t, { materialFocus:'1', ...options });
  const tokens = {};
  f.read = async (role = 'seller') => {
    const cookie = f.cookies[role];
    const token = tokens[role] ??= (await f.issue(cookie)).token;
    const res = await f.send(MATERIAL_FOCUS_PATH, cookie, undefined, {token});
    const raw = await res.text();
    assert.equal(res.status,200,raw);
    assert.doesNotMatch(raw,/私密|31415|预算|https:|uploadedBy|actor|transcript|ownerId|bindingId|mediaRef|P-/);
    const { schemaVersion, asOf, counts, items } = JSON.parse(raw);
    assert.equal(schemaVersion,1);
    assert.equal(asOf,new Date(f.now()).toISOString());
    assert.equal(counts.total, items.length);
    assert.equal(counts.total, counts.screenshots + counts.pendingCalls + counts.speakerReviews);
    assert.deepEqual(items, [...items].sort((a,b) => Date.parse(b.at)-Date.parse(a.at)));
    return { counts, items };
  };
  await f.read();
  t.after(() => assert.deepEqual([f.stats.external,f.stats.model,f.stats.harness],[0,0,0]));
  return f;
}

function review(db, customer, id, primary, version = 1) {
  db.prepare('INSERT INTO speaker_reviews VALUES(?,?,?,?,?,?,?,?)').run(tenant,corp,customer,id,version,
    '私密员工',at(),JSON.stringify({ lines:[{ text:'私密',primary,side:'客户方',scene:'客户沟通' }] }));
}
function md(db, customer, id, primary = false) {
  db.prepare('INSERT INTO transcript_materials VALUES(?,?,?,?,?,?,?,?,?)')
    .run(tenant,corp,customer,id,id,'私密原文',at(),at(8),'私密员工');
  review(db,customer,id,primary);
}
function audio(db, customerId, id, { voices = '12', duration = 20, time = 0, editor = 'system', ...fields } = {}) {
  const segments = [...voices].map(speakerId => ({ speakerId, text:'私密原文', speaker:'未知' }));
  const body = { id, customerId, state:'ready', duration, tenant, transcript:{segments}, transcriptVersion:1,
    uploadedAt:at(time), mediaRef:'https://invalid.test', note:'预算31415', ...fields };
  db.prepare('INSERT INTO phone_recordings VALUES(?,?,?,?,?,?)').run(id,customerId,tenant,id,at(time),JSON.stringify(body));
  db.prepare('INSERT INTO audio_transcript_versions VALUES(?,?,?)').run(id,1,JSON.stringify({editor,segments}));
}

test('P1-A 截图按本人有效工作号标记异绑定，识别中不占待核数，失败和无绑定无提醒', async t => {
  const f = await setup(t, { multiAccount:true });
  write(f, db => {
    const bindings = db.prepare('SELECT id FROM employee_wecom_accounts WHERE employee_id=?').all(f.people.seller);
    assert.equal(bindings.length,2);
    const args = [tenant,corp,f.ids.mine,f.people.seller];
    const now = f.now();
    for (const [i,b] of bindings.entries())
      db.prepare(`INSERT INTO pending_screenshot_batches(batch_id,tenant_key,corp_id,customer_id,person_id,binding_id,
        created_at,expires_at,mismatch_reason,payload_json,media_refs_json,upload_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run('shot'+i,...args,String(b.id),now+i,now+60000,'','["私密"]','[]',JSON.stringify({risk:{highRisk:i===1}}));
    for (const state of ['queued','failed'])
      db.prepare(`INSERT INTO screenshot_jobs(batch_id,tenant_key,corp_id,customer_id,person_id,binding_id,
        created_at,available_at,state,image_count,input_json) VALUES(?,?,?,?,?,?,?,?,?,1,'{}')`)
        .run(state,...args,String(bindings[0].id),now,now+60000,state);
  });
  const { counts,items } = await f.read();
  assert.deepEqual(counts,{ total:2,screenshots:2,pendingCalls:0,speakerReviews:0,recognizing:1 });
  assert.deepEqual(items.map(x => x.sameBinding).sort(),[false,true]);
  assert.deepEqual(items.map(x => [x.id,x.highRisk,x.reason]),[['shot1',true,'高风险截图待核对'],['shot0',false,'待核对截图']]);
  assert.ok(items.every(x => x.status === 'pending_confirmation' && x.kind === 'screenshot'));
  assert.equal((await f.read('unbound')).counts.total,0);
  f.advance(61000);
  assert.equal((await f.read()).counts.screenshots,0);
});

test('P1-A 待补按户和位置去重，保留稍后与失败，结案及移出不催，原接口不变', async t => {
  const f = await setup(t);
  const { mine, mine2 } = f.ids;
  write(f, db => {
    audio(db,mine,'failed',{state:'failed'});
    for (const [i,id] of [mine,mine2,f.ids.peer].entries()) {
      const anchor = 'a'+i;
      db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,batch_id,occurred_at,observed_at)
        VALUES(?,?,?,?,'outgoing','语音通话 00:50','screenshot_vlm',?,?,?)`).run(anchor,tenant,corp,id,anchor,at(i),at(i));
      for (const key of ['shot:'+anchor,'same']) {
        const slot = { id:key,anchor,at:at(i),disposition:key==='same'?'later':'pending',
          recordingIds:!i && key==='same'?['failed']:[] };
        db.prepare('INSERT INTO call_positions VALUES(?,?,?,?,?,?)').run(tenant,corp,id,key,anchor,JSON.stringify(slot));
      }
    }
  });
  const {items,counts} = await f.read();
  assert.equal(counts.pendingCalls,4);
  assert.deepEqual(items.map(x=>x.slotStatus).sort(),['failed','later','pending','pending']);
  assert.equal(items.find(x=>x.slotStatus==='failed').reason,'录音转写失败待重补');
  f.storage.updateCustomer(mine,l=>({...l,crmV2:{...l.crmV2,stage:'won'}}));
  f.storage.updateCustomer(mine2,l=>({...l,wecom:{...l.wecom,removed:true}}));
  assert.equal((await f.read()).counts.total,0);
  const old = await f.send('/sales/m-api/pending-calls',f.cookies.seller,undefined,{token:(await f.issue()).token});
  assert.equal((await old.json()).items.length,4);
});

test('P1-A 高优音频每户最新一份，MD 只查最新核对，转交实时切换且无同事查看留痕', async t => {
  const f = await setup(t);
  const { mine, mine2, restricted, peer, unbound } = f.ids;
  write(f,db => {
    audio(db,mine,'old',{voices:'123'});
    audio(db,mine,'multi',{voices:'1123',time:1});
    audio(db,mine,'short',{time:5});
    audio(db,mine2,'long',{duration:60,time:2});
    audio(db,unbound,'six',{voices:'121212'});
    for (const id of [restricted,peer]) audio(db,id,'other'+id,{voices:'123'});
    md(db,mine,'md-no');
    md(db,mine,'md-yes');
    review(db,mine,'md-yes',true,2);
    md(db,restricted,'md-stop');
  });
  const before = f.storage.listCustomers();
  const {items,counts} = await f.read();
  assert.equal(counts.speakerReviews,3);
  assert.deepEqual(items.map(x=>[x.id,x.materialKind,x.reason]),[
    ['md-no','markdown','MD 待确认客户本人发言'],['long','audio','长录音待核说话人（影响定级）'],['multi','audio','多人录音待核说话人']]);
  assert.deepEqual((await f.read('unbound')).items.map(x=>x.id),['six']);
  assert.deepEqual(f.storage.listCustomers(),before);
  f.storage.updateCustomer(mine,l=>({...l,owner:{id:f.people.peer}}));
  assert.deepEqual((await f.read()).items.map(x=>x.id),['long']);
  assert.deepEqual((await f.read('peer')).items.map(x=>x.id),['md-no','multi','other'+peer]);
  assert.equal(f.storage.read(db => db.prepare('SELECT count(*) n FROM customer_view_audit').get().n),0);
});

test('P1-A 旧版说话人核对不屏蔽新版系统转写，核对最新版本后移出待核', async t => {
  const f = await setup(t);
  const { mine } = f.ids;
  write(f,db => {
    audio(db,mine,'retranscribed',{voices:'123',transcriptVersion:2});
    review(db,mine,'retranscribed',true,1);
    db.prepare(`INSERT INTO audio_transcript_versions
      SELECT recording_id,2,body FROM audio_transcript_versions WHERE recording_id=? AND version=1`).run('retranscribed');
  });
  assert.deepEqual((await f.read()).items.map(x=>[x.kind,x.id]),[['speaker_review','retranscribed']]);
  write(f,db => review(db,mine,'retranscribed',true,2));
  assert.equal((await f.read()).counts.speakerReviews,0);
});

test('P1-A 不催普通、人工、撤销或已有定级依据的长录音，多人不受等级影响', async t => {
  const f = await setup(t);
  const { mine,mine2 } = f.ids;
  write(f,db => {
    audio(db,mine,'short',{duration:59,voices:'12121'});
    audio(db,mine,'reviewed',{voices:'123'});
    review(db,mine,'reviewed',false);
    audio(db,mine,'manual',{voices:'123',editor:'私密'});
    audio(db,mine,'revoked',{voices:'123',revokedAt:at()});
    audio(db,mine,'updated',{voices:'123'});
    db.prepare("INSERT INTO audio_transcript_versions VALUES('updated',2,?)").run(JSON.stringify({editor:'私密'}));
    audio(db,mine2,'long',{duration:90});
  });
  f.storage.updateCustomer(mine2,l=>({...l,crmV2:{...l.crmV2,sabcGrade:'B'}}));
  assert.equal((await f.read()).counts.total,0);
  f.storage.updateCustomer(mine2,l=>({...l,crmV2:{...l.crmV2,sabcGrade:'C'}}));
  assert.deepEqual((await f.read()).items.map(x=>x.id),['long']);
  write(f,db => md(db,mine2,'md-proof',true));
  assert.equal((await f.read()).counts.total,0);
  write(f,db => audio(db,mine2,'multi',{voices:'123'}));
  assert.deepEqual((await f.read()).items.map(x=>x.id),['multi']);
  f.storage.updateCustomer(mine2,l=>({...l,crmV2:{...l.crmV2,stage:'lost'}}));
  assert.equal((await f.read()).counts.total,0);
});
