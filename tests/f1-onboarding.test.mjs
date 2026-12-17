import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setImmediate as defer } from 'node:timers/promises';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { createWeComSync } from '../sales-inbox/wecom-sync.mjs';
import { wecomRejectedIp } from '../sales-inbox/wecom-contact-api.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { wecomMismatchMessage } from '../sales-inbox/people.mjs';

const fixtureAt = '2026-11-24T02:00:00.000Z';
const tenantKey = 'tenant_f1_fixture';
const appId = 'cli_f1Fixture';
const corpId = 'wwFixtureF1';
const secret = 'fixture-secret-for-onboarding';
const env = { DSH_SALES_CONFIG_KEY: '78'.repeat(32) };
const jsonFile = (file, data) => writeFileSync(file, JSON.stringify(data));
const ok = data => Response.json({ code: 0, data });
const wecom = data => Response.json({ errcode: 0, ...data });
const noNetwork = url => assert.fail('Unexpected fixture request: ' + new URL(url).pathname);

function temporary(t, stop = () => {}) {
  const folder = mkdtempSync(join(tmpdir(), 'f1-onboarding-'));
  t.after(async () => {
    await stop();
    rmSync(folder, { force: true, recursive: true });
  });
  jsonFile(join(folder, 'sales-feishu-company.json'), { tenantKey });
  jsonFile(join(folder, 'wecom-sync.config.json'), { corpId, secret, callGapMs: 0, notify: { enabled: false } });
  jsonFile(join(folder, 'wecom-sync.state.json'), { baselineDone: true, backfillDone: fixtureAt, seen: {} });
  return folder;
}

function simulatedClock() {
  let at = Date.parse(fixtureAt);
  const tasks = new Map();
  return {
    now: () => at,
    advance: ms => { at += ms; },
    setInterval(task, interval) { const key = Symbol(); tasks.set(key, { task, interval }); return key; },
    clearInterval: key => tasks.delete(key),
    run(interval) {
      const rows = [...tasks.values()].filter(row => row.interval === interval);
      assert.ok(rows.length > 0);
      for (const row of rows) row.task();
    },
  };
}

async function readJson(response, expected = 200) {
  const result = await response;
  const body = await result.json();
  assert.equal(result.status, expected, JSON.stringify(body));
  return body;
}

function seedCustomer(storage, personId, externalId, name, minutes = 6) {
  const id = weComCustomerId(corpId, externalId);
  storage.insertCustomer({ id, owner: { id: personId, name: '合成归属' }, name, stage: '待首联',
    enteredAt: new Date(Date.parse(fixtureAt) - minutes * 60000).toISOString(),
    wecom: { corpId, externalId, name } });
  return id;
}

const roster = new Map([['staff', '测试销售'], ['boss', 'Boss'], ['wrong', 'Other'], ['later', 'Zed']]);
function wecomFixture(url) {
  assert.equal(url.hostname, 'qyapi.weixin.qq.com');
  if (url.pathname.endsWith('/gettoken')) return wecom({ access_token: 'fake-wecom-token', expires_in: 7200 });
  if (url.pathname.endsWith('/get_follow_user_list')) return wecom({ follow_user: ['later', 'staff', 'wrong', 'boss'] });
  if (url.pathname.endsWith('/user/get')) {
    const userid = url.searchParams.get('userid');
    if (!roster.has(userid)) return Response.json({ errcode: 60111 });
    return wecom({ userid, name: roster.get(userid), status: 1 });
  }
  return noNetwork(url);
}

