import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { autoCallFactsAllowed, parseSinceMs } from '../sales-inbox/modules/merge/auto-filing-policy.mjs';
import { createCustomerFacts as realCustomerFacts } from '../sales-inbox/customer-facts.mjs';
import {materialTurns,segmentsFor,extractSegment,verifyAutomaticFacts} from '../sales-inbox/customer-fact-materials.mjs';

const since = '2026-12-26T00:00:00+08:00';
const before = '2026-12-25T15:59:59.999Z';
const after = '2026-12-25T16:00:00.001Z';
const enabled = {
  DSH_AUTO_CALL_FACTS: '1',
  DSH_AUTO_CALL_FACTS_EMPLOYEES: 'P-A, P-B',
  DSH_AUTO_CALL_FACTS_SINCE: since,
};
const uploaded = { uploadedBy:'P-B', uploadedAt:after, occurredAt:after, transcript:{at:after} };

test('录音时间只接受真实日历日、时间和显式时区，按毫秒比较', () => {
  const start = Date.UTC(2026, 11, 25, 16);
  for (const raw of [since, '2026-12-25T16:00Z', '2026-12-25T11:00:00-05:00']) {
    assert.equal(parseSinceMs(raw), start);
  }
  assert.equal(parseSinceMs(before), start-1);
  assert.equal(parseSinceMs(after), start+1);
  assert.equal(parseSinceMs('2024-02-29T23:59:59.123-05:00'), Date.UTC(2024,2,1,4,59,59,123));
  for (const raw of [undefined, null, 0, new Date(start), [since], '', '  ', ' '+since, since+' ',
    '2026-12-26', '2026-12-26T00:00:00', '2026-12-26T00:00+0800', '2026-12-26T24:00:00Z',
    '2026-12-26T00:00:00+25:00', '2026-12-26T00:00-05:60', '2026-12-26T00:00:60Z',
    '2026-02-30T12:00:00Z', '2026-02-29T12:00:00Z', '2026-04-31T00:00+08:00',
    '2026-13-01T00:00Z', '2026-01-00T00:00Z']) {
    assert.ok(Number.isNaN(parseSinceMs(raw)), String(raw));
  }
});

test('录音环境开关、完整名单和起点缺一不可', () => {
  assert.equal(autoCallFactsAllowed({recording:uploaded}), false);
  for (const [key, invalid] of [
    ['DSH_AUTO_CALL_FACTS', [undefined, '0', 'true', 1, true, ' 1']],
    ['DSH_AUTO_CALL_FACTS_EMPLOYEES', [undefined, '', ' ', 'P-A', 'P-B,', 'P-B,bad', [], ['P-B', 1]]],
    ['DSH_AUTO_CALL_FACTS_SINCE', [undefined, '', ' ', 1, '2026-12-25', '2026-12-25T00:00', '2026-02-30T00:00Z']],
  ]) {
    for (const value of invalid) {
      assert.equal(autoCallFactsAllowed({env:{...enabled, [key]:value}, recording:uploaded}), false, key+' '+value);
    }
  }
});

test('只认未撤销录音的原上传人和上传时间，起点含等号，转交和迟转写不补资格', () => {
  for (const recording of [null, undefined, {}, {...uploaded, revokedAt:after}, {...uploaded, state:'revoked'},
    ...[undefined, '', ' ', ' P-B', 'P-B,P-A', 'bad', 1].map(uploadedBy=>({...uploaded, uploadedBy})),
    ...[undefined, '', ' ', 1, '2026-12-26T00:00', '2026-04-31T00:00Z'].map(uploadedAt=>({...uploaded, uploadedAt}))]) {
    assert.equal(autoCallFactsAllowed({env:enabled, recording}), false);
    assert.equal(autoCallFactsAllowed({config:{autoCallFacts:true}, recording}), false);
  }
  for (const [uploadedAt, expected] of [[before,false], ['2026-12-25T16:00Z',true], [after,true]]) {
    assert.equal(autoCallFactsAllowed({env:enabled, recording:{...uploaded, uploadedAt}}), expected);
  }
  assert.equal(autoCallFactsAllowed({env:enabled, recording:{...uploaded, occurredAt:before}}), true);
  assert.equal(autoCallFactsAllowed({env:enabled, recording:{...uploaded, uploadedBy:'P-C'}, lead:{owner:{id:'P-B'}}}), false);
});

