import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { externalGrants } from '../sales-inbox/core/external-grants.mjs';
import { isMediaHotDisabled } from '../sales-inbox/core/external-proof.mjs';

test('platform: persistent gate is closed on missing or invalid state, including a fresh process', t => {
  const dir = mkdtempSync(join(tmpdir(), 'office-state-'));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const file = join(dir,'switch');
  const env = { OFFICE_MEDIA_STATE_FILE: file };
  assert.equal(isMediaHotDisabled(env),true);
  for (const [state,expected] of [['enabled',true],['enabled:'+ 'a'.repeat(32),false],['disabled',true]]) {
    writeFileSync(file,state);
    assert.equal(isMediaHotDisabled(env),expected);
  }
});

test('platform: kill pauses delivery but persists departure in the same transaction', t => {
  const dir = mkdtempSync(join(tmpdir(),'media-off-'));
  const storage = initializeWorkbench(dir);
  t.after(() => { storage.close(); rmSync(dir,{recursive:true,force:true}); });
  const {directory}=createSalesAccounts({storage,office:true});
  const person = directory.login({appId:'cli_test',userId:'mine',name:'Test',tenantKey:'corp',openId:'ou_test'},undefined,{unassigned:true});
  externalGrants(storage,Date.now);
  const file=join(dir,'stop');
  writeFileSync(file,'disabled');
  const prior=process.env.OFFICE_MEDIA_KILL_FILE;
  process.env.OFFICE_MEDIA_KILL_FILE=file;
  try { directory.offboard(person.id,null,'offboarding-revoke',{source:'feishu-event'}); }
  finally {
    if(prior===undefined)delete process.env.OFFICE_MEDIA_KILL_FILE;
    else process.env.OFFICE_MEDIA_KILL_FILE=prior;
  }
  assert.equal(storage.read(db=>db.prepare('SELECT count(*) n FROM office_external_outbox').get().n),1);
});

import http from 'node:http';
import { EventEmitter, once } from 'node:events';
import { createHarnessPool, createOfficeGateway } from '../deploy/linux/office-gateway.mjs';
import { publishState } from '../deploy/linux/office-media-control.mjs';
const listen = async server => {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return server.address().port;
};
test('platform: staged activation leaves the same sales child, upload and streaming response alive', async t => {
  let launches=0, stops=0, finish, total=0, first;
  const started=new Promise(resolve=>{ first=resolve; });
  const upstream=http.createServer((req,res)=>{
    if(req.url.startsWith('/?token=')) {
      res.setHeader('set-cookie','dsh-auth-test=ok; HttpOnly');
      return res.end();
    }
    if(req.url.includes('/coach/chat')) { res.write('part1'); finish=()=>res.end('part2');return; }
    if(req.url.endsWith('/recordings')) {
      req.on('data',part=>{total+=part.length;first();});
      req.on('end',()=>res.end(String(total)));return;
    }
    res.end('sales ready');
  });
  const actual=await listen(upstream);
  const dir=mkdtempSync(join(tmpdir(),'media-flip-'));
  const state=join(dir,'state');
  const env={OFFICE_MEDIA_ENABLED:'true',OFFICE_MEDIA_STATE_FILE:state};
  const pool=createHarnessPool({env, logger:{log(){}},prepareProfileImpl(opts){
    assert.equal(opts.mediaPanel,true);
    return {dshHome:dir,workspace:dir};
  },spawnImpl(){
    launches++;
    const child=new EventEmitter();
    child.exitCode=null;
    child.stdout=new EventEmitter();
    child.kill=()=>{stops++;child.emit('exit',0);};
    process.nextTick(()=>child.stdout.emit('data','http://127.0.0.1:'+actual+'/?token=sample'));
    return child;
  }});
  const gateway=createOfficeGateway({pool,env,logger:{error(){}},coreUrl:'http://127.0.0.1:3093',coreProxyToken:'test',
    fetchImpl:async()=>Response.json({personId:'P-staff',pluginRoles:{sales:'sales',...(!isMediaHotDisabled(env)&&{media:'member'})}})});
  const base='http://127.0.0.1:'+await listen(gateway);
  t.after(()=>{pool.shutdown();for(const server of [gateway,upstream]){server.closeAllConnections();server.close();}rmSync(dir,{recursive:true,force:true});});
  const headers={cookie:'sales_workbench=fixture'};
  const stream=await fetch(base+'/sales/m-api/coach/chat',{headers});
  const upload=http.request(base+'/sales/m-api/customers/c/recordings',{method:'POST',headers});
  const response=once(upload,'response');
  upload.write(Buffer.alloc(65536));await started;
  for(const on of [true,false,true,false]) {
    publishState(state,on);
    const pages=await Promise.all(Array.from({length:10},()=>fetch(base+'/sales/team-api/customers',{headers}).then(r=>r.text())));
    assert.ok(pages.every(body=>body==='sales ready'));
  }
  upload.end(Buffer.alloc(65536));finish();
  const [r]=await response;
  let size='';for await (const part of r) size+=part;
  assert.equal(size,'131072');
  assert.equal(await stream.text(),'part1part2');
  assert.deepEqual([launches,stops],[1,0]);
});
