import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { summaryBoard } from '../boss-board/summary.mjs';

const file = path => readFileSync(new URL('../boss-board/' + path, import.meta.url), 'utf8');
const script = file('web-src/summary.js');
const asOf = '2026-12-24T06:40:00.000Z';
const snapshot = (range = 'today') => summaryBoard({
  range, asOf, period: { from: '2026-12-24', to: '2026-12-24' },
}, [{
  department: 'sales', status: 'ok', acquisitions: { actual: 32, daily: 18, unclaimed: 3 },
  metrics: [
    { metricId: 'v2_new_customers', value: 18 }, { metricId: 'sales.funnel.sales', value: 0 },
    { metricId: 'v2_single_delete_rate', value: 0.125 }, { metricId: 'sales.newLeads', value: 40, missing: true },
    { metricId: 'v2_sa_pipeline', value: null },
  ],
}, {
  department: 'hr', status: 'ok', metrics: [{ metricId: 'hr.range.attendance_rate', value: 93.5 }],
}]);

class Element {
  constructor() { this.children = []; this.events = {}; this.dataset = {}; this.text = ''; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.text = ''; this.children = nodes; }
  get textContent() { return [this.text, ...this.children.map(n => n.textContent)].join(''); }
  set textContent(text) { this.children = []; this.text = text; }
  setAttribute(key, value) { this[key] = value; }
  addEventListener(key, fn) { this.events[key] = fn; }
}

const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(replies, search = '', BroadcastChannel) {
  const el = new Element(), win = new Element();
  const buttons = ['today', 'week', 'month'].map(range => Object.assign(new Element(), { dataset: { range } }));
  const ids = Object.fromEntries(['board', 'logout', 'status', 'period', 'refresh'].map(k => [k, new Element()]));
  const requests = [], scheduled = new Set();
  el.querySelectorAll = () => buttons;
  el.getElementById = id => ids[id];
  el.createElement = () => new Element();
  const fetch = (url, options) => {
    requests.push({ url, options });
    const reply = replies.shift();
    if (typeof reply === 'function') return reply();
    return Promise.resolve({ ok: typeof reply === 'object', status: typeof reply === 'number' ? reply : 200, json: () => reply });
  };
  runInNewContext(script, {
    document: el, window: win, location: { search }, history: { replaceState() {} },
    URLSearchParams, fetch, AbortController, BroadcastChannel,
    setTimeout(fn, ms) { const job = { fn, ms }; scheduled.add(job); return job; },
    clearTimeout(job) { scheduled.delete(job); },
  });
  return { ...ids, requests, scheduled, buttons, doc: el, win };
}

test('2C summary page has its own allowlisted assets and requests only the aggregate endpoint', async () => {
  const html = file('web-summary.html');
  assert.deepEqual([...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]), [
    '/favicon.svg', '/boss-board-static/summary.css', '/boss-board-static/summary.js', '/office-logout', '/boss-board',
  ]);
  assert.doesNotMatch(script, /localStorage|sessionStorage|innerHTML|\/sales\/|POST|Harness|\.members\b|\.focus\[/);
  const data = snapshot('week');
  data.departments.push({ department: 'unknown', status: 'ok', label: '私密数据' });
  data.departments[0].metrics.push({ metricId: 'other', label: '私密数据', value: 3399 });
  data.departments[0].members = [{ name: '私密数据' }];
  data.departments[0].metrics[0].label = '私密数据';
  const page = fixture([data], '?range=week');
  await flush();
  assert.equal(page.requests.length, 1);
  const { url, options } = page.requests[0];
  assert.equal(url, '/api/boss-board/v1/summary?range=week');
  assert.equal(options.method, 'GET');
  assert.equal(options.cache, 'no-store');
  assert.equal(options.redirect, 'error');
  assert.match(page.board.textContent, /新增客户18位/);
  assert.match(page.board.textContent, /成交0项/);
  assert.match(page.board.textContent, /跟进中 S\/A 客户—/);
  assert.match(page.board.textContent, /40条数据不全/);
  assert.match(page.board.textContent, /单删率12.5%/);
  assert.match(page.board.textContent, /期间出勤率93.5%/);
  assert.match(page.board.textContent, /新增待分配 3 位/);
  assert.doesNotMatch(page.board.textContent, /私密数据|3399/);
});

