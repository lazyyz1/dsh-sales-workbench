import test from 'node:test';
import assert from 'node:assert/strict';
import { followupActions, followupMutation, followupPageMerge, followupQueuePath, followupReadScope, followupTime } from '../mobile-client/src/followups.js';
import { mobileAudioExtension } from '../mobile-client/src/recording-logic.js';
import { customerFollowups } from '../mobile-client/src/pages/followup-panel.js';
import { followupQueue } from '../mobile-client/src/pages/followup-queue.js';
import { sidebarPage } from '../mobile-client/src/pages/sidebar.js';
import { coachChatCreateTurn, coachChatReduce, coachDraftNeedsPriceCheck, screenshotCoachEligible } from '../mobile-client/src/coach-logic.js';

const now = '2026-12-11T17:00:00.000Z';
const call = { id: 'planA', customerId: 'A', title: '确认时间', customerName: '张老师', day: '2026-12-12', start: '15:30',
  end: null, leadMinutes: 0, version: 7, kind: 'call', origin: 'manual', state: 'open', bucket: 'later' };
const paper = { ...call, id: 'planB', title: '四校区排期表', kind: 'paper' };
const response = { serverNow: now, canEdit: true, restriction: null, items: [call] };
const flush = () => new Promise(resolve => setImmediate(resolve));

test('按计划编号去重，保留同一客户的两件事及中国时间窗口', () => {
  assert.deepEqual(followupPageMerge([call], [paper, { ...call, version: 8 }]), [{ ...call, version: 8 }, paper]);
  assert.equal(followupTime(call, now), '今天 15:30');
  assert.equal(followupTime({ ...call, end: '16:00' }, now), '今天 15:30–16:00');
  const url = new URL(followupQueuePath({ bucket: 'retry', kind: 'paper', q: ' 张老师 ', cursor: 'p&2' }), 'https://test.invalid/');
  assert.equal(url.pathname, '/customers/followups');
  assert.deepEqual(Object.fromEntries(url.searchParams), { bucket: 'retry', kind: 'paper', q: '张老师', cursor: 'p&2' });
});

test('手机军师收到未完成的草稿不提供复制、发送或转计划，允许重试', async t=>{
  for(const event of [{event:'meta',data:'{"customerId":"another"}'},{event:'done',data:'{}'},{event:'meta',data:'null'}]) {
    const state = coachChatReduce(coachChatCreateTurn({ requestJson: { requestId: 'r1' }, customerId: 'A', generation: 1 }), event);
    assert.equal(state.error?.code,'AI_OUTPUT_INVALID');
  }
  const signal=setupDom(t);
  const id='WECOM-'+'f'.repeat(24);
  let view,count=0;
  const reqIds=[];
  sidebarPage({
    signal, customerId:id, currentToken:()=> 'test', show:node=>{view=node;},
    request: async path=>{
      if (path==='/customers/'+id) return {customer:{id,name:'张老师',canEdit:true},version:1};
      if (path.endsWith('/followups')) return {...response,items:[]};
      return {};
    },
    openStream: async (path,{json,onChunk})=>{
      assert.equal(path,'/coach/chat');
      reqIds.push(json.requestId);
      count++;
      onChunk('event: meta\ndata: '+JSON.stringify({customerId:id,conversationId:'conv-f',requestId:json.requestId,generation:json.generation,knowledge:[]})+'\n\n');
      onChunk('event: answer\ndata: {"messageId":"m1","text":"建议先联系","refs":[],"drafts":[{"id":"d","text":"草稿内容"}]}\n\n');
      if (count>1) onChunk('event: done\ndata: {}\n\n');
    },
  });
  await flush();
  const input = view.all().find(node => node.tag === 'textarea' && node.className === 'mc-input');
  input.value = '怎么跟进';
  input.dispatchEvent(new Event('input'));
  view.querySelector('form').dispatchEvent(new Event('submit'));
  await flush();
  assert.match(view.textContent,/回答中断了/);
  for(const label of ['复制','发到聊天','转为内部计划']) assert.equal(view.button(label),undefined);
  view.button('重试').click();
  await flush();
  assert.equal(count,2);
  assert.equal(reqIds[1],reqIds[0],'重试必须沿用原 requestId');
  assert.ok(view.button('复制'));
});

