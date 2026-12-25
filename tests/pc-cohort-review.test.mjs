import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

const owner='P-seller';
const data=(changes={})=>({schemaVersion:1,businessDate:'2026-12-24',asOf:'2026-12-25T13:59:59Z',
  status:'ok',total:6,followed:1,actionable:4,items:['attemptOnly','noEvidence','verifyTarget','noEvidence']
    .map((reason,i)=>({customerId:'c'+i,customerName:'客户'+i,reason})),...changes});

function setup() {
  const events=new EventTarget(), document=Object.assign(new EventTarget(),{hidden:false});
  let factory, now=10000;
  const timers=new Map(), requests=[], views=[];
  function advance(ms) {
    now+=ms;
    for(const [fn,end] of [...timers]) if(end<=now && timers.delete(fn)) fn();
  }
  const source=buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, reviewSnapshot, watchReview, invalidateReview, v2ResetSession, v2Session, v2Request };');
  let sessionOwner=owner;
  const fetch=async url=>{
    assert.equal(url,'/sales/team-api/pc-mobile-session');
    return Response.json({token:'synthetic',cohortReviewFor:sessionOwner,expiresAt:now+7200000});
  };
  events[Symbol.for('dsh-sales-inbox.team-view')]=f=>{factory=f;};
  events.location=new URL('http://localhost/');
  runInNewContext(source,{window:events,document,navigator:{onLine:true},URL,URLSearchParams,Headers,AbortController,
    Event,Intl,fetch,Date:class extends Date{static now(){return now;}},
    setTimeout(fn,ms){timers.set(fn,now+ms);return fn},clearTimeout(fn){timers.delete(fn)}});
  const api=factory(()=>({}),{team:true});
  const request=(path,opts)=>new Promise((resolve,reject)=>requests.push({path,...opts,resolve,reject}));
  const watch=()=>api.watchReview(owner,view=>views.push(view),request);
  return {api,watch,advance,events,document,requests,views,timers,switchTo:id=>{sessionOwner=id}};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('电脑核对卡只认服务端同批数据，校验四态子集、日期、重复户与未知原因',()=>{
  const {api:{reviewSnapshot}}=setup();
  const ok=reviewSnapshot(data());
  assert.equal(ok.items.length,4);
  assert.deepEqual(Array.from(ok.items,x=>x.customerId),['c0','c1','c2','c3']);
  assert.equal(ok.nextCutoff,Date.parse('2026-12-25T14:00:00Z'));
  for(const changes of [{actionable:1},{total:3},{businessDate:'2026-12-23'},{asOf:'2026-12-25T14:00:00Z'},
    {items:Array(4).fill(data().items[0])},{schemaVersion:2},{items:[{...data().items[0],reason:'timePending'}],actionable:1}])
    assert.equal(reviewSnapshot(data(changes)).status,'unavailable');
  for(const status of ['partial','unavailable']) {
    const result=reviewSnapshot(data({status}));
    assert.equal(result.status,status);
    assert.equal(result.items,undefined);
    assert.equal(result.actionable,undefined);
  }
  assert.equal(reviewSnapshot(data({total:0,followed:0,items:[],actionable:0})).status,'ok');
});

test('电脑核对卡未放行不查询，旧响应不能恢复名单，换人后不借新票重试',async()=>{
  const f=setup(), w=f.watch();
  assert.equal(f.requests.length,0);
  await f.api.v2Session();
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].path,'/customers/cohort-review/mine');
  assert.equal(f.requests[0].reviewOwner,owner);
  w.refresh();
  assert.ok(f.requests[0].signal.aborted);
  f.requests[1].resolve(data({items:[],actionable:0}));await flush();
  f.requests[0].resolve(data());await flush();
  assert.equal(f.views.at(-1).items.length,0);
  w.refresh();f.api.v2ResetSession();f.requests[2].resolve(data());await flush();
  assert.equal(f.views.at(-1),null);
  f.switchTo('P-other');await f.api.v2Session();
  assert.equal(f.requests.length,3);
  await assert.rejects(f.api.v2Request('/customers/cohort-review/mine',{reviewOwner:owner}),{status:403});
  w.close();assert.equal(f.timers.size,0);
});

test('电脑核对卡点击前复核且不打开已转交客户，权限错误和临时错误分别处理',async()=>{
  const f=setup();await f.api.v2Session();const w=f.watch();
  f.requests[0].resolve(data());await flush();
  let opened=0;
  w.refresh({id:'c0',open(){opened++}});
  f.requests.at(-1).resolve(data({actionable:3,items:data().items.slice(1)}));await flush();
  assert.equal(opened,0);
  assert.equal(f.views.at(-1).actionable,3);
  w.refresh(); f.requests.at(-1).reject({status:503});await flush();
  assert.equal(f.views.at(-1).status,'unavailable');
  assert.equal(f.views.at(-1).items,undefined);
  w.refresh(); f.requests.at(-1).resolve(data({status:'partial'}));await flush();
  assert.equal(f.views.at(-1).status,'partial');
  f.advance(1000);
  assert.ok(f.requests.at(-1).signal.aborted===false);
  f.requests.at(-1).resolve(data());await flush();
  assert.equal(f.views.at(-1).items,undefined);
  w.refresh();f.requests.at(-1).reject({status:404});await flush();
  assert.equal(f.views.at(-1),null);
  assert.equal(f.timers.size,0);
  w.close();
});

test('电脑核对卡关卡和材料失效时立刻移除名单，卸载后迟到回包不能再打开客户',async()=>{
  const f=setup();f.switchTo(undefined);await f.api.v2Session();const w=f.watch();
  f.events.dispatchEvent(new Event('focus'));f.advance(60000);
  assert.equal(f.requests.length,0);
  f.switchTo(owner);await f.api.v2Session(true);
  f.requests.at(-1).resolve(data());await flush();
  assert.equal(f.views.at(-1).actionable,4);
  f.api.invalidateReview();
  assert.equal(f.views.at(-1),null);
  f.advance(100);
  assert.equal(f.requests.length,2);
  let picked=false;
  w.refresh({id:'c0',open(){picked=true}});
  w.close();
  f.requests.at(-1).resolve(data());await flush();
  assert.equal(picked,false);
  assert.equal(f.views.at(-1),null);
  assert.equal(f.timers.size,0);
});

test('电脑核对卡 22 点切日中止旧请求，离线、隐藏、失权、回退均不保留原名单',async()=>{
  const f=setup();await f.api.v2Session();const w=f.watch();
  f.requests[0].resolve(data());await flush();
  w.refresh();f.advance(1000);
  assert.ok(f.requests[1].signal.aborted);
  f.requests[1].resolve(data());await flush();
  assert.equal(f.views.at(-1)?.items,undefined);
  f.requests.at(-1).resolve(data({businessDate:'2026-12-25',asOf:'2026-12-25T14:00:00Z'}));await flush();
  assert.equal(f.views.at(-1).businessDate,'2026-12-25');
  f.events.dispatchEvent(new Event('offline'));assert.equal(f.views.at(-1)?.items,undefined);
  f.document.hidden=true;f.document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(f.views.at(-1),null);
  f.document.hidden=false;f.document.dispatchEvent(new Event('visibilitychange'));f.advance(150);
  f.requests.at(-1).reject({status:403});await flush();
  assert.equal(f.views.at(-1),null);
  const count=f.requests.length;
  f.advance(90000);assert.equal(f.requests.length,count);
  w.close();assert.equal(f.timers.size,0);
});
