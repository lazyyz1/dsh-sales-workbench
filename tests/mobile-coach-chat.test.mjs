import assert from 'node:assert/strict';
import test from 'node:test';
import { coachRenderMarkdownDom, createCoachChat } from '../mobile-client/src/pages/coach-chat.js';
import { coachStandalonePage } from '../mobile-client/src/pages/coach-page.js';
import { customersPage } from '../mobile-client/src/pages/customers.js';
import { sidebarPage } from '../mobile-client/src/pages/sidebar.js';

const customerA = 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa';
const customerB = 'WECOM-bbbbbbbbbbbbbbbbbbbbbbbb';
const sse = rows => rows.map(([event, data]) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n').join('');
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));

function setupRichDom(t, { innerHeight = 800, visualViewport = null } = {}) {
  class FakeNode extends EventTarget {
    constructor(tag) {
      super();
      this.tag = tag;
      this.children = [];
      this.dataset = {};
      this.attributes = {};
      this.value = '';
      this.text = '';
      this.className = '';
      this.isConnected = true;
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.open = false;
      this.scrollTop = 0;
      this.scrollHeight = 400;
      this.clientHeight = 400;
      const styles = new Map();
      this.style = {
        setProperty: (k, v) => styles.set(k, v),
        getPropertyValue: k => styles.get(k) || '',
        removeProperty: k => styles.delete(k),
      };
      const names = () => this.className.split(/\s+/).filter(Boolean);
      this.classList = {
        add: (...list) => { this.className = [...new Set([...names(), ...list])].join(' '); },
        remove: (...list) => { this.className = names().filter(n => !list.includes(n)).join(' '); },
        contains: name => names().includes(name),
        toggle: (name, on) => {
          const active = on === undefined ? !names().includes(name) : Boolean(on);
          if (active) this.classList.add(name); else this.classList.remove(name);
          return active;
        },
      };
    }
    append(...nodes) {
      for (const node of nodes) {
        if (!node) continue;
        node.parent = this;
        this.children.push(node);
      }
    }
    add(node) { this.append(node); }
    prepend(...nodes) {
      for (const node of [...nodes].reverse()) {
        if (!node) continue;
        node.parent = this;
        this.children.unshift(node);
      }
    }
    replaceChildren(...nodes) {
      this.text = '';
      this.children = [];
      this.append(...nodes);
    }
    replaceWith(next) {
      if (!this.parent) return;
      const idx = this.parent.children.indexOf(this);
      if (idx >= 0) {
        next.parent = this.parent;
        this.parent.children[idx] = next;
      }
    }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this);
      this.parent = null;
    }
    contains(target) {
      if (target === this) return true;
      return this.children.some(child => child.contains?.(target));
    }
    set textContent(text) { this.text = String(text); this.children = []; }
    get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
    get childElementCount() { return this.children.length; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    showModal() { this.open = true; }
    close() { if (this.open) { this.open = false; this.dispatchEvent(new Event('close')); } }
    click() { if (!this.disabled) { this.onclick?.(); this.dispatchEvent(new Event('click')); } }
    focus() {}
    matches() { return false; }
    all() { return [this, ...this.children.flatMap(node => node.all())]; }
    querySelector(sel) {
      if (sel.startsWith('.')) return this.all().find(node => node.classList.contains(sel.slice(1)));
      return this.all().find(node => node.tag === sel);
    }
    querySelectorAll(sel) {
      if (sel.startsWith('.')) return this.all().filter(node => node.classList.contains(sel.slice(1)));
      return this.all().filter(node => node.tag === sel);
    }
    byClass(name) { return this.all().filter(node => node.classList.contains(name)); }
    button(label) { return this.all().find(node => node.tag === 'button' && node.textContent === label); }
    byAria(label) { return this.all().find(node => node.attributes['aria-label'] === label); }
  }

  const body = new FakeNode('body');
  const documentElement = new FakeNode('html');
  const notice = new FakeNode('div');
  const win = Object.assign(new EventTarget(), {
    innerHeight,
    scrollY: 0,
    scrollTo() {},
    visualViewport,
    confirm: () => assert.fail('不得调用浏览器弹窗'),
    alert: () => assert.fail('不得调用浏览器弹窗'),
    prompt: () => assert.fail('不得调用浏览器弹窗'),
  });
  const doc = Object.assign(new EventTarget(), {
    body,
    documentElement,
    visibilityState: 'visible',
    createElement: tag => new FakeNode(tag),
    createElementNS: (_ns, tag) => new FakeNode(tag),
    createTextNode: text => { const n = new FakeNode('#text'); n.text = String(text); return n; },
    getElementById: () => notice,
    querySelector: () => null,
  });
  const globals = {
    document: doc,
    window: win,
    history: { state: null, scrollRestoration: 'auto', replaceState(state) { this.state = state; } },
    Option: class extends FakeNode { constructor(text, value) { super('option'); this.textContent = text; this.value = value; } },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else delete globalThis[key]; });
  }
  return { body, documentElement, notice, win, doc, FakeNode };
}

test('Markdown DOM 渲染：支持加粗、列表、可横滑表格、安全链接，并严格防 XSS（无 innerHTML）', t => {
  const { FakeNode } = setupRichDom(t);
  const host = new FakeNode('div');
  const md = [
    '## 核心结论',
    '先看**重点价格**和*适用条件*，[官网说明](https://docs.feishu.cn/wiki/a) 与 [恶意链接](javascript:alert(1))。',
    '- 第一条要点',
    '- 第二条含 <img src=x onerror=alert(1)><script>evil()</script>',
    '1. 先问规模',
    '2. 再发方案',
    '| 产品 | 周期 | 说明 |',
    '| --- | --- | --- |',
    '| 招生坊 | 2天 | **线下实操** |',
  ].join('\n');
  host.append(...coachRenderMarkdownDom(md));
  const nodes = host.all();
  assert.ok(nodes.some(n => n.tag === 'h3' && n.textContent === '核心结论'));
  assert.ok(nodes.some(n => n.tag === 'strong' && n.textContent === '重点价格'));
  assert.ok(nodes.some(n => n.tag === 'ul') && nodes.some(n => n.tag === 'ol'));
  assert.ok(nodes.some(n => n.classList.contains('mc-md-table-wrap')));
  assert.ok(nodes.some(n => n.tag === 'table' && n.classList.contains('mc-md-table')));
  const links = nodes.filter(n => n.tag === 'a');
  assert.equal(links.length, 1, 'javascript: 协议绝不能渲染为 <a>');
  assert.equal(links[0].href, 'https://docs.feishu.cn/wiki/a');
  assert.equal(links[0].target, '_blank');
  assert.equal(links[0].rel, 'noopener noreferrer');
  assert.equal(nodes.some(n => n.tag === 'img' || n.tag === 'script'), false, '原始 HTML 标签不得被解析为 DOM 节点');
  assert.match(host.textContent, /<img src=x onerror=alert\(1\)><script>evil\(\)<\/script>/);
});

