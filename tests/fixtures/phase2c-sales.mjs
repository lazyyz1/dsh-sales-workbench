import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createOfficeGateway } from '../../deploy/linux/office-gateway.mjs';
import { startWorkbenchServer } from '../../sales-inbox/server.mjs';
import { initializeWorkbench } from '../../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../../sales-inbox/sales-accounts.mjs';
import { createSalesFeishuLogin } from '../../sales-inbox/sales-feishu-login.mjs';
import { createMobileSessions } from '../../sales-inbox/modules/auth/mobile-sessions.mjs';
import { legacyToCrmV2 } from '../../sales-inbox/modules/crm-v2/legacy-mapping.mjs';
import { weComCustomerId } from '../../sales-inbox/customer-keys.mjs';

const tenantKey = 'synthetic-sales', appId = 'cli_synthetic', corpId = 'wwSynthetic';
const origin = 'https://office.invalid';
const names = { seller:'沈岚', peer:'陆航', boss:'陈总', none:'未授权员工', admin:'销售管理员', unbound:'许晴' };
const identity = role => ({ tenantKey, appId, openId:'ou_' + role, userId:role, name:names[role] });

async function listen(server) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}
async function stop(server) {
  if (!server?.listening) return;
  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
}

// The only network destinations are the ephemeral HTTP listeners below. Even
// browser requests for the simulated public origin are fulfilled via loopback.
export async function createSalesFixture(t, { standaloneSales = true, standaloneBossBoard = false, standaloneRollout, v10Rollout,
  fullBossDirect = false, fullBossRollout,
  customerFacts = { mode:'on' }, createPool, startAt, cohortEnabled = false, reviewEnabled = false, reviewEmployees,
  materialReviewUi, mdBatch, materialFocus, intakeMaster, multiAccount = false, salesBoss = false,
  privateReview } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'phase2c-sales-'));
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  const storage = initializeWorkbench(folder);
  let clock = startAt ?? Date.now(), down = false, service, gateway, harness, customPool, closed = false;
  const now = () => clock;
  const advance = ms => { clock += ms; };
  const stats = { harness:0, external:0, mockLogin:0, model:0, screenshots:0, checks:0 };
  const close = async () => {
    if (closed) return;
    closed = true;
    await stop(gateway);
    await stop(harness);
    try { await customPool?.shutdown?.(); }
    finally {
      try { await service?.stop(); }
      finally { storage.close(); rmSync(folder, { recursive:true, force:true }); }
    }
  };
  t?.after(close);
  try {
    const proxyToken = randomBytes(32).toString('hex');
    const office = { employeeRoles:{}, salesGovernance:{ tenantKey }, singleReception:{ enabled:true, employeeIds:[] } };
    const accounts = createSalesAccounts({ storage, office, now, tenantKey:()=>tenantKey });
    const people = {};
    for (const role of Object.keys(names)) {
      const { id } = accounts.directory.login(identity(role), null, { unassigned:true });
      people[role] = id;
      office.employeeRoles[id] = role === 'none' ? {} : role === 'boss' ? { boss:'boss' } :
        { sales:role === 'admin' ? 'admin' : 'sales' };
    }
    if (salesBoss) office.employeeRoles[people.admin].boss = 'boss';
    office.singleReception.employeeIds.push(people.unbound);
    if (!multiAccount) office.singleReception.employeeIds.push(people.seller);
    for (const role of ['seller','peer']) accounts.directory.bind(people[role], { corpId, userId:role, name:names[role]+'接待' });
    if (multiAccount) accounts.directory.bind(people.seller, { corpId, userId:'seller2', name:'第二工作号' });
    const cookieFor = role => accounts.loginCompanyFeishu(identity(role), { tenantKey }).headers.get('set-cookie').split(';')[0];
    const cookies = Object.fromEntries(Object.keys(names).map(role=>[role, cookieFor(role)]));
    const ids = {};
    function add(key, role, name, hours, stage = '待首联', restricted = false) {
      const id = weComCustomerId(corpId, key);
      const lead = { id, name, tenantKey:key === 'foreign' ? 'unrelated-tenant' : tenantKey, stage,
        owner:{ id:people[role], name:names[role] }, enteredAt:new Date(clock-hours*3600000).toISOString(),
        source:'企业微信', events:[], wecom:{ corpId, memberId:role, memberName:names[role]+'接待', externalId:key } };
      lead.crmV2 = { ...legacyToCrmV2({ lead, today:new Date(clock).toISOString().slice(0,10) }).crmV2,
        contactRestricted:restricted };
      if (key === 'peer') lead.crmV2.tags = [{kind:'budget',value:'31415元'},{kind:'custom',value:'年流水812万元'}];
      storage.insertCustomer(lead);
      ids[key] = id;
    }
    add('mine', 'seller', '林校长', 2);
    add('mine2', 'seller', '周老师', 27, '已跟进');
    add('peer', 'peer', '秦校长', 4, '已跟进');
    add('foreign', 'peer', '跨租户不可见', 3);
    add('restricted', 'seller', '许校长', 48, '已跟进', true);
    add('unbound', 'unbound', '方老师', 18);
    const mockFetch = async (input, init) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/device_authorization'))
        return Response.json({ device_code:'offline', verification_uri_complete:'https://accounts.feishu.cn/test' });
      if (url.pathname.endsWith('/oauth/token')) return Response.json({ access_token:'offline' });
      if (url.pathname.endsWith('/user_info')) {
        stats.mockLogin++;
        return Response.json({ code:0, data:{ tenant_key:tenantKey,open_id:'ou_seller',user_id:'seller',name:names.seller } });
      }
      if (url.pathname.endsWith('/chat/completions')) {
        if (url.hostname === 'offline.invalid') {
          stats.screenshots++;
          const message = { chatPartnerTitle:'林校长', messages:[{ direction:'incoming', imageIndex:0, content:'想了解校区课程安排' }] };
          return Response.json({choices:[{message:{content:JSON.stringify(message)}}]});
        }
        stats.model++;
        const message = JSON.parse(init.body).messages[1].content;
        const answer = JSON.parse(message).mode === 'understanding'
          ? { query:'', products:[], all:false, price:false, draft:false, custom:false, discovery:false, objection:false }
          : { text:'建议先确认校区的招生目标。', refs:[], drafts:[] };
        return new Response('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify(answer)}}]})+'\n\ndata: [DONE]\n\n');
      }
      stats.external++;
      throw new Error('Unexpected remote service request in sales fixture');
    };
    const polls = [];
    const sourceEnv = {
      ...privateReview?.env,
      DSH_SALES_CONFIG_KEY:randomBytes(32).toString('hex'), DSH_OFFICE_PUBLIC_ORIGIN:origin, DEEPSEEK_API_KEY:'synthetic',
      ...(materialFocus !== undefined && { DSH_SALES_MATERIAL_FOCUS:materialFocus }),
      ...(reviewEnabled && {DSH_SALES_COHORT_REVIEW:'1'}),
      ...(materialReviewUi !== undefined && {DSH_SALES_MATERIAL_REVIEW_UI:materialReviewUi}),
      ...(mdBatch !== undefined && {DSH_SALES_MD_BATCH:mdBatch}),
      ...(reviewEmployees && {DSH_SALES_COHORT_REVIEW_EMPLOYEES:reviewEmployees(people)}),
      ...(cohortEnabled && { DSH_SALES_COHORT:'1' }),
    };
    let pollReview;
    service = await startWorkbenchServer({ dataDir:folder, logger:privateReview?.logger, clock:{now, clearInterval, setInterval(fn,ms) {
      if (privateReview && ms === 4000) { pollReview = fn; return 0; }
      if (intakeMaster && ms === 30000) polls.push(fn);
      return setInterval(fn,ms);
    }},
      config:{ port:0, proxyToken, intakeMaster, prepareHost:false, syncDaemon:false, cloud:true, office, customerFacts,
        mobileAi:{enabled:true}, screenshotVlm:{apiBaseUrl:'https://offline.invalid', apiKey:'synthetic',model:'fixture'},
        env:sourceEnv, generatePrivateReview:privateReview?.generate,
        createFeishuLogin:options=>({...createSalesFeishuLogin({...options,getApp:()=>({id:appId,secret:'synthetic'}),renderQr:()=>''}),teamAppId:()=>appId}) },
      fetch:mockFetch });
    let legacy;
    if (createPool) {
      customPool = await createPool({ coreUrl:service.origin, coreProxyToken:proxyToken, origin, folder });
    } else if (!standaloneSales) {
      harness = createServer((req, res) => res.end('legacy-sales-fixture'));
      legacy = new URL(await listen(harness));
    }
    gateway = createOfficeGateway({ coreUrl:service.origin, coreProxyToken:proxyToken,
      publicHost:new URL(origin).host, standaloneSales, standaloneBossBoard, standaloneRollout, v10Rollout,
      fullBossDirect, fullBossRollout, now,
      fetchImpl:(url,init)=>{
        const target = new URL(url);
        if (target.origin !== service.origin) { stats.external++; throw Error('Unexpected gateway target'); }
        if (target.pathname === '/internal/office-session') stats.checks++;
        if (down) return Response.json({}, {status:503});
        return fetch(target, { ...init, redirect:'manual' });
      },
      pool:customPool ?? {ensure(){
        stats.harness++;
        if (!legacy) throw new Error('Standalone sales must not start Harness');
        return { port:Number(legacy.port), authCookie:'harness=fixture' };
      }} });
    const root = await listen(gateway);
    const send = (path, cookie = '', body, options = {}) => {
      const target = new URL(path, root);
      assert.equal(target.origin, root);
      const raw = body instanceof FormData || body instanceof Uint8Array || typeof body === 'string';
      return fetch(target,{ method:options.method || (body === undefined ? 'GET' : 'POST'), redirect:'manual',
        headers:{cookie,origin,...(!raw && body !== undefined && {'content-type':'application/json'}),
          ...(options.token && {authorization:'Bearer ' + options.token}), ...options.headers },
        ...(body !== undefined && {body:raw ? body : JSON.stringify(body)}) });
    };
    const login = async () => {
      const start = await send('/office-api/login/start', '', {plugin:'sales'});
      assert.equal(start.status,200);
      advance(6000);
      const poll = await send('/office-api/login/poll', start.headers.getSetCookie()[0].split(';')[0],
        {flow:(await start.json()).flow});
      const data = await poll.json();
      assert.equal(data.state,'ok',JSON.stringify(data));
      assert.equal(data.next.entry,'/?sales-entry=workbench');
      return poll.headers.getSetCookie().find(value=>value.startsWith('sales_workbench=')).split(';')[0];
    };
    const issue = async (cookie=cookies.seller) => {
      const response = await send('/sales/team-api/pc-mobile-session',cookie,{});
      assert.equal(response.status,200);
      return response.json();
    };
    const mobileToken = (role='seller') => createMobileSessions({storage,accounts,now})
      .issue(people[role],{sessionKind:'sales_wecom',corpId,userId:role}).token;
    const revoke = (role='seller') => accounts.salesPolicy.override(accounts.directory.get(people[role]), people.admin, 'deny', office);
    async function browserContext(browser, role='seller', options={}) {
      const context=await browser.newContext({ ...options, serviceWorkers:'block' });
      if (role) {
        const [name,value]=cookies[role].split('=');
        await context.addCookies([{name,value,url:origin,httpOnly:true,secure:true,sameSite:'Strict'}]);
      }
      await context.route('**/*',async route=>{
        const req=route.request(), url=new URL(req.url());
        if(url.origin!==origin){ stats.external++; return route.abort('blockedbyclient'); }
        const headers=await req.allHeaders();
        for (const key of ['host','content-length','connection','accept-encoding']) delete headers[key];
        const response=await send(url.pathname+url.search,headers.cookie,req.postDataBuffer() ?? undefined,{method:req.method(),headers});
        const outgoing=Object.fromEntries(response.headers);
        for (const key of ['content-encoding','content-length','connection','transfer-encoding']) delete outgoing[key];
        const cookies=response.headers.getSetCookie();
        if(cookies.length) outgoing['set-cookie']=cookies.join('\n');
        await route.fulfill({status:response.status,headers:outgoing,body:Buffer.from(await response.arrayBuffer())});
      });
      return context;
    }
    return { root, origin, cookies, cookieFor, ids, people, accounts, office, storage, stats, now, advance, send, login,
      coreOrigin:service.origin,
      issue, mobileToken, revoke, sourceEnv, pollReview, async poll() {
        polls.forEach(fn=>fn());
        await new Promise(resolve=>setImmediate(resolve));
      }, offline(value) { down=Boolean(value); }, browserContext, close };
  } catch (error) { await close(); throw error; }
}
