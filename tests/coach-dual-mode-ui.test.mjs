import assert from 'node:assert/strict';
import test from 'node:test';
import { pc } from './fixtures/pc-component.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

const settle = () => new Promise(resolve => setTimeout(resolve, 25));
const text = node => node?.children?.map(text).join('') ?? (typeof node === 'string' ? node : '');
const nodes = node => node?.tag ? [node, ...node.children.flatMap(nodes)] : [];
const button = (tree, label) => nodes(tree).find(n => n.tag === 'button' && text(n).includes(label));
const component = (tree, name) => nodes(tree).find(n => n.tag.name === name);
const customer = { id: 'c1', name: '合成校长', stage: 'contacting', grade: { grade: 'A' } };
const history = [
  { conversationId: 'kb1', customerId: null, title: '交付流程', messages: [] },
  { conversationId: 'r1', customerId: 'c1', customerName: customer.name, title: '沟通建议', messages: [] },
];
function setup(t, override) {
  const f = pc(['CoachModuleHost', 'CoachCustomerChip', 'CoachRecentCustomers', 'coachEntryFor', 'CoachHistoryDrawer'],
    path => {
      const response = override?.(path);
      if (response) return response;
      if (path.startsWith('/customers?')) return Response.json({ items: [customer, { id: 'bad', name: '勿扰户', contactRestricted: true }] });
      if (path === '/customers/c1') return Response.json({ customer, canEdit: true, access: { actions: { coach: true } } });
      if (path.startsWith('/coach/conversations?')) return Response.json({ items: history });
      return Response.json(history.find(row => path.endsWith('/' + row.conversationId)) || {});
    });
  t.after(f.dispose);
  return f;
}

test('电脑菜单默认知识库，进入聊单先选客，历史双向回跳按客户重建会话', async t => {
  const f = setup(t);
  const draw = () => f.draw('CoachModuleHost');
  const home = draw();
  assert.equal(component(home, 'CoachChatPanel').props.customerId, null);
  assert.equal(component(home, 'CoachProfileRail'), undefined);
  assert.equal(button(home, '看画像'), undefined);
  assert.equal(f.api.coachEntryFor(''), null);
  button(home, '聊单回复助手').props.onClick();
  const selection = draw();
  assert.equal(component(selection, 'CoachChatPanel'), undefined);
  assert.equal(component(selection, 'CoachCustomerSession'), undefined);
  const recent = setup(t);
  const list = () => recent.draw('CoachRecentCustomers', component(selection, 'CoachRecentCustomers').props);
  list();
  await settle();
  assert.match(recent.calls[0].path, /scope=mine.*archived=1.*sort=recentTouch/);
  assert.doesNotMatch(text(list()), /勿扰户/);
  button(list(), customer.name).props.onClick();
  assert.equal(component(draw(), 'CoachChatPanel'), undefined);
  await settle();
  const reply = draw();
  assert.ok(button(reply, '看画像'));
  assert.equal(component(reply, 'CoachCustomerSession').props.key, 'coach-session:c1');
  component(reply, 'CoachHistoryDrawer').props.onPick(history[0]);
  const general = draw();
  assert.equal(component(general, 'CoachChatPanel').props.hydratedConv.conv.conversationId, 'kb1');
  assert.equal(component(general, 'CoachProfileRail'), undefined);
  component(general, 'CoachHistoryDrawer').props.onPick(history[1]);
  draw();
  await settle();
  assert.equal(component(draw(), 'CoachCustomerSession').props.hydratedConv.conv.conversationId, 'r1');
  button(draw(), '业务知识库问答').props.onClick();
  const next = component(draw(), 'CoachChatPanel');
  assert.equal(next.props.hydratedConv, null);
  assert.equal(next.props.customerId, null);
});

test('档案空问题也携带客户，帮问优先于恢复，切区后迟到的恢复回包作废', async t => {
  let release;
  const f = setup(t, path => path.endsWith('/r1') && new Promise(resolve => { release = resolve; }));
  const entry = f.api.coachEntryFor('c1', '');
  assert.equal(entry.seed.customerId, 'c1');
  const resume = f.api.coachEntryFor('c1', '', history[1]).resume;
  assert.equal(f.api.coachEntryFor('c1', '怎么问预算', resume).seed.question, '怎么问预算');
  assert.equal(f.api.coachEntryFor('c2', '', resume).resume, undefined);
  const draw = () => f.draw('CoachModuleHost', { resume });
  draw();
  await settle();
  assert.equal(component(draw(), 'CoachCustomerSession').props.currentId, 'c1');
  button(draw(), '业务知识库问答').props.onClick();
  release(Response.json(history[1]));
  await settle();
  assert.equal(component(draw(), 'CoachChatPanel').props.customerId, null);
  const restored = setup(t);
  restored.draw('CoachModuleHost', { resume });
  await settle();
  const resumed = component(restored.draw('CoachModuleHost'), 'CoachCustomerSession');
  assert.equal(resumed.props.hydratedConv.conv.conversationId, 'r1');
  const g = setup(t);
  g.draw('CoachModuleHost', { coachSeed: entry.seed });
  await settle();
  assert.equal(component(g.draw('CoachModuleHost', { coachSeed: entry.seed }), 'CoachCustomerSession').props.currentId, 'c1');
});

