import test from 'node:test';
import assert from 'node:assert/strict';
import { createShotJobs, shotJobs, shotProgressText } from '../mobile-client/src/shot-jobs.js';
import { errorMessageFor } from '../mobile-client/src/errors.js';
import { shotJobStrip } from '../mobile-client/src/pages/screenshot-import.js';
import { setupRichDom } from './fixtures/mobile-dom.mjs';

const flush = () => new Promise(resolve => setImmediate(resolve));

function harness() {
  const timers = [];
  let hidden = false;
  const store = createShotJobs({
    schedule: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    cancel: id => { if (id) timers[id - 1].cancelled = true; },
    isHidden: () => hidden,
  });
  const live = () => timers.filter(timer => !timer.cancelled);
  return { store, timers, live, hide: value => { hidden = value; } };
}

test('截图识别状态：有识别中的批次 3 秒查一次，空闲 30 秒，后台 60 秒；没人看时不查', async () => {
  const { store, live, hide } = harness();
  let reply = { items: [{ pendingBatchId: 'b1', customerId: 'c1', status: 'recognizing' }] };
  const calls = [];
  store.bind(async path => { calls.push(path); return reply; });
  store.start();
  await flush();
  assert.deepEqual(calls, ['/screenshot-jobs'], '开始时查一次');
  assert.equal(live().length, 0, '没有订阅者时不安排下一次');
  const seen = [];
  const stop = store.subscribe(items => seen.push(items.length));
  store.kick();
  await flush();
  assert.equal(calls.at(-1), '/screenshot-jobs');
  assert.equal(live().at(-1).ms, 3000);
  reply = { items: [{ pendingBatchId: 'b1', customerId: 'c1', status: 'pending_confirmation' }] };
  await store.kick();
  await flush();
  assert.equal(live().at(-1).ms, 30000);
  hide(true);
  await store.kick();
  await flush();
  assert.equal(live().at(-1).ms, 60000);
  stop();
  assert.equal(live().length, 0, '最后一个订阅者离开后停止轮询');
  assert.ok(seen.length >= 3);
});

test('同会话重新订阅仅调用 start 即恢复定时查询，403 后重新订阅仍暂停', async () => {
  const { store, live } = harness();
  let calls = 0;
  store.bind(async () => {
    if (++calls === 2) throw Object.assign(new Error('forbidden'), { status: 403 });
    return { items: [{ pendingBatchId: 'b', status: 'recognizing' }] };
  });
  const first = store.subscribe(() => {});
  store.start();
  await flush();
  assert.equal(live().length, 1);
  first();
  assert.equal(live().length, 0);
  const second = store.subscribe(() => {});
  store.start();
  assert.deepEqual(live().map(timer => timer.ms), [3000]);
  live()[0].fn();
  await flush();
  assert.equal(calls, 2);
  assert.equal(live().length, 0);
  second();
  const third = store.subscribe(() => {});
  store.start();
  store.wake();
  await flush();
  assert.equal(calls, 2);
  assert.equal(live().length, 0);
  third();
});

test('原型键作为错误码或识别阶段时，截图状态条和军师提示使用各自的中文兜底', async t => {
  setupRichDom(t);
  assert.equal(errorMessageFor('UNAUTHORIZED', '未知'), '请登录后再操作。');
  for (const code of ['constructor', 'toString', '__proto__']) {
    assert.equal(shotProgressText({ phase: code }), '识别中');
    const fallback = '登录或权限已变更，请重新打开军师。';
    assert.equal(errorMessageFor(code, fallback), fallback);
    const controller = new AbortController();
    const batch = { customerId: 'customer', pendingBatchId: 'batch' };
    let items = [{ ...batch, status: 'recognizing' }];
    shotJobs.bind(async () => ({ items }));
    try {
      const { root } = shotJobStrip({ customerId: batch.customerId, signal: controller.signal,
        request: async () => ({ items: [{ ...batch, status: 'failed', code }] }) });
      await flush();
      items = [];
      await shotJobs.kick();
      await flush();
      assert.match(root.textContent, /截图识别没有成功：请换清晰的截图重新上传/);
    } finally {
      controller.abort();
      shotJobs.bind(null);
    }
  }
});

