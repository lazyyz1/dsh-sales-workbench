import test from 'node:test';
import assert from 'node:assert/strict';
import { pc } from './fixtures/pc-component.mjs';

const id = 'MANUAL-0123456789abcdef01234567';
const card = { id, name: '林校长', ownerId: 'me', manualEntry: true, organization: '启航英语', contact: 'wx-test', sourceNote: '春季展会' };
const actions = { deleteManualCustomer: true, coach: true, quickNote: true, uploadScreenshot: true, confirmScreenshot: true, uploadRecording: true };
const detail = { customer: card, canEdit: true, version: 7, access: { actions } };
const settle = () => new Promise(resolve => setImmediate(resolve));
const nodes = tree => tree?.tag ? [tree, ...tree.children.flatMap(nodes)] : [];
const find = (tree, name) => nodes(tree).find(n => n.tag === name || n.tag.name === name);
const text = tree => tree?.children?.map(text).join('') ?? (typeof tree === 'string' ? tree : '');
const button = (tree, label) => nodes(tree).find(n => n.tag === 'button' && text(n) === label);
const submit = tree => find(tree, 'form').props.onSubmit({ preventDefault() {} });
const input = (tree, name) => nodes(tree).find(n => n.props.name === name);
const change = (tree, name, value) => input(tree, name).props.onChange({ target: { value } });
const error = (code, status = 409) => Response.json({ code }, { status });
function mount(t, name, respond = () => Response.json({ items: [] }), kind = 'sales_pc') {
  const f = pc([name, 'v2ResetSession'], respond, () => ({ sessionKind: kind }));
  t.after(f.dispose);
  return { ...f, render: props => f.draw(name, props) };
}

test('电脑端添加客资只对可写销售会话和可用分组开放，空列表也能添加', async t => {
  for (const [kind, canWriteOwn, legacy, expected] of [
    ['sales_pc', true, false, true], ['sales_wecom', true, false, true],
    ['boss_feishu', true, false, false], ['sales_pc', false, false, false],
    ['sales_pc', true, true, false], ['', true, false, false],
  ]) {
    const f = mount(t, 'CrmTodoBoard', () => Response.json({ items: [], planCounts: legacy ? null : { all: 0 } }), kind);
    const draw = () => f.render({ tools: { personId: 'me', canWriteOwn } });
    draw();
    await settle();
    const props = find(draw(), 'VisualList').props;
    const list = mount(t, 'VisualList').render(props);
    const add = button(list, '添加客资');
    assert.equal(Boolean(add), expected, JSON.stringify([kind, canWriteOwn, legacy]));
    if (add) {
      add.props.onClick();
      assert.ok(find(draw(), 'ManualCustomerModal'));
      f.api.v2ResetSession();
      assert.equal(find(draw(), 'ManualCustomerModal'), undefined);
      assert.equal(find(draw(), 'VisualList').props.onAddCustomer, null);
    }
  }
});

test('电脑端手动添加校验称呼、防连点、原样重试，改字段或重开才换键', async t => {
  const gate = Promise.withResolvers();
  const saved = [];
  const f = mount(t, 'ManualCustomerModal', (_path, _json, calls) => calls.length === 1 ? gate.promise :
    calls.length < 3 ? error('RATE_LIMITED', 429) : Response.json(detail, { status: 201 }));
  const draw = () => f.render({ onSaved: value => saved.push(value), onClose: () => assert.fail('提交中不能关闭') });
  assert.equal(draw().props.title, '手动添加客资');
  for (const [key, limit] of Object.entries({ name: 60, organization: 80, contact: 80, sourceNote: 300 })) {
    assert.equal(input(draw(), key).props.maxLength, limit);
    change(draw(), key, key === 'name' ? '  ' : card[key]);
  }
  await submit(draw());
  assert.match(text(draw()), /请填写客户称呼/);
  assert.equal(f.calls.length, 0);
  change(draw(), 'name', card.name);
  const tree = draw();
  const pending = submit(tree);
  await submit(tree);
  tree.props.onClose();
  assert.equal(button(draw(), '添加中…').props.disabled, true);
  gate.resolve(error('RATE_LIMITED', 429));
  await pending;
  assert.equal(f.calls.length, 1);
  assert.match(text(draw()), /操作过于频繁/);
  assert.equal(input(draw(), 'contact').props.value, card.contact);
  await submit(draw());
  const { path, method, json } = f.calls[0];
  assert.equal(path, '/customers');
  assert.equal(method, 'POST');
  assert.ok(json.idempotencyKey);
  assert.deepEqual(json, { name: card.name, organization: card.organization, contact: card.contact,
    sourceNote: card.sourceNote, idempotencyKey: json.idempotencyKey });
  assert.deepEqual(f.calls[1].json, json);
  change(draw(), 'contact', '新联系方式');
  await submit(draw());
  assert.notEqual(f.calls[2].json.idempotencyKey, json.idempotencyKey);
  assert.equal(saved[0].customer.id, id);
  const next = mount(t, 'ManualCustomerModal', () => error('INVALID_ARGUMENT', 400));
  change(next.render(), 'name', card.name);
  await submit(next.render());
  assert.notEqual(next.calls[0].json.idempotencyKey, json.idempotencyKey);
});

