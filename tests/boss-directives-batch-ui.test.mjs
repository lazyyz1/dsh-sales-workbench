import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

function batchFixture(fetch, uuid = crypto.randomUUID.bind(crypto)) {
  const code = readFileSync(new URL('../boss-board/client.js', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML/);
  const window = new EventTarget();
  let factory, active;
  window[Symbol.for('dsh-boss-board.standalone-view')] = fn => { factory = fn; };
  runInNewContext(code.replace('return { BossBoardApp, viewRegistry };',
    'return { BossBoardApp, BrainView, useBossBrain, DirectiveCard, DirectiveComposer, DirectiveBatchComposer };'),
    { window, document:new EventTarget(), fetch, AbortController, AbortSignal, crypto:{ randomUUID:uuid }, URL, setTimeout, clearTimeout });
  const api = factory(() => ({
    Component:class {}, Fragment:'fragment', useMemo:fn => fn(),
    createElement:(tag, props, ...children) => ({ tag, props:props || {}, children:children.flat(Infinity) }),
    useRef(value) { return active.slots[active.i++] ??= { current:value }; },
    useState(value) {
      const { slots } = active, i = active.i++;
      if (!(i in slots)) slots[i] = typeof value === 'function' ? value() : value;
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
    },
    useEffect(fn, deps) {
      const { slots, effects } = active, i = active.i++;
      if (slots[i] && deps.every((x,n) => slots[i].deps[n] === x)) return;
      effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup:fn() }; });
    },
  }), { standalone:true });
  return name => {
    const slots = [];
    return (...args) => {
      active = { slots, i:0, effects:[] };
      const tree = api[name](...args);
      active.effects.forEach(fn => fn());
      return tree;
    };
  };
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const nodes = tree => tree?.tag ? [tree, ...tree.children.flatMap(nodes)] : [];
const text = tree => tree?.children?.map(text).join('') ?? (typeof tree === 'string' ? tree : '');
const find = (tree, pred) => nodes(tree).find(pred);
const findAll = (tree, pred) => nodes(tree).filter(pred);
const button = (tree, title) => find(tree, n => n.tag === 'button' && text(n) === title);
const dirId = n => 'DIR-' + String(n).padStart(24, '0');

function makeDirective(n, body) {
  return {
    id: dirId(n),
    department: 'sales',
    issuerPersonId: 'P-boss',
    issuerName: '张总',
    assigneePersonId: body.assigneePersonId,
    assigneeName: '销售' + body.assigneePersonId.slice(-1),
    title: body.title,
    instruction: body.instruction,
    actionType: body.actionType,
    contextKind: body.contextKind ?? null,
    contextId: body.contextId ?? null,
    contextLabel: body.contextId ? '客户 ' + body.contextId : null,
    restrictionSnapshot: { fullDnd: body.contextId === 'WECOM-DND' },
    status: 'draft',
    version: 1,
    cardVersion: 0,
    confirmedAt: null,
    overdue: false,
    actionLinks: {},
  };
}

test('F1 · 单户起草支持一键套用快捷模板且保留原表单契约', async () => {
  const component = batchFixture();
  const calls = [];
  const brain = {
    chat: { list: [], turns: [], draft: '' },
    meta: { directivesEnabled: true, contextId: 'ctx-1', assignees: [{ personId: 'P-sales-1', name: '张敏' }] },
    async requestDirective(path, method, body) {
      calls.push({ path, method, body });
      return body ? { directive: makeDirective(1, body) } : { items: [] };
    },
  };
  const view = component('BrainView');
  const draw = () => view({ brain, board: {} });
  draw();
  await flush();
  button(draw(), '＋ 起草交办').props.onClick();
  const composer = component('DirectiveComposer');
  const renderForm = () => composer(find(draw(), n => n.tag.name === 'DirectiveComposer').props);
  button(renderForm(), 'S/A 重点客推进').props.onClick();
  const filled = renderForm();
  assert.equal(findAll(filled, n => n.tag === 'select')[1].props.value, 'customer_followup');
  assert.match(find(filled, n => n.tag === 'input').props.value, /S\/A 重点客/);
  assert.match(find(filled, n => n.tag === 'textarea').props.value, /具体回执/);
  find(filled, n => n.tag === 'select').props.onChange({ target: { value: 'P-sales-1' } });
  renderForm().props.onSubmit({ preventDefault() {} });
  await flush();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].path, '/draft');
  assert.equal(calls[1].body.actionType, 'customer_followup');
  assert.ok(calls[1].body.idempotencyKey);
});