test('手机军师转计划收到回执后返回可查看状态，客户转勿扰后清空旧建议', async t=>{
  const signal=setupDom(t);
  const id='WECOM-'+'f'.repeat(24);
  let view,changed,restricted=false,receipt;
  sidebarPage({
    signal,customerId:id,insideDrawer:true,currentToken:()=> 'local',
    show:node=>{view=node;},contactBlocked:()=>restricted, canPlan:()=>!restricted,
    onProfile:()=>{},onContextReady:fn=>{changed=fn;},
    onNextStep:(text,done)=>{assert.equal(text,'内部核对');receipt=done;},
    request:async path=>path==='/customers/'+id?{customer:{id,name:'客户',canEdit:true},version:1}:{},
    openStream:async (path,{json,onChunk})=>{
      assert.equal(path,'/coach/chat');
      onChunk('event: meta\ndata: '+JSON.stringify({customerId:id,conversationId:'conv-p',requestId:json.requestId,generation:json.generation,knowledge:[]})+'\n\n');
      onChunk('event: answer\ndata: {"messageId":"m1","text":"建议核对后再发","refs":[],"drafts":[{"id":"d1","text":"内部核对"}]}\n\nevent: done\ndata: {}\n\n');
    },
  });
  await flush();
  const input = view.all().find(node => node.tag === 'textarea' && node.className === 'mc-input');
  input.value = '下一步怎么推进';
  input.dispatchEvent(new Event('input'));
  view.querySelector('form').dispatchEvent(new Event('submit'));
  await flush();
  view.button('转为内部计划').click();
  assert.ok(receipt);
  assert.doesNotMatch(view.textContent,/已转为内部计划/);
  receipt({id:'p',title:'内部核对',customerId:id,state:'open'});
  assert.ok(view.button('查看计划'));
  assert.equal(view.button('转为内部计划'),undefined);
  restricted=true;
  changed();
  assert.doesNotMatch(view.textContent,/已转为内部计划|内部核对/);
  assert.match(view.textContent,/已暂停/);
});

test('未接通及未谈完是任务结果，不走首联速记；资料发送和电话结果严格分开', () => {
  for (const outcome of ['miss', 'partial', 'talked']) {
    assert.ok(followupActions(call, response).includes(outcome));
    assert.ok(!followupActions(paper, response).includes(outcome));
    assert.deepEqual(followupMutation(call, outcome, {}, 'key'), {
      id: 'planA', version: 7, action: 'result', result: outcome, requestId: 'key',
    });
  }
  assert.ok(!followupActions(call, response).includes('sent'));
  assert.ok(followupActions(paper, response).includes('sent'));
  assert.ok(followupActions({ ...call, state: 'retry' }, response).includes('retry'));
  assert.deepEqual(followupMutation(paper, 'adjust', { title: '排期' }, 'key'), {
    action: 'accept', requestId: 'key', id: 'planB', version: 7, title: '排期',
  });
});

test('同事只读、原计划、勿扰与纯文字要求覆盖手工新建、候选和执行', () => {
  const review = { ...call, state: 'review' };
  for (const item of [null, call, paper, review]) {
    assert.deepEqual(followupActions(item, response, true), []);
    assert.deepEqual(followupActions(item, { canEdit: false }), []);
  }
  assert.deepEqual(followupActions({ ...call, origin: 'legacy' }, response), []);
  assert.deepEqual(followupActions({ ...call, readOnly: true }, response), []);
  assert.deepEqual(followupActions({ ...review, holdCode: 'change' }, response), ['ignore']);
  for (const restriction of ['stop', 'wait', 'closed']) {
    const blocked = { canEdit: true, restriction };
    assert.deepEqual(followupActions(null, blocked), []);
    assert.deepEqual(followupActions(review, blocked), ['ignore']);
    assert.deepEqual(followupActions({ ...call, state: 'hold' }, blocked), ['cancel']);
  }
  assert.ok(!followupActions(call, { canEdit: true, restriction: 'text' }).includes('talked'));
  assert.ok(followupActions(paper, { canEdit: true, restriction: 'text' }).includes('sent'));
});

test('新请求或切客能使晚到的旧响应失效，旧接口返回 404 安静降级', async () => {
  const scope = new AbortController();
  const waiting = [];
  const reads = followupReadScope(async () => new Promise(resolve => waiting.push(resolve)), scope.signal);
  const first = reads.read('/1'), next = reads.read('/2');
  waiting[1](response);
  waiting[0](response);
  assert.equal(await first, undefined);
  assert.equal(await next, response);
  const missing = followupReadScope(async () => { throw Object.assign(new Error(), { status: 404 }); }, scope.signal);
  assert.equal(await missing.read('/3'), null);
  const old = reads.read('/4');
  scope.abort();
  waiting[2](response);
  assert.equal(await old, undefined);
});

