import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';
import { MOBILE_ERROR_CODES } from '../sales-inbox/modules/shared/contracts.mjs';
import { applyCoachEvent, coachRequest, coachRetryBody, createCoachState } from '../mobile-client/src/coach-logic.js';
import { errorMessages } from '../mobile-client/src/errors.js';
import { momentsPage } from '../mobile-client/src/pages/moments.js';
import { sidebarPage } from '../mobile-client/src/pages/sidebar.js';
import { pageAlert, pageConfirm, pagePrompt } from '../mobile-client/src/page-dialog.js';
import { parseRoute } from '../mobile-client/src/router.js';
import { riskConfirmation, uploadReceipt } from '../mobile-client/src/screenshot-logic.js';

const customer = 'WECOM-0123456789abcdef01234567';
const plain = value => JSON.parse(JSON.stringify(value));
const settle = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));
const sse = rows => rows.map(([event, data]) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n').join('');
const textOf = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node)
  : Array.isArray(node) ? node.map(textOf).join('') : (node.children || []).map(textOf).join('');
const findAll = (node, match, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (match(node)) out.push(node);
  for (const child of node.children || []) findAll(child, match, out);
  return out;
};
const buttonOf = (tree, label) => findAll(tree, n => n.tag === 'button' && textOf(n) === label)[0];

