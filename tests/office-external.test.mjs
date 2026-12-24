import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, linkSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { createHarnessPool } from '../deploy/linux/office-gateway.mjs';
import { publicPlugins, pluginRolesFor, allowedPlugins } from '../sales-inbox/plugins-registry.mjs';
import { externalGrants } from '../sales-inbox/core/external-grants.mjs';
import { createExternalSigner, exchangePath, serviceGate, serviceSecret } from '../sales-inbox/core/external-proof.mjs';
import { createExternalDelivery } from '../sales-inbox/core/external-outbox.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';

const secret = () => randomBytes(32).toString('base64url');
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'office-external-'));
  const storage = initializeWorkbench(root);
  t.after(() => { storage.close(); rmSync(root,{ recursive:true, force:true }); });
  const { directory } = createSalesAccounts({ storage, office:true });
  const person = directory.login({ appId:'cli_test', userId:'tester', name:'Test',
    tenantKey:'test-tenant', openId:'ou_test' }, undefined, { unassigned:true });
  const file = (name, value) => {
    const path = join(root,name);
    writeFileSync(path,value,{ mode:0o600,flag:'wx' });
    return path;
  };
  const key = name => file(name,generateKeyPairSync('ed25519').privateKey.export({ format:'pem', type:'pkcs8' }));
  const env = { OFFICE_MEDIA_EVENT_KEY_FILE:key('event.pem'), OFFICE_MEDIA_EVENT_KID:'event-01',
    OFFICE_MEDIA_EXCHANGE_KEY_FILE:key('exchange.pem'), OFFICE_MEDIA_EXCHANGE_KID:'exchange-01',
    OFFICE_MEDIA_API_AUTHORITY_FILE:file('api',secret()), OFFICE_MEDIA_WORKER_AUTHORITY_FILE:file('worker',secret()),
    OFFICE_MEDIA_PRINCIPAL_FILE:file('gateway',secret()), OFFICE_MEDIA_ORIGIN:'http://127.0.0.1:3460' };
  return { root, env, storage, person, directory, grants:externalGrants(storage,Date.now) };
}

test('注册默认关闭，销售、公司和静态配置都不能继承准入', () => {
  assert.equal(publicPlugins().some(row => row.id === 'media'),false);
  assert.equal(allowedPlugins({media:'member'}).length,0);
  assert.equal(allowedPlugins({media:'board_reader'},true).length,0);
  const person = { id:'P-1',status:'active' };
  const roles = pluginRolesFor(person,['admin','super_admin'],{employeeRoles:{'P-1':{media:'member'}}});
  assert.equal(roles.media,undefined);
  assert.equal(allowedPlugins({media:'member'},true)[0].entry,'/media');
});

test('准入变更与离职事务回滚不留下半条权限、事件或销户状态', t => {
  const { storage, person, directory, grants } = fixture(t);
  const input = { employmentEpoch:0, grantVersion:0, roles:['member'] };
  const count = () => storage.read(db => db.prepare('SELECT count(*) n FROM office_external_outbox').get().n);
  assert.throws(() => grants.assign(person,'P-admin',{...input,roles:['sales']}), {status:400});
  assert.throws(() => storage.transaction(() => {
    grants.assign(person,'P-admin',input);
    throw new Error('rollback');
  }),/rollback/);
  assert.equal(grants.read(person).grantVersion,0);
  assert.equal(count(),0);
  grants.assign(person,'P-admin',input);
  assert.throws(() => grants.assign(person,'P-admin',input),{status:409});
  assert.throws(() => storage.transaction(() => {
    directory.offboard(person.id,null,'offboarding-revoke',{ source:'feishu-event' });
    assert.equal(count(),2);
    throw new Error('rollback');
  }),/rollback/);
  assert.equal(directory.get(person.id).status,'active');
  assert.equal(count(),1);
});

