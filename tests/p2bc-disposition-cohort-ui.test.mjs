import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { fixture } from './fixtures/b1-mobile.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { feed } from './fixtures/cohort-feed.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { ensureIntakeFacts } from '../sales-inbox/modules/intake-master/facts.mjs';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { actorContext } from '../sales-inbox/platform/authorization.mjs';
import { collectMyCohort, collectSalesCohort } from '../sales-inbox/platform/sales-cohort.mjs';
import { summaryDepartment } from '../sales-inbox/platform/board-summary.mjs';
import { summaryDepartment as packaged } from '../boss-board/summary.mjs';
import { makeDailyReport } from '../sales-inbox/sales-daily.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { packSpeakers } from '../mobile-client/src/speaker-review.js';
import { buildClient } from '../scripts/build-client.mjs';

const file = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const main = 'DSH_SALES_DISPOSITION', shadow = main + '_SHADOW', apply = main + '_APPLY';
const waive = { action:'waive', reasonCode:'non_buyer', note:'合成备注' };
const date = '2026-12-09', entry = date + 'T02:00:00Z', after = date + 'T03:00:00Z';
const project = (cohort, fn = summaryDepartment) => fn({
  department:'sales', status:'ok', range:'today', asOf:cohort.asOf, cohort,
}).cohort;

function six(t) {
  const env = { DSH_SALES_COHORT_REVIEW:'1' };
  const f = fixture(t, { env, screenshotFetch:() => Response.json({choices:[{message:{content:JSON.stringify({
    chatPartnerTitle:'乙', messages:[{direction:'outgoing', content:'测试新消息', imageIndex:0}],
  })}}]}) });
  const { storage, seller, boss, corp, accounts, now } = f;
  f.office.employeeRoles[boss.id].sales = 'admin';
  const checkpoint = f.write(db => {
    ensureIntakeFacts(db);
    db.exec(`CREATE TABLE intake_consumer_state(source_key TEXT,instance_epoch TEXT,last_seq INTEGER,last_event_key TEXT,last_prefix_hash TEXT);
      INSERT INTO intake_consumer_state VALUES('default','local',1,'checkpoint','prefix');
      CREATE TABLE intake_consumed_events(seq INTEGER,event_key TEXT);
      INSERT INTO intake_consumed_events VALUES(1,'checkpoint')`);
    return { ...db.prepare('SELECT * FROM intake_consumer_state').get(), observed:now() };
  });
  function fact(id, key, at, type) {
    f.write(db => db.prepare(`INSERT INTO intake_event_facts(event_key,tenant_key,corp_id,customer_id,follow_userid,owner_id,
      event_type,occurred_at,business_date,state_changed,created_at,acquisition_kind)
      VALUES (?,'tenant',?,?,?,?,?,?,?,1,?,'external')`).run(key,corp,id,seller.name,seller.id,type,at,date,at));
  }
  const ids = [...'甲乙丙丁戊己'].map((name, i) => {
    const externalId = 'test'+i, id = weComCustomerId(corp, externalId);
    const events = i < 3 ? [{type:i === 1 ? 'attempt' : 'follow', source:'note', text:'合成记录',
      at:after, recordedAt:after, occurredAt:after, timeEstimated:i === 2, employeeId:seller.id}] : [];
    f.customer(id, seller, {name, events, enteredAt:entry, stage:'待首联', wecom:{corpId:corp,memberId:seller.name,externalId}});
    fact(id, externalId, entry, 'added');
    return id;
  });
  fact(ids[0], 'start', '2026-12-08T02:00Z', 'profile_updated');
  fact(ids[0], 'end', '2026-12-09T18:00Z', 'profile_updated');
  const options = {storage, accounts, actor:actorContext(boss.id, 'boss', () => boss.id, {tenantId:'tenant'}),
    explicitBoss:id => id === boss.id, date, at:now(), configuredCorps:[corp], tenantKey:'tenant', checkpoint,
    customerAccess:createCustomerAccess({storage, configuredCorps:() => [corp]}),
    profile:{daily:{cutoff:'22:00'}, timezone:'Asia/Shanghai'}};
  const company = () => collectSalesCohort({...options, sourceEnv:env});
  const mine = (person = seller) => collectMyCohort({
    actor:actorContext(person.id, ['sales'], () => person.id, {tenantId:'tenant'}),
    session:{origin:'pc',pcSessionKey:'parent',sessionKind:'sales_pc'}, person,
    workspaceTenant:() => 'tenant', ownerTenantFor:id => accounts.directory.get(id)?.feishu_tenant,
  }, env, () => options);
  const daily = () => makeDailyReport(storage.listCustomers().map(r => r.body), [seller], date+'T06:00Z', () => []);
  const path = 'customers/' + ids[1];
  const post = (body = waive, id = ids[1]) => f.http('customers/' + id + '/disposition', {body});
  const update = patch => storage.updateCustomer(ids[1], lead => ({...lead,...patch}), {crmV2Written:true});
  return {...f, env, ids, path, post, update, fact, mine, company, daily};
}

