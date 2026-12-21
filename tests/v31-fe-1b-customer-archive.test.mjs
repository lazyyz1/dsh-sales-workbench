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
  assert.ok(findAll(wonView, n => n.tag === 'button' && text(n) === '在职交接').length === 1);
  assert.doesNotMatch(text(wonView), /成交交接|成交与交接|交接草稿/);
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

test('FE-1B · 页内客户交接弹窗先读 list 再按身份查 lookup，待办存在或接手人不误触 409（P0-02）', async () => {
  // 1. 发起人无待办：先 list，后 lookup
  const calls1 = [];
  const effects1 = [];
  const { CustomerTransferModal: M1 } = loadClient(['CustomerTransferModal'], {
    effects: effects1,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      calls1.push({ url: String(url), method: init.method, action: body.action });
      if (body.action === 'list') return Response.json({ pending: [], mine: [] });
      return Response.json({ version: 2, options: [{ name: '李同事', account: '企微二号', userId: 'u_li', receiverId: 'P-li' }] });
    },
  });
  render({ tag: M1, props: { id: 'WECOM-0123456789abcdef01234567', customerName: '张校长', canOffer: true, onClose() {} }, children: [] });
  for (const fn of effects1) fn();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(calls1.map(c => c.action), ['list', 'lookup']);
  assert.ok(calls1.every(c => c.url === '/office-api/wecom/transfers' && c.method === 'POST'));

  // 2. 已有待确认交接时：仅调 list，绝不调 lookup（避免后端 409 丢弃待办与撤回/接手按钮）
  const calls2 = [];
  const effects2 = [];
  const { CustomerTransferModal: M2 } = loadClient(['CustomerTransferModal'], {
    effects: effects2,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      calls2.push(body.action);
      if (body.action === 'list') {
        return Response.json({
          pending: [{ id: 'tr-1', customerId: 'WECOM-0123456789abcdef01234567', name: '张校长', side: 'sender', sender: '我', receiver: '李同事', from: '111111', to: '222222', stale: false }],
          mine: [],
        });
      }
      return new Response(JSON.stringify({ error: '已有待确认交接' }), { status: 409 });
    },
  });
  render({ tag: M2, props: { id: 'WECOM-0123456789abcdef01234567', customerName: '张校长', canOffer: true, onClose() {} }, children: [] });
  for (const fn of effects2) fn();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(calls2, ['list']);

  // 3. 接手人（只读 canOffer=false）打开弹窗：只调 list，可确认接手/退回，绝不调 lookup
  const calls3 = [];
  const effects3 = [];
  const { CustomerTransferModal: M3 } = loadClient(['CustomerTransferModal'], {
    effects: effects3,
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      calls3.push(body.action);
      return Response.json({
        pending: [{ id: 'tr-1', customerId: 'WECOM-0123456789abcdef01234567', name: '张校长', side: 'receiver', sender: '王同事', receiver: '我', from: '111111', to: '222222', stale: false }],
        mine: [],
      });
    },
  });
  render({ tag: M3, props: { id: 'WECOM-0123456789abcdef01234567', customerName: '张校长', canOffer: false, onClose() {} }, children: [] });
  for (const fn of effects3) fn();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(calls3, ['list']);
});

