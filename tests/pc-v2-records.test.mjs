import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';

// 电脑端聊天记录、成交交接草稿、红线处置。假 React 只检查结构，纯逻辑直接调用。
function load(exportsList, { fetch, states = [] } = {}) {
  let factory;
  let index = 0;
  // The old contract stays testable without shipping the legacy page.
  const extra=exportsList.some(name=>/Handoff|handoffInput|markedPromises/.test(name)) ?
    readFileSync(new URL('../sales-inbox/client-src/legacy-handoff.js',import.meta.url),'utf8') : '';
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',extra + '\n' +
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

const alert = (id, level, extra = {}) => ({ id, level, category: 'private_payment', reason: '', quoteRedacted: '直接转我微信', customerId: 'WECOM-0123456789abcdef01234567',
  ownerId: 'sales', status: 'open', version: 2, evidenceVersion: 1, createdAt: '2026-12-08T06:00:00Z', ...extra });

test('红线处置：P0 排前，提交带告警与证据版本，备注限 500 字', () => {
  const { redlinePayload, redlineSort } = load(['redlinePayload', 'redlineSort']);
  const sorted = redlineSort([alert('a', 'P1'), alert('b', 'P0', { createdAt: '2026-12-01T00:00:00Z' }), alert('c', 'P0')]);
  assert.deepEqual(Array.from(sorted, item => item.id), ['c', 'b', 'a']);
  assert.deepEqual({ ...redlinePayload(alert('a', 'P0'), 'dismiss', ' 合规声明 ') },
    { expectedVersion: 2, expectedEvidenceVersion: 1, action: 'dismiss', note: '合规声明' });
  assert.throws(() => redlinePayload(alert('a', 'P0', { evidenceVersion: 0 }), 'confirm'), /证据版本/);
  assert.throws(() => redlinePayload(alert('a', 'P0'), 'delete'), /处置动作/);
  assert.throws(() => redlinePayload(alert('a', 'P0'), 'confirm', '字'.repeat(501)), /500/);
});

test('独立交接尚未开放，电脑和手机发布包都不携带旧草稿和交接读写端点',()=>{
  const index=readFileSync(new URL('../mobile-client/dist/index.html',import.meta.url),'utf8');
  const asset=index.match(/app-[0-9a-f]{8}\.js/)[0];
  const mobile=readFileSync(new URL('../mobile-client/dist/assets/'+asset,import.meta.url),'utf8');
  for (const body of [buildClient(),mobile]) assert.doesNotMatch(body,/交接草稿|成交交接|交接清单|\/handoffs\b|function (?:CrmHandoff|handoffPage)\b/);
});

test('红线处置页列出告警和三个处置动作，已处置的显示结果，无权限时给出说明', () => {
  const { RedlineBoard } = load(['RedlineBoard'], { states: ['open', [alert('a', 'P0', { ownerName: '王硕' })]] });
  const view = text(component(RedlineBoard, {}));
  for (const label of ['待处置', '已确认违规', '已整改', '误报忽略', 'P0 阻断', '引导向个人账户付款', '直接转我微信', '负责销售 · 王硕',
    '确认违规', '标记已整改']) assert.ok(view.includes(label), label);
  const done = text(component(load(['RedlineBoard'], { states: ['confirmed', [alert('a', 'P1', { status: 'confirmed', resolvedAction: 'confirm',
    resolvedBy: 'P-boss', resolvedByName: '老板', resolvedAt: '2026-12-08T08:00:00Z', resolvedNote: '已提醒' })]] }).RedlineBoard, {}));
  assert.match(done, /P1 提醒/);
  // 列表显示员工姓名，不露内部编号；查不到姓名时也不露编号
  assert.match(done, /处置人 · 老板/);
  assert.doesNotMatch(done, /P-boss/);
  const unnamed = text(component(load(['RedlineBoard'], { states: ['open', [alert('a', 'P0')]] }).RedlineBoard, {}));
  assert.match(unnamed, /负责销售 · 已离开团队的同事/);
  assert.doesNotMatch(unnamed, /负责销售 · sales/);
  assert.match(done, /处置结果 · 确认违规/);
  assert.match(done, /处置备注 · 已提醒/);
  assert.doesNotMatch(done, /标记已整改/);
  const blocked = text(component(load(['RedlineBoard'], { states: ['open', null, '', '当前账号未开通质检复核权限，请联系管理员。'] }).RedlineBoard, {}));
  assert.match(blocked, /暂无红线处置权限/);
});

test('交接草稿：承诺逐条标出红线命中，空承诺和超长内容不能提交', () => {
  const { markedPromises, handoffInput, HandoffPacket } = load(['markedPromises', 'handoffInput', 'HandoffPacket']);
  const body = { customerName: '刘先生', owner: { name: '周佳玥' }, grade: { grade: 'A' }, tags: [], deals: [{ id: 'D1', product: '年卡', amount: 12000 }],
    promises: ['一月开课', '保证全员通过'], notes: '', redlineHits: [{ index: 1, rule: 'illegal_promise', level: 'block' }] };
  assert.deepEqual(Array.from(markedPromises(body), line => line.level), ['', 'block']);
  const view = text(component(HandoffPacket, { packet: { id: 'P1', version: 1, createdAt: '2026-12-08T09:00:00Z', createdByName: '周佳玥', body }, open: true }));
  for (const label of ['版本 1', '提交人 周佳玥', '2 条承诺 · 1 项红线命中', '年卡 · 12000 元', '阻断 · 绝对化或违规承诺', '无备注']) assert.ok(view.includes(label), label);
  assert.deepEqual({ ...handoffInput([' 一月开课 '], ' 备注 ') }, { promises: ['一月开课'], notes: '备注' });
  assert.throws(() => handoffInput(['', 'x'], ''), /第 1 条空承诺/);
  assert.throws(() => handoffInput(['字'.repeat(201)], ''), /200 字/);
  assert.throws(() => handoffInput(Array(21).fill('x'), ''), /20 条/);
});

test('交接页：已成交且能跟进时显示新建表单，否则只看历史', () => {
  const { CrmHandoff } = load(['CrmHandoff'], { states: [[]] });
  const won = text(component(CrmHandoff, { id: 'lead-3', version: 3, won: true }));
  for (const label of ['成交交接', '暂无交接版本', '新建交接草稿', '承诺 1', '添加承诺', '备注', '保存交接草稿']) assert.ok(won.includes(label), label);
  const other = text(component(load(['CrmHandoff'], { states: [[]] }).CrmHandoff, { id: 'lead-3', version: 3, won: false }));
  assert.match(other, /仅已成交客户可生成交接/);
  assert.doesNotMatch(other, /保存交接草稿/);
});

test('聊天记录按时间正序合并分页，同一条只保留一次，非文本消息用占位', () => {
  const { mergeEvidence, CrmEvidence } = load(['mergeEvidence', 'CrmEvidence']);
  const first = mergeEvidence({ messages: [], loaded: false }, { coverage: 'partial', nextCursor: 'c1',
    messages: [{ id: 3, content: '新' }, { id: 2, msgType: 'file' }] });
  const second = mergeEvidence(first, { coverage: 'covered', nextCursor: null, messages: [{ id: 2 }, { id: 1, content: '旧' }] });
  assert.deepEqual(Array.from(second.messages, message => message.id), [1, 2, 3]);
  assert.equal(second.coverage, 'partial');
  assert.equal(second.nextCursor, null);
  const view = text(component(load(['CrmEvidence'], { states: [first] }).CrmEvidence, { id: 'WECOM-0123456789abcdef01234567' }));
  for (const label of ['聊天记录', '记录可能不完整', '更早的记录', '新', '[文件]']) assert.ok(view.includes(label), label);
  assert.ok(CrmEvidence);
});

test('客户状态卡只给企微客户显示聊天证据，独立交接上线前已成交客户也不展示交接入口', () => {
  const card = { id: 'WECOM-0123456789abcdef01234567', name: '李老师', stage: 'won', terminalType: 'won', grade: { grade: 'A' }, tags: [],
    actionBucket: { bucket: 'P3_CLOSED' }, events: [] };
  const detailState = { version: 3, customer: card };
  // Tab 1 (overview): 不再重复渲染底层折叠的聊天记录/成交交接
  const overview = text(component(load(['CrmStatusPanel'], { states: [detailState] }).CrmStatusPanel, { id: card.id, canEdit: true }));
  assert.doesNotMatch(overview, /聊天记录（会话存档、截图、电话转写）/);
  // Tab 3 (evidence): 企微客户直接显示聊天证据流，非企微客户显示提示
  const wecomEv = text(component(load(['CrmStatusPanel'], { states: [detailState, '', false, null, false, null, 'evidence'] }).CrmStatusPanel, { id: card.id, canEdit: true }));
  assert.match(wecomEv, /上传聊天截图|正在读取聊天记录/);
  const localEv = text(component(load(['CrmStatusPanel'], { states: [{ version: 3, customer: { ...card, id: 'lead-3' } }, '', false, null, false, null, 'evidence'] }).CrmStatusPanel, { id: 'lead-3', canEdit: true }));
  assert.match(localEv, /非企微客户暂不支持聊天原图证据流/);
  // 旧时间轴、更多操作和新侧栏均不能绕回交接草稿。
  const timeline = text(component(load(['CrmStatusPanel'], { states: [detailState, '', false, null, false, null, 'timeline'] }).CrmStatusPanel, { id: card.id, canEdit: true }));
  for (const view of [overview, wecomEv, localEv, timeline])
    assert.doesNotMatch(view, /成交交接|成交与交接|交接单|交接草稿|交接清单/);
});
