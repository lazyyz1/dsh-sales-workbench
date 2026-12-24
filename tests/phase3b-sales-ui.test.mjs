import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { BroadcastChannel } from 'node:worker_threads';

const source = readFileSync(new URL('../sales-inbox/web-sales/standalone.js', import.meta.url), 'utf8')
  .replaceAll('export function ', 'function ');
const origin = 'https://office.invalid';
const rights = { viewTeamDaily:true, qualityReview:true };

// Exercise the real standalone host with a synthetic frame on the same origin.
async function shell(t, initial, { caps = rights, channels = false } = {}) {
  const nodes = new Map(), events = {}, sent = [], timers = new Map();
  let serial = 0, frame, profile = { person:{ id:'P-A' }, salesAccess:true, capabilities:caps };
  const element = () => ({
    dataset:{}, classList:{ toggle() {} }, children:[], hidden:false,
    setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; },
    addEventListener(k, fn) { this[k] = fn; }, append(...children) { this.children.push(...children); },
    querySelector(key) { return this.children[key === 'span' ? 1 : 2]; },
    replaceChildren(node) { frame = node; }, remove() { if (frame === this) frame = null; },
    contentWindow:{ postMessage(msg, to) { assert.equal(to, origin); sent.push(msg); } },
  });
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const location = new URL(initial, origin);
  location.replace = path => { location.href = new URL(path, origin).href; };
  const document = { getElementById:node, createElement:element, createElementNS:element,
    addEventListener(k, fn) { events[k] = fn; } };
  const window = { addEventListener(k, fn) { events[k] = fn; } };
  window.top = window;
  runInNewContext(source, { document, window, URL, URLSearchParams, location, AbortController, crypto,
    ...(channels && { BroadcastChannel }), matchMedia:element,
    history:{ replaceState(_data, _name, path) { location.href = new URL(path, origin).href; } },
    setTimeout(fn, ms) { timers.set(++serial, {fn,ms}); return serial; },
    clearTimeout(key) { timers.delete(key); },
    fetch:async () => Response.json(profile, {status:profile ? 200 : 401}),
  });
  t.after(() => events.pagehide());
  await setImmediate();
  function message(msg) {
    events.message({ origin, source:frame.contentWindow, data:{ version:1, ...msg } });
  }
  async function ready(module) {
    message({ type:'SALES_READY', generation:0, module, capabilities:caps, salesAccess:true });
    await setImmediate();
  }
  function ack(request = sent.at(-1)) {
    assert.equal(request.type, 'SALES_NAVIGATE');
    const { generation, requestId, module } = request;
    message({ type:'SALES_NAVIGATED', generation, requestId, module, ok:true });
  }
  return { node, location, sent, ready, ack, message, events, timers, frame:()=>frame,
    changeAccount() { profile = { ...profile, person:{ id:'P-B' } }; },
    expire() { profile = null; },
    visible(value) { document.hidden = !value; events.visibilitychange(); },
    menu(key) { node('modules').children.find(b => b.dataset.salesModule === key).click(); },
    hash(value) { location.hash = value; events.hashchange(); },
  };
}

test('3B 独立销售窗口切换书签不受上次设置或红线查询参数干扰，旧回执不能覆盖新目标', async t => {
  for (const [entry, module] of [['?sales-entry=setup#sales-settings','settings'],
    ['?sales-entry=workbench&quality=Q-1#sales-redline','redline']]) {
    const page = await shell(t, entry);
    await page.ready(module);
    const frame = page.frame();
    page.hash('#sales-coach?customer=ABC');
    const first = page.sent.at(-1);
    assert.equal(first.module, 'coach');
    assert.equal(first.params.customerId, 'ABC');
    page.hash('#sales-reports?date=2026-12-24');
    const second = page.sent.at(-1);
    assert.equal(second.module, 'reports');
    assert.equal(second.params.date, '2026-12-24');
    page.ack(first);
    page.ack(second);
    assert.equal(page.location.href, origin + '/?sales-entry=workbench#sales-reports?date=2026-12-24');
    assert.equal(page.frame(), frame);
  }
});