test('推荐问题对话前显示、开始后收起；引用来源默认收成一行；中文选词回车不误发；发送停止同位与重试沿用 requestId', async t => {
  setupRichDom(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const calls = [];
  let mode = 'hang';
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });

  const chat = createCoachChat({
    signal: ctrl.signal,
    customerId: customerA,
    customerName: '张校长',
    currentToken: () => 'tok',
    request: async path => {
      if (path.startsWith('/coach/suggestions')) {
        return {
          items: [
            { id: 'sug-1', label: '怎么约电话？', question: '帮我写约电话开场白' },
            { id: 'sug-2', label: '嫌贵怎么回？', question: '客户嫌贵怎么回应' },
          ],
        };
      }
      return {};
    },
    openStream: async (path, { json, signal, onChunk }) => {
      calls.push({ path, json });
      if (mode === 'hang') {
        onChunk(sse([
          ['status', { stage: 'searching' }],
          ['meta', { customerId: customerA, conversationId: 'conv-ephemeral', requestId: json.requestId, generation: json.generation, knowledge: [] }],
          ['delta', { text: '正在输出…' }],
        ]));
        markStarted();
        await new Promise((_res, reject) => {
          signal.addEventListener('abort', () => reject(Object.assign(new Error('已停止。'), { code: 'PAGE_LEFT' })), { once: true });
        });
        return;
      }
      onChunk(sse([
        ['meta', {
          customerId: customerA,
          conversationId: 'conv-ok',
          requestId: json.requestId,
          generation: json.generation,
          knowledge: [
            { ref: 'K1', title: '邀约话术', url: 'https://docs.feishu.cn/wiki/k1' },
            { ref: 'K2', title: '危险链接', url: 'javascript:alert(1)' },
          ],
          knowledgeStatus: 'matched',
        }],
        ['answer', {
          messageId: 'm1',
          text: '先认同再约 **10 分钟电话**。',
          refs: ['K1', 'K2'],
          priceVerification: { priceUnverified: false, citations: [] },
          drafts: [{ id: 'd1', text: '张校长您好，方便明天上午聊 10 分钟吗？', refs: ['K1'] }],
        }],
        ['done', {}],
      ]));
    },
  });
  await settle();

  // 对话前显示推荐问题
  const sugRegion = chat.root.byClass('mc-suggestions')[0];
  assert.equal(sugRegion.hidden, false);
  assert.match(sugRegion.textContent, /怎么约电话？.*嫌贵怎么回？/);

  // 中文输入法选词期间回车不能误发送
  const input = chat.root.byClass('mc-input')[0];
  input.value = 'zhongwen';
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new Event('compositionstart'));
  const enterWhileComposing = new Event('keydown');
  enterWhileComposing.key = 'Enter';
  input.dispatchEvent(enterWhileComposing);
  assert.equal(calls.length, 0, '选词期间回车不得触发发送');

  // keyCode === 229 也不得误发
  input.dispatchEvent(new Event('compositionend'));
  const enter229 = new Event('keydown');
  enter229.key = 'Enter';
  enter229.keyCode = 229;
  input.dispatchEvent(enter229);
  assert.equal(calls.length, 0);

  // 点击推荐问题发送，开始后推荐问题收起
  sugRegion.button('怎么约电话？').click();
  await started;
  assert.equal(sugRegion.hidden, true, '开始对话后推荐问题必须收起');
  assert.equal(calls[0].json.suggestionId, 'sug-1');
  assert.equal(calls[0].json.conversationId, undefined);

  // 发送与停止共用一个位置，流式时切为停止按钮
  const sendStop = chat.root.byClass('mc-send-btn')[0];
  assert.equal(sendStop.dataset.mode, 'stop');
  assert.equal(sendStop.attributes['aria-label'], '停止生成');
  sendStop.click();
  await settle();
  assert.equal(sendStop.dataset.mode, 'send');
  assert.match(chat.root.textContent, /已停止生成/);

  // 重试沿用原 requestId 和原请求体
  mode = 'ok';
  chat.root.button('重试').click();
  await settle();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].json.requestId, calls[0].json.requestId, '停止后重试必须沿用原 requestId');
  assert.equal(calls[1].json.suggestionId, 'sug-1');

  // 引用来源默认收起成一行，点开看原文链接，危险链接降级纯文本
  const cites = chat.root.byClass('mc-cites').at(-1);
  assert.ok(cites);
  assert.equal(cites.open, false, '引用来源必须默认收起');
  assert.match(cites.querySelector('summary').textContent, /参考来源（2 篇）/);
  const citeLinks = cites.querySelectorAll('a');
  assert.equal(citeLinks.length, 1);
  assert.equal(citeLinks[0].href, 'https://docs.feishu.cn/wiki/k1');
  assert.match(cites.textContent, /危险链接/);

  // 点击新对话后推荐问题重新出现
  chat.startNewChat();
  assert.equal(sugRegion.hidden, false);
});

