import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { pc } from './fixtures/pc-component.mjs';
import { buildClient } from '../scripts/build-client.mjs';
import { fixture as mobileFixture } from './fixtures/b1-mobile.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { MOBILE_ERROR_CODES } from '../sales-inbox/modules/shared/contracts.mjs';
import { coachChatBuildRequest, coachChatCreateTurn, coachChatReduce, coachChatRetryRequest } from '../mobile-client/src/coach-logic.js';
import { errorMessages } from '../mobile-client/src/errors.js';
import { momentsPage } from '../mobile-client/src/pages/moments.js';
import { sidebarPage } from '../mobile-client/src/pages/sidebar.js';
import { pageAlert, pageConfirm, pagePrompt } from '../mobile-client/src/page-dialog.js';
import { parseRoute } from '../mobile-client/src/router.js';
import { riskConfirmation, uploadReceipt } from '../mobile-client/src/screenshot-logic.js';

const customer = 'WECOM-0123456789abcdef01234567';
const plain = value => JSON.parse(JSON.stringify(value));
const settle = (ms = 25) => new Promise(resolve => setTimeout(resolve, ms));
const sse = rows => rows.map(([event, data]) => 'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n').join('');
const textOf = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node)
  : Array.isArray(node) ? node.map(textOf).join('') : (node.children || []).map(textOf).join('');
const findAll = (node, match, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (match(node)) out.push(node);
  for (const child of node.children || []) findAll(child, match, out);
  return out;
};
const buttonOf = (tree, label) => findAll(tree, n => n.tag === 'button' && textOf(n) === label)[0];

function focusList(t, respond, flags = () => ({ materialFocus:true })) {
  const f = pc(['VisualList','v2Session','v2ResetSession','shotJobs','ShotJobsTray','Modal'],respond,flags);
  t.after(f.dispose);
  const opened = [];
  const draw = (props = {}) => f.draw('VisualList',{ page:{}, items:[], filters:{scope:'mine'}, focusOwner:'P-one',
    onShotJob() {}, onPendingCall() {}, onOpen:(...args) => opened.push(plain(args)), ...props });
  return { ...f, draw, opened };
}
const focusItems = [
  ['screenshot','甲','高风险截图待核对'],['screenshot','乙','待核对截图'],
  ['pending_call','丙','通话待补录音'],['speaker_review','丁','多人录音待核说话人'],
  ['speaker_review','戊','MD 待确认客户本人发言'],
].map(([kind,customerName,reason],i) => ({kind,customerName,reason,id:'item'+i,customerId:'c'+i,
  at:'2026-12-25T02:00:00Z',sameBinding:i!==1,materialKind:i===4?'markdown':'audio'}));
const focusResponse = (items = focusItems, recognizing = 0) =>
  Response.json({ schemaVersion:1, counts:{total:items.length,recognizing}, items });

test('P1-A 关态零请求，空清单不占位，识别中单独展示，失权立即收起', async t => {
  let flag = false, response = () => focusResponse([]);
  const f = focusList(t, () => response(), () => ({materialFocus:flag}));
  await f.api.v2Session();
  const old = f.draw();
  assert.equal(findAll(old,n=>n.tag===f.api.ShotJobsTray).length,1);
  assert.equal(findAll(old,n=>n.props?.['aria-label']==='待补录音').length,1);
  f.events.dispatchEvent(new Event('focus'));
  assert.doesNotMatch(textOf(f.draw()),/今日材料/);
  assert.equal(f.calls.length,0);
  flag = true;
  await f.api.v2Session(true);
  f.draw();
  await settle();
  assert.doesNotMatch(textOf(f.draw()),/今日材料/);
  assert.deepEqual(f.calls.map(c=>c.path),['/material-focus/mine']);
  response = () => focusResponse([],2);
  f.events.dispatchEvent(new Event('sales-customer-updated'));
  await settle();
  assert.match(textOf(f.draw()),/今日材料识别中 2/);
  assert.doesNotMatch(textOf(f.draw()),/今日材料待核/);
  assert.doesNotMatch(textOf(f.draw({focusOwner:null})),/今日材料/);
  assert.equal(f.calls.length,2);
});

test('P1-A 单入口弹层合并提醒，异号禁用，截图、补录、音频及 MD 跳到原客户', async t => {
  const f = focusList(t, () => focusResponse());
  await f.api.v2Session();
  f.draw();
  await settle();
  for (const i of [1,0,2,3,4]) {
    const list = f.draw();
    assert.equal(findAll(list,n=>n.tag===f.api.ShotJobsTray || n.props?.['aria-label']==='待补录音').length,0);
    buttonOf(list,'今日材料待核 5').props.onClick();
    const modal = findAll(f.draw(),n=>n.tag===f.api.Modal)[0];
    assert.match(textOf(modal),/切换到上传截图的企微号/);
    const row = findAll(modal,n=>n.tag==='li')[i].children[0];
    assert.match(textOf(row),/2026-12-25 10:00/);
    assert.equal(row.props.disabled,i===1);
    row.props.onClick();
    if (i===1) { assert.equal(f.opened.length,0); continue; }
    assert.equal(findAll(f.draw(),n=>n.tag===f.api.Modal).length,0);
    assert.deepEqual(f.opened.at(-1),['c'+i,null,i>=3?{customerId:'c'+i,id:'item'+i}:null]);
    if (!i) assert.equal(f.api.shotJobs.want(),'item0');
  }
  assert.deepEqual(f.calls.map(c=>[c.path,c.method]),[['/material-focus/mine','GET']]);
});

test('P1-A 客户更新、截图轮询和账号筛选静默刷新，弹层不闪退且在途可点，空清单收起', async t => {
  const reads = [];
  const f = focusList(t, path => {
    if (path === '/screenshot-jobs') return Response.json({items:[{pendingBatchId:'shot0',status:'recognizing'}]});
    const gate = Promise.withResolvers();
    reads.push(gate);
    return gate.promise;
  });
  const props = {focusRevision:1};
  const draw = () => f.draw(props);
  function checkOpen(tree) {
    assert.equal(findAll(tree,n=>n.tag===f.api.ShotJobsTray || n.props?.['aria-label']==='待补录音').length,0);
    const modal = findAll(tree,n=>n.tag===f.api.Modal)[0];
    assert.match(textOf(modal),/高风险截图待核对/);
    return findAll(modal,n=>n.tag==='li')[0].children[0];
  }
  await f.api.v2Session();
  draw();
  await settle();
  assert.equal(reads.length,1);
  reads[0].resolve(focusResponse());
  await settle();
  buttonOf(draw(),'今日材料待核 5').props.onClick();
  const row = checkOpen(draw());
  props.focusRevision++;
  checkOpen(draw());
  await settle();
  checkOpen(draw());
  assert.equal(reads.length,2);
  reads[1].resolve(focusResponse());
  await settle();
  checkOpen(draw());
  await f.api.shotJobs.kick(true);
  checkOpen(draw());
  await settle();
  assert.equal(reads.length,3);
  checkOpen(draw()).props.onClick();
  assert.deepEqual(f.opened,[['c0',null,null]]);
  buttonOf(draw(),'今日材料待核 5').props.onClick();
  props.account = 'corp:user';
  checkOpen(draw());
  await settle();
  assert.equal(reads.length,4);
  reads[3].resolve(focusResponse([]));
  reads[2].resolve(focusResponse());
  await settle();
  assert.doesNotMatch(textOf(draw()),/今日材料/);
  f.events.dispatchEvent(new Event('focus'));
  await settle();
  reads[4].resolve(focusResponse());
  await settle();
  assert.equal(findAll(draw(),n=>n.tag===f.api.Modal).length,0);
  f.events.dispatchEvent(new Event('pagehide'));
  row.props.onClick();
  assert.equal(f.opened.length,1);
});

test('P1-A 换账号、刷新、重置、迟到响应和错误均不能恢复旧清单', async t => {
  const reads = [];
  const f = focusList(t, (path,json,calls,init)=>new Promise(resolve=>reads.push({resolve,signal:init.signal})));
  const fire = async name => { f.events.dispatchEvent(new Event(name)); await settle(); };
  await f.api.v2Session();
  f.draw();
  await settle();
  await fire('online');
  assert.equal(reads[0].signal.aborted,true);
  reads[1].resolve(focusResponse());
  await settle();
  buttonOf(f.draw(),'今日材料待核 5').props.onClick();
  const stale = findAll(f.draw(),n=>n.tag==='li')[0].children[0];
  await fire('sales-account-changed');
  assert.doesNotMatch(textOf(f.draw()),/今日材料|高风险截图/);
  stale.props.onClick();
  assert.equal(f.opened.length,0);
  reads[2].resolve(focusResponse([focusItems[2]]));
  reads[0].resolve(focusResponse());
  await settle();
  assert.match(textOf(f.draw()),/今日材料待核 1/);
  for (const status of [401,403,404]) {
    await fire('focus');
    reads.at(-1).resolve(Response.json({}, {status}));
    await settle();
    assert.doesNotMatch(textOf(f.draw()),/今日材料/);
    const count = reads.length;
    await fire('online');
    f.draw({focusRevision:count});
    await settle();
    f.draw({focusRevision:count,account:'corp:user'});
    await settle();
    f.draw();
    await settle();
    assert.equal(reads.length,count);
    await f.api.v2Session(true);
    await settle();
    assert.equal(reads.length,count+1);
    reads.at(-1).resolve(focusResponse());
    await settle();
    assert.match(textOf(f.draw()),/今日材料待核 5/);
  }
  await fire('focus');
  f.api.v2ResetSession();
  assert.ok(reads.at(-1).signal.aborted);
  reads.at(-1).resolve(focusResponse());
  await settle();
  assert.doesNotMatch(textOf(f.draw()),/今日材料/);
});

test('无客户对话走统一 /coach/chat，只发问题和编号（不带客户与批次），支持粘贴文本，未核价回答不可复制', async t => {
  const answers = [
    { messageId: 'm1', text: '课程共 12 节。', refs: ['K1'], priceVerification: { priceUnverified: false, citations: [] }, drafts: [] },
    { messageId: 'm2', text: '费用为［待核价］', refs: [], priceVerification: { priceUnverified: true, citations: [] }, drafts: [] },
  ];
  let chatCount = 0;
  const f = pc(['CoachChatPanel', 'CoachAssistantBubble'], (path, json) => {
    if (path.startsWith('/coach/suggestions')) return Response.json({ items: [] });
    const answer = answers[chatCount++];
    return new Response(sse([
      ['status', { stage: 'searching' }],
      ['meta', { conversationId: 'conv-1', requestId: json.requestId, generation: json.generation, customerId: null, knowledge: [{ ref: 'K1', title: '课程介绍', url: 'https://docs.feishu.cn/wiki/k1' }], knowledgeStatus: 'matched' }],
      ['delta', { text: '片段' }],
      ['answer', answer],
      ['done', {}],
    ]), { headers: { 'content-type': 'text/event-stream' } });
  });
  t.after(f.dispose);
  let resetNonce = 0;
  const draw = () => f.draw('CoachChatPanel', { customerId: null, resetNonce });
  const ask = async text => {
    findAll(draw(), n => n.tag === 'textarea')[0].props.onChange({ target: { value: text } });
    findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
    await settle();
    return findAll(draw(), n => n.tag === f.api.CoachAssistantBubble);
  };
  const bubbleRender = props => {
    const b = pc(['CoachAssistantBubble'], () => assert.fail('不应请求'));
    const tree = b.draw('CoachAssistantBubble', props);
    b.dispose();
    return tree;
  };
  const first = await ask('课程有几节？');
  assert.equal(first.length, 1);
  assert.equal(first[0].props.message.text, '课程共 12 节。', '完整答案替换 delta，不能接在片段后面');
  const firstTree = bubbleRender(first[0].props);
  assert.match(textOf(firstTree), /复制回答/);
  assert.doesNotMatch(textOf(firstTree), /待核价/);

  const second = await ask('多少钱？');
  assert.equal(second.length, 2);
  const secondTree = bubbleRender(second[1].props);
  assert.match(textOf(secondTree), /待核价 · 暂停复制/);
  assert.doesNotMatch(textOf(secondTree), /复制回答/);

  const chatCalls = f.calls.filter(call => call.path === '/coach/chat');
  assert.equal(chatCalls.length, 2);
  assert.deepEqual(Object.keys(chatCalls[0].json).sort(), ['generation', 'question', 'requestId']);
  assert.deepEqual(Object.keys(chatCalls[1].json).sort(), ['conversationId', 'generation', 'question', 'requestId']);
  assert.equal(chatCalls[1].json.conversationId, 'conv-1');
  assert.notEqual(chatCalls[0].json.requestId, chatCalls[1].json.requestId);

  resetNonce += 1;
  draw();
  assert.equal(findAll(draw(), n => n.tag === f.api.CoachAssistantBubble).length, 0, '新对话清空消息列表');
});