test('投递超时和服务失败退避、告警、持久化重启、同正文新票重放', async t => {
  const { env, storage, person, grants } = fixture(t);
  grants.assign(person,'P-admin',{...grants.read(person),roles:['member']});
  const row = () => storage.read(db => db.prepare('SELECT * FROM office_external_outbox').get());
  const alerts = [], tickets = new Set(), payload = row().payload;
  let time = 0;
  const options = { env, storage, now:() => time, alert:info => alerts.push(info), fetchImpl:async (url,init) => {
    assert.equal(init.redirect,'error');
    assert.ok(init.signal);
    assert.equal(init.body,payload);
    tickets.add(init.headers['x-office-assertion']);
    if (tickets.size === 1) throw new DOMException('timeout','TimeoutError');
    if (tickets.size <= 3) return Response.json({},{status:503});
    return Response.json({eventId:row().event_id,employmentEpoch:0,status:'already_converged'});
  } };
  const delivery = createExternalDelivery(options);
  for (const delay of [1000,2000,4000]) {
    await delivery.tick();
    assert.equal(row().retry_at,time + delay);
    time += delay;
  }
  assert.equal(alerts.length,1);
  assert.equal(alerts[0].attempts,3);
  storage.close();
  storage.open();
  const resumed = createExternalDelivery(options);
  assert.equal(resumed.replay(row().event_id),1);
  await resumed.tick();
  assert.equal(JSON.parse(row().receipt).status,'already_converged');
  assert.equal(tickets.size,4);
  assert.equal(resumed.replay(row().event_id),0);
});

test('密钥文件不可混用，员工环境不继承路径、原文或意外新增的敏感变量', async t => {
  const { root,env } = fixture(t);
  const api = env.OFFICE_MEDIA_API_AUTHORITY_FILE;
  assert.throws(() => serviceGate({ ...env, OFFICE_MEDIA_WORKER_AUTHORITY_FILE:api },[]));
  assert.throws(() => serviceGate(env,[serviceSecret(api)]));
  assert.throws(() => serviceSecret(env.OFFICE_MEDIA_EXCHANGE_KEY_FILE));
  assert.throws(() => createExternalSigner({ ...env, OFFICE_MEDIA_EXCHANGE_KEY_FILE:api },'exchange'));
  assert.throws(() => createExternalSigner(env,'event')(exchangePath,'{}'));
  assert.throws(() => serviceSecret('credential:media-api'));
  const alias = join(root,'alias');
  linkSync(api,alias);
  assert.throws(() => serviceSecret(alias));
  const input = { ...env, DSH_SALES_CORE_PROXY_TOKEN:secret(), FUTURE_PRIVATE_TOKEN:secret(),
    UNRELATED_API_KEY:secret(), NODE_OPTIONS:'--inspect', WORK_PULSE_PROXY_TOKEN:secret(),
    OFFICE_MEDIA_EXCHANGE_KEY: readFileSync(env.OFFICE_MEDIA_EXCHANGE_KEY_FILE,'utf8'),
    OFFICE_MEDIA_EVENT_KEY:readFileSync(env.OFFICE_MEDIA_EVENT_KEY_FILE,'utf8'), MEDIA_API_AUTHORITY:secret() };
  const safe = output => {
    for (const key of Object.keys(input).filter(name => name !== 'DSH_SALES_CORE_PROXY_TOKEN')) {
      assert.ok(!Object.hasOwn(output,key));
      assert.ok(!JSON.stringify(output).includes(input[key]));
    }
  };
  const pool = createHarnessPool({ env:input, coreUrl:'http://127.0.0.1:3093', logger:{log(){}},
    prepareProfileImpl({env}) { safe(env); return {dshHome:root,workspace:root}; },
    spawnImpl(_bin,_args,options) { safe(options.env); throw new Error('checked'); } });
  try {
    for (const plugins of [['sales'],['hr'],['boss']]) {
      await assert.rejects(pool.ensure({ personId:'P-test',plugins }),/checked/);
    }
  } finally { pool.shutdown(); }
});

test('办公媒体模板默认关闭，签名与服务文件分区，公网不放行探针和内部路径', () => {
  const read = path => readFileSync(new URL('../deploy/linux/' + path,import.meta.url),'utf8');
  const gateway = read('config/office-media-gateway.conf.example');
  const core = read('config/office-media-core.conf.example');
  for (const template of [gateway,core,read('config/office-media.env.example')]) {
    assert.match(template,/OFFICE_MEDIA_ENABLED=false/);
    assert.doesNotMatch(template,/OFFICE_MEDIA_(?:ADMIN_ENTRY|SUPER_ADMIN_UNRESTRICTED|MANUAL_GRANTS)=true/);
    assert.match(template,/0600/);
  }
  assert.doesNotMatch(core,/EXCHANGE_KEY|exchange\.pem/);
  assert.doesNotMatch(gateway,/EVENT_KEY|AUTHORITY_FILE|events\.pem/);
  assert.match(gateway,/OpenFile=.*exchange\.pem:media-exchange:read-only/);
  assert.match(core,/OpenFile=.*events\.pem:media-events:read-only/);
  assert.doesNotMatch(read('config/core.env.example'),/OFFICE_MEDIA_|MEDIA_.*AUTHORITY/);
  const office = read('caddy/office-media.Caddyfile');
  assert.match(office,/\/media \/media\/\* \/media\/api\/v1\/\*/);
  assert.match(office,/reverse_proxy 127\.0\.0\.1:3083/);
  assert.match(office,/\/healthz \/readyz \/internal \/internal\/\*/);
  assert.match(office,/respond @private_media 404/);
  for (const file of ['office-lobby.html','office-admin.html']) {
    const script = read(file).match(/<script>([\s\S]+)<\/script>/)[1];
    assert.doesNotThrow(() => new Function(script));
  }
});

