import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { control } from '../../deploy/linux/office-media-control.mjs';
import { sessionPath } from '../../sales-inbox/core/external-proof.mjs';

const peer = name => import(pathToFileURL(join(process.env.MEDIA_TEST_ROOT,name)));
export async function subdomainFixture({port, officeOrigin, authorityUrl, apiFile, exchange,event}) {
  const {createMediaApiServer} = await peer('server/api.mjs');
  const {loadConfig} = await peer('server/config.mjs');
  const db = (await peer('server/db/connection.mjs')).openDatabase(':memory:');
  (await peer('server/db/migrate.mjs')).migrateDatabase(db);
  const config = loadConfig({MEDIA_PORT:port, MEDIA_PUBLIC_ORIGIN:'https://media.example.invalid',
    MEDIA_OFFICE_ORIGIN:officeOrigin, MEDIA_API_AUTHORITY_FILE:apiFile, MEDIA_AUTHORITY_URL:authorityUrl,
    MEDIA_AUTO_PROVISION_DEFAULTS:'true'});
  const server = createMediaApiServer(config,{db,
    trustedExchangeKeys:{'exchange-01':exchange.publicKey},trustedEventKeys:{'event-01':event.publicKey}});
  const stop = async () => {
    if (!server.listening) return;
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  };
  return {validate:p=>p, async start(){server.start();await once(server,'listening');},
    stop, async close(){await stop();db.close();}};
}

async function caddy(t, root, port, mediaPort, freePort) {
  const address = '127.0.0.1:' + await freePort();
  const file = join(root,'Caddyfile');
  const site = readFileSync(new URL('../../deploy/linux/caddy/media-subdomain.Caddyfile.example',import.meta.url),'utf8');
  writeFileSync(file,'{\n admin off\n auto_https off\n}\n'+site.replace('route {','bind 127.0.0.1\n route {'));
  const child = spawn(process.env.MEDIA_TEST_CADDY,['run','--config',file,'--adapter','caddyfile'],{
    cwd:root, windowsHide:true, stdio:'ignore',env:{HOME:root,DSH_MEDIA_DOMAIN:'http://'+address,
      DSH_MEDIA_GUARD:'127.0.0.1:'+port,DSH_MEDIA_UPSTREAM:'127.0.0.1:'+mediaPort}});
  t.after(()=>child.kill());
  const url='http://'+address;
  for(let i=0;i<80;i++){
    try { if ((await fetch(url+'/healthz')).status===404) return url; } catch {}
    await wait(50);
  }
  throw Error('Caddy did not start');
}

export async function verifySwitch(t, {send,raw,root,port,mediaPort,apiSecret,service,shared,chief,admin,signIn,
  principalSecret,storage,directory,employees,media,proofs,ensureCount,freePort}) {
  const key = join(root,'status-key');
  writeFileSync(key,principalSecret,{mode:0o600});
  const state = shared.OFFICE_MEDIA_STATE_FILE;
  const ctl = action => control(action,{state,key,port,mediaPort,assets:join(process.env.MEDIA_TEST_ROOT,'frontend/dist/live')});
  const edge = process.env.MEDIA_TEST_CADDY && await caddy(t,root,port,mediaPort,freePort);
  const getMedia = async (path,cookie='')=>{
    if (!edge) {
      const decision=await raw(port,'/internal/office-media/authorize',{host:'127.0.0.1',cookie,
        'x-forwarded-uri':path,'x-forwarded-method':'GET'});
      if(decision.status!==204)return decision;
    }
    const response=await fetch((edge || 'http://127.0.0.1:'+mediaPort)+path,{headers:{cookie},redirect:'manual'});
    const result={status:response.status,cookie:response.headers.get('set-cookie')?.split(';')[0]};
    await response.body?.cancel();
    return result;
  };
  const loginMedia=async cookie=>{
    const redirect=await send('/media',cookie);
    assert.equal(redirect.status,302);
    const dest=new URL(redirect.headers.location);
    assert.equal(dest.origin,'https://media.example.invalid');
    const path=dest.pathname+dest.search;
    const next=await getMedia(path);
    assert.equal(next.status,302);
    assert.equal((await getMedia(path)).status,401);
    assert.ok(next.cookie?.startsWith('media_session='));
    assert.equal((await getMedia('/media',next.cookie)).status,200);
    assert.equal((await getMedia('/media/api/v1/me',next.cookie)).status,200);
    return next.cookie;
  };
  async function check(proof,token=apiSecret) {
    const {tenantId,personId,sessionId,employmentEpoch,grantVersion,sessionVersion}=proof;
    const response=await fetch(service.origin+sessionPath,{method:'POST',headers:{'content-type':'application/json',
      authorization:'Bearer '+token,'x-office-service':'media-api'},body:JSON.stringify({
        tenantId,personId,sessionId,employmentEpoch,grantVersion,sessionVersion})});
    return [response.status,await response.json()];
  }
  const seller=await signIn('seller','sales');
  assert.equal((await raw(port,'/internal/office-media/status',{host:'127.0.0.1'})).status,404);
  assert.equal(await ctl('status'),'disabled');
  assert.equal((await send('/media',chief)).status,503);
  assert.equal(await ctl('enable'),'enabled');
  assert.equal((await send('/media',seller)).status,403);
  assert.equal((await send('/media',admin)).status,403);
  assert.equal((await send('/office-api/media-entry',seller)).json().visible,false);
  assert.equal((await send('/office-api/media-entry',chief)).json().visible,true);
  const boss=await loginMedia(chief);
  assert.deepEqual((await check(proofs.at(-1)))[1].navigation,{sales:true,boss:true});
  assert.deepEqual(proofs.at(-1).pluginRoles,['member']);
  const staff=await signIn('only','media');
  assert.equal((await send('/sales/team-api/customers',staff)).status,403);
  const cookie=await loginMedia(staff);
  const p=proofs.at(-1);
  assert.equal((await check(p,'invalid'))[0],401);
  assert.deepEqual((await check(p))[1].navigation,{sales:false,boss:false});
  assert.equal((await send('/office-logout',staff)).status,302);
  assert.equal((await check(p))[1].status,'INVALID');
  assert.equal((await getMedia('/media/api/v1/me',cookie)).status,401);
  assert.equal((await getMedia('/media',cookie)).status,401);
  assert.equal(await ctl('disable'),'disabled');
  assert.equal((await getMedia('/media/api/v1/me',boss)).status,503);
  assert.equal((await send('/office-api/me',seller)).status,200);
  directory.offboard(employees.cutter,null,'offboarding-revoke',{source:'feishu-event'});
  const delivered=()=>storage.read(db=>db.prepare("SELECT receipt FROM office_external_outbox WHERE payload->>'$.eventType'='office.employment-revoked'").get());
  assert.equal(delivered().receipt,null);
  assert.equal(await ctl('enable'),'enabled');
  assert.equal((await getMedia('/media/api/v1/me',boss)).status,401);
  for(let i=0;i<60&&!delivered().receipt;i++)await wait(50);
  assert.ok(delivered().receipt);
  await media.stop();
  assert.equal((await send('/media',chief)).status,503);
  assert.equal((await send('/office-api/me',seller)).status,200);
  assert.equal(await ctl('disable'),'disabled');
  await assert.rejects(ctl('enable'));
  assert.equal(await ctl('status'),'disabled');
  assert.equal(ensureCount(),0);
}