test('F1 · 受控批量拟稿硬限 5 项、逐户独立幂等、409 继续、网络不明原键安全重试、无批量强确认', async () => {
  const component = batchFixture();
  const assignees = [1, 2, 3, 4, 5, 6].map(i => ({ personId: 'P-rep-' + i, name: '销售' + i }));
  const customers = [
    { customerId: 'WECOM-1', displayName: '客户甲', organization: '启航', grade: 'A', ownerName: '销售1', fullDnd: false },
    { customerId: 'WECOM-2', displayName: '客户乙', organization: '博远', grade: 'S', ownerName: '销售2', fullDnd: false },
    { customerId: 'WECOM-3', displayName: '客户丙', organization: '艺星', grade: 'B', ownerName: '销售3', fullDnd: false },
    { customerId: 'WECOM-DND', displayName: '客户丁', organization: '宏图', grade: 'C', ownerName: '销售4', fullDnd: true },
    { customerId: 'WECOM-5', displayName: '客户戊', organization: '优学', grade: 'A', ownerName: '销售5', fullDnd: false },
    { customerId: 'WECOM-6', displayName: '客户己', organization: '卓雅', grade: 'B', ownerName: '销售6', fullDnd: false },
  ];
  const calls = [];
  let seq = 10;
  let retryMode = false;
  const brain = {
    chat: {
      list: [], draft: '',
      turns: [{ role: 'assistant', payload: { cards: [{ toolId: 'sales.customers.search.v1', data: { items: customers } }] } }],
    },
    meta: { directivesEnabled: true, contextId: 'ctx-batch', assignees },
    async requestDirective(path, method, body) {
      if (!body) return { items: [] };
      calls.push({ path, method, body: { ...body } });
      if (!retryMode && body.contextId === 'WECOM-2') {
        throw Object.assign(new Error('客户归属、跟进范围或购买事项已变化，请重新核对。'),
          { status: 409, code: 'DIRECTIVE_CONTEXT_INVALID' });
      }
      if (!retryMode && body.contextId === 'WECOM-3') {
        throw new TypeError('network timeout');
      }
      return { directive: makeDirective(++seq, body) };
    },
  };
  const view = component('BrainView');
  const draw = () => view({ brain, board: {} });
  draw();
  await flush();
  button(draw(), '批量拟稿').props.onClick();
  const batchComp = component('DirectiveBatchComposer');
  const renderBatch = () => batchComp(find(draw(), n => n.tag.name === 'DirectiveBatchComposer').props);

  // Check 5 targets (including fullDnd customer WECOM-DND); 6th checkbox must be disabled.
  for (let i = 0; i < 5; i++) {
    const boxes = findAll(renderBatch(), n => n.tag === 'input' && n.props.type === 'checkbox');
    boxes[i].props.onChange({ target: { checked: true } });
  }
  const boxesAfter5 = findAll(renderBatch(), n => n.tag === 'input' && n.props.type === 'checkbox');
  assert.equal(boxesAfter5[5].props.disabled, true);
  assert.match(text(renderBatch()), /已选 5 \/ 5/);

  // Switching to customer_followup while fullDnd customer is selected must block submission.
  find(renderBatch(), n => n.tag === 'select').props.onChange({ target: { value: 'customer_followup' } });
  assert.match(text(renderBatch()), /含全面勿扰客户，禁止「客户跟进」/);
  assert.equal(find(renderBatch(), n => n.tag === 'button' && n.props.type === 'submit').props.disabled, true);

  // Switch back to internal_check and run controlled batch.
  find(renderBatch(), n => n.tag === 'select').props.onChange({ target: { value: 'internal_check' } });
  await renderBatch().props.onSubmit({ preventDefault() {} });
  await flush();

  // All 5 were attempted serially with 5 distinct idempotency keys.
  assert.equal(calls.length, 5);
  assert.equal(new Set(calls.map(c => c.body.idempotencyKey)).size, 5);
  assert.equal(calls.every(c => c.path === '/draft' && c.method === 'POST'), true);

  // 3 succeeded (WECOM-1, WECOM-DND, WECOM-5), 1 business failed (WECOM-2), 1 unknown (WECOM-3).
  const progress = renderBatch();
  assert.match(text(progress), /成功 3 · 阻断 1 · 待核 1/);
  // No bulk confirm / bulk ackContactRestricted anywhere.
  assert.doesNotMatch(text(draw()), /批量确认|一键确认|批量勾选/);

  // DND draft card still requires individual checkbox tick to confirm.
  const dndCardProps = findAll(draw(), n => n.tag.name === 'DirectiveCard')
    .find(n => n.props.item.contextId === 'WECOM-DND').props;
  const dndCard = component('DirectiveCard')(dndCardProps);
  assert.equal(button(dndCard, '确认下发').props.disabled, true);

  // Retry unknown WECOM-3: MUST reuse the exact original idempotencyKey!
  retryMode = true;
  const unknownOriginalKey = calls.find(c => c.body.contextId === 'WECOM-3').body.idempotencyKey;
  await button(renderBatch(), '原键安全重试').props.onClick();
  await flush();
  assert.equal(calls.length, 6);
  assert.equal(calls[5].body.contextId, 'WECOM-3');
  assert.equal(calls[5].body.idempotencyKey, unknownOriginalKey);

  // Edit title and retry previously failed WECOM-2: MUST mint a new idempotencyKey!
  const failedOriginalKey = calls.find(c => c.body.contextId === 'WECOM-2').body.idempotencyKey;
  find(renderBatch(), n => n.tag === 'input' && n.props.maxLength === 120)
    .props.onChange({ target: { value: '调整后的内部核查标题' } });
  await button(renderBatch(), '单条重试').props.onClick();
  await flush();
  assert.equal(calls.length, 7);
  assert.equal(calls[6].body.contextId, 'WECOM-2');
  assert.notEqual(calls[6].body.idempotencyKey, failedOriginalKey);
  assert.equal(calls[6].body.title, '调整后的内部核查标题');
  assert.match(text(renderBatch()), /成功 5 · 阻断 0 · 待核 0/);
});