test('录音提交裸后缀，与当前服务端的六个格式一致，不将未知格式冒充 m4a', () => {
  for (const name of ['M4A', 'mp3', 'WAV', 'AMR', 'AAC', 'ogg']) {
    assert.equal(mobileAudioExtension({ name: '通话.1.' + name, size: 1024 }), name.toLowerCase());
  }
  for (const name of ['abc', 'a.flac', 'a.webm', 'a.wma', 'a.mp3.exe']) {
    assert.throws(() => mobileAudioExtension({ name, size: 1000 }), /格式/);
  }
  assert.throws(() => mobileAudioExtension({ name: 'a.wav', size: 0 }), /空/);
  assert.throws(() => mobileAudioExtension({ name: 'a.wav', size: 301 * 1024 * 1024 }), /300 MB/);
});

function setupDom(t) {
  class Node extends EventTarget {
    constructor(tag) {
      super();
      this.tag = tag;
      this.children = [];
      this.classList = new Set();
      this.classList.toggle = (key, on) => on ? this.classList.add(key) : this.classList.delete(key);
      this.dataset = {};
      this.isConnected = true;
      this.attributes = {};
      this.value = '';
      this.text = '';
    }
    append(...nodes) { this.children.push(...nodes); }
    add(node) { this.append(node); }
    replaceChildren(...nodes) { this.text = ''; this.children = nodes; }
    set textContent(text) { this.text = String(text); this.children = []; }
    get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
    get childElementCount() { return this.children.length; }
    setAttribute(name, value) { this.attributes[name] = value; }
    click() { this.dispatchEvent(new Event('click')); }
    matches() { return false; }
    focus() {}
    querySelector(tag) { return this.all().find(node => node.tag === tag); }
    all() { return [this, ...this.children.flatMap(node => node.all())]; }
    button(text) { return this.all().find(node => node.tag === 'button' && node.textContent === text); }
  }
  const controller = new AbortController();
  const notice = new Node('div');
  const globals = {
    document: Object.assign(new EventTarget(), { createElement: tag => new Node(tag), getElementById: () => notice }),
    window: new EventTarget(),
    history: { state: null, replaceState(state) { this.state = state; } },
    Option: class extends Node { constructor(text, value) { super('option'); this.textContent = text; this.value = value; } },
  };
  for (const [key, value] of Object.entries(globals)) {
    const previous = globalThis[key];
    globalThis[key] = value;
    t.after(() => { if (previous === undefined) delete globalThis[key]; else globalThis[key] = previous; });
  }
  t.after(() => controller.abort());
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  return controller.signal;
}

test('手机队列按服务端总件数和去重人数显示，可加载另一个任务并跳到对应计划', async t => {
  const signal = setupDom(t);
  const counts = { active: 2, people: 1, late: 0, soon: 0, later: 2, free: 0, review: 0, retry: 0, future: 0, hold: 0, done: 0 };
  const request = async path => ({ serverNow: now, counts, items: path.includes('cursor=second') ? [paper] : [call],
    nextCursor: path.includes('cursor=second') ? null : 'second' });
  const root = followupQueue({ request, signal, pulseSlot: {} });
  await flush();
  assert.match(root.textContent, /待办 2 件 · 1 人/);
  root.querySelector('button').click();
  root.button('加载更多').click();
  await flush();
  assert.deepEqual(root.all().filter(row => row.tag === 'a').map(row => row.href), ['/sales/m/c/A?plan=planA', '/sales/m/c/A?plan=planB']);
});

test('客户计划选择正确任务，重复点击不重复提交，前台恢复重新校验只读', async t => {
  const signal = setupDom(t);
  let canEdit = true;
  const posts = [];
  const request = async (path, { json }) => {
    assert.equal(path, '/customers/A/followups');
    if (json) posts.push(json);
    return { ...response, canEdit, items: [call, paper, { ...call, customerId: 'other', title: '其他客户' }] };
  };
  const panel = customerFollowups({ id: 'A', request, signal, focusId: 'planB' });
  const root = panel.mount({ version: 1, customer: { id: 'A' } });
  await flush();
  assert.doesNotMatch(root.textContent, /其他客户|未接通/);
  const send = root.button('确认已发');
  send.click();
  send.click();
  await flush();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].id, paper.id);
  assert.equal(posts[0].result, 'sent');
  assert.equal(posts[0].version, 7);
  canEdit = false;
  window.dispatchEvent(new Event('focus'));
  t.mock.timers.tick(250);
  await flush();
  assert.match(root.textContent, /只读/);
  assert.equal(root.button('确认已发'), undefined);
});

