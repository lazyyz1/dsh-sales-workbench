import test from 'node:test';
import assert from 'node:assert/strict';
import { bossFixture } from './fixtures/boss-directive-ui.mjs';
import { setup, openOffice, check, json, origin, send } from './fixtures/boss-gateway.mjs';
import { pc } from './fixtures/pc-component.mjs';
import { setupRichDom } from './fixtures/mobile-dom.mjs';
import { renderLoginPage, sanitizeNextPath } from '../deploy/linux/office-gateway.mjs';
import { salesDesktopPath } from '../deploy/linux/standalone-sales.mjs';
import { salesWorkbenchPath } from '../sales-inbox/core/team.mjs';
import { salesRoute } from '../sales-inbox/web-sales/standalone.js';
import { authStart, parseRoute, returnPath } from '../mobile-client/src/router.js';
import { mobileExchangeLocation } from '../sales-inbox/modules/auth/one-time.mjs';
import { directiveEntry, directivesPage } from '../mobile-client/src/pages/directives.js';
import { salesDirectiveItem, validDirectiveReceipt } from '../mobile-client/src/directive-logic.js';

const id = 'DIR-0123456789abcdef01234567';
const root = '/api/boss-board/v1/directives';
const meta = '/api/boss-board/v1/brain/meta';
const flush = () => new Promise(resolve => setImmediate(resolve));
const customer = { target:'sales.customer', ref:'MANUAL-' + 'b'.repeat(24) };
const base = { id, version:2, title:'核查资料', instruction:'核对内部档案', issuerName:'张总', assigneeName:'小王',
  status:'dispatched', actionType:'internal_check', contextKind:'sales.customer', contextId:customer.ref,
  contextLabel:'客户甲', actionLinks:{ customer }, overdue:true };
const receiptText = '资料核对完毕';
const unavailable = status => Object.assign(Error('不可用'), { status });
const nodes = tree => tree?.tag ? [tree, ...tree.children.flatMap(nodes)] : [];
const text = tree => tree?.children?.map(text).join('') ?? (typeof tree === 'string' ? tree : '');
const find = (tree, tag) => nodes(tree).find(n => n.tag === tag || n.tag.name === tag);
const button = (tree, title) => nodes(tree).find(n => n.tag === 'button' && text(n) === title);

test('隔离办公网关与 Core 实时复验名单，姓名脱敏，换号标记不可提交', async t => {
  const f = await setup(t);
  const gate = await openOffice(f);
  const call = (path, options) => send(gate.url, path, f.cookie, options);
  const off = await check(call(meta), 200);
  assert.equal(off.directivesEnabled, false);
  assert.ok(!('assignees' in off));
  const seller = f.accounts.directory.login({ userId:'sales', name:'王13800000000', appId:'app',
    tenantKey:'tenant', openId:'ou_sales' }).id;
  f.office.employeeRoles[seller] = { sales:'sales' };
  f.office.salesGovernance = { tenantKey:'tenant' };
  Object.assign(f.env, { DSH_BOSS_DIRECTIVES:'1', DSH_BOSS_DIRECTIVES_EMPLOYEES:f.id });
  const on = await check(call(meta), 200);
  assert.equal(on.directivesEnabled, true);
  assert.deepEqual(on.assignees.find(p => p.personId === seller), { personId:seller, name:'王***' });
  const draft = context => call(root + '/draft', { method:'POST', headers:{ ...json, origin, 'x-boss-brain-context':context },
    body:JSON.stringify({ idempotencyKey:'draft-1', assigneePersonId:seller, actionType:'internal_check',
      title:base.title, instruction:base.instruction }) });
  await check(draft('f'.repeat(64)), 403);
  const { directive } = await check(draft(on.contextId), 200);
  assert.equal(directive.issuerName, 'boss');
  assert.equal(directive.assigneeName, '王***');
  assert.deepEqual((await check(call(root), 200)).items, [directive]);
  // Simulate a historical reference whose directory row no longer exists.
  f.storage.transaction(() => f.storage.read(db =>
    db.prepare('UPDATE directives SET assignee_person_id=? WHERE id=?').run('missing', directive.id)));
  assert.equal((await check(call(root), 200)).items[0].assigneeName, null);
  f.env.DSH_BOSS_DIRECTIVES_EMPLOYEES = seller;
  assert.equal((await check(call(meta), 200)).directivesEnabled, false);
});

