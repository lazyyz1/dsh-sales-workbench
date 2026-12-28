import test from 'node:test';
import assert from 'node:assert/strict';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { constants as sql, DatabaseSync } from 'node:sqlite';
import { inspect } from 'node:util';
import { createOfficeGateway } from '../deploy/linux/office-gateway.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createServiceLogger } from '../sales-inbox/service-log.mjs';
import { initializeWorkbench, workbenchFor } from '../sales-inbox/store/index.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';

const base = '/sales/m-api/read-tools';
const tools = ['sales.summary.v1', 'sales.cohort.v1', 'sales.focusCustomers.v1', 'sales.workItems.v1'];
const origin = new URL('https://office.invalid');
const tenantKey = 'tenant4b', appId = 'app4b', corpId = 'wwTest';
const forbidden = new Set(['sales_private_reviews', 'sales_private_review_sources', 'sales_private_review_tactics',
  'sales_case_cards', 'sales_case_sources', 'sales_case_audit', 'sales_tactic_atoms']);

function seed(storage, personId) {
  const id = 'id_4B_CANARY';
  storage.insertCustomer({ id, name:'name_4B_CANARY', tenantKey, owner:{id:personId}, events:[],
    crmV2:{ tags:[{kind:'budget', value:'budget_4B_CANARY'}] }, phone:'13900004441' });
  storage.transaction(() => storage.read(db => {
    ensureEvidenceSchema(db);
    db.prepare(`INSERT INTO evidence_messages
      (id, tenant_key, corp_id, customer_id, direction, content, source, batch_id, occurred_at, observed_at, time_estimated)
      VALUES ('msg',?,?,?,'incoming','chat_4B_CANARY','screenshot_vlm','shot','2026-12-26','2026-12-26',0)`)
      .run(tenantKey, corpId, id);
    db.prepare(`INSERT INTO phone_recordings VALUES ('audio',?,?,'hash','2026-12-26','{}')`).run(id, tenantKey);
    db.exec(`INSERT INTO audio_transcript_versions VALUES ('audio',1,'{"segments":[{"text":"audio_4B_CANARY"}]}')`);
    db.prepare(`INSERT INTO sales_case_cards
      (tenant_key, case_id, redacted_summary, created_by, status, created_at, updated_at)
      VALUES (?,'case','case_4B_CANARY',?,'approved',1,1)`).run(tenantKey, personId);
    db.prepare(`INSERT INTO sales_private_reviews
      (id,tenant_key,corp_id,customer_id,owner_person_id,creator_person_id,employment_epoch,owner_relation_version,
       binding_version,material_version_hash,prompt_version,rule_version,knowledge_version,idempotency_key,
       status,trigger_kind,trigger_source_id,trigger_at,window_start_at,due_at,payload_json,created_at,updated_at)
      VALUES ('review',?,?,?,?,?,'1','1','1','1','1','1','1','1','ready','recording','audio',1,1,1,
        '{"summary":"review_4B_CANARY"}',1,1)`).run(tenantKey, corpId, id, personId, personId);
  }));
}

// Core's ordinary non-shared read path opens a new readOnly connection per projection.
// Hook before the first statement, including connections outside storage.read().
function guardConnections(t, shared = null) {
  const proto = DatabaseSync.prototype;
  const { prepare, exec, close } = proto;
  const changes = db => prepare.call(db, 'SELECT total_changes() AS n').get().n;
  const initial = shared ? changes(shared) : 0;
  const opened = new Set(), blocked = [], totals = [], reads = new Set();
  const allowed = new Set([sql.SQLITE_SELECT, sql.SQLITE_FUNCTION, sql.SQLITE_TRANSACTION,
    sql.SQLITE_SAVEPOINT, sql.SQLITE_RECURSIVE]);
  function guard(db) {
    if (opened.has(db)) return;
    opened.add(db);
    exec.call(db, 'PRAGMA query_only = ON');
    db.setAuthorizer((action, table, arg) => {
      if (action === sql.SQLITE_READ) reads.add(table);
      if (allowed.has(action) || (action === sql.SQLITE_READ && !forbidden.has(table)) ||
          (action === sql.SQLITE_PRAGMA && (['busy_timeout','foreign_keys','table_info'].includes(table) ||
            (table === 'query_only' && arg === null)))) return sql.SQLITE_OK;
      blocked.push([action, table]);
      return sql.SQLITE_DENY;
    });
  }
  for (const method of ['prepare','exec','createTagStore']) {
    const run = proto[method];
    t.mock.method(proto, method, function (...args) { guard(this); return run.apply(this, args); });
  }
  t.mock.method(proto, 'close', function () {
    if (opened.delete(this)) {
      totals.push([prepare.call(this, 'PRAGMA query_only').get().query_only,
        changes(this) - (this === shared ? initial : 0)]);
    }
    return close.call(this);
  });
  return store => {
    if (shared) {
      assert.ok(opened.has(shared), '实际启动的 Core 必须使用常驻连接');
      store.close();
    }
    assert.deepEqual(blocked, [], '禁止读七表、写库或修改只读设置');
    assert.equal(opened.size, 0);
    assert.ok(reads.has('mobile_session_index'), '探针必须观测到真实派生票查询');
    assert.ok(reads.has('customer_view_audit'));
    for (const [queryOnly, changes] of totals) {
      assert.equal(queryOnly, 1);
      assert.equal(changes, 0);
    }
  };
}

