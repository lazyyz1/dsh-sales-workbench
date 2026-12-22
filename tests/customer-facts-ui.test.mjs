import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import {
  createProfileReviewTracker,
  loadCustomerProfileWithFallback,
  profileChangeList,
  profileEntriesFor,
  profileMessageMatches, profileFindNoteEvent,
  profileIsReadOnly,
  profileMissingSummary,
  profilePartitionGroups,
  profilePortraitKeyFor,
  profileProgressSummary,
  profileVisibleCount,
  profileResolveEvidence,
} from '../mobile-client/src/profile-facts.js';
import { openSpeakerReview, speakerQuickConfirmModel } from '../mobile-client/src/speaker-review.js';
import { mountCallTranscript } from '../mobile-client/src/call-transcript.js';
import { renderFactsProfileError, renderFactsProfilePanel, renderGradeReviewHint } from '../mobile-client/src/profile-panel.js';
import { customerPage } from '../mobile-client/src/pages/customer.js';
import { sidebarPage } from '../mobile-client/src/pages/sidebar.js';
import { buildClient } from '../scripts/build-client.mjs';

const settle = () => new Promise(resolve => setTimeout(resolve, 25));

function makeDom(t) {
  class FakeNode {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.tag = tag.toLowerCase();
      this.children = [];
      this.attributes = {};
      this.dataset = {};
      this.listeners = {};
      this.className = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.open = false;
      this.scrollTop = 0;
      this.scrollHeight = 100;
      this.clientHeight = 100;
      this.clientWidth = 360;
      this.style = { setProperty() {}, removeProperty() {} };
      this.classList = {
        add: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) set.add(n);
          this.className = [...set].join(' ');
        },
        remove: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) set.delete(n);
          this.className = [...set].join(' ');
        },
        toggle: (name, force) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          const next = force !== undefined ? Boolean(force) : !set.has(name);
          if (next) set.add(name); else set.delete(name);
          this.className = [...set].join(' ');
          return next;
        },
        contains: name => this.className.split(/\s+/).includes(name),
      };
      if (this.tag === 'select') { this.options = []; this.selectedIndex = -1; }
    }
    get childNodes() { return this.children; }
    get childElementCount() { return this.children.filter(c => c instanceof FakeNode).length; }
    get isConnected() { return true; }
    get parentNode() { return this.parent || null; }
    get lastChild() { return this.children[this.children.length - 1] || null; }
    set textContent(text) { this.children = text == null || text === '' ? [] : [{ text: String(text) }]; }
    get textContent() { return this.children.map(c => c instanceof FakeNode ? c.textContent : String(c.text ?? '')).join(''); }
    append(...items) {
      for (const item of items) {
        if (item == null || item === false) continue;
        if (item instanceof FakeFragment) {
          this.append(...item.children);
          continue;
        }
        const n = typeof item === 'string' || typeof item === 'number' ? { text: String(item) } : item;
        n.parent = this;
        this.children.push(n);
      }
    }
    prepend(...items) {
      const list = [];
      for (const item of items) {
        if (item == null || item === false) continue;
        const n = typeof item === 'string' || typeof item === 'number' ? { text: String(item) } : item;
        n.parent = this;
        list.push(n);
      }
      this.children.unshift(...list);
    }
    replaceChildren(...items) { this.children = []; this.append(...items); }
    replaceWith(...items) {
      if (!this.parent) return;
      const idx = this.parent.children.indexOf(this);
      if (idx < 0) return;
      const list = items.map(item => {
        const n = typeof item === 'string' ? { text: item } : item;
        n.parent = this.parent;
        return n;
      });
      this.parent.children.splice(idx, 1, ...list);
    }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); }
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = String(v);
    }
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; }
    hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); }
    removeAttribute(k) {
      if (k.startsWith('data-')) delete this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())];
      delete this.attributes[k];
    }
    addEventListener(type, fn, opts) {
      (this.listeners[type] ??= []).push({ fn, once: Boolean(opts?.once) });
      if (opts?.signal) opts.signal.addEventListener('abort', () => this.removeEventListener(type, fn), { once: true });
    }
    removeEventListener(type, fn) {
      this.listeners[type] = (this.listeners[type] || []).filter(l => l.fn !== fn);
    }
    dispatchEvent(event = {}) {
      const type = event.type || '';
      event.target ??= this;
      event.currentTarget = this;
      event.preventDefault ??= () => { event.defaultPrevented = true; };
      event.stopPropagation ??= () => {};
      for (const l of [...(this.listeners[type] || [])]) {
        if (l.once) this.removeEventListener(type, l.fn);
        l.fn(event);
      }
      if (type === 'click' && typeof this.onclick === 'function') this.onclick(event);
      if (type === 'submit' && typeof this.onsubmit === 'function') this.onsubmit(event);
      return !event.defaultPrevented;
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click' });
    }
    focus() { doc.activeElement = this; }
    scrollIntoView() { this.scrolled = true; }
    getBoundingClientRect() { return { top: 0, bottom: 40, left: 0, right: 320, width: 320, height: 40 }; }
    showModal() { this.open = true; }
    close() { if (!this.open) return; this.open = false; this.dispatchEvent({ type: 'close' }); }
    pause() {}
    load() {}
    play() { return Promise.resolve(); }
    add(option) { option.owner = this; this.options.push(option); if (this.selectedIndex < 0) this.selectedIndex = 0; }
    get value() { return this.options ? this.options[this.selectedIndex]?.value ?? '' : this._value ?? ''; }
    set value(v) { if (this.options) this.selectedIndex = this.options.findIndex(o => o.value === v); else this._value = String(v ?? ''); }
    cloneNode() { return new FakeNode(this.tag); }
    closest(selector) {
      for (let cur = this; cur; cur = cur.parent) if (cur instanceof FakeNode && cur.matches(selector)) return cur;
      return null;
    }
    matches(selector) {
      return selector.split(',').some(part => {
        part = part.trim();
        const data = /^\[data-([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
        if (data) {
          const camel = data[1].replace(/-(\w)/g, (_, c) => c.toUpperCase());
          return data[2] === undefined ? camel in this.dataset : this.dataset[camel] === data[2];
        }
        const attr = /^\[([\w-]+)(?:="([^"]*)")?\]$/.exec(part);
        if (attr) return attr[2] === undefined ? this.hasAttribute(attr[1]) : this.getAttribute(attr[1]) === attr[2];
        if (part.startsWith('.')) return this.className.split(/\s+/).includes(part.slice(1));
        return this.tagName === part.toUpperCase();
      });
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = n => {
        for (const c of n.children || []) {
          if (c instanceof FakeNode) {
            if (c.matches(selector)) out.push(c);
            walk(c);
          }
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    allNodes() {
      const out = [];
      const walk = n => {
        for (const c of n.children || []) {
          if (c instanceof FakeNode) { out.push(c); walk(c); }
        }
      };
      walk(this);
      return out;
    }
    button(label) {
      return this.allNodes().find(n => n.tag === 'button' && !n.hidden && (n.textContent === label || n.textContent.includes(label)));
    }
  }
  class FakeFragment {
    constructor() { this.children = []; }
    append(...items) { this.children.push(...items); }
    cloneNode() { return new FakeFragment(); }
  }
  class FakeOption {
    constructor(text, value = text) { this.text = text; this.value = value; }
    remove() { const list = this.owner.options; list.splice(list.indexOf(this), 1); }
  }
  const body = new FakeNode('body');
  const notice = new FakeNode('div');
  notice.attributes.id = 'notice';
  body.append(notice);
  const doc = {
    body,
    hidden: false,
    visibilityState: 'visible',
    documentElement: new FakeNode('html'),
    createElement: tag => new FakeNode(tag),
    createElementNS: (_ns, tag) => new FakeNode(tag),
    createDocumentFragment: () => new FakeFragment(),
    getElementById: id => id === 'notice' ? notice : null,
    querySelector: sel => body.querySelector(sel),
    querySelectorAll: sel => body.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const winListeners = {};
  const win = {
    scrollTo() {},
    addEventListener(type, fn) { (winListeners[type] ??= []).push(fn); },
    removeEventListener(type, fn) { winListeners[type] = (winListeners[type] || []).filter(f => f !== fn); },
    dispatchEvent(e) { for (const fn of winListeners[e.type] || []) fn(e); },
    location: new URL('https://sales.test/sales/m/c/c1'),
  };
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    Option: globalThis.Option,
    history: globalThis.history,
    location: Object.getOwnPropertyDescriptor(globalThis, 'location'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    URLObj: URL.createObjectURL,
    URLRevoke: URL.revokeObjectURL,
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.Option = FakeOption;
  globalThis.history = { state: null, replaceState() {} };
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: win.location });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Chrome' } });
  URL.createObjectURL = () => 'blob:fake';
  URL.revokeObjectURL = () => {};
  t.after(() => {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.Option = prev.Option;
    globalThis.history = prev.history;
    if (prev.location) Object.defineProperty(globalThis, 'location', prev.location);
    if (prev.navigator) Object.defineProperty(globalThis, 'navigator', prev.navigator);
    URL.createObjectURL = prev.URLObj;
    URL.revokeObjectURL = prev.URLRevoke;
  });
  return { doc, body, notice, win, FakeNode };
}

function sampleProfile(overrides = {}) {
  return {
    id: 'WECOM-0123456789abcdef01234567',
    version: 'fact-v1',
    progress: { total: 5, done: 3, pending: 0, failed: 2, review: 2, complete: false },
    changes: [
      { field: 'region', id: 'old-r', before: 'confirmed', after: null, value: '杭州' },
      { field: 'region', id: 'new-r', before: null, after: 'confirmed', value: '苏州' },
      { field: 'needs', id: 'n1', before: null, after: 'confirmed', value: '想提升暑期招生' },
      { field: 'competitor', id: 'c1', before: 'confirmed', after: null, value: '蓝鲸系统' },
      { field: 'business', id: 'b1', before: null, after: 'candidate', value: '少儿编程' },
    ],
    grade: {
      grade: 'C',
      nonTarget: true,
      reviewHint: { label: '建议复核', reason: '客户方其他人的身份线索与当前判断不一致，请核对原文。', evidenceId: 'recording:rec-9:50' },
    },
    groups: {
      identity: {
        customerName: { label: '客户自报姓名', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
        role: { label: '职务', value: '校长', state: 'value', manual: false, items: [
          { id: 'r1', field: 'role', value: '校长', excerpt: '我是校区校长', actor: '客户', at: '2026-12-20T01:00:00Z', origin: 'chat', evidenceId: 'msg-10', location: { messageId: 'msg-10' }, state: 'confirmed' },
        ], candidates: [] },
        company: { label: '公司／机构', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
        region: { label: '机构所在地', value: '苏州', state: 'value', manual: false, items: [
          { id: 'reg-3', field: 'region', value: '苏州', excerpt: '现在搬到苏州园区', actor: '客户', at: '2026-12-20T05:00:00Z', origin: 'chat', evidenceId: 'msg-30', location: { messageId: 'msg-30' }, state: 'confirmed' },
          { id: 'reg-2', field: 'region', value: '南京', excerpt: '之前在南京开过分校', actor: '客户', at: '2026-12-20T04:00:00Z', origin: 'recording', evidenceId: 'recording:rec-1:2', sourceVersion: 1, location: { recordingId: 'rec-1', turnIndex: 2 }, state: 'confirmed' },
          { id: 'reg-1', field: 'region', value: '杭州', excerpt: '老校在杭州', actor: '客户', at: '2026-12-20T02:00:00Z', origin: 'chat', evidenceId: 'msg-5', location: { messageId: 'msg-5' }, state: 'confirmed' },
        ], candidates: [
          { id: 'cand-reg', field: 'region', value: '无锡', excerpt: '听说无锡也在筹备', actor: '销售转述', at: '2026-12-20T06:00:00Z', origin: 'note', evidenceId: 'ev-note-1', location: { eventId: 'ev-note-1' }, state: 'candidate' },
        ] },
        business: { label: '客户业务场景', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
        scale: { label: '机构规模', value: '200名学员', state: 'value', manual: false, legacy: true, items: [
          { id: 'sc-1', field: 'scale', value: '200名学员', excerpt: '我们有200名学员', actor: '客户', at: '2026-12-19T02:00:00Z', origin: 'chat', evidenceId: 'msg-1', location: { messageId: 'msg-1' }, state: 'confirmed', legacy: true },
        ], candidates: [] },
        annualRevenue: { restricted: true },
      },
      needs: {
        needs: { label: '核心需求', value: '想提升暑期招生', state: 'value', manual: false, items: [
          { id: 'need-1', field: 'needs', value: '想提升暑期招生', excerpt: '主要想提升暑期招生', actor: '客户', at: '2026-12-20T03:00:00Z', origin: 'markdown', evidenceId: 'recording:md-2:30', sourceVersion: 0, location: { recordingId: 'md-2', turnIndex: 30 }, state: 'confirmed' },
        ], candidates: [] },
        focus: { label: '关注方向', value: 'AI 招生', state: 'value', manual: true, at: '2026-12-20T07:00:00Z', items: [], candidates: [] },
        inquiry: { label: '咨询重点', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
        material: { label: '资料跟进', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
        purchaseClue: { label: '购买线索', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
      },
      obstacles: {
        concerns: { label: '关键顾虑', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
        budget: { restricted: true },
        decision: { label: '决策关系', value: '', state: 'unknown', manual: false, items: [], candidates: [
          { id: 'cand-dec', field: 'decision', value: '合伙人一起定', excerpt: '得和合伙人商量拍板', actor: 'MD 转述', at: '2026-12-20T05:30:00Z', origin: 'markdown', evidenceId: 'recording:md-2:5', location: { recordingId: 'md-2', turnIndex: 5 }, state: 'candidate' },
        ] },
        competitor: { label: '正在用的竞品', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
      },
      followup: {
        contact: { label: '联系限制', value: '只看微信文字', state: 'value', manual: false, items: [
          { id: 'ct-1', field: 'contact', value: '只看微信文字', excerpt: '平时上课只看微信文字', actor: '客户', at: '2026-12-20T02:30:00Z', origin: 'chat', evidenceId: 'msg-8', location: { messageId: 'msg-8' }, state: 'confirmed' },
        ], candidates: [] },
        agreement: { label: '沟通约定线索', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
        salesAction: { label: '销售待办', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
        customerAction: { label: '客户待办', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
        missing: { label: '待补信息', value: '', state: 'unknown', manual: false, items: [], candidates: [] },
      },
    },
    ...overrides,
  };
}

test('灰度与回退：404 静默回退到旧 6 维 /portrait；5xx 与网络错误不回退且暴露重试', async () => {
  const calls = [];
  const res404 = await loadCustomerProfileWithFallback({
    id: 'c1',
    signal: new AbortController().signal,
    request: async path => {
      calls.push(path);
      if (path.endsWith('/profile')) throw Object.assign(new Error('not found'), { status: 404, code: 'CUSTOMER_NOT_FOUND' });
      return { version: 'p1', fields: { city: { label: '所在城市', value: '杭州' } }, summary: '杭州' };
    },
  });
  assert.equal(res404.mode, 'legacy');
  assert.equal(res404.portrait.version, 'p1');
  assert.deepEqual(calls, ['/customers/c1/profile', '/customers/c1/portrait']);

  const calls500 = [];
  const res500 = await loadCustomerProfileWithFallback({
    id: 'c1',
    signal: new AbortController().signal,
    request: async path => {
      calls500.push(path);
      throw Object.assign(new Error('服务暂时不可用'), { status: 503 });
    },
  });
  assert.equal(res500.mode, 'error');
  assert.equal(res500.error.status, 503);
  assert.deepEqual(calls500, ['/customers/c1/profile'], '5xx 严禁回退请求 /portrait');

  const callsNet = [];
  const resNet = await loadCustomerProfileWithFallback({
    id: 'c1',
    signal: new AbortController().signal,
    request: async path => {
      callsNet.push(path);
      throw Object.assign(new Error('网络连接失败'), { status: 0, code: 'NETWORK_ERROR' });
    },
  });
  assert.equal(resNet.mode, 'error');
  assert.deepEqual(callsNet, ['/customers/c1/profile'], '网络错误严禁回退请求 /portrait');
});

test('切客户与中止：请求中止与客户编号错配的迟到响应均被丢弃', async () => {
  const ctrl = new AbortController();
  const pending = loadCustomerProfileWithFallback({
    id: 'cust-A',
    signal: ctrl.signal,
    request: (_path, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'PAGE_LEFT' })));
    }),
  });
  ctrl.abort();
  assert.deepEqual(await pending, { mode: 'aborted' });

  const mismatch = await loadCustomerProfileWithFallback({
    id: 'cust-B',
    signal: new AbortController().signal,
    request: async () => sampleProfile({ id: 'cust-A' }),
  });
  assert.deepEqual(mismatch, { mode: 'aborted' }, '迟到的另一位客户响应不得写入当前客户');
});

test('四组画像纯逻辑：进度严禁未完成标已整理完、变化配对改口、空字段折叠、受限与 legacy、portrait 键映射', () => {
  const p = sampleProfile();
  const prog = profileProgressSummary(p.progress);
  assert.equal(prog.organizeText, '已整理 3/5 段');
  assert.equal(prog.failedText, '2 段没整理成功');
  assert.equal(prog.reviewText, '待核 2 条');
  assert.doesNotMatch(prog.organizeText, /已整理完/);

  // 即使 done === total，只要 complete === false 就不能出现「已整理完」
  const notDoneYet = profileProgressSummary({ total: 5, done: 5, pending: 0, failed: 0, review: 0, complete: false });
  assert.equal(notDoneYet.organizeText, '已整理 5/5 段');
  assert.doesNotMatch(notDoneYet.organizeText, /已整理完/);

  const done = profileProgressSummary({ total: 5, done: 5, pending: 0, failed: 0, review: 1, complete: true });
  assert.match(done.organizeText, /已整理完/);
  assert.equal(done.reviewText, '待核 1 条');

  const changes = profileChangeList(p.changes, p.groups);
  assert.equal(changes.length, 4);
  assert.equal(changes[0].kind, '改口');
  assert.match(changes[0].text, /机构所在地：杭州 → 苏州/);
  assert.ok(changes.some(c => c.kind === '新增' && c.text.includes('想提升暑期招生')));
  assert.ok(changes.some(c => c.kind === '失效' && c.text.includes('蓝鲸系统')));

  const part = profilePartitionGroups(p.groups);
  assert.deepEqual(part.groups.map(g => g.title), ['他是谁', '他要什么', '卡在哪', '怎么跟']);
  assert.ok(part.missing.some(m => m.key === 'company'));
  assert.ok(part.missing.every(m => m.key !== 'budget' && m.key !== 'annualRevenue'));
  assert.match(profileMissingSummary(part.missing, 4), /^还缺：.*…$/);

  const regionEntries = profileEntriesFor(p.groups.identity.region);
  assert.equal(regionEntries.length, 4);
  assert.equal(regionEntries[0].badge, '待核');
  assert.equal(regionEntries[0].value, '无锡');
  assert.equal(regionEntries[1].value, '苏州');

  assert.equal(profilePortraitKeyFor('region'), 'city');
  assert.equal(profilePortraitKeyFor('decision'), 'decision');
  assert.equal(profilePortraitKeyFor('competitor'), null, '/portrait 不支持的字段返回 null');
  assert.equal(profilePortraitKeyFor('budget'), null);

  assert.equal(profileIsReadOnly({ detail: { canEdit: true, readOnly: false } }), false);
  assert.equal(profileIsReadOnly({ detail: { readOnly: true } }), true);
  assert.equal(profileIsReadOnly({ detail: { canEdit: false } }), true);
  assert.equal(profileIsReadOnly({ detail: { canEdit: true }, bossViewer: true }), true);
  assert.equal(profileIsReadOnly({ profile: { canEdit: false } }), true);
});

test('requestId 跟踪器：网络重试沿用同一个 requestId，完成或 409 清理后生成新 requestId', () => {
  let seq = 0;
  const tracker = createProfileReviewTracker(() => 'req-' + (++seq));
  const id1 = tracker.requestIdFor('v1', 'cand-1', 'accept');
  const id1Retry = tracker.requestIdFor('v1', 'cand-1', 'accept');
  assert.equal(id1, 'req-1');
  assert.equal(id1Retry, 'req-1', '重试必须复用同一个 requestId');
  const otherDecision = tracker.requestIdFor('v1', 'cand-1', 'reject');
  assert.equal(otherDecision, 'req-2');
  tracker.complete('v1', 'cand-1', 'accept');
  assert.equal(tracker.requestIdFor('v1', 'cand-1', 'accept'), 'req-3');
});

test('手机端四组组件：四组渲染、最新 2 条与展开、受限/legacy/待核/人工、空字段折叠、变化无数据时不占位、只读与 XSS', t => {
  makeDom(t);
  const p = sampleProfile();
  const xss = '<img src=x onerror="alert(1)"><script>evil()</script>';
  p.groups.identity.role.items[0].value = xss;
  p.groups.identity.role.items[0].excerpt = xss;
  p.groups.identity.role.label = '职务 ' + xss;

  let expandedMissing = false;
  const expandedFields = new Set();
  const renderPanel = (extra = {}) => renderFactsProfilePanel({
    profile: p,
    readOnly: false,
    canEditPortrait: true,
    expandedFields,
    expandedChanges: false,
    expandedMissing,
    onToggleField: k => { if (expandedFields.has(k)) expandedFields.delete(k); else expandedFields.add(k); },
    onToggleChanges() {},
    onToggleMissing: () => { expandedMissing = !expandedMissing; },
    onReview() {},
    onEditField() {},
    onRestoreField() {},
    onAskGap() {},
    onInspectField() {},
    onLocateEvidence() {},
    ...extra,
  });

  const panel = renderPanel();
  const full = panel.textContent;
  for (const text of ['他是谁', '他要什么', '卡在哪', '怎么跟', '已整理 3/5 段', '2 段没整理成功', '待核 2 条',
    '这次变了什么', '改口', '机构所在地：杭州 → 苏州', '旧画像', '人工', '已确认', '待核', '仅负责人和老板可见', '销售转述', '还缺：']) {
    assert.ok(full.includes(text), '应包含：' + text);
  }
  assert.doesNotMatch(full, /已整理完/);
  assert.doesNotMatch(full, /未填写/);

  // XSS：原文字符串作为纯文本节点存在，绝不生成 <img> 或 <script> 元素
  assert.ok(full.includes(xss));
  assert.equal(panel.querySelectorAll('script').length, 0);
  assert.equal(panel.querySelectorAll('img').length, 0);

  // 每个字段默认最多先显示最新 2 条（region 有 4 条 -> 显示 2 条 + 展开其余 2 条）
  const regionField = panel.querySelector('[data-field="region"]');
  assert.equal(regionField.querySelectorAll('.facts-entry').length, 2);
  assert.ok(regionField.textContent.includes('展开其余 2 条'));
  expandedFields.add('region');
  assert.equal(renderPanel().querySelector('[data-field="region"]').querySelectorAll('.facts-entry').length, 4);

  // 受限字段无编辑或确认按钮
  const budgetField = panel.querySelector('[data-field="budget"]');
  assert.ok(budgetField.textContent.includes('预算'));
  assert.ok(budgetField.textContent.includes('仅负责人和老板可见'));
  assert.equal(budgetField.querySelectorAll('button').length, 0);

  // /portrait 不支持的字段（如 role）无编辑按钮，支持的字段（如 region）有编辑按钮
  assert.equal(panel.querySelector('[data-field="role"]').querySelector('[aria-label^="编辑"]'), null);
  assert.ok(panel.querySelector('[data-field="region"]').querySelector('[aria-label="编辑机构所在地"]'));

  // 展开空字段：支持 /portrait 的显示「填写」与「问军师」，不支持的只显示「问军师」
  expandedMissing = true;
  const expandedPanel = renderPanel();
  const missingItems = expandedPanel.querySelectorAll('.facts-missing-item');
  const bizItem = missingItems.find(n => n.textContent.includes('客户业务场景'));
  const compItem = missingItems.find(n => n.textContent.includes('正在用的竞品'));
  assert.ok(bizItem.button('填写'));
  assert.ok(bizItem.button('问军师'));
  assert.equal(compItem.button('填写'), undefined, '/portrait 不支持的空字段不提供填写按钮');
  assert.ok(compItem.button('问军师'));

  // 没有变化时「这次变了什么」不占位
  const noChanges = renderPanel({ profile: { ...p, changes: [] } });
  assert.equal(noChanges.querySelector('.facts-changes'), null);

  // 只读态：无确认、不对、编辑、还原、填写、问军师按钮
  const ro = renderPanel({ readOnly: true, canEditPortrait: false, onAskGap: null });
  for (const forbidden of ['确认', '不对', '还原', '填写', '问军师']) {
    assert.equal(ro.allNodes().some(n => n.tag === 'button' && n.textContent === forbidden), false, '只读不应出现：' + forbidden);
  }
  assert.equal(ro.querySelector('[aria-label^="编辑"]'), null);

  // 错误态不展示旧画像，只展示错误与重试
  let retried = 0;
  const errNode = renderFactsProfileError(new Error('服务繁忙'), () => { retried += 1; });
  assert.match(errNode.textContent, /服务繁忙/);
  errNode.button('重试').click();
  assert.equal(retried, 1);

  // reviewHint 展示在评级旁，点开看原文，不改评级
  let located = null;
  const hintNode = renderGradeReviewHint(p.grade.reviewHint, item => { located = item; });
  assert.ok(hintNode.textContent.includes('建议复核'));
  assert.ok(hintNode.textContent.includes('身份线索'));
  hintNode.click();
  assert.equal(located.evidenceId, 'recording:rec-9:50');
});

test('手机端客户页：待核确认+网络重试复用 requestId+409 刷新不自动重提+转述原样显示+只读/老板无写入口+原文分页定位', async t => {
  const { body, notice } = makeDom(t);
  const cid = 'WECOM-0123456789abcdef01234567';
  const calls = [];
  let profile = sampleProfile({ id: cid });
  let reviewMode = 'network-fail-once';
  let firstReqId = null;

  const pageCtrl = new AbortController();
  t.after(() => pageCtrl.abort());
  let view;

  const request = async (path, opts = {}) => {
    calls.push({ path, method: opts.method || 'GET', json: opts.json });
    if (path === '/customers/' + cid) {
      return {
        version: 3, canEdit: true, readOnly: false,
        access: { actions: { quickNote: true, portrait: true, crm: true, coach: true, uploadRecording: true, uploadScreenshot: true, confirmScreenshot: true } },
        customer: {
          id: cid, name: '张校长', ownerId: 'seller-1', stage: 'contacting',
          grade: { grade: 'C', nonTarget: true }, actionBucket: { bucket: 'P1_DUE', reason: 'follow_due' },
          events: [{ id: 'ev-note-1', type: 'follow', source: 'note', at: '2026-12-20T06:00:00Z', text: '听说无锡也在筹备', actor: '销售甲' }],
        },
      };
    }
    if (path === '/customers/' + cid + '/profile') return structuredClone(profile);
    if (path === '/customers/' + cid + '/profile/review') {
      if (reviewMode === 'network-fail-once') {
        reviewMode = 'accept-ok';
        firstReqId = opts.json.requestId;
        throw Object.assign(new Error('网络连接失败'), { code: 'NETWORK_ERROR', status: 0 });
      }
      if (reviewMode === 'accept-ok') {
        assert.equal(opts.json.requestId, firstReqId, '网络重试必须提交同一个 requestId');
        // 确认的是销售转述，服务端保留 actor = '销售转述'，不能写成客户本人
        profile = structuredClone(profile);
        profile.version = 'fact-v2';
        const accepted = { ...profile.groups.identity.region.candidates[0], state: 'confirmed', actor: '销售转述', eligible: false };
        profile.groups.identity.region.candidates = [];
        profile.groups.identity.region.items.unshift(accepted);
        profile.progress.review = 1;
        return structuredClone(profile);
      }
      if (reviewMode === 'conflict-409') {
        reviewMode = 'idle';
        profile = structuredClone(profile);
        profile.version = 'fact-v3';
        throw Object.assign(new Error('版本冲突'), { status: 409, code: 'VERSION_CONFLICT' });
      }
    }
    if (path.startsWith('/customers/' + cid + '/followups/transcript')) {
      const u = new URL('https://x.test' + path);
      const recId = u.searchParams.get('recordingId');
      const offset = Number(u.searchParams.get('offset') || 0);
      const total = 60;
      const lines = Array.from({ length: Math.min(24, total - offset) }, (_, i) => ({
        index: offset + i, text: '转写第 ' + (offset + i + 1) + ' 句', speaker: '客户', startSec: offset + i, endSec: offset + i + 1,
      }));
      return { recordingId: recId, state: 'ready', version: 2, occurredAt: '2026-12-20T01:00:00Z', duration: 60, lines, total, pageSize: 24, nextOffset: offset + 24 < total ? offset + 24 : null, pageStarts: [0, 24, 48], asrConfigured: true, canReview: true };
    }
    if (path.startsWith('/customers/' + cid + '/evidence')) {
      const u = new URL('https://x.test' + path);
      const cursor = u.searchParams.get('cursor');
      if (!cursor) {
        return {
          messages: [{ id: 'msg-99', direction: 'incoming', content: '最新一句', source: 'screenshot_vlm', occurredAt: '2026-12-20T07:00:00Z' }],
          recordings: [{ recordingId: 'rec-9', state: 'ready', speakerReviewPending: true, occurredAt: '2026-12-20T01:00:00Z' }],
          nextCursor: 'p2', coverage: 'covered',
        };
      }
      return {
        messages: [{ id: 'msg-30', direction: 'incoming', content: '现在搬到苏州园区', source: 'screenshot_vlm', occurredAt: '2026-12-20T05:00:00Z' }],
        recordings: [], nextCursor: null, coverage: 'covered',
      };
    }
    if (path.endsWith('/followups')) return { serverNow: '2026-12-20T08:00:00Z', canEdit: true, items: [] };
    if (path === '/tags/suggestions') return { customHot: [], productTags: [] };
    return {};
  };

  customerPage({ id: cid, request, signal: pageCtrl.signal, show: node => { view = node; }, back() {}, person: { id: 'seller-1', name: '销售甲' } });
  await settle(); await settle();

  // 评级旁出现 reviewHint，点击定位到 rec-9 的第 50 段（需要翻到 offset=48 那一页！）
  const hintBtn = view.querySelector('.facts-grade-hint');
  assert.ok(hintBtn);
  assert.match(hintBtn.textContent, /建议复核/);
  hintBtn.click();
  await settle(); await settle();
  const transcriptCalls = calls.filter(c => c.path.includes('/followups/transcript'));
  assert.ok(transcriptCalls.some(c => c.path.includes('recordingId=rec-9') && c.path.includes('offset=48') && c.path.includes('version=2')),
    '无预设 transcriptVersion 时应先读版本再翻页到 turnIndex=50 所在页（offset=48）');
  const openTranscriptDialog = body.querySelectorAll('dialog').find(d => d.open && d.querySelector('[data-index="50"]'));
  assert.ok(openTranscriptDialog, '应高亮并定位第 50 段（data-index="50"）');
  assert.ok(openTranscriptDialog.querySelector('[data-index="50"]').className.includes('ct-selected'));
  openTranscriptDialog.close();

  // 打开「画像与计划」抽屉并测试待核确认 -> 网络失败 -> 点重试复用 requestId -> 确认后转述仍显示「销售转述」
  view.querySelector('[aria-label="画像与计划"]').click();
  await settle();
  const drawer = body.querySelectorAll('dialog').find(d => d.open && d.querySelector('.facts-profile'));
  assert.ok(drawer);
  const regField = drawer.querySelector('[data-field="region"]');
  regField.button('确认').click();
  await settle();
  assert.ok(firstReqId);
  assert.match(drawer.textContent, /重试/);
  drawer.querySelector('.facts-notice').button('重试').click();
  await settle();
  assert.match(drawer.querySelector('[data-field="region"]').textContent, /销售转述/, '确认的是转述时必须保留原说话人，不写成客户本人');

  // 测试 409：刷新画像，提示重新核对，绝不自动重提第二次 review
  reviewMode = 'conflict-409';
  const beforeReviews = calls.filter(c => c.path.endsWith('/profile/review')).length;
  drawer.querySelector('[data-field="decision"]').button('确认').click();
  await settle(); await settle();
  const afterReviews = calls.filter(c => c.path.endsWith('/profile/review')).length;
  assert.equal(afterReviews, beforeReviews + 1, '409 后绝不自动重提');
  assert.match(drawer.textContent, /画像刚有变化，已刷新，请重新核对/);

  // 测试 note 原文定位（无锡来自 ev-note-1）
  const regionEntries = drawer.querySelector('[data-field="region"]').querySelectorAll('.facts-entry');
  assert.match(regionEntries[0].textContent, /无锡/);
  regionEntries[0].button('看原文').click();
  await settle();
  const spottedNote = view.querySelector('[data-note-id="ev-note-1"]');
  assert.ok(spottedNote && spottedNote.className.includes('spotlight'), 'note 应定位并高亮对应速记');

  // 测试 chat 原文分页定位（苏州来自 msg-30，在第二页 cursor=p2）
  view.querySelector('[aria-label="画像与计划"]').click();
  await settle();
  const drawer2 = body.querySelectorAll('dialog').find(d => d.open && d.querySelector('.facts-profile'));
  const suzhouEntry = drawer2.querySelector('[data-field="region"]').querySelectorAll('.facts-entry')[1];
  assert.match(suzhouEntry.textContent, /苏州/);
  suzhouEntry.button('看原文').click();
  await settle(); await settle();
  assert.ok(calls.some(c => c.path.includes('cursor=p2')));
  const spotted = view.querySelector('[data-evidence-id="msg-30"]');
  assert.ok(spotted && spotted.className.includes('spotlight'));

  // 测试缺失原文不报错并友好提示
  view.querySelector('[aria-label="画像与计划"]').click();
  await settle();
  const drawer3 = body.querySelectorAll('dialog').find(d => d.open && d.querySelector('.facts-profile'));
  drawer3.querySelector('[data-field="role"]').button('看原文').click();
  await settle(); await settle();
  assert.match(notice.textContent, /已不存在|已撤回/);

  // 测试 404 回退到旧 6 维画像，以及 5xx 不回退
  const ctrl404 = new AbortController();
  t.after(() => ctrl404.abort());
  let view404;
  customerPage({
    id: cid, signal: ctrl404.signal, show: node => { view404 = node; }, back() {},
    request: async path => {
      if (path === '/customers/' + cid) {
        return { version: 1, canEdit: true, customer: { id: cid, name: '旧客', ownerId: 'seller-1', stage: 'new', grade: { grade: 'B' }, actionBucket: { bucket: 'P1_DUE', reason: 'follow_due' }, events: [] } };
      }
      if (path === '/customers/' + cid + '/profile') throw Object.assign(new Error('404'), { status: 404 });
      if (path === '/customers/' + cid + '/portrait') return { version: 'old-v1', summary: '杭州 · 英语', fields: { city: { label: '所在城市', value: '杭州' } } };
      if (path.endsWith('/followups')) return { serverNow: '2026-12-20T08:00:00Z', canEdit: true, profile: { city: '杭州' }, items: [] };
      if (path.startsWith('/customers/' + cid + '/evidence')) return { messages: [], recordings: [], nextCursor: null, coverage: 'none' };
      return {};
    },
  });
  await settle(); await settle();
  view404.querySelector('[aria-label="画像与计划"]').click();
  await settle();
  const oldDrawer = body.querySelectorAll('dialog').filter(d => d.open).at(-1);
  assert.match(oldDrawer.textContent, /6 维客户画像/);
  assert.match(oldDrawer.textContent, /杭州/);
  oldDrawer.close();

  const ctrl500 = new AbortController();
  t.after(() => ctrl500.abort());
  let view500;
  let portraitCalledOn500 = false;
  customerPage({
    id: cid, signal: ctrl500.signal, show: node => { view500 = node; }, back() {},
    request: async path => {
      if (path === '/customers/' + cid) {
        return { version: 1, canEdit: true, customer: { id: cid, name: '故障客', ownerId: 'seller-1', stage: 'new', grade: { grade: 'B' }, actionBucket: { bucket: 'P1_DUE', reason: 'follow_due' }, events: [] } };
      }
      if (path === '/customers/' + cid + '/profile') throw Object.assign(new Error('服务 500'), { status: 500 });
      if (path === '/customers/' + cid + '/portrait') { portraitCalledOn500 = true; return {}; }
      if (path.endsWith('/followups')) return { serverNow: '2026-12-20T08:00:00Z', canEdit: true, profile: { city: '旧城市' }, items: [] };
      if (path.startsWith('/customers/' + cid + '/evidence')) return { messages: [], recordings: [], nextCursor: null, coverage: 'none' };
      return {};
    },
  });
  await settle(); await settle();
  assert.equal(portraitCalledOn500, false, '5xx 不得回退调用 /portrait');
  view500.querySelector('[aria-label="画像与计划"]').click();
  await settle();
  const errDrawer = body.querySelectorAll('dialog').filter(d => d.open).at(-1);
  assert.match(errDrawer.textContent, /服务 500/);
  assert.ok(errDrawer.button('重试'));
  assert.doesNotMatch(errDrawer.textContent, /旧城市|6 维客户画像/);
  errDrawer.close();

  // 测试老板/同事只读视角：无确认、无编辑、无说话人核对按钮
  const roCtrl = new AbortController();
  t.after(() => roCtrl.abort());
  let roView;
  customerPage({
    id: cid, bossViewer: true, signal: roCtrl.signal, show: node => { roView = node; }, back() {},
    request: async path => {
      if (path === '/customers/' + cid) {
        return {
          version: 3, canEdit: false, readOnly: true,
          access: { actions: { quickNote: false, portrait: false, crm: false, coach: false, uploadRecording: false } },
          customer: { id: cid, name: '张校长', ownerId: 'seller-1', ownerName: '销售甲', readOnly: true, canEdit: false, stage: 'contacting', grade: { grade: 'A' }, actionBucket: { bucket: 'P1_DUE', reason: 'follow_due' }, events: [] },
        };
      }
      if (path === '/customers/' + cid + '/profile') return sampleProfile({ id: cid });
      if (path.startsWith('/customers/' + cid + '/evidence')) {
        return { messages: [], recordings: [{ recordingId: 'rec-9', state: 'ready', speakerReviewPending: true, occurredAt: '2026-12-20T01:00:00Z' }], nextCursor: null, coverage: 'covered' };
      }
      if (path.endsWith('/followups')) return { serverNow: '2026-12-20T08:00:00Z', canEdit: false, items: [] };
      return {};
    },
  });
  await settle(); await settle();
  assert.doesNotMatch(roView.textContent, /核对发言人/, '只读客户聊天流不得显示核对发言人按钮');
  roView.querySelector('[aria-label="画像与计划"]').click();
  await settle();
  const roDrawer = body.querySelectorAll('dialog').filter(d => d.open && d.querySelector('.facts-profile')).at(-1);
  assert.equal(roDrawer.button('确认'), undefined);
  assert.equal(roDrawer.button('不对'), undefined);
  assert.equal(roDrawer.querySelector('[aria-label^="编辑"]'), null);
});

test('企微侧栏：灰度四组、5xx 不回退可重试、切客迟到响应丢弃与 404 回退', async t => {
  makeDom(t);
  const cidA = 'WECOM-aaaaaaaaaaaaaaaaaaaaaaaa';
  const cidB = 'WECOM-bbbbbbbbbbbbbbbbbbbbbbbb';
  let resolveSlowA;
  let failProfile = true;

  const ctrlA = new AbortController();
  t.after(() => ctrlA.abort());
  let viewA;
  sidebarPage({
    signal: ctrlA.signal,
    url: new URL('https://sales.test/sales/m/sidebar?corpId=c&externalId=extA'),
    currentToken: () => 'tok',
    show: node => { viewA = node; },
    openStream: async () => {},
    request: async path => {
      if (path.startsWith('/customers/by-external')) return { version: 1, canEdit: true, customer: { id: cidA, name: '客户A', canEdit: true, stage: 'contacting', grade: { grade: 'A' } } };
      if (path === '/customers/' + cidA + '/profile') {
        if (failProfile) {
          failProfile = false;
          throw Object.assign(new Error('后端 502'), { status: 502 });
        }
        return sampleProfile({ id: cidA });
      }
      if (path.endsWith('/portrait')) throw new Error('5xx 时绝不能回退调用 /portrait');
      if (path.endsWith('/followups')) return { serverNow: '2026-12-20T08:00:00Z', canEdit: true, items: [] };
      if (path.startsWith('/coach/suggestions')) return { items: [] };
      return {};
    },
  });
  await settle(); await settle();
  viewA.button('画像与速记').click();
  assert.match(viewA.textContent, /后端 502/);
  assert.doesNotMatch(viewA.textContent, /6 维客户画像/);
  viewA.querySelector('.facts-profile-error').button('重试').click();
  await settle(); await settle();
  assert.match(viewA.textContent, /他是谁/);
  assert.match(viewA.textContent, /已整理 3\/5 段/);
  ctrlA.abort();

  // 切客中止：打开客户 A 时 profile 挂起，随后切客销毁 A 并打开 B，A 迟到回包不得写进 B
  const ctrl1 = new AbortController();
  const ctrl2 = new AbortController();
  t.after(() => { ctrl1.abort(); ctrl2.abort(); });
  let latestView;
  sidebarPage({
    signal: ctrl1.signal,
    url: new URL('https://sales.test/sales/m/sidebar?corpId=c&externalId=extA'),
    currentToken: () => 'tok',
    show: node => { latestView = node; },
    openStream: async () => {},
    request: async path => {
      if (path.startsWith('/customers/by-external')) return { version: 1, canEdit: true, customer: { id: cidA, name: '客户A', canEdit: true, stage: 'new', grade: { grade: 'B' } } };
      if (path === '/customers/' + cidA + '/profile') return new Promise(resolve => { resolveSlowA = resolve; });
      if (path.endsWith('/followups')) return { serverNow: '2026-12-20T08:00:00Z', canEdit: true, items: [] };
      if (path.startsWith('/coach/suggestions')) return { items: [] };
      return {};
    },
  });
  await settle();
  ctrl1.abort();
  sidebarPage({
    signal: ctrl2.signal,
    url: new URL('https://sales.test/sales/m/sidebar?corpId=c&externalId=extB'),
    currentToken: () => 'tok',
    show: node => { latestView = node; },
    openStream: async () => {},
    request: async path => {
      if (path.startsWith('/customers/by-external')) return { version: 1, canEdit: true, customer: { id: cidB, name: '客户B', canEdit: true, stage: 'new', grade: { grade: 'B' } } };
      if (path === '/customers/' + cidB + '/profile') throw Object.assign(new Error('404'), { status: 404 });
      if (path === '/customers/' + cidB + '/portrait') return { version: 'pB', fields: { city: { label: '所在城市', value: '成都' } } };
      if (path.endsWith('/followups')) return { serverNow: '2026-12-20T08:00:00Z', canEdit: true, items: [] };
      if (path.startsWith('/coach/suggestions')) return { items: [] };
      return {};
    },
  });
  await settle(); await settle();
  resolveSlowA(sampleProfile({ id: cidA }));
  await settle();
  latestView.button('画像与速记').click();
  assert.match(latestView.textContent, /6 维客户画像/);
  assert.match(latestView.textContent, /成都/);
  assert.doesNotMatch(latestView.textContent, /苏州/, 'A 客户迟到的四组响应绝不能污染 B 客户');
});

test('聊天原文定位认得截图前缀和旧采集来源编号，不误配其他消息', () => {
  const shot = { id: 'wang-m74' }, legacy = { id: 'ev-9', nativeId: 'native-9' };
  for (const id of ['wang-m74', 'shot-wang-m74']) assert.equal(profileMessageMatches(shot, id), true);
  for (const id of ['ev-9', 'native-9']) assert.equal(profileMessageMatches(legacy, id), true);
  for (const id of ['wang-m7', 'shot-', '', null, undefined]) assert.equal(profileMessageMatches(shot, id), false);
  assert.equal(profileMessageMatches({}, 'undefined'), false);
});

test('说话人一键确认出现条件与交互：AI 分好时首屏结论+样例+确认无误+有不对的，例外保持原流程', async t => {
  const { body } = makeDom(t);
  const cleanLines = [
    { label: '发言人 1', name: '发言人 1', side: '我方', job: '', scene: '客户沟通', primary: false, text: '您好，我是课程顾问小周。' },
    { label: '发言人 2', name: '发言人 2', side: '客户方', job: '', scene: '客户沟通', primary: false, text: '你好，我们机构在苏州，有两百多学员。' },
    { label: '发言人 1', name: '发言人 1', side: '我方', job: '', scene: '客户沟通', primary: false, text: '您主要想解决招生还是排课问题？' },
    { label: '发言人 2', name: '发言人 2', side: '客户方', job: '', scene: '客户沟通', primary: false, text: '主要想提升暑期招生转化。' },
  ];
  const basePreview = { mode: 'model', document: false, recordingId: 'rec-1', token: 'tk-1', version: 3, lines: cleanLines, contacts: [] };

  // 1. 满足全部条件 -> 给出结论与样例
  const quick = speakerQuickConfirmModel(basePreview, cleanLines);
  assert.ok(quick);
  assert.equal(quick.headline, '发言人 1 是销售，发言人 2 是客户本人');
  assert.equal(speakerQuickConfirmModel({ ...basePreview, document: true }, cleanLines).headline, '发言人 1 是销售，发言人 2 是客户本人');
  const imported = { ...basePreview, document: true, mode: 'confirmed' };
  const unknown = { label: '发言人 3', name: '发言人 3', side: '待确认', scene: '客户沟通', text: '嗯' };
  assert.match(speakerQuickConfirmModel(imported, [...cleanLines, unknown]).headline, /发言人 3 是身份待确认/);
  assert.equal(speakerQuickConfirmModel(imported, cleanLines.map(l => l.side === '客户方' ? { ...l, primary: true } : l)), null);
  assert.equal(quick.speakers[0].samples.length, 2);
  assert.equal(quick.speakers[1].samples.length, 2);

  // 2. AI 不可用（mode=rules）-> 不给一键确认
  assert.equal(speakerQuickConfirmModel({ ...basePreview, mode: 'rules' }, cleanLines), null);
  // 3. 已确认过（mode=confirmed）-> 不给一键确认
  assert.equal(speakerQuickConfirmModel({ ...basePreview, mode: 'confirmed' }, cleanLines), null);
  // 4. 有未知角色（待确认）-> 不给一键确认
  assert.equal(speakerQuickConfirmModel(basePreview, [...cleanLines, { label: '发言人 3', name: '发言人 3', side: '待确认', scene: '客户沟通', text: '嗯' }]), null);
  // 5. 多个客户方 -> 不给一键确认
  assert.equal(speakerQuickConfirmModel(basePreview, [...cleanLines, { label: '发言人 3', name: '合伙人', side: '客户方', scene: '客户沟通', text: '我也觉得有点贵' }]), null);
  // 6. 有存疑段 -> 不给一键确认
  assert.equal(speakerQuickConfirmModel(basePreview, cleanLines.map((l, i) => i === 1 ? { ...l, suspect: true } : l)), null);
  // 7. 无客户方 -> 不给一键确认
  assert.equal(speakerQuickConfirmModel(basePreview, cleanLines.filter(l => l.side === '我方')), null);
  // 8. 指定单段编辑 -> 不给一键确认
  assert.equal(speakerQuickConfirmModel(basePreview, cleanLines, { initialIndex: 1 }), null);

  // 9. DOM 交互：确认无误提交原有契约载荷并触发刷新；有不对的展开逐人编辑；XSS 纯文本渲染
  const xssLines = cleanLines.map((l, i) => i === 0 ? { ...l, text: '<script>alert(9)</script>你好' } : l);
  const posted = [];
  let savedCount = 0;
  openSpeakerReview({
    id: 'c1',
    recordingId: 'rec-1',
    request: async (_path, { json }) => {
      posted.push(json);
      if (json.action === 'preview') return { ...basePreview, lines: xssLines };
      return { recordingId: 'rec-1', version: 4 };
    },
    onSaved: () => { savedCount += 1; },
  });
  await settle();
  const dlg1 = body.querySelectorAll('dialog').at(-1);
  assert.match(dlg1.textContent, /发言人 1 是销售，发言人 2 是客户本人/);
  assert.ok(dlg1.textContent.includes('<script>alert(9)</script>'));
  assert.equal(dlg1.querySelectorAll('script').length, 0);
  dlg1.button('确认无误').click();
  await settle();
  assert.equal(savedCount, 1);
  const confirmReq = posted.find(p => p.action === 'confirm');
  assert.equal(confirmReq.token, 'tk-1');
  assert.equal(confirmReq.version, 3);
  assert.equal(confirmReq.recordingId, 'rec-1');
  assert.equal(confirmReq.indices.length, 4);
  // 录音一键确认后，只有客户取得「本人原话」资格
  assert.deepEqual(confirmReq.choices.map(row => [row[1], row[3]]), [['我方', false], ['客户方', true]]);
  assert.ok(xssLines.every(row => row.primary === false));
  assert.equal(dlg1.open, false);

  // 点「有不对的」展开现有逐人编辑
  openSpeakerReview({
    id: 'c1',
    recordingId: 'rec-1',
    request: async () => basePreview,
  });
  await settle();
  const dlg2 = body.querySelectorAll('dialog').at(-1);
  assert.ok(dlg2.button('有不对的'));
  assert.equal(dlg2.querySelector('.sp-rows'), null);
  dlg2.button('有不对的').click();
  assert.ok(dlg2.querySelector('.sp-rows'), '点击「有不对的」应展开逐人编辑气泡列表');
  assert.ok(dlg2.button('保存核对结果'));
  dlg2.close();
});

test('转写组件：分页定位 turnIndex（带/不带 version）、原文超界提示与 404 不报错', async t => {
  const { doc } = makeDom(t);
  const host = doc.createElement('div');
  const seenUrls = [];
  const player = mountCallTranscript(host, {
    id: 'c1',
    recording: { recordingId: 'md-2', selected: 30, transcriptVersion: null },
    request: async path => {
      seenUrls.push(path);
      const u = new URL('https://x.test' + path);
      const offset = Number(u.searchParams.get('offset') || 0);
      const lines = Array.from({ length: 24 }, (_, i) => ({
        index: offset + i, text: 'MD段 ' + (offset + i), speaker: '客户', startSec: null, endSec: null,
      }));
      return { recordingId: 'md-2', kind: 'markdown', state: 'ready', version: 5, occurredAt: '2026-12-20T00:00:00Z', lines, total: 60, pageSize: 24, nextOffset: offset + 24, pageStarts: [null, null, null], canReview: false };
    },
    formatTime: s => s,
    close() {},
    refresh() {},
    plan: () => ({ canEdit: false, items: [] }),
    adjust() {},
  });
  await settle(); await settle();
  assert.equal(seenUrls.length, 2);
  assert.match(seenUrls[1], /version=5/);
  assert.match(seenUrls[1], /offset=24/);
  assert.ok(host.querySelector('[data-index="30"]').className.includes('ct-selected'));
  player.dispose();

  // 404 转写已删除时不抛错
  const host404 = doc.createElement('div');
  const p404 = mountCallTranscript(host404, {
    id: 'c1',
    recording: { recordingId: 'gone-1', selected: 2 },
    request: async () => { throw Object.assign(new Error('not found'), { status: 404 }); },
    formatTime: s => s,
    close() {},
    refresh() {},
    plan: () => ({ canEdit: false, items: [] }),
    adjust() {},
  });
  await settle();
  assert.match(host404.textContent, /对应转写原文已不存在或已撤回/);
  p404.dispose();

  // 转写页一键确认说话人后：刷新转写并调用外层 refresh（驱动画像与军师刷新）
  const hostRev = doc.createElement('div');
  let refreshedOuter = 0;
  let transcriptReads = 0;
  const pRev = mountCallTranscript(hostRev, {
    id: 'c1',
    recording: { recordingId: 'rec-ok' },
    request: async (path, opts) => {
      if (path.includes('/followups/transcript')) {
        transcriptReads += 1;
        return {
          recordingId: 'rec-ok', state: 'ready', version: transcriptReads, occurredAt: '2026-12-20T00:00:00Z',
          lines: [{ index: 0, text: '你好', speaker: '客户', startSec: 0, endSec: 2 }], total: 1, pageSize: 24,
          nextOffset: null, pageStarts: [0], asrConfigured: true, canReview: true,
        };
      }
      if (path.includes('/speaker-review') && opts?.json?.action === 'preview') {
        return {
          mode: 'model', document: false, recordingId: 'rec-ok', token: 't9', version: 1, contacts: [],
          lines: [
            { label: '发言人 1', name: '发言人 1', side: '我方', scene: '客户沟通', primary: false, text: '我是销售' },
            { label: '发言人 2', name: '发言人 2', side: '客户方', scene: '客户沟通', primary: false, text: '我是校长' },
          ],
        };
      }
      if (path.includes('/speaker-review') && opts?.json?.action === 'confirm') return { recordingId: 'rec-ok', version: 2 };
      return {};
    },
    formatTime: s => s,
    close() {},
    refresh() { refreshedOuter += 1; },
    plan: () => ({ canEdit: true, items: [] }),
    adjust() {},
  });
  await settle();
  hostRev.button('核对发言人').click();
  await settle();
  const revDialog = doc.body.querySelectorAll('dialog').at(-1);
  revDialog.button('确认无误').click();
  await settle(); await settle();
  assert.equal(refreshedOuter, 1, '确认说话人后必须触发外层 refresh 以刷新画像和军师');
  assert.ok(transcriptReads >= 2, '确认说话人后必须重新读取转写');
  pRev.dispose();
});

test('PC 桌面端：四组画像组件渲染、只读、5xx 不回退、受限与 legacy、XSS、note 定位与样式约束', () => {
  let factory;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, CrmFactsProfile, visualSource };');
  runInNewContext(client, {
    URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, setTimeout, clearTimeout, Event,
    crypto: webcrypto, Intl,
    window: { dispatchEvent() {}, location: new URL('http://localhost/'), [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; } },
  });
  const react = {
    Fragment: 'fragment',
    useState: v => [typeof v === 'function' ? v() : v, () => {}],
    useEffect() {},
    useRef: v => ({ current: v }),
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  const { CrmFactsProfile, visualSource } = factory(() => react, { team: true });
  const render = node => !node || typeof node !== 'object' ? node
    : typeof node.tag === 'function' ? render(node.tag({ ...node.props, children: node.children }))
      : { ...node, children: node.children.map(render) };
  const text = node => node == null || node === false || node === true ? '' : typeof node !== 'object' ? String(node) : node.children.map(text).join('');
  const flat = node => !node || typeof node !== 'object' ? [] : [node, ...node.children.flatMap(flat)];

  const p = sampleProfile();
  const xss = '<img src=x onerror=alert(1)>';
  p.groups.identity.role.items[0].value = xss;

  const tree = render({ tag: CrmFactsProfile, props: { id: p.id, profileState: { mode: 'facts', profile: p }, editable: true, canEditPortrait: true }, children: [] });
  const out = text(tree);
  for (const label of ['他是谁', '他要什么', '卡在哪', '怎么跟', '已整理 3/5 段', '2 段没整理成功', '待核 2 条',
    '这次变了什么', '机构所在地：杭州 → 苏州', '仅负责人和老板可见', '旧画像', '人工', '销售转述', '还缺：', xss]) {
    assert.ok(out.includes(label), 'PC 端应渲染：' + label);
  }
  assert.doesNotMatch(out, /已整理完/);
  assert.equal(flat(tree).some(n => n.tag === 'img' || n.tag === 'script'), false);

  // PC 5xx 错误态不回退，只给出重试
  const errTree = render({ tag: CrmFactsProfile, props: { id: p.id, profileState: { mode: 'error', error: new Error('500 故障') } }, children: [] });
  assert.match(text(errTree), /500 故障/);
  assert.ok(flat(errTree).some(n => n.tag === 'button' && text(n) === '重试'));
  assert.doesNotMatch(text(errTree), /6 维客户画像/);

  // PC 只读态：无确认/不对/改/还原按钮
  const roTree = render({ tag: CrmFactsProfile, props: { id: p.id, profileState: { mode: 'facts', profile: p }, detail: { readOnly: true, canEdit: false }, editable: false, canEditPortrait: false }, children: [] });
  const roButtons = flat(roTree).filter(n => n.tag === 'button').map(text);
  for (const forbidden of ['确认', '不对', '改', '还原']) {
    assert.equal(roButtons.includes(forbidden), false, 'PC 只读不应出现按钮：' + forbidden);
  }

  // PC 原文定位：note 与 facts chat 跳过 facts hash 比对
  const rows = [
    { key: 'message:m1', message: { id: 'm1', version: 2, source: 'screenshot_vlm' } },
    { key: 'note:ev-note-1', note: { id: 'ev-note-1', type: 'follow', at: '2026-12-20T06:00:00Z', text: '听说无锡也在筹备' } },
  ];
  assert.equal(visualSource(rows, { origin: 'chat', id: 'm1', version: 'sha256-facts-hash', fromFacts: true }).key, 'message:m1');
  assert.equal(visualSource(rows, { origin: 'note', id: 'ev-note-1', at: '2026-12-20T06:00:00Z', quote: '无锡' }).key, 'note:ev-note-1');
  assert.match(visualSource(rows, { origin: 'note', id: 'missing-note', at: '2020-01-01T00:00:00Z', quote: '不存在' }).hint, /未找到对应速记/);

  // 样式验收检查：按钮点击区域 >= 40px、overflow-wrap 防横向溢出、使用深色模式主题变量
  const mobileCss = readFileSync(new URL('../mobile-client/src/app.css', import.meta.url), 'utf8');
  assert.match(mobileCss, /\.facts-btn\s*\{[^}]*min-height:\s*40px/);
  assert.match(mobileCss, /\.facts-missing-toggle\s*\{[^}]*min-height:\s*40px/);
  assert.match(mobileCss, /\.facts-grade-hint\s*\{[^}]*min-height:\s*40px/);
  assert.match(mobileCss, /\.facts-profile\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(mobileCss, /:root\[data-theme="dark"\]/);
  const speakerJs = readFileSync(new URL('../mobile-client/src/speaker-review.js', import.meta.url), 'utf8');
  assert.match(speakerJs, /\.sp-quick-actions \.sp-btn\{[^}]*min-height:40px/);
});

test('同一说法合并为最近一条并计数，已确认的不再重复待核，不同发言人分开核对', () => {
  const row = (id, value, day, actor = '客户') => ({ id, value, actor, at: '2026-12-' + day + 'T00:00:00Z' });
  const entries = profileEntriesFor({ state: 'value', value: '有点贵', items: [row('a', '有点贵', 10), row('b', '有点贵。', 12)],
    candidates: [row('c', '有点贵', 13, '说话人待核对'), row('d', '太远', 11, '说话人待核对'), row('e', '太远', 12, '说话人待核对'), row('f', '太远', 9, 'MD 转述')] });
  assert.deepEqual(entries.map(e => [e.id, e.mentions]), [['b', 2], ['e', 2], ['f', 1]]);
});

test('待核转为已确认显示“确认”，替换旧值时配对改口，不误报失效', () => {
  const groups = sampleProfile().groups;
  const shown = profileChangeList([
    { field:'region', id:'a', before:'candidate', after:'confirmed', value:'佛山' },
    { field:'scale', id:'b', before:'confirmed', after:null, value:'两个馆' },
    { field:'scale', id:'c', before:'candidate', after:'confirmed', value:'两个馆一百六' },
  ], groups);
  assert.deepEqual(shown.map(c => c.kind).sort(), ['改口', '确认'].sort());
  assert.ok(shown.some(c => c.text.includes('两个馆 → 两个馆一百六')));
});

test('次要待核默认收起并排在后面，徽标分开计数', () => {
  const c = (id, value, minor, group = id) => ({ id, value, minor, group, actor: '说话人待核对', at: '2026-12-20T0' + id + ':00:00Z' });
  const entries = profileEntriesFor({ state: 'unknown', candidates: [c('1', '老师不会用', false, 'g'), c('2', '怕老师不会用', false, 'g'), c('3', '太远', true)] });
  assert.deepEqual(entries.map(e => [e.value, e.mentions]), [['怕老师不会用', 2], ['太远', 1]]);
  assert.equal(profileVisibleCount(entries), 1);
  assert.equal(profileProgressSummary({ total: 1, done: 1, review: 8, reviewMore: 30, complete: true }).reviewText, '重点待核 8 条，其余 30 条已收起');
});