test('直达只透传单个不透明编号，经登录返回、独立外壳和手机 OAuth 后仍可定位', () => {
  const query = '?directive=' + id;
  const clean = '/?sales-entry=workbench&directive=' + id;
  for (const path of ['/', '/sales/team']) {
    const url = new URL(path + query + '&customer=private&ticket=secret#sales-coach', origin);
    assert.equal(sanitizeNextPath(url.pathname + url.search + url.hash), clean);
    for (const modern of [true,false]) {
      const page = renderLoginPage(url.pathname + url.search + url.hash, modern);
      assert.ok(page.includes('data-next="' + encodeURIComponent(clean) + '"'));
      assert.ok(page.includes('data-next-plugin="sales"'));
    }
    assert.equal(salesWorkbenchPath(url.searchParams), clean);
    assert.equal(salesDesktopPath(path, url.searchParams), true);
    assert.equal(salesRoute(url).frame, '/sales/team?desktop=1&standalone=1&directive=' + id + '#sales-mine');
  }
  const next = '/sales/m/#directives/' + id;
  assert.equal(parseRoute(next), 'directives');
  assert.equal(parseRoute('#directives'), 'directives');
  assert.equal(returnPath('/sales/m/?ticket=private&customer=x#directives/' + id), next);
  const start = new URL(authStart('workbench', next), origin);
  assert.equal(start.searchParams.get('next'), next);
  assert.equal(parseRoute(mobileExchangeLocation(next, 'once')), 'directives');
  assert.equal(sanitizeNextPath('/sales/../?directive=' + id), '/');
  assert.equal(parseRoute('/sales/m/c/../#directives/' + id), 'missing');
  for (const value of [id.toUpperCase(), id + '/..', id + '%0A', '../foo', '<script>', id + '&directive=' + id, id + '%2f..']) {
    const params = new URLSearchParams('directive=' + value);
    assert.equal(salesDesktopPath('/', params), false);
    assert.doesNotMatch(salesWorkbenchPath(params), /directive/);
    assert.doesNotMatch(sanitizeNextPath('/sales/team?' + params), /directive/);
    assert.doesNotMatch(salesRoute(new URL('/?' + params, origin)).frame, /directive/);
    assert.equal(parseRoute('/sales/m/#directives/' + value), 'missing');
    assert.equal(returnPath('/sales/m/#directives/' + value), '/sales/m/');
  }
});

test('老板面板只在完整授权时查询，问答槽只挂载当前本人列表的确认卡', async () => {
  const component = bossFixture();
  let reads = 0;
  const brain = { chat:{ draft:'', list:[], turns:[{ role:'assistant', payload:{ draftDirectives:[base,{id:'foreign'}] } }] },
    requestDirective:async () => { reads++; return { items:[base] }; } };
  for (const [enabled, summary] of [[false,false],[true,true],[undefined,false],[true,false]]) {
    brain.meta = { directivesEnabled:enabled };
    const view = component('BrainView');
    const draw = () => view({ brain, board:{ boardSummaryOnly:summary } });
    draw();
    await flush();
    const tree = draw();
    if (enabled && !summary) {
      assert.match(text(tree), /我下发的交办/);
      assert.equal(nodes(tree).filter(n => n.tag.name === 'DirectiveCard').length, 2);
    } else assert.doesNotMatch(text(tree), /我下发的交办/);
  }
  assert.equal(reads, 1);
});

test('手工表单只生成草稿，状态筛选、刷新及安全下钻复用原客户入口', async () => {
  const component = bossFixture();
  const calls = [];
  const row = { ...base, status:'draft' };
  const brain = { chat:{ list:[], turns:[], draft:'' }, meta:{ directivesEnabled:true, assignees:[{ personId:'sales', name:'小王' }] },
    async requestDirective(path, method, body) {
      calls.push({ path, method, body });
      return body ? { directive:row } : { items:[] };
    } };
  const view = component('BrainView');
  let link;
  const draw = () => view({ brain, board:{}, onNavigate:value => { link = value; } });
  draw();
  await flush();
  button(draw(), '＋ 起草交办').props.onClick();
  const composer = component('DirectiveComposer');
  const form = () => composer(find(draw(), 'DirectiveComposer').props);
  const change = (tag, value) => find(form(), tag).props.onChange({ target:{ value } });
  change('select', 'sales');
  change('input', row.title);
  change('textarea', row.instruction);
  form().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].path, '/draft');
  assert.ok(calls[1].body.idempotencyKey);
  assert.equal(calls[1].body.assigneePersonId, 'sales');
  const card = component('DirectiveCard')(find(draw(), 'DirectiveCard').props);
  button(card, row.contextLabel).props.onClick();
  assert.equal(link.webHref, '/sales/team?customer=' + customer.ref);
  find(draw(), 'select').props.onChange({ target:{ value:'进行中' } });
  assert.equal(find(draw(), 'DirectiveCard'), undefined);
  await button(draw(), '刷新').props.onClick();
  assert.equal(calls.at(-1).method, 'GET');
});