test('2C summary clears visible totals on refresh failure or revocation, and offers login only on 401', async () => {
  for (const [error, hint] of [[401, '重新登录'], [403, '没有看板权限'], [503, '暂时无法读取']]) {
    const page = fixture([snapshot(), error]);
    await flush();
    const poll = [...page.scheduled].find(job => job.ms === 30000);
    await poll.fn();
    assert.ok(page.board.textContent.includes(hint));
    assert.doesNotMatch(page.board.textContent, /新增客户|出勤率/);
    assert.equal(page.period.textContent, '');
    assert.equal(page.status.textContent, '');
    const links = page.board.children[0].children.filter(n => n.href);
    assert.deepEqual(links.map(n => n.href), error === 401 ? ['/office-login?next=%2Fboss-board'] : []);
  }
});

test('3C 看板撤回独立入口时清空数字，允许按原周期重新打开，不自动改用旧数据', async () => {
  const page = fixture([snapshot('week'), 404], '?range=week');
  await flush();
  assert.match(page.board.textContent, /新增客户18/);
  page.refresh.events.click();
  await flush();
  assert.doesNotMatch(page.board.textContent, /新增客户18/);
  assert.equal(page.requests.length, 2);
  assert.ok(page.board.children[0].children.some(n => n.href === '/boss-board?range=week'));
});

test('兄弟窗口退登后看板立刻隐藏数据，复验期间不得被旧响应重新填充', async () => {
  let channel, finish;
  const page = fixture([snapshot(), () => new Promise(resolve => { finish = resolve; }), 401], '', class {
    constructor(name) { assert.equal(name, 'dsh-office-session-v1'); channel = this; }
    close() { this.closed = true; }
  });
  await flush();
  assert.match(page.board.textContent, /新增客户18/);
  channel.onmessage({data:{ type:'OTHER' }});
  assert.equal(page.requests.length, 1);
  [...page.scheduled].find(job => job.ms === 30000).fn();
  channel.onmessage({data:{ type:'OFFICE_LOGOUT', at:Date.now() }});
  assert.doesNotMatch(page.board.textContent, /新增客户18/);
  assert.equal(page.requests[1].options.signal.aborted, true);
  finish({ok:true, json:() => snapshot()});
  await flush();
  assert.match(page.board.textContent, /重新登录/);
  assert.doesNotMatch(page.board.textContent, /新增客户18/);
  page.win.events.pagehide();
  assert.equal(channel.closed, true);
});

test('2C summary ignores stale reads, hides on tab exit and rechecks before showing again', async () => {
  let resolve;
  const page = fixture([() => new Promise(done => { resolve = done; }), snapshot('month'), 403], '?range=unknown');
  assert.equal(page.requests[0].url, '/api/boss-board/v1/summary?range=today');
  page.buttons[2].events.click();
  assert.equal(page.requests[0].options.signal.aborted, true);
  await flush();
  resolve({ ok: false, status: 401 });
  await flush();
  assert.match(page.board.textContent, /新增客户18/);
  page.doc.hidden = true;
  page.doc.events.visibilitychange();
  assert.equal(page.board.textContent, '');
  page.doc.hidden = false;
  page.doc.events.visibilitychange();
  await flush();
  assert.match(page.board.textContent, /没有看板权限/);
  page.win.events.pagehide();
  assert.equal(page.board.textContent, '');
});

test('2C summary rejects ordinary board responses, incorrect periods and withheld departments', async () => {
  for (const overrides of [{ boardSummaryOnly: false }, { period: { from: '2026-02-30', to: '2026-12-01' } }, { range: 'month' }]) {
    const page = fixture([{ ...snapshot(), ...overrides }]);
    await flush();
    assert.match(page.board.textContent, /暂时无法读取/);
  }
  const data = snapshot();
  data.departments[0].status = 'delayed';
  data.departments[1].status = 'forbidden';
  const page = fixture([data]);
  await flush();
  assert.match(page.board.textContent, /销售汇总暂不可用/);
  assert.doesNotMatch(page.board.textContent, /18位|出勤率/);
});
