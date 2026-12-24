import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import { createHarnessPool, createOfficeGateway } from '../deploy/linux/office-gateway.mjs';
import { normalizeStandaloneRollout } from '../deploy/linux/standalone-rollout.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';

const entry = '/?sales-entry=workbench';
const frame = '/sales/team?desktop=1&standalone=1';
const boot = '/sales/team-api/customers?view=bootstrap';
const board = '/boss-board';
const summary = '/api/boss-board/v1/summary';
const tenantId = 'synthetic-sales';
const marker = id => ({headers:{'x-sales-employee-id':id}});
const listen = async server => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
const stop = server => new Promise(resolve => {
  server.close(resolve);
  server.closeAllConnections();
});

async function setup(t, options = {}) {
  const calls = [];
  let selection = { tenantId };
  const f = await createSalesFixture(t, {
    standaloneBossBoard:true,
    standaloneRollout:() => selection,
    async createPool() {
      const legacy = http.createServer((_req, res) => res.end('legacy'));
      const port = await listen(legacy);
      return {
        ensure(identity) {
          calls.push(identity.personId);
          return { port, authCookie:'mock=local' };
        },
        stats:() => ({}),
        shutdown:() => stop(legacy),
      };
    },
    ...options,
  });
  async function get(path, role, status = 200, opts) {
    const res = await f.send(path, role ? f.cookies[role] : '', undefined, opts);
    const text = await res.text();
    assert.equal(res.status,status,path + ' (' + role + ')');
    return text;
  }
  return { ...f, get, calls, select: value => { selection = value; } };
}

test('3C 名单逐人分流同一网关的页面、资源与业务请求，未授权员工不会因入选而获权', async t => {
  const f = await setup(t);
  const {seller, peer, boss, none} = f.people;
  f.select({ tenantId, sales:[seller,none], boss:[boss,seller] });
  const paths = [entry,'/sales/team-static/sales-team.js',boot];
  const results = await Promise.all(paths.flatMap(path => [f.get(path,'seller'),f.get(path,'peer')]));
  assert.match(results[0], /standalone\.js/);
  assert.match(results[2], /createOfficeFrame/);
  assert.equal(JSON.parse(results[4]).person.id,seller);
  assert.deepEqual([results[1],results[3],results[5]], ['legacy','legacy','legacy']);
  assert.deepEqual(f.calls,[peer,peer,peer]);
  assert.match(await f.get(frame,'seller'),/sales-team\.js/);
  const ticket = await f.issue(f.cookies.seller);
  const checks = f.stats.checks;
  const mine = await f.get('/sales/m-api/customers','seller',200,{ ...ticket, ...marker(seller) });
  assert.equal(f.stats.checks,checks+1,'guarded API calls need exactly one live desktop check');
  assert.ok(JSON.parse(mine).items.some(c=>c.id===f.ids.mine));
  const other = await f.issue(f.cookieFor('seller'));
  await f.get('/sales/m-api/customers','seller',403,{...other,...marker(seller)});
  await f.get('/sales/m-api/customers','seller',401,marker(seller));
  await f.get(entry,'none',403);
  await f.get(board,'seller',403);
  assert.match(await f.get(board,'boss'),/summary\.js/);
  assert.equal(JSON.parse(await f.get(summary,'boss')).boardSummaryOnly,true);
  await f.get(summary,null,401);
  await f.get(entry,null,302);
  assert.equal(f.calls.length,3);
  f.select({tenantId:'different', sales:[seller], boss:[boss]});
  assert.equal(await f.get(entry,'seller'),'legacy');
  assert.equal(await f.get(board,'boss'),'legacy');
  assert.deepEqual(f.calls.slice(-2),[seller,boss]);
  assert.equal(f.stats.external,0);
});

test('3C 同一员工独立切换销售和看板；旧框架页面、派生票及交接写请求不会落回个人实例', async t => {
  const f = await setup(t);
  const { seller, boss } = f.people;
  f.select({tenantId,sales:[seller]});
  assert.match(await f.get(entry,'seller'),/standalone\.js/);
  const { token } = await f.issue(f.cookies.seller);
  assert.equal(await f.get(board,'boss'),'legacy');
  await f.get(summary,'boss',404);
  f.select({tenantId,boss:[boss]});
  assert.match(await f.get(board,'boss'),/summary\.js/);
  const before = f.calls.length;
  for (const path of ['/sales/team-static/standalone.js','/sales/team-static/standalone.css'])
    await f.get(path,'seller',404);
  for (const path of [boot,frame]) {
    const data = JSON.parse(await f.get(path,'seller',403,marker(seller)));
    assert.equal(data.standaloneDisabled,true);
    assert.equal(data.code,'PLUGIN_DENIED');
  }
  const customerPath = '/sales/m-api/customers/'+f.ids.mine+'/quick-note';
  const version = f.storage.getCustomer(f.ids.mine).version;
  for (const path of [customerPath,'/office-api/wecom/transfers']) {
    const res = await f.send(path,f.cookies.seller,{version,idempotencyKey:'check',text:'unchanged'},
      {token,...marker(seller)});
    assert.equal(res.status,403);
    assert.equal((await res.json()).standaloneDisabled,true);
  }
  assert.equal(f.storage.getCustomer(f.ids.mine).version,version);
  const wrong = JSON.parse(await f.get(boot,'peer',403,marker(seller)));
  assert.equal(wrong.standaloneDisabled,undefined);
  assert.equal(f.calls.length,before);
  assert.equal(await f.get(entry,'seller'),'legacy');
  f.select({tenantId,sales:[seller],boss:[boss]});
  assert.match(await f.get(entry,'seller'),/standalone\.js/);
  assert.equal(f.stats.external,0);
});

