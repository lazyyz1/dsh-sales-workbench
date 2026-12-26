import test from 'node:test';
import assert from 'node:assert/strict';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { createCoachRoute, createGeneralCoachRoute, coachRouteSpec, generalCoachRouteSpec }
  from '../sales-inbox/modules/sidebar/coach-route.mjs';
import { certifyOfficialKnowledge } from '../sales-inbox/modules/sidebar/pricing-source-guard.mjs';

// 通过旧协议的实际 HTTP/SSE 适配器，生成器刻意不做任何审核。
function protocol({general=false,tenantKey='team',certified=true}={}) {
  const signal=new AbortController().signal;
  const identity={person:{id:'rep'},actor:actorContext('rep','sales_rep',()=>{},{tenantId:'team'}),
    workspaceTenant:()=>'team',session:{sessionKind:'sales_wecom',corpId:'corp',bindingId:7}};
  const lead={id:'C1',tenantKey:'team',owner:{id:'rep'},wecom:{corpId:'corp'},
    crmV2:{stage:'contacting',sabcGrade:'A',gradeSource:'manual',identity:'single_owner'}};
  const candidates=[{ref:'K1',product:'晨露坊',excerpt:'晨露坊收费3160元/人',official:true}];
  if (certified) certifyOfficialKnowledge(candidates,{tenantKey});
  let calls=0;
  const route=(general?createGeneralCoachRoute:createCoachRoute)({
    pricingSourceGuard:true,storage:{getCustomer:()=>({body:lead})},mobileAuth:()=>identity,
    customerAccess:{authorize(){}},chatWorkspace:{readMessages:()=>[],customerFactsCompact:()=>({count:0})},
    streams:{register:()=>({signal,release(){}})},
    budget:{run:async(_,run,{prepare})=>run(signal,await prepare(signal))},
    loadKnowledge:()=>({status:'matched',candidates}),
    generate:async(context,_,send,ready)=>{
      calls++;
      ready();
      const text='晨露坊收费3160元/人。赠送陪跑。晨露坊特批价1980元。';
      if (general) return {text,refs:['K1']};
      send('section',{name:'diagnosis'});
      for (const ch of text) send('delta',{text:ch});
      send('section',{name:'approach'});
      send('delta',{text:'不能承诺免费赠听或送软件。'});
      return ['给您免费送全套','延长有效期','晨露坊收费3160元/人','晨露坊收费1980元/人']
        .map((text,i)=>({text,id:'D'+i,refs:['K1']}));
    }});
  const post=async()=>{
    const url='https://offline.invalid'+(general?generalCoachRouteSpec:coachRouteSpec).path;
    return route(new Request(url,{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({requestId:'r',question:'怎么介绍晨露坊？',...(!general && {customerId:lead.id})})}));
  };
  return {post,candidates,count:()=>calls};
}

test('旧侧栏逐字分帧、草稿、同键重放及撤销后拒绝旧回执',async()=>{
  const api=protocol();
  const raw=await (await api.post()).text();
  assert.match(raw,/event: done/);
  assert.doesNotMatch(raw,/1980|特批|赠送陪跑|免费送全套|延长有效期/);
  assert.match(raw,/不能承诺免费赠听或送软件/);
  const drafts=JSON.parse(raw.match(/event: drafts\ndata: (.*)/)[1]).items;
  assert.deepEqual(drafts.map(d=>d.priceVerification.priceUnverified),[false,true]);
  assert.match(drafts[0].text,/3160/);
  assert.match(drafts[1].text,/待核价/);
  assert.equal(await (await api.post()).text(),raw);
  api.candidates[0].revoked=true;
  const stale=await api.post();
  assert.equal(stale.status,409);
  assert.doesNotMatch(await stale.text(),/3160/);
  assert.equal(api.count(),1);
});

test('侧栏与通用问答均拒绝未签发、跨租户的数字及非数字承诺',async()=>{
  for (const general of [false,true]) for (const params of [{certified:false},{tenantKey:'another'}]) {
    const api=protocol({general,...params});
    const raw=await (await api.post()).text();
    assert.match(raw,/event: done/);
    assert.match(raw,/待核价/);
    assert.doesNotMatch(raw,/3160|1980|特批|赠送陪跑|免费送全套|延长有效期/);
  }
});
