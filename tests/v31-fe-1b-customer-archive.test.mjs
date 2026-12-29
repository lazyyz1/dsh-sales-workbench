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
  let rootStates;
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
      document:{documentElement:{dataset:{officeUi:"v10"}}},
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
      if (rootStates) {
        const slots = rootStates;
        const index = stateIndex++;
        if (!(index in slots)) slots[index] = typeof init === 'function' ? init() : init;
        return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
      }
      if (stateIndex < states.length) return [states[stateIndex++], () => {}];
      return [typeof init === 'function' ? init() : init, () => {}];
    },
    useEffect(fn) { effects.push(fn); },
    useRef: init => ({ current: init ?? null }),
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  const api = factory(() => react, { team: true });
  // 仅保留根组件的状态。子组件在 render() 中各自初始化，切换页签时不共用状态槽。
  function drawRoot(Component, props, slots) {
    stateIndex = 0;
    rootStates = slots;
    try { return Component(props); }
    finally { rootStates = undefined; }
  }
  return { ...api, drawRoot };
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
  const { VisualList, CrmTodoBoard, CrmStatusPanel, drawRoot } = loadClient(['VisualList', 'CrmTodoBoard', 'CrmStatusPanel']);
  const list = render({
    tag: VisualList,
    props: {
      page: {
        planCounts: { all: 12, late: 2, today: 4, wait: 6, done: 3, stop: 1 },
        uploadCounts: { all: 12, uploaded: 5, unuploaded: 7 },
      },
      items: [],
      filters: { scope: 'mine', planBucket: 'all', uploadState: 'all', sort: 'uncontacted' },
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
  assert.deepEqual(groupLabels, ['全部 12', '已上传 5', '未上传 7']);
  assert.match(text(list), /勿扰 1/);
  assert.match(text(list), /销售一号/);

  const board = render({ tag: CrmTodoBoard, props: { tools: { accounts: [] } }, children: [] });
  assert.equal(findAll(board, n => n.props?.className === 'top').length, 0, 'VisualTop removed');
  assert.equal(findAll(board, n => n.props?.['aria-label'] === '我的计划').length, 0, 'VisualSchedule removed');
  assert.equal(findAll(board, n => n.tag === 'aside').length, 0, '3rd column rail removed');

  // V10 默认在情报栏显示画像。收起后可在中栏切换到画像与计划。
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
  const slots = [{ version: 4, canEdit: true, readOnly: false, customer: wonCard }];
  let drawer = '';
  const draw = () => drawRoot(CrmStatusPanel, { id: wonCard.id, canEdit: true, drawer,
    setDrawer: next => { drawer = typeof next === 'function' ? next(drawer) : next; } }, slots);
  const view = () => {
    const tree = render(draw());
    assert.doesNotMatch(text(tree), /近\s*7\s*天互动|成交交接|成交与交接|交接草稿/);
    return tree;
  };
  const tabs = tree => findAll(tree, n => n.tag === 'button' && n.props.role === 'tab');
  const click = (tree, label) => {
    const matches = findAll(tree, n => n.tag === 'button' && text(n) === label);
    assert.equal(matches.length, 1, label);
    assert.ok(!matches[0].props.disabled, label);
    matches[0].props.onClick();
  };
  const wonView = view();
  assert.equal(findAll(wonView, n => n.tag === 'aside' && n.props?.className === 'dossier-island col').length, 1, '渲染可折叠的核心情报归纳浮岛');
  assert.match(text(wonView), /关键客户事实/);
  assert.deepEqual(tabs(wonView).map(text), ['聊天与录音', '成交记录', '附件']);
  click(wonView, '情报栏');
  assert.equal(drawer, 'hideR');
  let current = view();
  assert.deepEqual(tabs(current).map(text), ['聊天与录音', '画像与计划', '成交记录', '附件']);
  for (const [label, region] of [['画像与计划', '画像与跟进计划'], ['成交记录', '客户成交记录'], ['附件', '附件'], ['聊天与录音', '聊天与录音']]) {
    click(current, label);
    current = view();
    assert.deepEqual(tabs(current).filter(n => n.props['aria-selected']).map(text), [label]);
    assert.equal(findAll(current, n => n.props?.['aria-label'] === region).length, 1, region);
  }
  click(current, '登记成交');
  const editor = findAll(draw(), n => n.tag?.name === 'CrmEditor')[0];
  assert.equal(editor.props.type, 'deal', '已成交客户仍支持继续登记多笔成交');
  editor.props.onCancel();
  click(view(), '在职交接');
  const transfer = findAll(draw(), n => n.tag?.name === 'CustomerTransferModal')[0];
  assert.equal(transfer.props.id, wonCard.id);
  assert.equal(transfer.props.canOffer, true);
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
      { id: 'd3', product: '字符串false不可撤', amount: 1000, paid: 1000, date: '2026-12-20', ownerName: '销售甲', canRevoke: 'false' },
      { id: 'd4', product: '缺字段不可撤', amount: 1000, paid: 1000, date: '2026-12-20', ownerName: '销售甲' },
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

  // 使用带依赖追踪的真实有状态 Hook 夹具验证 /evidence + 分页录音 + 错位响应拦截 + 实际 quoteChoices 断言（P0-01 / §6）
  const createStatefulHarness = (exportNames, { fetch, replaceSrc = s => s } = {}) => {
    let factory;
    const src = replaceSrc(buildClient()).replace(
      '    if (teamMode) return { SalesPanel };',
      '    if (teamMode) return { SalesPanel, ' + exportNames.join(', ') + ' };'
    );
    runInNewContext(src, {
      URL, URLSearchParams, AbortController, AbortSignal, Headers, Response, crypto, setTimeout, clearTimeout,
      fetch: fetch || (async () => Response.json({})),
      window: {
        location: new URL('https://office.example/sales/team'),
        addEventListener() {}, removeEventListener() {},
        [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; },
      },
    });
    const states = [];
    const refs = [];
    const effectSlots = [];
    let pendingEffects = [];
    let sIdx = 0, rIdx = 0, eIdx = 0;
    const react = {
      Fragment: 'fragment',
      useState: init => {
        const i = sIdx++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
      },
      useRef: init => {
        const i = rIdx++;
        if (!(i in refs)) refs[i] = { current: init };
        return refs[i];
      },
      useEffect: (fn, deps) => {
        const i = eIdx++;
        const prev = effectSlots[i];
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
        if (changed) pendingEffects.push({ i, fn, deps });
      },
      createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
    };
    const api = factory(() => react, { team: true });
    const mount = (Comp, props) => {
      sIdx = 0; rIdx = 0; eIdx = 0; pendingEffects = [];
      const tree = Comp(props);
      for (const eff of pendingEffects) {
        if (typeof effectSlots[eff.i]?.cleanup === 'function') effectSlots[eff.i].cleanup();
        const cleanup = eff.fn();
        effectSlots[eff.i] = { deps: eff.deps, cleanup };
      }
      return tree;
    };
    const dispose = () => {
      for (const slot of effectSlots) {
        if (typeof slot?.cleanup === 'function') slot.cleanup();
      }
    };
    return { api, mount, states, refs, dispose };
  };

  // 验证：1) 读取真实 content 剔除撤销/legacy/outgoing；2) 24 条较早截图不挤占较新核验录音；3) 独立拒绝录音 ID 错位、版本错位、非整数原版本(undefined/null/"3")与 reviewed="false"（P0-01 / §6）
  const fetched = [];
  const older24Shots = Array.from({ length: 24 }, (_, idx) => ({
    id: 'm-old-' + idx, source: 'screenshot_vlm', direction: 'incoming',
    content: '旧截图原话' + idx, revokedAt: null,
    occurredAt: new Date(Date.UTC(2026, 11, 10, 0, idx, 0)).toISOString(),
  }));
  const gradeH = createStatefulHarness(['CrmEditor'], {
    fetch: async url => {
      const u = String(url);
      fetched.push(u);
      if (u.includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'x'.repeat(43), expiresAt: Date.now() + 600000 });
      if (u.includes('/evidence')) {
        return Response.json({
          messages: [
            ...older24Shots,
            { id: 'm-ok', source: 'screenshot_vlm', direction: 'incoming', content: '下周报名2个人', revokedAt: null, occurredAt: '2026-12-20T10:00:00Z' },
            { id: 'm-revoked', source: 'screenshot_vlm', direction: 'incoming', content: '已撤销原话', revokedAt: '2026-12-20T11:00:00Z', occurredAt: '2026-12-20T10:01:00Z' },
            { id: 'm-legacy', source: 'legacy_collector', direction: 'incoming', content: '旧采集不采信', revokedAt: null, occurredAt: '2026-12-20T10:02:00Z' },
            { id: 'm-out', source: 'screenshot_vlm', direction: 'outgoing', content: '销售发言不算', revokedAt: null, occurredAt: '2026-12-20T10:03:00Z' },
          ],
          recordings: [
            { recordingId: 'r-no-ver', state: 'ready', speakerReviewPending: false, occurredAt: '2026-12-21T09:50:00Z' },
            { recordingId: 'r-null-ver', state: 'ready', transcriptVersion: null, speakerReviewPending: false, occurredAt: '2026-12-21T09:45:00Z' },
            { recordingId: 'r-str-ver', state: 'ready', transcriptVersion: '3', speakerReviewPending: false, occurredAt: '2026-12-21T09:40:00Z' },
            { recordingId: 'r-bad-id', state: 'ready', transcriptVersion: 2, speakerReviewPending: false, occurredAt: '2026-12-21T09:35:00Z' },
            { recordingId: 'r-bad-ver', state: 'ready', transcriptVersion: 3, speakerReviewPending: false, occurredAt: '2026-12-21T09:30:00Z' },
            { recordingId: 'r-str-rev', state: 'ready', transcriptVersion: 1, speakerReviewPending: false, occurredAt: '2026-12-21T09:25:00Z' },
            { recordingId: 'r-4th-paged', state: 'ready', transcriptVersion: 2, speakerReviewPending: false, occurredAt: '2026-12-21T09:00:00Z' },
            { recordingId: 'r-pending', state: 'ready', transcriptVersion: 1, speakerReviewPending: true, occurredAt: '2026-12-21T08:00:00Z' },
          ],
        });
      }
      if (u.includes('recordingId=r-bad-id')) {
        // 仅 recordingId 不一致（version 一致）→ 必须独立拒绝
        return Response.json({ recordingId: 'r-other', version: 2, reviewed: true, speakerReviewPending: false, lines: [{ index: 0, speaker: '客户', scene: '客户沟通', side: '客户方', primary: true, text: '错ID录音绝不采信' }] });
      }
      if (u.includes('recordingId=r-bad-ver')) {
        // 仅 version 不一致（recordingId 一致）→ 必须独立拒绝
        return Response.json({ recordingId: 'r-bad-ver', version: 5, reviewed: true, speakerReviewPending: false, lines: [{ index: 0, speaker: '客户', scene: '客户沟通', side: '客户方', primary: true, text: '错版本录音绝不采信' }] });
      }
      if (u.includes('recordingId=r-str-rev')) {
        // reviewed 为字符串 "false" → 必须拒绝
        return Response.json({ recordingId: 'r-str-rev', version: 1, reviewed: 'false', speakerReviewPending: false, lines: [{ index: 0, speaker: '客户', scene: '客户沟通', side: '客户方', primary: true, text: '假核验录音绝不采信' }] });
      }
      if (u.includes('recordingId=r-4th-paged') && u.includes('offset=0')) {
        return Response.json({ recordingId: 'r-4th-paged', version: 2, reviewed: true, speakerReviewPending: false, nextOffset: 24, lines: [{ index: 0, speaker: '销售', scene: '客户沟通', side: '我方', primary: true, text: '销售开场' }] });
      }
      if (u.includes('recordingId=r-4th-paged') && u.includes('offset=24')) {
        return Response.json({ recordingId: 'r-4th-paged', version: 2, reviewed: true, speakerReviewPending: false, nextOffset: null, lines: [{ index: 24, speaker: '客户', scene: '客户沟通', side: '客户方', primary: true, text: '第2页核验客户原话' }] });
      }
      return Response.json({ recordingId: u.match(/recordingId=([^&]+)/)?.[1], version: 1, reviewed: true, speakerReviewPending: false, nextOffset: null, lines: [] });
    },
  });
  const editorProps = { type: 'grade', card: { id: 'WECOM-1', stage: 'contacting', grade: { grade: 'B' }, tags: [] }, busy: false, onSave() {}, onCancel() {} };
  gradeH.mount(gradeH.api.CrmEditor, editorProps);
  await new Promise(resolve => setTimeout(resolve, 60));
  const renderedAfterLoad = gradeH.mount(gradeH.api.CrmEditor, editorProps);
  const loadedChoices = plain(gradeH.states[2]);
  assert.equal(loadedChoices[0].evidenceId, 'recording:r-4th-paged:24', '24 条较早截图绝不可挤占较新已核验录音，且较新录音应排第一');
  assert.equal(loadedChoices[1].evidenceId, 'm-ok');
  assert.match(text(renderedAfterLoad), /第2页核验客户原话.*下周报名2个人/);
  assert.doesNotMatch(text(renderedAfterLoad), /已撤销原话|旧采集不采信|错ID录音绝不采信|错版本录音绝不采信|假核验录音绝不采信/);
  assert.ok(!fetched.some(u => /r-pending|r-no-ver|r-null-ver|r-str-ver/.test(u)), '缺少安全整数 transcriptVersion 或待核对说话人的录音绝不拉取');
});

