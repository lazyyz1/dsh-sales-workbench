import test from 'node:test';
import assert from 'node:assert/strict';
import { MobileRequestError, createApi, createEventStream } from '../mobile-client/src/api.js';
import { coachChatBuildRequest, coachChatCreateTurn, coachChatFinish, coachChatReduce, coachChatRetryRequest,
  coachIsEnterSend, coachLockCodes, coachRevokeClearCodes, createSseParser, screenshotSelectionError } from '../mobile-client/src/coach-logic.js';
import { parseRoute } from '../mobile-client/src/router.js';
import { connectWecom, signatureUrl, wecomApis, wecomFailure } from '../mobile-client/src/wecom.js';

const events = text => {
  const out = [];
  const parser = createSseParser(event => out.push(event));
  for (const chunk of text) parser.feed(chunk);
  return { out, parser };
};

test('侧边栏与军师路由', () => {
  assert.equal(parseRoute('/sales/m/sidebar'), 'sidebar');
  assert.equal(parseRoute('/sales/m/sidebar?corpId=a&externalId=b'), 'sidebar');
  assert.equal(parseRoute('/sales/m/coach'), 'coachHome');
  assert.equal(parseRoute('/sales/m/coach/extra'), 'missing');
});

test('SSE 解析：块边界任意切分、CRLF 跨块、注释心跳、多行 data', () => {
  const raw = 'event: meta\r\ndata: {"a":1}\r\n\r\n: heartbeat\n\nevent: delta\ndata: {"text":"第一行\ndata: 第二行"}\n\n';
  const whole = events([raw]).out;
  assert.deepEqual(whole, [{ event: 'meta', data: '{"a":1}' }, { event: 'delta', data: '{"text":"第一行\n第二行"}' }]);
  // 每个字符单独一块，结果必须一致；\r 与 \n 分在两块也只算一次换行。
  assert.deepEqual(events(Array.from(raw)).out, whole);
  const { out, parser } = events(['event: done\ndata: {}\n']);
  assert.deepEqual(out, []);
  assert.equal(parser.pending(), true, '缺最后空行的事件视为未完成');
});

test('军师对话事件归并：正常顺序到 done，answer 替换 delta，终态后忽略', () => {
  let state = coachChatCreateTurn({ requestJson: { requestId: 'req-1', customerId: 'C1', generation: 2 }, customerId: 'C1', generation: 2 });
  const feed = (event, data) => { state = coachChatReduce(state, { event, data: JSON.stringify(data) }); };
  feed('status', { stage: 'searching' });
  assert.equal(state.stage, 'searching');
  feed('meta', { customerId: 'C1', conversationId: 'conv-1', requestId: 'req-1', generation: 2, knowledge: [{ ref: 'K1', title: '卖点', url: 'https://x.test/a' }], knowledgeStatus: 'matched' });
  feed('delta', { text: '预算' });
  feed('delta', { text: '已批' });
  assert.equal(state.streamingText, '预算已批');
  feed('answer', { messageId: 'm1', text: '先发方案', refs: ['K1'], drafts: [{ id: 'D1', text: '您好', refs: ['K1'] }, { id: 'D2', text: '稍后发您' }] });
  feed('done', {});
  assert.equal(state.status, 'done');
  assert.equal(state.text, '先发方案', '完整 answer 必须替换流式 delta，不能重复追加');
  assert.deepEqual(state.drafts.map(d => ({ id: d.id, text: d.text, refs: d.refs })), [
    { id: 'D1', text: '您好', refs: ['K1'] },
    { id: 'D2', text: '稍后发您', refs: [] },
  ]);
  feed('delta', { text: '终态后忽略' });
  assert.equal(state.text, '先发方案');
});

