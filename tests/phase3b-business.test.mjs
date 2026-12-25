import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { apply } from '../sales-inbox/index.js';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { createRedlineService } from '../sales-inbox/modules/evidence-guard/redline.mjs';

// Exercise the original plugin's web handlers and real Core proxy. Only the
// Cordis registration surface is substituted, not a running Harness process.
async function salesPlugin({ coreUrl, coreProxyToken, origin }, counters) {
  const routes = new Map();
  const settings = { DSH_SALES_CORE_URL:coreUrl, DSH_SALES_CORE_PROXY_TOKEN:coreProxyToken,
    DSH_OFFICE_PUBLIC_ORIGIN:origin, DSH_SALES_FOLLOWUP_BRIDGE_TOKEN:'', DSH_SALES_ASR_BRIDGE_TOKEN:'' };
  const previous = new Map(Object.keys(settings).map(key=>[key, process.env[key]]));
  try {
    Object.assign(process.env, settings);
    apply({ inject(){}, effect:install=>install(), webServer:{ protocol:'https:',
      register({path, handler}) { routes.set(path, handler); return ()=>routes.delete(path); } } });
  } finally {
    for (const [key,value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const server = createServer((req,res)=>{
    const spec = routeFor(new URL(req.url, origin).pathname);
    const handler = spec?.access === 'team' && routes.get(spec.path);
    if (!handler) return res.writeHead(404).end();
    return handler(req,res);
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  return {
    ensure() {
      counters.pluginRequests++;
      return { port:server.address().port, authCookie:'legacy=fixture' };
    },
    shutdown:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}),
  };
}

const customers = '/sales/m-api/customers';
const team = '/sales/team-api/';

async function contact(f, role) {
  const cookie = f.cookies[role];
  const {token} = await f.issue(cookie);
  const call = (path,body)=>f.send(path,cookie,body,{token:path.startsWith('/sales/m-api/') ? token : undefined});
  const json = async (path,body,status=200)=>{
    const response = await call(path,body);
    const text = await response.text();
    assert.equal(response.status,status,path+' '+text.slice(0,135));
    return JSON.parse(text);
  };
  return { call,json };
}

async function exercise(t,standaloneSales) {
  const counters = {pluginRequests:0};
  const f = await createSalesFixture(t,{standaloneSales,reviewEnabled:true,
    createPool:standaloneSales ? undefined : options=>salesPlugin(options,counters),
    startAt:Date.parse('2026-12-24T21:59:00+08:00')});
  const a = await contact(f,'seller'), b = await contact(f,'peer'), admin = await contact(f,'admin');
  const {mine,mine2,restricted,foreign} = f.ids;
  const oldTab = await f.send(customers+'/cohort-review/mine', f.cookies.peer, undefined, {token:(await f.issue()).token});
  assert.equal(oldTab.status,403,'切换登录后，旧页派生票不得读取此前的名单');
  const empty = await a.json(customers+'/cohort-review/mine');
  assert.equal(empty.status,'unavailable');
  assert.deepEqual([empty.total,empty.followed,empty.actionable,empty.items],[null,null,null,[]]);
  const own = customers+'/'+mine;
  const card = ()=>f.storage.getCustomer(mine).body;
  const initial = card().crmV2;
  const attempt = {action:'attempt',text:'',version:(await a.json(own)).version,idempotencyKey:'attempt-1'};
  const missed = await a.json(own+'/quick-note',attempt);
  assert.deepEqual(await a.json(own+'/quick-note',attempt),missed);
  assert.equal(card().events.filter(e=>e.type==='attempt').length,1);
  const archive = ()=>f.storage.doc('customer-followup').get(mine);
  assert.equal(archive().submission.source,'attempt');
  const daily=team+'daily?view=personnel-preview';
  const attemptReport = (await a.json(daily)).rows[0];
  assert.equal(attemptReport.communicationConfirmed,0);
  assert.equal(attemptReport.phoneCalls,0);
  for (const field of ['firstContactAt','lastFollowAt','stage']) assert.equal(card().crmV2[field],initial[field]);
  const note = {source:'paste',text:'校长咨询课程内容',version:missed.version,idempotencyKey:'paste-1'};
  assert.equal((await b.json(own+'/quick-note',note,403)).code,'READ_ONLY');
  const saved = await a.json(own+'/quick-note',note);
  assert.deepEqual(await a.json(own+'/quick-note',note),saved);
  assert.equal(card().events.filter(e=>e.text===note.text).length,1);
  assert.equal(archive().submission.source,'follow');
  await a.json(customers+'/'+foreign,undefined,404);

  const plans = own+'/followups';
  const [{day,start,kind}] = (await a.json(plans+'/recognize',{mode:'sentence',text:'明天上午十点给校长打电话'})).items;
  const create = {action:'create',requestId:'plan-create',title:'核实课程意向',day,kind,start,end:'10:30',leadMinutes:10};
  const plan = (await a.json(plans,create)).items.find(p=>p.title===create.title);
  assert.equal(plan.kind,'call');
  assert.equal((await a.json(plans,create)).replayed,true);
  const blocked = await a.json(customers+'/'+restricted+'/followups',{...create,requestId:'restricted-plan'},409);
  assert.equal(blocked.code,'CONTACT_RESTRICTED');
  const customerProfile = (await a.json(plans)).profileEdit;
  const profile = await a.json(plans+'/profile',{version:customerProfile.version,field:'city',value:'杭州'});
  assert.equal(profile.profile.city,'杭州');

  const coach='/sales/m-api/coach/';
  const ask={customerId:mine,question:'如何了解校区需求？',requestId:'coach-1'};
  assert.equal((await b.json(coach+'chat',ask,403)).code,'READ_ONLY');
  assert.equal((await a.json(coach+'chat',{...ask,customerId:restricted},409)).code,'CONTACT_RESTRICTED');
  const stream=await a.call(coach+'chat',ask);
  assert.equal(stream.status,200);
  assert.match(await stream.text(),/确认校区的招生目标[\s\S]*event: done/);
  const talks = (await a.json(coach+'conversations')).items;
  assert.equal(talks.length,1);
  await b.json(coach+'conversations/'+talks[0].conversationId,undefined,404);

  const form=new FormData();
  form.append('images',new Blob([Buffer.from('89504e470d0a1a0a','hex')],{type:'image/png'}),'sample.png');
  const shot=own+'/screenshots';
  const {pendingBatchId}=await a.json(shot,form);
  assert.ok(pendingBatchId);
  assert.equal((await a.json(shot+'/pending')).items.length,1);
  const receipt=await a.json(shot+'/confirm',{pendingBatchId});
  assert.equal(receipt.insertedCount,1);
  const evidence=await b.json(own+'/evidence');
  assert.equal(evidence.readOnly,true);
  const media=await b.call(evidence.messages.find(m=>m.imageUrl).imageUrl);
  assert.equal(media.status,200);
  assert.equal((await media.arrayBuffer()).byteLength,8);

  const deals=customers+'/'+mine2+'/deals';
  const input={version:(await a.json(deals)).version,requestId:'deal-1',amount:1200,paid:200};
  const sale=await a.json(deals,input);
  assert.equal((await a.json(deals,input)).deal.id,sale.deal.id);
  const ownReport=await a.json(daily);
  const teamReport=await admin.json(daily);
  assert.deepEqual(ownReport.rows.map(row=>row.name),['沈岚接待']);
  assert.ok(teamReport.rows.some(row=>row.name==='陆航接待'));
  const {communicationConfirmed,phoneCalls,sales,saleAmount,paymentAmount}=ownReport.rows[0];
  assert.deepEqual({communicationConfirmed,phoneCalls,sales,saleAmount,paymentAmount},
    {communicationConfirmed:1,phoneCalls:0,sales:1,saleAmount:1200,paymentAmount:200});
  const db=f.storage.open();
  const store=createEvidenceStore(db,{now:f.now});
  const {tenantKey,wecom:{corpId}}=card();
  const scope={tenantKey,corpId,customerId:mine,ownerId:f.people.seller};
  const outgoing={...scope,id:'redline-check',direction:'outgoing',source:'wecom_archive',content:'包过'};
  store.insertMessage(outgoing);
  const [alert]=createRedlineService(db,{evidenceStore:store,now:f.now}).scanAndCreate({...scope,evidence:outgoing});
  const resolve='/sales/m-api/redline/alerts/'+alert.id+'/resolve';
  const body={expectedVersion:alert.version,expectedEvidenceVersion:alert.evidenceVersion,action:'confirm'};
  await a.json(resolve,body,403);
  const redline=await admin.json(resolve,body);
  assert.equal(redline.resolvedBy,f.people.admin);
  // The next business day starts before the calendar day changes.
  f.advance(120000);
  const nextDay=daily+'&date=2026-12-25';
  assert.equal((await a.json(nextDay)).rows[0].communicationConfirmed,0);
  const fresh={version:(await a.json(own)).version,text:'确认校区人数',idempotencyKey:'next-day'};
  await a.json(own+'/quick-note',fresh);
  assert.equal((await a.json(nextDay)).rows[0].communicationConfirmed,1);
  assert.equal((await a.json(daily+'&date=2026-12-24')).rows[0].communicationConfirmed,1);
  assert.equal(f.stats.external,0);
  assert.equal(f.stats.harness,0);
  assert.equal(counters.pluginRequests>0,!standaloneSales);
  return {stage:card().crmV2.stage,events:card().events.map(e=>e.type),plan:[plan.kind,plan.state,plan.start],
    city:profile.profile.city, screenshots:receipt.insertedCount,history:talks.length,
    deals:(await a.json(deals)).summary, report:{communicationConfirmed,phoneCalls,sales,saleAmount,paymentAmount},
    redline:redline.status};
}

test('3B 原销售插件和独立入口：相同速记、计划、画像、军师、截图、成交、日报和红线操作的真实业务结果一致',async t=>{
  const legacy=await exercise(t,false);
  const standalone=await exercise(t,true);
  assert.deepEqual(standalone,legacy);
});