// 在隔离环境里跑电脑端真实组件，状态和副作用跨重绘保留。
function pc(exportNames, respond) {
  let factory;
  const calls = [];
  const code = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportNames.join(', ') + ' };');
  runInNewContext(code, {
    URL, URLSearchParams, AbortController, AbortSignal, Headers, Response, TextDecoder, FormData, Uint8Array, crypto,
    setTimeout: (fn, ms, ...args) => { const timer = setTimeout(fn, ms, ...args); timer.unref?.(); return timer; }, clearTimeout,
    fetch: async (url, init = {}) => {
      const path = String(url).replace('/sales/m-api', '');
      if (path.includes('pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'a'.repeat(43), expiresAt: Date.now() + 600000 });
      const json = typeof init.body === 'string' ? JSON.parse(init.body) : null;
      calls.push({ path, json, body: init.body });
      return respond(path, json, calls);
    },
    window: { location: new URL('https://office.example/sales/team'), addEventListener() {}, removeEventListener() {},
      [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; } },
  });
  const states = [], refs = [], effects = [];
  let cursor, queue;
  const api = factory(() => ({
    Fragment: 'fragment',
    useState(init) {
      const i = cursor.state++;
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
      return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
    },
    useRef(init) { const i = cursor.ref++; return refs[i] ??= { current: init }; },
    useEffect(fn, deps) {
      const i = cursor.effect++, old = effects[i];
      if (!old || !deps || deps.some((dep, k) => !Object.is(dep, old.deps?.[k]))) queue.push({ i, fn, deps });
    },
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  }), { team: true });
  const draw = (name, props = {}) => {
    cursor = { state: 0, ref: 0, effect: 0 }; queue = [];
    const tree = api[name](props);
    for (const { i, fn, deps } of queue) { effects[i]?.cleanup?.(); effects[i] = { deps, cleanup: fn() }; }
    return tree;
  };
  return { api, calls, draw, dispose() { for (const effect of effects) effect?.cleanup?.(); } };
}

test('通用问答只发问题和编号，保留会话追问，未核价回答不可复制', async t => {
  const answers = [
    { text: '课程共 12 节。', refs: ['K1'], priceVerification: { priceUnverified: false, citations: [] } },
    { text: '费用为［待核价］', refs: [], priceVerification: { priceUnverified: true, citations: [] } },
  ];
  const f = pc(['CoachGeneralPanel', 'DraftCard'], (path, json, calls) => new Response(sse([
    ['meta', { mode: 'general', conversationId: 'conv-1', requestId: json.requestId, knowledge: [], knowledgeStatus: 'matched' }],
    ['delta', { text: '片段' }], ['answer', answers[calls.length - 1]], ['done', {}],
  ]), { headers: { 'content-type': 'text/event-stream' } }));
  t.after(f.dispose);
  const ask = async text => {
    findAll(f.draw('CoachGeneralPanel'), n => n.tag === 'textarea')[0].props.onChange({ target: { value: text } });
    findAll(f.draw('CoachGeneralPanel'), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
    await settle();
    return findAll(f.draw('CoachGeneralPanel'), n => n.tag === f.api.DraftCard);
  };
  const first = await ask('课程有几节？');
  assert.equal(first.length, 1);
  assert.equal(first[0].props.text, '课程共 12 节。', '完整答案不能接在片段后面');
  assert.equal(first[0].props.priceBlocked, false);
  const second = await ask('多少钱？');
  assert.equal(second[1].props.priceBlocked, true);
  assert.deepEqual(f.calls.map(call => call.path), ['/coach/general', '/coach/general']);
  assert.deepEqual(Object.keys(f.calls[0].json).sort(), ['question', 'requestId']);
  assert.deepEqual(Object.keys(f.calls[1].json).sort(), ['conversationId', 'question', 'requestId']);
  assert.equal(f.calls[1].json.conversationId, 'conv-1');
  assert.notEqual(f.calls[0].json.requestId, f.calls[1].json.requestId);
  buttonOf(f.draw('CoachGeneralPanel'), '开启新对话').props.onClick();
  assert.equal(findAll(f.draw('CoachGeneralPanel'), n => n.tag === f.api.DraftCard).length, 0);
});

test('通用问答拒绝客户军师的回包、错配编号和缺少完整答案的结束', () => {
  const { api } = pc(['generalReduce'], () => assert.fail('不应请求'));
  const live = { status: 'streaming', requestId: 'r1', meta: null, text: '', answer: null, error: null };
  const step = (event, data) => api.generalReduce(live, { event, data: JSON.stringify(data) });
  assert.equal(step('meta', { mode: 'customer' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(step('meta', { mode: 'general', requestId: 'r2' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(step('done', {}).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(step('error', { code: 'AI_QUOTA_EXCEEDED' }).status, 'error');
});

test('客户军师每轮换请求编号，沿用服务端会话，附带历史批次，开启新对话后清空', async t => {
  const f = pc(['CoachPanel'], (path, json) => new Response(sse([
    ['meta', { customerId: customer, conversationId: 'conv-c', requestId: json.requestId, knowledge: [] }],
    ['section', { name: 'approach' }], ['delta', { text: '先约时间' }], ['done', {}],
  ])));
  t.after(f.dispose);
  const props = { lead: { id: customer, name: '张校长' }, plan: { data: { mediaRevision: 1 } }, contextBatches: ['old-1'] };
  const draw = () => f.draw('CoachPanel', props);
  findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await settle();
  buttonOf(draw(), '重新生成').props.onClick();
  await settle();
  const [first, second] = f.calls.map(call => call.json);
  assert.deepEqual(first.contextBatchIds, ['old-1']);
  assert.equal(first.conversationId, undefined);
  assert.equal(second.conversationId, 'conv-c');
  assert.notEqual(first.requestId, second.requestId);
  buttonOf(draw(), '开启新对话').props.onClick();
  findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await settle();
  assert.equal(f.calls[2].json.conversationId, undefined);
});

test('勿扰客户只提示限制，不会自动改用通用问答', async t => {
  const f = pc(['CoachModuleHost', 'CoachCustomerSession', 'CoachGeneralPanel'], path => Response.json(path.startsWith('/customers?')
    ? { items: [{ id: customer, name: '张校长' }] }
    : { version: 1, canEdit: true, readOnly: false, access: { actions: { coach: true } },
      customer: { id: customer, name: '张校长', canEdit: true, contactRestricted: true } }));
  t.after(f.dispose);
  const draw = () => f.draw('CoachModuleHost', { selectedId: customer });
  draw(); draw();
  await settle();
  const tree = draw();
  assert.match(textOf(tree), /客户已设勿扰/);
  for (const name of ['CoachCustomerSession', 'CoachGeneralPanel']) assert.equal(findAll(tree, n => n.tag === f.api[name]).length, 0, name);
  assert.ok(f.calls.every(call => !call.path.startsWith('/coach/')));
  buttonOf(tree, '通用知识问答').props.onClick();
  assert.equal(findAll(draw(), n => n.tag === f.api.CoachGeneralPanel).length, 1);
});

const image = name => new File(['图片' + name], name, { type: 'image/png' });
const message = (index, more = {}) => ({ index, imageIndex: 0, direction: 'incoming', content: '第' + index + '句', occurredAt: '2026-12-20T02:00:00.000Z', ...more });
function shots(respond, more = {}) {
  const triggerUploadRef = {}, seen = { reused: [], saved: [], revoked: [] };
  const f = pc(['ScreenshotImport'], respond);
  const props = { lead: { id: customer, name: '张校长' }, compact: true, triggerUploadRef,
    onReuse: ids => seen.reused.push(...plain(ids)), onSaved: row => seen.saved.push(row), onEvidenceRevoked: id => seen.revoked.push(id), ...more };
  const draw = () => f.draw('ScreenshotImport', props);
  draw();
  return { ...f, seen, draw, upload: async files => { await triggerUploadRef.current(files); await settle(); return draw(); } };
}

test('截图全部复用时不再核对，历史批次交给军师，跨客户和工作号风险醒目提示', async t => {
  const f = shots(path => Response.json(path.includes('?async=1') ? { status: 'all_reused', coachReuseEligible: true, coachContextBatchIds: ['b1', 'b1'],
    items: [{ originalIndex: 0, dedupeState: 'confirmed_duplicate', crossCustomerWarning: true, sameBinding: false }] } : { items: [] }));
  t.after(f.dispose);
  const file = image('1.png');
  const view = await f.upload([file]);
  assert.deepEqual(f.seen.reused, ['b1']);
  assert.match(textOf(view), /已复用历史已核对截图（无需重复识别）.*疑似其他客户聊天截图，请核对客户对象.*切换到该工作号/);
  const form = f.calls.find(call => call.path.includes('?async=1')).body;
  assert.deepEqual(JSON.parse(form.get('rawHashes')), [createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex')]);
});

test('低风险批次可一键确认，高风险批次必须展开勾选并提交风险版本和完整消息', async t => {
  const low = shots(path => Response.json(path.endsWith('/confirm') ? { insertedCount: 1, batchId: 'low' }
    : { pendingBatchId: 'low', confirmationSchema: 2, highRisk: false, messages: [message(0)] }));
  t.after(low.dispose);
  buttonOf(await low.upload([image('a.png')]), '确认入档').props.onClick();
  await settle();
  const sent = low.calls.find(call => call.path.endsWith('/confirm')).json;
  assert.equal(sent.messages.length, 1);
  assert.equal(sent.highRiskConfirmed, undefined);
  assert.equal(low.seen.saved.length, 1);

  const high = shots(path => Response.json(path.endsWith('/confirm') ? { insertedCount: 2, batchId: 'high' }
    : { pendingBatchId: 'high', confirmationSchema: 2, highRisk: true, riskVersion: 3, riskReasons: ['聊天对象与当前客户不一致'], messages: [message(0), message(1)] }));
  t.after(high.dispose);
  const view = await high.upload([image('b.png')]);
  assert.equal(buttonOf(view, '确认入档'), undefined);
  assert.match(textOf(view), /聊天对象与当前客户不一致/);
  assert.equal(buttonOf(view, '保存到聊天记录').props.disabled, true);
  findAll(view, n => n.tag === 'input' && n.props.type === 'checkbox').at(-1).props.onChange({ target: { checked: true } });
  buttonOf(high.draw(), '保存到聊天记录').props.onClick();
  await settle();
  const body = high.calls.find(call => call.path.endsWith('/confirm')).json;
  assert.deepEqual([body.highRiskConfirmed, body.riskVersion, body.confirmationSchema, body.messages.length], [true, 3, 2, 2]);
});

test('确认时才判为高风险会自动展开并换用新风险版本，证据撤回则清理本批', async t => {
  let mode = 'risk';
  const f = shots(path => {
    if (path.endsWith('/confirm')) return Response.json({ code: mode === 'risk' ? 'HIGH_RISK_REVIEW_REQUIRED' : 'EVIDENCE_REVOKED' }, { status: 409 });
    if (path.endsWith('/pending')) return Response.json({ items: [{ pendingBatchId: 'p', status: 'pending_confirmation', riskVersion: 8, messages: [message(0)] }] });
    if (path.endsWith('/screenshot-jobs')) return Response.json({ items: [] });
    return Response.json({ pendingBatchId: 'p', confirmationSchema: 2, messages: [message(0)] });
  });
  t.after(f.dispose);
  buttonOf(await f.upload([image('c.png')]), '确认入档').props.onClick();
  await settle();
  const opened = f.draw();
  assert.match(textOf(opened), /核对识别结果/);
  findAll(opened, n => n.tag === 'input' && n.props.type === 'checkbox').at(-1).props.onChange({ target: { checked: true } });
  mode = 'revoked';
  buttonOf(f.draw(), '保存到聊天记录').props.onClick();
  await settle();
  assert.equal(f.calls.filter(call => call.path.endsWith('/confirm'))[1].json.riskVersion, 8);
  assert.deepEqual(f.seen.revoked, ['p']);
  assert.match(textOf(f.draw()), /证据已撤回/);
  assert.equal(buttonOf(f.draw(), '保存到聊天记录'), undefined);
});

test('录音状态提示：发言人待核对时只说作背景', () => {
  const { api } = pc(['coachRecordingNote'], () => assert.fail('不应请求'));
  const rec = more => ({ recordingId: 'r', occurredAt: '2026-12-20T00:00:00Z', state: 'ready', ...more });
  assert.match(api.coachRecordingNote([rec({ speakerReviewPending: true })]).text, /待核对.*背景/);
  assert.match(api.coachRecordingNote([rec({ state: 'failed', occurredAt: '2026-12-01T00:00:00Z' }), rec()]).text, /已转写/);
  assert.equal(api.coachRecordingNote([]), null);
});

test('手机端请求和回执：重试沿用编号，内容变化换新编号，高风险字段按契约提交', () => {
  const build = (requestId, question = '问') => coachRequest({ customerId: 'C', question, requestId, conversationId: 'v', contextBatchIds: ['b'] }).body;
  const first = build('r1');
  assert.deepEqual(first, { customerId: 'C', batchIds: [], question: '问', contextBatchIds: ['b'], conversationId: 'v', requestId: 'r1' });
  assert.equal(coachRetryBody({ body: first, code: 'NETWORK_ERROR' }, build('r2')).requestId, 'r1');
  assert.equal(coachRetryBody({ body: first, code: 'NETWORK_ERROR' }, build('r2', '换个问题')).requestId, 'r2');
  assert.equal(coachRetryBody({ body: first, code: undefined }, build('r2')).requestId, 'r2');
  const state = { ...createCoachState(), expectedRequestId: 'r1' };
  assert.equal(applyCoachEvent(state, { event: 'meta', data: '{"requestId":"other"}' }).error.code, 'AI_OUTPUT_INVALID');
  assert.deepEqual(uploadReceipt({ pendingBatchId: 'a', pendingBatchIds: ['a', 'b'] }).pendingBatchIds, ['a', 'b']);
  assert.deepEqual(uploadReceipt({ status: 'all_reused', coachReuseEligible: false, coachContextBatchIds: ['x'] }).contextBatchIds, []);
  assert.deepEqual(riskConfirmation({ highRisk: true, riskVersion: 2 }), { highRiskConfirmed: true, riskVersion: 2, confirmationSchema: 2 });
  assert.deepEqual(riskConfirmation({ riskVersion: 2 }), {});
});

// 只实现页面用到的节点能力。
function fakeDom(t) {
  class Node extends EventTarget {
    constructor(tag) {
      super();
      Object.assign(this, { tag, children: [], dataset: {}, attributes: {}, value: '', text: '', isConnected: true, classList: new Set() });
      this.classList.toggle = (key, on) => on ? this.classList.add(key) : this.classList.delete(key);
    }
    append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
    add(node) { this.append(node); }
    prepend(...nodes) { this.children.unshift(...nodes); }
    replaceChildren(...nodes) { this.text = ''; this.children = nodes; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); }
    set textContent(text) { this.text = String(text); this.children = []; }
    get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
    get childElementCount() { return this.children.length; }
    setAttribute(name, value) { this.attributes[name] = value; }
    showModal() { this.open = true; }
    close() { if (this.open) { this.open = false; this.dispatchEvent(new Event('close')); } }
    click() { this.onclick?.(); this.dispatchEvent(new Event('click')); }
    focus() {}
    matches() { return false; }
    all() { return [this, ...this.children.flatMap(node => node.all())]; }
    querySelector(tag) { return this.all().find(node => node.tag === tag); }
    button(label) { return this.all().find(node => node.tag === 'button' && node.textContent === label); }
  }
  const body = new Node('body'), notice = new Node('div');
  const fail = () => assert.fail('不得使用浏览器自带弹窗');
  const globals = {
    document: Object.assign(new EventTarget(), { body, createElement: tag => new Node(tag), getElementById: () => notice, querySelector: () => null }),
    window: Object.assign(new EventTarget(), { confirm: fail, alert: fail, prompt: fail }),
    history: { state: null, replaceState(state) { this.state = state; } },
    Option: class extends Node { constructor(text, value) { super('option'); this.textContent = text; this.value = value; } },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else delete globalThis[key]; });
  }
  return { body };
}

test('页内弹层：确认、提示、输入和离开页面时自动取消', async t => {
  const { body } = fakeDom(t);
  const yes = pageConfirm('确定吗？', { okLabel: '继续' });
  body.button('继续').click();
  assert.equal(await yes, true);
  const no = pageConfirm('确定吗？');
  body.button('取消').click();
  assert.equal(await no, false);
  const notice = pageAlert('已入档');
  assert.equal(body.button('取消'), undefined);
  body.button('知道了').click();
  await notice;
  const input = pagePrompt('修改城市', '  ', { maxLength: 60 });
  body.button('确定').click();
  assert.match(body.textContent, /内容不能为空/);
  body.querySelector('input').value = ' 广州 ';
  body.button('确定').click();
  assert.equal(await input, '广州');
  const page = new AbortController();
  const left = pageConfirm('确定吗？', { signal: page.signal });
  page.abort();
  assert.equal(await left, false);
  assert.equal(body.children.length, 0, '关闭后不残留弹层');
});

test('企微侧栏首屏是军师，客户档案按需打开，返回后保留问题', async t => {
  fakeDom(t);
  const agent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'wxwork' });
  t.after(() => { if (agent) Object.defineProperty(navigator, 'userAgent', agent); else delete navigator.userAgent; });
  const url = new URL('https://mobile.invalid/sales/m/sidebar');
  const place = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: url });
  t.after(() => { if (place) Object.defineProperty(globalThis, 'location', place); else delete globalThis.location; });
  window.ww = { register() {}, getContext: async () => ({ entry: 'single_chat_tools' }), getCurExternalContact: async () => ({ userId: 'current' }) };
  const page = new AbortController();
  t.after(() => page.abort());
  const archives = [], streams = [];
  let view;
  sidebarPage({
    signal: page.signal, url, currentToken: () => 'mobile', show: node => { view = node; }, renderWorkbench: options => archives.push(options),
    request: async path => {
      if (path.startsWith('/wecom/')) return { corpId: 'corp', agentId: 'agent' };
      if (path.endsWith('/followups')) return { serverNow: '2026-12-20T00:00:00Z', canEdit: true, restriction: null, items: [] };
      if (path.endsWith('/portrait')) return {};
      return { version: 1, customer: { id: customer, name: '张老师', canEdit: true } };
    },
    openStream: async (path, { json, onChunk }) => {
      streams.push(json);
      onChunk(sse([['meta', { customerId: customer, conversationId: 'conv-m', requestId: json.requestId }],
        ['drafts', { items: [{ id: 1, text: '明天联系您' }] }], ['done', {}]]));
    },
  });
  await settle();
  assert.equal(archives.length, 0, '首屏不得自动换成客户工作台');
  assert.match(view.textContent, /想怎么跟进？/);
  assert.doesNotMatch(view.textContent, /发圈|朋友圈/);
  const question = view.all().find(node => node.tag === 'textarea');
  question.value = '怎么约时间';
  question.dispatchEvent(new Event('input'));
  view.button('客户档案').click();
  assert.equal(archives.length, 1);
  assert.equal(archives[0].id, customer);
  archives[0].back();
  await settle();
  assert.equal(archives[0].signal.aborted, true);
  assert.equal(view.all().find(node => node.tag === 'textarea').value, '怎么约时间');
  for (let i = 0; i < 2; i++) {
    view.querySelector('form').dispatchEvent(new Event('submit'));
    await settle();
  }
  assert.equal(streams[0].conversationId, undefined);
  assert.equal(streams[1].conversationId, 'conv-m');
  assert.ok(streams[0].requestId && streams[0].requestId !== streams[1].requestId);
  assert.ok(view.button('开启新对话'));
});

test('朋友圈旧地址显示下线说明，有返回按钮，不请求接口', t => {
  fakeDom(t);
  let view, returned = 0;
  assert.equal(parseRoute('/sales/m/moments'), 'moments');
  momentsPage({ show: node => { view = node; }, back: () => { returned += 1; } });
  assert.match(view.textContent, /朋友圈功能已下线.*客户列表或 AI 军师/);
  view.button('返回').click();
  assert.equal(returned, 1);
});

test('手机端源码没有浏览器自带弹窗，两端没有朋友圈入口和制图模块', () => {
  const src = new URL('../mobile-client/src/', import.meta.url);
  for (const name of readdirSync(src, { recursive: true })) {
    if (!name.endsWith('.js')) continue;
    const code = readFileSync(new URL(name.replaceAll('\\', '/'), src), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\b(?:window|globalThis)\.(?:confirm|alert|prompt)\b|(?<![.\w])(?:confirm|alert|prompt)\(/, name);
    assert.doesNotMatch(code, /moment-card|homePath \+ 'moments'\)/, name);
  }
  assert.equal(existsSync(new URL('moment-card.js', src)), false);
  const client = buildClient();
  assert.doesNotMatch(client, /window\.(?:confirm|alert|prompt)\(|openMomentCard|MomentsPanel|'朋友圈'/);
  assert.match(client, /function pageConfirm\(/);
});

test('两端错误文案覆盖契约里的全部错误码', () => {
  const { api } = pc(['v2Messages'], () => assert.fail('不应请求'));
  for (const code of Object.values(MOBILE_ERROR_CODES)) {
    assert.match(errorMessages[code] || '', /[一-鿿]/, '手机端缺少 ' + code);
    assert.match(api.v2Messages[code] || '', /[一-鿿]/, '电脑端缺少 ' + code);
  }
});
