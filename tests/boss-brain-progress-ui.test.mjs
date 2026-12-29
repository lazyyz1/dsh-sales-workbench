import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { buildBossBoardClient } from '../scripts/build-boss-board-client.mjs';

const read = file => readFileSync(new URL('../boss-board/' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const api = '/api/boss-board/v1';
const root = api + '/brain';
const recent = { id: 'old', title: '既有历史会话', updatedAt: Date.now(), turnCount: 2 };
const baseMeta = {
  enabled: true, contextId: 'c'.repeat(64), tools: [{}], departments: ['sales'],
  quickPrompts: ['查汇总'], turnProgressEnabled: true,
};
const okReply = (conversationId = 'conv-1', answer = '汇总结论') => ({
  schemaVersion: 1, conversationId, turnId: randomUUID(), requestId: randomUUID(),
  answer, degraded: false, dataAsOf: '2026-12-29T10:00:00Z',
  toolTraces: [], cards: [], drilldowns: [], draftDirectives: [],
});

const h = (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat(Infinity) });
const textOf = node => node && typeof node === 'object' ? node.children.map(textOf).join('')
  : typeof node === 'number' || typeof node === 'string' ? String(node) : '';
function allNodes(node) {
  if (!node || typeof node !== 'object' || node.tag === 'style') return [];
  return [node, ...node.children.flatMap(allNodes)];
}

async function mountApp(t, config = {}) {
  const code = buildBossBoardClient();
  const calls = [], slots = [], effects = [], timers = new Map();
  let nextTimer = 1, index = 0, tree, factory;
  const window = new EventTarget(), document = new EventTarget();
  window[Symbol.for('dsh-boss-board.standalone-view')] = fn => { factory = fn; };
  const react = {
    Component: class {}, Fragment: 'fragment', useMemo: fn => fn(), createElement: h,
    useState(init) {
      const i = index++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(value) { return slots[index++] ??= { current: value }; },
    useEffect(fn, deps) {
      const i = index++;
      if (slots[i] && deps.every((v, n) => slots[i].deps[n] === v)) return;
      effects.push(() => { slots[i]?.dispose?.(); slots[i] = { deps, dispose: fn() }; });
    },
  };
  let sessionExpired = 0;
  async function fetch(path, options = {}) {
    const method = options.method || 'GET';
    calls.push({ path, method, headers: options.headers || {}, body: options.body, signal: options.signal });
    if (path === api + '/board?range=today') return Response.json({ range: 'today', period: { from: '2026-12-29', to: '2026-12-29' }, departments: [{ department: 'sales', label: '销售', status: 'ok' }] });
    if (path === api + '/departments') return Response.json({ departments: [] });
    if (path === root + '/meta') return Response.json(config.meta ?? baseMeta);
    if (path === root + '/conversations') return Response.json({ conversations: [recent] });
    if (path === root + '/conversations/old') return Response.json({ conversation: recent, turns: [
      { id: 'u1', role: 'user', content: '旧问题' },
      { id: 'a1', role: 'assistant', content: '旧回答保留', payload: okReply('old', '旧回答保留') },
    ] });
    if (path === root + '/chat') return config.chat ? config.chat(JSON.parse(options.body), options) : Response.json(okReply());
    if (path.startsWith(root + '/progress/')) {
      const id = decodeURIComponent(path.slice((root + '/progress/').length));
      return config.progress ? config.progress(id, options) : Response.json({ code: 'NOT_FOUND' }, { status: 404 });
    }
    throw new Error('Unexpected fetch: ' + path);
  }
  runInNewContext(code, {
    document, window, fetch, AbortController, AbortSignal, crypto: { randomUUID }, Intl, URL, Blob,
    setTimeout(fn, ms) { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval, clearInterval,
  });
  const { BossBoardApp } = factory(() => react, { standalone: true });
  function draw() {
    index = 0;
    tree = BossBoardApp({ onSessionExpired: () => { sessionExpired++; } });
    const view = allNodes(tree).find(n => n.tag?.name === 'BrainView');
    if (view) view.children = [view.tag(view.props)];
    else slots.splice(index).forEach(slot => slot?.dispose?.());
    effects.splice(0).forEach(fn => fn());
  }
  async function flush() { for (let i = 0; i < 6; i++) { draw(); await setImmediate(); } }
  async function fireTimers() {
    const batch = [...timers.entries()];
    timers.clear();
    for (const [, entry] of batch) entry.fn();
    await flush();
  }
  const find = fn => allNodes(tree).find(fn);
  const button = label => find(n => n.tag === 'button' && (textOf(n) === label || n.props.title === label || n.props['aria-label'] === label));
  async function click(label) {
    const target = button(label);
    assert.ok(target, 'Button not found: ' + label);
    assert.ok(!target.props.disabled, 'Button disabled: ' + label);
    target.props.onClick();
    await flush();
  }
  t.after(() => { slots.splice(0).forEach(slot => slot?.dispose?.()); timers.clear(); });
  await flush();
  return {
    calls, timers, flush, fireTimers, find, button, click,
    visible: () => allNodes(tree).flatMap(n => n.children.filter(v => ['string', 'number'].includes(typeof v))).join(''),
    chat: () => slots.find(item => item?.turns && item?.list),
    sessionExpired: () => sessionExpired,
  };
}

test('F3 · /meta 未开启 turnProgressEnabled 时不展示进度条、不发 progress 请求且保持原 /chat 请求体', async t => {
  const pending = Promise.withResolvers();
  let chatBody;
  const app = await mountApp(t, {
    meta: { ...baseMeta, turnProgressEnabled: false },
    chat: body => { chatBody = body; return pending.promise; },
  });
  await app.click('AI 公司大脑');
  await app.click('查汇总');
  assert.equal(Object.hasOwn(chatBody, 'clientRequestId'), false);
  assert.equal(app.calls.filter(c => c.path.includes('/progress/')).length, 0);
  assert.equal(app.find(n => n.props?.className === 'bb-brain-progress'), undefined);
  pending.resolve(Response.json(okReply()));
  await app.flush();
});

test('F3 · 真实阶段推进、携带 x-boss-brain-context、404 绝不清空正常会话', async t => {
  const pending = Promise.withResolvers();
  let chatBody;
  let pollCount = 0;
  const app = await mountApp(t, {
    chat: body => { chatBody = body; return pending.promise; },
    progress: (id, opts) => {
      assert.equal(opts.headers['x-boss-brain-context'], baseMeta.contextId);
      pollCount++;
      if (pollCount === 1) return Response.json({ code: 'NOT_FOUND', error: '未就绪' }, { status: 404 });
      return Response.json({
        schemaVersion: 1, clientRequestId: id, state: 'running', stage: 'calling_tools', round: 1,
        steps: [
          { stage: 'verifying_scope', label: '核验老板权限与业务日', status: 'done' },
          { stage: 'planning', label: '理解问题与规划查询', status: 'done' },
          { stage: 'calling_tools', label: '核对实时只读工具数据', status: 'active',
            tools: [{ toolId: 'sales.summary.v1', department: 'sales', title: '销售经营汇总', status: 'running' }] },
          { stage: 'synthesizing', label: '汇总脱敏真数卡片', status: 'pending' },
        ],
        updatedAt: Date.now(),
      });
    },
  });
  await app.click('AI 公司大脑');
  await app.click('既有历史会话');
  assert.equal(app.chat().id, 'old');
  assert.equal(app.chat().turns.length, 2);

  await app.click('查汇总');
  assert.match(chatBody.clientRequestId, /^req_[0-9a-f]{24}$/);
  assert.ok(app.find(n => n.props?.className === 'bb-brain-progress'));

  // Poll 1 -> 404 MUST NOT reset or clear the existing conversation!
  await app.fireTimers();
  assert.equal(pollCount, 1);
  assert.equal(app.chat().id, 'old');
  assert.equal(app.chat().turns.length, 2);
  assert.ok(app.find(n => n.props?.className === 'bb-brain-progress'));

  // Poll 2 -> 200 real calling_tools stage renders verified tool chip!
  await app.fireTimers();
  assert.equal(pollCount, 2);
  const vis = app.visible();
  assert.match(vis, /销售 · 销售经营汇总/);
  assert.match(vis, /真实可验证阶段/);

  // Chat finishes -> progress card disappears and turn appends to 'old'
  pending.resolve(Response.json(okReply('old', '新结论')));
  await app.flush();
  assert.equal(app.find(n => n.props?.className === 'bb-brain-progress'), undefined);
  assert.equal(app.chat().turns.length, 4);
  assert.match(app.visible(), /新结论/);
});

test('F3 · 取消本次提问中止 /chat 与轮询，迟到响应被彻底丢弃不覆写会话', async t => {
  const pendingChat = Promise.withResolvers();
  const pendingPoll = Promise.withResolvers();
  let chatSignal, pollSignal;
  const app = await mountApp(t, {
    chat: (_, opts) => { chatSignal = opts.signal; return pendingChat.promise; },
    progress: (_, opts) => { pollSignal = opts.signal; return pendingPoll.promise; },
  });
  await app.click('AI 公司大脑');
  await app.click('既有历史会话');
  await app.click('查汇总');
  await app.fireTimers();
  assert.ok(chatSignal && !chatSignal.aborted);
  assert.ok(pollSignal && !pollSignal.aborted);

  await app.click('取消本次提问');
  assert.equal(chatSignal.aborted, true);
  assert.equal(pollSignal.aborted, true);
  assert.equal(app.find(n => n.props?.className === 'bb-brain-progress'), undefined);
  assert.equal(app.chat().id, 'old');
  assert.equal(app.chat().turns.length, 2);

  // Late responses from aborted turn MUST NOT overwrite conversation!
  pendingPoll.resolve(Response.json({
    schemaVersion: 1, clientRequestId: 'stale', state: 'running', stage: 'synthesizing',
    steps: [{ stage: 'synthesizing', label: '汇总', status: 'active' }],
  }));
  pendingChat.resolve(Response.json(okReply('old', '不该出现的迟到答案')));
  await app.flush();
  assert.equal(app.chat().turns.length, 2);
  assert.doesNotMatch(app.visible(), /不该出现的迟到答案/);
});

test('F3 · 取消后立即发起新提问，旧请求迟到结束绝不解锁或覆盖新提问进度', async t => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  let count = 0;
  const app = await mountApp(t, {
    chat: () => (++count === 1 ? first.promise : second.promise),
  });
  await app.click('AI 公司大脑');
  await app.click('查汇总');
  await app.click('取消本次提问');
  // Immediately start a second question before first promise settles.
  await app.click('查汇总');
  assert.ok(app.find(n => n.props?.className === 'bb-brain-progress'));
  first.reject(new Error('late-abort'));
  await app.flush();
  // Second turn MUST still be active & showing progress!
  assert.ok(app.find(n => n.props?.className === 'bb-brain-progress'));
  assert.equal(app.chat().busy, '发送中');
  second.resolve(Response.json(okReply('conv-2', '第二轮新答案')));
  await app.flush();
  assert.match(app.visible(), /第二轮新答案/);
  assert.equal(app.find(n => n.props?.className === 'bb-brain-progress'), undefined);
});

test('F3 · 进度轮询遇到 401/403 立即停止并触发失权重置', async t => {
  for (const status of [401, 403]) {
    const pendingChat = Promise.withResolvers();
    const app = await mountApp(t, {
      chat: () => pendingChat.promise,
      progress: () => Response.json({ code: status === 401 ? 'LOGIN_REQUIRED' : 'FORBIDDEN_SCOPE' }, { status }),
    });
    await app.click('AI 公司大脑');
    await app.click('查汇总');
    await app.fireTimers();
    assert.equal(app.button('AI 公司大脑'), undefined);
    assert.equal(app.sessionExpired(), status === 401 ? 1 : 0);
    pendingChat.resolve(Response.json(okReply()));
    await app.flush();
  }
});

for (const status of [200, 404, 401, 403]) {
  test('F3 · 问答完成后丢弃在途进度 ' + (status === 200 ? 'running' : status), async t => {
    const chat = Promise.withResolvers();
    const poll = Promise.withResolvers();
    let pollId, signal;
    const app = await mountApp(t, {
      chat: () => chat.promise,
      progress: (id, opts) => { pollId = id; signal = opts.signal; return poll.promise; },
    });
    await app.click('AI 公司大脑');
    await app.click('既有历史会话');
    await app.click('查汇总');
    await app.fireTimers();
    assert.ok(pollId && !signal.aborted);
    chat.resolve(Response.json(okReply('old', '已完成的新结论')));
    await app.flush();
    assert.equal(signal.aborted, true);
    poll.resolve(Response.json(status === 200
      ? { schemaVersion:1, clientRequestId:pollId, state:'running', stage:'planning', steps:[] }
      : { code:({ 401:'LOGIN_REQUIRED', 403:'FORBIDDEN_SCOPE', 404:'NOT_FOUND' })[status] }, { status }));
    await app.flush();
    assert.equal([...app.timers.values()].some(timer => timer.ms === 700), false);
    await app.fireTimers();
    assert.equal(app.calls.filter(call => call.path.includes('/progress/')).length, 1);
    assert.equal(app.find(n => n.props?.className === 'bb-brain-progress'), undefined);
    assert.equal(app.chat().id, 'old');
    assert.equal(app.chat().turns.length, 4);
    assert.match(app.visible(), /已完成的新结论/);
    assert.equal(app.sessionExpired(), 0);
  });
}