test('F1 · 批量拟稿遇到 429 暂停剩余项保留已建草稿，遇到 403 立即中止并清空状态', async () => {
  const component = batchFixture();
  const assignees = [1, 2, 3].map(i => ({ personId: 'P-rep-' + i, name: '销售' + i }));
  let mode = '429';
  const calls = [];
  const brain = {
    chat: { list: [], turns: [], draft: '' },
    meta: { directivesEnabled: true, contextId: 'ctx-stop', assignees },
    async requestDirective(path, method, body) {
      if (!body) return { items: [] };
      calls.push(body);
      if (calls.length === 1) return { directive: makeDirective(1, body) };
      if (mode === '429') {
        throw Object.assign(new Error('待确认交办草稿已达上限，请先确认下发或取消旧草稿。'),
          { status: 429, code: 'DIRECTIVE_DRAFT_BACKLOG_LIMIT' });
      }
      throw Object.assign(new Error('当前权限或登录状态已变化，请刷新页面。'),
        { status: 403, code: 'FORBIDDEN_SCOPE' });
    },
  };
  const view = component('BrainView');
  const draw = () => view({ brain, board: {} });
  draw();
  await flush();
  button(draw(), '批量拟稿').props.onClick();
  const batchComp = component('DirectiveBatchComposer');
  const renderBatch = () => batchComp(find(draw(), n => n.tag.name === 'DirectiveBatchComposer').props);
  for (let i = 0; i < 3; i++) {
    findAll(renderBatch(), n => n.tag === 'input' && n.props.type === 'checkbox')[i]
      .props.onChange({ target: { checked: true } });
  }
  await renderBatch().props.onSubmit({ preventDefault() {} });
  await flush();
  // Stopped after 2nd call (429); 3rd call was NOT sent, and 1st draft stayed in the list.
  assert.equal(calls.length, 2);
  assert.equal(findAll(draw(), n => n.tag.name === 'DirectiveCard').length, 1);
  assert.match(text(draw()), /待确认交办草稿已达上限/);

  // Now simulate 403 auth revocation on retry -> clears items immediately.
  mode = '403';
  await findAll(renderBatch(), n => n.tag === 'button' && text(n) === '单条重试')[0].props.onClick();
  await flush();
  assert.equal(findAll(draw(), n => n.tag.name === 'DirectiveCard').length, 0);
  assert.match(text(draw()), /权限/);
});

test('F1 · 老板端错误码契约完整覆盖新增 429 码与既有老板大脑/交办/语音错误码', () => {
  const shell = readFileSync(new URL('../boss-board/client-src/shell.js', import.meta.url), 'utf8');
  for (const code of [
    'INVALID_ARGUMENT', 'LOGIN_REQUIRED', 'FORBIDDEN_SCOPE', 'NOT_FOUND', 'METHOD_NOT_ALLOWED',
    'BODY_TOO_LARGE', 'UNSUPPORTED_MEDIA_TYPE', 'UPSTREAM_UNAVAILABLE', 'RATE_LIMITED',
    'BOSS_BRAIN_UNAVAILABLE', 'BOSS_BRAIN_BUSY', 'BOSS_BRAIN_RATE_LIMITED', 'BOSS_BRAIN_PAUSED',
    'DIRECTIVE_NOT_FOUND', 'DIRECTIVE_VERSION_CONFLICT', 'DIRECTIVE_INVALID_STATE',
    'DIRECTIVE_DND_BLOCKS_FOLLOWUP', 'DIRECTIVE_DND_ACK_REQUIRED', 'DIRECTIVE_CHANNEL_BLOCKED',
    'DIRECTIVE_RECEIPT_REQUIRED', 'DIRECTIVE_ASSIGNEE_INVALID', 'DIRECTIVE_CONTEXT_INVALID',
    'DIRECTIVE_DRAFT_BACKLOG_LIMIT', 'IDEMPOTENCY_CONFLICT',
    'VOICE_INVALID_AUDIO', 'VOICE_TOO_LARGE', 'VOICE_EMPTY', 'VOICE_UNAVAILABLE', 'VOICE_ASR_UNAVAILABLE',
  ]) {
    const match = shell.match(new RegExp(`\\b${code}:\\s*'([^']+)'`));
    assert.ok(match && /[\u4e00-\u9fff]/.test(match[1]), `Missing Chinese boss hint for ${code}`);
  }
});

