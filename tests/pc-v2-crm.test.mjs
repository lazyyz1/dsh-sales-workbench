import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

// 电脑端新版客户跟进：待办列表、客户状态卡、编辑表单。假 React 只检查结构，纯逻辑直接调用。
function load(exportsList, { fetch, states = [] } = {}) {
  let factory;
  let index = 0;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportsList.join(', ') + ' };');
  runInNewContext(client, { URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, setTimeout, clearTimeout, fetch, Event,
    crypto: webcrypto, Intl, window: { dispatchEvent() {}, location: new URL('http://localhost/'), setTimeout: callback => queueMicrotask(callback),
      [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
  const react = {
    Fragment: 'fragment',
    useState: value => [index < states.length ? states[index++] : typeof value === 'function' ? value() : value, () => {}],
    useEffect() {},
    useRef: () => ({ current: null }),
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  return factory(() => react, { team: true });
}
const render = node => !node || typeof node !== 'object' ? node
  : typeof node.tag === 'function' ? render(node.tag({ ...node.props, children: node.children }))
    : { ...node, children: node.children.map(render) };
const text = node => node == null || node === false || node === true ? '' : typeof node !== 'object' ? String(node) : node.children.map(text).join('');
const component = (tag, props) => render({ tag, props, children: [] });

const card = {
  id: 'WECOM-0123456789abcdef01234567', name: '李老师', ownerId: 'sales', stage: 'contacting', terminalType: null, terminalReason: '',
  wakeAt: null, nextFollowAt: '2026-12-10', nextStep: '发报价单', grade: { grade: 'A', decayed: true }, tags: [{ kind: 'need', value: '企业培训' }],
  contactRestricted: false, aiPendingSuggestion: { type: 'sleeping', reason: '客户说过年后再说', quote: '年后再联系吧', wakeAt: '2027-02-20', signature: 's' },
  actionBucket: { bucket: 'P1_DUE', reason: 'follow_due', dueDate: '2026-12-10', evidenceCoverage: 'chat', touchedToday: false },
  events: [{ type: 'follow', at: '2026-12-08T03:00:00Z', text: '电话沟通了需求', actor: '周佳玥' }],
};

test('6 维客户画像组件按后端精确 6 键渲染摘要、原文引用与 AI 候选', () => {
  const portrait = {
    version: 'p-v2',
    summary: '广州 · 少儿英语 · 120人单店',
    fields: {
      city: { label: '所在城市', value: '广州', state: 'value', manual: false, quote: '我们在广州天河', at: '2026-12-10T02:00:00Z', candidates: [] },
      subject: { label: '经营科目', value: '少儿英语', state: 'value', manual: true, quote: null, at: null, candidates: [{ value: '英语+托管' }] },
      scale: { label: '校区与学员规模', value: '120人单店', state: 'value', manual: false, quote: null, at: null, candidates: [] },
      needDirection: { label: '核心需求方向', value: '暑期招生', category: '招生获客', state: 'value', manual: false, quote: null, at: null, candidates: [] },
      blocker: { label: '未转化卡点/顾虑', value: null, state: 'unknown', manual: false, quote: null, at: null, candidates: [] },
      decision: { label: '决策人关系', value: '李校长本人', state: 'value', manual: false, quote: null, at: null, candidates: [] },
    },
  };
  const { CrmPortraitGrid } = load(['CrmPortraitGrid'], { states: [portrait, false, ''] });
  const out = text(component(CrmPortraitGrid, { id: card.id, editable: true }));
  for (const label of ['广州 · 少儿英语 · 120人单店', '所在城市', '我们在广州天河', '招生获客', 'AI 新发现：英语+托管', '待沟通明确', '李校长本人']) {
    assert.ok(out.includes(label), label);
  }
});

test('极简客户行只展示称呼、等级、紧凑添加时间与上传/勿扰/只读状态，不展示旧跟进噪点', () => {
  const { CrmRow } = load(['CrmRow']);
  const now = '2026-12-10T08:00:00Z';
  const row = text(component(CrmRow, {
    card: { ...card, enteredAt: '2026-12-09T03:05:00Z', uploadState: 'uploaded', ownerName: '沈岚' },
    now,
    onOpen() {},
  }));
  for (const label of ['李老师', 'A 级', '12-09 11:05', '已上传']) {
    assert.ok(row.includes(label), label);
  }
  assert.doesNotMatch(row, /未联系|跟进中|新客户|今天需跟进|下一步|建议待确认|今天到期|沈岚/);

  const multi = text(component(CrmRow, {
    card: { ...card, enteredAt: '2025-11-09T04:07:00Z', grade: { grade: 'pending' }, uploadState: 'unuploaded', wecomAccountName: '二号工作号' },
    now,
    showSource: true,
    onOpen() {},
  }));
  assert.match(multi, /待分级/);
  assert.match(multi, /2025-11-09/);
  assert.match(multi, /二号工作号/);
  assert.match(multi, /未上传/);
});

test('客户状态卡显示 AI 建议、状态行、编辑入口和最近动态，只读时不显示编辑', () => {
  const { CrmStatusPanel } = load(['CrmStatusPanel'], { states: [{ version: 3, evidenceCoverage: 'covered', customer: card }] });
  const view = text(component(CrmStatusPanel, { id: card.id, canEdit: true }));
  for (const label of ['AI 建议', '休眠', '年后再联系吧', '建议唤醒日 · 2027-02-20', '采纳', '忽略', '阶段', '评级', 'A · 已降级',
    '待办分组', '今天跟进 · 今天需跟进', '下一步', '发报价单', '需求 · 企业培训', '登记成交', '最近动态', '电话沟通了需求']) {
    assert.ok(view.includes(label), label);
  }
  const { CrmStatusPanel: readOnlyPanel } = load(['CrmStatusPanel'], { states: [{ version: 3, customer: card }] });
  const readOnly = text(component(readOnlyPanel, { id: card.id, canEdit: false }));
  assert.doesNotMatch(readOnly, /采纳|登记成交|改/);
});

test('编辑表单：阶段按需要补结束原因或唤醒日，登记成交填写金额与日期', () => {
  const { CrmEditor } = load(['CrmEditor'], { states: ['lost'] });
  assert.match(text(component(CrmEditor, { type: 'stage', card, onSave() {}, onCancel() {} })), /结束原因.*明确拒绝/);
  const sleeping = load(['CrmEditor'], { states: ['sleeping'] }).CrmEditor;
  assert.match(text(component(sleeping, { type: 'stage', card, onSave() {}, onCancel() {} })), /唤醒日/);
  const won = load(['CrmEditor'], { states: ['won'] }).CrmEditor;
  assert.match(text(component(won, { type: 'stage', card, onSave() {}, onCancel() {} })), /去登记成交/);
  const { CrmEditor: deal } = load(['CrmEditor']);
  const form = text(component(deal, { type: 'deal', card, suggestion: { amount: 1200, product: '年卡' }, onSave() {}, onCancel() {} }));
  for (const label of ['登记成交', '成交金额（元）', '已付金额（元）', '成交日期', '产品（选填）', '确认登记']) assert.ok(form.includes(label), label);
});

test('阶段补丁、错误分类、默认分组与日期文案与手机端规则一致', () => {
  const { crmStagePatch, crmErrorAction, crmDefaultBucket, crmDue, crmPlanBlocked } =
    load(['crmStagePatch', 'crmErrorAction', 'crmDefaultBucket', 'crmDue', 'crmPlanBlocked']);
  const now = Date.parse('2026-12-09T04:00:00Z');
  assert.deepEqual({ ...crmStagePatch('lost', 'budget', card) }, { stage: 'lost', terminalReason: 'budget' });
  assert.throws(() => crmStagePatch('lost', '', card), /结束原因/);
  assert.deepEqual({ ...crmStagePatch('sleeping', '2026-12-10', card, now) }, { stage: 'sleeping', wakeAt: '2026-12-10' });
  assert.throws(() => crmStagePatch('sleeping', '2026-12-09', card, now), /最早为明天/);
  assert.throws(() => crmStagePatch('won', '', card), /登记成交/);
  assert.deepEqual({ ...crmStagePatch('contacting', '', { stage: 'sleeping' }) }, { stage: 'contacting', wakeAt: null });
  assert.equal(crmErrorAction({ status: 404 }), 'missing');
  assert.equal(crmErrorAction({ status: 409, code: 'VERSION_CONFLICT' }), 'refresh');
  assert.equal(crmErrorAction({ status: 400, code: 'CURSOR_INVALID' }), 'firstPage');
  assert.equal(crmErrorAction({ status: 500 }), 'message');
  assert.equal(crmDefaultBucket({ P0_URGENT: 0, P1_OVERDUE: 0, P1_DUE: 3 }), 'P1_DUE');
  assert.equal(crmDefaultBucket({}), 'P0_URGENT');
  assert.equal(crmDue('2026-12-09', now), '今天');
  assert.equal(crmDue('2026-12-10', now), '明天');
  assert.equal(crmDue('2027-01-05', now), '1月5日');
  assert.match(crmPlanBlocked({ contactRestricted: true }), /限制联系/);
  assert.match(crmPlanBlocked({ terminalType: 'lost' }), /已结案/);
});

test('待办列表按快照翻页：首页自动跳到有客户的分组，翻页带 asOf 与 cursor', async () => {
  const urls = [];
  const fetch = async (url, init = {}) => {
    urls.push(url);
    if (url.includes('pc-mobile-session')) return Response.json({ token: 'dsh_m_' + 'a'.repeat(43), expiresAt: Date.now() + 7200000 });
    return Response.json({ asOf: '2026-12-09T04:00:00.000Z', counts: { P0_URGENT: 0, P1_DUE: 2 }, items: [], nextCursor: 'c1' });
  };
  const { crmListQuery, v2Request } = load(['crmListQuery', 'v2Request'], { fetch });
  assert.equal(String(crmListQuery({ bucket: 'P1_DUE', stage: '', grade: 'A', q: '王' })), 'bucket=P1_DUE&grade=A&q=%E7%8E%8B');
  assert.equal(String(crmListQuery({ bucket: 'P1_DUE' }, { asOf: '2026-12-09T04:00:00.000Z', nextCursor: 'c1' })),
    'bucket=P1_DUE&asOf=2026-12-09T04%3A00%3A00.000Z&cursor=c1');
  await v2Request('/customers?' + crmListQuery({ bucket: 'P0_URGENT' }));
  assert.deepEqual(urls, ['/sales/team-api/pc-mobile-session', '/sales/m-api/customers?bucket=P0_URGENT']);
});

test('缺时间的旧记录（如企微存量导入）不会让页面渲染中断', () => {
  const { when, clock, CrmStatusPanel } = load(['when', 'clock', 'CrmStatusPanel'], {
    states: [{
      version: 1,
      customer: { id: 'WECOM-6a1f2b4e157bfa1a1d2db6fd', name: '段局本人', stage: 'new', grade: { grade: 'pending' },
        actionBucket: { bucket: 'P0_URGENT', reason: 'never_contacted' },
        events: [{ type: 'import', id: 'wecom-import:x', actor: '企业微信' }] },
    }],
  });
  assert.equal(when(undefined), '时间未记录');
  assert.equal(when('not-a-date'), '时间未记录');
  assert.equal(clock(null), '--:--');
  assert.match(when('2026-12-08T03:00:00Z'), /12\/8/);
  assert.doesNotThrow(() => text(component(CrmStatusPanel, { id: 'WECOM-6a1f2b4e157bfa1a1d2db6fd', canEdit: true })));
});

// V3.1 成交登记（Contract 4）：AI 疑似成交建议已退役，新客户卡单点成交入口不传建议签名、不自动采纳 won 建议。
function dealSaveHarness() {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const path = String(url);
    if (path.endsWith('pc-mobile-session')) return new Response(JSON.stringify({ token: 't', expiresAt: Date.now() + 3600000 }), { status: 200 });
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path: path.replace(/^.*\/customers\/[^/]+/, ''), method: init.method || 'GET', body });
    if (path.endsWith('/deals')) return new Response(JSON.stringify({ deal: { id: 'deal-1' }, version: 8,
      customer: { aiPendingSuggestion: null } }), { status: 200 });
    return new Response(JSON.stringify({ version: 8, customer: { ...card, aiPendingSuggestion: null } }), { status: 200 });
  };
  const suggestion = { type: 'won', signature: 'w', amount: 100 };
  const refs = [];
  let refIndex = 0;
  let stateIndex = 0;
  const states = [{ version: 7, customer: { ...card, aiPendingSuggestion: suggestion } }, '', false, { type: 'deal' }, false, null];
  const react = {
    Fragment: 'fragment',
    useState: value => [stateIndex < states.length ? states[stateIndex++] : value, () => {}],
    useEffect() {},
    useRef: () => refs[refIndex] ??= { current: refIndex++ === 0 ? new AbortController() : null },
    createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
  };
  let factory;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };', '    if (teamMode) return { SalesPanel, CrmStatusPanel };');
  runInNewContext(client, { URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, setTimeout, clearTimeout, fetch, Event,
    crypto: webcrypto, Intl, window: { dispatchEvent() {}, location: new URL('http://localhost/'), setTimeout: callback => queueMicrotask(callback),
      [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } } });
  const { CrmStatusPanel } = factory(() => react, { team: true });
  let changed = 0;
  const tree = CrmStatusPanel({ id: card.id, canEdit: true, onChanged: () => { changed++; } });
  const find = node => !node || typeof node !== 'object' ? null : node.props?.onSave ? node.props.onSave
    : node.children?.reduce((hit, child) => hit || find(child), null);
  return { tree, onSave: find(tree), calls, changed: () => changed };
}

test('V3.1 单点成交登记：不传历史 AI 成交建议签名，也不渲染历史 won 建议采纳卡', async () => {
  const run = dealSaveHarness();
  assert.doesNotMatch(text(run.tree), /AI 建议.*已成交/);
  await run.onSave('deal', { body: { requestId: 'req-deal-1', amount: 100, paid: 50, date: '2026-12-09', product: '年卡' } });
  const dealCall = run.calls.find(call => call.path === '/deals');
  assert.equal(dealCall.body.version, 7);
  assert.equal(dealCall.body.suggestionSignature, undefined);
  assert.equal(run.calls.some(call => call.path === '/crm/suggestion'), false);
  assert.equal(run.changed(), 1);
});
