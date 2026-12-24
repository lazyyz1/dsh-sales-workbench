import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createOfficeGateway } from '../deploy/linux/office-gateway.mjs';

const origin = 'https://recovery.invalid';
const session = '/internal/office-session';
const board = '/api/boss-board/v1/summary';
const sales = '/sales/team-api/customers?view=bootstrap';
const cookie = 'sales_workbench=synthetic';
const grant = { personId: 'P-fixture', tenantId: 'fixture', desktopVerified: true, pcVerified: true,
  pluginRoles: { sales: 'sales', boss: 'boss' }, explicitBoard: true };

function send(res, data, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
}

async function listen(server) {
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + server.address().port;
}

async function within(promise, label, ms = 3000) {
  const deadline = Promise.withResolvers();
  const timer = setTimeout(() => deadline.reject(new Error(label)), ms);
  try { return await Promise.race([promise, deadline.promise]); }
  finally { clearTimeout(timer); }
}

// Real HTTP connections on both sides of the gateway, with controllable failures
// in place of the company session and business handlers. No external providers.
async function fixture(t) {
  const state = { reads: 0, sessions: 0, personal: 0, errors: [], handle: null };
  const core = createServer((req, res) => {
    if (req.url === session) state.sessions++;
    else state.reads++;
    if (state.handle?.(req, res)) return;
    if (req.url === session) return send(res, grant);
    if (req.url.startsWith('/internal/boss-board/summary')) {
      return send(res, { boardSummaryOnly: true, range: 'today', departments: [
        { department: 'sales', status: 'ok', metrics: [{ metricId: 'v2_new_customers', value: 7 }] },
      ] });
    }
    send(res, { ok: true });
  });
  const coreUrl = await listen(core);
  const gateway = createOfficeGateway({
    coreUrl, coreProxyToken: 'x'.repeat(40), publicHost: new URL(origin).host,
    standaloneSales: true, standaloneBossBoard: true, env: {},
    logger: { error: (...args) => state.errors.push(String(args[0])), warn() {} },
    pool: { ensure() { state.personal++; throw new Error('Unexpected fallback'); } },
  });
  t.after(async () => {
    for (const server of [gateway, core]) {
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    }
    assert.equal(state.personal, 0);
  });
  const base = await listen(gateway);
  state.fetch = (path, { headers, ...options } = {}) => fetch(base + path, {
    signal: AbortSignal.timeout(12000), redirect: 'manual', ...options, headers: { cookie, origin, ...headers },
  });
  return state;
}

for (const [name, path] of [['销售', sales], ['看板', board]]) {
  for (const stage of ['核验身份', '读取结果']) {
    test('3C ' + name + '在' + stage + '时关页会及时释放上游，恢复后重新验权', async t => {
      const f = await fixture(t);
      const waiting = Promise.withResolvers(), closed = Promise.withResolvers();
      f.handle = (req, res) => {
        if ((req.url === session) !== (stage === '核验身份')) return false;
        res.once('close', closed.resolve);
        waiting.resolve();
        // The summary gateway also needs to abort while reading a partial response body.
        if (stage === '读取结果' && path === board) res.write('{"boardSummaryOnly":');
        return true;
      };
      const controller = new AbortController();
      const cancelled = assert.rejects(f.fetch(path, { signal: controller.signal }), { name: 'AbortError' });
      await within(waiting.promise, '未进入待中断阶段');
      controller.abort();
      await cancelled;
      await within(closed.promise, '浏览器已退出，上游请求仍在等待');
      assert.equal(f.reads, stage === '核验身份' ? 0 : 1);
      f.handle = null;
      const response = await f.fetch(path);
      assert.equal(response.status, 200);
      await response.json();
      assert.equal(f.sessions, 2);
      assert.deepEqual(f.errors, []);
    });
  }
}

test('3C 军师流在客户端关页后解除上游订阅，下一次请求正常', async t => {
  const f = await fixture(t), closed = Promise.withResolvers();
  f.handle = (req, res) => {
    if (req.url !== '/sales/m-api/coach/chat') return false;
    req.resume();
    res.once('close', closed.resolve);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('event: status\ndata: {}\n\n');
    return true;
  };
  const response = await f.fetch('/sales/m-api/coach/chat', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer dsh_m_' + 'a'.repeat(43) },
    body: '{}',
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-accel-buffering'), 'no');
  const reader = response.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /event: status/);
  await reader.cancel();
  await within(closed.promise, '客户端取消后军师流未结束');
  await setImmediate();
  assert.deepEqual(f.errors, []);
  assert.deepEqual(await (await f.fetch(sales)).json(), { ok: true });
});