function platformFixture() {
  let subject = 'boss';
  const tables = new Map();
  const sent = [];
  return {
    subject: value => { subject = value; },
    sent,
    async fetch(input, init) {
      const url = new URL(input);
      const path = url.pathname;
      if (url.hostname === 'qyapi.weixin.qq.com') return wecomFixture(url);
      if (url.hostname === 'accounts.feishu.cn' && path.endsWith('/device_authorization')) {
        return Response.json({ device_code: subject, verification_uri_complete: 'https://accounts.feishu.cn/fixture', interval: 5 });
      }
      if (url.hostname === 'open.feishu.cn') {
        if (path.endsWith('/oauth/token')) return Response.json({ access_token: init.body.get('device_code'), token_type: 'bearer' });
        if (path.endsWith('/user_info')) {
          const id = init.headers.authorization.split(' ').at(-1);
          return ok({ tenant_key: tenantKey, open_id: 'ou_' + id, name: '飞书 ' + id });
        }
        if (path.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'fixture-tenant', expire: 7200 });
        if (path.endsWith('/tenant/query')) return ok({ tenant: { tenant_key: tenantKey } });
        if (path.endsWith('/bitable/v1/apps') && init.method === 'POST') return ok({ app: { app_token: 'fixtureBase' } });
        if (path.endsWith('/tables')) {
          if (init.method === 'GET') return ok({ items: [] });
          const id = 'tbl' + tables.size;
          tables.set(id, JSON.parse(init.body).table.fields);
          return ok({ table_id: id });
        }
        if (path.endsWith('/fields') && init.method === 'GET') return ok({ items: tables.get(path.split('/').at(-2)) });
        if (path.endsWith('/im/v1/messages')) {
          sent.push(JSON.parse(init.body));
          return ok({ message_id: 'om_fixture_' + sent.length });
        }
      }
      if (url.hostname === 'api.ipify.org') return new Response('203.0.113.1');
      return noNetwork(url);
    },
  };
}

function directCore(t, network) {
  let core;
  const folder = temporary(t, () => core?.stop());
  const clock = simulatedClock();
  let accounts;
  core = createWorkbenchCore({
    dataDir: folder, clock, fetch: network,
    config: { env, prepareHost: false, syncDaemon: false, createFeishuLogin(args) {
      accounts = args.accounts;
      return { teamAppId: () => appId };
    } },
    logger: { log() {}, warn() {}, error: assert.fail },
  });
  const storage = workbenchFor(folder);
  const settings = createWorkbenchConfig(folder, { env });
  const origin = 'http://127.0.0.1:3097';
  function team(path, { cookie, body, token } = {}) {
    return core.routes.get('/sales/team-api')(new Request(origin + '/sales/team-api/' + path, {
      headers: { 'content-type': 'application/json', origin,
        ...(cookie && { cookie }), ...(token && { authorization: 'Bearer ' + token }) },
      ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
    }));
  }
  function login(key, linked, admin) {
    const response = accounts.loginCompanyFeishu({ appId, tenantKey, openId: 'ou_' + key, name: key }, { tenantKey }, false);
    const cookie = response.headers.get('set-cookie').split(';')[0];
    const session = accounts.teamSession(cookie, appId, tenantKey);
    if (linked) accounts.linkWeCom(session, { corpId, userId: linked, name: roster.get(linked) });
    if (admin) assert.equal(accounts.setTeamOwner(session.person.id, appId, tenantKey), true);
    return { cookie, id: session.person.id };
  }
  const select = (user, userId) => team('wecom-select', { ...user, body: { userId } });
  return { core, folder, clock, accounts, settings, storage, team, login, select };
}