function reconcile(f, marked, actionable) {
  const c = f.company(), mine = f.mine();
  assert.equal(c.status, 'ok');
  assert.equal(c.followed + c.timePending + c.attemptOnly + c.noEvidence, c.total);
  assert.equal(mine.items.length, mine.actionable);
  for (const row of [c, mine, project(c), project(project(c), packaged)]) {
    assert.equal(row.actionableRuleVersion, 'disposition-v1');
    assert.equal('shadowActionable' in row, false);
    assert.equal(row.waived, marked);
    assert.equal(row.actionable, actionable);
    assert.equal(row.total, 6);
    assert.equal(row.followed, c.followed);
  }
  return mine.items.some(item => item.customerId === f.ids[1]);
}

test('关态逐字段基线、动态影子对账、双开优先生效与回退，日报及跨页上传数不变', async t => {
  const f = six(t);
  const c = f.company(), mine = f.mine(), report = f.daily();
  assert.deepEqual(c, {schemaVersion:1, date, asOf:new Date(f.now()).toISOString(),
    window:{start:'2026-12-08T14:00:00.000Z', end:'2026-12-09T14:00:00.000Z'}, status:'ok',
    total:6, first:6, unknownFirst:0, followed:1, timePending:1, attemptOnly:1, noEvidence:3,
    transferred:0, restricted:0, closed:0, outOfPool:0, unassigned:0, actionable:4});
  assert.deepEqual(mine, {schemaVersion:1, businessDate:date, asOf:c.asOf, status:'ok', total:6,
    followed:1, actionable:4, items:[1,3,4,5].map(i => ({customerId:f.ids[i], customerName:'甲乙丙丁戊己'[i],
      reason:i === 1 ? 'attemptOnly' : 'noEvidence'})).sort((a,b) => a.customerId < b.customerId ? -1 : 1)});
  assert.deepEqual(project(project(c), packaged), c);
  const uploads = async () => Promise.all(['', '&planBucket=all'].map(async suffix => {
    const { uploadCounts:u } = await f.http('customers?scope=mine&limit=2' + suffix);
    assert.equal(u.all, u.uploaded + u.unuploaded);
    return u;
  }));
  const old = await uploads();
  f.env[main] = '1';
  await f.post();
  await f.post(waive, f.ids[0]); // 已有依据的交叉标签不能再扣一次。
  for (const flags of [['1',undefined,undefined], ['0','1','1'], [1,'1','1'], ['1',true,1], ['1','true','01']]) {
    [f.env[main], f.env[shadow], f.env[apply]] = flags;
    assert.deepEqual(f.company(), c);
    assert.deepEqual(f.mine(), mine);
  }
  f.env[shadow] = '1';
  const extra = {waived:2, shadowActionable:3, actionableRuleVersion:'legacy-v1'};
  assert.deepEqual(f.company(), {...c,...extra});
  assert.deepEqual(project(project(f.company()), packaged), {...c,...extra});
  assert.deepEqual(f.mine(), {...mine,...extra});
  assert.deepEqual(await uploads(), old);
  assert.deepEqual(f.daily(), report);
  f.env[apply] = '1';
  assert.equal(reconcile(f, 2, 3), false);
  assert.deepEqual(f.company(), {...c, actionable:3, waived:2, actionableRuleVersion:'disposition-v1'});
  assert.deepEqual(f.mine().items, mine.items.filter(item => item.customerId !== f.ids[1]));
  assert.deepEqual(await uploads(), old);
  assert.deepEqual(f.daily(), report);
  f.env[main] = '0';
  assert.deepEqual(f.mine(), mine);
  assert.deepEqual(f.company(), c);
  assert.deepEqual(project(f.company()), c);
});