test('老板权限规则 7 类身份全矩阵：仅销售超管与有效主部门放行，兼职销售/独立公司管理员/过期缓存/旧任期全拒绝', t => {
  const { storage, directory } = fixture(t);
  let clockMs = Date.parse('2026-12-23T10:00:00.000Z');
  const nowFn = () => clockMs;
  const freshAt = new Date(clockMs - 3600_000).toISOString();
  const staleAt = new Date(clockMs - 25 * 3600_000).toISOString();
  const makeUser = (userId, name) => directory.login({ appId:'cli_test', userId, name,
    tenantKey:'test-tenant', openId:'ou_' + userId }, undefined, { unassigned:true });

  const salesSuper = makeUser('sales_super', '销售超级管理员');
  const salesMgr = makeUser('sales_mgr', '分级销售管理员');
  const salesRep = makeUser('sales_rep', '普通销售');
  const mediaPrimary = makeUser('media_primary', '新媒体主部门员工');
  const partTimeSales = makeUser('part_time_sales', '兼职新媒体销售');
  const companyAdmin = makeUser('company_admin', '独立公司管理员');
  const staleCacheUser = makeUser('stale_cache', '部门缓存过期员工');
  const rehiredUser = makeUser('rehired_user', '复职任期不匹配员工');

  const dirState = storage.doc('office-directory-state');
  dirState.set('profile:' + mediaPrimary.id, { epoch: 0, primaryDepartmentId: 'dept_media', departmentIds: ['dept_media'], checkedAt: freshAt });
  dirState.set('profile:' + salesRep.id, { epoch: 0, primaryDepartmentId: 'dept_sales', departmentIds: ['dept_sales'], checkedAt: freshAt });
  dirState.set('profile:' + partTimeSales.id, { epoch: 0, primaryDepartmentId: 'dept_sales', departmentIds: ['dept_sales', 'dept_media'], checkedAt: freshAt });
  dirState.set('profile:' + staleCacheUser.id, { epoch: 0, primaryDepartmentId: 'dept_media', departmentIds: ['dept_media'], checkedAt: staleAt });
  // Simulate offboard -> rehire (epoch bumps from 0 to >0) while directory cache still has old epoch 0
  directory.offboard(rehiredUser.id, null, 'offboarding-revoke', { source: 'feishu-event' });
  directory.login({ appId:'cli_test', userId:'rehired_user', name:'复职任期不匹配员工', tenantKey:'test-tenant', openId:'ou_rehired_user' }, undefined, { unassigned:true });
  const rehiredFresh = directory.get(rehiredUser.id);
  dirState.set('profile:' + rehiredUser.id, { epoch: 0, primaryDepartmentId: 'dept_media', departmentIds: ['dept_media'], checkedAt: freshAt });

  const grants = externalGrants(storage, nowFn, {
    allowedDepartmentIds: ['dept_media'],
    superAdminUnrestricted: true,
    departmentCacheTtlMs: 24 * 3600_000,
  });

  // 1. 销售超级管理员 → 允许并带 access_admin
  assert.deepEqual(grants.read(salesSuper, { sales: 'admin', company: 'sales_admin' }).roles, ['member', 'access_admin']);
  assert.ok(grants.principal(salesSuper, { key: 'sess-super' }, { sales: 'admin' }));
  // 2. 分级销售管理员 → 拒绝
  assert.deepEqual(grants.read(salesMgr, { sales: 'manager', company: 'sales_delegate' }).roles, []);
  // 3. 普通销售 → 拒绝
  assert.deepEqual(grants.read(salesRep, { sales: 'sales' }).roles, []);
  // 4. 新媒体主部门员工（任期匹配 + 缓存新鲜）→ 自动放行
  assert.deepEqual(grants.read(mediaPrimary, {}).roles, ['member']);
  assert.equal(grants.read(mediaPrimary, {}).grantVersion, 1);
  const profileKey = 'profile:' + mediaPrimary.id;
  const activeProfile = dirState.get(profileKey);
  dirState.set(profileKey, { ...activeProfile, inactive:true });
  assert.deepEqual(grants.read(mediaPrimary, {}).roles, []);
  assert.deepEqual(grants.read(mediaPrimary, {sales:'admin'}).roles, []);
  dirState.set(profileKey, activeProfile);
  // 5. 兼职新媒体部门的销售（主部门是销售）→ 拒绝
  assert.deepEqual(grants.read(partTimeSales, { sales: 'sales' }).roles, []);
  // 6. 独立公司管理员（无 sales:admin）→ 不默认授予
  assert.deepEqual(grants.read(companyAdmin, { company: 'admin' }).roles, []);
  // 7. 部门缓存过期（>24h）→ 拒绝
  assert.deepEqual(grants.read(staleCacheUser, {}).roles, []);
  // 8. 复职员工旧任期缓存（epoch 不匹配）→ 拒绝
  assert.deepEqual(grants.read(rehiredFresh, {}).roles, []);

  // 显式撤销仍优先于主部门自动授权，且离职立即吊销
  grants.assign(mediaPrimary, salesSuper.id, { employmentEpoch: 0, grantVersion: 1, roles: [] }, {});
  assert.deepEqual(grants.read(mediaPrimary, {}).roles, []);
  directory.offboard(salesSuper.id, null, 'offboarding-revoke', { source: 'feishu-event' });
  assert.deepEqual(grants.read(directory.get(salesSuper.id), { sales: 'admin' }).roles, []);
});

