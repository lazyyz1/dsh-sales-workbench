import assert from 'node:assert/strict';
import test from 'node:test';
import { setupRichDom } from './fixtures/mobile-dom.mjs';
import { coachStandalonePage } from '../mobile-client/src/pages/coach-page.js';
import { coachScreenshotOcrPath, prepareCoachScreenshot, mergeCoachTempScreenshots } from '../mobile-client/src/coach-screenshot-ocr.js';
import { pc } from './fixtures/pc-component.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

const settle = () => new Promise(resolve => setTimeout(resolve, 25));
const text = node => node?.children?.map(text).join('') ?? (typeof node === 'string' ? node : '');
const nodes = node => node?.tag ? [node, ...node.children.flatMap(nodes)] : [];
const button = (tree, label) => nodes(tree).find(n => n.tag === 'button' && text(n).includes(label));
const component = (tree, name) => nodes(tree).find(n => n.tag.name === name);
const customer = { id: 'c1', name: '合成校长', stage: 'contacting', grade: { grade: 'A' } };
const shot = new Blob(['synthetic'], { type: 'image/png' });
const transcript = { title: '合成', messageCount: 2, text: '客户：时间不确定' };
const pasteImage = () => Object.assign(new Event('paste', { cancelable: true }), { clipboardData: { files: [shot] } });
function answer(json) {
  return [
    ['meta', { customerId: null, conversationId: json.conversationId || 'sample', requestId: json.requestId, generation: json.generation, knowledge: [] }],
    ['answer', { messageId: 'a', text: '合成回复', refs: [], drafts: [] }],
    ['done', {}],
  ].map(([event, data]) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n').join('');
}
const history = [
  { conversationId: 'kb1', customerId: null, title: '交付流程', messages: [] },
  { conversationId: 'r1', customerId: 'c1', customerName: customer.name, title: '沟通建议', messages: [] },
  { conversationId: 'u1', mode: 'reply', customerId: null, title: '临时分析', messages: [] },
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

test('电脑菜单默认知识库，进入聊单即可提问或选客，历史双向回跳按客户重建会话', async t => {
  const f = setup(t);
  const draw = () => f.draw('CoachModuleHost');
  const home = draw();
  assert.equal(component(home, 'CoachChatPanel').props.customerId, null);
  assert.equal(component(home, 'CoachProfileRail'), undefined);
  assert.equal(button(home, '看画像'), undefined);
  assert.equal(f.api.coachEntryFor(''), null);
  button(home, '聊单回复助手').props.onClick();
  const selection = draw();
  const panel = component(selection, 'CoachChatPanel').props;
  assert.equal(panel.coachMode, 'reply');
  assert.equal(panel.customerId, null);
  assert.match(text(selection), /未绑客户 · 临时聊单分析/);
  assert.equal(button(selection, '新对话').props.disabled, false);
  assert.doesNotMatch(text(selection), /先选一位客户/);
  assert.equal(component(selection, 'CoachCustomerSession'), undefined);
  const recent = setup(t);
  const list = () => recent.draw('CoachRecentCustomers', panel.recentSlot.props);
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
  component(general, 'CoachHistoryDrawer').props.onPick(history[2]);
  const temp = component(draw(), 'CoachChatPanel').props;
  assert.equal(temp.coachMode, 'reply');
  assert.equal(temp.customerId, null);
  assert.equal(temp.hydratedConv.conv.conversationId, 'u1');
  component(draw(), 'CoachHistoryDrawer').props.onPick(history[0]);
  assert.equal(component(draw(), 'CoachChatPanel').props.coachMode, 'knowledge');
  component(draw(), 'CoachHistoryDrawer').props.onPick(history[1]);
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
  assert.match(text(draw()), /临时分析聊单未绑客户/);
  button(draw(), '沟通建议').props.onClick();
  await settle();
  assert.equal(picked, undefined);
  assert.match(text(draw()), /不一致/);
  button(draw(), '知识库问答').props.onClick();
  assert.doesNotMatch(text(draw()), /沟通建议|临时分析/);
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

test('临时截图校验、无画布降级、长边缩放和 JPEG 二次压缩，合并不拆 Unicode 字符', async t => {
  assert.equal(await prepareCoachScreenshot(shot), shot);
  await assert.rejects(prepareCoachScreenshot({ type: 'text/plain' }), /PNG/);
  await assert.rejects(prepareCoachScreenshot({ type: 'image/jpg', size: 6 * 1024 * 1024 + 1 }), /6 MiB/);
  assert.deepEqual(mergeCoachTempScreenshots([{ text: '甲😀乙' }], '', 2), { text: '甲😀', truncated: true });
  assert.deepEqual(mergeCoachTempScreenshots([{ text: '甲' }, { text: '乙' }], ' 丙 '),
    { text: '[截图 1]\n甲\n\n[截图 2]\n乙\n\n丙', truncated: false });
  const { doc } = setupRichDom(t);
  const calls = [];
  const original = globalThis.createImageBitmap;
  t.after(() => { if (original) globalThis.createImageBitmap = original; else delete globalThis.createImageBitmap; });
  globalThis.createImageBitmap = async () => ({ width: 1000, height: 2000 });
  doc.createElement = () => ({
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toBlob(cb, type, q) {
      calls.push([this.width, this.height, type, q]);
      cb({ type, size: (q > 0.8 ? 940 : 760) * 1024 });
    },
  });
  assert.equal((await prepareCoachScreenshot(shot)).type, 'image/jpeg');
  assert.deepEqual(calls, [[800, 1600, 'image/jpeg', 0.85], [800, 1600, 'image/jpeg', 0.72]]);
});

function desktopChat(t, ocr, chat = answer) {
  const f = pc(['CoachChatPanel', 'v2ResetSession'], (path, json, calls, init) => {
    if (path === coachScreenshotOcrPath) return ocr(init);
    if (path === '/coach/chat') return new Response(chat(json), { headers: { 'content-type': 'text/event-stream' } });
    return Response.json({ items: [] });
  });
  t.after(f.dispose);
  const draw = (extra = {}) => f.draw('CoachChatPanel', { employeeId: 'P-test', coachMode: 'reply', ...extra });
  draw();
  return { ...f, draw };
}

test('电脑未绑客户直接选图和粘贴，支持单独发送截图、移除、预览和合并，成功后清空', async t => {
  const uploads = [];
  const f = desktopChat(t, init => { uploads.push(init); return Response.json(transcript); });
  const draw = f.draw;
  const picker = nodes(draw()).find(n => n.tag === 'input' && n.props.type === 'file');
  assert.equal(picker.props.multiple, true);
  assert.equal(picker.props.hidden, true);
  assert.equal(nodes(draw()).filter(n => n.tag === 'button' && text(n) === '上传聊天截图').length, 1);
  const composerForm = nodes(draw({ onOpenPicker: () => {} })).find(n => n.tag === 'form');
  assert.ok(nodes(composerForm).some(n => n.tag === 'button' && text(n) === '上传聊天截图'));
  assert.ok(nodes(composerForm).some(n => n.tag === 'button' && text(n) === '粘贴聊天文本'));
  assert.ok(nodes(composerForm).some(n => n.tag === 'button' && text(n) === '关联已有客户'));
  assert.ok(nodes(draw()).some(n => n.props['aria-label'] === '语音输入'));
  assert.match(text(draw()), /直接上传聊天截图，或输入对话帮你出话术/);
  picker.props.onChange({ target: { files: [shot] } });
  assert.match(text(draw()), /正在识别聊天截图/);
  await settle();
  assert.equal(uploads[0].headers.get('x-sales-employee-id'), 'P-test');
  assert.equal(uploads[0].headers.get('content-type'), 'image/png');
  assert.equal(uploads[0].body, shot);
  assert.equal(button(draw(), '发送').props.disabled, false);
  button(draw(), '临时截图（2 条对话）').props.onClick();
  assert.match(text(draw()), /时间不确定/);
  nodes(draw()).find(n => n.props['aria-label'] === '移除临时截图 1').props.onClick();
  assert.equal(button(draw(), '发送').props.disabled, true);
  const event = pasteImage();
  draw().props.onPaste(event);
  assert.equal(event.defaultPrevented, true);
  await settle();
  button(draw(), '粘贴聊天文本').props.onClick();
  nodes(draw()).find(n => n.tag === 'textarea' && n.props['aria-label'] === '粘贴聊天文本').props.onChange({ target: { value: '补充' } });
  nodes(draw()).find(n => n.tag === 'form').props.onSubmit({ preventDefault() {} });
  await settle();
  const json = f.calls.at(-1).json;
  assert.equal(json.mode, 'reply');
  assert.equal(json.pastedText, transcript.text + '\n\n补充');
  assert.equal(json.customerId, undefined);
  assert.equal(json.batchIds, undefined);
  assert.equal(button(draw(), '临时截图'), undefined);
  assert.equal(button(draw(), '发送').props.disabled, true);
  assert.deepEqual(f.calls.map(c => c.path), [coachScreenshotOcrPath, coachScreenshotOcrPath, '/coach/chat']);
});

test('电脑聊单快捷提问携带截图，失败后补图再重试仅清理原轮截图', async t => {
  let attempts = 0;
  const f = desktopChat(t, () => Response.json(transcript), json =>
    ++attempts === 1 ? 'event: error\ndata: {"code":"AI_UPSTREAM_ERROR"}\n\n' : answer(json));
  f.draw().props.onPaste(pasteImage());
  await settle();
  const suggestions = component(f.draw(), 'CoachSuggestions').props;
  suggestions.onPick(suggestions.items[0]);
  await settle();
  const failed = component(f.draw(), 'CoachAssistantBubble').props;
  assert.equal(failed.message.status, 'error');
  assert.equal(f.calls[1].json.pastedText, transcript.text);
  assert.equal(f.calls[1].json.question, '分析客户顾虑并给回复话术');
  f.draw().props.onPaste(pasteImage());
  await settle();
  const count = () => nodes(f.draw()).filter(n => n.props['aria-label']?.startsWith('移除临时截图')).length;
  assert.equal(count(), 2);
  component(f.draw(), 'CoachAssistantBubble').props.onRetry(failed.message);
  await settle();
  assert.deepEqual(f.calls[3].json, f.calls[1].json);
  assert.equal(count(), 1);
});

test('电脑临时截图取消、切区、切客、新对话、撤权及卸载中止在途识别，过期不重发', async t => {
  for (const action of ['cancel', 'mode', 'customer', 'reset', 'revoke', 'unmount']) {
    let pending, release, calls = 0;
    const f = desktopChat(t, init => ++calls === 1 ? Response.json(transcript) : new Promise(resolve => {
      pending = init.signal;
      release = resolve;
    }));
    f.draw().props.onPaste(pasteImage());
    await settle();
    assert.ok(button(f.draw(), '临时截图'));
    f.draw().props.onPaste(pasteImage());
    await settle();
    const change = { mode: { coachMode: 'knowledge' }, customer: { customerId: 'c1' }, reset: { resetNonce: 1 } }[action];
    if (action === 'cancel') button(f.draw(), '取消识别').props.onClick();
    else if (action === 'revoke') f.api.v2ResetSession();
    else if (action === 'unmount') f.dispose();
    else f.draw(change);
    assert.equal(pending.aborted, true, action);
    release(Response.json(transcript));
    await settle();
    if (action === 'unmount') continue;
    const next = f.draw(change);
    assert.equal(nodes(next).filter(n => n.props['aria-label']?.startsWith('移除临时截图')).length, action === 'cancel' ? 1 : 0, action);
    if (action === 'revoke') assert.equal(nodes(next).some(n => n.tag === 'form'), false);
    if (action === 'mode') {
      next.props.onPaste(pasteImage());
      assert.match(text(f.draw(change)), /请切到聊单回复助手/);
    }
  }
  const f = desktopChat(t, () => Response.json({ code: 'MOBILE_SESSION_EXPIRED' }, { status: 401 }));
  f.draw().props.onPaste(pasteImage());
  await settle();
  assert.equal(f.calls.length, 1);
  assert.equal(nodes(f.draw()).some(n => n.tag === 'form'), false);
});

test('H5 未绑客户选图、粘贴、四张上限、截图单独发送与跨区历史续聊', async t => {
  const { body, win } = setupRichDom(t);
  const scope = new AbortController();
  t.after(() => scope.abort());
  let view;
  const uploads = [], sends = [];
  coachStandalonePage({
    signal: scope.signal, currentToken: () => 'sample', show: node => { view = node; },
    request: async (path, options) => {
      if (path === coachScreenshotOcrPath) { uploads.push(options); return transcript; }
      if (path.startsWith('/coach/conversations?')) return { items: history };
      if (path.startsWith('/coach/conversations/')) return history.find(row => path.endsWith('/' + row.conversationId));
      return { items: [] };
    },
    openStream: async (path, { json, onChunk }) => { sends.push({ path, json }); onChunk(answer(json)); },
  });
  view.byAria('聊单回复助手').click();
  assert.ok(view.querySelector('form'));
  assert.ok(view.byAria('语音输入'));
  assert.ok(view.button('上传聊天截图') && view.button('关联客户'));
  assert.match(view.textContent, /未绑客户 · 临时聊单分析/);
  const picker = view.querySelector('input');
  picker.files = [shot];
  picker.dispatchEvent(new Event('change'));
  await settle();
  assert.equal(uploads[0].timeoutMs, 65000);
  assert.equal(uploads[0].token, 'sample');
  assert.equal(uploads[0].body, shot);
  assert.equal(uploads[0].contentType, 'image/png');
  view.button('临时截图（2 条对话）').click();
  assert.match(view.textContent, /时间不确定/);
  view.byAria('移除临时截图 1').click();
  assert.equal(view.byAria('发送').disabled, true);
  const event = pasteImage();
  event.clipboardData.files = Array(5).fill(null).map(() => shot.slice(0, 1, 'image/png'));
  win.dispatchEvent(event);
  await settle();
  assert.equal(uploads.length, 5);
  assert.equal(view.byClass('mc-att-chip').length, 4);
  assert.match(view.textContent, /多余的截图未上传/);
  assert.equal(view.byAria('发送').disabled, false);
  view.querySelector('form').dispatchEvent(new Event('submit'));
  await settle();
  assert.equal(sends[0].path, '/coach/chat');
  assert.equal(sends[0].json.mode, 'reply');
  assert.equal(sends[0].json.customerId, undefined);
  assert.equal(sends[0].json.batchIds, undefined);
  assert.match(sends[0].json.pastedText, /\[截图 4\]\n客户：时间不确定/);
  assert.equal(view.byClass('mc-att-chip').length, 0);
  for (const [tab, row, mode] of [['知识库问答', history[0], 'kb'], ['聊单回复', history[2], 'reply']]) {
    view.byAria('历史对话').click();
    await settle();
    const dialog = body.querySelector('dialog');
    assert.match(dialog.textContent, /临时分析聊单未绑客户/);
    dialog.button(tab).click();
    dialog.byClass('mc-history-item').find(n => n.textContent.includes(row.title)).click();
    await settle();
    assert.equal(view.dataset.mode, mode);
    const input = view.querySelector('.mc-input');
    input.value = '下一问';
    input.dispatchEvent(new Event('input'));
    view.querySelector('form').dispatchEvent(new Event('submit'));
    await settle();
    assert.equal(sends.at(-1).json.conversationId, row.conversationId);
    assert.equal(sends.at(-1).json.mode ?? 'knowledge', row.mode ?? 'knowledge');
    assert.equal(sends.at(-1).json.pastedText, undefined);
  }
});

test('H5 切区、重置、选择只读客户、撤权后均丢弃临时识别结果', async t => {
  const { win } = setupRichDom(t);
  for (const change of ['reset', 'knowledge', 'readonly', 'revoked']) {
    let view, previous, pending, release, revoked;
    const scope = new AbortController();
    let count = 0;
    coachStandalonePage({
      signal: scope.signal, currentToken: () => 'sample', show: node => { view = node; },
      revokeSession: token => { revoked = token; },
      request: async (path, { signal }) => {
        if (path.startsWith('/customers?')) return { items: [customer] };
        if (path === '/customers/c1') return { customer, readOnly: true, access: { actions: { coach: true } } };
        if (path !== coachScreenshotOcrPath) return { items: [] };
        if (++count === 1) return transcript;
        if (change === 'revoked') throw Object.assign(new Error('登录失效'), { code: 'MOBILE_SESSION_EXPIRED', status: 401 });
        return new Promise(resolve => { pending = signal; release = resolve; });
      },
    });
    view.byAria('聊单回复助手').click();
    win.dispatchEvent(pasteImage());
    await settle();
    assert.equal(view.byClass('mc-att-chip').length, 1);
    previous = view;
    win.dispatchEvent(pasteImage());
    await settle();
    if (change === 'revoked') {
      assert.equal(revoked, 'sample');
      assert.match(view.textContent, /暂不可使用/);
    } else {
      if (change === 'reset') view.byAria('新对话').click();
      if (change === 'knowledge') view.byAria('业务知识库问答').click();
      if (change === 'readonly') view.byClass('mc-recent')[0].click();
      assert.equal(pending.aborted, true);
      release(transcript);
      await settle();
    }
    assert.equal(count, 2);
    assert.equal(previous.byClass('mc-att-chip').length, 0);
    assert.equal(view.byClass('mc-att-chip').length, 0);
    if (change === 'readonly') {
      assert.match(view.textContent, /只读/);
      assert.equal(view.querySelector('form'), undefined);
      assert.equal(view.button('上传聊天截图'), undefined);
    }
    scope.abort();
  }
});