test('两层投影拒绝缺版本、越界、类型错误与生效口径混入影子数', t => {
  const c = six(t).company(), version = {actionableRuleVersion:'legacy-v1'};
  for (const fn of [summaryDepartment, packaged]) {
    for (const extra of [{waived:0}, {shadowActionable:0}, {actionableRuleVersion:'other'},
      {actionableRuleVersion:undefined}, {actionableRuleVersion:'disposition-v1',shadowActionable:1},
      ...[-1, null, undefined, false, '2', 0.5, NaN, Infinity, 2**53].flatMap(n =>
        [{...version,waived:n}, {...version,shadowActionable:n}]),
      {...version,waived:7}, {...version,shadowActionable:5}]) {
      assert.deepEqual(project({...c,...extra}, fn), {schemaVersion:1,status:'unavailable'});
    }
    assert.deepEqual(project({...c,...version,waived:6,shadowActionable:0,note:'不得透传'},fn),
      {...c,...version,waived:6,shadowActionable:0});
  }
});

test('撤销后再标记用当前处置版本，外部重加及转交立即重算，旧主责不继承', async t => {
  const f = six(t);
  f.env[main] = f.env[apply] = '1';
  const version = async who => (await f.http(f.path, {who})).customer.dispositionVersion;
  assert.equal(await version(), 0);
  await f.post({...waive,expectedVersion:0});
  assert.equal(await version(f.manager), undefined);
  assert.equal(reconcile(f, 1, 3), false);
  await f.post({action:'resume',expectedVersion:1});
  assert.equal(reconcile(f, 0, 4), true);
  assert.equal(await version(), 2);
  await f.post({...waive,expectedVersion:await version()});
  assert.equal(reconcile(f, 1, 3), false);
  f.fact(f.ids[1], 'again', date+'T02:30:00Z', 're_added');
  assert.equal(reconcile(f, 0, 4), true);
  assert.equal(await version(), 0);
  await f.post();
  f.update({owner:{id:f.manager.id,name:f.manager.name}});
  const c = f.company(), a = f.mine(), b = f.mine(f.manager);
  assert.deepEqual([c.waived,a.waived,b.waived,c.transferred], [0,0,0,1]);
  assert.equal(c.actionable, a.actionable+b.actionable);
  assert.deepEqual(b.items.map(i => i.customerId), [f.ids[1]]);
  assert.equal(a.items.some(i => i.customerId === f.ids[1]), false);
});

async function binary(f, suffix, body, type) {
  const url = new URL('/sales/m-api/'+f.path+suffix, 'https://offline.example');
  const { token } = f.sessions.issue(f.seller.id, {sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name});
  const response = await f.core.routes.get(routeFor(url.pathname).path)(new Request(url, {method:'POST',body,
    headers:{authorization:'Bearer '+token, ...(type && {'content-type':type})}}));
  assert.ok(response.ok, response.status);
  return response.json();
}