test('电脑端从全部客户切回本人，选中新户，删除后清掉当前选择、草稿并刷新', async t => {
  let items = [], selected = '';
  const drafts = { notes: new Map(), shots: new Map(), media: new Map() };
  const f = mount(t, 'CrmTodoBoard', path => Response.json(path.startsWith('/customers?')
    ? { items, planCounts: { all: items.length } } : { items: [] }));
  const draw = () => f.render({ tools: { personId: 'me', canWriteOwn: true }, drafts, externalSelectedId: selected,
    navParams: { scope: 'all' }, onSelectCustomer: value => { selected = value; } });
  draw();
  await settle();
  for (const queued of [true, false]) {
    find(draw(), 'VisualList').props.onAddCustomer();
    items = [card];
    find(draw(), 'ManualCustomerModal').props.onSaved({ ...detail, feishuNotice: { queued } });
    await settle();
    const after = draw();
    assert.equal(find(after, 'ManualCustomerModal'), undefined);
    assert.equal(find(after, 'VisualList').props.filters.scope, 'mine');
    assert.equal(find(after, 'CrmStatusPanel').props.id, id);
    assert.equal(selected, id);
    assert.equal(nodes(after).find(n => n.props.role === 'status').children[0],
      queued ? '已添加客资，正在同步飞书播报与客户总表' : '已添加客资');
    items = [];
    for (const store of Object.values(drafts)) store.set(id, {});
    find(after, 'CrmStatusPanel').props.onDeleted({ deleted: true, id });
    assert.equal(selected, '');
    assert.equal(find(draw(), 'CrmStatusPanel'), undefined);
    await settle();
    assert.match(text(draw()), /已删除手动客资/);
    assert.ok(Object.values(drafts).every(store => !store.has(id)));
  }
  const reads = f.calls.filter(call => call.path.startsWith('/customers?'));
  assert.match(reads[0].path, /scope=all/);
  assert.ok(reads.length >= 5 && reads.slice(1).every(call => call.path.includes('scope=mine')));
});

test('电脑端手动标识、详情扩展字段和删除权限与企微交接互斥', async t => {
  const row = mount(t, 'CrmRow');
  assert.match(text(row.render({ card })), /林校长.*启航英语.*手动添加/);
  assert.equal(text(row.render({ card: { ...card, name: '启航英语林校长' } })).split('启航英语').length, 2);
  const wecom = 'WECOM-' + id.slice(7);
  for (const [customer, canEdit, allow, visible, kind] of [
    [card, true, true, true], [card, false, true, false], [card, true, false, false],
    [card, true, undefined, false], [{ ...card, manualEntry: false }, true, true, false],
    [card, true, true, false, 'boss_feishu'],
    [{ ...card, id: wecom, manualEntry: false }, true, true, false],
    [{ id: 'lead-3', name: '导入客户' }, true, true, false],
  ]) {
    const f = mount(t, 'CrmStatusPanel', path => Response.json(path === '/customers/' + customer.id
      ? { ...detail, customer, canEdit, access: { actions: { ...actions, deleteManualCustomer: allow } } } : { items: [] }), kind);
    const draw = () => f.render({ id: customer.id, canEdit: true, personId: 'me' });
    draw();
    await settle();
    const heading = find(draw(), 'VisualConversation').props.heading;
    assert.equal(Boolean(button(heading, '在职交接')), customer.id === wecom);
    const remove = button(heading, '删除手动客资');
    assert.equal(Boolean(remove), visible);
    if (visible) {
      assert.match(text(heading), /手动添加.*启航英语.*wx-test.*春季展会/);
      remove.props.onClick();
      const target = find(draw(), 'ManualCustomerModal').props.target;
      assert.deepEqual({ ...target }, { id, name: card.name, version: 7 });
      f.api.v2ResetSession();
      assert.equal(find(draw(), 'ManualCustomerModal'), undefined);
      assert.equal(button(find(draw(), 'VisualConversation').props.heading, '删除手动客资'), undefined);
    }
  }
});