test('候选任务改后采纳，编辑期间画像重绘和定时刷新不清空输入', async t => {
  const signal = setupDom(t);
  const writes = [];
  const review = { ...call, state: 'review', bucket: 'review', origin: 'evidence' };
  const panel = customerFollowups({ id: 'A', signal, request: async (path, { json }) => {
    if (json) writes.push(json);
    return { ...response, items: [review] };
  } });
  const detail = { version: 1, customer: { id: 'A' } };
  const root = panel.mount(detail);
  await flush();
  root.button('改后采纳').click();
  root.querySelector('input').value = '改到下午回电';
  panel.mount(detail);
  t.mock.timers.tick(60000);
  root.querySelector('form').dispatchEvent(new Event('submit'));
  await flush();
  assert.equal(writes[0].action, 'accept');
  assert.equal(writes[0].title, '改到下午回电');
  assert.equal(writes[0].leadMinutes, 0);
  assert.equal(writes[0].start, '15:30');
});

test('企微贴图成功解锁后才启动一次军师，复制草稿不触发已发排期，录音不承诺计入日报', async t => {
  const signal = setupDom(t);
  const id = 'WECOM-' + 'a'.repeat(24);
  const posts = [], streams = [];
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => {} } });
  t.after(() => { if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard); else delete navigator.clipboard; });
  const priorAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  Object.defineProperty(navigator, 'userAgent', { value: 'wxwork', configurable: true });
  t.after(() => { if (priorAgent) Object.defineProperty(navigator, 'userAgent', priorAgent); else delete navigator.userAgent; });
  const priorLocation = globalThis.location;
  const url = new URL('https://mobile.invalid/sales/m/sidebar');
  globalThis.location = url;
  t.after(() => { if (priorLocation === undefined) delete globalThis.location; else globalThis.location = priorLocation; });
  window.ww = {
    register() {}, getContext: async () => ({ entry: 'single_chat_tools' }),
    getCurExternalContact: async () => ({ userId: 'current' }),
  };
  let view;
  sidebarPage({
    signal, url, currentToken: () => 'mobile', show: node => { view = node; },
    request: async (path, options) => {
      if (options?.method === 'POST') posts.push(path);
      if (path.startsWith('/wecom/')) return { corpId: 'corp', agentId: 'agent' };
      if (path.startsWith('/customers/by-external?')) return { customer: { id, name: '张老师', canEdit: true }, version: 2 };
      if (path.split('?')[0].endsWith('/screenshots')) return { customerVersion: 3, insertedCount: 1, batchId: 'batch-a', coachEligible: true };
      if (path.endsWith('/followups')) return { ...response, items: [] };
      return {};
    },
    openStream: async (path, { json, onChunk }) => {
      streams.push({ path, json });
      onChunk('event: meta\ndata: ' + JSON.stringify({ customerId: id, conversationId: 'conv-shot', requestId: json.requestId, generation: json.generation, knowledge: [] }) + '\n\n');
      onChunk('event: answer\ndata: {"messageId":"m1","text":"建议先确认时间","refs":[],"drafts":[{"id":"D1","text":"好"},{"id":"D2","text":"报价 3980 元","priceVerification":{"priceUnverified":true,"citations":[]}},{"id":"D3","text":"［待核价］"}]}\n\nevent: done\ndata: {}\n\n');
    },
  });
  await flush();
  const pickers = view.all().filter(node => node.type === 'file');
  const image = pickers.find(node => node.accept.includes('image'));
  image.files = [new File(['a'], '截图.png', { type: 'image/png' })];
  image.dispatchEvent(new Event('change'));
  await flush();
  assert.equal(streams.length, 1);
  assert.equal(streams[0].path, '/coach/chat');
  assert.equal(streams[0].json.customerId, id);
  assert.deepEqual(streams[0].json.batchIds, ['batch-a']);
  // 第 1 条草稿可复制，复制不触发已发排期
  assert.ok(view.button('复制'));
  view.button('复制').click();
  await flush();
  assert.doesNotMatch(view.textContent, /顺手排下次跟进|未接通|计入/);
  // 切到第 2 条（未核价）和第 3 条（［待核价］），均禁止复制/发送/转计划
  view.button('换一条').click();
  assert.match(view.textContent, /待核价/);
  assert.equal(view.button('复制'), undefined);
  assert.equal(view.button('发到聊天'), undefined);
  view.button('换一条').click();
  assert.match(view.textContent, /待核价/);
  assert.equal(view.button('复制'), undefined);
  assert.equal(view.button('发到聊天'), undefined);
  const audio = pickers.find(node => node.accept.includes('.m4a'));
  audio.files = [new File(['a'], '昨天.M4A')];
  audio.dispatchEvent(new Event('change'));
  await flush();
  assert.equal(posts.length, 2);
  assert.match(posts[1], /recordings\?extension=m4a/);
  assert.doesNotMatch(view.textContent, /计入/);
  assert.equal(streams.length, 1);
});