test('一级零重启热熔断 + 独立子域名 SSO 单次票据跳转（离职保留补偿事件）', async t => {
  const { root, env, storage, person, directory } = fixture(t);
  const { clearMediaHotDisableCache, isMediaHotDisabled } = await import('../sales-inbox/core/external-proof.mjs');
  const { externalWeb } = await import('../sales-inbox/core/external-web.mjs');
  const { enqueueDeparture } = await import('../sales-inbox/core/external-grants.mjs');

  const killFile = join(root, 'media-disabled');
  const subEnv = {
    ...env,
    OFFICE_MEDIA_ENABLED: 'true',
    OFFICE_MEDIA_PUBLIC_ORIGIN: 'https://media.ipcontenthub.com',
    OFFICE_MEDIA_KILL_FILE: killFile,
  };
  clearMediaHotDisableCache();
  assert.equal(isMediaHotDisabled(subEnv), false);

  const nowSec = Math.floor(Date.now() / 1000);
  const web = externalWeb({
    env: subEnv,
    coreUrl: 'http://127.0.0.1:3093',
    officeOrigin: 'https://office.ipcontenthub.com',
    now: Date.now,
    logger: { error() {} },
    fetchImpl: async url => {
      if (String(url).includes('/internal/office/v1/media/principal')) {
        return Response.json({
          schemaVersion: 1, tenantId: 'test-tenant', personId: person.id, employmentEpoch: 0,
          employmentStatus: 'active', pluginId: 'media', grantVersion: 1, pluginRoles: ['member'],
          sessionId: 'sess-sub-1', sessionVersion: 1, issuedAt: nowSec, expiresAt: nowSec + 60, requestId: 'req-1',
        });
      }
      if (String(url).includes('/internal/media/v1/session-exchange')) {
        return Response.json({ token: 't'.repeat(43), expiresAt: Date.now() + 60000, authzVersion: 1, ssoTicket: 'S'.repeat(43) });
      }
      throw new Error('Unexpected fetch: ' + url);
    },
  });

  const callGateway = async (method, path) => {
    const out = { status: 0, headers: {}, body: '' };
    const res = {
      writeHead(status, headers) { out.status = status; out.headers = headers; },
      end(chunk) { out.body = String(chunk || ''); },
    };
    await web.route({ method, url: path, headers: { accept: 'text/html' } }, res, path, 'a'.repeat(32), '/office-login?next=%2Fmedia');
    return out;
  };

  // 1. Subdomain mode: GET /media redirects to https://media.ipcontenthub.com/media/sso/consume?ticket=...
  const sso = await callGateway('GET', '/media');
  assert.equal(sso.status, 302);
  assert.equal(sso.headers.location, 'https://media.ipcontenthub.com/media/sso/consume?ticket=' + 'S'.repeat(43));
  // 2. Subdomain mode: /media/api/v1/* on office origin is strictly 404 (isolated to media subdomain)
  const apiOnOffice = await callGateway('GET', '/media/api/v1/me');
  assert.equal(apiOnOffice.status, 404);

  // Block entry immediately, but retain departure events for later delivery.
  writeFileSync(killFile, 'disabled\n');
  clearMediaHotDisableCache();
  assert.equal(isMediaHotDisabled(subEnv), true);
  const killed = await callGateway('GET', '/media');
  assert.equal(killed.status, 503);

  const beforeOutbox = storage.read(db => db.prepare('SELECT count(*) n FROM office_external_outbox').get().n);
  storage.transaction(() => storage.read(db => enqueueDeparture(db, person, new Date().toISOString())));
  const afterOutbox = storage.read(db => db.prepare('SELECT count(*) n FROM office_external_outbox').get().n);
  assert.equal(afterOutbox, beforeOutbox + 1);
  clearMediaHotDisableCache();
});

