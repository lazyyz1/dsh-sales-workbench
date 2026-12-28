import assert from 'node:assert/strict';
import test from 'node:test';
import { setupRichDom } from './fixtures/mobile-dom.mjs';
import { customerCard, customersPage } from '../mobile-client/src/pages/customers.js';
import { customerPage } from '../mobile-client/src/pages/customer.js';
import { errorMessages } from '../mobile-client/src/errors.js';

const flush = () => new Promise(resolve => setImmediate(resolve));
const id = 'MANUAL-' + 'a'.repeat(24);
const card = {
  id, name: '林老师', manualEntry: true, organization: '测试机构', contact: 'wx-test', sourceNote: '线下活动',
  stage: 'new', actionBucket: { bucket: 'P2_WAITING' }, grade: { grade: 'pending' }, tags: [],
};
const detail = { customer: card, canEdit: true, version: 0, access: { actions: { deleteManualCustomer: true } } };

function setup(t) {
  const dom = setupRichDom(t);
  const previous = globalThis.location;
  globalThis.location = new URL('https://mobile.invalid/sales/m/');
  t.after(() => { if (previous) globalThis.location = previous; else delete globalThis.location; });
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  return dom;
}

function list(t, { bossViewer = false, post, navigate } = {}) {
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  let view;
  customersPage({
    bossViewer, signal: ctrl.signal, logout: document.createElement('button'), navigate, show(node) { view = node; },
    request: async (path, options) => options.method === 'POST' ? post(path, options) :
      { items: [], counts: {}, accounts: [], nextCursor: null },
  });
  return view;
}

test('手机列表仅销售常规视角可添加，手动微标与只读、限制联系同显且最多三枚', async t => {
  setup(t);
  const sales = list(t);
  const boss = list(t, { bossViewer: true });
  location.search = '?ownerId=other';
  const owner = list(t);
  await flush();
  assert.ok(sales.button('+ 添加客资'));
  assert.equal(boss.button('+ 添加客资'), undefined);
  assert.equal(owner.button('+ 添加客资'), undefined);
  const badges = customerCard({ ...card, readOnly: true, contactRestricted: true, gradeSuggestion: {} }).querySelector('.badges');
  assert.deepEqual(badges.children.map(n => n.textContent), ['同事 · 只读', '限制联系', '手动添加']);
  assert.doesNotMatch(customerCard({ ...card, manualEntry: false }).textContent, /手动添加/);
});

test('手机添加表单校验、防连点、失败原键重试，修改或重新打开换键，成功进详情', async t => {
  const { body, notice } = setup(t);
  const calls = [], routes = [];
  const first = Promise.withResolvers();
  const view = list(t, { navigate: path => routes.push(path), async post(path, options) {
    calls.push({ path, ...options });
    if (calls.length === 1) return first.promise;
    if (calls.length < 4) throw new Error('网络错误');
    return { customer: card, feishuNotice: { queued: true } };
  } });
  const open = () => {
    view.button('+ 添加客资').click();
    const dialog = body.querySelector('.customer-editor');
    assert.match(dialog.textContent, /手动添加客资.*自动发飞书新客播报并同步客户总表/);
    return dialog;
  };
  const submit = () => body.querySelector('form').dispatchEvent(new Event('submit'));
  const dialog = open();
  const [name, org, contact] = dialog.querySelectorAll('input');
  const note = dialog.querySelector('textarea');
  assert.deepEqual([name, org, contact, note].map(n => n.maxLength), [60, 80, 80, 300]);
  assert.equal(name.required, true);
  name.value = '  ';
  submit();
  assert.equal(calls.length, 0);
  name.value = ' 林老师 ';
  org.value = card.organization;
  contact.value = card.contact;
  note.value = card.sourceNote;
  submit();
  submit();
  assert.equal(calls.length, 1);
  assert.equal(dialog.button('添加中…').disabled, true);
  assert.equal(dialog.querySelector('fieldset').disabled, true);
  first.reject(new Error('请重试'));
  await flush();
  assert.match(dialog.textContent, /请重试/);
  assert.equal(note.value, card.sourceNote);
  submit();
  await flush();
  assert.equal(calls[0].path, '/customers');
  const { idempotencyKey } = calls[0].json;
  assert.ok(idempotencyKey);
  assert.deepEqual(calls[0].json, { name: card.name, organization: card.organization, contact: card.contact, sourceNote: card.sourceNote, idempotencyKey });
  assert.deepEqual(calls[1].json, calls[0].json);
  note.value = '新备注';
  dialog.querySelector('fieldset').dispatchEvent(new Event('input'));
  submit();
  await flush();
  assert.notEqual(calls[2].json.idempotencyKey, idempotencyKey);
  dialog.button('取消').click();
  open().querySelector('input').value = card.name;
  submit();
  await flush();
  assert.notEqual(calls[3].json.idempotencyKey, calls[2].json.idempotencyKey);
  assert.equal(body.querySelector('dialog'), undefined);
  assert.deepEqual(routes, ['/sales/m/c/' + id]);
  assert.equal(notice.textContent, '已添加客资，正在同步飞书播报');
});

