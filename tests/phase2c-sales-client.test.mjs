import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

// Only the DOM mount is stubbed. The frame, client factory, ticket cache and
// authenticated transport are the real team implementations.
const page = readFileSync(new URL('../sales-inbox/sales-team.js',import.meta.url),'utf8')
  .replace("await import('/sales/team-static/sales-team-renderer.js')", 'renderer');
const bundle = buildClient().replace('    if (teamMode) return { SalesPanel };',
  '    if (teamMode) return { SalesPanel, v2Session, v2Request, v2ResetSession, salesApi };');
const origin = 'https://office.invalid';
const employer = 'P-synthetic';
const boot = { person:{id:employer,name:'测试销售'}, salesAccess:true, bootstrap:true };
const answer = (status=200,data={})=>Response.json(data,{status});
const failure = (status,code)=>answer(status,{code});
const token = value=>answer(200,{token:value,expiresAt:Date.now()+3600000,sessionKind:'sales_pc'});

async function mount({ bootstrap=answer(200,boot), standalone=true, sameFrame=true, storageBlocked=false }={}) {
  const calls=[], messages=[], handlers=[], lifecycle=new Map();
  const app={replaceChildren(...rows){ this.children=rows; },addEventListener(){},querySelector(){return null;}};
  const result={released:0,loginPrompts:0};
  const feedback={dataset:{}};
  const frame={dataset:{salesEmployee:employer}, isConnected:true};
  const parent={postMessage:(msg,to)=>messages.push({msg,to})};
  const location=new URL(origin+'/sales/team?desktop=1'+(standalone?'&standalone=1':''));
  const win={parent,top:parent,frameElement:sameFrame?frame:null,location,
    addEventListener:(event,fn)=>lifecycle.set(event,fn)};
  const document={
    body:{dataset:{}},documentElement:{dataset:{}},
    querySelector:selector=>selector==='#app'?app:selector==='#feedback'?feedback:{
      content:{cloneNode(){result.loginPrompts++;return 'login';}},
    },
  };
  const context={window:win,location,document,URL,URLSearchParams,Headers,Response,AbortController,AbortSignal,
    setTimeout,clearTimeout,console,localStorage:{getItem(){if(storageBlocked)throw Error('storage unavailable');return 'dark';}},
    fetch:async (target,init={})=>{
      const url=new URL(target,origin);
      calls.push({url,init});
      if (url.searchParams.get('view')==='bootstrap') return bootstrap;
      const handle=handlers.shift();
      assert.ok(handle,'Unexpected request: '+url.pathname);
      return handle(url,init);
    },
    renderer:{mountSalesWorkbench:async (node,data,callbacks)=>{
      result.mounted=data.person.id;
      result.callbacks=callbacks;
      node.replaceChildren('fixture-app');
      return ()=>result.released++;
    }}};
  await runInNewContext('(async()=>{'+page+'\n})()',context);
  let client;
  if(result.mounted){
    win[Symbol.for('dsh-sales-inbox.team-view')]=factory=>{ client=factory(()=>({}),{team:true,onSessionExpired:result.callbacks.onSessionExpired}); };
    runInNewContext(bundle,context);
  }
  const bridge=win[Symbol.for('dsh-sales-inbox.web-frame')];
  return {app,document,result,bridge,client,frame,feedback,calls,messages,handlers,lifecycle};
}

test('独立内页拒绝未握手状态的错人、无资格、登录过期和不可验情况，不回落主机或第二个登录页',async()=>{
  for(const response of [answer(200,{...boot,person:{id:'P-other'}}),answer(200,{...boot,salesAccess:false}),
    answer(200,{...boot,boardOnly:true}),failure(401,'LOGIN_REQUIRED'),failure(403,'PLUGIN_DENIED'),failure(503,'UPSTREAM_UNAVAILABLE')]){
    const f=await mount({bootstrap:response});
    assert.equal(f.result.mounted,undefined);
    assert.equal(f.result.loginPrompts,0);
    assert.equal(f.calls.length,1);
    assert.equal(f.calls[0].init.headers.get('X-Sales-Employee-ID'),employer);
    assert.equal(f.messages.length,1);
    assert.equal(f.messages[0].to,origin);
    assert.equal(f.messages[0].msg.type,'SALES_LOGOUT');
    assert.equal(f.messages[0].msg.generation,0);
    assert.match(f.messages[0].msg.requestId,/^expired-/);
    assert.deepEqual(f.app.children,[]);
  }
  const none=await mount({sameFrame:false});
  assert.equal(none.calls.length,0);
  assert.equal(none.result.mounted,undefined);
});

