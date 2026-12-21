import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

function loadClient(exportsList, { href = 'https://office.example/sales/team', fetch, states = [], effects = [] } = {}) {
  let factory;
  let stateIndex = 0;
  const client = buildClient().replace(
    '    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportsList.join(', ') + ' };'
  );
  runInNewContext(client, {
    URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, Intl, Event,
    crypto: webcrypto,
    setTimeout: cb => { queueMicrotask(cb); return 1; },
    clearTimeout() {},
    fetch,
    window: {
      location: new URL(href),
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      setTimeout: cb => { queueMicrotask(cb); return 1; },
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; },
    },
  });
  const react = {
    Fragment: 'fragment',
    useState(init) {
      if (stateIndex < states.length) return [states[stateIndex++], () => {}];
      return [typeof init === 'function' ? init() : init, () => {}];
    },
    useEffect(fn) { effects.push(fn); },
    useRef: init => ({ current: init ?? null }),
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  return factory(() => react, { team: true });
}

const render = node => {
  if (node == null || typeof node !== 'object') return node;
  if (typeof node.tag === 'function') return render(node.tag({ ...node.props, children: node.children }));
  return { ...node, children: (node.children || []).map(render) };
};
const text = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : (node.children || []).map(text).join('');
const findAll = (node, pred, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (pred(node)) out.push(node);
  (node.children || []).forEach(c => findAll(c, pred, out));
  return out;
};
const plain = value => JSON.parse(JSON.stringify(value));

test('FE-1B · 客户档案两栏布局：移除顶部日程轴/命令栏/7日矩阵，左栏聚焦4组计划分组', () => {
  const { VisualList, CrmTodoBoard, CrmStatusPanel } = loadClient(['VisualList', 'CrmTodoBoard', 'CrmStatusPanel']);
  const list = render({
    tag: VisualList,
    props: {
      page: { planCounts: { all: 12, late: 2, today: 4, wait: 6, done: 3, stop: 1 } },
      items: [],
      filters: { scope: 'mine', planBucket: 'all', sort: 'uncontacted' },
      drafts: new Set(),
      accounts: [{ corpId: 'ww1', userId: 'u1', displayName: '销售一号' }],
      account: '',
      onAccount() {},
      onChange() {},
    },
    children: [],
  });
  const groupNav = findAll(list, n => n.props?.['aria-label'] === '客户分组')[0];
  const groupLabels = findAll(groupNav, n => n.tag === 'button').map(text);
  assert.deepEqual(groupLabels, ['全部 12', '逾期 2', '今天 4', '等待 6']);
  assert.match(text(list), /勿扰 1/);
  assert.match(text(list), /销售一号/);

  const board = render({ tag: CrmTodoBoard, props: { tools: { accounts: [] } }, children: [] });
  assert.equal(findAll(board, n => n.props?.className === 'top').length, 0, 'VisualTop removed');
  assert.equal(findAll(board, n => n.props?.['aria-label'] === '我的计划').length, 0, 'VisualSchedule removed');
  assert.equal(findAll(board, n => n.tag === 'aside').length, 0, '3rd column rail removed');

  // 客户状态卡不再渲染 7 日矩阵，并外露成交记录/画像与计划页签及多笔成交入口（即使已 won 也可续登）
  const wonCard = {
    id: 'WECOM-0123456789abcdef01234567',
    name: '王校长',
    ownerId: 'p1',
    stage: 'won',
    terminalType: 'won',
    grade: { grade: 'S' },
    actionBucket: { bucket: 'P3_CLOSED', reason: 'terminal_closed' },
    events: [],
  };
  const { CrmStatusPanel: WonPanel } = loadClient(['CrmStatusPanel'], {
    states: [{ version: 4, canEdit: true, readOnly: false, customer: wonCard }],
  });
  const wonView = render({ tag: WonPanel, props: { id: wonCard.id, canEdit: true }, children: [] });
  assert.equal(findAll(wonView, n => n.tag === 'aside').length, 0);
  assert.doesNotMatch(text(wonView), /近 7 天互动/);
  assert.match(text(wonView), /聊天与录音.*画像与计划.*成交记录.*附件/);
  assert.ok(findAll(wonView, n => n.tag === 'button' && text(n) === '登记成交').length >= 1, '已成交客户仍支持继续登记多笔成交');
  assert.ok(findAll(wonView, n => n.tag === 'button' && text(n) === '交接').length === 1);
});

test('FE-1B · 速记动作与标签强互斥（Contract 5 / P0-02）', () => {
  const { crmToggleQuickNoteTag, crmBuildQuickNotePayload } = loadClient(['crmToggleQuickNoteTag', 'crmBuildQuickNotePayload']);

  // 选中未接通自动清空挖出痛点、已接通并标记清空下次跟进日
  const step1 = plain(crmToggleQuickNoteTag(['挖出痛点', '已接通', '已核规模'], '未接通'));
  assert.deepEqual(step1, { tags: ['已核规模', '未接通'], clearNextDate: true });

  // 选中挖出痛点或已接通自动撤销未接通
  const step2 = plain(crmToggleQuickNoteTag(['已核规模', '未接通'], '挖出痛点'));
  assert.deepEqual(step2, { tags: ['已核规模', '挖出痛点'], clearNextDate: false });
  const step3 = plain(crmToggleQuickNoteTag(['未接通'], '已接通'));
  assert.deepEqual(step3, { tags: ['已接通'], clearNextDate: false });

  // 构造请求体防御：未接通强制 action=attempt、不含挖出痛点/已接通、不含 nextFollowAt
  const attemptPayload = plain(crmBuildQuickNotePayload({
    version: 5, text: '拨打无人接听', noteTags: ['未接通', '挖出痛点', '已接通'],
    noteNextDate: '2026-12-25', blocked: false, noteActions: true, today: '2026-12-21',
  }));
  assert.equal(attemptPayload.action, 'attempt');
  assert.deepEqual(attemptPayload.quickTags, ['未接通']);
  assert.equal(attemptPayload.nextFollowAt, undefined);

  const connectedPayload = plain(crmBuildQuickNotePayload({
    version: 5, text: '约了周四试听', noteTags: ['已接通', '挖出痛点'],
    noteNextDate: '2026-12-25', blocked: false, noteActions: true, today: '2026-12-21',
  }));
  assert.equal(connectedPayload.action, 'connected');
  assert.deepEqual(connectedPayload.quickTags, ['已接通', '挖出痛点']);
  assert.equal(connectedPayload.nextFollowAt, '2026-12-25');
});

