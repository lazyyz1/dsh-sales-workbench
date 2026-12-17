import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './fixtures/b1-mobile.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { transcriptPosition } from '../sales-inbox/customer-media.mjs';
import { request as send } from 'node:http';
import { once } from 'node:events';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';

const wav=Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000','hex'),Buffer.alloc(16000)]);
async function upload(f) {
  const key='voice';
  const id=weComCustomerId(f.corp,key);
  f.customer(id,f.seller,{wecom:{corpId:f.corp,memberId:f.seller.name,externalId:key}});
  const token=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name}).token;
  const relative='customers/'+id;
  const route='/sales/m-api/'+relative+'/recordings';
  const raw=await f.core.routes.get(routeFor(route).path)(new Request('https://local.invalid'+route+'?extension=wav',{
    method:'POST',headers:{'content-type':'audio/wav',authorization:'Bearer '+token},body:wav}));
  assert.equal(raw.status,202);
  const { recording:{ recordingId } }=await raw.json();
  const path=relative+'/followups/transcript';
  return {id, recordingId,relative,path,read:path+'?recordingId='+recordingId};
}

test('手机网关 · 转写读取、本人重试、分页和拒绝越权均经过真实路由', async t=>{
  let count = 0;
  const f = fixture(t,{transcribe:async()=>{
    if (!count++) throw Error('offline');
    return {segments:Array.from({length:27},(_,i)=>({startSec:i/30,endSec:(i+1)/30,
      speaker:i%2?'客户':'销售',text:'合成对话'+i}))};
  }});
  const { path, read, recordingId, id } = await upload(f);
  await f.core.recordings.tick();
  const origin = new URL('https://sales.example');
  const gateway = createSalesGateway({readConfig:()=>({origin}),upstream:origin.origin,fetchImpl:(url,init)=>{
    const req=new Request(url,init);
    return f.core.routes.get(routeFor(new URL(req.url).pathname).path)(req);
  }});
  gateway.listen(0,'127.0.0.1');
  await once(gateway,'listening');
  t.after(()=>new Promise(resolve=>gateway.close(resolve)));
  const seller=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name}).token;
  const viewer=f.sessions.issue(f.boss.id,{sessionKind:'boss_feishu'}).token;
  async function call(suffix, token, status, body) {
    const res=await new Promise((resolve,reject)=>send({hostname:'127.0.0.1',port:gateway.address().port,agent:false,
      path:'/sales/m-api/'+suffix,method:body?'POST':'GET', headers:{host:origin.host,
        ...(token && {authorization:'Bearer '+token}),...(body && {origin:origin.origin,'content-type':'application/json'})}},
      resolve).on('error',reject).end(body && JSON.stringify(body)));
    const data=JSON.parse(Buffer.concat(await Array.fromAsync(res)).toString());
    assert.equal(res.statusCode,status,data.error);
    return data;
  }
  await call(read,null,401);
  assert.equal((await call(read,seller,200)).canRetry,true);
  assert.equal((await call(read,viewer,200)).canRetry,false);
  const retry={recordingId,version:0,action:'retry'};
  await call(path,viewer,403,retry);
  assert.equal((await call(path,seller,200,retry)).state,'queued');
  await f.core.recordings.tick();
  const first=await call(read,seller,200);
  assert.equal(first.total,27);
  assert.equal(first.duration,1);
  assert.deepEqual(first.lines.slice(0,2).map(line=>line.speaker), ['销售','客户']);
  assert.deepEqual(transcriptPosition(first,0.82),{offset:24,index:null});
  assert.equal((await call(read+'&version=1&offset=24',viewer,200)).lines[0].index,24);
  await call(read.replace(id,'absent'),seller,404);
  await call(read.replace('transcript','transcript-extra'),seller,404);
});

test('录音 · 失败后本人可重新排队，防止跨客户、跨角色或重复操作。自动转写只生成待核对项', async t=>{
  let n=0;
  const f=fixture(t,{env:{DSH_SALES_READONLY_VIEWERS:'*'},transcribe:async()=>{
    if (!n++) throw new Error('offline');
    return {segments:[{startSec:0,endSec:1,speaker:'客户',text:'明天下午三点给我回电'}]};
  }});
  const {id,recordingId,path,read,relative}=await upload(f);
  f.customer('other');
  const before=(await f.http(relative+'/followups')).mediaRevision;
  await f.core.recordings.tick();
  const failed=await f.http(read);
  assert.deepEqual([failed.state,failed.canRetry,failed.total],['failed',true,0]);
  assert.notEqual((await f.http(relative+'/followups')).mediaRevision,before);
  const body={action:'retry',recordingId,version:0};
  await f.http(path,{body,who:f.boss,status:403});
  await f.http(path,{body:{...body,action:'correct'},status:400});
  await f.http(path,{body:{...body,version:4},status:409});
  await f.http(read.replace(id,'other'),{status:404});
  assert.equal((await f.http(path,{body})).state,'queued');
  await f.http(path,{body,status:409});
  await f.core.recordings.tick();
  const ready=await f.http(read);
  assert.equal(ready.state,'ready');
  assert.equal(ready.lines[0].text,'明天下午三点给我回电');
  assert.equal(ready.canRetry,false);
  const e=await f.http(relative+'/evidence');
  assert.equal(e.recordings[0].state,'ready');
  assert.equal(e.recordings[0].transcript,undefined);
  const plans=await f.http(relative+'/followups');
  assert.deepEqual(plans.items.map(item=>[item.kind,item.state,item.sourceType]),[['check','review','phone_asr']]);
});

test('转写分页与版本绑定，已撤销不可查；只读查阅留痕，不返回内部元数据',async t=>{
  const f=fixture(t,{env:{DSH_SALES_READONLY_VIEWERS:'*'}});
  const {read,id,recordingId}=await upload(f);
  const job=f.core.recordings.claim();
  f.core.recordings.finish(job,{segments:Array.from({length:27},(_,i)=>({startSec:i/30,endSec:(i+1)/30,
    speaker:'客户',text:'第'+i+'句，手机号13811112222'}))});
  const first=await f.http(read,{who:f.boss});
  assert.deepEqual([first.total,first.lines.length,first.nextOffset,first.version],[27,24,24,1]);
  assert.equal(first.lines[0].endSec, 1/30);
  assert.deepEqual(first.pageStarts,[0,24/30]);
  assert.deepEqual(transcriptPosition(first,0.01),{offset:0,index:0});
  assert.deepEqual(transcriptPosition(first,0.83),{offset:24,index:null});
  const last=await f.http(read+'&version=1&offset=24');
  assert.deepEqual(transcriptPosition(last,0.83),{offset:24,index:24});
  assert.deepEqual(transcriptPosition(last,0.01),{offset:0,index:null});
  assert.deepEqual(transcriptPosition(last,0.99),{offset:24,index:null});
  assert.doesNotMatch(JSON.stringify(first),/13811112222|mediaUrl|sha256|uploadedBy/);
  assert.equal((await f.http(read+'&version=1&offset=24')).lines.length,3);
  await f.http(read+'&version=0&offset=24',{status:409});
  await f.http(read+'&offset=24',{status:400});
  const logs=await f.http('view-audit',{who:f.admin});
  assert.ok(logs.items.some(entry=>entry.customerId===id && entry.resourceId===recordingId && entry.resourceType==='recording'));
  f.write(db=>db.prepare("UPDATE phone_recordings SET body=json_set(body,'$.revokedAt',?) WHERE recording_id=?").run(new Date(f.now()).toISOString(),recordingId));
  await f.http(read,{status:404});
});