test('3B 从跟进总表点团队日报，确认导航后刷新仍在团队日报', async t => {
  const page = await shell(t, '?sales-entry=workbench#sales-feishu-master');
  await page.ready('reports');
  assert.match(page.frame().src, /#sales-feishu-master$/);
  page.menu('reports');
  assert.equal(page.location.hash, '#sales-feishu-master');
  page.ack();
  const reload = await shell(t, page.location.href);
  assert.match(reload.frame().src, /#sales-reports$/);
});

test('3B 内页重载后按最新授权恢复外层目标，销售视角不能复用管理目录', async t => {
  for (const [entry, original, target] of [
    ['?sales-entry=setup#sales-settings', 'settings', 'coach'],
    ['?sales-entry=workbench&quality=Q-1#sales-redline', 'redline', 'reports'],
  ]) {
    const page = await shell(t, entry);
    await page.ready(original);
    page.menu(target);
    page.ack();
    await page.ready(original);
    const correction = page.sent.at(-1);
    assert.equal(correction.type, 'SALES_NAVIGATE');
    assert.equal(correction.module, target);
    assert.deepEqual(Object.keys(correction).sort(), ['generation','module','params','requestId','type','version']);
    page.ack();
    assert.equal(page.location.hash, '#sales-' + target);
  }
  const restricted = await shell(t, '?sales-entry=workbench#sales-reports', {caps:{}});
  await restricted.ready('customers');
  assert.equal(restricted.sent.some(msg => msg.module === 'reports'), false);
  assert.equal(restricted.node('modules').children.find(b => b.dataset.salesModule === 'reports').hidden, true);
});

test('3B 后台窗口等待握手不超时，恢复前台必须重新核对员工', async t => {
  const page = await shell(t, '?sales-entry=workbench');
  page.visible(false);
  assert.equal([...page.timers.values()].some(timer => timer.ms === 30000), false);
  await page.ready('customers');
  assert.equal(page.node('workspace').hidden, true);
  page.changeAccount();
  page.visible(true);
  await setImmediate();
  assert.equal(page.frame(), null);
  assert.equal(page.node('workspace').hidden, true);
  assert.match(page.node('notice').textContent, /员工已变化/);
});

test('3C 独立销售页收到入口回退后关闭旧内页，留在原网址供用户刷新', async t => {
  const page = await shell(t, '?sales-entry=workbench');
  await page.ready('customers');
  const href = page.location.href;
  const generation = page.sent.find(msg => msg.type === 'SALES_HOST_ACK').generation;
  page.message({ type:'SALES_LOGOUT', generation:generation-1, requestId:'expired-entry-122' });
  assert.ok(page.frame());
  page.message({ type:'SALES_LOGOUT', generation, requestId:'expired-entry-123' });
  assert.equal(page.frame(), null);
  assert.equal(page.node('workspace').hidden, true);
  assert.match(page.node('notice').textContent, /入口已切换/);
  assert.equal(page.node('retry').hidden, false);
  assert.equal(page.location.href, href);
});

test('3B 公司退出广播只触发复验，旧销售窗口清屏，已重新登录的窗口保留原页', async t => {
  const a = await shell(t, '?sales-entry=workbench', {channels:true});
  const b = await shell(t, '?sales-entry=workbench', {channels:true});
  const other = await shell(t, '?sales-entry=workbench', {channels:true});
  await a.ready('customers');
  await b.ready('customers');
  await other.ready('customers');
  const otherFrame = other.frame();
  a.node('logout').click({preventDefault() {}});
  b.expire();
  const login = new BroadcastChannel('dsh-office-session-v1');
  t.after(() => login.close());
  login.postMessage({ type:'OFFICE_LOGOUT', at:Date.now() });
  await setImmediate();
  await setImmediate();
  assert.equal(a.location.pathname, '/office-logout');
  assert.equal(b.location.pathname, '/');
  assert.equal(b.frame(), null);
  assert.equal(b.node('workspace').hidden, true);
  assert.equal(other.frame(), otherFrame);
  assert.equal(other.node('workspace').hidden, false);
});