test('3C 关闭总开关优先，失效名单不影响旧入口、未授权独立资源仍不可用',async t=>{
  const f = await setup(t,{standaloneSales:false,standaloneBossBoard:false,
    standaloneRollout:()=>{throw Error('closed');}});
  assert.equal(await f.get(entry,'seller'),'legacy');
  assert.equal(await f.get(board,'boss'),'legacy');
  await f.get(summary,'boss',404);
  await f.get(frame,'seller',403);
  await f.get('/sales/team-static/standalone.js','seller',404);
  assert.equal(f.calls.length,2);
});

test('3C 无法实时核对时停用试点分流，不采用旧缓存；名单异常不影响退出或其他办公接口',async t=>{
  const f = await setup(t);
  const {seller,boss} = f.people;
  const valid = {tenantId,sales:[seller],boss:[boss]};
  f.select(valid);
  await f.get('/office-healthz','seller');
  await f.get('/office-healthz','boss');
  f.offline(true);
  await f.get(entry,'seller',503);
  await f.get(board,'boss',503);
  f.offline(false);
  for(const item of [null,undefined,{}, {tenantId,sales:'P-secret'}, {tenantId,boss:['*']}, {tenantId,unknown:[]}]) {
    f.select(item);
    assert.doesNotMatch(await f.get(entry,'seller',503),/P-secret/);
    await f.get(board,'boss',503);
    await f.get('/office-api/me','seller');
  }
  f.select(valid);
  assert.match(await f.get(entry,'seller'),/standalone\.js/);
  assert.equal(f.calls.length,0);
  f.select(null);
  const legacyLogout = await f.send('/sales/team-api/logout',f.cookies.peer,{});
  assert.equal(legacyLogout.ok,true);
  const logout=await f.send('/office-api/logout',f.cookies.seller,{});
  assert.equal(logout.ok,true);
  await f.get(boot,'seller',401);
});

test('3C 名单严格校验且不能通过原对象变更，缺省模块不入选',()=>{
  const sample = { tenantId, sales:['P-first'] };
  const row = normalizeStandaloneRollout(sample);
  sample.sales.push('P-second');
  assert.deepEqual(row.sales,['P-first']);
  assert.deepEqual(row.boss,[]);
  for(const input of [{tenantId,sales:['P-first','P-first']},{tenantId:'*'},{tenantId,boss:['name']},
    {tenantId,extra:true},{tenantId,sales:null}]) assert.throws(()=>normalizeStandaloneRollout(input));
});

test('3C 员工实例和配置准备进程都不携带灰度名单或路径', async () => {
  const samples = [];
  const env = { DSH_OFFICE_STANDALONE_ROLLOUT:'private-inline', DSH_OFFICE_STANDALONE_ROLLOUT_FILE:'private-file' };
  const pool = createHarnessPool({
    coreUrl:'http://localhost', env, logger:{log(){}},
    prepareProfileImpl(options) {
      samples.push(options.env);
      return {dshHome:'fixture',workspace:'fixture'};
    },
    spawnImpl(_node,_args,options) {
      samples.push(options.env);
      const child = new EventEmitter();
      process.nextTick(()=>child.emit('exit',0));
      return child;
    },
  });
  try {
    await assert.rejects(pool.ensure({personId:'P-a',plugins:['sales']}),/exited before ready/);
    assert.equal(samples.length,2);
    for (const snapshot of samples) for (const key of Object.keys(env)) assert.ok(!Object.hasOwn(snapshot,key));
  } finally { pool.shutdown(); }
});

test('3C 原入口长连接遇到员工加入试点或名单不可核验时断开，未入选的人保持可用', async t => {
  const sockets = new Set();
  const legacy = http.createServer();
  legacy.on('upgrade', (_req, socket) => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
  });
  const port = await listen(legacy);
  let roster = {tenantId};
  const server = createOfficeGateway({
    coreUrl:'http://127.0.0.1:3093',coreProxyToken:'a'.repeat(48),sessionCheckIntervalMs:20,
    standaloneSales:true,standaloneRollout:()=>roster,
    fetchImpl:async (_url,opts)=>Response.json({
      personId: opts.headers.cookie.endsWith('one') ? 'P-one' : 'P-two',tenantId,pluginRoles:{sales:'sales'},
    }),
    pool:{ensure:async()=>({port,authCookie:'fixture=local'})},
  });
  const edge = await listen(server);
  t.after(async()=>{
    for (const socket of sockets) socket.destroy();
    await Promise.all([stop(legacy),stop(server)]);
  });
  function open(who) {
    return new Promise((resolve,reject)=>{
      const req = http.get('http://127.0.0.1:' + edge + '/sales/team',{
        headers:{ cookie:'sales_workbench='+who,connection:'Upgrade',upgrade:'websocket' },
        signal:AbortSignal.timeout(4000),
      });
      req.on('error',reject);
      req.on('response',res=>{res.resume();resolve(res.statusCode);});
      req.on('upgrade',(_res,socket)=>{
        sockets.add(socket);
        socket.on('error',()=>socket.destroy());
        socket.resume();
        resolve(socket);
      });
    });
  }
  const [one,two] = await Promise.all([open('one'),open('two')]);
  const closed = socket => once(socket,'close',{signal:AbortSignal.timeout(3000)});
  const first = closed(one);
  roster={tenantId,sales:['P-one']};
  await first;
  assert.equal(two.destroyed,false);
  assert.equal(await open('one'),401);
  const second = closed(two);
  roster=null;
  await second;
});
