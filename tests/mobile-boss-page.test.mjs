import test from 'node:test';
import assert from 'node:assert/strict';
import { bossPage } from '../mobile-client/src/pages/boss.js';

function createDomStub() {
  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName).toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.classList = new Set();
      this.className = '';
      this._text = '';
      this.listeners = new Map();
    }
    set textContent(value) { this._text = value == null ? '' : String(value); }
    get textContent() {
      return this._text + this.children.map(child => child.textContent).join('');
    }
    setAttribute(name, value) { this.attributes.set(name, String(value)); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    append(...nodes) {
      for (const node of nodes) {
        if (typeof node === 'string') {
          const textNode = new FakeElement('#text');
          textNode._text = node;
          this.children.push(textNode);
        } else if (node) {
          this.children.push(node);
        }
      }
    }
    replaceChildren(...nodes) { this._text = ''; this.children = []; this.append(...nodes); }
    after(...nodes) {
      this._after = [...(this._after || []), ...nodes];
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    querySelector(selector) {
      const target = selector.toUpperCase();
      const queue = [...this.children];
      while (queue.length) {
        const node = queue.shift();
        if (node.tagName === target) return node;
        queue.push(...node.children);
      }
      return null;
    }
    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.children) child.findAll(predicate, out);
      return out;
    }
  }
  return {
    createElement: tag => new FakeElement(tag),
  };
}

async function renderBossPage(board) {
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  globalThis.document = createDomStub();
  globalThis.location = { search: '', pathname: '/sales/m/boss' };
  const views = [];
  const controller = new AbortController();
  try {
    bossPage({
      bossRequest: async () => board,
      person: { id: 'boss1', name: '林总' },
      signal: controller.signal,
      show: main => { views.push(main); },
      navigate: () => {},
      logout: createDomStub().createElement('button'),
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    await new Promise(resolve => setTimeout(resolve, 0));
    return views.at(-1);
  } finally {
    controller.abort();
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
  }
}

test('bossPage renders 10 tiles with upload metrics, 9 without risky accounts, legacy fallback, and no duplicates', async () => {
  const fullBoard = {
    status: 'ok',
    watermark: '2026-12-09T06:00:00Z',
    metrics: [
      { metricId: 'v2_p0_urgent', label: '需要立即联系', value: 2, unit: '位' },
      { metricId: 'v2_p1_overdue', label: '逾期跟进', value: 1, unit: '位' },
      { metricId: 'v2_redline_open', label: '待处置红线', value: 0, unit: '条' },
      { metricId: 'v2_risky_accounts', label: '风险企微账号', value: 1, unit: '个' },
      { metricId: 'v2_new_customers', label: '新增客户', value: 5, unit: '位' },
      { metricId: 'v2_deleted_by_customer', label: '客户单删数', value: 1, unit: '位' },
      { metricId: 'v2_single_delete_rate', label: '客户单删率', value: 0.2, unit: '比例' },
      { metricId: 'v2_sa_pipeline', label: '跟进中 S/A 客户', value: 3, unit: '位' },
      { metricId: 'v2_upload_suggested', label: '建议上传截图', value: 0, unit: '位' },
      { metricId: 'v2_upload_week_done', label: '本周已上传', value: 4, unit: '位' },
    ],
    alerts: [],
    members: [
      {
        personId: 'p1', name: '销售甲', deviceOnline: false,
        screenshotUpload: { suggested: 2, weekDone: 3 },
        businessActivity: { newCustomers: 1, followed: 2, phoneCalls: 1 }, daily: '已上传',
      },
      {
        personId: 'p2', name: '销售乙', deviceOnline: false,
        businessActivity: { newCustomers: 0, followed: 1, phoneCalls: 0 }, daily: '无业务',
      },
    ],
  };

  const fullRoot = await renderBossPage(fullBoard);
  const fullStats = fullRoot.findAll(n => n.className === 'boss-stat');
  assert.equal(fullStats.length, 10);
  const fullLabels = fullStats.map(c => c.children[0].textContent);
  assert.equal(new Set(fullLabels).size, 10);
  const suggestedCard = fullStats.find(c => c.children[0].textContent === '建议上传截图');
  assert.equal(suggestedCard.children[1].textContent, '0位');
  assert.equal(suggestedCard.dataset.tone, 'neutral');

  const memberRows = fullRoot.findAll(n => n.className === 'boss-member');
  assert.match(memberRows[0].textContent, /建议上传 2 · 本周已传 3/);
  assert.doesNotMatch(memberRows[0].textContent, /设备离线/);
  // Missing screenshotUpload does NOT fabricate 0/0
  assert.doesNotMatch(memberRows[1].textContent, /建议上传/);
  assert.doesNotMatch(memberRows[1].textContent, /设备离线/);

  // 没有手机接口请求器或不是老板飞书会话时，不出现雷达处理按钮
  const readOnlyRoot = await renderBossPage({ ...fullBoard, alerts: [{ id: 'radar:1', label: '待处理', severity: 'danger' }] });
  assert.match(readOnlyRoot.textContent, /待关注 1/);
  assert.doesNotMatch(readOnlyRoot.textContent, /标已处理/);

  // 9 cards when accountHealth is unenabled (v2_risky_accounts omitted)
  const nineBoard = {
    ...fullBoard,
    metrics: fullBoard.metrics.filter(m => m.metricId !== 'v2_risky_accounts').map(m =>
      m.metricId === 'v2_upload_suggested' ? { ...m, value: 3 } : m),
  };
  const nineRoot = await renderBossPage(nineBoard);
  const nineStats = nineRoot.findAll(n => n.className === 'boss-stat');
  assert.equal(nineStats.length, 9);
  assert.equal(nineStats.some(c => c.children[0].textContent === '风险企微账号'), false);
  assert.equal(nineStats.find(c => c.children[0].textContent === '建议上传截图').dataset.tone, 'warn');

  // Legacy fallback works when v2 metrics are absent
  const legacyRoot = await renderBossPage({
    status: 'ok',
    metrics: [
      { metricId: 'sales.newLeads', label: '新增线索', value: 4, unit: '条' },
      { metricId: 'sales.funnel.sales', label: '成交', value: 1, unit: '项' },
      { metricId: 'sales.focus', label: 'S/A 重点客户', value: 2, unit: '位' },
    ],
    alerts: [],
    members: [],
  });
  assert.equal(legacyRoot.findAll(n => n.className === 'boss-stat').length, 3);
});
