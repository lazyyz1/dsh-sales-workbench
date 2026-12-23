import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createOfficeGateway, createHarnessPool, sanitizeNextPath } from '../deploy/linux/office-gateway.mjs';
import { authorityPath, digest, exchangePath } from '../sales-inbox/core/external-proof.mjs';
import { signedEventRequest } from './fixtures/feishu-bot-offline.mjs';

const { mediaFixture } = await import(pathToFileURL(join(process.env.MEDIA_TEST_ROOT, 'tests/support/office-joint.mjs')));
const tenantId = 'test-office', appId = 'cli_joint123456';
const officeOrigin = 'https://office.example.invalid', salesOrigin = 'https://sales.example.invalid';
const secret = () => randomBytes(32).toString('base64url');
const host = '127.0.0.1';
async function listen(server) {
  server.listen(0, host);
  await once(server,'listening');
  return server.address().port;
}
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
async function freePort() {
  const server = net.createServer();
  const port = await listen(server);
  await close(server);
  return port;
}
async function until(read) {
  for (let n = 0; n < 100; n++) {
    const value = read();
    if (value) return value;
    await sleep(100);
  }
  assert.fail('No outbox progress');
}

import { subdomainFixture, verifySwitch } from './fixtures/office-media-switch.mjs';

test('Batch 1B local office and media acceptance', t => joint(t,false));
test('platform: live subdomain switch, session binding and isolation', t => joint(t,true));
async function joint(t, subdomain) {
  const root = mkdtempSync(join(tmpdir(), 'office-joint-'));
  const folder = join(root,'office-data'), workspace = join(root,'employee');
  for (const dir of ['office-data','employee','core','gateway','api','worker'])
    mkdirSync(join(root,dir),{mode:0o700});
  const file = (dir, name, value) => {
    const path = join(root,dir,name);
    writeFileSync(path, value, { mode: 0o600, flag: 'wx' });
    return path;
  };
  const exchange = generateKeyPairSync('ed25519'), event = generateKeyPairSync('ed25519');
  const pem = pair => pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
  const apiSecret = secret(), workerSecret = secret(), proxyToken = secret();
  const principalSecret = secret();
  const apiFile = file('api','auth',apiSecret), workerFile = file('worker','auth',workerSecret);
  const mediaPort = await freePort(), salesPort = await freePort();
  const origin = 'http://' + host + ':' + mediaPort;
  const shared = { OFFICE_MEDIA_ENABLED: 'true', OFFICE_MEDIA_ORIGIN: origin };
  if (subdomain) Object.assign(shared,{
    OFFICE_MEDIA_STATE_FILE:join(root,'state'),
    OFFICE_MEDIA_ADMIN_ENTRY:'true', OFFICE_MEDIA_DEPARTMENT_IDS:'od_media',
    OFFICE_MEDIA_PUBLIC_ORIGIN:'https://media.example.invalid'
  });
  const env = { ...shared, OFFICE_MEDIA_PRINCIPAL_FILE: file('core','principal',principalSecret),
    DSH_OFFICE_PUBLIC_ORIGIN: officeOrigin, DSH_SALES_CONFIG_KEY: randomBytes(32).toString('hex'),
    OFFICE_MEDIA_EVENT_KEY_FILE: file('core','event.pem', pem(event)), OFFICE_MEDIA_EVENT_KID: 'event-01',
    OFFICE_MEDIA_API_AUTHORITY_FILE: file('core','api',apiSecret), OFFICE_MEDIA_WORKER_AUTHORITY_FILE: file('core','worker',workerSecret) };
  const gatewayEnv = { ...shared, OFFICE_MEDIA_PRINCIPAL_FILE: file('gateway','principal',principalSecret),
    OFFICE_MEDIA_EXCHANGE_KEY_FILE: file('gateway','exchange.pem', pem(exchange)),
    OFFICE_MEDIA_EXCHANGE_KID: 'exchange-01' };
  const encryptKey = secret(), verificationToken = secret();
  const office = { feishuRoles: { [tenantId]: {
    admin: { company: 'admin' }, chief: { sales: 'admin', media: 'member' }, seller: { sales: 'sales' },
    dual: { sales: 'sales' }, only: {}, ops: {}, cutter: {}, director: {}, access: { company: 'admin' },
  } } };
  let user, service, gateway, media, ensureCount = 0;
  const tokens = new Set(), proofs = [], requests = [];
  let reflect = false, coreFailure;
  t.after(async () => {
    if (gateway) await close(gateway);
    await service?.stop();
    await media?.close();
    rmSync(root, { recursive: true, force: true });
  });
  const config = { port: 0, env, proxyToken, office, company: { tenantKey: tenantId }, syncDaemon: false,
    prepareHost: false, cloud: true, platform: 'linux', gateway: { origin: salesOrigin, port: salesPort },
    feishuOAuth: { appId, appSecret: secret(), redirectUrl: salesOrigin + '/sales/feishu-return',
      mobileRedirect: salesOrigin + '/sales/m-api/auth/feishu/callback', callback: { encryptKey, verificationToken } } };
  const fakeProvider = async url => {
    const path = new URL(url).pathname;
    if (subdomain && path.endsWith('/tenant_access_token/internal'))
      return Response.json({code:0,tenant_access_token:'offline-token',expire:7200});
    if (subdomain && path.endsWith('/tenant/query'))
      return Response.json({code:0,data:{tenant:{tenant_key:tenantId}}});
    if (subdomain && path.includes('/contact/v3/users/')) {
      const dept = user === 'only' ? 'od_media':'od_sales';
      return Response.json({code:0,data:{user:{user_id:user,open_id:'ou_'+user,department_ids:[dept],
        status:{is_resigned:false,is_activated:true}}}});
    }
    if (path.endsWith('/token')) return Response.json({ code: 0, access_token: secret() });
    if (path.endsWith('/user_info')) return Response.json({ code: 0,
      data: { tenant_key: tenantId, open_id: 'ou_' + user, user_id: user, name: user } });
    return Response.json({ code: 1 }, { status: 400 });
  };
  service = await startWorkbenchServer({ dataDir: folder, config, fetch: fakeProvider });
  const authorityUrl = service.origin + authorityPath;
  media = await (subdomain ? subdomainFixture : mediaFixture)({ mediaRoot:join(root,'worker'), port: mediaPort, officeOrigin, authorityUrl, apiFile, workerFile, exchange, event, tenantId });
  await media.start();
  const storage = initializeWorkbench(folder);
  const { directory } = createSalesAccounts({ storage, office });
  const employees = {};
  for (const userId of Object.keys(office.feishuRoles[tenantId]))
    employees[userId] = directory.login({ tenantKey: tenantId, appId, openId: 'ou_' + userId, userId, name: userId },
      undefined, { unassigned: true }).id;
  if (subdomain) {
    office.employeeRoles = { [employees.chief]: { boss:'boss' } };
    // The simulated directory above supplies the department through the normal login refresh.
  }
  const pool = { ensure() { ensureCount++; throw new Error('Unexpected employee instance'); } };
  const gatewayOptions = { coreUrl: service.origin, coreProxyToken: proxyToken, publicHost: new URL(officeOrigin).host,
    officePublicOrigin: officeOrigin, pool };
  gateway = createOfficeGateway({ ...gatewayOptions, env: gatewayEnv, async fetchImpl(url, options) {
    if (coreFailure && String(url).endsWith('/internal/office/v1/media/principal')) {
      assert.equal(options.redirect,'error');
      if (coreFailure === 'timeout') {
        await once(options.signal,'abort');
        throw options.signal.reason;
      }
      return Response.json({}, { status:coreFailure });
    }
    const response = await fetch(url, options);
    if (String(url) === origin + exchangePath) {
      proofs.push(media.validate(JSON.parse(options.body)));
      if (response.ok) tokens.add((await response.clone().json()).token);
    } else if (String(url) === origin + '/media' || String(url).startsWith(origin + '/media/')) {
      requests.push(options);
      if (reflect) {
        if (String(url).endsWith('/media') || String(url).endsWith('.mjs')) {
          const body = await response.text();
          return new Response(body+options.headers.authorization.slice(7),{headers:{
            'content-type':response.headers.get('content-type'),'set-cookie':'internal=unsafe' }});
        }
        await response.body?.cancel();
        return Response.json({ value:options.headers.authorization.slice(7) },
          { headers:{ 'set-cookie':'internal=unsafe','x-token':options.headers.authorization } });
      }
    }
    return response;
  } });
  const port = await listen(gateway);
  function raw(port, path, headers, body, method = body ? 'POST' : 'GET') {
    return new Promise((resolve, reject) => {
      const req = http.request({ host, port, method, path, headers, agent:headers['content-length'] ? false : undefined }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { text += chunk; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text,
          json: () => JSON.parse(text), cookie: name => res.headers['set-cookie']?.find(v => v.startsWith(name + '='))?.split(';')[0] }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  async function send(path, cookie = '', data, extra = {}) {
    const result = await raw(port, path, { host: new URL(officeOrigin).host, origin: officeOrigin,
      cookie, 'content-type': 'application/json', ...extra }, data && JSON.stringify(data));
    if (path.startsWith('/media')) {
      assert.ok(!result.headers['set-cookie']);
      const output = JSON.stringify([result.headers,result.text]);
      assert.ok(!/Bearer /i.test(output) && ![...tokens].some(value => output.includes(value)));
    }
    return result;
  }
  const sales = (path, headers = {}, body) => raw(salesPort, path, { host: new URL(salesOrigin).host, ...headers }, body);
  const login = async (who, plugin, next) => {
    user = who;
    const start = await send('/office-api/login/start', '', { plugin, mobile: true, next });
    assert.equal(start.status, 200);
    const state = new URL(start.json().url).searchParams.get('state');
    const callback = await sales('/sales/m-api/auth/feishu/callback?state=' + state + '&code=fixture');
    assert.equal(callback.status,303);
    const back = new URL(callback.headers.location);
    assert.equal(back.origin + back.pathname + back.search, officeOrigin + '/office-login?step=feishu');
    const poll = await send('/office-api/login/poll', start.cookie('office_login'), { flow: back.hash.slice(1) });
    assert.equal(poll.status,200);
    return poll;
  };
  const signIn = async (who, plugin) => {
    const response = await login(who,plugin);
    assert.equal(response.json().state,'ok');
    assert.ok(response.cookie('sales_workbench'));
    return response.cookie('sales_workbench');
  };
  const admin = await signIn('admin','company');
  const chief = await signIn('chief','sales');
  if (subdomain) return verifySwitch(t,{send,raw,root,port,mediaPort,apiFile,apiSecret,service,shared,chief,admin,signIn,
    principalSecret,storage,directory,employees,media,proofs,ensureCount:()=>ensureCount,freePort});
  const grant = async (who, roles, actor = admin) => {
    const employeeId = employees[who];
    const staff = (await send('/office-api/admin/employees',admin)).json().employees;
    const { employmentEpoch, grantVersion } = staff.find(row => row.id === employeeId).pluginStates.media;
    return send('/office-api/admin/roles', actor, { employeeId, plugin: 'media', roles, employmentEpoch, grantVersion });
  };
  const departure = async (who, rehire = false) => {
    const body = Buffer.from(JSON.stringify({ schema: '2.0', header: {
      event_type: 'contact.user.' + (rehire ? 'updated' : 'deleted') + '_v3', event_id: randomUUID(),
      tenant_key: tenantId, app_id: appId, token: verificationToken, create_time: String(Date.now() + 1) },
      event: { object: { user_id: who, status: { is_resigned: !rehire } } } }));
    const signed = signedEventRequest(body, { at: Date.now(), encryptKey });
    const result = await sales('/sales/callback/feishu-directory', Object.fromEntries(signed.headers), body);
    assert.equal(result.status,200);
    assert.equal(directory.get(employees[who]).status,rehire ? 'active' : 'disabled');
  };
  const rows = () => storage.read(db => db.prepare('SELECT * FROM office_external_outbox ORDER BY rowid').all());
  const latest = who => rows().findLast(row => JSON.parse(row.payload).personId === employees[who]);
  const me = '/media/api/v1/me';
  const write = '/media/api/v1/videos/TEST-DEMO-001/dossier/sync';
  const query = (who, grantVersion = 1, employmentEpoch = 0) => ({ tenantId, personId: employees[who], employmentEpoch,
    grantVersion, pluginId: 'media', action: 'dossier.sync' });
  const authority = (data, token = apiSecret, service = 'media-api') => fetch(authorityUrl, { method: 'POST',
    headers: { 'content-type':'application/json', 'x-office-service': service, ...token && { authorization: 'Bearer ' + token } },
    body: JSON.stringify(data) });
  const sync = (cookie, proof, extra) => send(write, cookie, { version: 1 },
    { 'idempotency-key': randomUUID(), ...proof && { 'x-csrf-token': proof }, ...extra });
  const postEvent = async (data, status, result) => {
    const response = await media.proof(data)();
    assert.equal(response.status,status);
    const receipt = await response.json();
    assert.equal(receipt.status || receipt.error,result);
    return receipt;
  };
  const deep = '/media/queue?view=clips&filter=a%20b';
  let member, csrf, relog, dual, ops, page, change, revoked;

  await t.test('01 销售和公司管理员没有默认准入或越权授予能力', async () => {
    assert.equal((await send('/media',chief)).status,403);
    assert.equal((await send(me,chief)).status,403);
    assert.equal((await login('chief','media')).json().state,'denied');
    assert.equal((await send('/media',admin)).status,403);
    assert.equal((await grant('only',['member'],chief)).status,403);
  });
  await t.test('03 单独的管理和看板角色均无业务准入', async () => {
    assert.equal((await grant('access',['access_admin'])).status,200);
    const access = await signIn('access','company');
    assert.equal((await send('/media',access)).status,403);
    assert.equal((await grant('access',['board_reader'])).status,200);
    assert.equal((await send(me,access)).status,403);
  });

  await t.test('02 仅媒体员工可从手机登录，不具备销售或默认领域权限', async () => {
    assert.deepEqual((await grant('only',['member','member'])).json().roles,['member']);
    const landing = await send(deep,'',null,{accept:'text/html'});
    assert.equal(landing.status,401);
    assert.ok(landing.text.includes('/office-login?next=' + encodeURIComponent(deep)));
    const returned = await login('only','media',deep);
    assert.equal(returned.json().next.entry,deep);
    member = returned.cookie('sales_workbench');
    assert.equal((await send('/sales/team-api/customers',member)).status,403);
    assert.equal((await send(deep,member)).status,200);
    assert.equal((await send(me,member)).status,403);
    media.grant(employees.only,'shooter');
    assert.equal((await send(me,member)).status,200);
  });

  await t.test('07 响应不带内部令牌，拒绝上游回显', async () => {
    reflect = true;
    const blocked = await send(me,member);
    assert.equal(blocked.status,503);
    assert.ok(!blocked.headers['x-token']);
    reflect = false;
  });

  await t.test('04 拍摄无写档权，两层 CSRF 证明和请求头独立', async () => {
    csrf = (await send('/media',member)).headers['x-csrf-token'];
    assert.ok(csrf);
    assert.equal((await sync(member,csrf)).status,403);
    assert.equal(requests.at(-1).headers['x-csrf-token'],digest(requests.at(-1).headers.authorization));
    assert.equal(requests.at(-1).headers.origin,officeOrigin);
    assert.ok(requests.every(r => !r.headers.cookie && !r.headers['x-office-assertion']));
  });

  await t.test('06 拒绝伪造、重放、超时票据、错误受众及登出前的凭据', async () => {
    const count = requests.length;
    for (const [proof, headers] of [[null,{}],[secret(),{}],[csrf,{origin:'https://evil.example.invalid'}],
      [csrf,{origin:''}],[csrf,{authorization:'Bearer ' + secret()}],[csrf,{'x-office-assertion':secret()}]]) {
      assert.equal((await sync(member,proof,headers)).status,403);
    }
    assert.equal(requests.length,count);
    assert.equal((await send(me,'sales_workbench=' + randomBytes(24).toString('base64url'))).status,401);
    assert.equal((await send(me,member + '; ' + member)).status,401);
    const original = proofs[0];
    const ticket = media.proof(original);
    assert.equal((await ticket()).status,200);
    assert.equal((await ticket()).status,401);
    assert.equal((await media.proof(original,{exp:Math.floor(Date.now()/1000)+40})()).status,401);
    assert.equal((await media.proof(original,{aud:'dsh-media-events'})()).status,401);
    assert.equal((await send('/office-api/logout',member,{})).status,200);
    assert.equal((await send(me,member)).status,401);
    relog = await signIn('only','media');
    assert.equal((await send(me,relog)).status,200);
    assert.notEqual(original.sessionId,proofs.at(-1).sessionId);
    assert.ok(proofs.at(-1).sessionVersion > original.sessionVersion);
    assert.equal((await media.proof(original)()).status,403);
    assert.equal((await sync(relog,csrf)).status,403);
  });

  await t.test('13 网关提前路由，关闭时拒绝，WebSocket 不启动个人实例', async () => {
    const socket = net.connect(port,host);
    await once(socket,'connect');
    socket.write('GET /media/live HTTP/1.1\r\nHost: office.example.invalid\r\nCookie: ' + relog +
      '\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    assert.match(String((await once(socket,'data'))[0]),/^HTTP\/1.1 403/);
    socket.destroy();
    const disabled = createOfficeGateway({ ...gatewayOptions, env:{} });
    const offPort = await listen(disabled);
    try {
      for (const path of ['/media',me,'/media/deep','/internal/office/v1/authority-check','/readyz','/healthz'])
        assert.equal((await raw(offPort,path,{cookie:relog})).status,404);
    } finally { await close(disabled); }
    assert.equal(ensureCount,0);
  });

  await t.test('14 服务认证、手机回跳和真实子进程环境隔离', async () => {
    const check = query('only');
    assert.equal((await fetch(authorityUrl,{ method:'POST',body:JSON.stringify(check) })).status,401);
    assert.equal((await send('/internal/office/v1/authority-check',relog,check)).status,404);
    assert.equal((await send('/office-api/enter',relog,{plugin:'media'})).json().next.entry,'/media');
    assert.ok((await send('/office-api/me',relog)).json().plugins.some(row => row.id === 'media'));
    assert.ok(!(await send('/office-api/me',relog)).json().roles.sales);
    for (const [token, service] of [[null], [secret()], [proxyToken], [apiSecret,'media-worker'], [workerSecret,'media-api']])
      assert.equal((await authority(check,token,service)).status,401);
    assert.equal((await authority({ ...check, role:'ops' })).status,400);
    assert.equal((await authority({ ...check, grantVersion:undefined })).status,400);
    for (const [token, service] of [[apiSecret,'media-api'],[workerSecret,'media-worker']])
      assert.deepEqual(await (await authority(check,token,service)).json(),{ status:'VALID' });
    for (const patch of [{ tenantId:'other' },{ grantVersion:2 },{ employmentEpoch:2 }])
      assert.deepEqual(await (await authority({ ...check,...patch })).json(),{ status:'INVALID' });
    for (const path of ['//evil.example.invalid','/media/../sales','/media/%2f%2fevil','/media//evil','/media/internal/x',
      '/media/api/v1/me','/media\\evil','https://evil.example.invalid']) assert.equal(sanitizeNextPath(path),'/');
    assert.equal(sanitizeNextPath(deep),deep);
    assert.equal((await login('only','media','//evil.example.invalid')).json().next.entry,'/media');
    // Launch a real Node child at the exact Harness spawn boundary. The probe
    // returns one boolean by exit code and never prints environment data.
    let code;
    const probe = createHarnessPool({ env:{ ...gatewayEnv, ...env, OFFICE_MEDIA_PRIVATE_KEY:secret(), OTHER_SECRET:secret() },
      coreUrl:service.origin, logger:{ log(){} },
      prepareProfileImpl:() => ({ dshHome:workspace,workspace }),
      spawnImpl(bin,_args,options) {
        const child = spawn(bin,['-e',`process.exit(require('node:fs').readdirSync('.').length || Object.keys(process.env).some(k =>
          /MEDIA|SECRET|AUTHORITY|CREDENTIAL|TOKEN|PRIVATE|LISTEN_FD/i.test(k)) ? 1 : 0)`],{...options,windowsHide:true});
        child.once('exit',status => { code = status; });
        return child;
      } });
    try {
      await assert.rejects(probe.ensure({personId:employees.seller,plugins:['sales']}),/exited before ready/);
      assert.equal(code,0);
    } finally { probe.shutdown(); }
  });

  await t.test('08 停销保留准入，媒体改岗和撤销独立递增版本', async () => {
    dual = await signIn('dual','sales');
    assert.equal((await send('/office-api/enter',dual,{plugin:'media'})).status,403);
    assert.equal((await grant('dual',['member'])).status,200);
    assert.equal((await send('/media',dual)).status,200);
    const first = proofs.at(-1);
    directory.manage(employees.dual,employees.chief,'disable');
    assert.equal(directory.get(employees.dual).sales_removed,1);
    assert.equal((await send('/media',dual)).status,200);
    assert.deepEqual(await (await authority(query('dual'))).json(),{ status:'VALID' });
    assert.equal((await grant('dual',['member','board_reader'])).status,200);
    assert.equal((await send('/media',dual)).status,200);
    assert.equal(proofs.at(-1).grantVersion,first.grantVersion + 1);
    assert.equal(proofs.at(-1).employmentEpoch,first.employmentEpoch);
    assert.equal((await media.proof(first)()).status,403);
    assert.equal((await grant('dual',[])).status,200);
    assert.equal((await send('/media',dual)).status,403);
    assert.deepEqual(await (await authority(query('dual'))).json(),{ status:'INVALID' });
  });

  await t.test('11 换票和岗位事件乱序收敛，冲突报警，旧版本只记回执', async () => {
    assert.equal((await grant('ops',['board_reader','member'])).status,200);
    ops = await signIn('ops','media');
    page = await send('/media',ops);
    assert.equal(page.status,200);
    change = JSON.parse(latest('ops').payload);
    const same = { ...change, eventId: randomUUID(), roles: [...change.roles].reverse() };
    const receipt = await postEvent(same,200,'already_converged');
    assert.deepEqual(await postEvent(same,200,'already_converged'),receipt);
    await postEvent({ ...same, roles:[] },409,'EVENT_CONFLICT');
    await postEvent({ ...same, eventId:randomUUID(), roles:[] },409,'GRANT_CONFLICT');
    await postEvent({ ...change, eventId:randomUUID(), grantVersion:0 },200,'ignored_stale_grant');
  });

  await t.test('09 在线复验与 Worker 守卫，离职拒绝访问并持久化撤权回执', async () => {
    media.grant(employees.ops,'ops');
    assert.equal((await sync(ops,csrf)).status,403);
    const written = await sync(ops,page.headers['x-csrf-token']);
    assert.equal(written.status,202);
    assert.ok(await media.guard(employees.ops,written.json().jobId));
    await until(() => latest('ops').receipt);
    assert.ok(media.receipt(change.eventId));
    await departure('ops');
    assert.equal((await send(me,ops)).status,401);
    assert.deepEqual(await (await authority(query('ops'))).json(),{ status:'INVALID' });
    revoked = JSON.parse(latest('ops').payload);
    await until(() => latest('ops').receipt);
    assert.ok(media.receipt(revoked.eventId));
    assert.equal(JSON.parse(latest('ops').receipt).cancelledJobs,1);
    await assert.rejects(media.guard(employees.ops,written.json().jobId), { status:403 });
    await postEvent({ ...change, eventId:randomUUID(), grantVersion:2 },409,'EPOCH_REVOKED');
  });

  await t.test('10 复职需重新授权，迟到旧任期事件不生效', async () => {
    await departure('ops',true);
    assert.equal((await login('ops','media')).json().state,'denied');
    const regrant = await grant('ops',['member']);
    assert.ok(regrant.json().employmentEpoch > 0);
    const rehired = await signIn('ops','media');
    assert.equal((await send('/media',rehired)).status,200);
    await postEvent({ ...revoked, eventId:randomUUID() },200,'ignored_stale_epoch');
    assert.equal((await send('/media',rehired)).status,200);
    const old = proofs.find(p => p.personId === employees.ops && p.employmentEpoch === 0);
    assert.equal((await media.proof(old)()).status,403);
    assert.deepEqual(await (await authority(query('ops',2,regrant.json().employmentEpoch))).json(),{status:'VALID'});
  });

  await t.test('Batch 3 authenticated shell, protected assets and upload through the real gateway', async () => {
    const shell = await send('/media',relog);
    assert.equal(shell.status,200);
    assert.match(shell.headers['content-security-policy'],/media-src 'self'/);
    assert.match(shell.headers['content-security-policy'],/img-src 'self' data:/);
    assert.match(shell.text,/\/media\/assets\/original\/workbench\.js/);
    assert.doesNotMatch(shell.text,/__MEDIA_CSRF_TOKEN__/);
    const proof = shell.headers['x-csrf-token'];
    assert.match(proof,/^[\w-]{43}$/);
    assert.ok(shell.text.includes('<meta name="csrf-token" content="'+proof+'">'));
    for (const path of ['/media/studio','/media/ads','/media/rules','/media/assets/original/workbench.js',
      '/media/assets/original/common.css','/media/assets/original/ops.css','/media/assets/original/production.css']) {
      const result = await send(path,relog);
      assert.equal(result.status,200,path);
      assert.equal(result.headers['x-csrf-token'],proof);
      assert.equal(result.headers['x-content-type-options'],'nosniff');
      assert.equal(result.headers['cache-control'],'no-store');
      if (path.endsWith('.js')) assert.match(result.headers['content-type'],/javascript/);
    }
    assert.equal((await send('/media/assets/app.mjs',relog)).status,404);
    reflect = true;
    try {
      assert.equal((await send('/media/assets/original/workbench.js',relog)).status,503);
      assert.equal((await send('/media',relog)).status,503);
    } finally { reflect = false; }
    const base = '/media/api/v1';
    const enter = async (name,role)=>{
      assert.equal((await grant(name,['member'])).status,200);
      const cookie = await signIn(name,'media');
      const csrf = (await send('/media',cookie)).headers['x-csrf-token'];
      media.grant(employees[name],role);
      return {cookie,csrf};
    };
    const editor = await enter('cutter','editor');
    const reviewer = await enter('director','ops');
    const shooter = { cookie:relog,csrf:proof };
    media.platform();
    const post = async ({cookie,csrf},path,data)=>{
      const result = await send(base+path,cookie,data,{'x-csrf-token':csrf,'idempotency-key':randomUUID()});
      assert.equal(result.status,200,path+' '+result.json().error);
      return result.json();
    };
    const {videoId} = await post(reviewer,'/videos',{projectId:'project',businessLine:'line',accountId:'account',
      destinationId:'duanzong_b',topicTitle:'Test clip',businessDate:'2026-12-21',
      assignedShooterId:employees.only,assignedEditorId:employees.cutter,assignedReviewerId:employees.director});
    const path = '/videos/'+videoId;
    const handoff = await post(shooter,path+'/handoffs',{rawVersion:0,shareText:'https://example.invalid/test'});
    await post(editor,path+'/handoffs/'+handoff.handoffId+'/accept',{rawVersion:1});
    const reserve = ()=>post(editor,path+'/cut-reservations',{rawVersion:1,stage:'fine_cut'});
    const cut = await reserve();
    const longSrt = Array.from({length:360},(_,i)=>{
      const s = String(Math.floor(i/60)).padStart(2,'0')+':'+String(i%60).padStart(2,'0');
      const e = String(Math.floor((i+1)/60)).padStart(2,'0')+':'+String((i+1)%60).padStart(2,'0');
      return `${i+1}\n00:${s},000 --> 00:${e},000\n第 ${i+1} 句剪辑上传字幕用于网关中等文本直通验证。`;
    }).join('\n\n');
    assert.ok(Buffer.byteLength(longSrt,'utf8')>24000);
    const boundTranscript = await post(editor,path+'/cuts/'+cut.cutVersionId+'/transcript',
      {format:'srt',content:longSrt,version:cut.version});
    assert.equal(boundTranscript.asrSkipped,true);
    cut.version = boundTranscript.version;
    assert.equal((await send(base+path+'/cuts/'+cut.cutVersionId+'/transcript',editor.cookie,
      {format:'txt',content:'x'.repeat(2*1024*1024+1),version:cut.version},
      {'x-csrf-token':editor.csrf,'idempotency-key':randomUUID()})).status,413);
    const input = join(root,'input.mp4');
    await promisify(execFile)('ffmpeg',['-v','error','-nostdin','-n','-f','lavfi','-i','testsrc2=size=180x320:rate=24:duration=2',
      '-f','lavfi','-i','sine=frequency=440:duration=2','-c:a','aac','-threads','2','-c:v','libx264','-pix_fmt','yuv420p',input],
      {timeout:30000,windowsHide:true});
    const source = readFileSync(input);
    assert.ok(source.length>16384);
    const upload = await post(editor,'/uploads/sessions',{videoId,cutVersionId:cut.cutVersionId,cutVersion:cut.version,
      expectedSizeBytes:source.length});
    const session = '/uploads/sessions/'+upload.sessionId;
    const {parts:[ticket]} = await post(editor,session+'/parts',{sessionVersion:1,partNumbers:[1]});
    const headers = {cookie:editor.cookie,origin:officeOrigin,'sec-fetch-site':'same-origin','x-csrf-token':editor.csrf,
      'content-type':'application/octet-stream','idempotency-key':randomUUID()};
    for (const invalid of [{'sec-fetch-site':'same-site'},{'x-csrf-token':secret()},{'idempotency-key':''},{origin:salesOrigin}])
      assert.equal((await raw(port,ticket.url,{...headers,...invalid},source,'PUT')).status,403);
    assert.equal((await raw(port,base+session+'/parts',headers,source,'POST')).status,413);
    const ceiling = 16 * 1024 * 1024;
    const large = await post(editor,'/uploads/sessions',{videoId,cutVersionId:cut.cutVersionId,cutVersion:cut.version,
      expectedSizeBytes:ceiling,partSizeBytes:ceiling});
    const largePath = '/uploads/sessions/'+large.sessionId;
    const {parts:[largeTicket]} = await post(editor,largePath+'/parts',{sessionVersion:1,partNumbers:[1]});
    assert.equal((await raw(port,largeTicket.url,{...headers,'content-length':ceiling+1},source,'PUT')).status,413);
    const accepted = await raw(port,largeTicket.url,{...headers,'idempotency-key':randomUUID()},Buffer.alloc(ceiling,7),'PUT');
    assert.equal(accepted.status,200);
    await post(editor,largePath+'/abort',{sessionVersion:1});
    const put = await raw(port,ticket.url,headers,source,'PUT');
    assert.equal(put.status,200);
    assert.equal(put.json().partNumber,1);
    assert.ok(!put.headers['set-cookie']);
    assert.ok(![...tokens].some(token=>put.text.includes(token)));
    assert.deepEqual((await send(base+session,editor.cookie)).json().uploadedParts,[1]);
    await post(editor,session+'/complete',{sessionVersion:1});
    assert.deepEqual(await media.processVideo(),{result:'succeeded',width:720,height:1280});
    const verified = (await send(base+session,editor.cookie)).json();
    // The 360-second subtitle above proves the gateway body limit. It cannot
    // be submitted with this two-second clip. Correct it on the same cut.
    const mismatch = await send(base+path+'/cuts',editor.cookie,
      {cutVersionId:cut.cutVersionId,stage:cut.stage,version:cut.version,
        sourceAssetId:verified.sourceAssetId,proxyAssetId:verified.proxyAssetId,designatedReviewerId:employees.director},
      {'x-csrf-token':editor.csrf,'idempotency-key':randomUUID()});
    assert.equal(mismatch.status,400);
    assert.equal(mismatch.json().error,'INVALID_TRANSCRIPT');
    const corrected = await post(editor,path+'/cuts/'+cut.cutVersionId+'/transcript',
      {format:'srt',content:'1\n00:00:00,000 --> 00:00:01,900\n同版字幕',version:cut.version});
    assert.equal(corrected.asrSkipped,true);
    assert.equal(corrected.version,cut.version+1);
    cut.version = corrected.version;
    await post(editor,path+'/cuts',{cutVersionId:cut.cutVersionId,stage:cut.stage,version:cut.version,
      sourceAssetId:verified.sourceAssetId,proxyAssetId:verified.proxyAssetId,designatedReviewerId:employees.director});
    const issue = body=>post(reviewer,path+'/cuts/'+cut.cutVersionId+'/playback',body);
    const first = await issue({});
    const stream = async (handle,method,range)=>{
      const response = await fetch('http://'+host+':'+port+base+'/playback/'+handle,
        {method,headers:{cookie:reviewer.cookie,...range && {range}}});
      assert.equal(response.headers.get('content-type'),'video/mp4');
      assert.equal(response.headers.get('accept-ranges'),'bytes');
      assert.equal(response.headers.get('set-cookie'),null);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.ok(![...tokens].some(token=>bytes.includes(token) || JSON.stringify([...response.headers]).includes(token)));
      return {bytes,status:response.status,length:Number(response.headers.get('content-length')),range:response.headers.get('content-range')};
    };
    const head = await stream(first.handle,'HEAD');
    assert.equal(head.status,200);
    assert.equal(head.bytes.length,0);
    assert.ok(head.length>1024);
    const part = await stream(first.handle,'GET','bytes=0-1023');
    assert.equal(part.status,206);
    assert.equal(part.range,'bytes 0-1023/'+head.length);
    assert.equal(part.length,1024);
    assert.equal(part.bytes.length,1024);
    assert.equal(part.bytes.toString('ascii',4,8),'ftyp');
    const full = await stream(first.handle,'GET');
    assert.equal(full.status,200);
    assert.equal(full.bytes.length,head.length);
    assert.deepEqual(full.bytes.subarray(0,1024),part.bytes);
    const outside = await stream(first.handle,'GET','bytes='+head.length+'-');
    assert.equal(outside.status,416);
    assert.equal(outside.range,'bytes */'+head.length);
    assert.notEqual((await reserve()).cutVersionId,cut.cutVersionId);
    const renewed = await issue({handle:first.handle});
    assert.notEqual(renewed.handle,first.handle);
    assert.equal(renewed.cutVersionId,cut.cutVersionId);
    assert.equal(renewed.proxyAssetId,first.proxyAssetId);
    assert.deepEqual((await stream(renewed.handle,'GET','bytes=0-1023')).bytes,part.bytes);
    assert.equal(ensureCount,0);
  });

  await t.test('12 媒体停机时销售登录、客户读写、日报、离职入队和恢复重放', async () => {
    await media.stop();
    assert.equal((await send(me,relog)).status,503);
    const corpId = 'wwFixture', externalId = 'testcustomer';
    const customerId = weComCustomerId(corpId,externalId);
    directory.bind(employees.seller,{corpId,userId:'seller'});
    const seller = await signIn('seller','sales');
    storage.insertCustomer({ id:customerId, tenantKey:tenantId, name:'Example', events:[],
      wecom:{corpId,externalId,memberId:'seller'},
      owner:{id:employees.seller,name:'Test'} });
    const detail = await sales('/sales/team-api/customers?id=' + customerId,{cookie:seller});
    assert.equal(detail.status,200);
    assert.equal(detail.json().lead.id,customerId);
    const plan = await sales('/sales/team-api/followup?lead=' + customerId,
      {cookie:seller,origin:salesOrigin,'content-type':'application/json'},
      JSON.stringify({ id:customerId,action:'plan',text:'Test followup' }));
    assert.equal(plan.status,200);
    assert.ok(plan.text.includes('Test followup'));
    for (const endpoint of ['customers','daily']) {
      const read = await sales('/sales/team-api/' + endpoint,{cookie:seller});
      assert.equal(read.status,200,endpoint);
    }
    await departure('dual');
    assert.equal((await send('/media',dual)).status,401);
    const failed = await until(() => latest('dual').attempts && latest('dual'));
    assert.ok(!failed.receipt && failed.retry_at > Date.now());
    await media.start();
    assert.equal(service.replayOfficeEvent(failed.event_id),1);
    await until(() => latest('dual').receipt);
    assert.ok(media.receipt(failed.event_id));
    assert.equal(service.replayOfficeEvent(failed.event_id),0);
  });

  await t.test('05 真实 Core 停机后仅保留原销售宽限', async () => {
    assert.equal((await grant('chief',['member'])).status,200);
    assert.equal((await send('/office-admin',chief)).status,200);
    assert.equal((await send('/media',chief)).status,200);
    assert.equal((await send('/media',relog)).status,200);
    assert.equal((await send(me,relog)).status,200);
    for (const failure of [500, 'timeout']) {
      coreFailure = failure;
      assert.equal((await send('/media',chief)).status,503);
      coreFailure = undefined;
      assert.equal((await send('/media',chief)).status,200);
    }
    await service.stop();
    assert.equal((await send('/media',chief)).status,503);
    assert.equal((await send(me,chief)).status,503);
    assert.equal((await send('/media',relog)).status,503);
    assert.equal((await send(me,relog)).status,503);
    assert.equal((await send('/office-admin',chief)).status,200);
    assert.equal(ensureCount,0);
  });
}