test('军师对话事件归并：错误事件、格式错误、客户/请求/代次错配与断流', () => {
  const fresh = (opts = {}) => coachChatCreateTurn({ requestJson: { requestId: 'r1', generation: 1 }, customerId: 'C1', generation: 1, ...opts });
  const errored = coachChatReduce(fresh(), { event: 'error', data: '{"code":"AI_TIMEOUT","message":"x"}' });
  assert.deepEqual(errored.error, { code: 'AI_TIMEOUT', message: '生成超时，请稍后重试。' });
  const unknown = coachChatReduce(fresh(), { event: 'error', data: '{"code":"NEW_CODE","message":"服务端说明"}' });
  assert.equal(unknown.error.message, '服务端说明');
  assert.equal(coachChatReduce(fresh(), { event: 'delta', data: '{"text":123}' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(coachChatReduce(fresh(), { event: 'status', data: '{"stage":1}' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(coachChatReduce(fresh(), { event: 'meta', data: '{坏' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(coachChatReduce(fresh(), { event: 'meta', data: '{"customerId":"C2"}' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(coachChatReduce(fresh({ customerId: null }), { event: 'meta', data: '{"customerId":"C1"}' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(coachChatReduce(fresh(), { event: 'meta', data: '{"requestId":"r2"}' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(coachChatReduce(fresh(), { event: 'meta', data: '{"generation":9}' }).error.code, 'AI_OUTPUT_INVALID');
  assert.equal(coachChatReduce(fresh(), { event: 'done', data: '{}' }).error.code, 'AI_OUTPUT_INVALID', '缺少完整 answer 的 done 必须拒绝');
  assert.equal(coachChatFinish(fresh()).error.code, 'STREAM_INCOMPLETE', '未收到 done 必须判为断流未完成');
  const answered = coachChatReduce(fresh(), { event: 'answer', data: '{"messageId":"m1","text":"完整回答","refs":[],"drafts":[]}' });
  const done = coachChatReduce(answered, { event: 'done', data: '{}' });
  assert.equal(coachChatFinish(done).status, 'done');
});

test('请求体：去空白、省略空值、按码点限长、无客户剥离批次、中文选词回车防误发', () => {
  const ids = ['B1'];
  const body = coachChatBuildRequest({ customerId: 'C1', pastedText: '  聊天  ', question: '  ', batchIds: ids, generation: 3, requestId: 'r1' });
  assert.deepEqual(body, { requestId: 'r1', customerId: 'C1', pastedText: '聊天', batchIds: ['B1'], generation: 3 });
  assert.notEqual(body.batchIds, ids);
  const general = coachChatBuildRequest({ customerId: null, question: '课程介绍', batchIds: ['B1'], contextBatchIds: ['B2'], requestId: 'r2' });
  assert.deepEqual(general, { requestId: 'r2', question: '课程介绍' }, '无客户模式禁止携带批次');
  assert.ok(coachChatBuildRequest({ customerId: 'C1', pastedText: '𠮷'.repeat(6000) }));
  assert.ok(coachChatBuildRequest({ customerId: 'C1', question: '𠮷'.repeat(2000) }));
  assert.throws(() => coachChatBuildRequest({ customerId: 'C1', pastedText: '字'.repeat(6001) }), /6000/);
  assert.throws(() => coachChatBuildRequest({ customerId: 'C1', question: '字'.repeat(2001) }), /2000/);
  assert.throws(() => coachChatBuildRequest({ customerId: 'C1', question: '  ', pastedText: '' }), /请输入问题/);
  assert.deepEqual(coachChatRetryRequest({ requestJson: body, error: { code: 'STREAM_INCOMPLETE' } }), body);
  // IME 选词回车防误发
  assert.equal(coachIsEnterSend({ key: 'Enter' }, false), true);
  assert.equal(coachIsEnterSend({ key: 'Enter' }, true), false, 'composition 中回车不得误发');
  assert.equal(coachIsEnterSend({ key: 'Enter', isComposing: true }, false), false);
  assert.equal(coachIsEnterSend({ key: 'Enter', keyCode: 229 }, false), false);
  assert.equal(coachIsEnterSend({ key: 'Enter', shiftKey: true }, false), false);
});

test('截图选择校验与服务端上限一致', () => {
  const file = (size, type = 'image/png') => ({ size, type });
  assert.equal(screenshotSelectionError([]), '请选择截图');
  assert.equal(screenshotSelectionError([file(1)]), null);
  assert.match(screenshotSelectionError(Array.from({ length: 10 }, () => file(1))), /9 张/);
  assert.match(screenshotSelectionError([file(1, 'image/gif')]), /JPG/);
  assert.match(screenshotSelectionError([file(10 * 1024 * 1024 + 1)]), /10 MB/);
  assert.equal(screenshotSelectionError(Array.from({ length:3 }, () => file(10 * 1024 * 1024))), null);
  assert.match(screenshotSelectionError(Array.from({ length: 4 }, () => file(8 * 1024 * 1024))), /30 MB/);
});

test('前置与流内权限锁定错误码集合完整', () => {
  for (const code of ['AI_DISABLED', 'SANDBOX_BLOCKED', 'MOBILE_SCOPE_FORBIDDEN', 'CONTACT_RESTRICTED', 'READ_ONLY']) {
    assert.equal(coachLockCodes.has(code), true, code);
  }
  for (const code of ['READ_ONLY', 'CONTACT_RESTRICTED', 'MOBILE_SALES_REVOKED', 'MOBILE_ACCESS_REVOKED', 'MOBILE_LOGOUT']) {
    assert.equal(coachRevokeClearCodes.has(code), true, code);
  }
  assert.equal(coachLockCodes.has('AI_TIMEOUT'), false);
});

function memorySession(token = 'dsh_m_' + 'a'.repeat(43)) {
  let value = { token };
  return { read: () => value, clear() { value = null; } };
}

function streamResponse(chunks) {
  return new Response(new ReadableStream({
    start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

test('流式请求：POST + Bearer，按块交出文本，跨块的多字节字符不乱码', async () => {
  const bytes = new TextEncoder().encode('data: {"text":"军师"}\n\n');
  let seen;
  const openStream = createEventStream({ session: memorySession(), onInvalidSession() {}, fetchImpl: async (url, init) => {
    seen = { url, init };
    return streamResponse([bytes.slice(0, 14), bytes.slice(14)]);
  } });
  let text = '';
  await openStream('/sidebar/coach', { json: { customerId: 'C1' }, onChunk: chunk => { text += chunk; } });
  assert.equal(text, 'data: {"text":"军师"}\n\n');
  assert.equal(seen.url, '/sales/m-api/sidebar/coach');
  assert.equal(seen.init.method, 'POST');
  assert.match(seen.init.headers.get('authorization'), /^Bearer dsh_m_/);
  assert.equal(seen.init.headers.get('accept'), 'text/event-stream');
  assert.deepEqual(JSON.parse(seen.init.body), { customerId: 'C1' });
});

test('流式请求：前置 JSON 错误、会话失效、主动停止、空闲超时', async () => {
  const reject = (status, body) => async () => new Response(JSON.stringify(body), { status });
  const quota = createEventStream({ session: memorySession(), onInvalidSession() {}, fetchImpl: reject(429, { error: 'x', code: 'AI_QUOTA_EXCEEDED' }) });
  await assert.rejects(quota('/sidebar/coach', { json: {}, onChunk() {} }), error =>
    error instanceof MobileRequestError && error.code === 'AI_QUOTA_EXCEEDED' && error.status === 429);

  const session = memorySession();
  let invalid = 0;
  const expired = createEventStream({ session, onInvalidSession() { invalid += 1; },
    fetchImpl: reject(401, { error: 'x', code: 'MOBILE_SESSION_EXPIRED' }) });
  await assert.rejects(expired('/sidebar/coach', { json: {}, onChunk() {} }), { code: 'MOBILE_SESSION_EXPIRED' });
  assert.equal(session.read(), null);
  assert.equal(invalid, 1);

  const hanging = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  const controller = new AbortController();
  const stopped = createEventStream({ session: memorySession(), onInvalidSession() {}, fetchImpl: hanging })('/sidebar/coach',
    { json: {}, signal: controller.signal, onChunk() {} });
  controller.abort();
  await assert.rejects(stopped, { code: 'PAGE_LEFT' });

  const idle = createEventStream({ session: memorySession(), onInvalidSession() {}, fetchImpl: hanging, idleMs: 20, firstByteMs: 20 });
  await assert.rejects(idle('/sidebar/coach', { json: {}, onChunk() {} }), { code: 'REQUEST_TIMEOUT' });
});

test('普通请求支持 multipart body，不覆盖浏览器的 content-type', async () => {
  let seen;
  const request = createApi({ session: memorySession(), onInvalidSession() {}, fetchImpl: async (url, init) => {
    seen = init;
    return new Response('{"status":"committed"}', { status: 200 });
  } });
  const body = new FormData();
  body.append('images', new Blob(['x'], { type: 'image/png' }), 'a.png');
  await request('/customers/C1/screenshots', { method: 'POST', body });
  assert.equal(seen.body, body);
  assert.equal(seen.headers.get('content-type'), null);
});

function fakeWw({ entry = 'single_chat_tools', contact = { userId: 'wmC1' }, contactError, sendError } = {}) {
  const calls = { register: null, sent: [] };
  return {
    calls,
    register(options) { calls.register = options; },
    async getContext() { return { entry }; },
    async getCurExternalContact() { if (contactError) throw contactError; return contact; },
    async sendChatMessage(message) { if (sendError) throw sendError; calls.sent.push(message); },
  };
}

function signRequest() {
  const urls = [];
  const request = async path => {
    urls.push(new URLSearchParams(path.split('?')[1]).get('url'));
    return { corpId: 'wwcorp', agentId: '1000002', timestamp: 1700000000, nonceStr: 'n1', signature: 'sig-corp', agentSignature: 'sig-agent' };
  };
  return { urls, request };
}

test('企微桥接：用工作台签名注册应用身份并读取当前客户', async () => {
  assert.equal(signatureUrl('https://w.test/sales/m/sidebar?a=1&b=%20#x'), 'https://w.test/sales/m/sidebar?a=1&b=%20');
  const ww = fakeWw();
  const { urls, request } = signRequest();
  const href = 'https://w.test/sales/m/sidebar?from=tool#top';
  const bridge = await connectWecom({ ww, request, href });
  assert.deepEqual([bridge.corpId, bridge.externalId], ['wwcorp', 'wmC1']);
  const options = ww.calls.register;
  assert.equal(options.corpId, 'wwcorp');
  assert.equal(options.agentId, '1000002');
  assert.deepEqual(options.jsApiList, [...wecomApis]);
  assert.deepEqual(await options.getConfigSignature(href), { timestamp: 1700000000, nonceStr: 'n1', signature: 'sig-corp' });
  assert.deepEqual(await options.getAgentConfigSignature(href), { timestamp: 1700000000, nonceStr: 'n1', signature: 'sig-agent' });
  assert.deepEqual(urls, ['https://w.test/sales/m/sidebar?from=tool'], '同一地址只签一次');
  await bridge.sendText('您好');
  assert.deepEqual(ww.calls.sent, [{ msgtype: 'text', text: { content: '您好' } }]);
});

test('企微桥接：群聊、无联系人上下文、无权限与发送失败给出中文原因', async () => {
  await assert.rejects(connectWecom({ ww: fakeWw({ entry: 'group_chat_tools' }), ...signRequest(), href: 'https://w.test/sales/m/sidebar' }),
    { code: 'GROUP_CHAT' });
  await assert.rejects(connectWecom({ ww: fakeWw({ entry: 'normal' }), ...signRequest(), href: 'https://w.test/sales/m/sidebar' }),
    { code: 'NO_CONTACT_CONTEXT' });
  await assert.rejects(connectWecom({ ww: fakeWw({ contactError: { errMsg: 'getCurExternalContact:fail no permission' } }),
    ...signRequest(), href: 'https://w.test/sales/m/sidebar' }), { code: 'NO_PERMISSION' });
  const bridge = await connectWecom({ ww: fakeWw({ sendError: { errMsg: 'sendChatMessage:fail cancel' } }), ...signRequest(),
    href: 'https://w.test/sales/m/sidebar' });
  await assert.rejects(bridge.sendText('x'), { code: 'WECOM_CALL_FAILED', message: '发送失败：sendChatMessage:fail cancel' });
  assert.equal(wecomFailure({ errMsg: 'x:fail invalid signature' }).code, 'CONFIG_FAILED');

  // 客户资料页入口不提供直接发送能力。
  const profileBridge = await connectWecom({ ww: fakeWw({ entry: 'contact_profile' }), ...signRequest(), href: 'https://w.test/sales/m/sidebar' });
  assert.equal(profileBridge.sendText, null);

  // 发送前复核当前外部联系人：切换客户后拒绝发送，不调用 sendChatMessage。
  let activeUser = 'wmC1';
  const switchedWw = fakeWw();
  switchedWw.getCurExternalContact = async () => ({ userId: activeUser });
  const guardedBridge = await connectWecom({ ww: switchedWw, ...signRequest(), href: 'https://w.test/sales/m/sidebar' });
  activeUser = 'wmC2';
  await assert.rejects(guardedBridge.sendText('发给 A 的草稿'), { code: 'CONTACT_CHANGED' });
  assert.deepEqual(switchedWw.calls.sent, []);
});

test('入口：客户详情可进 AI 军师（按客户 ID），列表和侧栏不再有朋友圈入口', async () => {
  const { parseRoute } = await import('../mobile-client/src/router.js');
  const { readFileSync } = await import('node:fs');
  assert.equal(parseRoute('/sales/m/c/C1/coach'), 'coach');
  assert.equal(parseRoute('/sales/m/c/C1/coach/x'), 'missing');
  const read = name => readFileSync(new URL('../mobile-client/src/' + name, import.meta.url), 'utf8');
  // 详情底栏有「问 AI 军师」，链接到 /c/:id/coach。
  assert.match(read('pages/customer.js'), /actionLink\('问 AI 军师', homePath \+ 'c\/' \+ encodeURIComponent\(id\) \+ '\/coach', true\)/);
  // 军师页按客户 ID 读详情，不走企微识别；没有发到聊天。
  const sidebar = read('pages/sidebar.js');
  assert.match(sidebar, /if \(customerId\) \{\s*bridge = \{ sendText: null \};\s*detail = await request\('\/customers\/' \+ encodeURIComponent\(customerId\)/);
  // 朋友圈已下线，各页面都不留入口；对话模块不得用 innerHTML 拼接内容。
  for (const page of ['pages/customers.js', 'pages/customer.js', 'pages/sidebar.js', 'pages/coach-chat.js', 'pages/coach-page.js', 'pages/coach-sheets.js']) {
    const code = read(page).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /朋友圈|发圈|homePath \+ 'moments'/, page);
    assert.doesNotMatch(code, /\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML/, page + ' 不得用 innerHTML 拼接内容');
  }
  // 客户列表顶部有通用 AI 军师入口（/sales/m/coach），且老板会话在 main.js 被拦截。
  assert.match(read('pages/customers.js'), /actionLink\('AI 军师', homePath \+ 'coach'\)/);
  assert.match(read('main.js'), /\['coachHome', 'coach', 'sidebar'\]\.includes\(route\)/);
  // 从详情进入时记录来源，返回用 history.back() 保留详情页位置。
  assert.match(read('router.js'), /from === 'customer' && path === location\.pathname \+ '\/coach'\) state = \{ fromCustomerDetail: true \}/);
});