test('程序化开启仅按显式条件收窄，显式关闭和非法配置均不能被环境放宽', () => {
  const allowed = config => autoCallFactsAllowed({config:{autoCallFacts:true, ...config}, env:enabled, recording:uploaded});
  assert.equal(autoCallFactsAllowed({config:{autoCallFacts:true}, recording:uploaded}), true);
  assert.equal(allowed({autoCallFacts:false}), false);
  for (const autoCallFactsEmployees of ['P-A', 'P-B,?', '', null, []]) assert.equal(allowed({autoCallFactsEmployees}), false);
  for (const autoCallFactsSince of ['2026-12-26T00:00:01+08:00', '', null, '2026-02-30T00:00Z']) {
    assert.equal(allowed({autoCallFactsSince}), false);
  }
  const config = {autoCallFacts:true, autoCallFactsEmployees:['P-B'], autoCallFactsSince:after};
  assert.equal(autoCallFactsAllowed({config:{autoCallFacts:true, autoCallFactsEmployees:['P-B']}, recording:uploaded}), true);
  assert.equal(autoCallFactsAllowed({config:{autoCallFacts:true, autoCallFactsSince:after}, recording:uploaded}), true);
  assert.equal(autoCallFactsAllowed({config, recording:uploaded}), true);
  assert.equal(allowed({...config, autoCallFactsEmployees:['P-A']}), false);
  assert.equal(allowed({...config, autoCallFactsSince:'2027-01-01T00:00Z'}), false);
});

for (const [kind,field,value,expected] of [
  ['目标相邻','scale','我们现在有180名学生。',true],['规模','scale','我们目前有180名学生',true],['业务','business','我们主要做少儿美术',true],
  ['所在地','region','我们校区在武汉',true],['预算','budget','我们预算是三万元',false],
  ['目标','scale','我们明年目标有300名学生',false],['历史','scale','我们以前有300名学生',false],
  ['不明','scale','我们目前有180名学生',false],['多人','scale','我们目前有180名学生',false],
  ['无开关','scale','我们目前有180名学生',false],['否定','scale','我们没有180名学生',false],
  ['身份','role','我是校长',false],['联系','contact','我们不接受电话',false]
]) test('录音自动整理 '+kind,async()=>{
  const segments=['您校区情况怎么样',value,'请问您还有其他问题吗','我还想了解招生'].map((text,i)=>({
    text,speaker:i%2?'客户':'销售',speakerId:String(i%2),startSec:i,endSec:i+1}));
  if(kind==='目标相邻') segments[1].text+='明年目标是300人。';
  if(kind==='多人') segments[3].speakerId='2';
  if(kind==='不明') segments[1].speaker='未知';
  const turns=materialTurns({id:'a'},[],[{id:'b',state:'ready',speakerReviewPending:true,autoOrganization:kind!=='无开关',occurredAt:'2026-12-25T01:00Z',transcript:{segments}}]);
  assert.ok(turns.every(t=>!t.confirmed));
  const segment=segmentsFor(turns)[0];
  const rows=extractSegment(segment,{facts:[{ref:'t2',field,value,quote:value,level:'sure',subject:'customer',assertion:'statement'}]});
  assert.equal(rows.some(r=>r.confirmed),expected);
  if(expected) {
    assert.equal(rows[0].actor,'客户方（录音自动整理）');
    assert.equal((await verifyAutomaticFacts(rows,[],async()=>({result:{keep:[]}}),segment.rows)).some(r=>r.confirmed),false);
  }
});