test('三插件侧边栏适配独立注册（零改动 office-sidebar.mjs），保留 V3.1 侧栏开关并禁止循环跳回', async t => {
  const { prepareOfficeExternalPanels } = await import('../deploy/linux/office-external-panels.mjs');
  const { harnessEnvironment } = await import('../deploy/linux/office-gateway.mjs');
  const root = mkdtempSync(join(tmpdir(), 'office-ext-panel-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  // 无新媒体权限时不生成外部侧栏插件
  assert.equal(prepareOfficeExternalPanels(root, 'P-sales', ['sales', 'boss']).enabled, false);
  // 有新媒体权限时生成独立 Cordis 侧栏入口（order: 3），不写死在 office-sidebar.mjs
  const res = prepareOfficeExternalPanels(root, 'P-boss', ['sales', 'boss', 'media']);
  assert.equal(res.enabled, true);
  assert.match(res.patchBlock, /office-external-panels/);
  assert.match(res.outputSha256, /^[0-9a-f]{64}$/);
  const clientCode = readFileSync(join(root, 'office-external-panels/client.js'), 'utf8');
  assert.match(clientCode, /media-workbench/);
  assert.match(clientCode, /window\.location\.assign/);
  assert.match(clientCode, /sessionStorage\.removeItem/);

  // harnessEnvironment 保留同事的 DSH_OFFICE_SIDEBAR_SUBMENU 开关
  const envOut = harnessEnvironment({ DSH_OFFICE_SIDEBAR_SUBMENU: '1', OFFICE_MEDIA_EVENT_KEY: 'secret' }, ['sales', 'media']);
  assert.equal(envOut.DSH_OFFICE_SIDEBAR_SUBMENU, '1');
  assert.equal(envOut.OFFICE_MEDIA_EVENT_KEY, undefined);
});

test('office: a logout during maintenance notifies only the issued session after restart', async t => {
  const { storage,person,env,root } = fixture(t);
  const { publishState } = await import('../deploy/linux/office-media-control.mjs');
  const { logoutPath } = await import('../sales-inbox/core/external-proof.mjs');
  const state = join(root,'state');
  Object.assign(env,{OFFICE_MEDIA_SESSION_EVENTS:'true',OFFICE_MEDIA_STATE_FILE:state});
  publishState(state,true);
  const grants = externalGrants(storage,Date.now,{env,adminEntry:true,trackSessions:true});
  const session = {key:'test-key'};
  const original = grants.principal(person,session,{sales:'admin'});
  assert.deepEqual(original.pluginRoles,['member']);
  publishState(state,false);
  const accounts = { activeTeamLogin:()=>null };
  grants.reconcile(accounts,()=>({}),person.feishu_tenant);
  const events=[];
  const delivery=createExternalDelivery({storage,env,alert:()=>{},fetchImpl:async(url,init)=>{
    assert.ok(url.endsWith(logoutPath));
    assert.ok(init.headers['x-office-assertion']);
    const body=JSON.parse(init.body);
    events.push(body);
    return Response.json({...body,status:'applied'});
  }});
  publishState(state,true);
  grants.logout(person,()=>{},session);
  const fresh=grants.principal(person,session,{sales:'admin'});
  assert.notEqual(fresh.sessionId,original.sessionId);
  publishState(state,false);
  grants.logout(person,()=>{},session);
  await delivery.tick();
  assert.equal(events.length,0);
  storage.close();storage.open();
  publishState(state,true);
  assert.equal(storage.read(db=>db.prepare("SELECT count(*) n FROM office_external_outbox WHERE receipt IS NULL").get().n),2);
  grants.reconcile(accounts,()=>({}),person.feishu_tenant);
  await delivery.tick();
  await delivery.tick();
  assert.deepEqual(new Set(events.map(e=>e.sessionId)),new Set([original.sessionId,fresh.sessionId]));
  assert.equal(events.length,2);
  assert.ok(events.every(event=>event.eventType==='office.session-revoked'));
});