test('老板草稿编辑、勿扰必勾、下发和撤回只携带当前版本和独立操作键', async () => {
  const calls = [];
  let row = { ...base, status:'draft', restrictionSnapshot:{ fullDnd:true } };
  const component = bossFixture(async (path, options) => {
    if (path === meta) return Response.json({ enabled:true, directivesEnabled:true, contextId:'a'.repeat(64) });
    if (path.endsWith('/conversations')) return Response.json({ conversations:[] });
    if (path === root) return Response.json({ items:[row] });
    const body = JSON.parse(options.body);
    calls.push({ path, method:options.method, body, context:options.headers['x-boss-brain-context'] });
    row = { ...row, ...body, version:row.version + 1, status:path.endsWith('confirm') ? 'dispatched' : 'draft' };
    if (row.status === 'dispatched') row.deliveryStatus = 'unmapped';
    return Response.json({ directive:row });
  });
  const hook = component('useBossBrain');
  const get = () => hook('brain', () => {});
  await get().probe();
  const view = component('BrainView');
  const draw = () => view({ brain:get(), board:{} });
  draw();
  await flush();
  const card = () => {
    const render = component('DirectiveCard');
    return () => render(find(draw(), 'DirectiveCard').props);
  };
  let render = card();
  assert.match(text(render()), /该客户为全面勿扰，仅限内部核查，禁止对外联系/);
  assert.ok(button(render(), '确认下发').props.disabled);
  button(render(), '确认下发').props.onClick();
  assert.equal(calls.length, 0);
  find(render(), 'textarea').props.onChange({ target:{ value:'重新核对内部资料' } });
  await button(render(), '保存修改').props.onClick();
  render = card();
  const checkBox = nodes(render()).find(n => n.props.type === 'checkbox');
  checkBox.props.onChange({ target:{ checked:true } });
  assert.equal(button(render(), '确认下发').props.disabled, false);
  button(render(), '确认下发').props.onClick();
  await flush();
  assert.match(text(card()()), /站内已达，飞书未绑定/);
  await button(card()(), '撤回指令').props.onClick();
  assert.deepEqual(calls.map(c => [c.method,c.path,c.body.expectedVersion]), [
    ['PATCH',root + '/' + id,2],['POST',root + '/' + id + '/confirm',3],['POST',root + '/' + id + '/cancel',4]]);
  assert.equal(calls[0].body.instruction, '重新核对内部资料');
  assert.equal(calls[1].body.ackContactRestricted, true);
  assert.ok(calls.every(c => c.body.idempotencyKey && c.context === 'a'.repeat(64)));
  assert.equal(new Set(calls.map(c => c.body.idempotencyKey)).size, 3);
});

for (const status of [401,403]) test('交办 ' + status + ' 清空老板上下文并阻止旧回调', async () => {
  const component = bossFixture(async path => path === meta ?
    Response.json({ enabled:true, directivesEnabled:true, contextId:'a'.repeat(64) }) : Response.json({}, { status }));
  const hook = component('useBossBrain');
  const get = () => hook('overview', () => {});
  await get().probe();
  const old = get();
  await assert.rejects(old.requestDirective('', 'GET'), { status });
  assert.equal(get().meta, null);
  await assert.rejects(old.requestDirective('/draft', 'POST', {}));
});

test('双端对客入口要求匹配的客户链接，内部核查、全面勿扰、完结及伪造引用均隐藏', () => {
  const follow = { ...base, actionType:'customer_followup' };
  assert.equal(salesDirectiveItem(follow).customer, customer.ref);
  for (const row of [base, { ...follow, restrictionSnapshot:{ fullDnd:true } }, { ...follow, status:'completed' },
    { ...follow, contextId:'other' }, { ...follow, actionLinks:{} }]) assert.equal(salesDirectiveItem(row).customer, null);
  for (const n of [4,5,500,501]) assert.equal(validDirectiveReceipt('  ' + '🙂'.repeat(n) + ' '), n >= 5 && n <= 500);
});

function salesData(initial = base) {
  let row = initial;
  const writes = [];
  function request(path, { json } = {}) {
    if (path === '/directives') return { items:[row] };
    writes.push({ path, json });
    row = { ...row, version:row.version + 1, status:json.receiptText ? 'completed' : 'accepted', receiptText:json.receiptText };
    return { directive:row };
  }
  function verify() {
    assert.deepEqual(writes.map(w => [w.path, w.json.expectedVersion]), [
      ['/directives/' + id + '/accept',2],['/directives/' + id + '/complete',3]]);
    assert.ok(writes.every(w => w.json.idempotencyKey));
    assert.notEqual(writes[0].json.idempotencyKey, writes[1].json.idempotencyKey);
    assert.equal(writes[1].json.receiptText, receiptText);
  }
  return { request, verify };
}

