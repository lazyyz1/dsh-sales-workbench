import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerMediaBrief} from '../deploy/linux/office-media-brief.mjs';

const sample = {schemaVersion:1,asOf:'2026-12-24T01:02:03.000Z',scope:'self',status:'ok',
  videoCount:1,taskCount:1,entry:'/media',items:[{videoId:'TEST-001',version:1,totalPlays:null,tasks:['cut.upload']}]};

function setup() {
  const agent = { session:{} }, session = agent.session;
  const host = {
    enabled:true, checks:0, reads:0, agent, value:sample, defineTool:t=>t,
    tools:{register(tool,options){host.tool=tool;host.options=options;}},
    binding:{
      async revalidate() { host.checks++; return host.checks !== host.denyAt; },
      async read(path,opts) {
        host.reads++;
        assert.equal(path,'/media/api/v1/workbench/brief');
        assert.equal(opts.method,'GET');
        assert.equal(opts.redirect,'error');
        host.interrupt?.();
        return Response.json(host.value);
      },
    },
    call:(args={})=>host.tool.execute(args,{agent}),
    install:()=>registerMediaBrief({tools:host.tools,defineTool:host.defineTool,enabled:()=>host.enabled,
      bindingFor:(a,s)=>a===agent && s===session && host.binding}),
  };
  return host;
}

test('媒体只读工具仅在授权会话启用，拒绝指定员工、工具改写地址或插入操作',async()=>{
  const host=setup();
  host.enabled=false; host.install();
  assert.equal(host.tool,undefined);
  host.enabled=true; host.install();
  assert.equal(host.options.when({agent:{session:{}}}),false);
  assert.equal(host.options.when({agent:host.agent}),true);
  for(const args of [{personId:'x'},{path:'/other'},{method:'POST'}]) await assert.rejects(host.call(args));
  assert.equal(host.reads,0);
  host.value={...sample,budget:'hidden',items:[{...sample.items[0],content:'hidden',token:'hidden'}]};
  assert.deepEqual(JSON.parse((await host.call()).data),sample);
  assert.equal(host.checks,2);
  for(const bad of [{scope:'all'},{status:'unassigned'},{items:[{...sample.items[0],tasks:['fund.transfer']}]},
    {entry:'https://outside.invalid'},{videoCount:-1}]) {
    host.value={...sample,...bad};
    await assert.rejects(host.call());
  }
});

test('媒体只读工具在请求前后复核，撤权、换会话、身份服务中断或单独关闭时不回传',async()=>{
  for (const interrupt of [h=>h.enabled=false,h=>h.agent.session={},h=>h.denyAt=2,h=>h.binding=null]) {
    const h=setup(); h.install(); h.interrupt=()=>interrupt(h);
    await assert.rejects(h.call(),/无法核对/);
    assert.equal(h.reads,1);
  }
  const h=setup(); h.install(); h.denyAt=1;
  await assert.rejects(h.call());
  assert.equal(h.reads,0);
  h.binding.revalidate=()=>{throw Error('private detail')};
  await assert.rejects(h.call(),e=>!e.message.includes('private detail'));
});