test('对话流协议校验：拒绝错配客户、错配请求编号、错配代次和缺少完整答案的结束', () => {
  const { api } = pc(['coachChatCreateTurn', 'coachChatReduce'], () => assert.fail('不应请求'));
  const generalLive = api.coachChatCreateTurn({ requestJson: { requestId: 'r1', generation: 1 }, customerId: null, generation: 1 });
  const stepG = (event, data) => api.coachChatReduce(generalLive, { event, data: JSON.stringify(data) });
  assert.equal(stepG('meta', { customerId: customer, requestId: 'r1', generation: 1 }).error.code, 'AI_OUTPUT_INVALID', '无客户对话拒绝带 customerId 的回包');
  assert.equal(stepG('meta', { customerId: null, requestId: 'r2', generation: 1 }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(stepG('meta', { customerId: null, requestId: 'r1', generation: 9 }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(stepG('done', {}).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(stepG('error', { code: 'AI_QUOTA_EXCEEDED' }).status, 'error');

  const custLive = api.coachChatCreateTurn({ requestJson: { requestId: 'r3', customerId: customer, generation: 2 }, customerId: customer, generation: 2 });
  const stepC = (event, data) => api.coachChatReduce(custLive, { event, data: JSON.stringify(data) });
  assert.equal(stepC('meta', { customerId: 'WECOM-other', requestId: 'r3', generation: 2 }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(stepC('meta', { customerId: null, requestId: 'r3', generation: 2 }).error.code, 'AI_OUTPUT_INVALID');
});

test('有客户对话每轮换请求编号，断流算未完成且重试沿用原 requestId，新对话清空会话', async t => {
  let mode = 'ok';
  const f = pc(['CoachChatPanel', 'CoachAssistantBubble'], (path, json) => {
    if (path.startsWith('/coach/suggestions')) return Response.json({ items: [] });
    if (mode === 'cut') {
      // 断流：缺少 done 事件，必须算未完成
      return new Response(sse([
        ['meta', { customerId: customer, conversationId: 'conv-c', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['delta', { text: '说到一半' }],
      ]));
    }
    return new Response(sse([
      ['meta', { customerId: customer, conversationId: 'conv-c', requestId: json.requestId, generation: json.generation, knowledge: [] }],
      ['delta', { text: '流式片段' }],
      ['answer', { messageId: 'm-' + json.requestId, text: '先约时间', refs: [], drafts: [{ id: 'd1', text: '明天上午方便通话吗？' }] }],
      ['done', {}],
    ]));
  });
  t.after(f.dispose);
  let resetNonce = 0;
  let contextBatches = ['old-1'];
  const draw = () => f.draw('CoachChatPanel', {
    customerId: customer,
    card: { id: customer, name: '张校长' },
    plan: { data: { mediaRevision: 1 } },
    contextBatches,
    setContextBatches: next => { contextBatches = typeof next === 'function' ? next(contextBatches) : next; },
    resetNonce,
  });
  // 第 1 轮附带历史截图批次
  findAll(draw(), n => n.tag === 'textarea')[0].props.onChange({ target: { value: '怎么跟进？' } });
  findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await settle();
  // 第 2 轮遭遇断流（未收到 done）
  mode = 'cut';
  findAll(draw(), n => n.tag === 'textarea')[0].props.onChange({ target: { value: '客户嫌贵怎么办？' } });
  findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await settle();
  const afterCut = findAll(draw(), n => n.tag === f.api.CoachAssistantBubble);
  assert.equal(afterCut[1].props.message.status, 'error');
  assert.equal(afterCut[1].props.message.error.code, 'STREAM_INCOMPLETE', '断流必须判定为未完成');
  // 点击重试：沿用原 requestId，不重复追加用户气泡
  mode = 'ok';
  afterCut[1].props.onRetry(afterCut[1].props.message);
  await settle();
  const chatCalls = f.calls.filter(c => c.path === '/coach/chat').map(c => c.json);
  assert.deepEqual(chatCalls[0].contextBatchIds, ['old-1']);
  assert.equal(chatCalls[0].conversationId, undefined);
  assert.equal(chatCalls[1].conversationId, 'conv-c');
  assert.notEqual(chatCalls[0].requestId, chatCalls[1].requestId, '新问题必须用新的 requestId');
  assert.equal(chatCalls[2].requestId, chatCalls[1].requestId, '重试必须沿用原 requestId');
  assert.equal(findAll(draw(), n => n.tag === f.api.CoachAssistantBubble).length, 2, '重试原位替换不复制气泡');
  // 新对话清空 conversationId
  resetNonce += 1;
  draw();
  findAll(draw(), n => n.tag === 'textarea')[0].props.onChange({ target: { value: '新话题' } });
  findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await settle();
  const afterReset = f.calls.filter(c => c.path === '/coach/chat').map(c => c.json);
  assert.equal(afterReset[3].conversationId, undefined);
  assert.notEqual(afterReset[3].requestId, afterReset[2].requestId);
});

test('勿扰客户和同事只读客户只提示限制，不会自动改为无客户提问；手动移除客户标签后开启新对话', async t => {
  const f = pc(['CoachModuleHost', 'CoachCustomerSession', 'CoachChatPanel', 'CoachCustomerChip'], path => {
    if (path.startsWith('/coach/suggestions')) return Response.json({ items: [] });
    if (path.includes('colleague')) {
      return Response.json({
        version: 1, canEdit: false, readOnly: true, access: { actions: { coach: false } },
        customer: { id: 'WECOM-colleague0000000000000000', name: '同事客户', canEdit: false, readOnly: true },
      });
    }
    return Response.json({
      version: 1, canEdit: true, readOnly: false, access: { actions: { coach: true } },
      customer: { id: customer, name: '张校长', canEdit: true, contactRestricted: true },
    });
  });
  t.after(f.dispose);
  const draw = (selectedId = customer) => f.draw('CoachModuleHost', { selectedId });
  draw(); draw();
  await settle();
  const tree = draw();
  assert.match(textOf(tree), /客户已设勿扰/);
  assert.equal(findAll(tree, n => n.tag === f.api.CoachCustomerSession).length, 0);
  assert.equal(findAll(tree, n => n.tag === f.api.CoachChatPanel).length, 0, '勿扰客户不得自动切到无客户提问');
  assert.ok(f.calls.every(call => !call.path.startsWith('/coach/')));

  // 同事的客户只读，不能用军师
  const ro = pc(['CoachModuleHost', 'CoachCustomerSession', 'CoachChatPanel'], () => Response.json({
    version: 1, canEdit: false, readOnly: true, access: { actions: { coach: false } },
    customer: { id: 'WECOM-colleague0000000000000000', name: '同事客户', canEdit: false, readOnly: true },
  }));
  t.after(ro.dispose);
  ro.draw('CoachModuleHost', { selectedId: 'WECOM-colleague0000000000000000' });
  await settle();
  const roTree = ro.draw('CoachModuleHost', { selectedId: 'WECOM-colleague0000000000000000' });
  assert.match(textOf(roTree), /同事负责的客户（只读）/);
  assert.equal(findAll(roTree, n => n.tag === ro.api.CoachCustomerSession).length, 0);
  assert.equal(findAll(roTree, n => n.tag === ro.api.CoachChatPanel).length, 0);

  // 仅在销售手动点击客户标签移除按钮后，才改为无客户新对话
  const chip = f.api.CoachCustomerChip(findAll(tree, n => n.tag === f.api.CoachCustomerChip)[0].props);
  const removeBtn = findAll(chip, n => n.tag === 'button' && n.props?.['aria-label'] === '移除客户，开始新对话')[0];
  assert.ok(removeBtn, '输入框中的客户标签必须可手动移除');
  removeBtn.props.onClick();
  const afterRemove = draw();
  const panel = findAll(afterRemove, n => n.tag === f.api.CoachChatPanel)[0];
  assert.ok(panel, '手动移除客户后进入无客户新对话');
  assert.equal(panel.props.customerId, null);
  assert.match(panel.props.transitionNote, /移除客户.*新对话/);
});

const image = name => new File(['图片' + name], name, { type: 'image/png' });
const message = (index, more = {}) => ({ index, imageIndex: 0, direction: 'incoming', content: '第' + index + '句', occurredAt: '2026-12-20T02:00:00.000Z', ...more });
function shots(respond, more = {}, sessionFields) {
  const triggerUploadRef = {}, seen = { reused: [], saved: [], revoked: [] };
  const f = pc(['ScreenshotImport', 'v2Session', 'v2ResetSession', 'shotJobs'], respond, sessionFields);
  const props = { lead: { id: customer, name: '张校长' }, compact: true, triggerUploadRef,
    onReuse: ids => seen.reused.push(...plain(ids)), onSaved: row => seen.saved.push(row), onEvidenceRevoked: id => seen.revoked.push(id), ...more };
  const draw = () => f.draw('ScreenshotImport', props);
  draw();
  return { ...f, seen, draw, upload: async files => { await triggerUploadRef.current(files); await settle(); return draw(); } };
}

const materialOn = () => ({ materialReviewUi: true });
const reviewRows = tree => findAll(tree, n => n.props?.className === 'sales-shot-row');
const reviewBubbles = tree => findAll(tree, n => n.tag?.name === 'ShotBubble');
async function focusShots(t, waitForSwitch) {
  const jobs = ['shot0','shot1'].map(pendingBatchId => ({pendingBatchId,customerId:customer,
    sameBinding:true,status:'pending_confirmation'}));
  const f = shots(async (path, json, calls) => {
    if (path === '/screenshot-jobs') return Response.json({items:jobs});
    assert.equal(path,'/customers/'+customer+'/screenshots/pending');
    if (calls.filter(c=>c.path===path).length === 2) await waitForSwitch;
    return Response.json({items:jobs.map((job,i)=>({...job,messages:[message(i)]}))});
  }, {embedded:true,shotDrafts:{current:new Map()}}, () => ({materialFocus:true}));
  t.after(f.dispose);
  await f.api.shotJobs.kick(true);
  f.draw();
  await settle();
  assert.match(textOf(f.draw()),/继续核对截图/);
  f.pick = async id => {
    f.api.shotJobs.want(id);
    f.draw();
    await settle();
    const view = f.draw();
    assert.equal(f.api.shotJobs.want(),'');
    return reviewBubbles(view)[0].props;
  };
  return f;
}

test('P1-A 同户自动载入 shot0 后可点选 shot1 并再次打开同一批次', async t => {
  const f = await focusShots(t);
  assert.equal((await f.pick('shot1')).value,'第1句');
  buttonOf(f.draw(),'稍后核对').props.onClick();
  assert.match(textOf(f.draw()),/继续核对截图/);
  assert.equal((await f.pick('shot1')).value,'第1句');
  assert.equal(f.calls.filter(c=>c.path.endsWith('/pending')).length,2);
});

test('P1-A 同户 shot0 核对中点选 shot1 不覆盖未保存编辑，也不延迟跳转', async t => {
  const f = await focusShots(t);
  const bubble = await f.pick('shot0');
  assert.equal(bubble.value,'第0句');
  bubble.onChange('尚未保存的修订');
  f.draw();
  assert.equal((await f.pick('shot1')).value,'尚未保存的修订');
  buttonOf(f.draw(),'稍后核对').props.onClick();
  f.draw();
  assert.equal((await f.pick('shot0')).value,'尚未保存的修订');
  assert.equal(f.calls.filter(c=>c.path.endsWith('/pending')).length,1);
});

test('P1-A 同户切换在途重新打开 shot0，迟到的 shot1 不覆盖编辑', async t => {
  const gate = Promise.withResolvers();
  const f = await focusShots(t,gate.promise);
  f.api.shotJobs.want('shot1');
  f.draw();
  await settle();
  assert.equal(f.calls.filter(c=>c.path.endsWith('/pending')).length,2);
  buttonOf(f.draw(),'继续核对截图 · 1 条待确认').props.onClick();
  reviewBubbles(f.draw())[0].props.onChange('重新打开后修订');
  f.draw();
  gate.resolve();
  await settle();
  assert.equal(reviewBubbles(f.draw())[0].props.value,'重新打开后修订');
  assert.equal(f.api.shotJobs.want(),'');
});

const reviewPanel = tree => findAll(tree, n => n.tag?.name === 'VisualShotOriginals')[0];
const reviewMessages = () => Array.from({length:9}, (_, i) => message(i, {
  content: i === 2 ? '报价 120 元' : i === 6 ? '明天回电' : '收到',
  imageIndex: i < 5 ? 0 : 1, timeEstimated: i === 6,
}));
async function reviewBatch(t, { messages = reviewMessages(), highRisk = false, fields = materialOn } = {}) {
  const f = shots(path => Response.json(path.endsWith('/confirm') ? { insertedCount: messages.length }
    : path.includes('?async=1') ? { pendingBatchId:'review', confirmationSchema:2, messages, highRisk, riskVersion:7 }
    : {items:[]}), {embedded:true}, fields);
  t.after(f.dispose);
  await f.upload([image('a.png'), image('b.png')]);
  return f;
}

test('P0.5-D 重点位按行去重、分类独立计数，保留原顺序和疑似截断', t => {
  const f = pc(['shotReviewHotspots', 'shotDraftRows']);
  t.after(f.dispose);
  const rows = f.api.shotDraftRows(['好','￥300','12月3日','引用消息','聊天记录','转发自','撤回了一条消息','半句','稍后','收到','一万元','十二月三日']
    .map((content, i) => message(i, {content, cut:i === 7, timeEstimated:i === 1 || i === 8,
      direction: i === 1 || i === 9 ? 'unknown' : 'incoming'})));
  const before = plain(rows);
  const { hits, counts, byKey } = f.api.shotReviewHotspots(rows);
  assert.deepEqual(plain(hits.map(row => row.sourceIndex)), [1,2,3,4,5,6,7,8,9,10,11]);
  assert.deepEqual(plain(counts), {unknown:2, estimated:2, attention:9});
  assert.deepEqual(plain(byKey.get(rows[1].key)), {unknown:true, estimated:true, attention:true});
  assert.deepEqual(plain(rows), before);
});

test('P0.5-D 关态保留旧核对框，续票更新，重置清除筛选且草稿完整', async t => {
  let fields = {};
  const f = await reviewBatch(t, {fields:() => fields});
  const legacy = () => {
    const view = f.draw();
    assert.doesNotMatch(textOf(view), /重点|定位下一处|分栏对照原图|含数字\/特殊内容/);
    assert.ok(buttonOf(view,'查看原图 1'));
    assert.equal(reviewRows(view).length,9);
  };
  legacy();
  fields = materialOn();
  await f.api.v2Session(true);
  buttonOf(f.draw(),'仅看重点 2 条').props.onClick();
  assert.equal(reviewRows(f.draw()).length,2);
  fields = {materialReviewUi:'true'};
  await f.api.v2Session(true);
  legacy();
  fields = materialOn();
  await f.api.v2Session(true);
  assert.match(textOf(f.draw()), /待重点核对/);
  f.api.v2ResetSession();
  legacy();
});

test('P0.5-D 循环定位与分栏原图联动，筛选编辑时间和内容后提交全部九条原始行号', async t => {
  const f = await reviewBatch(t);
  const view = f.draw();
  assert.match(textOf(view), /待重点核对 2 处：方向待选 0 · 时间待核 1 · 含数字\/特殊内容 1/);
  const scrolled = [];
  findAll(view, n => n.tag === 'ol')[0].props.ref.current = {
    querySelector: selector => ({ scrollIntoView: opt => scrolled.push([selector,opt.block]) }),
  };
  buttonOf(view, '分栏对照原图').props.onClick();
  for (const [n, position, source] of [[1,2,0],[2,6,1],[1,2,0]]) {
    buttonOf(f.draw(),'定位下一处（' + n + '/2）').props.onClick();
    const moved = f.draw();
    assert.equal(reviewRows(moved)[position].props['data-selected'], true);
    assert.equal(reviewPanel(moved).props.index,source);
    assert.deepEqual(scrolled.at(-1), ['[data-position="' + position + '"]','center']);
  }
  reviewPanel(f.draw()).props.onClose();
  assert.equal(reviewPanel(f.draw()), undefined);
  buttonOf(f.draw(),'仅看重点 2 条').props.onClick();
  assert.equal(reviewRows(f.draw()).length,2);
  reviewBubbles(f.draw())[0].props.onChange('报价 125 元');
  reviewRows(f.draw())[1].props.onClick();
  buttonOf(f.draw(), '分栏对照原图').props.onClick();
  assert.equal(reviewPanel(f.draw()).props.index,1);
  buttonOf(f.draw(),'改时间').props.onClick({stopPropagation(){}});
  const time = '2026-12-20T14:30';
  findAll(f.draw(), n => n.props?.type === 'datetime-local')[0].props.onChange({target:{value:time}});
  assert.equal(reviewRows(f.draw()).length,1);
  buttonOf(f.draw(),'保存到聊天记录').props.onClick();
  await settle();
  const body = f.calls.find(c => c.path.endsWith('/confirm')).json;
  assert.equal(body.confirmationSchema,2);
  assert.deepEqual(body.messages, reviewMessages().map((m, i) => ({
    sourceIndex:i, direction:m.direction, content:i === 2 ? '报价 125 元' : m.content,
    occurredAt:i === 6 ? new Date(time).toISOString() : m.occurredAt,
  })));
});

test('P0.5-D 仅看重点按原 key 删除，隐藏行校验不通过仍禁止保存', async t => {
  const messages = reviewMessages();
  messages[4].content = ' ';
  const f = await reviewBatch(t, {messages});
  buttonOf(f.draw(),'仅看重点 2 条').props.onClick();
  reviewRows(f.draw())[1].props.onClick();
  buttonOf(f.draw(),'删除').props.onClick({stopPropagation(){}});
  buttonOf(f.draw(),'保存到聊天记录').props.onClick();
  assert.match(textOf(f.draw()), /有消息内容是空的/);
  assert.ok(!f.calls.some(c => c.path.endsWith('/confirm')));
  buttonOf(f.draw(),'全部 8 条').props.onClick();
  reviewBubbles(f.draw())[4].props.onChange('补齐');
  buttonOf(f.draw(),'保存到聊天记录').props.onClick();
  await settle();
  assert.deepEqual(f.calls.find(c => c.path.endsWith('/confirm')).json.messages.map(m => m.sourceIndex), [0,1,2,3,4,5,7,8]);
});

test('P0.5-D 高风险隐藏行时锁定确认与提交，返回全部后仍要求勾选和完整协议', async t => {
  const f = await reviewBatch(t, {highRisk:true});
  const check = () => findAll(f.draw(), n => n.props?.type === 'checkbox').at(-1).props;
  const save = () => buttonOf(f.draw(),'保存到聊天记录').props;
  buttonOf(f.draw(),'仅看重点 2 条').props.onClick();
  assert.match(textOf(f.draw()), /高风险批次提交前请切回「全部消息」逐条核对/);
  assert.ok(check().disabled && save().disabled);
  buttonOf(f.draw(),'全部 9 条').props.onClick();
  assert.ok(save().disabled);
  save().onClick();
  assert.match(textOf(f.draw()), /勾选确认后再保存/);
  check().onChange({target:{checked:true}});
  buttonOf(f.draw(),'仅看重点 2 条').props.onClick();
  assert.ok(save().disabled);
  save().onClick();
  assert.ok(!f.calls.some(c => c.path.endsWith('/confirm')));
  assert.equal(reviewRows(f.draw()).length,9);
  reviewBubbles(f.draw())[2].props.onChange('报价 125 元');
  assert.equal(check().checked,false);
  assert.ok(save().disabled);
  check().onChange({target:{checked:true}});
  save().onClick();
  await settle();
  const body = f.calls.find(c => c.path.endsWith('/confirm')).json;
  assert.deepEqual([body.highRiskConfirmed,body.riskVersion,body.confirmationSchema,body.messages.length], [true,7,2,9]);
});

test('P0.5-D 军师页单张长图展开分栏后可收起，筛选修改后保留超过两百条完整消息', async t => {
  const messages = Array.from({length:241}, (_, i) => message(i, {content:i === 221 ? '有 2 个问题' : '收到'}));
  const f = shots(path => Response.json(path.endsWith('/confirm') ? {insertedCount:241}
    : {pendingBatchId:'long',confirmationSchema:2,messages}), {}, materialOn);
  t.after(f.dispose);
  buttonOf(await f.upload([image('long.png')]), '展开核对').props.onClick();
  buttonOf(f.draw(),'分栏对照原图').props.onClick();
  assert.equal(f.draw().props.variant,'shot-review-split');
  reviewPanel(f.draw()).props.onClose();
  buttonOf(f.draw(),'仅看重点 1 条').props.onClick();
  reviewBubbles(f.draw())[0].props.onChange('有 3 个问题');
  buttonOf(f.draw(),'保存到聊天记录').props.onClick();
  await settle();
  const sent = f.calls.find(c => c.path.endsWith('/confirm')).json.messages;
  assert.deepEqual(sent.map(row => row.sourceIndex),messages.map(row => row.index));
  assert.equal(sent[221].content,'有 3 个问题');
});

test('P0.5-D 无重点不显示定位按钮，未知方向仍须选择，非法图号不切换原图', async t => {
  const f = await reviewBatch(t, {messages:[message(0,{direction:'unknown',content:'你好',imageIndex:9})]});
  buttonOf(f.draw(),'分栏对照原图').props.onClick();
  buttonOf(f.draw(),'定位下一处（1/1）').props.onClick();
  assert.equal(reviewPanel(f.draw()).props.index,0);
  buttonOf(f.draw(),'保存到聊天记录').props.onClick();
  assert.match(textOf(f.draw()), /没选是谁说的/);
  buttonOf(f.draw(),'← 客户说的').props.onClick();
  assert.match(textOf(f.draw()), /未发现方向、时间或数字重点项/);
  assert.doesNotMatch(textOf(f.draw()), /定位下一处|仅看重点/);
});

test('P0.5-D 上传区随会话、文字、标签和附件变化，撤权立即恢复关态，只读无输入区', async t => {
  const f = pc(['VisualConversation','v2Session','v2Request'],
    () => Response.json({code:'MOBILE_SALES_REVOKED'}, {status:403}), materialOn);
  t.after(f.dispose);
  const props = { id:customer, card:{}, editable:true, feed:'chat' };
  const draw = more => f.draw('VisualConversation', {...props,...more});
  const memo = () => findAll(draw(), n => n.tag === 'textarea')[0].props;
  const label = more => textOf(findAll(draw(more), n => n.props?.className === 'primary v-submit')[0]);
  const attach = () => findAll(draw(), n => n.tag === 'input' && n.props.type === 'file')[0].props
    .onChange({target:{files:[image('a.png')]}});
  assert.equal(memo().placeholder,'记下跟进内容，或粘贴截图、拖入录音…');
  attach();
  assert.equal(label(),'记录跟进');
  memo().onChange({target:{value:'文字'}});
  assert.equal(label(),'记录跟进');
  await f.api.v2Session();
  assert.equal(memo().placeholder,'粘贴聊天截图、拖入录音或 MD 转写，也可顺手记一条内部速记…');
  assert.equal(label(),'上传并记录');
  memo().onChange({target:{value:'   '}});
  assert.equal(label(),'上传存档');
  assert.equal(label({hasNoteTags:true}),'上传并记录');
  findAll(draw(), n => n.tag?.name === 'VisualAttachment')[0].props.remove();
  assert.equal(label({hasNoteTags:true}),'记录跟进');
  memo().onChange({target:{value:'文字'}});
  assert.equal(label(),'记录跟进');
  attach();
  assert.equal(label(),'上传并记录');
  await assert.rejects(f.api.v2Request('/customers'), {code:'MOBILE_SALES_REVOKED'});
  assert.equal(label(),'记录跟进');
  assert.equal(findAll(draw({editable:false}), n => n.tag === 'textarea' || n.props?.className === 'primary v-submit').length,0);
});

test('P0.5-D 附件上传中与混合保存中文案在速记先清空后仍正确，关闭时保持原样', async t => {
  for (const [enabled, text, expected] of [[true,'','上传中…'],[true,'已跟进','保存中…'],[false,'','保存中…']]) {
    const f = pc(['VisualConversation','v2Session'], undefined, () => ({materialReviewUi:enabled}));
    t.after(f.dispose);
    await f.api.v2Session();
    const draftStore = {current:new Map([[customer,{text,files:[{key:'a',name:'a.png',status:'draft',image:true,file:image('a.png')}]}]])};
    const draw = () => f.draw('VisualConversation', {id:customer, card:{}, editable:true, feed:'chat', draftStore,
      onSubmitNote:async () => true, setFeed:() => {}});
    const submit = () => findAll(draw(),n => n.props?.className === 'primary v-submit')[0];
    const gate = Promise.withResolvers();
    findAll(draw(),n => n.tag?.name === 'ScreenshotImport')[0].props.triggerUploadRef.current = () => gate.promise;
    submit().props.onClick();
    await settle();
    assert.equal(textOf(submit()),expected);
    assert.equal(submit().props.disabled,true);
    gate.resolve(true);
    await settle();
    assert.equal(textOf(submit()),'记录跟进');
  }
});

test('截图全部复用时不再核对，历史批次交给军师，跨客户和工作号风险醒目提示', async t => {
  const f = shots(path => Response.json(path.includes('?async=1') ? { status: 'all_reused', coachReuseEligible: true, coachContextBatchIds: ['b1', 'b1'],
    items: [{ originalIndex: 0, dedupeState: 'confirmed_duplicate', crossCustomerWarning: true, sameBinding: false }] } : { items: [] }));
  t.after(f.dispose);
  const file = image('1.png');
  const view = await f.upload([file]);
  assert.deepEqual(f.seen.reused, ['b1']);
  assert.match(textOf(view), /已复用历史已核对截图（无需重复识别）.*疑似其他客户聊天截图，请核对客户对象.*切换到该工作号/);
  const form = f.calls.find(call => call.path.includes('?async=1')).body;
  assert.deepEqual(JSON.parse(form.get('rawHashes')), [createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex')]);
});

test('低风险批次可一键确认，高风险批次必须展开勾选并提交风险版本和完整消息', async t => {
  const low = shots(path => Response.json(path.endsWith('/confirm') ? { insertedCount: 1, batchId: 'low' }
    : { pendingBatchId: 'low', confirmationSchema: 2, highRisk: false, messages: [message(0)] }));
  t.after(low.dispose);
  buttonOf(await low.upload([image('a.png')]), '确认入档').props.onClick();
  await settle();
  const sent = low.calls.find(call => call.path.endsWith('/confirm')).json;
  assert.equal(sent.messages.length, 1);
  assert.equal(sent.highRiskConfirmed, undefined);
  assert.equal(low.seen.saved.length, 1);

  const high = shots(path => Response.json(path.endsWith('/confirm') ? { insertedCount: 2, batchId: 'high' }
    : { pendingBatchId: 'high', confirmationSchema: 2, highRisk: true, riskVersion: 3, riskReasons: ['聊天对象与当前客户不一致'], messages: [message(0), message(1)] }));
  t.after(high.dispose);
  const view = await high.upload([image('b.png')]);
  assert.equal(buttonOf(view, '确认入档'), undefined);
  assert.match(textOf(view), /聊天对象与当前客户不一致/);
  assert.equal(buttonOf(view, '保存到聊天记录').props.disabled, true);
  findAll(view, n => n.tag === 'input' && n.props.type === 'checkbox').at(-1).props.onChange({ target: { checked: true } });
  buttonOf(high.draw(), '保存到聊天记录').props.onClick();
  await settle();
  const body = high.calls.find(call => call.path.endsWith('/confirm')).json;
  assert.deepEqual([body.highRiskConfirmed, body.riskVersion, body.confirmationSchema, body.messages.length], [true, 3, 2, 2]);
});

test('确认时才判为高风险会自动展开并换用新风险版本，证据撤回则清理本批', async t => {
  let mode = 'risk';
  const f = shots(path => {
    if (path.endsWith('/confirm')) return Response.json({ code: mode === 'risk' ? 'HIGH_RISK_REVIEW_REQUIRED' : 'EVIDENCE_REVOKED' }, { status: 409 });
    if (path.endsWith('/pending')) return Response.json({ items: [{ pendingBatchId: 'p', status: 'pending_confirmation', riskVersion: 8, messages: [message(0)] }] });
    if (path.endsWith('/screenshot-jobs')) return Response.json({ items: [] });
    return Response.json({ pendingBatchId: 'p', confirmationSchema: 2, messages: [message(0)] });
  });
  t.after(f.dispose);
  buttonOf(await f.upload([image('c.png')]), '确认入档').props.onClick();
  await settle();
  const opened = f.draw();
  assert.match(textOf(opened), /核对识别结果/);
  findAll(opened, n => n.tag === 'input' && n.props.type === 'checkbox').at(-1).props.onChange({ target: { checked: true } });
  mode = 'revoked';
  buttonOf(f.draw(), '保存到聊天记录').props.onClick();
  await settle();
  assert.equal(f.calls.filter(call => call.path.endsWith('/confirm'))[1].json.riskVersion, 8);
  assert.deepEqual(f.seen.revoked, ['p']);
  assert.match(textOf(f.draw()), /证据已撤回/);
  assert.equal(buttonOf(f.draw(), '保存到聊天记录'), undefined);
});

test('返工 2-3：截图异步识别失败或完成后不再同时显示绿色「已提交识别」', async t => {
  // 场景 A：提交识别 → 识别中 → 识别失败，只显示红色失败提示，不再残留「已提交识别」
  let jobs = [];
  let pendingItems = [];
  const triggerUploadRef = {};
  const f = pc(['ScreenshotImport', 'shotJobs'], path => {
    if (path.includes('?async=1')) return Response.json({ status: 'recognizing', pendingBatchId: 'b-fail' });
    if (path.endsWith('/screenshot-jobs')) return Response.json({ items: jobs });
    if (path.endsWith('/pending')) return Response.json({ items: pendingItems });
    if (path.endsWith('/discard')) return Response.json({ ok: true });
    return Response.json({});
  });
  t.after(f.dispose);
  const props = { lead: { id: customer, name: '张校长' }, compact: true, hideTrigger: true, triggerUploadRef };
  const draw = () => f.draw('ScreenshotImport', props);
  draw();
  jobs = [{ pendingBatchId: 'b-fail', customerId: customer, status: 'recognizing', phase: 'running', sameBinding: true }];
  await triggerUploadRef.current([image('a.png')]);
  await settle();
  const runningText = textOf(draw());
  assert.match(runningText, /截图识别中/);
  assert.doesNotMatch(runningText, /已提交识别/, '识别中已有状态条时不重复显示绿色已提交提示');

  jobs = [];
  pendingItems = [{ pendingBatchId: 'b-fail', status: 'failed', code: 'EMPTY_EXTRACTION' }];
  await f.api.shotJobs.kick();
  draw();
  await settle();
  const failedTree = draw();
  const failedText = textOf(failedTree);
  assert.match(failedText, /截图识别没有成功：没有识别到聊天消息/);
  assert.doesNotMatch(failedText, /已提交识别/, '识别失败后绝不能再显示「已提交识别」');

  // 点「知道了」后完整清空，不留空反馈条
  buttonOf(failedTree, '知道了').props.onClick();
  await settle();
  const clearedTree = draw();
  assert.doesNotMatch(textOf(clearedTree), /截图识别没有成功|已提交识别/);
  assert.equal(findAll(clearedTree, n => n.props?.className === 'sales-feedback').length, 0);

  // 场景 B：刚提交就在首次轮询前迅速失败，也能及时展示失败并清掉「已提交识别」
  const triggerFast = {};
  const fast = pc(['ScreenshotImport'], path => {
    if (path.includes('?async=1')) return Response.json({ status: 'recognizing', pendingBatchId: 'b-fast' });
    if (path.endsWith('/screenshot-jobs')) return Response.json({ items: [] });
    if (path.endsWith('/pending')) return Response.json({ items: [{ pendingBatchId: 'b-fast', status: 'failed', code: 'VLM_UPSTREAM_ERROR' }] });
    return Response.json({});
  });
  t.after(fast.dispose);
  const drawFast = () => fast.draw('ScreenshotImport', { lead: { id: customer, name: '张校长' }, compact: true, hideTrigger: true, triggerUploadRef: triggerFast });
  drawFast();
  await triggerFast.current([image('fast.png')]);
  await settle();
  const fastText = textOf(drawFast());
  assert.match(fastText, /截图识别没有成功：截图识别服务暂不可用/);
  assert.doesNotMatch(fastText, /已提交识别/);

  // 场景 C：异步识别完成后进入待核对，不再显示「已提交识别」
  let okJobs = [];
  const triggerOk = {};
  const ok = pc(['ScreenshotImport', 'shotJobs'], path => {
    if (path.includes('?async=1')) return Response.json({ status: 'recognizing', pendingBatchId: 'b-ok' });
    if (path.endsWith('/screenshot-jobs')) return Response.json({ items: okJobs });
    if (path.endsWith('/pending')) return Response.json({ items: [{ pendingBatchId: 'b-ok', status: 'pending_confirmation', messages: [message(0)] }] });
    return Response.json({});
  });
  t.after(ok.dispose);
  const drawOk = () => ok.draw('ScreenshotImport', { lead: { id: customer, name: '张校长' }, compact: true, hideTrigger: true, triggerUploadRef: triggerOk });
  drawOk();
  okJobs = [{ pendingBatchId: 'b-ok', customerId: customer, status: 'recognizing', phase: 'running', sameBinding: true }];
  await triggerOk.current([image('ok.png')]);
  await settle();
  drawOk();
  okJobs = [{ pendingBatchId: 'b-ok', customerId: customer, status: 'pending_confirmation', sameBinding: true }];
  await ok.api.shotJobs.kick();
  drawOk();
  await settle();
  const readyText = textOf(drawOk());
  assert.match(readyText, /确认入档/);
  assert.doesNotMatch(readyText, /已提交识别/, '识别完成后不再显示「已提交识别」');
});

const recognizing = (pendingBatchId, customerId = customer) => ({ pendingBatchId, customerId, status: 'recognizing', sameBinding: true });
const committed = (pendingBatchId, customerId = customer) => ({ pendingBatchId, customerId, status: 'committed',
  filing: 'automatic-double-read', insertedCount: 2, dedupedCount: 1, customerVersion: 3 });

test('上传回执 · 首次轮询前结束，只有同户同批明确成功才刷新一次，其他结果清除提交提示', async t => {
  let jobs = [], feedback = true, id, terminal;
  const saved = [], revoked = [], queries = [];
  const f = pc(['ScreenshotImport', 'shotJobs'], path => {
    if (path.endsWith('?async=1')) return Response.json(recognizing(id));
    if (path === '/screenshot-jobs') return Response.json({ items: jobs, ...(feedback && { uploadFeedback: true }) });
    queries.push(path);
    return Response.json({ items: [], terminal });
  });
  t.after(f.dispose);
  const triggerUploadRef = {};
  const draw = () => f.draw('ScreenshotImport', { lead: { id: customer }, compact: true, triggerUploadRef,
    onSaved: receipt => saved.push(receipt), onEvidenceRevoked: value => revoked.push(value) });
  draw();
  for (const status of ['off', 'none', 'expired', 'discarded', 'missing', 'wrong-id', 'wrong-customer', 'revoked', 'committed']) {
    id = 'b-' + status;
    feedback = status !== 'off';
    terminal = status === 'none' ? undefined : status === 'wrong-id' ? committed('other') :
      status === 'wrong-customer' ? committed(id, 'other') : status === 'off' ? committed(id) : { ...committed(id), status };
    await triggerUploadRef.current([image(id + '.png')]);
    await settle();
    const text = textOf(draw());
    assert.equal(queries.at(-1), '/customers/' + customer + '/screenshots/pending' + (feedback ? '?batchId=' + id : ''));
    assert.doesNotMatch(text, /已提交识别/);
    if (status !== 'committed') {
      assert.equal(saved.length, 0);
      assert.doesNotMatch(text, /自动入档/);
    } else assert.match(text, /截图已自动入档/);
  }
  assert.deepEqual(revoked, ['b-revoked']);
  jobs = [recognizing(id)];
  await f.api.shotJobs.kick();
  jobs = [];
  await f.api.shotJobs.kick();
  await settle();
  assert.deepEqual(plain(saved), [committed(id)]);
  assert.equal(queries.length, 9);
});

test('上传回执 · 轮询按批次跟踪，待确认和其他绑定不查终态，失败项不能被成功覆盖', async t => {
  let jobs = [recognizing('one'), recognizing('two'), recognizing('ready'), { ...recognizing('foreign'), sameBinding: false }];
  const saved = [], queries = [];
  const f = pc(['ScreenshotImport','shotJobs'], path => {
    if (path === '/screenshot-jobs') return Response.json({ items: jobs, uploadFeedback: true });
    const id = new URL(path, 'https://offline.example').searchParams.get('batchId');
    queries.push(id);
    const items = id === 'two' ? [{ pendingBatchId: id, status: 'failed', code: 'EMPTY_EXTRACTION' }] : [];
    return Response.json({ items, terminal: committed(id) });
  });
  t.after(f.dispose);
  const draw = () => f.draw('ScreenshotImport', { lead: { id: customer }, compact: true, hideTrigger: true, onSaved: r => saved.push(r) });
  draw();
  await f.api.shotJobs.kick(true);
  draw();
  jobs = [{ ...recognizing('ready'), status: 'pending_confirmation' }];
  await f.api.shotJobs.kick();
  await settle();
  assert.deepEqual(queries.sort(), ['one','two']);
  assert.deepEqual(plain(saved), [committed('one')]);
  assert.match(textOf(draw()), /截图识别没有成功/);
});

test('上传回执 · 终态持续 500 时每 3 秒重试，最多追加三次，不误报成功，换号重置次数', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = async ms => {
    t.mock.timers.tick(ms);
    await new Promise(resolve => setImmediate(resolve));
  };
  const saved = [], first = Promise.withResolvers();
  let attempts = 0, jobs = [recognizing('retry')];
  const failure = () => Response.json({ error: '暂不可用' }, { status: 500 });
  const f = pc(['ScreenshotImport', 'shotJobs'], path => {
    if (path === '/screenshot-jobs') return Response.json({ items: jobs, uploadFeedback: true });
    if (path.endsWith('/pending?batchId=retry')) return ++attempts === 1 ? first.promise : failure();
    return Response.json({ items: [] });
  });
  t.after(f.dispose);
  const tray = f.api.shotJobs;
  f.draw('ScreenshotImport', { lead: { id: customer }, compact: true, onSaved: r => saved.push(r) });
  await tray.kick(true);
  jobs = [];
  await tray.kick();
  // 先让列表刷新结束并排好慢轮询，再回送第一次失败。
  first.resolve(failure());
  await tick(0);
  assert.equal(attempts, 1);
  for (let retry = 1; retry <= 3; retry++) {
    await tick(2999);
    assert.equal(attempts, retry);
    await tick(1);
    assert.equal(attempts, retry + 1);
  }
  await tick(30000);
  await tray.kick();
  await tick(0);
  assert.equal(attempts, 4);
  assert.deepEqual(saved, []);
  jobs = [recognizing('retry')];
  f.events.dispatchEvent(new Event('sales-account-changed'));
  await tick(0);
  jobs = [];
  await tick(3000);
  await tick(3000);
  assert.equal(attempts, 6);
  // 在重试额度尚未耗尽时再换号，同名批次应有完整的新额度。
  jobs = [recognizing('retry')];
  f.events.dispatchEvent(new Event('sales-account-changed'));
  await tick(0);
  jobs = [];
  for (let i = 0; i < 5; i++) await tick(3000);
  assert.equal(attempts, 10);
  assert.deepEqual(saved, []);
});

test('上传回执 · 切换工作号筛选保留识别任务和在途核查，自动入档只重读当前筛选', async t => {
  const gate = Promise.withResolvers(), updated = [], lists = [];
  let jobs = [recognizing('batch', 'A')], signal;
  const f = pc(['CrmTodoBoard', 'shotJobs'], (path, json, calls, init) => {
    if (path === '/screenshot-jobs') return Response.json({ items: jobs, uploadFeedback: true });
    if (path === '/customers/A/screenshots/pending?batchId=batch') {
      signal = init.signal;
      return gate.promise;
    }
    if (path.startsWith('/customers?')) lists.push(new URL(path, 'https://offline.example').searchParams.get('wecomAccount'));
    return Response.json({ items: [], planCounts: { all: 0 } });
  });
  t.after(f.dispose);
  const tray = f.api.shotJobs;
  t.after(tray.subscribe(() => {}));
  f.events.addEventListener('sales-customer-updated', event => updated.push(event.detail.id));
  const draw = wecomAccount => f.draw('CrmTodoBoard', { revision: 1, wecomAccount, tools: { personId: 'owner' } });
  draw('work1');
  await tray.kick(true);
  draw('work2');
  assert.deepEqual(plain(tray.items()), jobs);
  jobs = [];
  await tray.kick();
  await settle();
  draw('work3');
  await settle();
  assert.equal(signal.aborted, false);
  gate.resolve(Response.json({ items: [], terminal: committed('batch', 'A') }));
  await settle();
  assert.deepEqual(updated, ['A']);
  assert.deepEqual(lists, ['work1', 'work2', 'work3', 'work3']);
});

test('上传回执 · 迟到响应不能覆盖新客户，换号、撤权和退出后不再刷新', async t => {
  for (const action of ['switch', 'account', 'replace', 'logout', 'denied']) {
    const gate = Promise.withResolvers(), saved = [], background = [];
    let jobs = [recognizing('late')], signal;
    // 模拟宿主直接换票，通知订阅者时 token 始终有效。
    const replace = `replaceSession() {
      v2Token = { ...v2Token, token: 'new-ticket' };
      v2SessionGeneration++;
      for (const notify of v2SessionListeners) notify();
    }`;
    const f = pc(['ScreenshotImport','shotJobs','v2ResetSession','v2Session', replace], (path, json, calls, init) => {
      if (path === '/screenshot-jobs') return Response.json({ items: jobs, uploadFeedback: true });
      signal = init.signal;
      return gate.promise;
    });
    t.after(f.dispose);
    t.after(f.api.shotJobs.onBackground('owner', receipt => background.push(receipt)));
    const draw = id => f.draw('ScreenshotImport', { lead: { id }, compact: true, onSaved: r => saved.push(r) });
    draw(customer);
    await f.api.shotJobs.kick(true);
    draw(customer);
    jobs = [];
    await f.api.shotJobs.kick();
    await settle();
    assert.ok(signal);
    jobs = [recognizing('fresh', 'new')];
    if (action === 'switch') draw('new');
    if (action === 'account') f.events.dispatchEvent(new Event('sales-account-changed'));
    if (action === 'replace') f.api.replaceSession();
    if (action === 'logout') f.api.v2ResetSession();
    if (['account','replace','logout'].includes(action)) assert.ok(signal.aborted, action);
    gate.resolve(action === 'denied' ? Response.json({ code: 'MOBILE_SALES_REVOKED' }, { status: 403 }) :
      Response.json({ items: [], terminal: committed('late') }));
    await settle();
    if (action === 'logout') {
      assert.equal(f.calls.filter(c => c.path === '/screenshot-jobs').length, 2);
      await f.api.v2Session();
      await settle();
    }
    if (['account','replace','logout'].includes(action)) assert.deepEqual(plain(f.api.shotJobs.items()), jobs, action);
    assert.deepEqual(saved, []);
    assert.deepEqual(plain(background), action === 'switch' ? [committed('late')] : []);
    assert.doesNotMatch(textOf(draw(action === 'switch' ? 'new' : customer)), /入档/);
  }
});

test('上传回执 · 未上传分组的默认首户和草稿保留，后台只重读列表计数并通知待核对卡', async t => {
  let ids = ['B', 'A', 'C'], jobs = [recognizing('batch', 'A')];
  const selected = [], updated = [], paths = [];
  const f = pc(['CrmTodoBoard', 'shotJobs'], path => {
    if (path === '/screenshot-jobs') return Response.json({ items: jobs, uploadFeedback: true });
    if (path === '/customers/A/screenshots/pending?batchId=batch') return Response.json({ items: [], terminal: committed('batch','A') });
    if (path.startsWith('/customers?')) {
      paths.push(path);
      return Response.json({ items: ids.map(id => ({ id })), planCounts: { all: 3 },
        uploadCounts: { all: 3, unuploaded: ids.length, uploaded: 3 - ids.length } });
    }
    return Response.json({ items: [] });
  });
  t.after(f.dispose);
  f.events.addEventListener('sales-customer-updated', event => updated.push(event.detail.id));
  const drafts = { notes: new Map(), shots: new Map(), media: new Map([['B', { text: '尚未提交' }]]) };
  const draw = () => {
    const tree = f.draw('CrmTodoBoard', { revision: 1, tools: { personId: 'owner' }, drafts, onSelectCustomer: id => selected.push(id) });
    const props = name => findAll(tree, node => node.tag?.name === name)[0]?.props;
    return { list: props('VisualList'), panel: props('CrmStatusPanel') };
  };
  draw();
  await settle();
  draw().list.onChange({ uploadState: 'unuploaded' });
  await settle();
  const before = draw();
  assert.equal(before.panel.id, 'B');
  before.panel.onLabel({ id: 'B', name: '乙' });
  await f.api.shotJobs.kick(true);
  jobs = [];
  ids = ['C'];
  await f.api.shotJobs.kick();
  await settle();
  const after = draw();
  assert.equal(paths.length, 3);
  assert.match(paths.at(-1), /uploadState=unuploaded/);
  assert.equal(after.list.page.uploadCounts.uploaded, 2);
  assert.deepEqual(updated, ['A']);
  assert.deepEqual(selected, []);
  assert.equal(after.list.selected, 'B');
  assert.equal(after.list.currentLabel.id, 'B');
  assert.equal(after.panel.id, 'B');
  assert.equal(after.panel.draftStore.current.get('B').text, '尚未提交');
  assert.ok(after.list.drafts.has('B'));
  after.panel.onChanged();
  await settle();
  assert.equal(draw().panel.id, 'B');
  draw().panel.onGone('B');
  assert.equal(draw().panel.id, 'C');
  draw().list.onOpen('A');
  assert.equal(draw().panel.id, 'A');
});

test('上传回执 · 当前客户沿媒体保存入口刷新详情、画像、证据流、计划、列表和待核对卡', async t => {
  const updates = [], base = '/customers/' + customer;
  let changed = 0;
  const f = pc(['CrmStatusPanel'], path => {
    if (path === base) return Response.json({ version: 3, canEdit: true,
      customer: { id: customer, name: '客户', stage: 'contacting', tags: [] } });
    if (path === base + '/followups') return Response.json({ items: [], canEdit: true, mediaRevision: 1 });
    return Response.json({});
  });
  t.after(f.dispose);
  f.events.addEventListener('sales-customer-updated', event => updates.push(event.detail.id));
  const draw = () => f.draw('CrmStatusPanel', { id: customer, canEdit: true, onChanged: () => changed++ });
  const chat = tree => findAll(tree, n => n.tag?.name === 'VisualConversation')[0].props;
  draw();
  await settle();
  draw();
  await settle();
  const before = chat(draw());
  f.calls.length = 0;
  before.onSaved('shot', committed('current'));
  const after = draw();
  await settle();
  assert.equal(chat(after).evidenceRevision, before.evidenceRevision + 1);
  assert.match(textOf(after), /自动入档/);
  for (const suffix of ['', '/profile', '/followups']) assert.ok(f.calls.some(call => call.path === base + suffix), suffix);
  assert.equal(changed, 1);
  assert.deepEqual(updates, [customer]);
});

test('通话缺转写提醒只在影响回答时显示', () => {
  const f = pc(['CoachAssistantBubble'], () => assert.fail('不应请求'));
  const base = { id: 'a1', role: 'assistant', status: 'done', text: '建议约周四沟通', refs: [], knowledge: [], drafts: [] };
  assert.doesNotMatch(textOf(f.draw('CoachAssistantBubble', { message: { ...base, missingCalls: 0 } })), /缺少完整转写/);
  assert.match(textOf(f.draw('CoachAssistantBubble', { message: { ...base, missingCalls: 2 } })), /有 2 次通话缺少完整转写/);
});

test('对话式军师：推荐问题、多草稿切换/转计划、直接粘贴图片与 coachSeed 跳转', async t => {
  const pastedFiles = [];
  const planCreated = [];
  let consumedSeed = 0;
  const f = pc(['CoachChatPanel', 'CoachSuggestions', 'CoachAssistantBubble', 'CoachDraftCard'], (path, json) => {
    if (path.startsWith('/coach/suggestions')) {
      return Response.json({
        items: [
          { id: 'sug-1', label: '怎么约电话？', question: '结合最近聊天，给一个自然的约电话开场白' },
          { id: 'sug-2', label: '嫌贵怎么回？', question: '客户嫌贵时怎么回应' },
        ],
      });
    }
    return new Response(sse([
      ['meta', { customerId: customer, conversationId: 'conv-s', requestId: json.requestId, generation: json.generation, knowledge: [{ ref: 'K1', title: '邀约话术', url: 'https://docs.feishu.cn/wiki/k1' }], knowledgeStatus: 'matched' }],
      ['answer', {
        messageId: 'm1',
        text: '先认同顾虑再约电话。',
        refs: ['K1'],
        priceVerification: { priceUnverified: false, citations: [] },
        drafts: [
          { id: 'd1', text: '第一版草稿：方便明天沟通 10 分钟吗？', refs: ['K1'] },
          { id: 'd2', text: '第二版草稿：我先把案例发您，后天电话聊。', refs: ['K1'] },
        ],
      }],
      ['done', {}],
    ]));
  });
  t.after(f.dispose);
  const props = {
    customerId: customer,
    card: { id: customer, name: '张校长' },
    plan: { data: { mediaRevision: 1, serverNow: '2026-12-22T02:00:00Z', items: [] } },
    canShot: true,
    onPasteImages: files => pastedFiles.push(...files),
    onCreatePlan: (text, done) => { planCreated.push(text); done({ id: 'p1', title: text, state: 'open', day: '2026-12-23' }); },
  };
  const draw = (extra = {}) => f.draw('CoachChatPanel', { ...props, ...extra });
  draw();
  await settle();
  const initialTree = draw();
  const sugNode = findAll(initialTree, n => n.tag === f.api.CoachSuggestions)[0];
  assert.equal(sugNode.props.compact, false, '开始对话前推荐问题完整展示');
  assert.equal(sugNode.props.items.length, 2);

  // 直接粘贴图片进入 ScreenshotImport 流程
  let prevented = false;
  const pasteFile = image('paste.png');
  findAll(initialTree, n => n.tag === 'textarea')[0].props.onPaste({
    defaultPrevented: false,
    preventDefault() { prevented = true; },
    clipboardData: { files: [pasteFile], items: [] },
  });
  assert.equal(prevented, true);
  assert.equal(pastedFiles.length, 1);

  // 点击推荐问题：携带 suggestionId 发送
  sugNode.props.onPick(sugNode.props.items[0]);
  await settle();
  const afterSug = draw();
  const sugAfter = findAll(afterSug, n => n.tag === f.api.CoachSuggestions)[0];
  assert.equal(sugAfter.props.compact, true, '开始对话后推荐问题收起为紧凑条');
  const firstChat = f.calls.find(c => c.path === '/coach/chat').json;
  assert.equal(firstChat.suggestionId, 'sug-1');
  assert.equal(firstChat.question, '结合最近聊天，给一个自然的约电话开场白');

  // 草稿卡片：说法页签切换多条草稿 + 转为计划
  const draftH = pc(['CoachDraftCard'], () => assert.fail('不应请求'));
  t.after(draftH.dispose);
  const bubble = findAll(afterSug, n => n.tag === f.api.CoachAssistantBubble)[0];
  const draftProps = {
    drafts: bubble.props.message.drafts,
    knowledge: bubble.props.message.knowledge,
    stale: false,
    canCreatePlan: true,
    onCreatePlan: props.onCreatePlan,
    planData: props.plan.data,
  };
  const d1Tree = draftH.draw('CoachDraftCard', draftProps);
  assert.match(textOf(d1Tree), /说法 1.*说法 2.*第一版草稿/);
  buttonOf(d1Tree, '说法 2').props.onClick();
  const d2Tree = draftH.draw('CoachDraftCard', draftProps);
  assert.match(textOf(d2Tree), /第二版草稿/);
  buttonOf(d2Tree, '转为计划').props.onClick();
  assert.equal(planCreated[0], '第二版草稿：我先把案例发您，后天电话聊。');
  assert.match(textOf(draftH.draw('CoachDraftCard', draftProps)), /已转为内部计划/);

  // coachSeed 从客户档案带问题跳转自动触发
  draw({ seedTrigger: { id: 'seed-99', customerId: customer, question: '帮我了解客户机构规模' }, onSeedUsed: () => { consumedSeed += 1; } });
  await settle();
  assert.equal(consumedSeed, 1);
  assert.equal(f.calls.filter(c => c.path === '/coach/chat').at(-1).json.question, '帮我了解客户机构规模');
});

test('历史对话抽屉与客户选择器：分页、打开恢复会话、404 清理、搜索接口和切客丢弃迟到回包', async t => {
  // 1. 历史对话抽屉：列表分页、打开恢复会话（含 stale 标记）、404 移除条目
  const picked = [];
  const h = pc(['CoachHistoryDrawer'], path => {
    if (path.startsWith('/coach/conversations?')) {
      if (path.includes('cursor=p2')) {
        return Response.json({ items: [{ conversationId: 'conv-gone', title: '已失效对话', customerId: null, customerName: null, updatedAt: '2026-12-21T01:00:00Z' }], nextCursor: null });
      }
      return Response.json({
        items: [{ conversationId: 'conv-old', title: '张校长报价沟通', customerId: customer, customerName: '张校长', updatedAt: '2026-12-22T02:00:00Z' }],
        nextCursor: 'p2',
      });
    }
    if (path === '/coach/conversations/conv-old') {
      return Response.json({
        conversationId: 'conv-old',
        title: '张校长报价沟通',
        customerId: customer,
        customerName: '张校长',
        messages: [
          { messageId: 'm1', role: 'user', text: '怎么报价？', attachments: { pastedChars: 45, screenshotCount: 1 }, at: '2026-12-22T02:00:00Z' },
          { messageId: 'm2', role: 'assistant', text: '先了解规模再报价。', refs: [], knowledge: [], drafts: [{ id: 'd1', text: '方便说下校区数量吗？' }], stale: true, at: '2026-12-22T02:00:04Z' },
        ],
      });
    }
    if (path === '/coach/conversations/conv-gone') {
      return Response.json({ code: 'NOT_FOUND', error: '不存在' }, { status: 404 });
    }
    return Response.json({});
  });
  t.after(h.dispose);
  const drawH = () => h.draw('CoachHistoryDrawer', { open: true, currentId: customer, activeConversationId: '', onPick: data => picked.push(data), onClose() {} });
  drawH();
  await settle();
  const hTree1 = drawH();
  assert.match(textOf(hTree1), /张校长报价沟通.*加载更多/);
  buttonOf(hTree1, '加载更多').props.onClick();
  await settle();
  const hTree2 = drawH();
  assert.match(textOf(hTree2), /已失效对话/);
  // 点 404 对话：提示并从列表移除
  findAll(hTree2, n => n.tag === 'button' && /已失效对话/.test(textOf(n)))[0].props.onClick();
  await settle();
  const hTree3 = drawH();
  assert.match(textOf(hTree3), /不存在或已无权查看/);
  assert.doesNotMatch(textOf(hTree3), /已失效对话/);
  // 点有效历史对话：返回完整消息与 stale: true
  findAll(hTree3, n => n.tag === 'button' && /张校长报价沟通/.test(textOf(n)))[0].props.onClick();
  await settle();
  assert.equal(picked.length, 1);
  assert.equal(picked[0].conversationId, 'conv-old');
  assert.equal(picked[0].messages[1].stale, true);

  // 2. 客户选择器按 /customers?scope=mine&planBucket=all&archived=1&q= 搜索，只列已生成档案的客户
  const chosen = [];
  const p = pc(['CoachCustomerPicker'], path => {
    if (path.includes('q=%E7%8E%8B')) {
      return Response.json({ items: [{ id: 'WECOM-wang00000000000000000000', name: '王校长' }], nextCursor: null });
    }
    return Response.json({ items: [{ id: customer, name: '张校长' }], nextCursor: null });
  });
  t.after(p.dispose);
  const drawP = () => p.draw('CoachCustomerPicker', { open: true, currentId: customer, hasConversation: true, onSelect: item => chosen.push(item), onClear() {}, onClose() {} });
  drawP();
  await settle();
  const pTree1 = drawP();
  assert.match(textOf(pTree1), /更换或移除客户会开始新对话/);
  findAll(pTree1, n => n.tag === 'input')[0].props.onChange({ target: { value: '王' } });
  drawP();
  await settle(220);
  const pTree2 = drawP();
  assert.ok(p.calls.some(c => c.path === '/customers?scope=mine&planBucket=all&archived=1&q=%E7%8E%8B'), '必须按约定接口搜索客户');
  findAll(pTree2, n => n.tag === 'button' && /王校长/.test(textOf(n)))[0].props.onClick();
  assert.equal(chosen[0].id, 'WECOM-wang00000000000000000000');

  // 3. 切换客户/会话后迟到的流式回包必须丢弃，绝不串到新客户
  let releaseOld;
  const oldStream = new Promise(r => { releaseOld = r; });
  const enc = new TextEncoder();
  const late = pc(['CoachChatPanel', 'CoachAssistantBubble'], path => {
    if (path.startsWith('/coach/suggestions')) return Response.json({ items: [] });
    return new Response(new ReadableStream({
      async start(controller) {
        await oldStream;
        controller.enqueue(enc.encode(sse([
          ['meta', { customerId: customer, conversationId: 'conv-a', knowledge: [] }],
          ['answer', { messageId: 'm-a', text: '客户A的机密建议', refs: [], drafts: [] }],
          ['done', {}],
        ])));
        controller.close();
      },
    }), { headers: { 'content-type': 'text/event-stream' } });
  });
  t.after(late.dispose);
  const drawLate = cid => late.draw('CoachChatPanel', { customerId: cid, card: { id: cid, name: cid }, plan: { data: { mediaRevision: 1 } } });
  findAll(drawLate(customer), n => n.tag === 'textarea')[0].props.onChange({ target: { value: '问客户A' } });
  findAll(drawLate(customer), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  // 流尚未回来时立刻切到客户 B
  drawLate('WECOM-bbbbbbbbbbbbbbbbbbbbbbbb');
  releaseOld();
  await settle(40);
  const bTree = drawLate('WECOM-bbbbbbbbbbbbbbbbbbbbbbbb');
  assert.equal(findAll(bTree, n => n.tag === late.api.CoachAssistantBubble).length, 0, '切客后客户A迟到回包绝不能串到客户B');
  assert.doesNotMatch(textOf(bTree), /客户A的机密建议/);
});

test('对话式军师交互细节：停止后重试沿用 requestId、客户标签换客户或移除、历史恢复续聊、智能滚动与引用安全链接', async t => {
  const enc = new TextEncoder();
  const chipActions = [];
  let stoppable = true;
  let markStarted;
  const started = new Promise(r => { markStarted = r; });
  const f = pc(['CoachChatPanel', 'CoachCustomerChip', 'CoachAssistantBubble', 'CoachCitations'], (path, json, _calls, init) => {
    if (path.startsWith('/coach/suggestions')) return Response.json({ items: [] });
    if (stoppable) {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode(sse([
            ['status', { stage: 'understanding' }],
            ['meta', { customerId: customer, conversationId: 'conv-stop', requestId: json.requestId, generation: json.generation, knowledge: [] }],
            ['delta', { text: '正在输出前半段…' }],
          ])));
          markStarted();
          init?.signal?.addEventListener('abort', () => { try { controller.error(new DOMException('Aborted', 'AbortError')); } catch {} }, { once: true });
        },
      }), { headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response(sse([
      ['meta', { customerId: customer, conversationId: json.conversationId || 'conv-stop', requestId: json.requestId, generation: json.generation, knowledge: [
        { ref: 'K1', title: '安全文档', url: 'https://docs.feishu.cn/wiki/safe' },
        { ref: 'K2', title: '危险协议', url: 'javascript:alert(1)' },
      ], knowledgeStatus: 'matched' }],
      ['answer', { messageId: 'm-ok', text: '完整恢复回答', refs: ['K1', 'K2'], drafts: [] }],
      ['done', {}],
    ]), { headers: { 'content-type': 'text/event-stream' } });
  });
  t.after(f.dispose);
  let hydratedConv = null;
  const baseProps = () => ({
    customerId: customer,
    card: { id: customer, name: '张校长 · 蓝天教育', grade: { grade: 'A' } },
    plan: { data: { mediaRevision: 1, profile: { city: '深圳', need: 'AI 招生', worry: '老师学不会' }, interactionDays: [{ customer: { id: 'q1', excerpt: '下周想看演示' } }] } },
    onOpenPicker: () => chipActions.push('swap'),
    onRemoveCustomer: () => chipActions.push('remove'),
    hydratedConv,
  });
  const draw = () => f.draw('CoachChatPanel', baseProps());

  // 1. 输入框里的客户标签可换客户、可移除；画像在页面右侧单独展示
  const chip = f.api.CoachCustomerChip(findAll(draw(), n => n.tag === f.api.CoachCustomerChip)[0].props);
  assert.match(textOf(chip), /张校长/);
  for (const node of findAll(chip, n => n.tag === 'button')) node.props.onClick();
  assert.deepEqual(chipActions, ['swap', 'remove']);

  // 2. 回答流式生成中点击「停止」→ 显示已停止，点击「重试」沿用原 requestId
  const scrollBox = { scrollHeight: 800, clientHeight: 400, scrollTop: 400 };
  const preSend = draw();
  const logEl = findAll(preSend, n => n.props?.role === 'log')[0];
  logEl.props.ref.current = scrollBox;
  findAll(preSend, n => n.tag === 'textarea')[0].props.onChange({ target: { value: '怎么推进试听？' } });
  findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await started;
  const streamingTree = draw();
  const stopBtn = findAll(streamingTree, n => n.tag === 'button' && textOf(n) === '停止')[0];
  assert.ok(stopBtn, '流式生成时应显示停止按钮');
  stopBtn.props.onClick();
  await settle();
  const stoppedBubble = findAll(draw(), n => n.tag === f.api.CoachAssistantBubble)[0];
  assert.equal(stoppedBubble.props.message.status, 'error');
  assert.equal(stoppedBubble.props.message.error.code, 'PAGE_LEFT');

  // 模拟用户向上翻看历史消息（离开底部 > 48px），后续消息到达时不得抢滚动
  const logAfterStop = findAll(draw(), n => n.props?.role === 'log')[0];
  scrollBox.scrollTop = 100;
  logAfterStop.props.onScroll({ currentTarget: scrollBox });
  assert.match(textOf(draw()), /回到底部/);

  stoppable = false;
  stoppedBubble.props.onRetry(stoppedBubble.props.message);
  await settle();
  const retriedCalls = f.calls.filter(c => c.path === '/coach/chat').map(c => c.json);
  assert.equal(retriedCalls.length, 2);
  assert.equal(retriedCalls[1].requestId, retriedCalls[0].requestId, '停止后重试必须沿用原 requestId');

  // 3. 验证引用来源安全链接：https 渲染为新窗口链接，javascript: 绝不渲染为 <a>
  const doneBubble = findAll(draw(), n => n.tag === f.api.CoachAssistantBubble)[0];
  const citeRender = pc(['CoachCitations'], () => assert.fail('不应请求'));
  const citeTree = citeRender.draw('CoachCitations', { knowledge: doneBubble.props.message.knowledge, refs: doneBubble.props.message.refs });
  const links = findAll(citeTree, n => n.tag === 'a');
  assert.equal(links.length, 1);
  assert.equal(links[0].props.href, 'https://docs.feishu.cn/wiki/safe');
  assert.equal(links[0].props.target, '_blank');
  assert.match(textOf(citeTree), /危险协议/, '非安全链接降级为纯文本展示');
  citeRender.dispose();

  // 4. 恢复历史对话并继续追问：沿用历史 conversationId，但新追问使用新 requestId
  hydratedConv = {
    nonce: 1,
    conv: {
      conversationId: 'conv-hist-88',
      title: '历史会话',
      customerId: customer,
      customerName: '张校长',
      messages: [
        { messageId: 'hm1', role: 'user', text: '上次问过什么', attachments: { pastedChars: 0, screenshotCount: 0 }, at: '2026-12-21T01:00:00Z' },
        { messageId: 'hm2', role: 'assistant', text: '上次讨论了课程大纲。', refs: [], knowledge: [], drafts: [], at: '2026-12-21T01:00:05Z' },
      ],
    },
  };
  draw();
  const histTree = draw();
  assert.equal(findAll(histTree, n => n.tag === f.api.CoachAssistantBubble).length, 1);
  // 向上翻看时不抢滚动：验证在非底部状态下 scrollTop 保持 100
  scrollBox.scrollHeight = 1200;
  scrollBox.scrollTop = 100;
  findAll(histTree, n => n.props?.role === 'log')[0].props.onScroll({ currentTarget: scrollBox });
  draw();
  assert.equal(scrollBox.scrollTop, 100, '用户往上翻看时不得抢滚动');
  // 继续追问
  findAll(draw(), n => n.tag === 'textarea')[0].props.onChange({ target: { value: '顺着上次继续问' } });
  findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  await settle();
  const followCall = f.calls.filter(c => c.path === '/coach/chat').at(-1).json;
  assert.equal(followCall.conversationId, 'conv-hist-88', '恢复历史对话后继续提问必须沿用该 conversationId');
  assert.notEqual(followCall.requestId, retriedCalls[1].requestId);
});

test('返工 1：新对话首问停止、断流或报错后不携带未落库 conversationId；已有成功轮次后失败仍续原对话', async t => {
  const enc = new TextEncoder();
  let mode = 'stop';
  let markStarted;
  let started = new Promise(r => { markStarted = r; });
  const f = pc(['CoachChatPanel'], (path, json, _calls, init) => {
    if (path.startsWith('/coach/suggestions')) return Response.json({ items: [] });
    if (mode === 'stop') {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(enc.encode(sse([
            ['meta', { customerId: customer, conversationId: 'conv-ephemeral-stop', requestId: json.requestId, generation: json.generation, knowledge: [] }],
            ['delta', { text: '未完成' }],
          ])));
          markStarted();
          init?.signal?.addEventListener('abort', () => { try { controller.error(new DOMException('Aborted', 'AbortError')); } catch {} }, { once: true });
        },
      }), { headers: { 'content-type': 'text/event-stream' } });
    }
    if (mode === 'cut') {
      return new Response(sse([
        ['meta', { customerId: customer, conversationId: 'conv-ephemeral-cut', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['delta', { text: '断流半截' }],
      ]));
    }
    if (mode === 'err') {
      return new Response(sse([
        ['meta', { customerId: customer, conversationId: 'conv-ephemeral-err', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['error', { code: 'AI_UPSTREAM_ERROR', message: '服务繁忙' }],
      ]));
    }
    return new Response(sse([
      ['meta', { customerId: customer, conversationId: json.conversationId || 'conv-persisted', requestId: json.requestId, generation: json.generation, knowledge: [] }],
      ['answer', { messageId: 'm-' + json.requestId, text: '成功回答', refs: [], drafts: [] }],
      ['done', {}],
    ]));
  });
  t.after(f.dispose);
  const draw = () => f.draw('CoachChatPanel', { customerId: customer, card: { id: customer, name: '张校长' }, plan: { data: { mediaRevision: 1 } } });
  const ask = async text => {
    findAll(draw(), n => n.tag === 'textarea')[0].props.onChange({ target: { value: text } });
    findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
  };

  // 首问被手动停止 -> 不应携带 conv-ephemeral-stop
  await ask('第一问被停止');
  await started;
  buttonOf(draw(), '停止').props.onClick();
  await settle();

  // 第二次（仍是新对话）断流 -> 同样不带 conversationId
  mode = 'cut';
  await ask('第二问断流');
  await settle();

  // 第三次（仍是新对话）报错 -> 同样不带 conversationId
  mode = 'err';
  await ask('第三问报错');
  await settle();

  // 第四次成功落库 conv-persisted
  mode = 'ok';
  await ask('第四问成功');
  await settle();

  // 已有成功轮次后，第五问报错 -> 必须保留 conv-persisted
  mode = 'err';
  await ask('第五问中途报错');
  await settle();

  // 第六问必须续在 conv-persisted 里
  mode = 'ok';
  await ask('第六问继续追问');
  await settle();

  const chats = f.calls.filter(c => c.path === '/coach/chat').map(c => c.json);
  assert.equal(chats[0].conversationId, undefined);
  assert.equal(chats[1].conversationId, undefined, '首问停止后下一问不得携带未落库 conversationId');
  assert.equal(chats[2].conversationId, undefined, '首问断流后下一问不得携带未落库 conversationId');
  assert.equal(chats[3].conversationId, undefined, '首问报错后下一问不得携带未落库 conversationId');
  assert.equal(chats[4].conversationId, 'conv-persisted', '已有成功轮次后应续在原对话');
  assert.equal(chats[5].conversationId, 'conv-persisted', '后续轮次失败不得丢掉原对话编号');
});

test('返工 2：新增消息/截图不盲锁草稿（仅轻提示），以服务端逐条 stale 为准，查不到时不误放行也不误锁', async t => {
  let serverStale = { m1: false, m2: false };
  let convFetchMode = 'ok';
  let seq = 0;
  const f = pc(['CoachChatPanel', 'CoachAssistantBubble', 'CoachDraftCard'], (path, json) => {
    if (path.startsWith('/coach/suggestions')) return Response.json({ items: [] });
    if (path === '/coach/conversations/conv-stale') {
      if (convFetchMode === 'error') return Response.json({ error: '服务暂时不可用' }, { status: 503 });
      return Response.json({
        conversationId: 'conv-stale',
        title: '测试会话',
        customerId: customer,
        customerName: '张校长',
        messages: [
          { messageId: 'm1', role: 'assistant', text: '回答一', stale: serverStale.m1, drafts: [{ id: 'd1', text: '草稿一' }] },
          { messageId: 'm2', role: 'assistant', text: '回答二', stale: serverStale.m2, drafts: [{ id: 'd2', text: '草稿二' }] },
        ],
      });
    }
    seq += 1;
    return new Response(sse([
      ['meta', { customerId: customer, conversationId: 'conv-stale', requestId: json.requestId, generation: json.generation, knowledge: [] }],
      ['answer', { messageId: 'm' + seq, text: '回答' + seq, refs: [], drafts: [{ id: 'd' + seq, text: '草稿' + seq }] }],
      ['done', {}],
    ]));
  });
  t.after(f.dispose);
  let rev = 1;
  let staleCheckNonce = 0;
  const draw = () => f.draw('CoachChatPanel', {
    customerId: customer,
    card: { id: customer, name: '张校长' },
    plan: { data: { mediaRevision: rev, serverNow: '2026-12-22T02:00:00Z', items: [] } },
    staleCheckNonce,
    onCreatePlan: () => {},
  });
  const renderBubble = bubbleNode => {
    const b = pc(['CoachAssistantBubble', 'CoachDraftCard'], () => assert.fail('不应请求'));
    const bTree = b.draw('CoachAssistantBubble', bubbleNode.props);
    const dNode = findAll(bTree, n => n.tag === b.api.CoachDraftCard)[0];
    const d = pc(['CoachDraftCard'], () => assert.fail('不应请求'));
    const dTree = dNode ? d.draw('CoachDraftCard', dNode.props) : null;
    const result = { bubbleText: textOf(bTree), draftText: textOf(dTree), stale: dNode?.props?.stale };
    b.dispose();
    d.dispose();
    return result;
  };

  // 生成两轮对话（mediaRevision = 1）
  for (const q of ['第一问', '第二问']) {
    findAll(draw(), n => n.tag === 'textarea')[0].props.onChange({ target: { value: q } });
    findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
    await settle();
  }

  // 1. 来了一条新消息/新截图（mediaRevision: 1 -> 2），服务端判定两条都未失效 -> 绝不锁复制和转计划，仅轻提示
  rev = 2;
  draw();
  await settle();
  const afterNewMsg = findAll(draw(), n => n.tag === f.api.CoachAssistantBubble).map(renderBubble);
  assert.equal(afterNewMsg[0].stale, false, '仅新增材料不得锁住历史草稿');
  assert.match(afterNewMsg[0].draftText, /复制.*转为计划/);
  assert.match(afterNewMsg[0].bubbleText, /此后有新沟通材料/);

  // 2. 撤销第 1 轮依据的证据（mediaRevision: 2 -> 3，staleCheckNonce++），服务端仅标 m1 stale=true、m2 stale=false
  serverStale = { m1: true, m2: false };
  rev = 3;
  staleCheckNonce += 1;
  draw();
  await settle();
  const afterRevoke = findAll(draw(), n => n.tag === f.api.CoachAssistantBubble).map(renderBubble);
  assert.equal(afterRevoke[0].stale, true, '真正失效的 m1 必须锁住');
  assert.match(afterRevoke[0].draftText, /材料已失效 · 不可复制/);
  assert.doesNotMatch(afterRevoke[0].draftText, /转为计划/);
  assert.equal(afterRevoke[1].stale, false, '未受影响的 m2 必须保持可复制和转计划');
  assert.match(afterRevoke[1].draftText, /复制.*转为计划/);

  // 3. 服务端暂时不可达（503）再发生材料变更 -> 绝不误放行已知失效的 m1，也绝不误锁正常的 m2
  convFetchMode = 'error';
  rev = 4;
  draw();
  await settle();
  const afterOutage = findAll(draw(), n => n.tag === f.api.CoachAssistantBubble).map(renderBubble);
  assert.equal(afterOutage[0].stale, true, '服务端查不到时不得误放行已知失效的 m1');
  assert.equal(afterOutage[1].stale, false, '服务端查不到时不得误锁正常的 m2');
});

test('返工 3：批次未确认/证据撤销/参数错保留原对话；COACH_CONVERSATION_MISMATCH 时清会话并显示明显新对话分隔', async t => {
  let errCode = '';
  let convSeq = 0;
  const f = pc(['CoachChatPanel', 'CoachAssistantBubble', 'CoachUserBubble'], (path, json) => {
    if (path.startsWith('/coach/suggestions')) return Response.json({ items: [] });
    if (path.startsWith('/coach/conversations/')) return Response.json({ conversationId: 'conv-keep', customerId: customer, messages: [] });
    if (errCode) {
      const code = errCode;
      errCode = '';
      return Response.json({ code, error: '模拟错误 ' + code }, { status: code === 'INVALID_ARGUMENT' ? 400 : 409 });
    }
    const assignedConv = json.conversationId || (convSeq++ === 0 ? 'conv-keep' : 'conv-fresh-' + convSeq);
    return new Response(sse([
      ['meta', { customerId: customer, conversationId: assignedConv, requestId: json.requestId, generation: json.generation, knowledge: [] }],
      ['answer', { messageId: 'm-' + json.requestId, text: '正常回复', refs: [], drafts: [] }],
      ['done', {}],
    ]));
  });
  t.after(f.dispose);
  const draw = () => f.draw('CoachChatPanel', { customerId: customer, card: { id: customer, name: '张校长' }, plan: { data: { mediaRevision: 1 } } });
  const ask = async text => {
    findAll(draw(), n => n.tag === 'textarea')[0].props.onChange({ target: { value: text } });
    findAll(draw(), n => n.tag === 'form')[0].props.onSubmit({ preventDefault() {} });
    await settle();
  };

  // 第 1 轮建立 conv-keep
  await ask('先聊第一轮');
  // 依次触发 BATCH_NOT_CONFIRMED、INVALID_ARGUMENT、EVIDENCE_REVOKED -> 均不得清空 conv-keep，且不出现新对话分隔
  for (const code of ['BATCH_NOT_CONFIRMED', 'INVALID_ARGUMENT', 'EVIDENCE_REVOKED']) {
    errCode = code;
    await ask('触发 ' + code);
    assert.doesNotMatch(textOf(draw()), /以下为新对话|接下来将开启新对话/);
  }
  await ask('继续在原对话里问');
  const beforeMismatch = f.calls.filter(c => c.path === '/coach/chat').map(c => c.json);
  assert.equal(beforeMismatch.at(-1).conversationId, 'conv-keep', '未失效的对话必须保留原 conversationId');
  assert.ok(f.calls.some(c => c.path === '/coach/conversations/conv-keep'), 'EVIDENCE_REVOKED 应复核原对话消息 stale 状态');

  // 触发 COACH_CONVERSATION_MISMATCH -> 清空 conversationId 并显示明显新对话分隔
  errCode = 'COACH_CONVERSATION_MISMATCH';
  await ask('这轮会话失效');
  const mismatchTree = draw();
  assert.match(textOf(mismatchTree), /以上对话已无法继续，接下来将开启新对话（不再沿用前文）/);
  // 点重试：必须去掉旧 conversationId 并换新 requestId，且出现在分隔线下方（不残留重复用户气泡）
  const mismatchBubble = findAll(mismatchTree, n => n.tag === f.api.CoachAssistantBubble).at(-1);
  const oldReqId = mismatchBubble.props.message.requestId;
  mismatchBubble.props.onRetry(mismatchBubble.props.message);
  await settle();
  const afterRetry = f.calls.filter(c => c.path === '/coach/chat').map(c => c.json);
  assert.equal(afterRetry.at(-1).conversationId, undefined, 'COACH_CONVERSATION_MISMATCH 重试必须开启新对话');
  assert.notEqual(afterRetry.at(-1).requestId, oldReqId);
  const retriedUsers = findAll(draw(), n => n.tag === f.api.CoachUserBubble && n.props?.message?.text === '这轮会话失效');
  assert.equal(retriedUsers.length, 1, '重试移至新对话分隔下方，不保留重复用户气泡');
  // 再发新提问也不再带旧 conv-keep
  await ask('新对话的第二问');
  const afterMismatch = f.calls.filter(c => c.path === '/coach/chat').map(c => c.json);
  assert.notEqual(afterMismatch.at(-1).conversationId, 'conv-keep');
});

test('手机端请求和回执：重试沿用编号，会话错配/键冲突换新编号，高风险字段按契约提交', () => {
  const first = coachChatBuildRequest({ customerId: 'C', question: '问', requestId: 'r1', conversationId: 'v', contextBatchIds: ['b'], generation: 1 });
  assert.deepEqual(first, { customerId: 'C', question: '问', contextBatchIds: ['b'], conversationId: 'v', requestId: 'r1', generation: 1 });
  assert.deepEqual(coachChatRetryRequest({ requestJson: first, error: { code: 'NETWORK_ERROR' } }), first);
  assert.deepEqual(coachChatRetryRequest({ requestJson: first, error: { code: 'STREAM_INCOMPLETE' } }), first);
  const reused = coachChatRetryRequest({ requestJson: first, error: { code: 'IDEMPOTENCY_KEY_REUSED' } });
  assert.notEqual(reused.requestId, 'r1');
  assert.equal(reused.conversationId, 'v');
  const mismatch = coachChatRetryRequest({ requestJson: first, error: { code: 'COACH_CONVERSATION_MISMATCH' } });
  assert.notEqual(mismatch.requestId, 'r1');
  assert.equal(mismatch.conversationId, undefined);
  const turn = coachChatCreateTurn({ requestJson: first, customerId: 'C', generation: 1 });
  assert.equal(coachChatReduce(turn, { event: 'meta', data: '{"requestId":"other"}' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(coachChatReduce(turn, { event: 'meta', data: '{"customerId":"D"}' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(coachChatReduce(turn, { event: 'meta', data: '{"generation":9}' }).error.code, 'AI_OUTPUT_INVALID');
  assert.deepEqual(uploadReceipt({ pendingBatchId: 'a', pendingBatchIds: ['a', 'b'] }).pendingBatchIds, ['a', 'b']);
  assert.deepEqual(uploadReceipt({ status: 'all_reused', coachReuseEligible: false, coachContextBatchIds: ['x'] }).contextBatchIds, []);
  assert.deepEqual(riskConfirmation({ highRisk: true, riskVersion: 2 }), { highRiskConfirmed: true, riskVersion: 2, confirmationSchema: 2 });
  assert.deepEqual(riskConfirmation({ riskVersion: 2 }), {});
});

// 只实现页面用到的节点能力。
const mdFile = (name, text = '> **2026-12-09 | 10:01**\n销售：您好\n客户：' + name) => new File([text], name);
const mdFiles = () => ['a.md', 'b.md', 'c.MD'].map(name => mdFile(name));

async function mdDesk(t, { fields = { mdBatch:true }, id = customer, respond } = {}) {
  const { body } = fakeDom(t);
  const saved = [];
  const f = pc(['VisualConversation','v2Session','v2ResetSession'], respond || ((path,json) => Response.json(
    json.action === 'preview' ? {document:true, mode:'rules', token:json.markdown, version:0, occurredAt:'2026-12-09T02:01:00Z',
      lines:[{name:'小陈', label:'小陈', text:'您好', side:'客户方', scene:'客户沟通'}]} : {recordingId:'saved'}
  )), () => fields);
  t.after(f.dispose);
  const props = { id, card:{}, editable:true, feed:'chat', onSaved:type => saved.push(type) };
  const draw = (extra = {}) => f.draw('VisualConversation', Object.assign(props,extra));
  draw();
  await f.api.v2Session();
  const pick = files => findAll(draw(), n => n.props?.type === 'file')[0].props.onChange({target:{files}});
  const drop = files => draw().props.onDrop({dataTransfer:{files},preventDefault(){},target:{}});
  const dialog = (cls = 'sp-review') => {
    assert.equal(body.children.length,1,'同一时间只能有一个弹窗');
    const node = body.children[0];
    assert.equal(node.className,cls);
    assert.equal(node.open,true);
    return node;
  };
  const click = async label => {
    const button = dialog(body.children[0]?.className).button(label);
    assert.ok(button && !button.disabled, '按钮不可用：' + label);
    button.click();
    await settle(0);
  };
  return {...f, body, saved, draw, pick, drop, dialog, click, report:() => textOf(draw())};
}

test('P0.5-E 关闭或非布尔提示沿用旧拦截，开启时混传、超限和重入不拆批，单份仍一次核对', async t => {
  const fields = {};
  const f = await mdDesk(t,{fields});
  const files = mdFiles();
  const old = /请逐份核对 MD 文档，音频和图片请分开添加。/;
  f.pick(files);
  assert.match(f.report(),old);
  fields.mdBatch = 'true';
  await f.api.v2Session(true);
  f.drop([files[0],image('1.png')]);
  assert.match(f.report(),old);
  fields.mdBatch = true;
  await f.api.v2Session(true);
  for (const other of [image('1.png'),new File(['wav'],'call.wav',{type:'audio/wav'})]) {
    f.drop([files[0],other]);
    assert.match(f.report(),/请将 MD 文档与图片、录音分开添加/);
    assert.equal(findAll(f.draw(),n=>n.tag?.name==='VisualAttachment').length,0);
  }
  f.pick(Array(11).fill(files[0]));
  assert.match(f.report(),/单次最多顺序核对 10 份 MD 文档，请分批添加/);
  assert.equal(f.body.children.length,0);
  assert.equal(f.calls.length,0);
  f.pick([files[0]]);
  await settle(0);
  assert.equal(f.dialog().attributes['aria-label'],'核对发言人');
  await f.click('确认并入档 →');
  assert.equal(f.body.children.length,0);
  assert.deepEqual(f.saved,['audio']);
  f.pick(Array(10).fill(files[1]));
  const dropEvent = () => Object.assign(new Event('drop',{cancelable:true}),{dataTransfer:{files}});
  f.events.closest = () => f.dialog();
  assert.equal(f.events.dispatchEvent(dropEvent()),false);
  assert.match(f.dialog().textContent,/当前有 MD 文档正在顺序核对，请先完成或结束本批/);
  f.pick([image('2.png')]);
  assert.match(f.report(),/当前有 MD 文档正在顺序核对，请先完成或结束本批/);
  assert.match(f.dialog().textContent,/第 1\/10 份/);
  f.api.v2ResetSession();
  assert.equal(f.body.children.length,0);
  assert.equal(f.events.dispatchEvent(dropEvent()),true,'中止后移除拖入拦截');
  f.pick(files);
  assert.match(f.report(),old);
});

test('P0.5-E 电脑组件串行调用真实隔离核对路由，第二份格式失败后继续，第三份保存，不重复入档', async t => {
  const db = mobileFixture(t);
  const id = weComCustomerId(db.corp,'md-batch');
  db.customer(id,db.seller,{wecom:{corpId:db.corp,memberId:db.seller.name,externalId:'md-batch'}});
  const files = mdFiles();
  files[1] = mdFile('b.md','# 空白文件');
  const f = await mdDesk(t,{id,respond:async(path,body) => {
    const status = body.markdown === '# 空白文件' ? 422 : 200;
    return Response.json(await db.http(path.slice(1),{body,status}),{status});
  }});
  f.drop(files);
  await settle(0);
  assert.match(f.dialog().textContent,/第 1\/3 份 · a.md/);
  assert.equal(f.calls.length,1);
  await f.click('确认并入档 →');
  assert.deepEqual(f.saved,['audio']);
  assert.match(f.dialog('page-dialog').textContent,/b.md 未入档.*3\/3：c.MD/);
  assert.equal(f.calls.length,3);
  await f.click('继续下一份');
  assert.match(f.dialog().textContent,/第 3\/3 份 · c.MD/);
  assert.equal(f.calls.length,4);
  await f.click('确认并入档 →');
  assert.equal(f.body.children.length,0);
  assert.deepEqual(f.saved,['audio','audio']);
  assert.match(f.report(),/本批 3 份 MD 处理完成：已入档 2 份，未入档 1 份（b.md）/);
  const [a,b,c] = await Promise.all(files.map(file=>file.text()));
  assert.deepEqual(f.calls.map(({json})=>[json.action,json.markdown]),[
    ['preview',a],['confirm',a],['preview',b],['preview',c],['confirm',c]]);
  assert.ok(f.calls.every(call=>call.path==='/customers/'+id+'/speaker-review' && call.method==='POST' && !call.json.position));
  assert.notEqual(f.calls[1].json.token,f.calls[4].json.token);
  const evidence = () => db.http('customers/'+id+'/evidence');
  const initial = await evidence();
  assert.equal(initial.recordings.length,2);
  const recordingId = initial.recordings[0].recordingId;
  const stamp = new Date(db.now()).toISOString();
  db.write(conn => conn.prepare(`INSERT INTO evidence_messages
    (id,tenant_key,corp_id,customer_id,direction,content,source,observed_at,occurred_at)
    VALUES ('anchor','tenant',?,?,'incoming','语音通话 00:31','screenshot_vlm',?,?)`).run(db.corp,id,stamp,stamp));
  await db.http('customers/'+id+'/call-positions',{body:{action:'link',id:'shot:anchor',version:0,recordingId}});
  const before = await evidence();
  assert.deepEqual(before.positions[0].recordingIds,[recordingId]);
  f.pick([files[0],files[2]]);
  await settle(0);
  for (const i of [0,1]) {
    assert.match(f.dialog().textContent,/该文档已入档/);
    await f.click('确认并入档 →');
  }
  const after = await evidence();
  const ids = page => page.recordings.map(row=>row.recordingId).sort();
  assert.deepEqual(ids(after),ids(before));
  assert.deepEqual(after.positions,before.positions);
});

test('P0.5-E 第二份手动关闭后选择结束，第三份不读不弹；空文件和读取失败可以继续',async t=>{
  const f = await mdDesk(t);
  const files = mdFiles();
  let reads = 0;
  files[2].text = async () => { reads++; return '不应读取第三份'; };
  f.pick(files);
  await settle(0);
  await f.click('确认并入档 →');
  assert.match(f.dialog().textContent,/第 2\/3 份/);
  await f.click('✕');
  assert.match(f.dialog('page-dialog').textContent,/b.md 未入档/);
  await f.click('结束剩余队列');
  assert.equal(reads,0);
  assert.equal(f.body.children.length,0);
  assert.equal(f.calls.length,3);
  assert.match(f.report(),/提前结束：已入档 1 份，未入档 1 份（b.md），已停止剩余 1 份/);
  f.pick([mdFile('empty.md',''),{size:1,name:'bad.md',text:async()=>{throw Error('读取失败');}},files[0]]);
  await settle(0);
  assert.match(f.dialog('page-dialog').textContent,/empty.md 未入档/);
  await f.click('继续下一份');
  assert.match(f.dialog('page-dialog').textContent,/读取失败/);
  await f.click('继续下一份');
  await f.click('确认并入档 →');
  assert.match(f.report(),/已入档 1 份，未入档 2 份（empty.md、bad.md）/);
});

test('P0.5-E 网络失败后选继续，下一份人工跳过，最后一份失败仍能看到原因',async t=>{
  const f = await mdDesk(t,{respond:()=>{ throw new Error('offline'); }});
  const files = mdFiles();
  const read = Promise.withResolvers();
  files[1].text = () => read.promise;
  f.pick([files[0],files[1],mdFile('empty.md','')]);
  await settle(0);
  assert.match(f.dialog('page-dialog').textContent,/网络连接失败/);
  await f.click('继续下一份');
  await f.click('取消');
  assert.match(f.dialog('page-dialog').textContent,/b.md 未入档/);
  await f.click('继续下一份');
  read.resolve('忽略已取消的读取');
  await settle(0);
  assert.equal(f.body.children.length,0);
  assert.equal(f.calls.length,1);
  assert.match(f.report(),/已入档 0 份，未入档 3 份（a.md、b.md、empty.md）.*UTF-8/);
});

test('P0.5-E 切客、变只读、卸载、续票关停与撤权均终止队列，旧按钮不得提交', async t => {
  const fields = {mdBatch:true};
  const f = await mdDesk(t,{fields});
  for (const change of [{id:'WECOM-other'},{editable:false},'off','reset','dispose']) {
    f.pick(mdFiles());
    await settle(0);
    const old = f.dialog().button('确认并入档 →');
    const count = f.calls.length;
    if (change==='reset') f.api.v2ResetSession();
    else if (change==='off') {fields.mdBatch=false; await f.api.v2Session(true);}
    else if (change==='dispose') f.dispose();
    else f.draw(change);
    assert.equal(f.body.children.length,0);
    old.click();
    await settle(0);
    assert.equal(f.calls.length,count);
    assert.deepEqual(f.saved,[]);
    if (change!=='dispose') {
      fields.mdBatch=true;
      await f.api.v2Session(true);
      f.draw({editable:true,id:customer});
    }
  }
});

test('P0.5-E 在途读文件、继续提示、提交迟到以及服务端拒绝写入都不能越过中止', async t => {
  const gate = Promise.withResolvers();
  const f = await mdDesk(t,{respond:async(path,json)=> {
    if (json.action==='confirm') return gate.promise;
    if (json.markdown==='deny') return Response.json({code:'READ_ONLY'},{status:403});
    if (json.markdown==='revoked') return Response.json({code:'MOBILE_SALES_REVOKED'},{status:403});
    return Response.json({mode:'rules',document:true,occurredAt:'2026-12-09T02:01:00Z',lines:[],version:0,token:'test'});
  }});
  const read = Promise.withResolvers();
  f.pick([{name:'slow.md',size:5,text:()=>read.promise},...mdFiles()]);
  f.draw({editable:false});
  read.resolve('迟到');
  await settle(0);
  assert.equal(f.calls.length,0);
  f.draw({editable:true});
  f.pick(mdFiles());
  await f.click('✕');
  const next = f.dialog('page-dialog').button('继续下一份');
  f.api.v2ResetSession();
  next.click();
  await settle(0);
  assert.equal(f.body.children.length,0);
  await f.api.v2Session();
  f.pick([mdFile('deny.md','deny'),...mdFiles()]);
  await settle(0);
  assert.equal(f.body.children.length,0);
  assert.match(f.report(),/无法核实写入权限/);
  f.pick([mdFile('revoke.md','revoked'),...mdFiles()]);
  await settle(0);
  assert.equal(f.body.children.length,0);
  f.pick(mdFiles());
  assert.match(f.report(),/请逐份核对 MD 文档/);
  await f.api.v2Session();
  f.pick(mdFiles());
  await settle(0);
  await f.click('确认并入档 →');
  const count = f.calls.length;
  assert.equal(f.calls.at(-1).json.action,'confirm');
  f.draw({id:'WECOM-other'});
  gate.resolve(Response.json({recordingId:'late'}));
  await settle(0);
  assert.equal(f.calls.length,count);
  assert.equal(f.body.children.length,0);
  assert.deepEqual(f.saved,[]);
  assert.doesNotMatch(f.report(),/本批/);
});

function fakeDom(t) {
  class Node extends EventTarget {
    constructor(tag) {
      super();
      Object.assign(this, { tag, children: [], dataset: {}, attributes: {}, value: '', text: '', isConnected: true, classList: new Set() });
      this.classList.toggle = (key, on) => on ? this.classList.add(key) : this.classList.delete(key);
    }
    append(...nodes) {
      for (const item of nodes) {
        const node = typeof item === 'string' ? Object.assign(new Node('#text'), {text:item}) : item;
        node.parent = this;
        this.children.push(node);
      }
    }
    add(node) { this.append(node); }
    prepend(...nodes) { this.children.unshift(...nodes); }
    replaceChildren(...nodes) { this.text = ''; this.children = nodes; }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); }
    set textContent(text) { this.text = String(text); this.children = []; }
    get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
    get childElementCount() { return this.children.length; }
    setAttribute(name, value) { this.attributes[name] = value; }
    showModal() { this.open = true; }
    close() { if (this.open) { this.open = false; this.dispatchEvent(new Event('close')); } }
    click() { this.onclick?.(); this.dispatchEvent(new Event('click')); }
    focus() {}
    matches() { return false; }
    all() { return [this, ...this.children.flatMap(node => node.all())]; }
    querySelector(tag) { return this.all().find(node => node.tag === tag); }
    button(label) { return this.all().find(node => node.tag === 'button' && node.textContent === label); }
  }
  const body = new Node('body'), notice = new Node('div');
  const fail = () => assert.fail('不得使用浏览器自带弹窗');
  const globals = {
    document: Object.assign(new EventTarget(), { body, createElement: tag => new Node(tag), getElementById: () => notice, querySelector: () => null }),
    window: Object.assign(new EventTarget(), { confirm: fail, alert: fail, prompt: fail }),
    history: { state: null, replaceState(state) { this.state = state; } },
    Option: class extends Node { constructor(text, value) { super('option'); this.textContent = text; this.value = value; } },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else delete globalThis[key]; });
  }
  return { body };
}

test('页内弹层：确认、提示、输入和离开页面时自动取消', async t => {
  const { body } = fakeDom(t);
  const yes = pageConfirm('确定吗？', { okLabel: '继续' });
  body.button('继续').click();
  assert.equal(await yes, true);
  const no = pageConfirm('确定吗？');
  body.button('取消').click();
  assert.equal(await no, false);
  const notice = pageAlert('已入档');
  assert.equal(body.button('取消'), undefined);
  body.button('知道了').click();
  await notice;
  const input = pagePrompt('修改城市', '  ', { maxLength: 60 });
  body.button('确定').click();
  assert.match(body.textContent, /内容不能为空/);
  body.querySelector('input').value = ' 广州 ';
  body.button('确定').click();
  assert.equal(await input, '广州');
  const page = new AbortController();
  const left = pageConfirm('确定吗？', { signal: page.signal });
  page.abort();
  assert.equal(await left, false);
  assert.equal(body.children.length, 0, '关闭后不残留弹层');
});

test('企微侧栏首屏是军师，客户档案按需打开，返回后保留问题', async t => {
  fakeDom(t);
  const agent = Object.getOwnPropertyDescriptor(navigator, 'userAgent');
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: 'wxwork' });
  t.after(() => { if (agent) Object.defineProperty(navigator, 'userAgent', agent); else delete navigator.userAgent; });
  const url = new URL('https://mobile.invalid/sales/m/sidebar');
  const place = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: url });
  t.after(() => { if (place) Object.defineProperty(globalThis, 'location', place); else delete globalThis.location; });
  window.ww = { register() {}, getContext: async () => ({ entry: 'single_chat_tools' }), getCurExternalContact: async () => ({ userId: 'current' }) };
  const page = new AbortController();
  t.after(() => page.abort());
  const archives = [], streams = [];
  let view;
  sidebarPage({
    signal: page.signal, url, currentToken: () => 'mobile', show: node => { view = node; }, renderWorkbench: options => archives.push(options),
    request: async path => {
      if (path.startsWith('/wecom/')) return { corpId: 'corp', agentId: 'agent' };
      if (path.endsWith('/followups')) return { serverNow: '2026-12-20T00:00:00Z', canEdit: true, restriction: null, items: [] };
      if (path.endsWith('/portrait')) return {};
      if (path.startsWith('/coach/suggestions')) return { items: [] };
      return { version: 1, customer: { id: customer, name: '张老师', canEdit: true } };
    },
    openStream: async (path, { json, onChunk }) => {
      assert.equal(path, '/coach/chat');
      streams.push(json);
      onChunk(sse([
        ['meta', { customerId: customer, conversationId: 'conv-m', requestId: json.requestId, generation: json.generation, knowledge: [] }],
        ['answer', { messageId: 'm-' + streams.length, text: '先确认客户方便沟通的时间。', refs: [], drafts: [{ id: '1', text: '明天联系您' }] }],
        ['done', {}],
      ]));
    },
  });
  await settle();
  assert.equal(archives.length, 0, '首屏不得自动换成客户工作台');
  assert.match(view.textContent, /和军师聊聊/);
  assert.doesNotMatch(view.textContent, /发圈|朋友圈/);
  const questionInput = () => view.all().find(node => node.tag === 'textarea' && node.className === 'mc-input');
  questionInput().value = '怎么约时间';
  questionInput().dispatchEvent(new Event('input'));
  view.button('客户档案').click();
  assert.equal(archives.length, 1);
  assert.equal(archives[0].id, customer);
  archives[0].back();
  await settle();
  assert.equal(archives[0].signal.aborted, true);
  assert.equal(questionInput().value, '怎么约时间');
  view.querySelector('form').dispatchEvent(new Event('submit'));
  await settle();
  questionInput().value = '再短一点';
  questionInput().dispatchEvent(new Event('input'));
  view.querySelector('form').dispatchEvent(new Event('submit'));
  await settle();
  assert.equal(streams[0].conversationId, undefined);
  assert.equal(streams[1].conversationId, 'conv-m');
  assert.ok(streams[0].requestId && streams[0].requestId !== streams[1].requestId);
  assert.ok(view.all().find(node => node.tag === 'button' && node.attributes['aria-label'] === '新对话'));
  assert.ok(view.all().find(node => node.tag === 'button' && node.attributes['aria-label'] === '历史对话'));
});

test('朋友圈旧地址显示下线说明，有返回按钮，不请求接口', t => {
  fakeDom(t);
  let view, returned = 0;
  assert.equal(parseRoute('/sales/m/moments'), 'moments');
  momentsPage({ show: node => { view = node; }, back: () => { returned += 1; } });
  assert.match(view.textContent, /朋友圈功能已下线.*客户列表或 AI 军师/);
  view.button('返回').click();
  assert.equal(returned, 1);
});

test('手机端源码没有浏览器自带弹窗，两端没有朋友圈入口和制图模块', () => {
  const src = new URL('../mobile-client/src/', import.meta.url);
  for (const name of readdirSync(src, { recursive: true })) {
    if (!name.endsWith('.js')) continue;
    const code = readFileSync(new URL(name.replaceAll('\\', '/'), src), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\b(?:window|globalThis)\.(?:confirm|alert|prompt)\b|(?<![.\w])(?:confirm|alert|prompt)\(/, name);
    assert.doesNotMatch(code, /moment-card|homePath \+ 'moments'\)/, name);
  }
  assert.equal(existsSync(new URL('moment-card.js', src)), false);
  const client = buildClient();
  assert.doesNotMatch(client, /window\.(?:confirm|alert|prompt)\(|openMomentCard|MomentsPanel|'朋友圈'/);
  assert.match(client, /function pageConfirm\(/);
});

test('两端错误文案覆盖契约里的全部错误码', () => {
  const { api } = pc(['v2Messages'], () => assert.fail('不应请求'));
  for (const code of Object.values(MOBILE_ERROR_CODES)) {
    assert.match(errorMessages[code] || '', /[一-鿿]/, '手机端缺少 ' + code);
    assert.match(api.v2Messages[code] || '', /[一-鿿]/, '电脑端缺少 ' + code);
  }
});

const railProfile = () => {
  const row = (id, value, more = {}) => ({ id, value, excerpt: '原话' + value, actor: '客户', at: '2026-12-20T02:00:00Z', origin: 'chat', evidenceId: 'm-' + id, location: { messageId: 'm-' + id }, ...more });
  return { id: customer, version: 'v1', progress: { total: 5, done: 3, failed: 1, review: 1, reviewMore: 1, complete: false }, changes: [], grade: {},
    groups: {
      identity: { region: { state: 'value', value: '佛山', items: [row('r', '佛山')], candidates: [row('minor', '无锡', { minor: true, actor: '销售转述', origin: 'note' })] }, scale: {} },
      obstacles: { concerns: { state: 'value', value: '怕老师学不会', items: [row('k', '怕老师学不会')], candidates: [] }, budget: { restricted: true },
        decision: { state: 'unknown', items: [], candidates: [row('d', '和合伙人一起定', { actor: 'MD 转述', origin: 'markdown' })] } },
      followup: { salesAction: {}, missing: {} },
    } };
};

test('军师页画像栏：一次一组，重点待核先处理，次要待核收起，只读时不能核对和修改', async t => {
  const asked = [], located = [];
  const f = pc(['CoachProfileRail'], () => Response.json(railProfile()));
  t.after(f.dispose);
  const props = { id: customer, card: { id: customer, name: '张校长' }, detail: { portraitSummary: '佛山 · 少儿美术' }, editable: true,
    profileState: { mode: 'facts', profile: railProfile(), refresh() {}, setProfile() {} }, onAsk: label => asked.push(label), onLocate: item => located.push(item.id) };
  const draw = more => f.draw('CoachProfileRail', { ...props, ...more });
  let tree = draw();
  assert.match(textOf(tree), /佛山 · 少儿美术.*1 条信息等你核对.*怕老师学不会.*仅负责人和老板可见/, '默认打开「卡在哪」');
  assert.doesNotMatch(textOf(tree), /已整理完|无锡/);
  findAll(tree, n => n.tag === 'button' && /等你核对/.test(textOf(n)))[0].props.onClick();
  tree = draw();
  assert.match(textOf(tree), /核对 1 \/ 1.*和合伙人一起定.*MD 转述.*只进画像，不作评级依据.*还有 1 条/);
  buttonOf(tree, '对').props.onClick();
  await settle();
  const review = f.calls.find(call => call.path.endsWith('/profile/review')).json;
  assert.equal(review.id, 'd');
  assert.equal(review.decision, 'accept');
  assert.equal(review.version, 'v1');
  buttonOf(tree, '还有 1 条').props.onClick();
  assert.match(textOf(draw()), /核对 1 \/ 2.*无锡/);

  // 换到「他是谁」：空缺可以让军师给问法，待办类空着不算缺口
  buttonOf(draw(), '他是谁').props.onClick();
  tree = draw();
  buttonOf(tree, '机构规模').props.onClick();
  assert.deepEqual(asked, ['机构规模']);
  assert.match(textOf(tree), /已了解 2 项，还差 1 项/, '待核和无权查看的不算已了解');
  assert.deepEqual(located, [], '查看画像原文不打开客户档案页');

  const ro = pc(['CoachProfileRail'], () => assert.fail('只读不应提交'));
  t.after(ro.dispose);
  const roTree = ro.draw('CoachProfileRail', { ...props, editable: false, onAsk: null });
  assert.doesNotMatch(textOf(roTree), /等你核对/);
  assert.match(textOf(roTree), /1 条待核/);
  for (const label of ['对', '不对', '改', '还原']) assert.equal(buttonOf(roTree, label), undefined);
});

test('推荐问题先问这位客户的顾虑和空缺，不带服务端场景编号；无画像时仍用服务端推荐', () => {
  const f = pc(['coachProfileQuestions'], () => assert.fail('不应请求'));
  const list = f.api.coachProfileQuestions(railProfile());
  assert.deepEqual(Array.from(list, item => item.why), ['他提过的顾虑', '机构规模还不知道'], '受限和已有线索的字段不当成空缺');
  assert.ok(list.every(item => item.local));
  assert.equal(f.api.coachProfileQuestions(null).length, 0);
  const answered = railProfile();
  answered.groups.obstacles.concerns.items[0].answered = true;
  assert.equal(f.api.coachProfileQuestions(answered).length, 1, '已答复的顾虑不再推荐');
});

const privatePayload = { schemaVersion:1, status:'ready', payload:{
  summary:'CANARY-PRIV-9F42A1', observations:[{text:'提到开课日期'}],nextFocus:'核实日期', draftsEnabled:true,
  disclaimer:'基于截至 13:00 已上传材料生成，发送前请核对企微最新聊天',
  drafts:[{id:'d1',text:'晨露坊收费3160元/人',copyAllowed:true,priceVerification:{priceUnverified:false}},
    {id:'d2',text:'课程费用［待核价］',copyAllowed:true,priceVerification:{priceUnverified:false}}] }};
async function reviewDesktop(t, respond=()=>Response.json(privatePayload), enabled=true) {
  const copies=[];
  const fields={privateReview:enabled};
  const f=pc(['PrivateReviewCard','v2Session','v2ResetSession','v2Request'],respond,()=>fields,
    {navigator:{clipboard:{writeText:text=>copies.push(text)}}});
  t.after(f.dispose);
  await f.api.v2Session();
  const draw=(props={})=>f.draw('PrivateReviewCard',{id:customer,card:{id:customer},liveEditable:true,revision:1,...props});
  return {...f,draw,copies,fields};
}

test('P1-CD 关态与只读、失效、勿扰、结案零请求零占位，关态直调也本地拒绝',async t=>{
  const off=await reviewDesktop(t,()=>assert.fail(),false);
  assert.equal(off.draw(),null);
  await assert.rejects(off.api.v2Request('/customers/'+customer+'/private-review'),{status:403});
  assert.equal(off.calls.length,0);
  const f=await reviewDesktop(t,()=>assert.fail());
  for(const props of [{liveEditable:false},{gone:true},...[
    {readOnly:true},{contactRestricted:true},{terminalType:'lost'},{stage:'won'},{removed:true}].map(p=>({card:{id:customer,...p}}))])
    assert.equal(f.draw(props),null);
  await settle();
  assert.equal(f.calls.length,0);
});

test('P1-CD 仅复制已核实话术，禁复制未核价及未授权话术，绝不发送',async t=>{
  for(const patch of [{},{text:'未授权',copyAllowed:false},{text:'未核实',priceVerification:{priceUnverified:true}}]){
    const data=structuredClone(privatePayload);
    Object.assign(data.payload.drafts[1],patch);
    const f=await reviewDesktop(t,()=>Response.json(data));
    f.draw(); await settle();
    const tree=f.draw();
    const byClass = (name, root = tree) => {
      const node = findAll(root, n => n.props?.className?.split(/\s+/).includes(name))[0];
      assert.ok(node, `缺少 .${name}`);
      return node;
    };
    assert.match(textOf(byClass('pr-title')), /私人复盘/);
    assert.match(textOf(byClass('pr-lock')), /仅本人/);
    assert.match(textOf(byClass('pr-summary')), /CANARY-PRIV/);
    const focus = byClass('pr-focus');
    assert.equal(textOf(byClass('pr-focus-k', focus)), '下一步推进');
    assert.equal(textOf(byClass('pr-focus-v', focus)), '核实日期');

    const drafts = byClass('pr-drafts');
    assert.match(textOf(drafts), /针对性跟进话术/);
    assert.match(textOf(drafts), /晨露坊收费3160元\/人/);
    assert.match(textOf(byClass('pr-guard-tip', drafts)), /不可一键复制/);

    const details = byClass('pr-caveats');
    assert.equal(details.tag, 'details');
    assert.ok(!details.props.open, '注意事项默认收起');
    assert.match(textOf(findAll(details, n => n.tag === 'summary')[0]), /注意事项与核对要点/);
    assert.match(textOf(byClass('pr-caveat-list', details)), /提到开课日期/);
    assert.match(textOf(byClass('pr-disclaimer')), /发送前请核对企微最新聊天/);
    const buttons=findAll(tree,n=>n.tag==='button');
    assert.equal(buttons.length,1);
    await buttonOf(tree,'复制话术').props.onClick();
    assert.deepEqual(f.copies,['晨露坊收费3160元/人']);
    assert.deepEqual(f.calls.map(r=>r.method),['GET']);
    f.api.v2ResetSession();
    await buttons[0].props.onClick();
    assert.equal(f.copies.length,1);
    assert.equal(f.draw(),null);
  }
});

test('P1-CD 静默收起且同票不反复请求，排队与运行中仅轻提示，续票关停清空',async t=>{
  for(const status of [401,403,404,409,'none','queued','running','ready']){
    const f=await reviewDesktop(t,()=>typeof status==='number'?Response.json({},{status}):
      Response.json(status==='ready'?privatePayload:{schemaVersion:1,status}));
    f.draw(); await settle();
    if(status==='ready') assert.match(textOf(f.draw()),/CANARY/);
    else if(typeof status==='number'||status==='none'){
      assert.equal(f.draw(),null);
      f.draw({liveEditable:false}); f.draw(); await settle();
      assert.equal(f.calls.length,1);
    } else assert.equal(textOf(f.draw()),'正在整理私人复盘…');
    f.fields.privateReview=false;
    await f.api.v2Session(true);
    assert.equal(f.draw(),null);
    assert.doesNotMatch(JSON.stringify(f.state()),/CANARY/);
  }
});

test('P1-CD 排队和运行共用12次轮询上限，更新、切版本或重签后重新计数',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const tick=async ms=>{
    t.mock.timers.tick(ms);
    await new Promise(resolve=>setImmediate(resolve));
  };
  const f=await reviewDesktop(t,(_path,_body,calls)=>Response.json({
    schemaVersion:1,status:calls.length%2?'queued':'running',
  }));
  for (const trigger of [
    ()=>f.draw(),
    ()=>f.events.dispatchEvent(new CustomEvent('sales-customer-updated',{detail:{id:customer}})),
    ()=>f.draw({revision:2}),
    ()=>f.api.v2Session(true),
  ]) {
    const before=f.calls.length;
    await trigger();
    await tick(0);
    assert.equal(f.calls.length,before+1);
    for(let i=0;i<12;i++) await tick(8000);
    assert.equal(f.calls.length,before+13);
    await tick(80000);
    assert.equal(f.calls.length,before+13);
  }
  assert.equal(f.draw({revision:2}),null);
});

test('P1-CD ⑪ 切户、只读、切号、重置、续票关停和离页中止在途，迟到成功不可复活',async t=>{
  for(const event of ['switch','readonly','sales-account-changed','reset','renew','pagehide']){
    const started=Promise.withResolvers(),late=Promise.withResolvers();
    const f=await reviewDesktop(t,(_path,_body,_calls,init)=>{started.resolve(init.signal);return late.promise;});
    f.draw();
    const signal=await started.promise;
    let props={};
    if(event==='switch') props={id:'other',card:{id:'other',readOnly:true}};
    else if(event==='readonly') props={liveEditable:false};
    else if(event==='reset') f.api.v2ResetSession();
    else if(event==='renew'){f.fields.privateReview=false;await f.api.v2Session(true);}
    else f.events.dispatchEvent(new Event(event));
    assert.equal(f.draw(props),null);
    assert.ok(signal.aborted,event);
    late.resolve(Response.json(privatePayload));await settle();
    assert.equal(f.draw(props),null);
    assert.doesNotMatch(JSON.stringify(f.state()),/CANARY/);
  }
});

const overnightPath = '/overnight-card/mine';
function overnightResponse(count=3,asOf='2026-12-27T01:10:00Z') {
  const drafts = [
    {id:'one',text:'核对后的参考话术',copyAllowed:true,priceVerification:{priceUnverified:false}},
    {id:'two',text:'报价［待核价］',copyAllowed:true},
    {id:'three',text:'价格未通过',copyAllowed:true,priceVerification:{priceUnverified:true}},
    {id:'four',text:'不可复制',copyAllowed:false},
  ];
  const items = Array.from({length:count},(_,i)=>({customerId:'overnight'+i,customerName:'重点客户'+i,
    grade:'A',reason:'A 级重点客户',uploadedAt:'2026-12-26T12:10:00Z',historicalBackfill:true,
    actualOccurredAt:'2026-12-23T02:05:00Z',review:i<2 ? {summary:'讨论了上课时间',nextFocus:'核实开课日期',
      drafts:drafts.slice(i*2,i*2+2)} : null}));
  return Response.json({schemaVersion:1,counts:{total:count},businessDate:'2026-12-26',asOf,
    disclaimer:'基于截至 09:10 已上传材料生成，发送前请核对企微最新聊天',items});
}
function overnightList(t,respond,flags) {
  const copied=[],opened=[],writes=[];
  const storage={setItem(...args){writes.push(args);}};
  const f=pc(['VisualList','v2Request','v2Session','v2ResetSession','Modal','CohortReview'],respond,flags,
    {navigator:{clipboard:{writeText:text=>copied.push(text)}},localStorage:storage,sessionStorage:storage});
  t.after(()=>{f.dispose();assert.deepEqual(writes,[]);});
  const draw=(revision=0)=>f.draw('VisualList',{page:{},items:[],filters:{scope:'mine'},focusOwner:'P-one',
    focusRevision:revision,onOpen:id=>opened.push(id)});
  const fire=name=>f.events.dispatchEvent(new Event(name));
  return {...f,draw,fire,opened,copied};
}

test('P1-E 关态本地拒绝且无节点，今日待核与昨日重点独立，最多三户、历史补传、复制与打开详情',async t=>{
  let enabled=false;
  const f=overnightList(t,path=>path===overnightPath?overnightResponse(4):focusResponse(),
    ()=>({overnightCard:enabled,materialFocus:enabled}));
  await f.api.v2Session();
  await assert.rejects(f.api.v2Request(overnightPath),{status:403,code:'MOBILE_SCOPE_FORBIDDEN'});
  assert.equal(findAll(f.draw(),n=>n.props?.className==='v-overnight').length,0);
  f.fire('focus');
  await settle();
  assert.equal(f.calls.length,0);
  enabled=true;
  await f.api.v2Session(true);
  f.draw();
  await settle();
  const collapsed=f.draw();
  assert.match(textOf(collapsed),/今日材料待核 5.*昨日重点复盘 · 3 位/);
  assert.doesNotMatch(textOf(collapsed),/讨论了上课时间/);
  buttonOf(collapsed,'昨日重点复盘 · 3 位').props.onClick();
  const tree=f.draw();
  assert.equal(findAll(tree,n=>n.tag==='article').length,3);
  assert.equal(findAll(tree,n=>n.tag===f.api.Modal || n.tag===f.api.CohortReview).length,0);
  assert.match(textOf(tree),/基于截至 09:10 已上传材料生成，发送前请核对企微最新聊天/);
  assert.match(textOf(tree),/历史补传 · 实际沟通 12-23 10:05/);
  assert.match(textOf(tree),/讨论了上课时间.*核实开课日期/);
  assert.doesNotMatch(textOf(tree),/昨天刚聊|重点客户3/);
  assert.equal(findAll(tree,n=>n.tag==='button' && textOf(n)==='复制话术').length,1);
  assert.match(textOf(tree),/报价［待核价］.*不可一键复制/);
  await buttonOf(tree,'复制话术').props.onClick();
  assert.deepEqual(f.copied,['核对后的参考话术']);
  findAll(tree,n=>n.props?.className==='v-overnight-customer plain')[0].props.onClick();
  assert.deepEqual(f.opened,['overnight0']);
  assert.deepEqual(f.calls.map(c=>c.path).sort(),['/material-focus/mine',overnightPath]);
});

test('P1-E 复制反馈随重绘保留，刷新及换号后重置',async t=>{
  const f=overnightList(t,()=>overnightResponse(),()=>({overnightCard:true}));
  await f.api.v2Session();
  f.draw();
  await settle();
  buttonOf(f.draw(),'昨日重点复盘 · 3 位').props.onClick();
  for (const event of ['sales-customer-updated','sales-account-changed']) {
    await buttonOf(f.draw(),'复制话术').props.onClick();
    assert.ok(buttonOf(f.draw(),'已复制'));
    f.fire(event);
    await settle();
    if (event==='sales-account-changed') {
      assert.doesNotMatch(textOf(f.draw()),/已复制|复制话术/);
      buttonOf(f.draw(),'昨日重点复盘 · 3 位').props.onClick();
    }
    assert.ok(buttonOf(f.draw(),'复制话术'));
  }
});

test('P1-E 连续过期响应最多重试两次，正常响应、换号和重签均重置上限',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const tick=async ms=>{
    t.mock.timers.tick(ms);
    await new Promise(resolve=>setImmediate(resolve));
  };
  let expired=true;
  const f=overnightList(t,()=>expired ? overnightResponse(1,'2026-12-27T14:00:00Z') : overnightResponse(),
    ()=>({overnightCard:true}));
  await f.api.v2Session();
  for (const trigger of [()=>f.draw(),()=>f.fire('sales-account-changed'),()=>f.api.v2Session(true),async()=>{
    expired=false;
    f.fire('focus');
    await tick(0);
    assert.match(textOf(f.draw()),/昨日重点/);
    expired=true;
    f.fire('focus');
  }]) {
    await trigger();
    await tick(0);
    const initial=f.calls.length;
    await tick(500);
    await tick(500);
    assert.equal(f.calls.length,initial+2);
    await tick(5000);
    assert.equal(f.calls.length,initial+2);
    assert.doesNotMatch(textOf(f.draw()),/昨日重点/);
  }
});

test('P1-E 刷新保持展开，空名单隐藏，换号、离页、续票关闭、登出作废回调并丢弃迟到响应',async t=>{
  const reads=[];
  let enabled=true;
  const f=overnightList(t,(path,json,calls,init)=>new Promise(resolve=>reads.push({resolve,signal:init.signal})),
    ()=>({overnightCard:enabled}));
  const show=async()=>{
    await settle();
    reads.at(-1).resolve(overnightResponse());
    await settle();
    const button=buttonOf(f.draw(),'昨日重点复盘 · 3 位');
    if (!button.props['aria-expanded']) button.props.onClick();
    return f.draw();
  };
  await f.api.v2Session();
  f.draw();
  await show();
  f.fire('sales-customer-updated');
  assert.match(textOf(f.draw()),/重点客户0/);
  await settle();
  reads.at(-1).resolve(overnightResponse());
  await settle();
  assert.match(textOf(f.draw()),/重点客户0/);
  f.fire('online');
  await settle();
  reads.at(-1).resolve(overnightResponse(0));
  await settle();
  assert.doesNotMatch(textOf(f.draw()),/昨日重点/);
  f.fire('focus');
  for (const event of ['sales-account-changed','pagehide','renew','reset']) {
    const old=await show();
    f.fire('focus');
    await settle();
    const late=reads.at(-1);
    if (event==='renew') {enabled=false;await f.api.v2Session(true);}
    else if (event==='reset') f.api.v2ResetSession();
    else f.fire(event);
    assert.equal(late.signal.aborted,true);
    findAll(old,n=>n.props?.className==='v-overnight-customer plain')[0].props.onClick();
    await buttonOf(old,'复制话术').props.onClick();
    late.resolve(overnightResponse());
    await settle();
    assert.doesNotMatch(textOf(f.draw()),/昨日重点|重点客户0/);
    if (event==='pagehide') f.fire('pageshow');
    if (event==='renew') {enabled=true;await f.api.v2Session(true);f.draw();}
  }
  assert.deepEqual(f.opened,[]);
  assert.deepEqual(f.copied,[]);
});

test('P1-E 403 / 404 同票停止重试，重签才恢复，撤权立即清空',async t=>{
  let response=()=>overnightResponse();
  const f=overnightList(t,()=>response(),()=>({overnightCard:true}));
  await f.api.v2Session();
  f.draw();
  await settle();
  for (const status of [403,404]) {
    assert.match(textOf(f.draw()),/昨日重点/);
    response=()=>Response.json({}, {status});
    f.fire('focus');
    await settle();
    const n=f.calls.length;
    f.fire('online');
    f.fire('sales-customer-updated');
    assert.doesNotMatch(textOf(f.draw(n)),/昨日重点/);
    await settle();
    assert.equal(f.calls.length,n);
    response=()=>overnightResponse();
    await f.api.v2Session(true);
    await settle();
  }
  response=()=>Response.json({code:'MOBILE_ACCESS_REVOKED'},{status:403});
  f.fire('focus');
  await settle();
  assert.doesNotMatch(textOf(f.draw()),/昨日重点/);
  await assert.rejects(f.api.v2Request(overnightPath),{status:403});
});