test('改期出现版本冲突时不丢输入，不允许保存旧版本；返回后读取最新计划', async t => {
  const signal = setupDom(t);
  let writes = 0, current = call;
  const panel = customerFollowups({ id: 'A', signal, request: async (path, { json }) => {
    if (json) {
      writes++;
      current = { ...call, title: '已由另一端修改', version: 8 };
      throw Object.assign(new Error('版本冲突'), { status: 409 });
    }
    return { ...response, items: [current] };
  } });
  const root = panel.mount({ version: 1, customer: { id: 'A' } });
  await flush();
  root.button('改期或编辑').click();
  root.querySelector('input').value = '保留我的草稿';
  root.querySelector('form').dispatchEvent(new Event('submit'));
  await flush();
  assert.equal(root.querySelector('input').value, '保留我的草稿');
  assert.match(root.textContent, /已保留输入/);
  root.querySelector('form').dispatchEvent(new Event('submit'));
  await flush();
  assert.equal(writes, 1);
  root.button('返回').click();
  await flush();
  assert.match(root.textContent, /已由另一端修改/);
});

test('手工新建任务遇到网络超时，原内容重试复用同一请求 ID，不填具体时间也不会误设提醒', async t => {
  const signal = setupDom(t);
  const attempts = [];
  const panel = customerFollowups({ id: 'A', signal, request: async (path, { json }) => {
    if (json) {
      attempts.push(json);
      if (attempts.length === 1) throw Object.assign(new Error('请求超时'), { code: 'REQUEST_TIMEOUT' });
    }
    return response;
  } });
  const root = panel.mount({ version: 1, customer: { id: 'A' } });
  await flush();
  root.button('＋ 新建').click();
  root.querySelector('input').value = '给张老师回电';
  for (let i = 0; i < 2; i++) {
    root.querySelector('form').dispatchEvent(new Event('submit'));
    await flush();
  }
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.ok(attempts[0].requestId);
  assert.equal(attempts[0].action, 'create');
  assert.equal(attempts[0].day, '2026-12-13');
  assert.equal(attempts[0].leadMinutes, null);
});

test('服务端未接入时隐藏计划入口，保留原有列表', async t => {
  const signal = setupDom(t);
  const request = async () => { throw Object.assign(new Error('未接入'), { status: 404 }); };
  const pulseSlot = {};
  const queue = followupQueue({ request, signal, pulseSlot });
  const single = customerFollowups({ id: 'A', request, signal }).mount({ version: 1, customer: { id: 'A' } });
  await flush();
  assert.equal(queue.hidden, true);
  assert.equal(pulseSlot.hidden, false);
  assert.equal(single.hidden, true);
});

test('到点提醒跨越当前分页，按服务端下一节点刷新，后台暂停', async t => {
  const signal = setupDom(t);
  let reads = 0;
  const request = async () => ({
    ...response, nextChangeAt: new Date(Date.parse(now) + 2000).toISOString(),
    counts: { active: 2, people: 1, soon: 2, late: 0, done: 0 },
    due: ++reads === 1 ? { count: 0, first: null } : { count: 2, first: paper },
  });
  const root = followupQueue({ request, signal, pulseSlot: {} });
  await flush();
  assert.doesNotMatch(root.textContent, /到点提醒/);
  t.mock.timers.tick(2300);
  await flush();
  assert.match(root.textContent, /到点提醒 2张老师 · 四校区排期表/);
  assert.equal(root.querySelector('a').href, '/sales/m/c/A?plan=planB');
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  t.mock.timers.tick(60000);
  assert.equal(reads, 2);
});

