import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi, createEventStream } from '../mobile-client/src/api.js';
import { screenshotSelectionError } from '../mobile-client/src/coach-logic.js';
import { streamRevocation } from '../mobile-client/src/errors.js';
import { createEvidenceList, hasWeComEvidence } from '../mobile-client/src/evidence-logic.js';
import { createSession, exchangeCode, sessionKey } from '../mobile-client/src/session.js';

// PR #44 审计修复的行为用例：会话、换码、流内撤权、聊天记录并发、流式超时、截图校验。

const saved = token => ({ token, expiresAt: 2000, sessionKind: 'sales_wecom', person: { id: 's1', name: '小陈' } });
const tokenA = 'dsh_m_' + 'a'.repeat(43), tokenB = 'dsh_m_' + 'b'.repeat(43);

function memoryStorage() {
  const values = new Map();
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('流内撤权：会话级清会话，客户级清页面，其余不处理', () => {
  for (const code of ['MOBILE_SESSION_EXPIRED', 'MOBILE_SESSION_INVALID', 'MOBILE_ACCESS_REVOKED', 'MOBILE_SALES_REVOKED', 'MOBILE_BINDING_REVOKED']) {
    assert.equal(streamRevocation(code), 'session', code);
  }
  assert.equal(streamRevocation('CUSTOMER_ACCESS_REVOKED'), 'customer');
  assert.equal(streamRevocation('CUSTOMER_NOT_FOUND'), 'customer');
  for (const code of ['AI_TIMEOUT', 'MOBILE_SCOPE_FORBIDDEN', 'PAGE_LEFT', undefined, null]) assert.equal(streamRevocation(code), null, String(code));
});

test('请求和军师流可绑定发起时的令牌，不读到另一页刚换的会话', async () => {
  const storage = memoryStorage();
  const session = createSession(storage, () => 1000);
  session.save(saved(tokenB));
  const seen = [];
  const fetchImpl = async (path, init) => { seen.push(init.headers.get('authorization')); return new Response(null, { status: 204 }); };
  await createApi({ session, onInvalidSession() {}, fetchImpl })('/auth/logout', { method: 'POST', json: {}, token: tokenA });
  await createEventStream({ session, onInvalidSession() {}, fetchImpl: async (path, init) => {
    seen.push(init.headers.get('authorization'));
    return new Response(new ReadableStream({ start(controller) { controller.close(); } }));
  } })('/sidebar/coach', { json: {}, token: tokenA, onChunk() {} });
  assert.deepEqual(seen, ['Bearer ' + tokenA, 'Bearer ' + tokenA]);
});

test('退出登录发送 JSON 空体，网关不会以 415 拒绝', async () => {
  const storage = memoryStorage();
  const session = createSession(storage, () => 1000);
  session.save(saved(tokenA));
  let seen;
  const request = createApi({ session, onInvalidSession() {}, fetchImpl: async (path, init) => { seen = init; return new Response(null, { status: 204 }); } });
  await request('/auth/logout', { method: 'POST', json: {} });
  assert.equal(seen.headers.get('content-type'), 'application/json');
  assert.equal(seen.body, '{}');
});

test('换码失败：地址里的 code 先被拿掉；已保存的会话一律不动（可能是另一页用同一链接刚登录的）', async () => {
  // 另一页在换码开始前已登录（tokenA 就是它的）、或在请求期间登录（tokenB），失败都不能删掉。
  for (const [otherTabSaves, expected] of [[false, tokenA], [true, tokenB]]) {
    const storage = memoryStorage();
    const session = createSession(storage, () => 1000);
    session.save(saved(tokenA));
    const url = new URL('https://m.test/sales/m/?code=used#x');
    const replaced = [];
    const history = { state: null, replaceState: (...args) => replaced.push(args) };
    const request = async () => {
      // 请求期间地址已经没有 code，刷新不会再提交。
      assert.deepEqual(replaced, [[null, '', '/sales/m/#x']]);
      if (otherTabSaves) storage.setItem(sessionKey, JSON.stringify(saved(tokenB)));
      throw Object.assign(new Error('登录码已使用'), { code: 'MOBILE_CODE_USED' });
    };
    await assert.rejects(exchangeCode({ url, request, session, history }), { code: 'MOBILE_CODE_USED' });
    assert.equal(session.read()?.token ?? null, expected);
  }
});

test('浏览器存储不可用：读写给出 STORAGE_UNAVAILABLE，清除不抛错', () => {
  const broken = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('QuotaExceeded'); }, removeItem() { throw new Error('SecurityError'); } };
  const session = createSession(broken, () => 1000);
  assert.throws(() => session.read(), { code: 'STORAGE_UNAVAILABLE' });
  assert.throws(() => session.save(saved(tokenA)), { code: 'STORAGE_UNAVAILABLE' });
  assert.doesNotThrow(() => session.clear());
  // 写满和被禁用分开提示。
  const full = createSession({ getItem: () => null, setItem() { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); }, removeItem() {} }, () => 1000);
  assert.throws(() => full.save(saved(tokenA)), error => error.code === 'STORAGE_UNAVAILABLE' && error.full === true && /已满/.test(error.message));
});

