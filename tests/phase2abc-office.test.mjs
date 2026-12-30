import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createOfficeGateway } from '../deploy/linux/office-gateway.mjs';
import { startWorkbenchServer } from '../sales-inbox/server.mjs';
import { createSalesAccounts } from '../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createSalesFeishuLogin } from '../sales-inbox/sales-feishu-login.mjs';
import { legacyToCrmV2 } from '../sales-inbox/modules/crm-v2/legacy-mapping.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { summaryDepartment } from '../boss-board/summary.mjs';

const sales = '/?sales-entry=workbench';
const board = '/boss-board';
const summary = '/api/boss-board/v1/summary';
const bootstrap = '/sales/team-api/customers?view=bootstrap';
const issue = '/sales/team-api/pc-mobile-session';
const mode = '/sales/team-api/view-mode';
const customers = '/sales/m-api/customers';
const origin = 'https://joint.invalid';

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'joint-office-'));
  const tenantKey = 'joint-company', appId = 'cli_fixture', corpId = 'wwTest';
  const office = { employeeRoles: {}, salesGovernance: { tenantKey }, singleReception: { enabled:true, employeeIds:[] } };
  writeFileSync(join(dir, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  const storage = initializeWorkbench(dir);
  const now = () => Date.parse('2026-12-24T06:00:00Z');
  const accounts = createSalesAccounts({ storage, office, now, tenantKey: () => tenantKey });
  const identity = userId => ({ tenantKey, appId, userId, openId:'ou_'+userId, name:'合成身份-'+userId });
  const add = (role, grants) => {
    const { id } = accounts.directory.login(identity(role), null, { unassigned:true });
    office.employeeRoles[id] = grants;
    return id;
  };
  const chief = add('chief', { sales:'admin' });
  const dual = add('dual', { sales:'admin', boss:'boss' });
  add('plain', {});
  add('boss', { boss:'boss' });
  office.singleReception.employeeIds.push(dual);
  accounts.directory.bind(dual, { corpId, userId:'dual', name:'合成接待号' });
  const id = weComCustomerId(corpId, 'fixture-lead');
  const card = { id, tenantKey, name:'合成私有客户', stage:'待首联', events:[], owner:{ id:dual, name:'合成身份-dual' },
    source:'企业微信', enteredAt:new Date(now()).toISOString(),
    wecom:{ corpId, externalId:'fixture-lead', memberId:'dual', memberName:'合成接待号' } };
  card.crmV2 = legacyToCrmV2({ lead:card, today:'2026-12-24' }).crmV2;
  storage.insertCustomer(card);
  const signIn = (user='dual') => accounts.loginCompanyFeishu(identity(user), { tenantKey }).headers.get('set-cookie').split(';')[0];
  const proxyToken = randomBytes(32).toString('hex');
  const gateways = [];
  let service, offline = false, external = 0;
  t.after(async () => {
    for (const gateway of gateways) await new Promise(resolve => {
      gateway.close(resolve);
      gateway.closeAllConnections();
    });
    try { await service?.stop(); } finally {
      storage.close();
      rmSync(dir, { recursive:true, force:true });
    }
    assert.equal(external, 0, 'No external provider calls in this test');
  });
  service = await startWorkbenchServer({ dataDir:dir, clock:{ now, setInterval, clearInterval },
    config:{ port:0, proxyToken, prepareHost:false, syncDaemon:false, cloud:true, office,
      env:{ DSH_SALES_CONFIG_KEY:randomBytes(32).toString('hex'), DSH_OFFICE_PUBLIC_ORIGIN:origin },
      createFeishuLogin: options => ({ ...createSalesFeishuLogin({ ...options,
        getApp:() => ({ id:appId, secret:'synthetic' }), renderQr:() => '' }), teamAppId:() => appId }) },
    fetch:async () => { external++; throw new Error('External service disabled'); } });
  async function gateway(standaloneSales = true, standaloneBossBoard = true) {
    let instances = 0;
    const server = createOfficeGateway({ coreUrl:service.origin, coreProxyToken:proxyToken, publicHost:'joint.invalid',
      standaloneSales, standaloneBossBoard, now,
      fetchImpl:(url, init) => {
        assert.equal(new URL(url).origin, service.origin);
        return offline ? Response.json({}, { status:503 }) : fetch(url, { ...init, redirect:'manual' });
      },
      // In the fallback control only, route the legacy HTTP data calls to the
      // same local Core. No installed Harness instance or shared profile is used.
      pool:{ stats:() => ({ instances }), ensure() {
        instances++;
        return { port:Number(new URL(service.origin).port), authCookie:'joint=fixture' };
      } },
    });
    gateways.push(server);
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const root = 'http://127.0.0.1:' + server.address().port;
    const send = async (path, cookie, status = 200, { body, token } = {}) => {
      const target = new URL(path, root);
      assert.equal(target.origin, root);
      const response = await fetch(target, { redirect:'manual', method:body ? 'POST' : 'GET',
        headers:{ cookie, origin, ...(body && { 'content-type':'application/json' }),
          ...(token && { authorization:'Bearer ' + token }) }, ...(body && { body:JSON.stringify(body) }) });
      const raw = await response.text();
      assert.ok([status].flat().includes(response.status), path + ' expected ' + status + ' got ' + response.status);
      return response.headers.get('content-type')?.includes('application/json') ? JSON.parse(raw) : raw;
    };
    return { send, instances:() => instances };
  }
  return { gateway, accounts, office, storage, signIn, chief, dual, id, offline: value => { offline = value; } };
}

function checkSummary(data) {
  assert.equal(data.boardSummaryOnly, true);
  const row = data.departments.find(d => d.department === 'sales');
  assert.equal(row.status, 'ok');
  assert.ok(row.metrics.length > 0);
  assert.doesNotMatch(JSON.stringify(data), /合成私有客户|合成身份|合成接待号|personId|customerId|bySales|byWecomAccount|drilldown/);
  return row;
}

test('2ABC 双入口并开：同一公司会话切换销售视角，旧派生票失效，老板汇总与销售菜单分别复验', async t => {
  const f = await fixture(t);
  const { send, instances } = await f.gateway();
  const cookie = f.signIn();
  assert.match(await send(sales, cookie), /standalone\.js/);
  assert.match(await send(board, cookie), /summary\.js/);
  assert.equal((await send(bootstrap, cookie)).receptionState, 'ready');
  const first = await send(issue, cookie, 200, { body:{} });
  assert.equal(first.sessionKind, 'sales_wecom');
  assert.equal((await send(customers + '/' + f.id, cookie, 200, first)).canEdit, true);
  checkSummary(await send(summary, cookie));
  await send(mode, cookie, 200, { body:{ mode:'sales' } });
  await send(customers, cookie, [401,403], first);
  const limited = await send(bootstrap, cookie);
  assert.equal(limited.viewMode, 'sales');
  assert.equal(limited.capabilities.viewTeamDaily, false);
  assert.equal(limited.bossBoard, false);
  for (const path of [board, summary]) await send(path, cookie, 403);
  const second = await send(issue, cookie, 200, { body:{} });
  assert.equal((await send(customers, cookie, 200, second)).items[0].id, f.id);
  await send(mode, cookie, 200, { body:{ mode:'admin' } });
  await send(customers, cookie, [401,403], second);
  assert.equal((await send(bootstrap, cookie)).capabilities.viewTeamDaily, true);
  checkSummary(await send(summary, cookie));
  await send('/office-logout', cookie, 302);
  for (const path of [summary, bootstrap]) await send(path, cookie, 401);
  assert.equal(instances(), 0);
});

test('2ABC 双岗撤销销售、重新登录、恢复及离职：独立入口不放大凭据，也不改已交接的客户', async t => {
  const f = await fixture(t);
  const { send, instances } = await f.gateway();
  const cookie = f.signIn();
  const original = await send(issue, cookie, 200, { body:{} });
  checkSummary(await send(summary, cookie));
  f.accounts.directory.manage(f.dual, f.chief, 'disable');
  assert.equal(f.storage.getCustomer(f.id).owner_id, f.chief);
  assert.equal(f.accounts.directory.wecomAccounts(f.dual).length, 0);
  for (const path of [summary, board, sales, bootstrap]) await send(path, cookie, 403);
  await send(customers, cookie, [401,403], original);
  const fresh = f.signIn();
  const report = await send(summary, fresh);
  checkSummary(report);
  assert.deepEqual(report.departments.map(d => d.department), ['sales']);
  await send(sales, fresh, 403);
  await send(issue, fresh, 403, { body:{} });
  await send(customers + '/' + f.id + '/quick-note', fresh, [401,403],
    { token:original.token, body:{ text:'拒绝改写', version:1 } });
  f.accounts.directory.manage(f.dual, f.chief, 'enable');
  await send(summary, fresh, 403);
  await send(sales, fresh, 403);
  const restored = f.signIn();
  checkSummary(await send(summary, restored));
  assert.equal((await send(bootstrap, restored)).salesAccess, true);
  assert.equal(f.storage.getCustomer(f.id).owner_id, f.chief);
  f.accounts.directory.offboard(f.dual, null, 'offboarding-revoke', { source:'feishu-event' });
  for (const path of [summary, bootstrap]) await send(path, restored, [401,403]);
  assert.equal(instances(), 0);
});

test('2ABC 同一批员工在新旧入口的岗位、接待状态和汇总一致，两个开关可独立回退', async t => {
  const f = await fixture(t);
  const dual = f.signIn(), neither = f.signIn('plain'), boss = f.signIn('boss'), chief = f.signIn('chief');
  const fresh = await f.gateway();
  const observed = await fresh.send(bootstrap, dual);
  const totals = checkSummary(await fresh.send(summary + '?range=week', dual));
  // Chrome asks for this separately from the document, including on history changes.
  await fresh.send('/favicon.ico', dual, 200);
  await fresh.send('/favicon.svg', dual, 200);
  await fresh.send(sales, neither, 403);
  await fresh.send(summary, neither, 403);
  await fresh.send(sales, boss, 403);
  await fresh.send(summary, chief, 403);
  assert.equal((await fresh.send(bootstrap, chief)).salesAccess, true);
  checkSummary(await fresh.send(summary, boss));
  await fresh.send('/office-healthz', dual);
  f.offline(true);
  for (const path of [sales, bootstrap, board, summary]) await fresh.send(path, dual, 503);
  f.offline(false);
  assert.equal(fresh.instances(), 0);
  for (const [saleOn, boardOn] of [[false,true],[true,false],[false,false]]) {
    const route = await f.gateway(saleOn, boardOn);
    if (saleOn || boardOn) {
      await route.send('/favicon.ico?v=1', dual, 200);
      await route.send('/favicon.svg?v=1', dual, 200);
      assert.equal(route.instances(), 0);
    }
    await route.send(bootstrap, neither, 403);
    assert.deepEqual(await route.send(bootstrap, dual), observed);
    const countAfterSale = route.instances();
    assert.equal(countAfterSale, saleOn ? 0 : 1);
    if (boardOn) assert.deepEqual(checkSummary(await route.send(summary + '?range=week', dual)).metrics, totals.metrics);
    else {
      await route.send(summary, dual, 404);
      const old = await route.send('/api/boss-board/v1?range=week', dual);
      assert.deepEqual(summaryDepartment(old.departments.find(d => d.department === 'sales')).metrics, totals.metrics);
    }
    assert.equal(route.instances(), countAfterSale + (boardOn ? 0 : 1));
  }
});