test('聊单在途失权立即卸载并收起画像，受限卡保留两个手动出口', async t => {
  for (const code of ['READ_ONLY', 'CONTACT_RESTRICTED', 'CUSTOMER_ACCESS_REVOKED']) {
    const f = setup(t);
    const draw = () => f.draw('CoachModuleHost', { coachSeed: { id: 'go', customerId: 'c1' } });
    draw();
    await settle();
    component(draw(), 'CoachCustomerSession').props.onCustomerRevoked(code);
    const blocked = draw();
    for (const name of ['CoachChatPanel', 'CoachCustomerSession', 'CoachProfileRail']) assert.equal(component(blocked, name), undefined);
    assert.match(text(blocked), /只读|勿扰|转交/);
    const actions = f.api.CoachCustomerChip(component(blocked, 'CoachCustomerChip').props);
    assert.ok(button(actions, '切换其他客户'));
    button(actions, '切到「业务知识库问答」').props.onClick();
    assert.equal(component(draw(), 'CoachChatPanel').props.customerId, null);
  }
});

test('电脑历史按模块筛选，客户名和徽标可见，回跳只接受同一客户', async t => {
  let picked;
  const f = setup(t, path => path.endsWith('/r1') && Response.json({ ...history[1], customerId: 'c2' }));
  const draw = () => f.draw('CoachHistoryDrawer', { open: true, onPick: data => { picked = data; } });
  draw();
  await settle();
  assert.match(text(draw()), /交付流程知识库.*沟通建议聊单合成校长/);
  button(draw(), '聊单回复').props.onClick();
  assert.doesNotMatch(text(draw()), /交付流程/);
  button(draw(), '沟通建议').props.onClick();
  await settle();
  assert.equal(picked, undefined);
  assert.match(text(draw()), /不一致/);
  button(draw(), '知识库问答').props.onClick();
  assert.doesNotMatch(text(draw()), /沟通建议/);
  button(draw(), '交付流程').props.onClick();
  await settle();
  assert.equal(picked.conversationId, 'kb1');
});

test('最近跟进在分页前按实际跟进时间倒序，未知靠后，不带他人客户', async t => {
  const f = fixture(t);
  for (const [id, day] of [['a', 6], ['b', 8], ['c', null], ['d', 9]]) {
    f.customer(id, id === 'd' ? f.manager : f.seller);
    f.storage.updateCustomer(id, lead => ({ ...lead, crmV2: { ...lead.crmV2, lastTouchAt: day ? '2026-12-0' + day + 'T12:00:00Z' : null } }));
  }
  const path = 'customers?scope=mine&planBucket=all&sort=recentTouch&limit=2';
  const first = await f.http(path);
  assert.deepEqual(first.items.map(row => row.id), ['b', 'a']);
  const next = await f.http(path + '&cursor=' + encodeURIComponent(first.nextCursor));
  assert.deepEqual(next.items.map(row => row.id), ['c']);
});

test('实际工作台导航不继承上次选客或回档记录，档案显式回到军师才恢复', t => {
  const f = pc(['SalesWorkbench'], () => Response.json({}), undefined, { history: { replaceState() {} } });
  t.after(f.dispose);
  const draw = () => f.draw('SalesWorkbench', { initialData: {
    person: { id: 'seller', name: '销售甲' }, role: 'sales', salesAccess: true, receptionState: 'ready', leads: [],
  } });
  const board = () => component(draw(), 'CrmTodoBoard').props;
  const host = () => component(draw(), 'CoachModuleHost').props;
  board().onSelectCustomer('ad');
  button(draw(), 'AI 军师').props.onClick();
  assert.equal(host().selectedId, '');
  assert.equal(host().coachSeed, null);
  host().onOpenCustomer('c1', { conversationId: 'last' });
  const tools = board().tools;
  tools.onOpenCoach('c1', '', tools.coachReturn);
  assert.equal(host().resume.conversationId, 'last');
  host().onOpenCustomer('c1', { conversationId: 'last' });
  button(draw(), 'AI 军师').props.onClick();
  assert.equal(host().resume, null);
  assert.equal(host().selectedId, '');
  host().onOpenCustomer('c1');
  board().tools.onOpenCoach('c1', '帮问需求');
  assert.equal(host().coachSeed.customerId, 'c1');
  assert.equal(host().coachSeed.question, '帮问需求');
  const key = host().key;
  button(draw(), 'AI 军师').props.onClick();
  assert.notEqual(host().key, key);
  assert.equal(host().coachSeed, null);
});
