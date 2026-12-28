import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { buildBossBoardClient, buildBossWebEntry, buildBoardSummary } from '../scripts/build-boss-board-client.mjs';
import { verifiedOutput } from '../sales-inbox/modules/brain/output.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';

const read = file => readFileSync(new URL('../boss-board/' + file, import.meta.url), 'utf8').replaceAll('\r\n','\n');
const code = read('client.js');
const api = '/api/boss-board/v1';
const root = api + '/brain';
const recent = { id:'old', title:'上周经营回顾', updatedAt:Date.now(), turnCount:2 };
const meta = { enabled:true, contextId:'a'.repeat(64), tools:[{},{}], departments:['sales'], quickPrompts:['查客户'] };
const asOf = '2026-12-28T02:10:00Z';
const trace = (toolId, title, data) => ({ toolId, title, data, asOf, department:'sales', status:'ok',
  coverage:{ sales:'ok' }, metricVersion:'v1', caveats:['未上传不代表未联系'] });
function response(degraded = true) {
  const result = verifiedOutput([
    trace('sales.customers.search.v1', '客户检索', { totalMatched:31, returnedCount:1, truncated:true, items:[
      { customerId:'CUS-1', displayName:'星河', organization:'一中', ownerName:'小张', grade:'A', stage:'proposal',
        uploadStatus:'unuploaded', overdue:true, fullDnd:true, contactRestricted:true,
        drilldown:{ target:'sales.customer', ref:'CUS-1' } },
    ] }),
    trace('sales.summary.v1','销售汇总',{ period:{ range:'today', from:'2026-12-28', to:'2026-12-28' },
      flow:{ effectiveComm:17, phoneCalls:null, newCustomers:0, dealsConfirmed:3 } }),
    trace('sales.focusCustomers.v1','重点客户',{ totalPipeline:12 }),
    trace('sales.workItems.v1','工作事项',{ scheduledPlans:{ overduePlans:4 } }),
    trace('sales.cohort.v1','同批核对',{ companyCohort:{ total:11, actionable:2 } }),
  ], '## 分析\n- **先核实**\n<img src=x onerror=bad> [站外](https://bad.invalid)', degraded);
  result.drilldowns.push({ ...result.drilldowns[0], webHref:'//bad.invalid', label:'伪造链接' });
  return { ...result, conversationId:'new', turnId:randomUUID(), draftDirectives:[] };
}