test('截图自动提问必须有明确授权及新增，回读、重复及旧接口均保持手动', () => {
  const ok = { coachEligible: true, insertedCount: 2 };
  assert.equal(screenshotCoachEligible(ok), true);
  for (const receipt of [{ insertedCount: 2 }, { ...ok, replayed: true }, { ...ok, coachEligible: false },
    { ...ok, coachEligible: 'true' }, { ...ok, insertedCount: 0 }, { coachEligible: true }]) {
    assert.equal(screenshotCoachEligible(receipt), false);
  }
});

test('逐条保留核价信息，缺依据的金额或占位符均阻止快捷操作，普通建议仍可用', () => {
  const approved = { priceUnverified: false, citations: [{ ref: 'K1', title: '核准价格表' }] };
  const unverified = { priceUnverified: true, citations: [] };
  const items = [
    { id: 'a', text: '明天 15:30 联系您' },
    { id: 'b', text: '总价 3,980 元', priceVerification: approved },
    { id: 'c', text: '请查收', priceVerification: unverified },
    { id: 'd', text: '［待核价］', priceVerification: approved },
    { id: 'e', text: '费用 [待 核 价]' },
    { id: 'f', text: '报价 3980' },
    { id: 'g', text: '￥3980.00', priceVerification: { priceUnverified: false, citations: [] } },
    { id: 'h', text: '单价399元', priceVerification: { priceUnverified: false, citations: [{}] } },
  ];
  const state = coachChatReduce(
    coachChatCreateTurn({ requestJson: { requestId: 'r-price' }, customerId: 'A', generation: 1 }),
    { event: 'answer', data: JSON.stringify({ messageId: 'm-p', text: '报价说明', refs: [], drafts: items.slice(0, 3) }) }
  );
  assert.deepEqual(state.drafts[1].priceVerification, approved);
  assert.deepEqual(state.drafts[2].priceVerification, unverified);
  assert.deepEqual(items.map(coachDraftNeedsPriceCheck), [false, false, true, true, true, true, true, true]);
});

test('模拟企微可发消息场景，未核价草稿不挂发送和复制按钮，正常话术保留两种入口', async t => {
  const signal = setupDom(t);
  const id = 'WECOM-' + 'b'.repeat(24);
  const priorAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  Object.defineProperty(navigator, 'userAgent', { value: 'wxwork', configurable: true });
  t.after(() => { if (priorAgent) Object.defineProperty(navigator, 'userAgent', priorAgent); else delete navigator.userAgent; });
  const priorLocation = globalThis.location;
  const url = new URL('https://mobile.invalid/sales/m/sidebar');
  globalThis.location = url;
  t.after(() => { if (priorLocation === undefined) delete globalThis.location; else globalThis.location = priorLocation; });
  window.ww = {
    register() {}, getContext: async () => ({ entry: 'single_chat_tools' }),
    getCurExternalContact: async () => ({ userId: 'current' }),
  };
  let view;
  sidebarPage({
    signal, url, currentToken: () => 'mobile', show: node => { view = node; },
    request: async path => {
      if (path.startsWith('/wecom/')) return { corpId: 'corp', agentId: 'agent' };
      if (path.startsWith('/customers/by-external?')) return { customer: { id, name: '张老师', canEdit: true }, version: 1 };
      if (path.endsWith('/followups')) return { ...response, items: [] };
      return {};
    },
    openStream: async (path, { json, onChunk }) => {
      assert.equal(path, '/coach/chat');
      const items = [
        { id: 1, text: '课程具体费用［待核价］' },
        { id: 2, text: '需要核对', priceVerification: { priceUnverified: true, citations: [] } },
        { id: 3, text: '明天回电' },
      ];
      onChunk('event: meta\ndata: ' + JSON.stringify({ customerId: id, conversationId: 'conv-w', requestId: json.requestId, generation: json.generation, knowledge: [] }) + '\n\n');
      onChunk('event: answer\ndata: ' + JSON.stringify({ messageId: 'm-w', text: '建议确认回电时间', refs: [], drafts: items }) + '\n\nevent: done\ndata: {}\n\n');
    },
  });
  await flush();
  const input = view.all().find(node => node.tag === 'textarea' && node.className === 'mc-input');
  input.value = '帮我写回复';
  input.dispatchEvent(new Event('input'));
  view.querySelector('form').dispatchEvent(new Event('submit'));
  await flush();
  const draftCard = () => view.all().find(node => node.className === 'mc-draft');
  assert.match(draftCard().textContent, /待核价/);
  assert.equal(draftCard().button('复制'), undefined);
  assert.equal(draftCard().button('发到聊天'), undefined);
  draftCard().button('换一条').click();
  assert.match(draftCard().textContent, /待核价/);
  assert.equal(draftCard().button('复制'), undefined);
  assert.equal(draftCard().button('发到聊天'), undefined);
  draftCard().button('换一条').click();
  assert.match(draftCard().textContent, /明天回电/);
  assert.ok(draftCard().button('复制'));
  assert.ok(draftCard().button('发到聊天'));
});