for (const [kind, upload] of Object.entries({
  async screenshot(f) {
    const data = new FormData();
    data.append('images', new Blob([Buffer.from('89504e470d0a1a0a','hex')], {type:'image/png'}), 'test.png');
    const { pendingBatchId } = await binary(f, '/screenshots', data);
    assert.equal(reconcile(f, 1, 3), false);
    await f.http(f.path+'/screenshots/confirm', {body:{pendingBatchId}});
  },
  async recording(f) {
    const wav = Buffer.concat([Buffer.from('52494646a43e000057415645666d74201000000001000100401f0000803e00000200100064617461803e0000','hex'),Buffer.alloc(16000)]);
    await binary(f, '/recordings?extension=wav', wav, 'audio/wav');
  },
  async markdown(f) {
    const markdown = '甲：你好\n乙：测试文档';
    const save = body => f.http(f.path+'/speaker-review', {body});
    const {token,version,lines} = await save({action:'preview',markdown});
    Object.assign(lines[0], {name:'顾问',side:'我方'});
    Object.assign(lines[1], {name:'客户',side:'客户方',primary:true});
    await save({action:'confirm',token,version,markdown,occurredAt:after,...packSpeakers(lines)});
  },
  async paste(f) {
    await f.http(f.path+'/quick-note', {body:{version:f.storage.getCustomer(f.ids[1]).version,source:'paste',text:'客户：明早方便'}});
  },
})) test('实际入档后两端即时解除标记并依新证据判定 · '+kind, async t => {
  const f = six(t);
  f.env[main] = f.env[apply] = '1';
  await f.post();
  assert.equal(reconcile(f, 1, 3), false);
  await upload(f);
  const detail = (await f.http(f.path)).customer;
  assert.equal(detail.disposition, null);
  assert.equal(detail.dispositionVersion, 2);
  f.env[apply] = '0';
  const legacy = f.company(), items = f.mine().items;
  f.env[apply] = '1';
  reconcile(f, 0, legacy.actionable);
  assert.deepEqual(f.company(), {...legacy, waived:0, actionableRuleVersion:'disposition-v1'});
  assert.deepEqual(f.mine().items, items);
});

test('未迁移旧户跳过计划读，处置只放行本人，不迁移 CRM，关态逐字段恢复', async t => {
  const f = six(t);
  const id = f.ids[1];
  f.storage.updateCustomer(id, lead => { delete lead.crmV2; return lead; }, {crmV2Written:true});
  const baseline = await f.http(f.path);
  const before = f.storage.getCustomer(id);
  f.env[main] = '1';
  const owner = await f.http(f.path);
  assert.equal(owner.access.relation,'owner');
  assert.equal(owner.canEdit,false);
  assert.equal(owner.customer.dispositionVersion,0);
  assert.equal(owner.capabilities.followups,false);
  await f.post({...waive,expectedVersion:0});
  const other = await f.http(f.path, {who:f.manager});
  assert.equal(other.capabilities.followups,false);
  assert.equal(other.customer.disposition.status,'waived');
  assert.equal('dispositionVersion' in other.customer,false);
  assert.equal((await f.http(f.path+'/disposition',{body:{action:'resume'},who:f.manager,status:403})).code,'READ_ONLY');
  assert.deepEqual(f.storage.getCustomer(id),before);
  f.env[main] = '0';
  assert.deepEqual(await f.http(f.path),baseline);
  assert.match(file('sales-inbox/client-src/v2-crm.js'), /ready: !!detail && !gone && detail.capabilities\?\.followups !== false/);
});