test('电脑端静默 404，直达自动打开，保护员工身份，接单和完成后刷新回执', async t => {
  setupRichDom(t);
  const data = salesData();
  let disabled = true;
  const guards = [];
  const f = pc(['SalesDirectivePanel','window'], (path, json, calls, init) => {
    guards.push(init.headers.get('X-Sales-Employee-ID'));
    return disabled ? Response.json({}, { status:404 }) : Response.json(data.request(path, { json }));
  }, () => ({ sessionKind:'sales_pc' }));
  t.after(f.dispose);
  f.api.window.location.search = '?directive=' + id;
  const draw = () => f.draw('SalesDirectivePanel', { owner:'seller' });
  draw();
  await flush();
  assert.equal(draw(), null);
  disabled = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await flush();
  const panel = draw();
  assert.match(text(panel), /上级交办 · 1 条待处理/);
  assert.match(text(panel), /张总.*已逾期.*仅限内部核查 · 禁止对外联系/);
  assert.ok(find(panel, 'dialog'));
  assert.ok(!button(panel, '直达客户卡'));
  const receive = button(panel, '收到处理中');
  await Promise.all([receive.props.onClick(), receive.props.onClick()]);
  const { drafts, act } = find(draw(), 'DirectiveReceipt').props;
  for (const size of [4,501]) {
    drafts.set(id, '字'.repeat(size));
    await act(id, 'complete');
    assert.match(text(draw()), /5–500/);
  }
  drafts.set(id, receiptText);
  await act(id, 'complete');
  assert.match(text(draw()), /办理回执 · 资料核对完毕/);
  data.verify();
  assert.ok(guards.every(value => value === 'seller'));
  assert.equal(f.calls.at(-1).path, '/directives');
});

test('电脑端从提醒条展开，跟进跳转复用当前工作台，失权后清除', async t => {
  setupRichDom(t);
  let selected;
  const f = pc(['SalesDirectivePanel','v2ResetSession'], () =>
    Response.json({ items:[{ ...base, actionType:'customer_followup' }] }), () => ({ sessionKind:'sales_pc' }));
  t.after(f.dispose);
  const draw = () => f.draw('SalesDirectivePanel', { owner:'seller', onOpen:ref => { selected = ref; } });
  draw();
  await flush();
  assert.ok(!find(draw(), 'dialog'));
  find(draw(), 'button').props.onClick();
  await flush();
  button(draw(), '直达客户卡').props.onClick();
  assert.equal(selected, customer.ref);
  f.api.v2ResetSession();
  assert.equal(draw(), null);
});

function mobile(t, request) {
  setupRichDom(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const headBar = document.createElement('div');
  let tree, path;
  const options = { active:{ token:'test' }, currentToken:() => 'test', request, signal:controller.signal,
    navigate:value => { path = value; }, show:node => { tree = node; }, headBar, target:id };
  return { options, headBar, view:() => tree, path:() => path };
}

test('H5 首页和直达遇到 404 均不展示，首页保留原操作', async t => {
  const f = mobile(t, async () => { throw unavailable(404); });
  directiveEntry(f.options);
  directivesPage(f.options);
  await flush();
  assert.equal(f.headBar.childElementCount, 0);
  assert.equal(f.path(), '/sales/m/');
  assert.doesNotMatch(f.view().textContent, /上级交办|回执/);
});

test('H5 提醒、勿扰硬拦截、接单、回执长度和完结展示', async t => {
  const data = salesData({ ...base, actionType:'customer_followup', restrictionSnapshot:{ fullDnd:true } });
  const f = mobile(t, data.request);
  directiveEntry(f.options);
  await flush();
  assert.match(f.headBar.textContent, /上级交办（1 条待处理）/);
  assert.equal(f.headBar.querySelector('a').href, '/sales/m/#directives');
  directivesPage(f.options);
  await flush();
  const main = f.view();
  assert.equal(main.querySelector('article').dataset.focus, 'true');
  assert.match(main.textContent, /已逾期.*仅限内部核查 · 禁止对外联系/);
  assert.equal(main.querySelector('a'), undefined);
  main.button('收到处理中').click();
  await flush();
  const input = main.querySelector('textarea');
  for (const value of ['略短', '字'.repeat(501), receiptText]) {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    assert.equal(main.button('提交并完成').disabled, value !== receiptText);
  }
  main.button('提交并完成').click();
  await flush();
  assert.match(main.querySelector('.directive-receipt').textContent, /资料核对完毕/);
  data.verify();
});

test('H5 未验权期间无内容，待处理跟进仅导航至当前匹配客户', async t => {
  const pending = Promise.withResolvers();
  const f = mobile(t, () => pending.promise);
  directivesPage(f.options);
  assert.doesNotMatch(f.view().textContent, /核查资料|张总/);
  pending.resolve({ items:[{ ...base, actionType:'customer_followup' }] });
  await flush();
  assert.equal(f.view().querySelector('a').href, '/sales/m/c/' + customer.ref);
});
