import test from 'node:test';
import assert from 'node:assert/strict';
import {materialTurns,segmentsFor,extractSegment,verifyAutomaticFacts} from '../sales-inbox/customer-fact-materials.mjs';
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