test('速记回执重放关态隐藏处置与版本，缺覆盖本人不泄露影子数字', async t => {
  const f = six(t);
  f.env[main] = f.env[shadow] = '1';
  const body = {version:f.storage.getCustomer(f.ids[1]).version, source:'note', text:'合成备忘', idempotencyKey:'memo'};
  const save = async () => (await f.http(f.path+'/quick-note',{body})).customer;
  assert.equal((await save()).dispositionVersion,0);
  f.write(db => db.exec('DELETE FROM intake_consumed_events'));
  assert.deepEqual(f.mine(), {schemaVersion:1, businessDate:date, asOf:new Date(f.now()).toISOString(),
    status:'partial', total:null, followed:null, actionable:null, items:[]});
  f.env[main] = '0';
  const replay = await save();
  assert.equal('disposition' in replay,false);
  assert.equal('dispositionVersion' in replay,false);
});

test('电脑会话按员工、岗位和实例实时放行，既有票不能绕过写开关', async t => {
  const f = await createSalesFixture(t, {salesBoss:true});
  const env = f.sourceEnv;
  const baseline = await f.issue();
  assert.deepEqual(Object.keys(baseline).sort(), ['expiresAt','sessionKind','token']);
  const list = main + '_EMPLOYEES';
  for (const [flag, employees] of [[1,undefined],['true',undefined],['1',''],['1',f.people.peer],
    ['1',f.people.seller+',bad'],['1',f.people.seller+',']]) {
    env[main] = flag;
    env[list] = employees;
    assert.deepEqual(Object.keys(await f.issue()), Object.keys(baseline));
  }
  env[list] = [f.people.seller, f.people.unbound, f.people.admin].join(',');
  const bound = await f.issue(), pc = await f.issue(f.cookies.unbound), boss = await f.issue(f.cookies.admin);
  assert.deepEqual([bound.sessionKind,bound.disposition,pc.sessionKind,pc.disposition],
    ['sales_wecom',true,'sales_pc',true]);
  assert.equal(boss.sessionKind, 'boss_feishu');
  assert.equal('disposition' in boss, false);
  assert.equal('disposition' in await f.issue(f.cookies.peer), false);
  env[list] = f.people.peer;
  const response = await f.send('/sales/m-api/customers/'+f.ids.mine+'/disposition',f.cookies.seller,waive,{token:bound.token});
  assert.equal(response.status,404);
});

test('独立网关经 Core 同时切换本人和老板，旧票读取不冻结开关', async t => {
  const f = await createSalesFixture(t, {salesBoss:true, standaloneBossBoard:true, cohortEnabled:true,
    reviewEnabled:true, startAt:Date.parse('2026-12-24T13:59:00Z'), intakeMaster:feed(['mine2'])});
  await f.poll();
  f.sourceEnv[main] = '1';
  const { token } = await f.issue();
  const request = (suffix,body) => f.send('/sales/m-api/customers/'+suffix, f.cookies.seller,body,{token});
  const response = await request(f.ids.mine2+'/disposition', {...waive,expectedVersion:0,idempotencyKey:'once'});
  assert.equal(response.status, 200);
  for (const [s,a,version,n] of [['1','0','legacy-v1',1],['0','1','disposition-v1',0],['0','0',undefined,1]]) {
    f.sourceEnv[shadow] = s;
    f.sourceEnv[apply] = a;
    const board = await f.send('/api/boss-board/v1/summary?range=today', f.cookies.admin);
    const c = (await board.json()).departments.find(d => d.department === 'sales').cohort;
    const mine = await (await request('cohort-review/mine')).json();
    assert.equal(mine.items.length, n);
    for (const row of [c, mine]) {
      assert.deepEqual([row.actionableRuleVersion,row.actionable,row.waived,row.shadowActionable],
        [version,n,version ? 1 : undefined,s === '1' ? 0 : undefined]);
      assert.doesNotMatch(JSON.stringify(row), /合成备注|non_buyer/);
    }
  }
  assert.deepEqual([f.stats.external,f.stats.model], [0,0]);
});