test('F1 selection cache, unique claims, mismatch upload freeze, correction and administrator audit', async t => {
  const calls = [];
  const app = directCore(t, url => {
    calls.push(new URL(url).pathname);
    return wecomFixture(new URL(url));
  });
  const boss = app.login('boss', 'boss', true);
  const staff = app.login('employee');
  const other = app.login('other');
  const placeholder = app.accounts.directory.leadOwner(corpId, 'wrong', 'Other');
  const oldCustomer = seedCustomer(app.storage, placeholder.id, 'other-customer', '他人客户');
  assert.equal((await app.team('wecom-members')).status, 401);
  const views = await Promise.all([readJson(app.team('wecom-members', staff)), readJson(app.team('wecom-members', other))]);
  assert.deepEqual(views[0], views[1]);
  assert.deepEqual(views[0].members.map(row => row.name), [...roster.values()].sort((a, b) => a.localeCompare(b, 'zh-CN')));
  assert.equal(views[0].members.find(row => row.userId === 'boss').selectable, false);
  assert.equal(views[0].members.find(row => row.userId === 'wrong').selectable, true);
  assert.equal(calls.filter(path => path.endsWith('/get_follow_user_list')).length, 1);
  assert.equal((await app.select(staff, 'not-in-list')).status, 409);
  const selects = await Promise.all([app.select(staff, 'wrong'), app.select(other, 'wrong')]);
  assert.deepEqual(selects.map(row => row.status), [200, 409]);
  assert.equal((await readJson(app.team('wecom-members', other))).members.find(row => row.userId === 'wrong').selectable, false);
  app.clock.advance(600001);
  app.settings.setMany({ login: { agentId: '1000009', redirectUrl: 'https://sales.example.test/sales/wecom-return' } });
  await readJson(app.team('wecom-members', other));
  assert.equal(calls.filter(path => path.endsWith('/get_follow_user_list')).length, 2);
  const withScan = await readJson(app.team('wecom-status', other));
  assert.equal(withScan.enabled, true);
  assert.equal(withScan.selectionEnabled, true);
  assert.match((await readJson(app.team('wecom-start', { ...other, body: {} }))).url, /^https:\/\/open\.work\.weixin\.qq\.com\//);
  assert.equal((await readJson(app.team('customers', staff))).person.id, staff.id);

  app.accounts.directory.setBindingStatus(staff.id, boss.id, 'mismatch');
  const mismatch = await readJson(app.team('onboarding', staff));
  assert.equal(mismatch.steps[1].status, 'mismatch');
  assert.equal(mismatch.steps[1].message, wecomMismatchMessage);
  const rosterView = await readJson(app.team('people', boss));
  const blocked = rosterView.people.find(row => row.id === staff.id);
  assert.equal(blocked.wecomBindingStatus, 'mismatch');
  assert.equal(blocked.wecomMessage, wecomMismatchMessage);

  app.accounts.directory.forWeCom(corpId, 'staff', '测试销售');
  seedCustomer(app.storage, staff.id, 'staff-a', '测试客户');
  seedCustomer(app.storage, staff.id, 'staff-b', '陌生会话');
  await readJson(app.select(staff, 'staff'));
  assert.equal((await app.team('customers', staff)).status, 401);
  const renewed = app.login('employee');
  assert.equal((await readJson(app.team('customers', renewed))).person.id, staff.id);
  assert.equal(app.accounts.directory.get(placeholder.id), undefined);
  assert.equal(app.storage.getCustomer(oldCustomer).owner_id, placeholder.id);
  app.accounts.directory.setBindingStatus(staff.id, boss.id, 'verified');
  assert.equal((await app.select(renewed, 'later')).status, 409);

  await readJson(app.select(other, 'later'));
  assert.equal((await app.team('people', { ...other, body: { action: 'confirm-wecom', id: other.id } })).status, 403);
  const manage = (action, extra) => app.team('people', { ...boss, body: { action, id: other.id, ...extra } });
  assert.equal((await readJson(manage('confirm-wecom'))).people.find(row => row.id === other.id).wecomBindingStatus, 'verified');
  assert.equal((await readJson(manage('rebind', { userId: 'unavailable' }), 409)).error.includes('权限'), true);
  assert.equal((await readJson(manage('rebind', { userId: 'staff' }), 409)).error.includes('已被'), true);
  const unclaimed = app.login('third');
  await readJson(app.select(unclaimed, 'wrong'));
  // Unbind the new claimant before the administrator assigns that member to someone else.
  const third = (await readJson(app.team('customers', unclaimed))).person.id;
  await readJson(app.team('people', { ...boss, body: { action: 'unbind', id: third } }));
  assert.equal((await readJson(manage('rebind', { userId: 'wrong' }))).people.find(row => row.id === other.id).wecomUserId, 'wrong');
  assert.equal((await readJson(manage('unbind'))).people.find(row => row.id === other.id).wecomBindingStatus, 'todo');
  const audit = app.storage.read(db => db.prepare('SELECT person_id, actor_id, type, detail FROM people_events').all());
  assert.ok(audit.some(row => row.type === 'wecom-mismatch' && row.person_id === staff.id));
  assert.ok(audit.some(row => row.type === 'wecom-reselect' && row.person_id === staff.id));
  assert.ok(audit.some(row => row.type === 'wecom-verified' && row.actor_id === boss.id && JSON.parse(row.detail).manual));
  assert.ok(audit.some(row => row.type === 'rebind' && row.actor_id === boss.id));
  assert.ok(audit.some(row => row.type === 'unbind' && row.actor_id === boss.id));
});

test('F1 records trusted-IP failures, displays the address and sends each change once through the Feishu ledger', async t => {
  assert.equal(wecomRejectedIp('req 10.0.0.1, invalid ip, from ip: 203.0.113.10, more info 2.2.2.2'), '203.0.113.10');
  assert.equal(wecomRejectedIp('invalid ip, from ip：[2001:DB8::1]'), '2001:db8::1');
  assert.equal(wecomRejectedIp('invalid ip, host 192.0.2.1, from ip: 999.2.3.4'), undefined);
  const platforms = platformFixture();
  const app = directCore(t, platforms.fetch);
  const boss = app.login('boss', 'boss', true);
  const statePath = join(app.folder, 'wecom-sync.state.json');
  let badIp = '203.0.113.10';
  let tokenRejected = true;
  const sync = createWeComSync({ config: { corpId, secret, callGapMs: 0 }, statePath,
    workbenchOrigin: 'https://loopback.invalid',
    workbenchRequest: url => {
      assert.equal(url, 'https://loopback.invalid/sales/api/lead');
      return Response.json({ leads: [] });
    },
    fetchImpl(input) {
      const url = new URL(input);
      assert.equal(url.hostname, 'qyapi.weixin.qq.com');
      if (url.pathname.endsWith('/gettoken') && (!badIp || !tokenRejected)) return wecom({ access_token: 'fixture', expires_in: 7200 });
      if (badIp) return Response.json({ errcode: 60020, errmsg: 'invalid ip, from ip: ' + badIp + ', more info' });
      if (url.pathname.endsWith('/get_follow_user_list')) return wecom({ follow_user: [] });
      return noNetwork(url);
    }, now: app.clock.now, log() {}, warn() {},
  });
  const syncState = () => JSON.parse(readFileSync(statePath, 'utf8'));
  const noticeRows = () => {
    const db = new DatabaseSync(join(app.folder, 'wecom-notifications.sqlite'), { readOnly: true });
    try {
      return db.prepare("SELECT lead, recipient, status, channel FROM wecom_notifications WHERE type = 'trusted-ip-changed' ORDER BY rowid").all()
        .map(row => ({ ...row }));
    } finally { db.close(); }
  };
  async function notifications() {
    app.clock.run(15000);
    await defer();
    while (app.core.health().scheduler.inFlight) await defer();
  }
  app.core.start();
  await assert.rejects(sync.tick(), { code: 60020 });
  await assert.rejects(sync.tick(), { code: 60020 });
  assert.equal(syncState().trustedIpChanges.length, 1);
  const setting = (await readJson(app.team('setup', boss))).steps.find(row => row.id === 'wecom');
  assert.equal(setting.copy.find(row => row.label === '当前出口 IP').value, badIp);
  assert.equal(setting.checks.find(row => row.id === 'ip').status, 'error');
  assert.match(setting.checks.find(row => row.id === 'ip').message, /203\.0\.113\.10.*可信 IP/);
  assert.match(setting.checks.find(row => row.id === 'ip').fix, /应用管理 → 自建应用 → 企业可信 IP/);
  await notifications();
  assert.deepEqual(noticeRows(), [{ lead: badIp, recipient: boss.id, status: 'dry-run', channel: 'feishu' }]);
  assert.equal(platforms.sent.length, 0);

  app.settings.setMany({ worker: { ...app.settings.stored('worker'),
    notify: { enabled: true, channel: 'wecom', feishu: { appId, appSecret: secret } } } });
  tokenRejected = false;
  badIp = '203.0.113.11';
  await assert.rejects(sync.tick(), { code: 60020 });
  await assert.rejects(sync.tick(), { code: 60020 });
  await notifications();
  await notifications();
  assert.equal(platforms.sent.length, 1);
  assert.match(platforms.sent[0].content, /203\.0\.113\.11/);
  assert.deepEqual(noticeRows().map(row => [row.lead, row.status, row.channel]),
    [['203.0.113.10', 'dry-run', 'feishu'], ['203.0.113.11', 'sent', 'feishu']]);
  badIp = null;
  await sync.tick();
  assert.equal(syncState().trustedIp.status, 'ok');
  assert.equal((await readJson(app.team('setup', boss))).steps.find(row => row.id === 'wecom').checks[1].status, 'todo');
});