test('F1 · 待核项不能清空或换键，切换标签、重提及其他批次保留原键，核对成功或明确拒绝后解锁', async () => {
  let minted = 0;
  const component = batchFixture(undefined, () => 'batch-key-' + ++minted);
  const calls = [];
  let result = 'unknown';
  const brain = {
    chat:{ list:[], turns:[], draft:'' }, batchLocks:new Map(),
    meta:{ directivesEnabled:true, contextId:'lock', assignees:[{ personId:'P-1', name:'销售甲' }] },
    async requestDirective(path, method, body) {
      if (!body && result === 'missing') throw Object.assign(new Error('入口暂不可用'), { status:404 });
      if (!body) return { items:[] };
      assert.equal(path, '/draft');
      calls.push(body);
      if (result === 'unknown') throw new TypeError('network');
      if (result === 'timeout') throw Object.assign(new Error('请求超时'), { status:408 });
      if (result === 'failed') throw Object.assign(new Error('业务阻断'), { status:409 });
      return { directive:makeDirective(calls.length, body) };
    },
  };
  let view, composer;
  const draw = () => view({ brain, board:{} });
  const props = () => find(draw(), n => n.tag.name === 'DirectiveBatchComposer').props;
  const form = () => composer(props());
  const submit = async () => { form().props.onSubmit({ preventDefault() {} }); await flush(); };
  async function openTab() {
    view = component('BrainView');
    composer = component('DirectiveBatchComposer');
    draw();
    await flush();
    button(draw(), '批量拟稿').props.onClick();
    find(form(), n => n.tag === 'input' && n.props.type === 'checkbox').props.onChange({ target:{ checked:true } });
  }
  await openTab();
  await submit();
  assert.equal(button(form(), '清空进度').props.disabled, true);
  props().onClearBatch();
  assert.match(text(draw()), /原键安全重试/);
  assert.equal(props().batchEntries[0].state, 'unknown');
  result = 'missing';
  await button(draw(), '刷新').props.onClick();
  assert.equal(props().batchEntries[0].state, 'unknown');
  result = 'unknown';
  await openTab();
  const original = props().batchEntries[0];
  assert.match(text(form()), /原键安全重试/);
  assert.equal(find(form(), n => n.tag === 'button' && n.props.type === 'submit').props.disabled, true);
  await submit();
  assert.equal(calls.length, 1);
  result = 'timeout';
  await button(form(), '原键安全重试').props.onClick();
  assert.equal(props().batchEntries[0].state, 'unknown');
  assert.equal(brain.batchLocks.size, 1);
  result = 'unknown';
  const payload = { ...original.payload, title:'  ' + original.payload.title + '  ' };
  await props().onRunBatch([{ key:original.key, payload }]);
  assert.equal(minted, 1);
  assert.deepEqual(calls.map(c => c.idempotencyKey), ['batch-key-1','batch-key-1','batch-key-1']);
  assert.deepEqual(calls[1], calls[0]);
  assert.deepEqual(calls[2], calls[0]);
  result = 'ok';
  await props().onRunBatch([{ key:original.key, payload:{ ...payload, title:'其他内容' } }]);
  assert.equal(minted, 2);
  assert.equal(button(form(), '清空进度').props.disabled, true);
  await button(form(), '原键安全重试').props.onClick();
  assert.deepEqual(calls[4], calls[0]);
  assert.equal(button(form(), '清空进度').props.disabled, false);
  props().onClearBatch();
  assert.equal(props().batchEntries.length, 0);
  result = 'unknown';
  await submit();
  assert.equal(minted, 3);
  result = 'failed';
  await button(form(), '原键安全重试').props.onClick();
  assert.equal(calls[6].idempotencyKey, calls[5].idempotencyKey);
  assert.equal(props().batchEntries[0].state, 'failed');
  props().onClearBatch();
  assert.equal(props().batchEntries.length, 0);
});