test('FE-1B · 成交撤销幂等(含截断200与版本取消)、403/404清旧数据、交接撤权与日报明细强校验（R-03 / R-04 / P1-07）', async () => {
  const createHarness = (exportNames, { fetch, replaceSrc = s => s, windowExtras = {} } = {}) => {
    let factory;
    const src = replaceSrc(buildClient()).replace(
      '    if (teamMode) return { SalesPanel };',
      '    if (teamMode) return { SalesPanel, ' + exportNames.join(', ') + ' };'
    );
    const unrefTimeout = (fn, ms, ...args) => { const h = setTimeout(fn, ms, ...args); h?.unref?.(); return h; };
    runInNewContext(src, {
      URL, URLSearchParams, AbortController, AbortSignal, Headers, Response, crypto,
      setTimeout: unrefTimeout, clearTimeout,
      setInterval: () => 1, clearInterval() {},
      navigator: { onLine: true, userAgent: 'node' },
      document: { addEventListener() {}, removeEventListener() {}, activeElement: null, body: {}, querySelector: () => null },
      fetch: fetch || (async () => Response.json({})),
      window: {
        location: new URL('https://office.example/sales/team'),
        addEventListener() {}, removeEventListener() {},
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
        ...windowExtras,
        [Symbol.for('dsh-sales-inbox.team-view')]: fn => { factory = fn; },
      },
    });
    const states = [], refs = [], effectSlots = [];
    let pendingEffects = [], sIdx = 0, rIdx = 0, eIdx = 0;
    const react = {
      Fragment: 'fragment',
      useState: init => {
        const i = sIdx++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next; }];
      },
      useRef: init => {
        const i = rIdx++;
        if (!(i in refs)) refs[i] = { current: init };
        return refs[i];
      },
      useEffect: (fn, deps) => {
        const i = eIdx++;
        const prev = effectSlots[i];
        const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, k) => !Object.is(d, prev.deps[k]));
        if (changed) pendingEffects.push({ i, fn, deps });
      },
      createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
    };
    const api = factory(() => react, { team: true });
    const mount = (Comp, props) => {
      sIdx = 0; rIdx = 0; eIdx = 0; pendingEffects = [];
      const tree = Comp(props);
      for (const eff of pendingEffects) {
        if (typeof effectSlots[eff.i]?.cleanup === 'function') effectSlots[eff.i].cleanup();
        const cleanup = eff.fn();
        effectSlots[eff.i] = { deps: eff.deps, cleanup };
      }
      return tree;
    };
    const dispose = () => {
      for (const slot of effectSlots) {
        if (typeof slot?.cleanup === 'function') slot.cleanup();
      }
    };
    return { api, mount, states, refs, dispose };
  };

  // 1. P1-07: 日报成交明细严格校验：空对象/数组summary/null明细/团队合计错工作号均报错；summary.sales=null 显示 — 而非 0
  for (const [label, props, payload] of [
    ['HTTP 200 空对象', { date: '2026-12-21', accountId: 'acc-1', onClose() {} }, {}],
    ['summary 为数组', { date: '2026-12-21', accountId: 'acc-1', onClose() {} }, { date: '2026-12-21', accountId: 'acc-1', summary: [], dealDetails: [] }],
    ['dealDetails 含 null', { date: '2026-12-21', accountId: 'acc-1', onClose() {} }, { date: '2026-12-21', accountId: 'acc-1', summary: { sales: 0 }, dealDetails: [null] }],
    ['团队合计收到其他工作号', { date: '2026-12-21', accountId: '', onClose() {} }, { date: '2026-12-21', accountId: 'acc-other', summary: { sales: 1 }, dealDetails: [] }],
  ]) {
    const hBad = createHarness(['DailyDealDetails'], { fetch: async () => Response.json(payload) });
    hBad.mount(hBad.api.DailyDealDetails, props);
    await new Promise(r => setTimeout(r, 20));
    const badView = hBad.mount(hBad.api.DailyDealDetails, props);
    assert.match(text(badView), /成交明细响应不完整或与筛选条件不匹配/, label + ' 必须渲染错误提示');
    assert.doesNotMatch(text(badView), /成交 0 单/, label + ' 绝不显示假 0');
  }
  const hNull = createHarness(['DailyDealDetails'], {
    fetch: async () => Response.json({ date: '2026-12-21', accountId: null, summary: { sales: null, saleAmount: null, payments: null, paymentAmount: null }, dealDetails: [] }),
  });
  hNull.mount(hNull.api.DailyDealDetails, { date: '2026-12-21', accountId: '', onClose() {} });
  await new Promise(r => setTimeout(r, 20));
  const nullView = hNull.mount(hNull.api.DailyDealDetails, { date: '2026-12-21', accountId: '', onClose() {} });
  assert.match(text(nullView), /成交 — 单 · 金额 — · 收款 — 笔 · 已收 —/, 'null 数值必须显示 — 而非 0');

  // 2. R-04 + R-03: 有状态依赖追踪测试：HTTP 200 截断 JSON 重试复用同一 requestId；版本变化取消后 busyId 重置；404/403 真正由 catch 分支清除旧快照与写按钮
  const revokeReqs = [];
  let revokeMode = 'truncated';
  let getMode = 'ok';
  const dealsH = createHarness(['CustomerDealsPanel'], {
    replaceSrc: s => s.replace('const askText = ', 'const askText = () => Promise.resolve("客户退款"); const _unusedAskText = '),
    fetch: async (url, init) => {
      if (String(url).includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'm'.repeat(43), expiresAt: Date.now() + 600000 });
      if (String(url).includes('/deals/revoke')) {
        revokeReqs.push(JSON.parse(init.body));
        if (revokeMode === 'truncated') return new Response('{broken-json', { status: 200, headers: { 'content-type': 'application/json' } });
        if (revokeMode === '403') return new Response(JSON.stringify({ code: 'READ_ONLY', error: '只读' }), { status: 403 });
        return Response.json({ deal: { id: 'd1', status: 'revoked' }, version: 10 });
      }
      if (getMode === '404') return new Response(JSON.stringify({ code: 'CUSTOMER_NOT_FOUND', error: '不存在' }), { status: 404 });
      return Response.json({ version: 9, canEdit: true, readOnly: false, summary: { count: 1, amount: 5000, paid: 5000 }, items: [{ id: 'd1', product: '春季班', amount: 5000, paid: 5000, date: '2026-12-20', canRevoke: true }] });
    },
  });
  // 初次加载获取成交快照（[id] 依赖后续不变，绝不靠重跑清空状态！）
  dealsH.mount(dealsH.api.CustomerDealsPanel, { id: 'WECOM-1', customerVersion: 9, editable: true });
  await new Promise(r => setTimeout(r, 25));
  const loadedTree = dealsH.mount(dealsH.api.CustomerDealsPanel, { id: 'WECOM-1', customerVersion: 9, editable: true });
  assert.match(text(loadedTree), /¥5,000/);

  // 第一次撤销遭遇 HTTP 200 截断 JSON → 保留原 requestId
  await findAll(loadedTree, n => n.tag === 'button' && text(n) === '撤销')[0].props.onClick();
  await new Promise(r => setTimeout(r, 20));
  const afterTruncTree = dealsH.mount(dealsH.api.CustomerDealsPanel, { id: 'WECOM-1', customerVersion: 9, editable: true });
  assert.equal(dealsH.states[3], '', '失败后 busyId 已清零');
  // 第二次同原因重试（模拟返回 403 READ_ONLY）→ 复用同一 requestId，且 403 立即降为只读隐藏写按钮
  revokeMode = '403';
  await findAll(afterTruncTree, n => n.tag === 'button' && text(n) === '撤销')[0].props.onClick();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(revokeReqs.length, 2);
  assert.equal(revokeReqs[0].requestId, revokeReqs[1].requestId, 'HTTP 200 截断 JSON 后重试必须复用同一 requestId');
  const after403Tree = dealsH.mount(dealsH.api.CustomerDealsPanel, { id: 'WECOM-1', customerVersion: 9, editable: true });
  assert.equal(findAll(after403Tree, n => n.tag === 'button' && /登记成交|撤销/.test(text(n))).length, 0, '撤销返回 403 READ_ONLY 后必须立即隐藏写按钮');

  // 版本变化触发重新 GET 并返回 404（id 未变，证明是 404 catch 真正清除了旧金额快照）
  getMode = '404';
  dealsH.mount(dealsH.api.CustomerDealsPanel, { id: 'WECOM-1', customerVersion: 11, editable: true });
  await new Promise(r => setTimeout(r, 25));
  const after404Tree = dealsH.mount(dealsH.api.CustomerDealsPanel, { id: 'WECOM-1', customerVersion: 11, editable: true });
  assert.equal(dealsH.states[0], null, 'GET 404 必须真正清除旧成交快照');
  assert.doesNotMatch(text(after404Tree), /¥5,000/);

  // R-04 / P1-04: 交错测试：v9 撤销 d1 在途 → 切 v10 清零 → v10 发起撤销 d2（busyId='d2'）→ 旧 v9 迟到落袋绝不能清掉新请求的 busyId='d2'
  let resolveRevokeD1, resolveRevokeD2;
  let markD1Started, markD2Started;
  const d1Started = new Promise(r => { markD1Started = r; });
  const d2Started = new Promise(r => { markD2Started = r; });
  const dealsH2 = createHarness(['CustomerDealsPanel'], {
    replaceSrc: s => s.replace('const askText = ', 'const askText = () => Promise.resolve("核对撤单"); const _unusedAskText = '),
    fetch: async (url, init) => {
      if (String(url).includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'n'.repeat(43), expiresAt: Date.now() + 600000 });
      if (String(url).includes('/deals/revoke')) {
        const body = JSON.parse(init.body);
        if (body.dealId === 'd1') {
          markD1Started();
          return new Promise(r => { resolveRevokeD1 = r; });
        }
        markD2Started();
        return new Promise(r => { resolveRevokeD2 = r; });
      }
      return Response.json({
        version: 9, canEdit: true, readOnly: false,
        summary: { count: 2, amount: 9000, paid: 9000 },
        items: [
          { id: 'd1', product: '春季班', amount: 5000, paid: 5000, date: '2026-12-20', canRevoke: true },
          { id: 'd2', product: '秋季班', amount: 4000, paid: 4000, date: '2026-12-21', canRevoke: true },
        ],
      });
    },
  });
  dealsH2.mount(dealsH2.api.CustomerDealsPanel, { id: 'WECOM-1', customerVersion: 9, editable: true });
  await new Promise(r => setTimeout(r, 25));
  const slowTreeV9 = dealsH2.mount(dealsH2.api.CustomerDealsPanel, { id: 'WECOM-1', customerVersion: 9, editable: true });
  findAll(slowTreeV9, n => n.tag === 'button' && text(n) === '撤销')[0].props.onClick();
  await d1Started;
  assert.equal(dealsH2.states[3], 'd1', 'v9 撤销 d1 在途时 busyId 为 d1');
  // 切到 v10：清理旧撤销并复位 busyId
  dealsH2.mount(dealsH2.api.CustomerDealsPanel, { id: 'WECOM-1', customerVersion: 10, editable: true });
  assert.equal(dealsH2.states[3], '', 'customerVersion 变化取消在途撤销时 busyId 必须立即复位');
  await new Promise(r => setTimeout(r, 25));
  const slowTreeV10 = dealsH2.mount(dealsH2.api.CustomerDealsPanel, { id: 'WECOM-1', customerVersion: 10, editable: true });
  // v10 发起撤销 d2
  findAll(slowTreeV10, n => n.tag === 'button' && text(n) === '撤销')[1].props.onClick();
  await d2Started;
  assert.equal(dealsH2.states[3], 'd2', 'v10 撤销 d2 在途时 busyId 为 d2');
  // 此时旧 v9 的 d1 响应迟到 → 绝不得把 d2 的 busyId 清空
  resolveRevokeD1(Response.json({ ok: true }));
  await new Promise(r => setTimeout(r, 25));
  assert.equal(dealsH2.states[3], 'd2', '旧 v9 撤销迟到落袋后绝不得清掉新 v10 的 busyId');
  // 新 v10 完成后再正常释放
  resolveRevokeD2(Response.json({ ok: true }));
  await new Promise(r => setTimeout(r, 25));
  assert.equal(dealsH2.states[3], '', '当前最新撤销完成后正常清零 busyId');

  // 3. R-03 / P1-03: 交接确认弹窗打开期间 canOffer 降为 false 绝不发出 offer；请求在途期间 canOffer 降为 false 时 busy 复位且弹窗可正常关闭
  let resolveConfirm;
  const transferCalls = [];
  const trH = createHarness(['CustomerTransferModal'], {
    replaceSrc: s => s.replace('const askConfirm = ', 'const askConfirm = () => new Promise(r => { window.__captureConfirm(r); }); const _unusedAskConfirm = '),
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      transferCalls.push(body.action);
      if (body.action === 'list') return Response.json({ pending: [], mine: [] });
      if (body.action === 'lookup') return Response.json({ version: 2, options: [{ name: '李同事', account: '企微二号', userId: 'u_li', receiverId: 'P-li' }] });
      return Response.json({ ok: true });
    },
    windowExtras: { __captureConfirm: r => { resolveConfirm = r; } },
  });
  trH.mount(trH.api.CustomerTransferModal, { id: 'WECOM-1', customerName: '张校长', canOffer: true, onClose() {} });
  await new Promise(r => setTimeout(r, 25));
  const trTree = trH.mount(trH.api.CustomerTransferModal, { id: 'WECOM-1', customerName: '张校长', canOffer: true, onClose() {} });
  const offerBtn = findAll(trTree, n => n.tag === 'button' && text(n) === '交给 TA')[0];
  assert.ok(offerBtn, '发起人应看到交给 TA 按钮');
  offerBtn.props.onClick();
  assert.equal(typeof resolveConfirm, 'function', 'askConfirm 应已挂起等待确认');
  trH.mount(trH.api.CustomerTransferModal, { id: 'WECOM-1', customerName: '张校长', canOffer: false, onClose() {} });
  resolveConfirm(true);
  await new Promise(r => setTimeout(r, 25));
  assert.ok(!transferCalls.includes('offer'), '确认前撤权即便确认框最终点确定也绝不得发出 offer');

  // P1-03: offer 已发出且在途期间 canOffer 降为 false → 立即复位 busy=false，调用弹窗关闭回调必须成功关闭
  let markOfferInFlight, resolveOfferInFlight;
  const offerInFlight = new Promise(r => { markOfferInFlight = r; });
  let closedCount = 0;
  const trH2 = createHarness(['CustomerTransferModal'], {
    replaceSrc: s => s.replace('const askConfirm = ', 'const askConfirm = () => Promise.resolve(true); const _unusedAskConfirm = '),
    fetch: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.action === 'list') return Response.json({ pending: [], mine: [] });
      if (body.action === 'lookup') return Response.json({ version: 2, options: [{ name: '李同事', account: '企微二号', userId: 'u_li', receiverId: 'P-li' }] });
      if (body.action === 'offer') {
        markOfferInFlight();
        return new Promise(r => { resolveOfferInFlight = r; });
      }
      return Response.json({ ok: true });
    },
  });
  trH2.mount(trH2.api.CustomerTransferModal, { id: 'WECOM-1', customerName: '张校长', canOffer: true, onClose: () => { closedCount += 1; } });
  await new Promise(r => setTimeout(r, 25));
  const tr2Tree = trH2.mount(trH2.api.CustomerTransferModal, { id: 'WECOM-1', customerName: '张校长', canOffer: true, onClose: () => { closedCount += 1; } });
  findAll(tr2Tree, n => n.tag === 'button' && text(n) === '交给 TA')[0].props.onClick();
  await offerInFlight;
  assert.equal(trH2.states[3], true, 'offer 在途时 busy 为 true');
  // 在途降权
  const tr2Demoted = trH2.mount(trH2.api.CustomerTransferModal, { id: 'WECOM-1', customerName: '张校长', canOffer: false, onClose: () => { closedCount += 1; } });
  assert.equal(trH2.states[3], false, 'offer 在途降权后 busy 必须立即复位为 false');
  resolveOfferInFlight(Response.json({ ok: true }));
  await new Promise(r => setTimeout(r, 20));
  const tr2After = trH2.mount(trH2.api.CustomerTransferModal, { id: 'WECOM-1', customerName: '张校长', canOffer: false, onClose: () => { closedCount += 1; } });
  tr2After.props.onClose();
  assert.equal(closedCount, 1, '降权后弹窗必须可正常关闭而不被 busy 永久卡死');
  trH2.dispose();

  // 4. R-03 / P1-02: CrmStatusPanel 写入403、速记404 与成交撤销403均同步锁定整张客户卡；CoachPanel 返回 403 锁死
  let dealPosts = 0;
  let notePosts = 0;
  let crmDetailMode = 'edit';
  const crmH = createHarness(['CrmStatusPanel'], {
    fetch: async (url, init) => {
      const u = String(url);
      if (u.includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'p'.repeat(43), expiresAt: Date.now() + 600000 });
      if (u.includes('/tags/suggestions')) return Response.json({ customHot: [] });
      if (u.includes('/quick-note') && init?.method === 'POST') {
        notePosts += 1;
        return new Response(JSON.stringify({ code: 'CUSTOMER_NOT_FOUND', error: '客户不存在' }), { status: 404 });
      }
      if (u.includes('/deals') && init?.method === 'POST') {
        dealPosts += 1;
        crmDetailMode = 'readonly';
        return new Response(JSON.stringify({ code: 'READ_ONLY', error: '只读不可写' }), { status: 403 });
      }
      if (u.includes('/followups')) {
        return Response.json({ version: 1, canEdit: crmDetailMode === 'edit', mediaRevision: 1, items: [], counts: { overdue: 0, today: 0, waiting: 0, done: 0 }, today: [], summaryByCustomer: {} });
      }
      if (u.includes('/customers/WECOM-1')) {
        const can = crmDetailMode === 'edit';
        return Response.json({ version: 4, canEdit: can, readOnly: !can, customer: { id: 'WECOM-1', name: '张校长', stage: 'contacting', canEdit: can, readOnly: !can, tags: [] } });
      }
      return Response.json({ ok: true });
    },
  });
  const crmProps = { id: 'WECOM-1', canEdit: true, evidenceRevision: 0 };
  crmH.mount(crmH.api.CrmStatusPanel, crmProps);
  await new Promise(r => setTimeout(r, 25));
  const crmLoaded = crmH.mount(crmH.api.CrmStatusPanel, crmProps);
  const vcLoaded = findAll(crmLoaded, n => typeof n.tag === 'function' && n.tag.name === 'VisualConversation')[0];
  const stageBtn = findAll(vcLoaded?.props?.heading, n => n.tag === 'button' && n.props?.['aria-label'] === '编辑阶段')[0];
  assert.ok(stageBtn, '可写态应渲染编辑阶段按钮');
  stageBtn.props.onClick();
  const crmWithEditor = crmH.mount(crmH.api.CrmStatusPanel, crmProps);
  const editorNode = findAll(crmWithEditor, n => typeof n.tag === 'function' && n.tag.name === 'CrmEditor')[0];
  assert.ok(editorNode, '打开了阶段/成交编辑弹窗');
  await assert.rejects(() => editorNode.props.onSave('deal', { path: '/customers/WECOM-1/deals', body: { product: '春季班', amount: 1000, paid: 1000, date: '2026-12-21' } }));
  assert.equal(dealPosts, 1);
  await new Promise(r => setTimeout(r, 20));
  const crmAfter403 = crmH.mount(crmH.api.CrmStatusPanel, crmProps);
  const vcAfter403 = findAll(crmAfter403, n => typeof n.tag === 'function' && n.tag.name === 'VisualConversation')[0];
  assert.equal(findAll(crmAfter403, n => typeof n.tag === 'function' && n.tag.name === 'CrmEditor').length, 0, '403 READ_ONLY 后必须立即关闭编辑弹窗');
  assert.equal(findAll(vcAfter403?.props?.heading, n => n.tag === 'button' && n.props?.['aria-label'] === '编辑阶段').length, 0, '403 READ_ONLY 后必须立即锁定写按钮');
  crmH.dispose();

  // P1-02: 速记遭遇 404 CUSTOMER_NOT_FOUND → 立即进入 gone 态且旧回调绝不再发二次 POST；成交子面板 onRevoked 同步隐藏父页头写按钮
  let note404Posts = 0;
  const crmNoteH = createHarness(['CrmStatusPanel'], {
    fetch: async (url, init) => {
      const u = String(url);
      if (u.includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'z'.repeat(43), expiresAt: Date.now() + 600000 });
      if (u.includes('/tags/suggestions')) return Response.json({ customHot: [] });
      if (u.includes('/quick-note') && init?.method === 'POST') {
        note404Posts += 1;
        return new Response(JSON.stringify({ code: 'CUSTOMER_NOT_FOUND', error: '客户不存在' }), { status: 404 });
      }
      if (u.includes('/followups')) return Response.json({ version: 1, canEdit: true, mediaRevision: 1, items: [] });
      if (u.includes('/customers/WECOM-1')) return Response.json({ version: 4, canEdit: true, readOnly: false, customer: { id: 'WECOM-1', name: '张校长', stage: 'contacting', canEdit: true, readOnly: false, tags: [] } });
      return Response.json({ ok: true });
    },
  });
  crmNoteH.mount(crmNoteH.api.CrmStatusPanel, crmProps);
  await new Promise(r => setTimeout(r, 25));
  const crmNoteTree = crmNoteH.mount(crmNoteH.api.CrmStatusPanel, crmProps);
  const vcNote = findAll(crmNoteTree, n => typeof n.tag === 'function' && n.tag.name === 'VisualConversation')[0];
  await assert.rejects(() => vcNote.props.onSubmitNote('回电一次'));
  assert.equal(note404Posts, 1);
  // 再次用旧回调提交 → editableRef 已锁，直接拒发，POST 仍为 1
  await assert.rejects(() => vcNote.props.onSubmitNote('再次提交'), { code: 'READ_ONLY' });
  assert.equal(note404Posts, 1, '速记 404 后旧回调绝不得再次发出 POST');
  const crmAfterNote404 = crmNoteH.mount(crmNoteH.api.CrmStatusPanel, crmProps);
  assert.match(text(crmAfterNote404), /客户不存在或已不在你可查看的范围内/, '速记 404 后客户卡应进入 gone 状态');
  crmNoteH.dispose();

  // P1-02: 成交子面板触发 onRevoked(403 READ_ONLY) → 父级页头写按钮（编辑阶段/登记成交）立即消失
  let dealsParentMode = 'edit';
  const crmDealsParentH = createHarness(['CrmStatusPanel'], {
    fetch: async url => {
      const u = String(url);
      if (u.includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'y'.repeat(43), expiresAt: Date.now() + 600000 });
      if (u.includes('/tags/suggestions')) return Response.json({ customHot: [] });
      if (u.includes('/followups')) return Response.json({ version: 1, canEdit: dealsParentMode === 'edit', mediaRevision: 1, items: [] });
      if (u.includes('/customers/WECOM-1')) {
        const can = dealsParentMode === 'edit';
        return Response.json({ version: 4, canEdit: can, readOnly: !can, customer: { id: 'WECOM-1', name: '张校长', stage: 'contacting', canEdit: can, readOnly: !can, tags: [] } });
      }
      return Response.json({ ok: true });
    },
  });
  crmDealsParentH.mount(crmDealsParentH.api.CrmStatusPanel, crmProps);
  await new Promise(r => setTimeout(r, 25));
  const dpTree1 = crmDealsParentH.mount(crmDealsParentH.api.CrmStatusPanel, crmProps);
  const vcDp1 = findAll(dpTree1, n => typeof n.tag === 'function' && n.tag.name === 'VisualConversation')[0];
  findAll(vcDp1.props.heading, n => n.tag === 'button' && text(n) === '成交记录')[0].props.onClick();
  const dpTree2 = crmDealsParentH.mount(crmDealsParentH.api.CrmStatusPanel, crmProps);
  const vcDp2 = findAll(dpTree2, n => typeof n.tag === 'function' && n.tag.name === 'VisualConversation')[0];
  const dealsChild = findAll(vcDp2, n => typeof n.tag === 'function' && n.tag.name === 'CustomerDealsPanel')[0];
  assert.ok(dealsChild?.props?.onRevoked, 'CrmStatusPanel 必须向 CustomerDealsPanel 透传 onRevoked');
  // P1-02: DEAL_NOT_FOUND 绝不能清空整张客户卡
  dealsChild.props.onRevoked(Object.assign(new Error('成交不存在'), { status: 404, code: 'DEAL_NOT_FOUND' }));
  const dpAfterDeal404 = crmDealsParentH.mount(crmDealsParentH.api.CrmStatusPanel, crmProps);
  assert.doesNotMatch(text(dpAfterDeal404), /客户不存在或已不在你可查看的范围内/, 'DEAL_NOT_FOUND 不得误判为客户消失');
  dealsParentMode = 'readonly';
  dealsChild.props.onRevoked(Object.assign(new Error('只读'), { status: 403, code: 'READ_ONLY' }));
  await new Promise(r => setTimeout(r, 20));
  const dpTreeAfter = crmDealsParentH.mount(crmDealsParentH.api.CrmStatusPanel, crmProps);
  const vcDpAfter = findAll(dpTreeAfter, n => typeof n.tag === 'function' && n.tag.name === 'VisualConversation')[0];
  assert.equal(findAll(vcDpAfter?.props?.heading, n => n.tag === 'button' && n.props?.['aria-label'] === '编辑阶段').length, 0, '子面板 403 传播后父页头写按钮必须立即消失');
  crmDealsParentH.dispose();

  // CoachChatPanel 403 READ_ONLY 清空内容、锁死并回调 onRevoked
  let coachRevokedCode = null;
  const coachH = createHarness(['CoachChatPanel'], {
    fetch: async url => {
      if (String(url).includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'q'.repeat(43), expiresAt: Date.now() + 600000 });
      if (String(url).includes('/coach/suggestions')) return Response.json({ items: [] });
      return new Response(JSON.stringify({ code: 'READ_ONLY', error: '只读不可调用军师' }), { status: 403 });
    },
  });
  const coachProps = { customerId: 'WECOM-1', card: { id: 'WECOM-1', name: '张校长' }, plan: { data: { mediaRevision: 1 } }, onRevoked: c => { coachRevokedCode = c; } };
  const coachTree0 = coachH.mount(coachH.api.CoachChatPanel, coachProps);
  findAll(coachTree0, n => n.tag === 'textarea')[0].props.onChange({ target: { value: '怎么跟进' } });
  const coachTree = coachH.mount(coachH.api.CoachChatPanel, coachProps);
  const coachForm = findAll(coachTree, n => n.tag === 'form')[0];
  assert.ok(coachForm, '应找到军师提交表单');
  await coachForm.props.onSubmit({ preventDefault() {} });
  await new Promise(r => setTimeout(r, 20));
  const coachAfter = coachH.mount(coachH.api.CoachChatPanel, coachProps);
  assert.equal(coachRevokedCode, 'READ_ONLY', 'CoachChatPanel 收到 READ_ONLY 必须通知父级撤权');
  assert.equal(coachH.states[0].length, 0, 'CoachChatPanel 收到 READ_ONLY 必须清空对话内容');
  assert.match(text(coachAfter), /当前为只读模式/, 'CoachChatPanel 必须展示锁定提示');
  assert.equal(findAll(coachAfter, n => n.tag === 'form').length, 0, 'CoachChatPanel 锁定后必须隐藏提交表单');
  coachH.dispose();

  // 5. R-06 / P1-08 / P2-01: 日程轮询遭遇 403 MOBILE_SALES_REVOKED 同时清除 scheduleData 与客户列表快照；窄屏点击任务切 profile 且不启用 showR 遮罩
  let todoMode = 'ok';
  const todoH = createHarness(['CrmTodoBoard'], {
    windowExtras: { innerWidth: 800 },
    fetch: async url => {
      const u = String(url);
      if (u.includes('/pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'r'.repeat(43), expiresAt: Date.now() + 600000 });
      if (u.includes('/customers/followups')) {
        if (todoMode === 'revoked') return new Response(JSON.stringify({ code: 'MOBILE_SALES_REVOKED', error: '销售权限已撤回' }), { status: 403 });
        return Response.json({
          serverNow: '2026-12-21T10:00:00Z',
          items: [],
          counts: { overdue: 0, today: 3, waiting: 0, done: 0 },
          today: [{ id: 't1', customerId: 'WECOM-1', customerName: '涉密旧客户', title: '旧日程任务', dueAt: '2026-12-21T15:00:00Z', state: 'open' }],
          summaryByCustomer: { 'WECOM-1': { count: 1 } },
        });
      }
      if (u.includes('/customers?')) {
        return Response.json({ items: [{ id: 'WECOM-1', name: '涉密旧客户', canEdit: true }], total: 1 });
      }
      return Response.json({ ok: true });
    },
  });
  todoH.mount(todoH.api.CrmTodoBoard, { revision: 1, tools: {}, leads: [] });
  await new Promise(r => setTimeout(r, 25));
  todoH.mount(todoH.api.CrmTodoBoard, { revision: 1, tools: {}, leads: [] });
  await new Promise(r => setTimeout(r, 25));
  const todoLoaded = todoH.mount(todoH.api.CrmTodoBoard, { revision: 1, tools: {}, leads: [] });
  assert.ok(todoH.states.some(s => s && s.counts?.today === 3), '初次加载成功应写入 scheduleData 缓存');
  assert.ok(todoH.states[2]?.items?.length === 1, '初次加载成功应存在客户列表快照');
  // 打开待办抽屉并点击任务（窄屏 innerWidth=800）→ 验证绝不设置 drawer='showR'
  todoH.states[14] = { bucket: 'active' };
  const todoWithQueue = todoH.mount(todoH.api.CrmTodoBoard, { revision: 1, tools: {}, leads: [] });
  const queueModal = findAll(todoWithQueue, n => typeof n.tag === 'function' && n.tag.name === 'PlanQueue')[0];
  assert.ok(queueModal?.props?.onPick);
  queueModal.props.onPick({ id: 't1', customerId: 'WECOM-1', state: 'open' });
  const todoAfterPick = todoH.mount(todoH.api.CrmTodoBoard, { revision: 1, tools: {}, leads: [] });
  assert.equal(todoH.states[13], '', '窄屏点击任务绝不得激活已下线的 showR 遮罩');
  assert.ok(findAll(todoAfterPick, n => typeof n.tag === 'function' && n.tag.name === 'CrmStatusPanel')[0]?.props?.focusTask?.id === 't1');
  // 随后日程轮询返回 403 MOBILE_SALES_REVOKED → 同时清除 scheduleData 与 page 客户列表快照
  todoMode = 'revoked';
  todoH.mount(todoH.api.CrmTodoBoard, { revision: 2, tools: {}, leads: [] });
  await new Promise(r => setTimeout(r, 25));
  todoH.mount(todoH.api.CrmTodoBoard, { revision: 2, tools: {}, leads: [] });
  assert.equal(todoH.states.some(s => s && s.counts?.today === 3), false, '撤权读取失败后必须立即清除 scheduleData 缓存');
  assert.equal(todoH.states[2], null, '撤权读取失败后必须同步清空旧客户列表快照（P1-08）');
  todoH.dispose();
  dealsH.dispose(); dealsH2.dispose(); trH.dispose();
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