// Core keeps customerFacts private. Intercept only its factory import during fixture loading,
// retaining the real material reader, hashing, queue and SQLite writes. Only the two models are fake.
async function loadCoreFixture() {
  const core = new URL('../sales-inbox/core/index.mjs', import.meta.url).href;
  const hook = registerHooks({resolve(name, context, next) {
    if (context.parentURL === core && name === '../customer-facts.mjs') return {url:import.meta.url, shortCircuit:true};
    return next(name, context);
  }});
  try { return (await import('./fixtures/b1-mobile.mjs')).fixture; }
  finally { hook.deregister(); }
}

const statements = [
  ['region', '我们校区在武汉'], ['business', '我们主要做少儿美术'], ['scale', '我们目前有180名学生'],
  ['budget', '我们预算是三万元'], ['annualRevenue', '我们年流水八十万元'], ['role', '我是校长'],
  ['contact', '现在可以打电话'],
];
const instances = new WeakMap();
export function createCustomerFacts(options) {
  const calls = [], reviews = [];
  const facts = realCustomerFacts({...options,
    generate: async ({messages}) => {
      calls.push(messages[0].text);
      return {result:{facts:statements.map(([field,quote], i)=>({
        field, value:quote, quote, ref:'t'+(2*i+2), level:'sure', subject:'customer', assertion:'statement',
        ...(field==='contact' && {explicit:true, restriction:'allowCall'}),
      }))}};
    },
    verify: async ({context:{conversation,candidates}}) => {
      reviews.push(conversation[0].text);
      return {result:{keep:candidates.map(c=>c.index)}};
    },
  });
  instances.set(options.config, {facts, calls, reviews, readMaterials:options.readMaterials});
  return facts;
}

function seedCalls(f) {
  const externalId = 'calls';
  const id = weComCustomerId(f.corp, externalId);
  f.customer(id, f.seller, {wecom:{corpId:f.corp, memberId:f.seller.name, externalId}});
  const other = f.employee('other', 'sales_rep');
  const lead = f.storage.getCustomer(id).body;
  f.write(db => {
    for (const [recordingId, uploadedBy, uploadedAt, editor, occurredAt] of [
      ['history', f.seller.id, before, 'system', after],
      ['transferred', other.id, after, 'system', after],
      ['pilot', f.seller.id, after, 'system', after],
      ['reviewed', f.seller.id, after, f.seller.id, before],
    ]) {
      const lines = editor==='system' ? statements.map(([,text])=>text) : ['以后别打电话', '我是校长'];
      const segments = lines.flatMap((text, i)=>[i ? '还有呢' : recordingId, text]).map((text,i)=>({
        text, speaker:i%2?'客户':'销售', speakerId:String(i%2), startSec:i, endSec:i+1,
      }));
      const row = {id:recordingId, customerId:id, tenant:lead.tenantKey, state:'ready', uploadedBy, uploadedAt,
        occurredAt, transcriptVersion:1, transcript:{segments}};
      db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)')
        .run(recordingId,id,row.tenant,recordingId,occurredAt,JSON.stringify(row));
      db.prepare('INSERT INTO audio_transcript_versions VALUES (?,?,?)')
        .run(recordingId,1,JSON.stringify({...row.transcript, editor, at:after}));
    }
  });
  return lead;
}