test('截图识别状态：会话无权查询时停下，上传后再试；换账号清空原图和状态', async () => {
  const { store, live } = harness();
  let deny = true;
  store.bind(async () => {
    if (deny) throw Object.assign(new Error('forbidden'), { status: 403 });
    return { items: [{ pendingBatchId: 'b2', customerId: 'c2', status: 'recognizing' }] };
  });
  const stop = store.subscribe(() => {});
  store.start();
  await flush(); await flush();
  assert.equal(live().length, 0, '403 后不再定时查询');
  deny = false;
  await store.kick();
  await flush();
  assert.equal(store.items().length, 1);
  store.originals.set('b2', ['file']);
  store.originals.set('gone', ['file']);
  await store.kick();
  assert.deepEqual([...store.originals.keys()], ['b2'], '不在列表里的批次原图随即释放');
  store.want('b2');
  store.bind(null);
  assert.equal(store.items().length, 0);
  assert.equal(store.originals.size, 0);
  assert.equal(store.want(), '');
  stop();
});

test('删除手动客资立即移除该户截图与待核对入口，旧轮询不复活，保留其他客户原图', async () => {
  const { store } = harness();
  const deleted = { customerId: 'MANUAL-' + 'a'.repeat(24), pendingBatchId: 'old' };
  const keep = { customerId: 'other', pendingBatchId: 'keep' };
  const pending = Promise.withResolvers();
  let calls = 0;
  store.bind(async () => [null, { items: [deleted, keep] }, pending.promise, { items: [keep] }][++calls]);
  await store.kick();
  store.want('old');
  for (const key of ['old', 'keep', 'uploading']) store.originals.set(key, ['file']);
  const request = store.kick();
  store.forgetCustomer(deleted.customerId);
  assert.deepEqual(store.items(), [keep]);
  assert.equal(store.want(), '');
  assert.deepEqual([...store.originals.keys()], ['keep', 'uploading']);
  pending.resolve({ items: [deleted, keep] });
  await request;
  assert.equal(calls, 3);
  assert.deepEqual(store.items(), [keep]);
});

test('旧轮询不能清掉刚上传的原图，多个催刷新合并成一次新请求', async () => {
  const {store}=harness();
  const old=Promise.withResolvers();
  let calls=0;
  store.bind(async()=>++calls===1?old.promise:{items:[{pendingBatchId:'new',status:'recognizing'}]});
  store.start();
  store.originals.set('new',['file']);
  const updated=store.kick();
  void store.kick();
  old.resolve({items:[]});
  await updated;
  assert.equal(calls,2);
  assert.equal(store.items()[0].pendingBatchId,'new');
  assert.equal(store.originals.has('new'),true);
});

test('切换员工复用请求函数时，迟到的旧会话响应不会覆盖新员工状态', async () => {
  const {store}=harness();
  const old=Promise.withResolvers();
  let calls=0;
  const request=async()=>++calls===1?old.promise:{items:[{pendingBatchId:'current'}]};
  store.bind(request);
  store.start();
  store.bind(null);
  store.bind(request);
  await store.kick();
  old.resolve({items:[{pendingBatchId:'former'}]});
  await flush();
  assert.deepEqual(store.items(),[{pendingBatchId:'current'}]);
});

test('截图识别进度：切了段的显示已识别几段，没切的只说排队、识别中或重试', async () => {
  assert.equal(shotProgressText({ phase: 'queued', progress: { total: 7, completed: 0 } }), '排队中');
  assert.equal(shotProgressText({ phase: 'running', progress: { total: 7, completed: 3 } }), '已识别 3/7 段');
  assert.equal(shotProgressText({ phase: 'running', progress: { total: 1, completed: 0 } }), '识别中');
  assert.equal(shotProgressText({ phase: 'retrying', progress: { total: 4, completed: 9 } }), '识别出错，稍后自动重试（已识别 4/4 段）');
});
