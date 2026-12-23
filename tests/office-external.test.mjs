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

test('老板权限规则：新媒体部门免审批自动进入、销售管理员即超级管理员无限制、普通销售严禁进入', t => {
  const { storage, directory } = fixture(t);
  const mediaStaff = directory.login({ appId:'cli_test', userId:'media_u1', name:'新媒体小李',
    tenantKey:'test-tenant', openId:'ou_media_1' }, undefined, { unassigned:true });
  const salesRep = directory.login({ appId:'cli_test', userId:'sales_u1', name:'普通销售小张',
    tenantKey:'test-tenant', openId:'ou_sales_1' }, undefined, { unassigned:true });
  const salesAdmin = directory.login({ appId:'cli_test', userId:'admin_u1', name:'销售超管老段',
    tenantKey:'test-tenant', openId:'ou_admin_1' }, undefined, { unassigned:true });

  storage.doc('office-directory-state').set('profile:' + mediaStaff.id, { primaryDepartmentId: 'dept_media', departmentIds: ['dept_media'] });
  storage.doc('office-directory-state').set('profile:' + salesRep.id, { primaryDepartmentId: 'dept_sales', departmentIds: ['dept_sales'] });

  const grants = externalGrants(storage, Date.now, {
    allowedDepartmentIds: ['dept_media'],
    superAdminUnrestricted: true,
  });

  // 1. 新媒体部门成员无需单独审批即可直接获得 member
  assert.deepEqual(grants.read(mediaStaff, {}).roles, ['member']);
  assert.equal(grants.read(mediaStaff, {}).grantVersion, 1);
  // 2. 销售管理员 = 超级管理员，所有插件不受限制
  assert.deepEqual(grants.read(salesAdmin, { sales: 'admin' }).roles, ['member', 'access_admin']);
  assert.ok(grants.principal(salesAdmin, { key: 'sess-1' }, { sales: 'admin' }));
  // 3. 普通非新媒体销售人员禁止进入
  assert.deepEqual(grants.read(salesRep, { sales: 'sales' }).roles, []);
  assert.equal(grants.principal(salesRep, { key: 'sess-2' }, { sales: 'sales' }), null);
  // 4. 管理员可手动撤销单个部门成员（显式撤销优先于部门自动授权）
  grants.assign(mediaStaff, salesAdmin.id, { employmentEpoch: 0, grantVersion: 1, roles: [] }, {});
  assert.deepEqual(grants.read(mediaStaff, {}).roles, []);
  // 5. 离职后立即吊销
  directory.offboard(salesAdmin.id, null, 'offboarding-revoke', { source: 'feishu-event' });
  const departed = directory.get(salesAdmin.id);
  assert.deepEqual(grants.read(departed, { sales: 'admin' }).roles, []);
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