test('电脑端删除仅在二次确认后发出，成交拦截、版本冲突刷新后重新确认、非手动拒删', async t => {
  const saved = [];
  let refreshed = 0;
  const f = mount(t, 'ManualCustomerModal', (_path, _json, calls) => calls.length === 1
    ? error('ACTIVE_DEAL_BLOCKS_DELETE') : calls.length === 2 ? error('VERSION_CONFLICT') : Response.json({ deleted: true, id }));
  const target = { id, name: card.name, version: 7 };
  const draw = () => f.render({ target, onSaved: data => saved.push(data),
    onRefresh: async () => { refreshed++; return { ...detail, version: 8 }; } });
  const tree = draw();
  assert.match(text(tree), /确认删除手动客资「林校长」？.*无法恢复/);
  assert.equal(f.calls.length, 0);
  const pending = submit(tree);
  assert.equal(button(draw(), '删除中…').props.disabled, true);
  await submit(tree);
  await pending;
  assert.match(text(draw()), /该客户已有有效成交记录，请先撤销成交后再删除。/);
  await submit(draw());
  assert.match(text(draw()), /已刷新为最新内容/);
  assert.equal(refreshed, 1);
  assert.equal(saved.length, 0);
  await submit(draw());
  assert.deepEqual(f.calls.map(c => [c.method, c.path]), [7, 7, 8].map(v => ['DELETE', '/customers/' + id + '?version=' + v]));
  assert.deepEqual(saved, [{ deleted: true, id }]);
  const blocked = mount(t, 'ManualCustomerModal', () => error('MANUAL_CUSTOMER_ONLY', 403));
  await submit(blocked.render({ target }));
  assert.match(text(blocked.render({ target })), /仅手动添加的客资支持删除，系统同步客资不可删除。/);
  assert.equal(button(blocked.render({ target }), '确认删除').props.disabled, true);
});

test('电脑端手动客资证据、截图、录音、速记和军师传图遵守编号与能力位', async t => {
  const f = mount(t, 'VisualConversation');
  const draw = patch => f.render({ id, editable: true, card, feed: 'chat', actions, ...patch });
  for (const name of ['CrmEvidence', 'ScreenshotImport', 'CrmAudioUploader', 'textarea']) assert.ok(find(draw(), name), name);
  for (const key of ['uploadScreenshot', 'confirmScreenshot', 'uploadRecording']) {
    const view = draw({ actions: { ...actions, [key]: false } });
    assert.equal(find(view, key === 'uploadRecording' ? 'CrmAudioUploader' : 'ScreenshotImport'), undefined);
    assert.ok(find(view, 'CrmEvidence'));
  }
  assert.equal(find(draw({ editable: false }), 'ScreenshotImport'), undefined);
  for (const bad of [id.slice(0, -1), id + '0', id.toUpperCase(), 'MANUAL-' + 'g'.repeat(24)])
    assert.equal(find(draw({ id: bad }), 'CrmEvidence'), undefined);
  for (const confirmScreenshot of [false, true]) {
    const coach = mount(t, 'CoachModuleHost', () => Response.json({ ...detail,
      access: { actions: { ...actions, confirmScreenshot } } }));
    coach.render({ selectedId: id });
    await settle();
    assert.equal(find(coach.render({ selectedId: id }), 'CoachCustomerSession').props.canShot, confirmScreenshot);
  }
});