test('聊天记录：加载中再次调用拿到同一个结果，重绘后的面板也能等到数据', async () => {
  let count = 0, release;
  const list = createEvidenceList(() => { count += 1; return new Promise(resolve => { release = resolve; }); }, 'WECOM-' + 'a'.repeat(24));
  const first = list.load();
  const second = list.load();
  assert.equal(first, second);
  assert.equal(list.state.loading, true);
  release({ messages: [{ id: 1, content: '你好' }], nextCursor: null, coverage: 'covered' });
  const state = await second;
  assert.equal(count, 1);
  assert.equal(state.loaded, true);
  assert.deepEqual(state.messages.map(row => row.id), [1]);
  // 末页之后不再请求。
  await list.load();
  assert.equal(count, 1);
});

test('工作台聊天证据入口只接受企微或手动客资的完整编号', () => {
  for (const prefix of ['WECOM-', 'MANUAL-']) {
    assert.equal(hasWeComEvidence(prefix + '0123456789abcdef01234567'), true);
    for (const suffix of ['a'.repeat(23), 'b'.repeat(25), 'A'.repeat(24), 'z'.repeat(24)]) {
      assert.equal(hasWeComEvidence(prefix + suffix), false);
    }
  }
  for (const id of ['local-wecom-1', 'C1', 'WECOM-XYZ', 'WECOM-' + 'A'.repeat(24), '', undefined]) assert.equal(hasWeComEvidence(id), false, String(id));
});

test('军师流：首字节前按 firstByteMs 等待，之后按 idleMs 判断断流', async () => {
  const session = { read: () => saved(tokenA) };
  // 首字节前超过 idleMs 但未超过 firstByteMs：不判超时。
  // 模拟服务端：客户端一旦中止就拒绝，错误地提前超时会让用例失败。
  const slowStart = async (url, init) => {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 60);
      init.signal.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('aborted')); });
    });
    return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(': ok\n\n')); controller.close(); } }));
  };
  const chunks = [];
  await createEventStream({ session, onInvalidSession() {}, fetchImpl: slowStart, idleMs: 20, firstByteMs: 500 })('/sidebar/coach',
    { json: {}, onChunk: chunk => chunks.push(chunk) });
  assert.deepEqual(chunks, [': ok\n\n']);
  // 收到首块后长时间没有数据：按 idleMs 断开。
  const stalls = async (url, init) => new Response(new ReadableStream({ start(controller) {
    controller.enqueue(new TextEncoder().encode(': ok\n\n'));
    init.signal.addEventListener('abort', () => controller.error(new Error('aborted')));
  } }));
  const started = Date.now();
  await assert.rejects(createEventStream({ session, onInvalidSession() {}, fetchImpl: stalls, idleMs: 30, firstByteMs: 5000 })('/sidebar/coach',
    { json: {}, onChunk() {} }), { code: 'REQUEST_TIMEOUT' });
  assert.ok(Date.now() - started < 2000);
});

test('截图校验：空 MIME 交给服务端识别，HEIC 拦下；原图按 30 MiB 校验，整包预算单算', () => {
  const file = (size, type = 'image/png') => ({ size, type });
  assert.equal(screenshotSelectionError([file(1, '')]), null);
  assert.match(screenshotSelectionError([file(1, 'image/heic')]), /JPG/);
  const MB = 1024 * 1024;
  // 整包现在有 64 MiB，30 MiB 只约束整图的总字节数。
  assert.equal(screenshotSelectionError([file(10 * MB), file(10 * MB), file(10 * MB)]), null);
  assert.match(screenshotSelectionError([file(10 * MB), file(10 * MB), file(10 * MB), file(1)]), /30 MB/);
  assert.equal(screenshotSelectionError([file(10 * MB), file(10 * MB), file(9 * MB)]), null);
  // 离上限只差几 KB 的请求不应被误拦。
  assert.equal(screenshotSelectionError([file(10 * MB), file(10 * MB), file(10 * MB - 4096)]), null);
});

test('飞书内置浏览器识别：飞书、Lark 的手机与桌面 UA 为真，企微与普通浏览器为假', async () => {
  const { inFeishuClient } = await import('../mobile-client/src/router.js');
  for (const ua of [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Lark/7.20.1 LarkLocale/zh_CN ChannelName/Feishu',
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36 Lark/7.21.0 LarkLocale/zh_CN',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 Lark/7.20.5 Feishu/7.20.5',
  ]) assert.equal(inFeishuClient(ua), true, ua);
  for (const ua of [
    'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 wxwork/4.1.20 MicroMessenger/7.0.1',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36',
    'Mozilla/5.0 Clarkson/1.0', '', undefined,
  ]) assert.equal(inFeishuClient(ua), false, String(ua));
});