test('Core 切换录音试点仅重算入围分段，历史、转交、人工核对与另一实例保持原版本', async t => {
  const fixture = await loadCoreFixture();
  function setup() {
    const env = {...enabled, DSH_AUTO_CALL_FACTS:'0'};
    const customerFacts = {mode:'on'};
    const f = fixture(t, {env, customerFacts});
    const lead = seedCalls(f);
    env.DSH_AUTO_CALL_FACTS_EMPLOYEES = lead.owner.id;
    return {env, lead, ...instances.get(customerFacts)};
  }
  const {env, lead, facts, calls, reviews, readMaterials} = setup();
  const isolated = setup();
  const snapshot = () => facts.snapshot(lead);
  const run = () => facts.organize(lead, {limit:4});
  const off = snapshot();
  assert.equal(off.segments.length, 4);
  assert.ok(off.turns.every(t=>!Object.hasOwn(t.location,'autoOrganization')));
  assert.equal((await run()).done, 4);
  assert.deepEqual(calls.splice(0).sort(), ['history','pilot','reviewed','transferred']);
  reviews.length = 0;

  env.DSH_AUTO_CALL_FACTS = '1';
  isolated.env.DSH_AUTO_CALL_FACTS = '1';
  delete isolated.env.DSH_AUTO_CALL_FACTS_EMPLOYEES;
  const on = snapshot();
  const materials = readMaterials(lead);
  assert.deepEqual(materials.filter(r=>Object.hasOwn(r,'autoOrganization')).map(r=>r.id), ['pilot']);
  assert.equal(materials.find(r=>r.id==='pilot').speakerReviewPending, true);
  for (const id of ['history','transferred','reviewed','pilot']) {
    const turns = view => view.turns.filter(t=>t.sourceId===id);
    const parts = view => view.segments.filter(s=>s.material==='recording:'+id);
    const current = turns(on);
    assert.ok(current.length && parts(on).length);
    if (id !== 'pilot') {
      assert.equal(JSON.stringify(current), JSON.stringify(turns(off)), id);
      assert.deepEqual(parts(on).map(s=>s.hash), parts(off).map(s=>s.hash), id);
      assert.ok(parts(on).every(s=>s.saved?.status==='done' && s.saved.attempts===1));
      assert.equal(current.some(t=>t.confirmed), id==='reviewed');
    } else {
      assert.notEqual(parts(on)[0].hash, parts(off)[0].hash);
      assert.ok(current.some(t=>t.role==='客户'));
      for (const turn of current) {
        assert.equal(turn.location.autoOrganization, turn.role==='客户' ? true : undefined);
        assert.equal(turn.speaker, '说话人待核对');
        assert.equal(turn.confirmed, false);
      }
    }
  }
  assert.deepEqual(isolated.facts.snapshot(isolated.lead).segments, off.segments);
  isolated.env.DSH_AUTO_CALL_FACTS_EMPLOYEES = isolated.lead.owner.id;
  for (const cutoff of ['2027-01-01T00:00Z', '2026-02-30T00:00Z']) {
    isolated.env.DSH_AUTO_CALL_FACTS_SINCE = cutoff;
    assert.deepEqual(isolated.facts.snapshot(isolated.lead).segments, off.segments);
    assert.deepEqual(snapshot().turns, on.turns);
  }
  assert.equal(on.progress.pending, 1);
  assert.equal((await run()).complete, true);
  const view = facts.project(lead, {fields:{}, activities:[]});
  const confirmed = view.evidence.filter(r=>r.sourceId==='pilot' && r.confirmed);
  assert.deepEqual(confirmed.map(r=>r.field).sort(), ['business','region','scale']);
  assert.ok(confirmed.every(r=>r.actor==='客户方（录音自动整理）' && r.eligible===false));
  assert.equal(view.fields.budget.value, '');
  assert.equal(view.fields.annualRevenue.value, '');
  assert.equal(view.controls.channel.kind, 'textOnly');
  const grades = facts.gradeSources(lead);
  assert.ok(grades.confirmed.has('recording:reviewed:1'));
  assert.ok(on.turns.filter(t=>t.sourceId!=='reviewed').every(t=>!grades.confirmed.has(t.evidenceId)));

  for (const flag of ['0','1']) {
    env.DSH_AUTO_CALL_FACTS = flag;
    assert.equal((await run()).complete, true);
    assert.deepEqual(snapshot().turns, flag==='1' ? on.turns : off.turns);
  }
  assert.deepEqual(calls, ['pilot']);
  assert.deepEqual(reviews, ['pilot']);
});