test('大脑源码与实际产物只渲染文本，本地脚本入口及三件构建产物一致', () => {
  for (const script of [read('client-src/brain-view.js'), code])
    assert.doesNotMatch(script, /dangerouslySetInnerHTML|innerHTML|<script\b|createElement\(['"]script|insertAdjacentHTML|eval\(/i);
  assert.equal(code, buildBossBoardClient());
  assert.equal(read('web-entry.js'), buildBossWebEntry());
  assert.equal(read('summary.mjs'), buildBoardSummary());
  const styles = read('client-src/styles.js');
  assert.match(styles, /@media \(max-width:760px\)[\s\S]+\.bb-brain-side\[data-expanded="true"\]/);
  assert.doesNotMatch(styles.slice(0, styles.indexOf('.bb-cohort {')), /#[\da-f]{3,8}\b|url\(/i);
  assert.deepEqual(read('web.html').match(/<script\b.*?<\/script>/gs),
    ['<script defer src="/boss-board-static/web-entry.js"></script>']);
  assert.doesNotMatch(read('web-summary.html') + read('web-src/summary.js'), /brain|AI 公司大脑|web-entry\.js/i);
});

const h = (tag, props, ...children) => ({ tag, props:props || {}, children:children.flat(Infinity) });
const text = node => node && typeof node === 'object' ? node.children.map(text).join('') :
  typeof node === 'number' || typeof node === 'string' ? String(node) : '';
function nodes(node) {
  if (!node || typeof node !== 'object' || node.tag === 'style') return [];
  return [node, ...node.children.flatMap(nodes)];
}

// Exercise the built standalone factory and its real effects, including pending
// responses which ignore AbortSignal. Other department views stay opaque.
async function mount(t, config = {}) {
  const calls = [], slots = [], effects = [], navigated = [];
  const window = new EventTarget(), document = new EventTarget();
  let factory, index, tree;
  window.confirm = () => config.confirm !== false;
  window[Symbol.for('dsh-boss-board.standalone-view')] = fn => { factory = fn; };
  const react = {
    Component:class {}, Fragment:'fragment', useMemo:fn => fn(), createElement:h,
    useState(init) {
      const i = index++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(value) { return slots[index++] ??= { current:value }; },
    useEffect(fn, deps) {
      const i = index++;
      if (slots[i] && deps.every((v,n) => slots[i].deps[n] === v)) return;
      effects.push(() => { slots[i]?.dispose?.(); slots[i] = { deps, dispose:fn() }; });
    },
  };
  async function fetch(path, options) {
    const method = options.method || 'GET';
    calls.push({ path, ...options, method });
    const status = config.deny?.[path];
    if (status) return Response.json({}, { status });
    if (path === api + '/board?range=today') return Response.json({ range:'today', period:{ from:'2026-12-28', to:'2026-12-28' },
      departments:[{ department:'sales', label:'销售', status:'ok' }], boardSummaryOnly:!!config.summary });
    if (path === api + '/departments') return Response.json({ departments:[] });
    if (config.core) return config.core(path, options);
    if (path === root + '/meta') return Response.json(config.meta || meta);
    if (path === root + '/conversations') return Response.json({ conversations:config.rows || [recent] });
    if (path === root + '/conversations/old') {
      if (method === 'DELETE') { config.rows = []; return Response.json({ deleted:true }); }
      return Response.json({ conversation:recent, turns:[
        { id:'q', role:'user', content:'旧问题' }, { id:'a', role:'assistant', content:'旧答案', payload:response(false) }] });
    }
    if (path === root + '/chat') return config.reply ? config.reply() : Response.json(response());
    throw Error(path);
  }
  runInNewContext(code, { document, window, fetch, AbortController, AbortSignal, crypto:{ randomUUID }, Intl,
    URL, setTimeout, clearTimeout });
  const { BossBoardApp } = factory(() => react, { standalone:true });
  function draw() {
    index = 0;
    tree = BossBoardApp({ onNavigate:link => navigated.push(link) });
    const view = nodes(tree).find(n => n.tag?.name === 'BrainView');
    if (view) view.children = [view.tag(view.props)];
    effects.splice(0).forEach(fn => fn());
  }
  async function flush() {
    for (let i=0; i<5; i++) { draw(); await setImmediate(); }
  }
  const find = predicate => nodes(tree).find(predicate);
  const button = label => find(n => n.tag === 'button' && (text(n) === label || n.props.title === label || n.props['aria-label'] === label));
  async function click(label) {
    const target = button(label);
    assert.ok(target, label);
    assert.ok(!target.props.disabled, label);
    target.props.onClick();
    await flush();
  }
  const field = () => find(n => n.tag === 'textarea');
  t.after(() => slots.forEach(slot => slot?.dispose?.()));
  await flush();
  return { calls, button, click, flush, find, field, navigated, document,
    type:async value => { field().props.onChange({ target:{ value } }); await flush(); },
    visible:() => nodes(tree).filter(n => !n.children.some(child => child?.tag === 'style')).flatMap(n =>
      n.children.filter(value => ['string','number'].includes(typeof value))).join(''),
    chat:() => slots.find(item => item?.turns && item?.list),
    cycle:async () => {
      for (const hidden of [true,false]) {
        document.hidden = hidden;
        document.dispatchEvent(new Event('visibilitychange'));
        await flush();
      }
    } };
}

const tab = 'AI 公司大脑';
test('构建产物直连隔离 Core，检索、历史回读、删除及跨登录草稿拦截', async t => {
  const env = { DSH_BOSS_BRAIN:'1' };
  let modelCalls = 0;
  const f = fixture(t, { env, generateBrainTurn:({ messages }) => {
    modelCalls++;
    if (messages.at(-1).role === 'tool') return { role:'assistant', content:'**核实客户**' };
    return { role:'assistant', content:null, tool_calls:[{ id:'call_1', type:'function',
      function:{ name:'sales_customers_search_v1', arguments:'{}' } }] };
  } });
  f.write(db => { ensureEvidenceSchema(db); setupSpeakerStore(db); });
  const other = f.employee('other', 'boss');
  for (const p of [f.boss,other]) f.office.employeeRoles[p.id] = { boss:'boss', sales:'admin' };
  env.DSH_BOSS_BRAIN_EMPLOYEES = [f.boss.id, other.id].join(',');
  f.customer(weComCustomerId(f.corp, 'mask'), f.seller, { name:'明远13812345678',
    wecom:{ corpId:f.corp, memberId:'seller', externalId:'mask' } });
  const login = name => f.accounts.loginCompanyFeishu({ appId:'app', tenantKey:'tenant', name,
    userId:name, openId:'ou_' + name }, { tenantKey:'tenant' }).headers.get('set-cookie').split(';')[0];
  let cookie = login('boss');
  const app = await mount(t, { core:(path, options) => f.core.bossBusinessApi(new Request('https://offline.invalid' + path,
    { ...options, headers:{ ...options.headers, cookie } })) });
  await app.click(tab);
  await app.type('查看名单');
  const submit = async () => {
    app.find(n => n.tag === 'form').props.onSubmit({ preventDefault() {} });
    await app.flush();
  };
  await submit();
  assert.match(app.visible(), /核实客户.*明远\*\*\*/);
  assert.doesNotMatch(app.visible(), /13812345678/);
  await app.click('＋ 新建问答');
  await app.click('查看名单');
  assert.ok(app.button('查看客户：明远***'));
  await app.click('删除问答 查看名单');
  assert.equal(app.chat().list.length, 0);
  cookie = login('other');
  await app.type('不应发给新账号');
  await submit();
  assert.equal(modelCalls, 2);
  assert.equal(app.button(tab), undefined);
  assert.equal(app.chat().draft, '');
});

test('汇总绝不探测，404/403/503 和未明确启用均隐藏一级入口，销售照常展示', async t => {
  for (const config of [{ summary:true }, { meta:{ enabled:1 } }, ...[404,403,503].map(code => ({ deny:{ [root+'/meta']:code } }))]) {
    const app = await mount(t, config);
    assert.equal(app.button(tab), undefined);
    assert.ok(app.find(n => n.tag?.name === 'SalesExecutiveView'));
    assert.equal(app.calls.filter(c => c.path.startsWith(root)).length, config.summary ? 0 : 1);
  }
});

test('刷新、切页、页面恢复保留问答与草稿，只在真实换人或变为汇总时清空', async t => {
  const config = {};
  const app = await mount(t, config);
  await app.click(tab);
  await app.click('切换到深色模式');
  assert.equal(app.find(n => n.props.className === 'bb-root').props['data-theme'], 'dark');
  await app.click(recent.title);
  await app.type('未提交的草稿');
  await app.click('销售');
  await app.click(tab);
  await app.click('刷新数据');
  await app.cycle();
  assert.equal(app.button(tab).props['aria-selected'], true);
  assert.equal(app.field().props.value, '未提交的草稿');
  assert.match(app.visible(), /旧问题.*旧答案.*星河/);
  assert.doesNotMatch(app.visible(), /降级展示/);
  config.meta = { ...meta, contextId:'b'.repeat(64) };
  config.rows = [];
  await app.cycle();
  assert.equal(app.field().props.value, '');
  assert.doesNotMatch(app.visible(), /旧问题|上周经营回顾|旧答案|星河/);
  await app.type('新草稿');
  config.summary = true;
  await app.click('刷新数据');
  assert.equal(app.button(tab), undefined);
  assert.equal(app.chat().draft, '');
});

test('快捷提问和回车续聊，锁定、幂等、水位、降级、纯文本、客户表、KPI 与受控下钻', async t => {
  const pending = Promise.withResolvers();
  const config = { reply:() => pending.promise };
  const app = await mount(t, config);
  await app.click(tab);
  assert.match(app.visible(), /已挂载大脑插座销售2 个只读工具/);
  await app.click('查客户');
  assert.ok(app.button('发送中…').props.disabled);
  assert.ok(app.button('查客户').props.disabled);
  const posts = () => app.calls.filter(c => c.method === 'POST');
  const [first] = posts();
  assert.equal(first.path, root + '/chat');
  assert.equal(first.headers['content-type'], 'application/json');
  assert.equal(first.headers['x-boss-brain-context'], meta.contextId);
  const body = JSON.parse(first.body);
  assert.deepEqual(body, { message:'查客户', idempotencyKey:body.idempotencyKey });
  assert.match(body.idempotencyKey, /^[\w-]{8,128}$/);
  await app.click('刷新数据');
  assert.equal(first.signal.aborted, false);
  pending.resolve(Response.json(response()));
  await app.flush();
  assert.match(app.visible(), /销售 · 客户检索.*数据截至.*北京时间.*降级展示/);
  assert.match(app.visible(), /匹配 31 户.*返回 1 户.*截断.*星河一中A小张.*未上传.*逾期.*勿扰/);
  assert.match(app.visible(), /新客0有效沟通17电话—确认成交3.*S\/A 在跟12.*逾期计划4.*同批新客11/);
  for (const tag of ['table','ul','h3','strong']) assert.ok(app.find(n => n.tag === tag));
  assert.ok(!app.find(n => ['img','a','script'].includes(n.tag)));
  assert.match(app.visible(), /<img src=x/);
  assert.ok(!app.button('伪造链接'));
  for (const label of ['查看客户：星河（A级）','查看团队日报','查看销售团队']) await app.click(label);
  assert.deepEqual(app.navigated.map(n => n.harnessHash), ['#sales-mine?customer=CUS-1','#sales-reports','#sales-team']);
  config.reply = null;
  await app.type('继续');
  const enter = app.field().props.onKeyDown;
  enter({ key:'Enter', nativeEvent:{ isComposing:true } });
  enter({ key:'Enter', shiftKey:true });
  assert.equal(posts().length, 1);
  enter({ key:'Enter', preventDefault() {} });
  enter({ key:'Enter', preventDefault() {} });
  await app.flush();
  assert.equal(posts().length, 2);
  const next = JSON.parse(posts()[1].body);
  assert.equal(next.conversationId, 'new');
  assert.notEqual(next.idempotencyKey, body.idempotencyKey);
});

test('最近 20 条、移动展开、新建、切换、取消删除与确认删除', async t => {
  const config = { confirm:false, rows:[recent, ...Array.from({ length:20 }, (_,i) => ({ ...recent, id:'r'+i, title:'记录'+i }))] };
  const app = await mount(t, config);
  await app.click(tab);
  assert.ok(app.button('记录18'));
  assert.ok(!app.button('记录19'));
  await app.click('最近问答');
  assert.ok(app.button('收起问答').props['aria-expanded']);
  await app.click(recent.title);
  await app.click('＋ 新建问答');
  assert.doesNotMatch(app.visible(), /旧问题/);
  await app.click(recent.title);
  const label = '删除问答 ' + recent.title;
  await app.click(label);
  assert.ok(!app.calls.some(c => c.method === 'DELETE'));
  config.confirm = true;
  await app.click(label);
  assert.equal(app.calls.find(c => c.method === 'DELETE').path, root + '/conversations/old');
  assert.doesNotMatch(app.visible(), /上周经营回顾|旧问题|旧答案/);
});

for (const status of [401,403]) {
  test(status + ' 大脑和看板均清空列表、输入、轮次，拒绝迟到回答和旧回调', async t => {
    for (const path of [root+'/chat', api+'/board?range=today', api+'/departments', root+'/meta']) {
      const pending = Promise.withResolvers();
      const config = { reply:() => pending.promise };
      const app = await mount(t, config);
      await app.click(tab);
      await app.click(recent.title);
      await app.type('私密草稿');
      const stale = app.button('查客户').props.onClick;
      config.deny = { [path]:status };
      await app.click('查客户');
      const chat = app.calls.find(c => c.method === 'POST');
      if (path !== root+'/chat') await app.click('刷新数据');
      assert.ok(chat.signal.aborted);
      pending.resolve(Response.json(response()));
      stale();
      await app.flush();
      assert.equal(app.calls.filter(c => c.method === 'POST').length, 1);
      assert.equal(app.button(tab), undefined);
      assert.equal(app.field(), undefined);
      assert.deepEqual(JSON.parse(JSON.stringify(app.chat())),
        { list:[], id:'', turns:[], draft:'', pending:'', busy:'', error:'', expanded:false });
    }
  });
}

test('忙碌、限额、暂停与网络异常使用中文提示，失败不自动重发', async t => {
  const config = {};
  const app = await mount(t, config);
  await app.click(tab);
  await app.type('保留输入');
  for (const [status, code, pattern] of [[409,'BOSS_BRAIN_BUSY',/处理中/],
    [429,'BOSS_BRAIN_RATE_LIMITED',/上限/], [503,'BOSS_BRAIN_PAUSED',/暂停/], [0,'',/网络异常/]]) {
    config.reply = () => {
      if (!status) throw Error('offline');
      return Response.json({ code }, { status });
    };
    app.find(n => n.tag === 'form').props.onSubmit({ preventDefault() {} });
    await app.flush();
    assert.match(app.visible(), pattern);
    assert.equal(app.field().props.value, '保留输入');
  }
  assert.equal(app.calls.filter(c => c.method === 'POST').length, 4);
});