test('正式 React 工厂用独立传输，只有同源销售请求获得已核验的员工头，普通 403 不影响原会话',async()=>{
  const f=await mount();
  assert.equal(f.result.mounted,employer);
  assert.equal(f.document.documentElement.dataset.theme,'dark');
  f.bridge.acknowledge(4,f.client.v2ResetSession);
  f.handlers.push(()=>token('first'),()=>answer(200,{items:[]}),()=>failure(403,'READ_ONLY'),()=>answer(200,{ok:true}));
  assert.deepEqual((await f.client.v2Request('/customers')).items,[]);
  await assert.rejects(f.client.v2Request('/customers/test/quick-note',{method:'POST',json:{}}),{code:'READ_ONLY'});
  assert.equal(f.bridge.closed,false);
  await f.bridge.fetch('/office-api/wecom/transfers',{method:'POST',headers:{'X-Sales-Employee-ID':'wrong'}});
  for(const call of f.calls){
    assert.equal(call.init.headers.get('X-Sales-Employee-ID'),employer);
    assert.equal(call.init.redirect,'error');
    assert.equal(call.init.credentials,'same-origin');
  }
  assert.equal(f.calls[2].init.headers.get('authorization'),'Bearer first');
  for(const url of ['https://other.invalid/sales/team-api/customers','/api/sales/setup','/office-api/admin/employees','/sales/team-api/../../other']){
    await assert.rejects(f.bridge.fetch(url),/仅允许/);
  }
  assert.equal(f.calls.length,5);
  assert.equal(f.messages.length,0);
});

test('派生票明确到期可续签一次，撤权、员工变化与上游失联清屏并中止旧请求',async()=>{
  for (const [status,code] of [[401,'LOGIN_REQUIRED'],[403,'MOBILE_ACCESS_REVOKED'],[403,'SALES_ACCESS_REVOKED'],[503,'UPSTREAM_UNAVAILABLE']]){
    const f=await mount({storageBlocked:true});
    f.bridge.acknowledge(9,f.client.v2ResetSession);
    f.handlers.push(()=>token('initial'),()=>failure(401,'MOBILE_SESSION_EXPIRED'),()=>token('renewed'),()=>answer(200,{ok:true}));
    assert.equal((await f.client.v2Request('/customers')).ok,true);
    assert.equal(f.calls.at(-1).init.headers.get('authorization'),'Bearer renewed');
    assert.equal(f.messages.length,0);
    f.handlers.push(()=>failure(status,code));
    await assert.rejects(f.client.v2Request('/customers/test/quick-note',{method:'POST',json:{version:1}}));
    assert.equal(f.calls.filter(c=>c.url.pathname.endsWith('/quick-note')).length,1);
    assert.equal(f.result.released,1);
    assert.equal(f.messages.length,1);
    assert.equal(f.messages[0].msg.generation,9);
    assert.deepEqual(f.app.children,[]);
    assert.ok(f.calls.at(-1).init.signal.aborted);
    await assert.rejects(f.client.v2Session());
    assert.equal(f.calls.length,6);
  }
});

test('3C 灰度回退时内页清除旧请求，不重试写入，不发起公司登出', async () => {
  const f = await mount();
  f.bridge.acknowledge(3, f.client.v2ResetSession);
  f.handlers.push(() => token('initial'), () => answer(403, { code:'PLUGIN_DENIED', standaloneDisabled:true }));
  await assert.rejects(f.client.v2Request('/customers/test/quick-note', { method:'POST', json:{version:1} }));
  assert.equal(f.result.released, 1);
  assert.equal(f.messages.length, 1);
  assert.match(f.messages[0].msg.requestId, /^expired-entry-/);
  assert.equal(f.calls.filter(c => c.url.pathname.endsWith('/quick-note')).length, 1);
  assert.equal(f.calls.some(c => c.url.pathname.includes('logout')), false);
});

test('换员工和页面卸载时在途票据不能填回，独立内页退出不重复请求公司登出',async()=>{
  for(const end of ['switch','pagehide','logout']){
    const f=await mount();
    f.bridge.acknowledge(6,f.client.v2ResetSession);
    let respond;
    f.handlers.push(()=>new Promise(resolve=>{respond=resolve;}));
    const pending=f.client.v2Request('/customers/late/quick-note',{method:'POST',json:{version:1}});
    if(end==='switch') f.frame.dataset.salesEmployee='P-new';
    if(end==='pagehide') f.lifecycle.get('pagehide')();
    if(end==='logout') f.result.callbacks.onLogout();
    respond(token('late'));
    await assert.rejects(pending);
    assert.equal(f.calls.length,2);
    assert.ok(f.calls[1].init.signal.aborted);
    assert.equal(f.result.released,1);
    assert.equal(f.messages.length,end==='switch'?1:0);
    assert.equal(f.result.loginPrompts,0);
  }
});

test('旧团队入口维持原加载及过期流程，主题恢复不使用内联脚本',async()=>{
  const html=readFileSync(new URL('../sales-inbox/sales-team.html',import.meta.url),'utf8');
  assert.doesNotMatch(html,/<script\b(?![^>]*\bsrc=)/i);
  const old=await mount({standalone:false});
  assert.equal(old.bridge,undefined);
  assert.equal(old.result.mounted,employer);
  assert.equal(old.calls[0].init.headers,undefined);
  old.result.callbacks.onSessionExpired();
  assert.equal(old.result.loginPrompts,1);
  assert.equal(old.calls.length,1);
});