test('改约后只展示持久化计划一次，去掉待确认和超时提醒，撤权后不再显示编辑操作', async t => {
  const signal = setupDom(t);
  const task = { ...call, title: '回电', origin: 'evidence', reason: '客户原话，待确认', state: 'review', bucket: 'review' };
  let denied = false;
  const panel = customerFollowups({ signal, id: 'A', request: async (path, { json }) => {
    if (denied) throw Object.assign(new Error('撤权'), { status: 403 });
    const accepted = { ...task, state: 'open', bucket: 'late', version: 8, remindAt: '2026-12-11T12:00:00Z' };
    return { ...response, items: json ? [accepted, accepted] : [task] };
  } });
  const root = panel.mount({ version: 1, customer: { id: 'A' } });
  await flush();
  assert.match(root.textContent, /待确认/);
  root.button('采纳').click();
  await flush();
  assert.doesNotMatch(root.textContent, /回电 · 回电|待确认|已到提醒时间|另有 1 项/);
  assert.equal(root.all().filter(node => node.className === 'fu-task').length, 1);
  assert.ok(root.button('改期或编辑'));
  denied = true;
  await panel.refresh();
  assert.equal(root.button('改期或编辑'), undefined);
  assert.equal(root.hidden, true);
});

test('手机 · 原话外显，忽略直接提交，改到明天保留原时刻与依据，409 可继续编辑',async t=>{
  const signal=setupDom(t);
  const posts=[];
  const task={...call,origin:'evidence'};
  const review={...task,id:'review',state:'review',bucket:'review',quote:'明天下午三点半请给我电话'};
  let items=[review];
  const panel=customerFollowups({id:'A',signal,request:async (path,{json})=>{
    if(json) {
      posts.push(json);
      if(json.action==='edit') throw Object.assign(new Error('请选择购买事项'),{status:409,code:'PURCHASE_SELECTION_REQUIRED'});
      items=[task];
    }
    return {...response,items};
  }});
  const root=panel.mount({version:1,customer:{id:'A'}});
  await flush();
  assert.match(root.textContent,/明天下午三点半请给我电话/);
  root.button('忽略').click();
  await flush();
  assert.equal(posts[0].action,'ignore');
  root.button('改到明天').click();
  await flush();
  assert.deepEqual(posts[1],{action:'edit',requestId:posts[1].requestId,id:task.id,version:7,
    day:'2026-12-13',title:task.title,kind:'call',start:'15:30',end:null,leadMinutes:0,reason:'销售一键顺延至明日跟进'});
  assert.match(root.textContent,/请选择购买事项/);
  assert.equal(root.all().find(it=>it.type==='date').value,'2026-12-13');
  assert.ok(root.querySelector('form'));
});

test('手机 · 新建快捷日期和当日时效提示按服务器北京时间',async t=>{
  const signal=setupDom(t);
  const panel=customerFollowups({id:'A',signal,request:async()=>({...response,serverNow:'2026-12-12T20:00:00+08:00'})});
  const root=panel.mount({version:1,customer:{id:'A'}});
  await flush();
  root.button('＋ 新建').click();
  const date=root.all().find(it=>it.type==='date');
  assert.equal(date.value,'2026-12-13');
  root.button('今天').click();
  assert.match(root.textContent,/今天未定时/);
  const clock=root.all().find(it=>it.type==='time');
  clock.value='15:00';
  clock.dispatchEvent(new Event('input'));
  assert.match(root.textContent,/已过/);
  root.button('切到明天').click();
  assert.equal(date.value,'2026-12-13');
});