async function openDetail(t, response, { bossViewer = false, remove } = {}) {
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const customerId = response.customer.id;
  const notes = new Map([[customerId, '草稿']]);
  const state = { notes, loads: 0, backs: 0, deletes: [] };
  customerPage({
    id: customerId, noteDrafts: notes, signal: ctrl.signal, bossViewer,
    show(node) { state.view = node; }, back() { state.backs++; },
    async request(path, options) {
      if (options.method === 'DELETE') {
        state.deletes.push(path);
        return remove();
      }
      if (path === '/customers/' + customerId) {
        state.loads++;
        return { ...response, version: response.version + state.loads - 1 };
      }
      return { items: [], counts: {}, messages: [], recordings: [], nextCursor: null };
    },
  });
  await flush();
  assert.ok(state.view.byAria('客户操作'), state.view.textContent);
  state.tools = () => state.view.byAria('客户操作').click();
  state.leave = () => ctrl.abort();
  return state;
}

test('手机详情手动信息可查，截图遵循权限，非手动、只读、老板和缺删除授权均无删除入口', async t => {
  const { body } = setup(t);
  for (const [response, bossViewer] of [
    [{ ...detail, customer: { ...card, id: 'WECOM-' + 'a'.repeat(24), manualEntry: false } }],
    [{ ...detail, customer: { ...card, id: 'legacy', manualEntry: undefined } }],
    [{ ...detail, readOnly: true }],
    [{ ...detail, customer: { ...card, canEdit: false } }],
    [detail, true],
    [{ ...detail, access: {} }],
    [{ ...detail, access: { actions: { deleteManualCustomer: false, uploadScreenshot: false } } }],
  ]) {
    const state = await openDetail(t, response, { bossViewer });
    state.tools();
    assert.equal(body.button('删除客资'), undefined);
    if (response.access.actions?.uploadScreenshot === false) assert.equal(state.view.byAria('上传聊天截图'), undefined);
    state.leave();
  }
  const state = await openDetail(t, detail);
  assert.match(state.view.querySelector('.chat-meta').textContent, /手动添加/);
  assert.ok(state.view.byAria('上传聊天截图'));
  state.view.byAria('画像与计划').click();
  assert.equal(body.querySelector('.manual-overview').textContent, '机构名称测试机构联系方式wx-test来源备注线下活动');
});

test('手机删除必须二次确认，版本冲突刷新后再确认，成功清草稿并返回列表', async t => {
  const { body, notice } = setup(t);
  const state = await openDetail(t, detail, { remove() {
    if (state.deletes.length === 1) throw Object.assign(new Error(), { code: 'VERSION_CONFLICT' });
    return { deleted: true, id };
  } });
  state.tools();
  body.button('删除客资').click();
  assert.match(body.querySelector('.pd-text').textContent, /林老师.*不可恢复.*有效成交需先撤销成交/);
  body.button('取消').click();
  await flush();
  assert.deepEqual(state.deletes, []);
  body.button('删除客资').click();
  body.button('确认删除').click();
  await flush();
  assert.equal(state.loads, 2);
  assert.match(notice.textContent, /刷新/);
  assert.equal(state.backs, 0);
  state.tools();
  body.button('删除客资').click();
  body.button('确认删除').click();
  await flush();
  assert.deepEqual(state.deletes, ['/customers/' + id + '?version=0', '/customers/' + id + '?version=1']);
  assert.equal(state.notes.has(id), false);
  assert.equal(state.backs, 1);
  assert.equal(notice.textContent, '已删除手动客资');
});

test('手机删除被成交或来源阻止时保留详情，离开页面取消在途确认', async t => {
  const { body, notice } = setup(t);
  for (const code of ['ACTIVE_DEAL_BLOCKS_DELETE', 'MANUAL_CUSTOMER_ONLY']) {
    const state = await openDetail(t, detail, { remove() { throw Object.assign(new Error(errorMessages[code]), { code }); } });
    state.tools();
    body.button('删除客资').click();
    body.button('确认删除').click();
    await flush();
    assert.equal(notice.textContent, errorMessages[code]);
    assert.equal(state.backs, 0);
    state.tools();
    body.button('删除客资').click();
    state.leave();
    await flush();
    assert.equal(state.deletes.length, 1);
    assert.equal(body.querySelector('.page-dialog'), undefined);
  }
});
