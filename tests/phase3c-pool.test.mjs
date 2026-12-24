import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { createHarnessPool } from '../deploy/linux/office-gateway.mjs';

const identity = id => ({ personId:'P-' + id, plugins:['sales'], isAdmin:false });

async function setup(t, { maxInstances = 2, prepare, onExchange, startupTimeoutMs = 3000 } = {}) {
  const children = [];
  const local = http.createServer((req, res) => {
    if (onExchange) return onExchange(req, res);
    res.setHeader('set-cookie', 'dsh-auth-fixture=local; HttpOnly');
    res.end();
  });
  await new Promise((done, fail) => local.once('error', fail).listen(0, '127.0.0.1', done));
  const pool = createHarnessPool({
    coreUrl:'http://127.0.0.1', maxInstances, startupTimeoutMs, env:{}, logger:{log() {}},
    async prepareProfileImpl() {
      await prepare?.();
      return { dshHome:'synthetic', workspace:'synthetic' };
    },
    spawnImpl() {
      const child = Object.assign(new EventEmitter(), { stdout:new EventEmitter(), exitCode:null, killed:false });
      child.kill = () => {
        child.killed = true;
        child.exitCode = 0;
        child.emit('exit', 0);
      };
      children.push(child);
      process.nextTick(() => child.stdout.emit('data', 'http://127.0.0.1:' + local.address().port + '/?token=fixture'));
      return child;
    },
  });
  t.after(() => { pool.shutdown(); local.closeAllConnections(); local.close(); });
  return { pool, children };
}

test('3C 多人同时回退时正在启动的个人实例也计入上限，同员工的两个窗口复用同一启动', async t => {
  const gate = Promise.withResolvers();
  const { pool, children } = await setup(t, { prepare:() => gate.promise });
  const replies = Promise.allSettled(['a','a','b','c'].map(id => pool.ensure(identity(id))));
  const pending = pool.stats().starting;
  gate.resolve();
  const [a, same, b, extra] = await replies;
  assert.equal(pending, 2);
  assert.equal(children.length, 2);
  assert.equal(a.status, 'fulfilled');
  assert.equal(b.status, 'fulfilled');
  assert.equal(same.value, a.value);
  assert.equal(extra.reason?.code, 'HARNESS_POOL_BUSY');
  assert.equal(pool.stats().active, 2);
  assert.equal(pool.stats().starting, 0);
  assert.equal(await pool.ensure(identity('b')), b.value);
  await pool.ensure(identity('c'));
  assert.equal(pool.stats().active, 2);
  assert.equal(children.filter(row => !row.killed).length, 2);
});

test('3C 个人实例换票异常后释放子进程和启动位置，下一次可以重新启动', async t => {
  let attempt = 0;
  const { pool, children } = await setup(t, { onExchange(_req, res) {
    if (attempt++) res.setHeader('set-cookie','dsh-auth-fixture=local; HttpOnly');
    res.end();
  } });
  await assert.rejects(pool.ensure(identity('retry')), /cookie/);
  assert.ok(children[0].killed);
  assert.equal(pool.stats().starting, 0);
  assert.equal(pool.stats().active, 0);
  await pool.ensure(identity('retry'));
  assert.equal(children.length, 2);
});

test('3C 回退容量已满时不能为第二名员工中断前一名员工的在途写入', async t => {
  const { pool, children } = await setup(t, { maxInstances:1 });
  const original = await pool.ensure(identity('first'));
  const uploads = [new EventEmitter(), new EventEmitter()];
  for (const req of uploads) pool.trackWrite(original, req);
  uploads[0].emit('close');
  await assert.rejects(pool.ensure(identity('second')), { code:'HARNESS_POOL_BUSY' });
  assert.equal(children[0].killed, false);
  assert.equal(pool.stats().starting, 0);
  uploads[1].emit('close');
  await pool.ensure(identity('second'));
  assert.equal(children[0].killed, true);
  assert.deepEqual(pool.stats().users, ['P-second']);
});

test('3C 个人实例换票无响应也受启动时限约束，失败后可重试', { timeout:4000 }, async t => {
  const { pool, children } = await setup(t, { startupTimeoutMs:250, onExchange() {} });
  await assert.rejects(pool.ensure(identity('timeout')), { name:'AbortError' });
  assert.equal(children[0].killed, true);
  assert.equal(pool.stats().active, 0);
  assert.equal(pool.stats().starting, 0);
});

test('3C 关闭期间尚在准备的原入口不会在关闭后创建新进程', async t => {
  const gate = Promise.withResolvers();
  const { pool, children } = await setup(t, { prepare:() => gate.promise });
  const pending = pool.ensure(identity('moving'));
  pool.shutdown();
  gate.resolve();
  await assert.rejects(pending);
  assert.equal(children.length, 0);
  assert.equal(pool.stats().active, 0);
  assert.equal(pool.stats().starting, 0);
});

test('3C 关闭期间中止卡住的个人实例换票', async t => {
  const request = Promise.withResolvers();
  const { pool, children } = await setup(t, { onExchange(_req, res) { request.resolve(res); } });
  const pending = pool.ensure(identity('waiting'));
  const response = await request.promise;
  pool.shutdown();
  const closed = children[0].killed;
  response.end();
  await assert.rejects(pending);
  assert.equal(closed, true);
  assert.equal(pool.stats().starting, 0);
});