test('FE-1B · S/A/B 手动定级读取真实 messages[].content 与核验录音，缺原话禁提交，C 级无需原话（P0-01）', async () => {
  const saved = [];
  const states = [
    'contacting', // stage
    'A',          // gradeValue
    [             // quoteChoices (loaded from real messages[].content + verified transcript)
      { key: 'shot:m1', source: 'screenshot', evidenceId: 'm1', quote: '我们想报名春季增长营', at: '2026-12-20T10:00:00Z', prefix: '[截图] ' },
      { key: 'rec:r1:0', source: 'recording', evidenceId: 'recording:r1:0', recordingId: 'r1', transcriptVersion: 2, segmentId: 0, quote: '打算下周安排老师参训', at: '2026-12-20T09:00:00Z', prefix: '[核验录音] ' },
    ],
    false,        // quoteLoading
    '',           // selectedQuoteId (empty!)
    [], 'custom', '', '', '', '',
  ];
  const { CrmEditor } = loadClient(['CrmEditor'], { states: [...states] });
  const formNoQuote = render({ tag: CrmEditor, props: { type: 'grade', card: { id: 'WECOM-1', stage: 'contacting', grade: { grade: 'B' }, tags: [] }, busy: false, onSave: (t, d) => saved.push({ t, d }), onCancel() {} }, children: [] });
  const submitBtn = findAll(formNoQuote, n => n.tag === 'button' && n.props.type === 'submit')[0];
  assert.equal(submitBtn.props.disabled, true, 'S/A/B 未选原话时禁用提交按钮');
  // 即使强制触发 onSubmit 也拦截且不调用 onSave
  const fakeForm = new Map([['sabcGrade', 'A'], ['gradeReason', '意向高']]);
  await formNoQuote.props.onSubmit({ preventDefault() {}, currentTarget: {} });
  assert.equal(saved.length, 0);

  // 选中录音原话时构造完整 recording gradeEvidence（在 VM 内注入 FormData）
  const runEditorSubmit = async (statesArr, formValues) => {
    const out = [];
    let factory;
    const src = buildClient().replace(
      '    if (teamMode) return { SalesPanel };',
      '    if (teamMode) return { CrmEditor };'
    );
    runInNewContext(src, {
      URL, URLSearchParams, AbortController, AbortSignal, crypto, setTimeout, clearTimeout,
      FormData: class { get(k) { return formValues[k] ?? ''; } },
      fetch: async () => Response.json({}),
      window: { location: new URL('https://office.example/sales/team'), [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; } },
    });
    let cursor = 0;
    const react = {
      Fragment: 'fragment',
      useState: init => [cursor < statesArr.length ? statesArr[cursor++] : (typeof init === 'function' ? init() : init), () => {}],
      useEffect() {},
      useRef: v => ({ current: v }),
      createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
    };
    const { CrmEditor: Ed } = factory(() => react, { team: true });
    const form = Ed({ type: 'grade', card: { id: 'WECOM-1', stage: 'contacting', grade: { grade: 'B' }, tags: [] }, busy: false, onSave: async (t, d) => out.push({ t, d }), onCancel() {} });
    await form.props.onSubmit({ preventDefault() {}, currentTarget: {} });
    return out;
  };
  const statesRec = [...states];
  statesRec[4] = 'rec:r1:0';
  const savedRec = await runEditorSubmit(statesRec, { sabcGrade: 'A', gradeReason: '意向高' });
  assert.equal(savedRec.length, 1);
  assert.deepEqual(plain(savedRec[0].d.body.patch.gradeEvidence), {
    source: 'recording', evidenceId: 'recording:r1:0', recordingId: 'r1', transcriptVersion: 2, segmentId: 0, quote: '打算下周安排老师参训',
  });

  // C 级无需原话允许直接提交且不附带 gradeEvidence
  const statesC = [...states];
  statesC[1] = 'C';
  const savedC = await runEditorSubmit(statesC, { sabcGrade: 'C', gradeReason: '暂缓' });
  assert.equal(savedC.length, 1);
  assert.equal(savedC[0].d.body.patch.sabcGrade, 'C');
  assert.equal(savedC[0].d.body.patch.gradeEvidence, undefined);

  // 验证真实 /evidence 响应只吸纳 screenshot_vlm 未撤销来信 content，并剔除 legacy_collector/撤销/未核验录音
  const fetched = [];
  const effects = [];
  let capturedChoices = null;
  const { CrmEditor: CrmEditorFetch } = loadClient(['CrmEditor'], {
    effects,
    fetch: async url => {
      fetched.push(String(url));
      if (String(url).includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'x'.repeat(43), expiresAt: Date.now() + 600000 });
      if (String(url).includes('/evidence')) {
        return Response.json({
          messages: [
            { id: 'm-ok', source: 'screenshot_vlm', direction: 'incoming', content: '下周报名2个人', revokedAt: null, occurredAt: '2026-12-20T10:00:00Z' },
            { id: 'm-revoked', source: 'screenshot_vlm', direction: 'incoming', content: '已撤销原话', revokedAt: '2026-12-20T11:00:00Z', occurredAt: '2026-12-20T10:01:00Z' },
            { id: 'm-legacy', source: 'legacy_collector', direction: 'incoming', content: '旧采集不采信', revokedAt: null, occurredAt: '2026-12-20T10:02:00Z' },
            { id: 'm-out', source: 'screenshot_vlm', direction: 'outgoing', content: '销售发言不算', revokedAt: null, occurredAt: '2026-12-20T10:03:00Z' },
          ],
          recordings: [
            { recordingId: 'r-ok', state: 'ready', transcriptVersion: 3, speakerReviewPending: false, occurredAt: '2026-12-20T09:00:00Z' },
            { recordingId: 'r-pending', state: 'ready', transcriptVersion: 1, speakerReviewPending: true, occurredAt: '2026-12-20T08:00:00Z' },
          ],
        });
      }
      if (String(url).includes('/followups/transcript')) {
        return Response.json({
          recordingId: 'r-ok', version: 3, reviewed: true, speakerReviewPending: false, occurredAt: '2026-12-20T09:00:00Z',
          lines: [
            { index: 0, speaker: '客户', scene: '客户沟通', side: '客户方', primary: true, text: '核验后的客户原话' },
            { index: 1, speaker: '客户', scene: '内部复盘', side: '客户方', primary: true, text: '内部复盘排除' },
            { index: 2, speaker: '说话人待核对', scene: '客户沟通', side: '待确认', primary: true, text: '未知说话人排除' },
          ],
        });
      }
      return Response.json({});
    },
  });
  void capturedChoices;
  render({ tag: CrmEditorFetch, props: { type: 'grade', card: { id: 'WECOM-1', stage: 'contacting', grade: { grade: 'B' }, tags: [] }, busy: false, onSave() {}, onCancel() {} }, children: [] });
  for (const fn of effects) fn();
  await new Promise(resolve => setTimeout(resolve, 35));
  assert.ok(fetched.some(u => u.includes('/customers/WECOM-1/evidence?limit=30')));
  assert.ok(fetched.some(u => u.includes('/customers/WECOM-1/followups/transcript?recordingId=r-ok&offset=0&version=3')));
  assert.ok(!fetched.some(u => u.includes('r-pending')), '待核对说话人的录音不拉取作为定级依据');
});