function renderBoard(cohort) {
  function node(tag) {
    return {tag, children:[], style:{}, dataset:{}, append(...items) { this.children.push(...items); },
      setAttribute(key,value) { this[key] = value; }};
  }
  const script = file('boss-board/web-src/summary.js');
  const ctx = {document:{createElement:node, getElementById:node, querySelectorAll:()=>[]},
    location:{search:''}, URLSearchParams};
  runInNewContext(script.replace('  function cohortSummary(sales) {',
    '  globalThis.render = cohortSummary; return; function cohortSummary(sales) {'), ctx);
  return ctx.render({status:'ok',cohort});
}

test('老板 Web 四柱和分组不动，仅补正数，非法交叉标签降级', t => {
  const c = six(t).company();
  const old = renderBoard(c), marked = renderBoard({...c,waived:2});
  const bars = section => section.children.find(row => row.className === 'cohort-bar').children;
  assert.deepEqual(bars(old).map(seg => [seg.dataset.bucket,seg.style.flex]),
    [['followed','1'],['attemptOnly','1'],['noEvidence','3'],['timePending','1']]);
  assert.equal(JSON.stringify(bars(marked)), JSON.stringify(bars(old)));
  assert.equal(JSON.stringify(renderBoard({...c,waived:0})), JSON.stringify(old));
  assert.doesNotMatch(JSON.stringify(old), /本次无需上传/);
  const notes = marked.children.find(row => row.className === 'note pending');
  assert.equal(notes.children.pop().textContent, '本次无需上传 2 位');
  assert.equal(JSON.stringify(marked), JSON.stringify(old));
  for (const waived of [null,'1',-1,7,1.5,Infinity])
    assert.match(renderBoard({...c,waived}).textContent, /暂不可用/);
});

const text = node => !node ? '' : typeof node === 'object' ? node.children.map(text).join('') : String(node);
function desktop(reply) {
  let factory, index;
  const window = Object.assign(new EventTarget(), {location:new URL('https://test.invalid'),
    [Symbol.for('dsh-sales-inbox.team-view')]:value => { factory = value; }});
  const saved = [], writes = [], states = [], effects = [];
  const fetch = async (path, init) => {
    if (path.endsWith('pc-mobile-session')) return Response.json({token:'local',disposition:true});
    const json = JSON.parse(init.body);
    writes.push([path,json]);
    if (reply) return reply(json);
    return Response.json({status:'waived',version:1,disposition:{status:'waived',reasonCode:json.reasonCode}});
  };
  const script = file('sales-inbox/client.js');
  assert.equal(script.replaceAll('\r\n','\n'), buildClient().replaceAll('\r\n','\n'));
  runInNewContext(script.replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, CustomerDisposition, CrmRow, v2ResetSession, v2Session, invalidateDispositionHint, token:()=>v2Token };'),
    {window,fetch,URL,URLSearchParams,Headers,AbortController,AbortSignal,TextDecoder,setTimeout,clearTimeout,crypto:webcrypto,Intl});
  const api = factory(() => ({
    createElement:(tag,props,...children) => ({tag,props,children:children.flat()}),
    useState(initial) {
      const slot = index++;
      if (!(slot in states)) states[slot] = initial;
      return [states[slot], value => { states[slot] = value; }];
    },
    useRef(initial) { return states[index++] ??= {current:initial}; },
    useEffect(fn) { effects[index++] ??= fn(); },
  }), {team:true});
  const card = {id:'sample',name:'合成客户',uploadState:'unuploaded',disposition:null,dispositionVersion:0};
  function render(relation='owner', extra={}) {
    index = 0;
    return api.CustomerDisposition({detail:{access:{relation},readOnly:true,canEdit:false,customer:{...card,...extra}},
      onSaved:result => saved.push(result), onRefresh:()=>{}, onRevoked:()=>false});
  }
  return {api,render,card,window,writes,saved};
}