test('FE-1B · 客户卡多笔成交面板：读取多笔成交、支持撤销且只读隐藏全部写操作', () => {
  const dealsFixture = {
    version: 9,
    canEdit: true,
    readOnly: false,
    summary: { count: 2, amount: 19800, paid: 10000, latest: { date: '2026-12-20' } },
    items: [
      { id: 'd1', product: '春季班定金', amount: 5000, paid: 5000, date: '2026-12-18', ownerName: '销售甲', canRevoke: true },
      { id: 'd2', product: '春季班尾款', amount: 14800, paid: 5000, date: '2026-12-20', ownerName: '销售甲', canRevoke: true },
    ],
  };
  const { CustomerDealsPanel } = loadClient(['CustomerDealsPanel'], { states: [dealsFixture, false] });
  const editableTree = render({ tag: CustomerDealsPanel, props: { id: 'WECOM-1', customerVersion: 9, editable: true }, children: [] });
  assert.match(text(editableTree), /2 单.*¥19,800.*¥10,000.*春季班定金.*春季班尾款/);
  assert.equal(findAll(editableTree, n => n.tag === 'button' && text(n) === '+ 登记成交').length, 1);
  assert.equal(findAll(editableTree, n => n.tag === 'button' && text(n) === '撤销').length, 2);

  // 同事只读视角隐藏所有写按钮
  const { CustomerDealsPanel: RoDeals } = loadClient(['CustomerDealsPanel'], {
    states: [{ ...dealsFixture, canEdit: false, readOnly: true }, false],
  });
  const roTree = render({ tag: RoDeals, props: { id: 'WECOM-1', customerVersion: 9, editable: false }, children: [] });
  assert.equal(findAll(roTree, n => n.tag === 'button' && /登记成交|撤销/.test(text(n))).length, 0);
});

test('FE-1B · 页内客户交接弹窗严格走 /office-api/wecom/transfers（绝不走 /handoffs）', async () => {
  const calls = [];
  const effects = [];
  const { CustomerTransferModal } = loadClient(['CustomerTransferModal'], {
    effects,
    fetch: async (url, init) => {
      calls.push({ url: String(url), method: init.method, body: JSON.parse(init.body) });
      const body = JSON.parse(init.body);
      if (body.action === 'list') return Response.json({ pending: [], mine: [] });
      return Response.json({ version: 2, options: [{ name: '李同事', account: '企微二号', userId: 'u_li', receiverId: 'P-li' }] });
    },
  });
  render({ tag: CustomerTransferModal, props: { id: 'WECOM-0123456789abcdef01234567', customerName: '张校长', onClose() {} }, children: [] });
  for (const fn of effects) fn();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls.length, 2);
  assert.ok(calls.every(c => c.url === '/office-api/wecom/transfers' && c.method === 'POST'));
  assert.deepEqual(calls.map(c => c.body.action).sort(), ['list', 'lookup']);
});

test('FE-1B · 团队日报成交明细组件走 GET /sales/team-api/daily?view=deal-details', async () => {
  const urls = [];
  const effects = [];
  const { DailyDealDetails } = loadClient(['DailyDealDetails'], {
    effects,
    fetch: async url => {
      urls.push(String(url));
      return Response.json({
        date: '2026-12-21',
        accountId: 'acc-1',
        summary: { sales: 1, payments: 1, saleAmount: 14800, paymentAmount: 14800 },
        dealDetails: [{
          dealId: 'd1', customerId: 'WECOM-0123456789abcdef01234567', customerName: '赵校长',
          product: '校长班', amount: 14800, paid: 14800, date: '2026-12-21',
          confirmedOwnerName: '周佳玥', currentOwnerName: '周佳玥', readOnly: true,
        }],
      });
    },
  });
  render({ tag: DailyDealDetails, props: { date: '2026-12-21', accountId: 'acc-1', accountName: '周佳玥', onClose() {} }, children: [] });
  for (const fn of effects) fn();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(urls[0], '/sales/team-api/daily?view=deal-details&date=2026-12-21&accountId=acc-1');
});

test('FE-1B · PC 源码目录零原生 window.confirm / alert / prompt 调用', () => {
  const dir = join(process.cwd(), 'sales-inbox/client-src');
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.js')) continue;
    const raw = readFileSync(join(dir, name), 'utf8');
    const stripped = raw.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(stripped, /\bwindow\.(?:confirm|alert|prompt)\s*\(/, name);
  }
});
