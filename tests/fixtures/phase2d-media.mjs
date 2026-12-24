import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createOfficeGateway } from '../../deploy/linux/office-gateway.mjs';
import { startWorkbenchServer } from '../../sales-inbox/server.mjs';
import { createSalesAccounts } from '../../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../../sales-inbox/store/index.mjs';
import { authorityPath } from '../../sales-inbox/core/external-proof.mjs';

const officeOrigin='https://office.example.invalid', mediaOrigin='https://media.example.invalid';
const tenantKey='synthetic-media', appId='cli_synthetic';
const secret=()=>randomBytes(32).toString('base64url');
const peer=name=>import(pathToFileURL(join(process.env.MEDIA_TEST_ROOT,name)));
async function listen(server) {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
async function stop(server) {
  if (!server?.listening) return;
  await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
}

// Optional two-repository test. Only the media service uses the isolated media
// database. The independent office service never receives video or ledger rows.
export async function createMediaFixture(t) {
  const { createMediaApiServer }=await peer('server/api.mjs');
  const { loadConfig }=await peer('server/config.mjs');
  const { openDatabase }=await peer('server/db/connection.mjs');
  const { migrateDatabase }=await peer('server/db/migrate.mjs');
  const root=mkdtempSync(join(tmpdir(),'office-synthetic-media-'));
  const folder=join(root,'office');
  mkdirSync(folder);
  writeFileSync(join(folder,'sales-feishu-company.json'),JSON.stringify({tenantKey}));
  const storage=initializeWorkbench(folder), db=openDatabase(':memory:');
  let core, gateway, media, closed=false;
  const close=async()=>{
    if (closed) return;
    closed=true;
    await stop(gateway);
    await core?.stop();
    await stop(media);
    db.close();
    storage.close();
    rmSync(root,{recursive:true,force:true});
  };
  t?.after(close);
  try {
    migrateDatabase(db);
    const file=(name,data)=>{
      const path=join(root,name);
      writeFileSync(path,data,{mode:0o600});
      return path;
    };
    const privateKey=key=>key.export({type:'pkcs8',format:'pem'});
    const exchange=generateKeyPairSync('ed25519'), event=generateKeyPairSync('ed25519');
    const principal=secret(), apiKey=secret(), serviceToken=secret();
    const state=file('state','enabled:'+randomBytes(16).toString('hex'));
    const toggle=enabled=>writeFileSync(state,enabled?'enabled:'+randomBytes(16).toString('hex'):'disabled');
    const shared={OFFICE_MEDIA_ENABLED:'true', OFFICE_MEDIA_STATE_FILE:state, OFFICE_MEDIA_PUBLIC_ORIGIN:mediaOrigin};
    const office={employeeRoles:{},salesGovernance:{tenantKey}};
    const accounts=createSalesAccounts({storage,office,tenantKey:()=>tenantKey});
    const people={};
    const identity=userId=>({userId,tenantKey,appId,openId:'ou_'+userId,name:'synthetic-'+userId});
    const department=(role,primary,extra={})=>storage.doc('office-directory-state').set('profile:'+people[role],{
      epoch:0,checkedAt:new Date().toISOString(),primaryDepartmentId:primary,
      departmentIds:[primary,...(role==='parttime'?['od_media']:[])],...extra });
    for(const role of ['member','editor','reviewer','buyer','shooter','ops','dual','admin','parttime','seller','foreign']) {
      const p=accounts.directory.login(identity(role),null,{unassigned:true});
      people[role]=p.id;
      office.employeeRoles[p.id]=role==='admin'?{sales:'admin',boss:'boss'}:
        ['seller','parttime','dual'].includes(role)?{sales:'sales'}:{};
      department(role,['admin','parttime','seller','foreign'].includes(role)?'od_sales':'od_media');
    }
    const stats={external:0,harness:0};
    const reserve=createServer();
    const mediaRoot=await listen(reserve);
    await new Promise(resolve=>reserve.close(resolve));
    const env={...shared,OFFICE_MEDIA_DEPARTMENT_IDS:'od_media',OFFICE_MEDIA_SESSION_EVENTS:'true',
      OFFICE_MEDIA_ORIGIN:mediaRoot,
      OFFICE_MEDIA_PRINCIPAL_FILE:file('core-principal',principal),OFFICE_MEDIA_API_AUTHORITY_FILE:file('core-api',apiKey),
      OFFICE_MEDIA_WORKER_AUTHORITY_FILE:file('core-worker',secret()),OFFICE_MEDIA_EVENT_KID:'event-01',
      OFFICE_MEDIA_EVENT_KEY_FILE:file('event.pem',privateKey(event.privateKey)),DSH_OFFICE_PUBLIC_ORIGIN:officeOrigin,
      DSH_SALES_CONFIG_KEY:randomBytes(32).toString('hex')};
    core=await startWorkbenchServer({dataDir:folder,config:{port:0,office,env,cloud:true,prepareHost:false,syncDaemon:false,
      proxyToken:serviceToken,createFeishuLogin:()=>({teamAppId:()=>appId})},
      fetch:async()=>{stats.external++;throw Error('external network disabled');}});
    const config=loadConfig({MEDIA_PORT:new URL(mediaRoot).port,MEDIA_ENV:'test',MEDIA_PUBLIC_ORIGIN:mediaOrigin,MEDIA_OFFICE_ORIGIN:officeOrigin,
      MEDIA_API_AUTHORITY_FILE:file('media-api',apiKey),MEDIA_AUTHORITY_URL:core.origin+authorityPath,
      MEDIA_AUTO_PROVISION_DEFAULTS:'true'});
    media=createMediaApiServer(config,{db,videoPrefix:'TEST-',offline:true,
      trustedExchangeKeys:{'exchange-01':exchange.publicKey},trustedEventKeys:{'event-01':event.publicKey}});
    media.start();await once(media,'listening');
    gateway=createOfficeGateway({coreUrl:core.origin,coreProxyToken:serviceToken,publicHost:new URL(officeOrigin).host,
      officePublicOrigin:officeOrigin,standaloneSales:true,env:{...shared,OFFICE_MEDIA_ORIGIN:mediaRoot,
        OFFICE_MEDIA_PRINCIPAL_FILE:file('gateway-principal',principal),OFFICE_MEDIA_EXCHANGE_KID:'exchange-01',
        OFFICE_MEDIA_EXCHANGE_KEY_FILE:file('exchange.pem',privateKey(exchange.privateKey))},
      pool:{ensure(){stats.harness++;throw Error('Unexpected Harness');}},
      fetchImpl:(url,options)=>{
        if(![mediaRoot,core.origin].includes(new URL(url).origin)){stats.external++;throw Error('external network disabled');}
        return fetch(url,{...options,redirect:'error'});
      }});
    const officeRoot=await listen(gateway);
    const cookie=role=>accounts.loginCompanyFeishu(identity(role),{tenantKey}).headers.get('set-cookie').split(';')[0];
    const send=(root,path,cookie,init={})=>{
      const url=new URL(path,root);
      assert.equal(url.origin,root);
      return fetch(url,{...init,redirect:'manual',headers:{cookie,...init.headers}});
    };
    const officeCall=(path,sid,init)=>send(officeRoot,path,sid,init);
    const mediaCall=(path,sid,init)=>send(mediaRoot,path,sid,init);
    const login=async role=>{
      const officeCookie=cookie(role);
      const begin=await officeCall('/media',officeCookie);
      assert.equal(begin.status,302);
      const next=new URL(begin.headers.get('location'));
      assert.equal(next.origin,mediaOrigin);
      const result=await mediaCall(next.pathname+next.search,'');
      assert.equal(result.status,302);
      const mediaCookie=result.headers.get('set-cookie').split(';')[0];
      return {officeCookie,mediaCookie};
    };
    const grant=(role,domainRole,{funds=false,videoId=null,project='project',account='account'}={})=>{
      const record=db.prepare('SELECT * FROM media_principals WHERE tenant_id=? AND person_id=?').get(tenantKey,people[role]);
      const scope=[tenantKey,people[role],record.employment_epoch,record.grant_version,record.authz_version,project,'line'];
      db.prepare('INSERT INTO media_role_grants VALUES(?,?,?,?,?,?,?,?,?,NULL,NULL)').run(...scope,domainRole,videoId);
      db.prepare('INSERT INTO media_account_grants VALUES(?,?,?,?,?,?,?,?,?,NULL,NULL)').run(...scope,account,Number(funds));
    };
    // Establish the foreign-key principals through the same signed exchange as the browser.
    for(const role of ['ops','shooter','editor','reviewer']) await login(role);
    db.prepare("INSERT INTO media_platform_accounts VALUES(?,'douyin','account')").run(tenantKey);
    for(const [videoId,plays] of [['TEST-VIDEO-001',0],['TEST-VIDEO-002',null]]) {
      db.prepare("INSERT INTO videos VALUES(?,?,'project','line','account',1,?)").run(tenantKey,videoId,plays);
      db.prepare(`INSERT INTO video_cards(tenant_id,video_id,destination_id,topic_title,business_date,creator_person_id,
        assigned_shooter_id,assigned_editor_id,assigned_reviewer_id,publish_policy_mode,archive_status,created_at,updated_at)
        VALUES(?,?,'duanzong_b','synthetic-private-title','2026-12-21',?,?,?,?,'mixed','active',1,1)`)
        .run(tenantKey,videoId,people.ops,people.shooter,people.editor,people.reviewer);
    }
    db.prepare(`INSERT INTO shoot_handoffs(tenant_id,video_id,raw_version,handoff_id,shooter_person_id,assigned_editor_id,share_url,status,created_at)
      VALUES(?,'TEST-VIDEO-001',1,'handoff-01',?,?,'https://example.invalid/test','submitted',1)`)
      .run(tenantKey,people.shooter,people.editor);
    return {officeRoot,mediaRoot,mediaOrigin,people,cookie,login,grant,db,storage,accounts,department,toggle,
      officeCall,mediaCall,stats,close,tenantKey};
  } catch(error) { await close(); throw error; }
}