test('PC 构建产物执行门控、旧户、同事、四原因、防重、切号清表及登出失效', async () => {
  const {api,render,window,writes,saved,card} = desktop();
  const marked = {disposition:{...waive,status:'waived',version:1},dispositionVersion:1};
  assert.equal(render(),null);
  assert.doesNotMatch(text(api.CrmRow({card:{...card,...marked}})), /无需上传/);
  await api.v2Session();
  assert.match(text(api.CrmRow({card:{...card,...marked}})), /无需上传.*未上传/);
  assert.equal(render('colleague'),null);
  assert.equal(render('owner',{contactRestricted:true}),null);
  assert.equal(render('owner',{terminalType:'won'}),null);
  assert.equal(render('owner',{dispositionVersion:undefined}),null);
  assert.equal(text(render('colleague',marked)), '本次无需上传 · 非购买目的');
  assert.match(text(render('owner',marked)), /合成备注.*撤销无需上传/);
  render().props.onClick();
  const form = render();
  const reasons = form.children[0].children.slice(1);
  assert.deepEqual(Array.from(reasons,r => r.children[0].props.value),
    ['wrong_contact','non_buyer','duplicate_intake','no_need_now']);
  assert.match(text(form), /加错好友非购买目的重复或错误进线暂无需求/);
  assert.equal(form.children[1].props.maxLength,500);
  form.children[1].props.onChange({target:{value:'旧稿'}});
  const before = api.token();
  api.invalidateDispositionHint();
  assert.equal(before.disposition,false);
  assert.equal(render(),null);
  await api.v2Session();
  assert.equal(render().tag,'button');
  render().props.onClick();
  assert.equal(render().children[1].props.value,'');
  window.dispatchEvent(new Event('pagehide'));
  assert.equal(render().tag,'button');
  render().props.onClick();
  reasons[0].children[0].props.onChange();
  const post = render().props.onSubmit;
  const event = {preventDefault(){}};
  await Promise.all([post(event),post(event)]);
  assert.equal(saved.length,1);
  assert.equal(writes.length,1);
  const [[path,body]] = writes;
  assert.equal(path,'/sales/m-api/customers/sample/disposition');
  assert.ok(body.idempotencyKey);
  assert.deepEqual(body,{action:'waive',reasonCode:'wrong_contact',note:'',expectedVersion:0,idempotencyKey:body.idempotencyKey});
  const ticket = api.token();
  api.v2ResetSession();
  assert.equal(ticket.disposition,false);
  assert.equal(render(),null);
  await post(event);
  assert.equal(writes.length,1);
  assert.match(file('sales-inbox/client-src/v2-crm.js'), /key: JSON.stringify\(\[id, personId, wecomAccount, detail.access/);
  assert.ok(file('sales-inbox/client-src/visual-workbench.js').includes(
    "const visUploadTabs = [['all', '全部'], ['uploaded', '已上传'], ['unuploaded', '未上传']]"));
});

test('PC 撤销只带版本和幂等键，失败提示中文，重试复用原键，撤权后旧回调失效', async () => {
  let tries = 0;
  const {api,render,writes,saved} = desktop(() => {
    if (++tries === 1) throw Error('offline');
    return Response.json({code:'MOBILE_SALES_REVOKED'}, {status:403});
  });
  await api.v2Session();
  const ticket = api.token();
  const view = () => render('owner', {disposition:{status:'waived',reasonCode:'wrong_contact'},dispositionVersion:7});
  const resume = view().children.find(el => el?.tag === 'button').props.onClick;
  const event = {preventDefault(){}};
  await resume(event);
  assert.match(text(view()), /网络连接失败/);
  await resume(event);
  assert.equal(ticket.disposition,false);
  assert.equal(view(),null);
  await resume(event);
  assert.equal(writes.length,2);
  assert.deepEqual(writes[0],writes[1]);
  assert.deepEqual(writes[0][1],{action:'resume',expectedVersion:7,idempotencyKey:writes[0][1].idempotencyKey});
  assert.equal(saved.length,0);
});