async function listen(server) {
  server.listen(0,'127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

function send(root, path, headers, {method='GET', body, chunked=false} = {}) {
  return new Promise((resolve, reject) => {
    const req = request(root + path, { method, headers:{
      host:origin.host, origin:origin.origin, 'content-type':'application/json', ...headers,
      ...(body !== undefined && (chunked ? {'transfer-encoding':'chunked'} : {'content-length':Buffer.byteLength(body)})),
    }}, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('error', reject);
      res.on('end', () => resolve({ status:res.statusCode, headers:res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function setup(t, { keepShared = false } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'p2f-4b-'));
  const storage = initializeWorkbench(folder);
  const office = { employeeRoles:{} };
  let at = Date.parse('2026-12-28T04:00:00Z'), selected = true, failLookup = false;
  const now = () => at;
  const accounts = createSalesAccounts({ storage, office, now });
  const identity = { tenantKey, appId, userId:'boss', openId:'ou_boss', name:'boss_4B_CANARY' };
  const { id } = accounts.directory.login(identity);
  accounts.directory.bind(id, {corpId, userId:'boss', name:'boss'});
  office.employeeRoles[id] = {sales:'admin', boss:'boss'};
  const login = () => accounts.loginCompanyFeishu(identity, {tenantKey}).headers.get('set-cookie').split(';')[0];
  const cookie = login(), otherSession = login();
  const calls = { updates:0, external:0, harness:0, jobs:0, checks:[] };
  const logs = [];
  const logDir = join(folder, 'logs');
  const serviceLogger = createServiceLogger(logDir, {now});
  const logger = Object.fromEntries(Object.entries(serviceLogger).map(([level, write]) =>
    [level, (...args) => { logs.push({ level, args }); write(...args); }]));
  const env = {
    DSH_SALES_CONFIG_KEY:'54'.repeat(32), DSH_OFFICE_PUBLIC_ORIGIN:origin.origin,
    DSH_SALES_READ_TOOLS:'1', DSH_SALES_READ_TOOLS_EMPLOYEES:id, DSH_SALES_COHORT:'1',
    DSH_SALES_READ_TOOL_SUMMARY:'1', DSH_SALES_READ_TOOL_COHORT:'1',
    DSH_SALES_READ_TOOL_FOCUS:'1', DSH_SALES_READ_TOOL_WORK_ITEMS:'1',
  };
  // The server reinitializes storage with requirePeople before constructing its account services.
  // Instrument the actual records handles captured at that point, then verify with a normal renewal.
  const observed = new WeakSet();
  Object.defineProperty(env, 'DSH_SALES_SANDBOX_LOCAL', { get() {
    const store = workbenchFor(folder);
    if (observed.has(store)) return;
    observed.add(store);
    const doc = store.doc;
    store.doc = namespace => {
      const records = doc(namespace);
      const update = records.update;
      if (namespace === 'sales-accounts') records.update = (...args) => {
        calls.updates++;
        return update(...args);
      };
      return records;
    };
  }});
  const proxyToken = 'B'.repeat(40);
  let service, desktop, sales;
  t.after(async () => {
    t.mock.restoreAll();
    for (const server of [desktop, sales]) if (server?.listening) {
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    }
    await service?.stop();
    storage.close();
    rmSync(folder, {recursive:true, force:true});
  });
  const offline = () => { calls.external++; throw new Error('external_4B_CANARY'); };
  const job = () => { calls.jobs++; throw new Error('job_4B_CANARY'); };
  service = await startWorkbenchServer({ dataDir:folder, logger, fetch:offline,
    clock:{ now, setInterval:() => 0, clearInterval() {} },
    config:{ env, office, company:{tenantKey}, port:0, proxyToken, cloud:true, syncDaemon:false,
      generatePrivateReview:job, transcribe:job, createFeishuLogin:() => ({teamAppId:() => {
        if (failLookup) throw Error('SELECT sql_4B_CANARY FROM documents');
        return appId;
      }}) },
  });
  seed(storage, id);
  const http = globalThis.fetch;
  const internal = (url, init) => {
    const target = new URL(url);
    if (target.origin !== service.origin) return offline();
    if (target.pathname === '/internal/office-session') {
      const headers = new Headers(init.headers);
      calls.checks.push([headers.get('x-office-read-tools'), headers.has('x-office-sales-check')]);
    }
    return http(target, init);
  };
  desktop = createOfficeGateway({ coreUrl:service.origin, coreProxyToken:proxyToken, logger, env, now,
    standaloneSales:true, standaloneRollout:() => ({ tenantId:tenantKey, sales:selected ? [id] : [] }),
    publicHost:origin.host, fetchImpl:internal, pool:{ ensure(){ calls.harness++; throw Error('harness_4B_CANARY'); } } });
  sales = createSalesGateway({ readConfig:() => ({origin}), upstream:service.origin, fetchImpl:internal, now });
  const officeUrl = await listen(desktop), salesUrl = await listen(sales);
  const ticket = await send(officeUrl, '/sales/team-api/pc-mobile-session', {cookie}, {method:'POST',body:'{}'});
  assert.equal(ticket.status, 200, ticket.text);
  const {token, sessionKind} = JSON.parse(ticket.text);
  assert.equal(sessionKind, 'sales_wecom');
  assert.ok(token);
  at += 6 * 60000;
  calls.updates = 0;
  const normal = await http(service.origin + '/internal/office-session', {
    headers:{ cookie, authorization:'Bearer ' + proxyToken, 'x-office-sales-check':'1' },
  });
  await normal.body.cancel();
  assert.equal(normal.status, 200);
  assert.equal(calls.updates, 1, '达到续期阈值的普通桌面会话必须能触发 records.update');
  at += 6 * 60000;
  // Exercise both the service's warmed handle and fresh readOnly connections.
  const liveStore = workbenchFor(folder);
  if (!keepShared) liveStore.close();
  const digest = () => hash('sha256', readFileSync(storage.filename));
  const original = digest();
  calls.updates = calls.checks.length = logs.length = 0;
  const logText = () => readdirSync(logDir).sort().map(file => readFileSync(join(logDir, file), 'utf8')).join('');
  const logStart = logText().length;
  t.mock.method(globalThis, 'fetch', offline);
  const verify = guardConnections(t, keepShared ? liveStore.open() : null);
  const views = () => storage.read(db => db.prepare('SELECT count(*) AS n FROM customer_view_audit').get().n);
  const before = views();
  function clean(value) {
    const text = inspect(value, { depth:null, maxArrayLength:null, maxStringLength:null });
    for (const secret of ['4B_CANARY', '13900004441', id, token, cookie.split('=')[1], otherSession.split('=')[1], proxyToken]) {
      assert.ok(!text.includes(secret), '响应或日志包含敏感信息');
    }
  }
  async function check(root, path, status, options = {}) {
    const result = await send(root, path, { cookie, authorization:'Bearer ' + token, ...options.headers }, options);
    clean(result);
    assert.equal(result.status, status, path + ' ' + result.text);
    assert.equal(result.headers['cache-control'], 'private, no-store', path);
    assert.equal(result.headers['x-content-type-options'], 'nosniff', path);
    assert.equal(result.headers['set-cookie'], undefined);
    return JSON.parse(result.text);
  }
  function finish(...expectedStatuses) {
    assert.equal(views(), before);
    assert.equal(digest(), original);
    verify(liveStore);
    assert.equal(calls.updates, 0);
    assert.equal(calls.harness, 0);
    assert.equal(calls.jobs, 0);
    assert.equal(calls.external, 0);
    clean(logs);
    const recorded = logText().slice(logStart);
    clean(recorded);
    const fields = ['event','requestId','tool','actorRef','scopeLevel','decision','status','durationMs','modelCalls'].sort();
    const audits = logs.filter(row => row.args[0]?.event === 'sales_read_tool');
    assert.equal(recorded.match(/sales_read_tool/g)?.length ?? 0, audits.length);
    for (const status of expectedStatuses) assert.ok(audits.some(row => row.args[0].status === status),
      '缺少 HTTP ' + status + ' 运行审计');
    for (const {level, args} of audits) {
      assert.ok(['info', 'log'].includes(level));
      assert.equal(args.length, 1);
      assert.deepEqual(Object.keys(args[0]).sort(), fields);
      assert.equal(args[0].modelCalls, 0);
      const {status, decision} = args[0];
      assert.equal(decision, status === 200 ? 'allow' : status >= 500 ? 'error' : 'deny');
    }
  }
  return {officeUrl, salesUrl, coreUrl:service.origin, calls, check, finish, env, otherSession,
    duplicate:'sales_workbench=invalid; ' + cookie,
    select:value => { selected = value; }, fail:() => { failLookup = true; }};
}

test('4B HTTP · Core 常驻连接保留启动时的累计写入数，过期阈值后增量为零', async t => {
  const f = await setup(t, {keepShared:true});
  await f.check(f.officeUrl, base, 200);
  await f.check(f.officeUrl, base + '/sales.summary.v1', 200, {method:'POST', body:'{}'});
  f.finish(200);
});

test('4B HTTP · 超过普通续期阈值，办公网关新旧入口及销售网关五条路径均零写入', async t => {
  const f = await setup(t);
  for (const root of [f.officeUrl, f.officeUrl, f.salesUrl]) {
    for (const tool of [null, ...tools]) {
      f.calls.checks.length = 0;
      const data = tool ? await f.check(root, base + '/' + tool, 200, { method:'POST', body:'{}' }) :
        await f.check(root, base, 200);
      assert.equal(data.schemaVersion, 1);
      if (tool) {
        assert.equal(data.tool, tool);
        assert.ok(['ok', 'partial', 'unavailable'].includes(data.status));
        assert.equal(data.semantics.modelCalls, 0);
      } else assert.deepEqual(data.tools.map(item => item.id).sort(), [...tools].sort());
      if (root === f.officeUrl) assert.deepEqual(f.calls.checks, [['1', false], ['1', true]]);
    }
    f.select(false);
  }
  f.finish(200);
});

test('4B HTTP · 精确白名单、方法、查询、正文及 16 KiB 上限在两个网关和 Core 均生效', async t => {
  const f = await setup(t);
  const path = base + '/' + tools[0];
  const post = { method:'POST', body:'{}' };
  const exact = '{}'.padEnd(16 * 1024);
  for (const root of [f.officeUrl, f.salesUrl, f.coreUrl]) {
    const check = (path, status, options) => f.check(root, path, status, options);
    assert.equal((await check(base, 405, post)).code, 'METHOD_NOT_ALLOWED');
    assert.equal((await check(path, 405)).code, 'METHOD_NOT_ALLOWED');
    for (const chunked of [false, true]) {
      assert.equal((await check(base, 400, {body:'{}', chunked})).code, 'INVALID_ARGUMENT');
      const large = await check(path, 413, {...post, body:exact + ' ', chunked});
      assert.equal(large.code, 'BODY_TOO_LARGE');
    }
    await check(path, 200, {...post, body:exact});
    assert.equal((await check(base + '?actor=4B_CANARY', 400)).code, 'INVALID_ARGUMENT');
    assert.equal((await check(path + '?scope=ALL', 400, post)).code, 'INVALID_ARGUMENT');
    for (const body of ['{"ownerId":"request_4B_CANARY"}','{"range":','[]']) {
      assert.equal((await check(path, 400, {...post, body})).code, 'INVALID_ARGUMENT');
    }
    await check(base, 401, {headers:{authorization:''}});
    await check(base, root === f.officeUrl ? 401 : 403, {headers:{cookie:f.duplicate}});
    const mismatch = await check(base, 403, {headers:{cookie:f.otherSession}});
    assert.equal(mismatch.code, 'FORBIDDEN_SCOPE');
    for (const fake of ['salesXsummaryXv1','sales%2esummary.v1','sales.summary.v2','sales.summary.v1/','sales.workitems.v1']) {
      await check(base + '/' + fake, 404, post);
    }
    await check(path, 403, {...post, headers:{origin:'https://foreign.invalid'}});
    assert.equal((await check(path, 400, {...post, headers:{'content-type':'text/plain'}})).code, 'INVALID_ARGUMENT');
    for (const tool of tools) {
      const response = await check(base + '/' + tool, 413, {...post, body:'界'.repeat(5462), chunked:true});
      assert.equal(response.code, 'BODY_TOO_LARGE');
    }
  }
  f.finish(200, 400, 401, 403, 405, 413);
});

test('4B HTTP · 关闭工具与总开关均退回 404，授权源异常不泄露到响应或日志', async t => {
  const f = await setup(t);
  const path = base + '/' + tools[0];
  const post = {method:'POST', body:'{}'};
  const switches = ['SUMMARY','COHORT','FOCUS','WORK_ITEMS'];
  for (const [i, tool] of tools.entries()) {
    const key = 'DSH_SALES_READ_TOOL_' + switches[i];
    f.env[key] = '0';
    await f.check(f.officeUrl, base + '/' + tool, 404, post);
    f.env[key] = '1';
  }
  f.env.DSH_SALES_READ_TOOLS = '0';
  await f.check(f.salesUrl, path, 404, post);
  await f.check(f.officeUrl, base, 404);
  f.env.DSH_SALES_READ_TOOLS = '1';
  f.fail();
  for (const root of [f.salesUrl, f.officeUrl, f.coreUrl]) {
    await f.check(root, base, 503);
    await f.check(root, path, 503, post);
  }
  f.finish(404, 503);
});