test('首轮未成功不携带 conversationId；COACH_CONVERSATION_MISMATCH 清会话并显示分隔；BATCH_NOT_CONFIRMED/EVIDENCE_REVOKED 保留会话', async t => {
  setupRichDom(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const chats = [];
  const convChecks = [];
  let behavior = 'cut';

  const chat = createCoachChat({
    signal: ctrl.signal,
    customerId: customerA,
    customerName: '张校长',
    currentToken: () => 'tok',
    request: async path => {
      if (path.startsWith('/coach/suggestions')) return { items: [] };
      if (path.startsWith('/coach/conversations/')) {
        convChecks.push(path);
        return { conversationId: 'conv-keep', customerId: customerA, messages: [] };
      }
      return {};
    },
    openStream: async (_path, { json, onChunk }) => {
      chats.push(json);
      if (behavior === 'cut') {
        onChunk(sse([
          ['meta', { customerId: customerA, conversationId: 'conv-temp', requestId: json.requestId, generation: json.generation, knowledge: [] }],
          ['delta', { text: '断流半截' }],
        ]));
        return;
      }
      if (behavior === 'err-first') {
        onChunk(sse([
          ['meta', { customerId: customerA, conversationId: 'conv-temp-2', requestId: json.requestId, generation: json.generation, knowledge: [] }],
          ['error', { code: 'AI_UPSTREAM_ERROR', message: '繁忙' }],
        ]));
        return;
      }
      if (['BATCH_NOT_CONFIRMED', 'EVIDENCE_REVOKED', 'COACH_CONVERSATION_MISMATCH'].includes(behavior)) {
        const code = behavior;
        behavior = 'ok';
        throw Object.assign(new Error('模拟 ' + code), { code, status: 409 });
      }
      onChunk(sse([
        ['meta', { customerId: customerA, conversationId: json.conversationId || 'conv-keep', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['answer', { messageId: 'm-' + chats.length, text: '正常回复 ' + chats.length, refs: [], drafts: [] }],
        ['done', {}],
      ]));
    },
  });
  await settle();

  const ask = async text => {
    const input = chat.root.byClass('mc-input')[0];
    input.value = text;
    input.dispatchEvent(new Event('input'));
    chat.root.querySelector('form').dispatchEvent(new Event('submit'));
    await settle();
  };

  // 首轮断流 -> 下一问不带 conv-temp
  await ask('第一问断流');
  behavior = 'err-first';
  await ask('第二问报错');
  behavior = 'ok';
  await ask('第三问成功');
  assert.equal(chats[0].conversationId, undefined);
  assert.equal(chats[1].conversationId, undefined, '首轮断流后不得携带未落库 conversationId');
  assert.equal(chats[2].conversationId, undefined, '首轮报错后不得携带未落库 conversationId');

  // 成功后触发 BATCH_NOT_CONFIRMED 和 EVIDENCE_REVOKED -> 保留 conv-keep
  behavior = 'BATCH_NOT_CONFIRMED';
  await ask('触发批次未确认');
  assert.doesNotMatch(chat.root.textContent, /接下来将开启新对话/);
  behavior = 'EVIDENCE_REVOKED';
  await ask('触发证据撤回');
  assert.equal(convChecks.includes('/coach/conversations/conv-keep'), true, 'EVIDENCE_REVOKED 应复核原对话 stale');
  assert.doesNotMatch(chat.root.textContent, /接下来将开启新对话/);

  behavior = 'ok';
  await ask('继续在原对话问');
  assert.equal(chats.at(-1).conversationId, 'conv-keep', '未错配时必须保留原 conversationId');

  // 触发 COACH_CONVERSATION_MISMATCH -> 清会话 + 显示分隔提示
  behavior = 'COACH_CONVERSATION_MISMATCH';
  await ask('这轮会话错配');
  assert.match(chat.root.textContent, /以上对话已无法继续，接下来将开启新对话（不再沿用前文）/);
  const failedReqId = chats.at(-1).requestId;
  chat.root.button('重试').click();
  await settle();
  assert.equal(chats.at(-1).conversationId, undefined, 'COACH_CONVERSATION_MISMATCH 重试必须清掉旧 conversationId');
  assert.notEqual(chats.at(-1).requestId, failedReqId, 'COACH_CONVERSATION_MISMATCH 重试必须换新 requestId');
  const userTexts = chat.root.byClass('mc-msg-user').map(n => n.textContent);
  assert.equal(userTexts.filter(t => t === '这轮会话错配').length, 1, '错配重试不得残留重复用户气泡');
});

test('待核价与 stale 的回答和草稿都禁止复制、发送、转计划；仅新增材料不盲锁；503 保留既有 stale', async t => {
  setupRichDom(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  let mediaRev = 1;
  let convMode = 'ok';
  let serverStale = { m1: false, m2: false };
  let turn = 0;

  const chat = createCoachChat({
    signal: ctrl.signal,
    customerId: customerA,
    customerName: '张校长',
    currentToken: () => 'tok',
    getPlanData: () => ({ mediaRevision: mediaRev, items: [] }),
    canCreatePlan: () => true,
    onCreatePlan: () => {},
    wecomSendText: async () => {},
    request: async path => {
      if (path.startsWith('/coach/suggestions')) return { items: [] };
      if (path === '/coach/conversations/conv-s') {
        if (convMode === 'error') throw Object.assign(new Error('服务不可用'), { status: 503 });
        return {
          conversationId: 'conv-s',
          customerId: customerA,
          messages: [
            { messageId: 'm1', role: 'assistant', text: '回答一', stale: serverStale.m1, drafts: [{ id: 'd1', text: '草稿一' }] },
            { messageId: 'm2', role: 'assistant', text: '报价为［待核价］', priceVerification: { priceUnverified: true, citations: [] }, stale: serverStale.m2, drafts: [{ id: 'd2', text: '草稿二' }] },
          ],
        };
      }
      return {};
    },
    openStream: async (_path, { json, onChunk }) => {
      turn += 1;
      onChunk(sse([
        ['meta', { customerId: customerA, conversationId: 'conv-s', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['answer', turn === 1
          ? { messageId: 'm1', text: '先了解机构规模。', refs: [], priceVerification: { priceUnverified: false, citations: [] }, drafts: [{ id: 'd1', text: '方便问下几个校区吗？' }] }
          : { messageId: 'm2', text: '费用为［待核价］', refs: [], priceVerification: { priceUnverified: true, citations: [] }, drafts: [{ id: 'd2', text: '我先把大纲发您。' }] }],
        ['done', {}],
      ]));
    },
  });
  await settle();

  const ask = async text => {
    const input = chat.root.byClass('mc-input')[0];
    input.value = text;
    input.dispatchEvent(new Event('input'));
    chat.root.querySelector('form').dispatchEvent(new Event('submit'));
    await settle();
  };

  await ask('第一问');
  await ask('第二问查价');

  // m2 正文是待核价，不能复制回答
  const aiBubbles = () => chat.root.byClass('mc-msg-ai');
  assert.ok(aiBubbles()[0].button('复制回答'));
  assert.equal(aiBubbles()[1].button('复制回答'), undefined, '待核价回答不得提供复制回答');
  assert.match(aiBubbles()[1].textContent, /待核价 · 暂停复制/);

  // 1. 新增材料但服务端判定均未失效 -> 绝不锁 m1，仅轻提示
  mediaRev = 2;
  chat.notifyContextChanged();
  await settle();
  assert.ok(aiBubbles()[0].button('复制回答'));
  assert.ok(aiBubbles()[0].button('复制'));
  assert.ok(aiBubbles()[0].button('发到聊天'));
  assert.ok(aiBubbles()[0].button('转为内部计划'));
  assert.match(aiBubbles()[0].textContent, /此后有新沟通材料/);

  // 2. 证据撤销，服务端仅标 m1 stale=true、m2 stale=false -> m1 的回答和草稿都禁止复制/发送/转计划，m2 草稿仍可用
  serverStale = { m1: true, m2: false };
  mediaRev = 3;
  chat.notifyContextChanged();
  await settle();
  assert.equal(aiBubbles()[0].button('复制回答'), undefined, 'stale 回答不得提供复制');
  assert.equal(aiBubbles()[0].button('复制'), undefined, 'stale 草稿不得提供复制');
  assert.equal(aiBubbles()[0].button('发到聊天'), undefined, 'stale 草稿不得提供发到聊天');
  assert.equal(aiBubbles()[0].button('转为内部计划'), undefined, 'stale 草稿不得提供转计划');
  assert.ok(aiBubbles()[1].button('复制'), '未失效的 m2 草稿应保持可用');

  // 3. 服务端 503 不可达 -> 不误放行已知失效的 m1，不误锁正常的 m2
  convMode = 'error';
  mediaRev = 4;
  chat.notifyContextChanged();
  await settle();
  assert.equal(aiBubbles()[0].button('复制'), undefined);
  assert.ok(aiBubbles()[1].button('复制'));
});

test('生成中途勿扰、401/撤权、客户转走立刻中止并清掉草稿与未发输入', async t => {
  setupRichDom(t);
  const draftsMap = new Map([[customerA, { question: '草稿输入', pasted: '' }]]);
  const revokedTokens = [];
  let goneCount = 0;

  // 场景 A：生成中途收到流内 MOBILE_SALES_REVOKED -> 走 streamRevocation 清会话
  const ctrlA = new AbortController();
  t.after(() => ctrlA.abort());
  const chatA = createCoachChat({
    signal: ctrlA.signal,
    customerId: customerA,
    customerName: '张校长',
    draftStore: draftsMap,
    draftKey: customerA,
    currentToken: () => 'tok-1',
    revokeSession: (tok, msg) => revokedTokens.push({ tok, msg }),
    request: async () => ({ items: [] }),
    openStream: async (_path, { onChunk }) => {
      onChunk(sse([['error', { code: 'MOBILE_SALES_REVOKED', message: '权限撤回' }]]));
    },
  });
  await settle();
  chatA.root.querySelector('form').dispatchEvent(new Event('submit'));
  await settle();
  assert.equal(revokedTokens.length, 1);
  assert.equal(revokedTokens[0].tok, 'tok-1');
  assert.equal(draftsMap.has(customerA), false, '撤权后必须清掉未发草稿');
  assert.equal(chatA.root.byClass('mc-msg-ai').length, 0);

  // 场景 B：生成中途客户转走（CUSTOMER_ACCESS_REVOKED）
  const ctrlB = new AbortController();
  t.after(() => ctrlB.abort());
  const chatB = createCoachChat({
    signal: ctrlB.signal,
    customerId: customerA,
    customerName: '张校长',
    currentToken: () => 'tok-2',
    onCustomerGone: () => { goneCount += 1; },
    request: async () => ({ items: [] }),
    openStream: async (_path, { onChunk }) => {
      onChunk(sse([['error', { code: 'CUSTOMER_ACCESS_REVOKED', message: '已转交' }]]));
    },
  });
  await settle();
  const inB = chatB.root.byClass('mc-input')[0];
  inB.value = '问一下';
  inB.dispatchEvent(new Event('input'));
  chatB.root.querySelector('form').dispatchEvent(new Event('submit'));
  await settle();
  assert.equal(goneCount, 1);
  assert.match(chatB.root.textContent, /无法继续提问/);

  // 场景 C：流式生成中途客户变勿扰 -> 立即中止流并清空消息和草稿
  const ctrlC = new AbortController();
  t.after(() => ctrlC.abort());
  let blocked = false;
  let streamAborted = false;
  let markInFlight;
  const inFlight = new Promise(resolve => { markInFlight = resolve; });
  const chatC = createCoachChat({
    signal: ctrlC.signal,
    customerId: customerA,
    customerName: '张校长',
    currentToken: () => 'tok-3',
    isContactBlocked: () => blocked,
    request: async () => ({ items: [] }),
    openStream: async (_path, { json, signal, onChunk }) => {
      onChunk(sse([
        ['meta', { customerId: customerA, conversationId: 'conv-c', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['delta', { text: '正在生成的敏感草稿' }],
      ]));
      markInFlight();
      await new Promise((_res, reject) => {
        signal.addEventListener('abort', () => {
          streamAborted = true;
          reject(Object.assign(new Error('aborted'), { code: 'PAGE_LEFT' }));
        }, { once: true });
      });
    },
  });
  await settle();
  const inC = chatC.root.byClass('mc-input')[0];
  inC.value = '怎么回';
  inC.dispatchEvent(new Event('input'));
  chatC.root.querySelector('form').dispatchEvent(new Event('submit'));
  await inFlight;
  blocked = true;
  chatC.notifyContextChanged();
  await settle();
  assert.equal(streamAborted, true, '生成中途转勿扰必须立即中止上游流');
  assert.doesNotMatch(chatC.root.textContent, /正在生成的敏感草稿/);
  assert.match(chatC.root.textContent, /暂不可使用 AI 军师/);
  assert.equal(chatC.root.byClass('mc-dock')[0].hidden, true);
});

test('智能滚动不抢上滑查看 + visualViewport 软键盘适配 + 单一附件按钮按权限显隐录音', async t => {
  const vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
  const { documentElement } = setupRichDom(t, { innerHeight: 800, visualViewport: vv });
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());

  let emitChunk;
  const chat = createCoachChat({
    signal: ctrl.signal,
    customerId: customerA,
    customerName: '张校长',
    canUploadScreenshot: true,
    canUploadRecording: true,
    currentToken: () => 'tok',
    request: async () => ({ items: [] }),
    openStream: async (_path, { json, onChunk }) => {
      emitChunk = onChunk;
      onChunk(sse([
        ['meta', { customerId: customerA, conversationId: 'conv-sc', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['delta', { text: '第一段' }],
      ]));
      await new Promise(resolve => setTimeout(resolve, 60));
      onChunk(sse([
        ['answer', { messageId: 'm1', text: '第一段完整回答', refs: [], drafts: [] }],
        ['done', {}],
      ]));
    },
  });
  await settle();

  // 单一附件按钮包含 3 项：聊天截图、粘贴聊天文本、通话录音
  const attachBtn = chat.root.byAria('添加附件');
  assert.ok(attachBtn);
  attachBtn.click();
  const menuItems = chat.root.byClass('mc-attach-item').map(n => n.textContent);
  assert.deepEqual(menuItems, ['聊天截图', '粘贴聊天文本', '通话录音']);

  // 无录音权限时隐藏通话录音
  const ctrlNoRec = new AbortController();
  t.after(() => ctrlNoRec.abort());
  const chatNoRec = createCoachChat({
    signal: ctrlNoRec.signal,
    customerId: customerA,
    canUploadScreenshot: true,
    canUploadRecording: false,
    currentToken: () => 'tok',
    request: async () => ({ items: [] }),
    openStream: async () => {},
  });
  assert.deepEqual(chatNoRec.root.byClass('mc-attach-item').map(n => n.textContent), ['聊天截图', '粘贴聊天文本']);

  // 软键盘弹出同步 visualViewport 高度
  vv.height = 460;
  vv.dispatchEvent(new Event('resize'));
  assert.equal(chat.root.style.getPropertyValue('--mc-vv-height'), '460px');
  assert.equal(documentElement.style.getPropertyValue('--mc-vv-height'), '460px');
  assert.equal(chat.root.dataset.kbOpen, 'true');

  // 上滑查看时不抢滚动
  const stream = chat.root.byClass('mc-stream')[0];
  stream.scrollHeight = 1000;
  stream.clientHeight = 400;
  stream.scrollTop = 600;
  const input = chat.root.byClass('mc-input')[0];
  input.value = '长回答测试';
  input.dispatchEvent(new Event('input'));
  chat.root.querySelector('form').dispatchEvent(new Event('submit'));
  await settle(10);
  // 模拟用户手指上滑到 120px
  stream.scrollTop = 120;
  stream.dispatchEvent(new Event('scroll'));
  assert.equal(chat.root.byClass('mc-jump-bottom')[0].hidden, false, '上滑后应出现回到底部按钮');
  emitChunk(sse([['delta', { text: '继续输出内容' }]]));
  assert.equal(stream.scrollTop, 120, '上滑查看时流式输出不得抢滚动');
  // 点回到底部恢复自动贴底
  chat.root.byClass('mc-jump-bottom')[0].click();
  assert.equal(stream.scrollTop, 1000);
  assert.equal(chat.root.byClass('mc-jump-bottom')[0].hidden, true);
  await settle(80);
});

test('企微侧栏：发到聊天前确认并核对切客、发完顺手排跟进；切客后旧草稿不可发送；挖出痛点只在画像速记不在对话页', async t => {
  const { body } = setupRichDom(t);
  const priorAgent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  Object.defineProperty(navigator, 'userAgent', { value: 'wxwork', configurable: true });
  t.after(() => { if (priorAgent) Object.defineProperty(navigator, 'userAgent', priorAgent); else delete navigator.userAgent; });
  const priorLoc = globalThis.location;
  const url = new URL('https://mobile.invalid/sales/m/sidebar');
  globalThis.location = url;
  t.after(() => { if (priorLoc === undefined) delete globalThis.location; else globalThis.location = priorLoc; });

  let activeExt = 'ext-A';
  const sentChat = [];
  window.ww = {
    register() {},
    getContext: async () => ({ entry: 'single_chat_tools' }),
    getCurExternalContact: async () => ({ userId: activeExt }),
    sendChatMessage: async msg => { sentChat.push(msg); },
  };
  const page = new AbortController();
  t.after(() => page.abort());
  let view;
  const requests = [];
  sidebarPage({
    signal: page.signal,
    url,
    currentToken: () => 'tok',
    show: node => { view = node; },
    request: async (path, opts) => {
      requests.push({ path, method: opts?.method || 'GET', json: opts?.json });
      if (path.startsWith('/wecom/')) return { corpId: 'corp', agentId: 'agent' };
      if (path.startsWith('/customers/by-external?')) {
        const isA = path.includes('ext-A');
        return { version: 1, customer: { id: isA ? customerA : customerB, name: isA ? '张校长' : '李校长', canEdit: true } };
      }
      if (path.endsWith('/followups')) return { serverNow: '2026-12-22T02:00:00Z', canEdit: true, restriction: null, items: [] };
      if (path.endsWith('/portrait')) return { version: 1, fields: { city: { label: '所在城市', value: '' } } };
      if (path.startsWith('/coach/suggestions')) return { items: [] };
      if (path.startsWith('/coach/conversations?')) return { items: [], nextCursor: null };
      if (path.endsWith('/quick-note')) return { version: 2, customer: { id: customerA, name: '张校长', canEdit: true } };
      return {};
    },
    openStream: async (_path, { json, onChunk }) => {
      onChunk(sse([
        ['meta', { customerId: json.customerId, conversationId: 'conv-wc', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['answer', { messageId: 'm1', text: '建议这样回复。', refs: [], drafts: [{ id: 'd1', text: '您好张校长，方便明天通话吗？' }] }],
        ['done', {}],
      ]));
    },
  });
  await settle();

  // 首屏是对话，不包含「挖出痛点」
  assert.doesNotMatch(view.textContent, /挖出痛点/);
  // 历史对话在企微侧栏强制按当前客户筛选（不可切客）
  view.byAria('历史对话').click();
  await settle();
  const histCall = requests.find(r => r.path.startsWith('/coach/conversations?'));
  assert.ok(histCall && histCall.path.includes('customerId=' + encodeURIComponent(customerA)));
  body.querySelector('dialog')?.close();

  // 切到第二页签「画像与速记」保留挖出痛点与缺口提问
  view.button('画像与速记').click();
  assert.match(view.textContent, /挖出痛点/);
  assert.match(view.textContent, /\+ 问所在城市/);
  // 点缺口提问切回对话页并自动提问
  view.button('+ 问所在城市').click();
  await settle();
  assert.ok(view.button('发到聊天'));

  // 1. 正常发送：弹出确认框 -> 确认 -> 核对当前客户未变 -> 发送 -> 出现顺手排下次跟进
  view.button('发到聊天').click();
  await settle();
  const confirmDialog = body.querySelector('dialog');
  assert.ok(confirmDialog);
  assert.match(confirmDialog.textContent, /张校长[\s\S]*您好张校长，方便明天通话吗？/);
  confirmDialog.button('确认发送').click();
  await settle();
  assert.equal(sentChat.length, 1);
  assert.equal(sentChat[0].text.content, '您好张校长，方便明天通话吗？');
  assert.match(view.textContent, /顺手排下次跟进/);

  // 读不到当前联系人：不提问、不发送，保留输入并说明原因
  activeExt = null;
  const askInput = view.byClass('mc-input')[0];
  askInput.value = '读不到客户时的提问';
  askInput.dispatchEvent(new Event('input'));
  view.byClass('mc-composer')[0].dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  assert.match(view.byClass('mc-notice')[0].textContent, /没有确认到当前客户/);
  assert.equal(askInput.value, '读不到客户时的提问');
  activeExt = 'ext-A';

  // 2. 确认后企微聊天对象已切到 ext-B -> 拒绝发送旧草稿并重启识别新客户
  view.button('发到聊天').click();
  await settle();
  activeExt = 'ext-B';
  body.querySelector('dialog').button('确认发送').click();
  await settle(40);
  assert.equal(sentChat.length, 1, '切换聊天对象后旧草稿绝不能发送');
  assert.match(view.textContent, /李校长/);
});

test('/c/:id/coach 打开同事的客户：说明是只读，不误报成客户勿扰', async t => {
  setupRichDom(t);
  const page = new AbortController();
  t.after(() => page.abort());
  let view;
  sidebarPage({
    signal: page.signal,
    customerId: customerA,
    currentToken: () => 'tok',
    show: node => { view = node; },
    request: async path => {
      if (path === '/customers/' + customerA) return { version: 1, readOnly: true, canEdit: false, customer: { id: customerA, name: '张校长', canEdit: false } };
      if (path.endsWith('/followups')) return { serverNow: '2026-12-22T02:00:00Z', canEdit: false, restriction: null, mediaRevision: 1, items: [] };
      return {};
    },
    openStream: async () => { throw new Error('只读客户不得提问'); },
  });
  await settle(20);
  const card = view.byClass('mc-state-card')[0];
  assert.match(card.textContent, /同事负责的客户（只读）/);
  assert.doesNotMatch(card.textContent, /不宜主动联系/);
});

test('/c/:id/coach 离开再回来保留未发送输入，跨客户不串草稿', async t => {
  setupRichDom(t);
  const coachDrafts = new Map();
  let view;
  const openCustomerCoach = (cid, name) => {
    const ctrl = new AbortController();
    sidebarPage({
      signal: ctrl.signal,
      customerId: cid,
      coachDrafts,
      currentToken: () => 'tok',
      show: node => { view = node; },
      request: async path => {
        if (path === '/customers/' + cid) return { version: 1, customer: { id: cid, name, canEdit: true } };
        if (path.endsWith('/followups')) return { serverNow: '2026-12-22T02:00:00Z', canEdit: true, restriction: null, items: [] };
        if (path.startsWith('/coach/suggestions')) return { items: [] };
        return {};
      },
      openStream: async () => {},
    });
    return ctrl;
  };

  const first = openCustomerCoach(customerA, '张校长');
  await settle();
  const input1 = view.byClass('mc-input')[0];
  input1.value = '还没发完的草稿问题';
  input1.dispatchEvent(new Event('input'));
  // 离开页面
  first.abort();

  // 打开客户 B 不得看到客户 A 的草稿
  const other = openCustomerCoach(customerB, '李校长');
  await settle();
  assert.equal(view.byClass('mc-input')[0].value, '', '客户 B 不得串入客户 A 的未发送输入');
  other.abort();

  // 回到客户 A 恢复未发送输入
  const back = openCustomerCoach(customerA, '张校长');
  t.after(() => back.abort());
  await settle();
  assert.equal(view.byClass('mc-input')[0].value, '还没发完的草稿问题', '离开再回来必须保留未发送的输入');
});

test('通用入口 /sales/m/coach：客户列表入口（老板隐藏）、搜索选/换/移客户开启新对话、勿扰/只读/转走不自动改无客户、切客丢弃迟到回包、历史续聊', async t => {
  const { body } = setupRichDom(t);
  const priorLoc = globalThis.location;
  globalThis.location = new URL('https://mobile.invalid/sales/m/');
  t.after(() => { if (priorLoc === undefined) delete globalThis.location; else globalThis.location = priorLoc; });

  // 1. 客户列表顶部入口：销售可见，老板隐藏
  let salesListView, bossListView;
  const listCtrl = new AbortController();
  t.after(() => listCtrl.abort());
  const listReq = async path => path.startsWith('/customers/followups') ? { serverNow: '2026-12-22T02:00:00Z', counts: { active: 0, people: 0, late: 0, soon: 0, later: 0, free: 0, review: 0, retry: 0, future: 0, hold: 0, done: 0 }, items: [] }
    : path === '/wecom-accounts' ? { accounts: [] }
      : { items: [], counts: {}, nextCursor: null };
  customersPage({ request: listReq, signal: listCtrl.signal, show: n => { salesListView = n; }, logout: body.ownerDocument?.createElement?.('button') || document.createElement('button'), navigate() {}, bossViewer: false });
  customersPage({ request: listReq, signal: listCtrl.signal, show: n => { bossListView = n; }, logout: document.createElement('button'), navigate() {}, bossViewer: true });
  await settle();
  assert.ok(salesListView.all().find(n => n.tag === 'a' && n.href === '/sales/m/coach' && /AI 军师/.test(n.textContent)));
  assert.equal(bossListView.all().find(n => n.tag === 'a' && n.href === '/sales/m/coach'), undefined, '老板视图不得展示 AI 军师入口');

  // 2. 通用入口主流程
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const reqLog = [];
  const chatLog = [];
  let releaseSlow;
  let slowStream = false;
  let view;

  const customerRo = 'WECOM-cccccccccccccccccccccccc';
  const customerDnd = 'WECOM-dddddddddddddddddddddddd';
  const customerGone = 'WECOM-eeeeeeeeeeeeeeeeeeeeeeee';

  coachStandalonePage({
    signal: ctrl.signal,
    currentToken: () => 'tok',
    show: node => { view = node; },
    back() {},
    request: async path => {
      reqLog.push(path);
      if (path.startsWith('/coach/suggestions')) return { items: [] };
      if (path.startsWith('/customers?scope=mine&planBucket=all')) {
        if (path.includes('cursor=p2')) return { items: [{ id: customerGone, name: '已转走客户' }], nextCursor: null };
        return {
          items: [
            { id: customerA, name: '张校长', grade: { grade: 'A' } },
            { id: customerB, name: '李校长', grade: { grade: 'B' } },
            { id: customerDnd, name: '勿扰校长', contactRestricted: true },
            { id: customerRo, name: '同事客户' },
          ],
          nextCursor: 'p2',
          asOf: 't1',
        };
      }
      if (path === '/customers/' + customerA) return { version: 1, canEdit: true, access: { actions: { coach: true } }, customer: { id: customerA, name: '张校长', canEdit: true } };
      if (path === '/customers/' + customerB) return { version: 1, canEdit: true, access: { actions: { coach: true } }, customer: { id: customerB, name: '李校长', canEdit: true } };
      if (path === '/customers/' + customerDnd) return { version: 1, canEdit: true, access: { actions: { coach: true } }, customer: { id: customerDnd, name: '勿扰校长', canEdit: true, contactRestricted: true } };
      if (path === '/customers/' + customerRo) return { version: 1, canEdit: false, readOnly: true, access: { actions: { coach: false } }, customer: { id: customerRo, name: '同事客户', canEdit: false, readOnly: true } };
      if (path === '/customers/' + customerGone) throw Object.assign(new Error('找不到客户'), { status: 404, code: 'CUSTOMER_NOT_FOUND' });
      if (path.endsWith('/followups')) return { serverNow: '2026-12-22T02:00:00Z', canEdit: true, restriction: null, items: [] };
      if (path.startsWith('/coach/conversations?')) {
        if (path.includes('cursor=h2')) return { items: [{ conversationId: 'conv-404', title: '已删历史', customerId: null, updatedAt: '2026-12-20T01:00:00Z' }], nextCursor: null };
        return { items: [{ conversationId: 'conv-hist-b', title: '电脑端聊过的李校长', customerId: customerB, customerName: '李校长', updatedAt: '2026-12-22T01:00:00Z' }], nextCursor: 'h2' };
      }
      if (path === '/coach/conversations/conv-404') throw Object.assign(new Error('不存在'), { status: 404 });
      if (path === '/coach/conversations/conv-hist-b') {
        return {
          conversationId: 'conv-hist-b',
          title: '电脑端聊过的李校长',
          customerId: customerB,
          customerName: '李校长',
          messages: [
            { messageId: 'hm1', role: 'user', text: '上次问过课程', attachments: { pastedChars: 0, screenshotCount: 0 } },
            { messageId: 'hm2', role: 'assistant', text: '这是电脑端聊过的回答。', refs: [], knowledge: [], drafts: [] },
          ],
        };
      }
      return {};
    },
    openStream: async (_path, { json, signal, onChunk }) => {
      chatLog.push(json);
      if (slowStream) {
        await new Promise((resolve, reject) => {
          releaseSlow = resolve;
          signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'PAGE_LEFT' })), { once: true });
        });
        onChunk(sse([
          ['meta', { customerId: customerA, conversationId: 'conv-a-late', requestId: json.requestId, generation: json.generation, knowledge: [] }],
          ['answer', { messageId: 'm-late', text: '客户A的机密建议', refs: [], drafts: [] }],
          ['done', {}],
        ]));
        return;
      }
      onChunk(sse([
        ['meta', { customerId: json.customerId || null, conversationId: json.conversationId || 'conv-gen', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['answer', { messageId: 'm-ok', text: '通用知识回答', refs: [], drafts: [] }],
        ['done', {}],
      ]));
    },
  });
  await settle();

  // 无客户模式提问：不带 customerId / batchIds
  assert.match(view.textContent, /仅检索公司官方知识库/);
  assert.equal(view.button('选择客户'), undefined);
  assert.equal(view.byAria('添加附件'), undefined);
  const genInput = view.byClass('mc-input')[0];
  genInput.value = '有哪些线下课？';
  genInput.dispatchEvent(new Event('input'));
  view.querySelector('form').dispatchEvent(new Event('submit'));
  await settle();
  assert.equal(chatLog[0].customerId, undefined);
  assert.equal(chatLog[0].batchIds, undefined);

  // 打开客户选择器 -> 选勿扰客户 -> 禁止提问，不发 /coach/*，绝不自动切回无客户
  const coachCallsBeforeDnd = reqLog.filter(p => p.startsWith('/coach/')).length;
  view.byAria('聊单回复助手').click();
  view.button('搜索选择客户').click();
  await settle();
  const picker1 = body.querySelector('dialog');
  assert.ok(reqLog.some(p => p.startsWith('/customers?scope=mine&planBucket=all&archived=1&q=')));
  picker1.all().find(n => n.tag === 'button' && /勿扰校长/.test(n.textContent)).click();
  await settle();
  assert.match(view.textContent, /客户已设勿扰/);
  assert.equal(view.byClass('mc-input')[0].disabled, true);
  assert.equal(reqLog.filter(p => p.startsWith('/coach/')).length, coachCallsBeforeDnd, '勿扰客户不得调用 /coach/*');

  // 换成同事只读客户 -> 禁止提问
  view.button('切换其他客户').click();
  await settle();
  body.querySelector('dialog').all().find(n => n.tag === 'button' && /同事客户/.test(n.textContent)).click();
  await settle();
  assert.match(view.textContent, /同事负责的客户（只读）/);
  assert.equal(view.byClass('mc-input')[0].disabled, true);

  // 分页加载并选到已转走(404)客户 -> 禁止提问
  view.button('切换其他客户').click();
  await settle();
  body.querySelector('dialog').button('加载更多').click();
  await settle();
  body.querySelector('dialog').all().find(n => n.tag === 'button' && /已转走客户/.test(n.textContent)).click();
  await settle();
  assert.match(view.textContent, /这位客户已不在你名下/);
  assert.equal(view.byClass('mc-input')[0].disabled, true);

  // 手动点击「移除客户」才切回仅查知识库新对话
  view.button('切到「业务知识库问答」').click();
  await settle();
  assert.match(view.textContent, /仅检索公司官方知识库/);
  assert.equal(view.byClass('mc-input')[0].disabled, false);

  // 选客户 A 发起流式提问，流未回来时立刻切到客户 B -> 客户 A 迟到回包必须丢弃
  view.byAria('聊单回复助手').click();
  view.button('搜索选择客户').click();
  await settle();
  body.querySelector('dialog').all().find(n => n.tag === 'button' && /张校长/.test(n.textContent)).click();
  await settle();
  assert.match(view.textContent, /已切换为「张校长」，已开始新对话/);
  slowStream = true;
  const inputA = view.byClass('mc-input')[0];
  inputA.value = '问客户A';
  inputA.dispatchEvent(new Event('input'));
  view.querySelector('form').dispatchEvent(new Event('submit'));
  await settle(5);
  // 立即切换到客户 B
  view.button('切换客户').click();
  await settle();
  body.querySelector('dialog').all().find(n => n.tag === 'button' && /李校长/.test(n.textContent)).click();
  releaseSlow?.();
  await settle(30);
  assert.doesNotMatch(view.textContent, /客户A的机密建议/, '切客后客户A迟到回包绝不能串到客户B');
  assert.match(view.textContent, /已切换为「李校长」，已开始新对话/);

  // 历史对话分页、404 清理与打开电脑端历史会话续聊
  slowStream = false;
  view.byAria('历史对话').click();
  await settle();
  const histDialog = body.querySelector('dialog');
  assert.match(histDialog.textContent, /电脑端聊过的李校长/);
  histDialog.button('加载更多').click();
  await settle();
  assert.match(histDialog.textContent, /已删历史/);
  // 点 404 会话移除条目并提示
  histDialog.all().find(n => n.tag === 'button' && /已删历史/.test(n.textContent)).click();
  await settle();
  assert.match(histDialog.textContent, /不存在或已无权查看/);
  assert.doesNotMatch(histDialog.textContent, /已删历史/);
  // 点电脑端聊过的会话恢复并续聊
  histDialog.all().find(n => n.tag === 'button' && /电脑端聊过的李校长/.test(n.textContent)).click();
  await settle();
  assert.match(view.textContent, /这是电脑端聊过的回答/);
  const followIn = view.byClass('mc-input')[0];
  followIn.value = '顺着上次继续问';
  followIn.dispatchEvent(new Event('input'));
  view.querySelector('form').dispatchEvent(new Event('submit'));
  await settle();
  assert.equal(chatLog.at(-1).conversationId, 'conv-hist-b', '打开历史对话续聊必须沿用原 conversationId');
  assert.equal(chatLog.at(-1).customerId, customerB);
});

test('H5 双专区选客、空画像问题分流、分类历史回跳和档案抽屉的旧回调隔离', async t => {
  const { body } = setupRichDom(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const sends = [];
  const history = [
    { conversationId: 'k', customerId: null, title: '政策提问', messages: [] },
    { conversationId: 'r', customerId: customerA, customerName: '张校长', title: '破冰思路', messages: [] },
  ];
  let view, ask;
  const focus = coachStandalonePage({
    customerId: customerA, insideDrawer: true, signal: ctrl.signal, currentToken: () => 'test',
    show: node => { view = node; }, onAskReady: fn => { ask = fn; },
    request: async path => {
      if (path.startsWith('/customers?')) return { items: [{ id: customerB, name: '李校长' }] };
      if (path.startsWith('/coach/suggestions')) return { items: [
        { id: 'catalog', label: '全产品报价', question: '有哪些产品？' },
        { id: 'icebreak', label: '破冰', question: '如何破冰？' },
        { id: 'pain_call', label: '约电话', question: '如何约电话？' },
      ] };
      if (path.startsWith('/coach/conversations?')) return { items: history };
      if (path.startsWith('/coach/conversations/')) return history.find(item => path.endsWith('/' + item.conversationId));
      if (path.endsWith('/followups')) return { canEdit: true, restriction: null, items: [] };
      if (path.endsWith('/profile')) return {};
      const id = path.split('/').pop();
      return { canEdit: true, access: { actions: { coach: true } }, customer: { id, name: id === customerA ? '张校长' : '李校长' } };
    },
    openStream: async (path, { json, onChunk }) => {
      assert.equal(path, '/coach/chat');
      sends.push(json);
      onChunk(sse([
        ['meta', { customerId: json.customerId || null, conversationId: json.conversationId || 'new', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['answer', { messageId: 'a', text: '合成回答', refs: [], drafts: [] }], ['done', {}],
      ]));
    },
  });
  await settle();
  assert.equal(view.dataset.mode, 'reply');
  assert.ok(view.button('破冰') && view.button('约电话'));
  assert.equal(view.button('全产品报价'), undefined);
  const oldAsk = ask;
  view.byAria('业务知识库问答').click();
  await settle();
  assert.equal(view.dataset.mode, 'kb');
  assert.ok(view.button('全产品报价'));
  assert.equal(view.button('破冰'), undefined);
  await oldAsk('不应发送');
  assert.equal(sends.length, 0);
  view.byAria('聊单回复助手').click();
  await settle();
  assert.equal(view.querySelector('form'), undefined);
  view.byClass('mc-recent')[0].click();
  await settle();
  assert.match(view.textContent, /当前聊单客户：李校长/);
  const submit = async () => {
    const input = view.byClass('mc-input')[0];
    input.value = '继续问';
    input.dispatchEvent(new Event('input'));
    view.querySelector('form').dispatchEvent(new Event('submit'));
    await settle();
  };
  await submit();
  assert.equal(sends.at(-1).customerId, customerB);
  for (const [tab, item, excluded] of [['知识库问答', history[0], history[1]], ['聊单回复', history[1], history[0]]]) {
    view.byAria('历史对话').click();
    await settle();
    const dialog = body.querySelector('dialog');
    assert.match(dialog.textContent, /政策提问知识库.*破冰思路聊单张校长/);
    dialog.button(tab).click();
    assert.ok(!dialog.textContent.includes(excluded.title));
    dialog.byClass('mc-history-item')[0].click();
    await settle();
    assert.equal(view.dataset.mode, item.customerId ? 'reply' : 'kb');
    await submit();
    assert.equal(sends.at(-1).customerId, item.customerId || undefined);
    assert.equal(sends.at(-1).conversationId, item.conversationId);
  }
  view.byAria('业务知识库问答').click();
  focus();
  await settle();
  await ask('怎么自然地问预算？');
  assert.equal(sends.at(-1).customerId, customerA);
  assert.equal(sends.at(-1).conversationId, undefined);
});

test('H5 从档案切到知识库时取消客户详情，迟到的回包不能创建聊单会话', async t => {
  setupRichDom(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  let release, pending, view;
  const calls = [];
  coachStandalonePage({
    customerId: customerA, signal: ctrl.signal, show: node => { view = node; },
    request: async (path, { signal }) => {
      calls.push(path);
      if (path === '/customers/' + customerA) {
        pending = signal;
        return new Promise(resolve => { release = resolve; });
      }
      return { items: [] };
    },
  });
  assert.equal(view.dataset.mode, 'reply');
  view.byAria('业务知识库问答').click();
  assert.equal(pending.aborted, true);
  release({ customer: { id: customerA, name: '迟到客户' }, canEdit: true, access: { actions: { coach: true } } });
  await settle();
  assert.equal(view.dataset.mode, 'kb');
  assert.doesNotMatch(view.textContent, /迟到客户/);
  assert.deepEqual(calls, ['/customers/' + customerA, '/coach/suggestions']);
});