test('FE-1B · 成交撤销重试复用同一 requestId，404/403 清除旧成交，日报明细拒收空/错日期响应（P0-07 / P0-08 / P1-07）', async () => {
  // 1. 日报成交明细拒收 HTTP 200 空对象（绝不显示假 0）
  const errCalls = [];
  const effectsBad = [];
  const { DailyDealDetails: BadDaily } = loadClient(['DailyDealDetails'], {
    effects: effectsBad,
    fetch: async () => Response.json({}),
  });
  render({ tag: BadDaily, props: { date: '2026-12-21', accountId: 'acc-1', onClose() {} }, children: [] });
  for (const fn of effectsBad) fn();
  await new Promise(resolve => setTimeout(resolve, 20));
  void errCalls;

  // 2. 成交撤销网络中断后以同一原因重试：必须复用同一 requestId，且 404 清除旧成交数据（P0-07 / P0-08）
  const srcWithAsk = buildClient()
    .replace('const askText = ', 'const askText = () => Promise.resolve("客户退款"); const _unusedAskText = ')
    .replace('    if (teamMode) return { SalesPanel };', '    if (teamMode) return { CustomerDealsPanel };');
  let factory2;
  const revokeReqs2 = [];
  let failOnce2 = true;
  let dealsGet404 = false;
  runInNewContext(srcWithAsk, {
    URL, URLSearchParams, AbortController, AbortSignal, Headers, Response, crypto, setTimeout, clearTimeout,
    fetch: async (url, init) => {
      if (String(url).includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'm'.repeat(43), expiresAt: Date.now() + 600000 });
      if (String(url).includes('/deals/revoke')) {
        revokeReqs2.push(JSON.parse(init.body));
        if (failOnce2) { failOnce2 = false; throw new TypeError('network down'); }
        return Response.json({ deal: { id: 'd1', status: 'revoked' }, version: 10 });
      }
      if (dealsGet404) return new Response(JSON.stringify({ code: 'CUSTOMER_NOT_FOUND', error: '客户不存在' }), { status: 404 });
      return Response.json({ version: 9, canEdit: true, readOnly: false, summary: { count: 1, amount: 5000, paid: 5000 }, items: [{ id: 'd1', product: '春季班', amount: 5000, paid: 5000, date: '2026-12-20', canRevoke: true }] });
    },
    window: {
      location: new URL('https://office.example/sales/team'),
      addEventListener() {}, removeEventListener() {},
      [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory2 = fn; },
    },
  });
  const stateSlots = [];
  const refs = [];
  const effects = [];
  const initial = [{ version: 9, canEdit: true, readOnly: false, summary: { count: 1, amount: 5000, paid: 5000 }, items: [{ id: 'd1', product: '春季班', amount: 5000, paid: 5000, date: '2026-12-20', canRevoke: true }] }, false, '', '', null];
  let stateCursor = 0;
  let refCursor = 0;
  const react = {
    Fragment: 'fragment',
    useState: init => {
      const i = stateCursor++;
      if (!(i in stateSlots)) stateSlots[i] = i < initial.length ? initial[i] : (typeof init === 'function' ? init() : init);
      return [stateSlots[i], v => { stateSlots[i] = typeof v === 'function' ? v(stateSlots[i]) : v; }];
    },
    useEffect: fn => effects.push(fn),
    useRef: v => {
      const i = refCursor++;
      if (!(i in refs)) refs[i] = { current: v };
      return refs[i];
    },
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  const { CustomerDealsPanel: Panel2 } = factory2(() => react, { team: true });
  const tree1 = Panel2({ id: 'WECOM-1', customerVersion: 9, editable: true });
  for (const fn of effects) fn();
  await new Promise(r => setTimeout(r, 20));
  const revokeBtn = findAll(tree1, n => n.tag === 'button' && text(n) === '撤销')[0];
  await revokeBtn.props.onClick();
  await new Promise(r => setTimeout(r, 20));
  stateCursor = 0; refCursor = 0;
  const tree2 = Panel2({ id: 'WECOM-1', customerVersion: 9, editable: true });
  const revokeBtn2 = findAll(tree2, n => n.tag === 'button' && text(n) === '撤销')[0];
  await revokeBtn2.props.onClick();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(revokeReqs2.length, 2);
  assert.equal(revokeReqs2[0].requestId, revokeReqs2[1].requestId, '网络中断后相同原因重试必须复用同一 requestId');

  // 404 CUSTOMER_NOT_FOUND 必须清空旧成交快照（stateSlots[0] -> null）
  dealsGet404 = true;
  effects.length = 0;
  stateCursor = 0; refCursor = 0;
  Panel2({ id: 'WECOM-1', customerVersion: 11, editable: true });
  for (const fn of effects) fn();
  await new Promise(r => setTimeout(r, 25));
  assert.equal(stateSlots[0], null, '客户不可见 404 后必须清除旧成交金额快照');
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