test('3C 核心断连、恢复、撤权及汇总格式异常均不会退回个人实例或返回旧数据', async t => {
  const f = await fixture(t);
  for (const path of [sales, board]) {
    const good = await f.fetch(path);
    assert.equal(good.status, 200);
    await good.json();
    const before = f.reads;
    f.handle = (_req, res) => { res.destroy(); return true; };
    assert.equal((await f.fetch(path)).status, 503);
    f.handle = (_req, res) => { send(res, {}, 401); return true; };
    assert.equal((await f.fetch(path)).status, 401);
    assert.equal(f.reads, before);
    f.handle = (req, res) => {
      if (req.url === session) return false;
      res.destroy();
      return true;
    };
    const unavailable = await f.fetch(path);
    assert.equal(unavailable.status, 503);
    assert.doesNotMatch(await unavailable.text(), /"metrics"|"ok":true/);
    f.handle = null;
    const recovered = await f.fetch(path);
    assert.equal(recovered.status, 200);
    await recovered.json();
  }
  f.handle = (req, res) => {
    if (req.url === session) return false;
    send(res, { customerId: 'fixture-private', departments: [] });
    return true;
  };
  const bad = await f.fetch(board);
  assert.equal(bad.status, 503);
  assert.doesNotMatch(await bad.text(), /fixture-private/);
});

test('3C 业务提交已送达后连接中断，网关不会重试或自动切换写入路径', async t => {
  const f = await fixture(t);
  let deliveries = 0;
  f.handle = (req, res) => {
    if (req.url !== '/sales/team-api/daily') return false;
    req.once('end', () => { deliveries++; res.destroy(); });
    req.resume();
    return true;
  };
  const response = await f.fetch('/sales/team-api/daily', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"requestId":"synthetic"}',
  });
  assert.equal(response.status, 503);
  await response.json();
  assert.equal(deliveries, 1);
  assert.deepEqual(await (await f.fetch(sales)).json(), { ok: true });
  assert.equal(deliveries, 1);
});

test('3C 关闭提交页不会撤回已送达的团队写入，也不会再次投递', async t => {
  const f = await fixture(t);
  const delivered = Promise.withResolvers(), settled = Promise.withResolvers();
  f.handle = (req, res) => {
    if (req.url !== '/sales/team-api/daily') return false;
    req.once('end', () => delivered.resolve(res));
    res.once('finish', () => settled.resolve('finished'));
    res.once('close', () => settled.resolve('closed'));
    req.resume();
    return true;
  };
  const controller = new AbortController();
  const cancelled = assert.rejects(f.fetch('/sales/team-api/daily', {
    signal: controller.signal, method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  }), { name: 'AbortError' });
  const pending = await within(delivered.promise, '提交未送达');
  controller.abort();
  await cancelled;
  // A second request can complete while the first write is settling.
  assert.deepEqual(await (await f.fetch(sales)).json(), { ok: true });
  send(pending, { ok: true });
  assert.equal(await within(settled.promise, '原写入未完成'), 'finished');
  assert.equal(f.reads, 2);
});

test('3C 看板汇总超过响应时限后释放连接，不拖住并行销售读取', async t => {
  const f = await fixture(t);
  const started = Promise.withResolvers(), closed = Promise.withResolvers();
  f.handle = (req, res) => {
    if (!req.url.startsWith('/internal/boss-board/summary')) return false;
    res.once('close', closed.resolve);
    res.write('{"boardSummaryOnly":true,');
    started.resolve();
    return true;
  };
  const summary = f.fetch(board);
  await within(started.promise, '未收到看板请求');
  assert.deepEqual(await (await f.fetch(sales)).json(), { ok: true });
  const timedOut = await summary;
  assert.equal(timedOut.status, 503);
  assert.doesNotMatch(await timedOut.text(), /boardSummaryOnly/);
  await within(closed.promise, '超时后仍在等待看板正文');
  f.handle = null;
  const data = await (await f.fetch(board)).json();
  assert.equal(data.departments[0].metrics[0].value, 7);
});
