import assert from 'node:assert/strict';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { RequestError } from '../sales-inbox/core/request-error.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { prepareWeComImport } from '../sales-inbox/wecom-leads.mjs';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { createFeishuNotify } from '../sales-inbox/feishu-notify.mjs';

const day = '2026-11-24';
const start = Date.parse(day + 'T09:00:00+08:00');
const iso = epoch => new Date(epoch).toISOString();
const tenantKey = 'tenant-test';
const corpId = 'wwFixture';
const appId = 'cli_test';
const env = { DSH_SALES_FEISHU_APP_ID: appId, DSH_SALES_FEISHU_APP_SECRET: 'fake-app-secret', DSH_SALES_CONFIG_KEY: '21'.repeat(32) };
const workbenchUrl = 'https://workbench.example';

function folderFor(t, stop = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'r2-notify-'));
  t.after(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
function platform() {
  const requests = [];
  const outgoing = [];
  const edits = [];
  let patchFailures = 0;
  const members = ['alice', 'adminA', 'adminB', 'inactive'];
  return { requests, outgoing, edits, members, failNextPatch: () => patchFailures++, async fetch(url, init) {
    const { pathname, origin, searchParams } = new URL(url);
    assert.equal(origin, 'https://open.feishu.cn');
    requests.push(pathname);
    if (pathname.endsWith('/tenant_access_token/internal')) {
      return Response.json({ code: 0, tenant_access_token: 'fake-tenant', expire: 7200 });
    }
    assert.equal(init.headers.authorization, 'Bearer fake-tenant');
    if (pathname.endsWith('/im/v1/chats')) {
      return Response.json({ code: 0, data: { items: [{ chat_id: 'oc_first_response', name: '销售首响播报' }], has_more: false } });
    }
    if (pathname.endsWith('/im/v1/chats/oc_first_response')) return Response.json({ code: 0, data: { moderation_permission: 'all_members' } });
    if (pathname.endsWith('/members')) {
      return Response.json({ code: 0, data: { items: members.map(name => ({ name, member_id: 'ou_' + name })) } });
    }
    const body = JSON.parse(init.body);
    const card = JSON.parse(body.content);
    if (init.method === 'PATCH') {
      if (patchFailures > 0) {
        patchFailures--;
        throw Object.assign(new Error('连接中断'), { code: 'ECONNREFUSED' });
      }
      edits.push({ id: pathname.split('/').at(-1), card });
      return Response.json({ code: 0 });
    }
    assert.equal(pathname, '/open-apis/im/v1/messages');
    const id = 'om_' + (outgoing.length + 1);
    outgoing.push({ id, to: body.receive_id, type: searchParams.get('receive_id_type'), card, uuid: body.uuid });
    return Response.json({ code: 0, data: { message_id: id } });
  } };
}

async function setup(t) {
  let core;
  const folder = folderFor(t, () => core?.stop());
  const fake = platform();
  let now = start - 12 * 3600000;
  const timers = new Map();
  const clock = { now: () => now, setInterval: (fn, ms) => (timers.set(ms, fn), ms),
    clearInterval: ms => timers.delete(ms) };
  const configPath = join(folder, 'wecom-sync.config.json');
  writeFileSync(configPath, JSON.stringify({ corpId, collector: { mode: 'realtime' }, notify: { enabled: false, workbenchUrl } }));
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  let accounts;
  core = createWorkbenchCore({ dataDir: folder, clock, fetch: fake.fetch, config: {
    workerHome: folder, archiveHome: folder, env, prepareHost: false, syncDaemon: false,
    createFeishuLogin(args) { accounts = args.accounts; return { teamAppId: () => appId }; },
  } });
  const storage = workbenchFor(folder);
  async function login(name) {
    const openId = 'ou_' + name;
    const company = { tenantKey };
    const result = accounts.loginCompanyFeishu({ ...company, appId, openId, name }, company, false);
    const { person } = await result.json();
    const cookie = result.headers.get('set-cookie').split(';')[0];
    const session = () => accounts.teamSession(cookie, appId, tenantKey);
    accounts.linkWeCom(session(), { corpId, userId: name });
    return { ...person, cookie, session };
  }
  const alice = await login('alice');
  const adminA = await login('adminA');
  const adminB = await login('adminB');
  const inactive = await login('inactive');
  accounts.setTeamOwner(adminA.id, appId, tenantKey);
  accounts.manage(adminA.session(), adminB.id, 'role', 'manager');
  accounts.manage(adminA.session(), inactive.id, 'role', 'manager');
  accounts.manage(adminA.session(), inactive.id, 'disable');
  core.start();
  const team = (user, path, body) => core.routes.get('/sales/team-api')(new Request(workbenchUrl + '/sales/team-api/' + path, {
    headers: { cookie: user.cookie, 'content-type': 'application/json' },
    ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
  }));
  function add(name, entered) {
    const lead = prepareWeComImport({ corpId, externalId: name, name, memberId: 'alice', ownerName: 'Alice',
      enteredAt: iso(entered), addWay: 1 }, iso(now), null, RequestError, () => ({ id: alice.id, name: alice.name }));
    storage.insertCustomer(lead);
    return lead;
  }
  return { ...fake, folder, core, storage, configPath, alice, adminA, login, team, add,
    setNow: at => { now = at; } };
}

test('historical internal actor IDs resolve by tenant without rewriting stored events', async t => {
  const { storage, team, login, add } = await setup(t);
  const lead = add('history', start);
  const alice = await login('alice');
  const events = [{ type: 'purchase-grade', actor: alice.id, at: iso(start) },
    { type: 'purchase-fact', actor: 'P-unknown', at: iso(start) }, { type: 'queue-status', actor: '原始姓名', at: iso(start) }];
  events.push({ type: 'first-response-confirmed', at: iso(start), actor: alice.id });
  const history = { firstResponse: { minutes: 7 }, followupResponse: { state: 'waiting' } };
  storage.updateCustomer(lead.id, row => ({ ...row, ...history, events }));
  storage.doc('first-response-links').set('old-chat', { customerId: lead.id });
  const response = await team(alice, 'customers');
  assert.equal(response.status, 200, await response.clone().text());
  const card = (await response.json()).leads.find(row => row.id === lead.id);
  const details = await (await team(alice, 'customers?id=' + encodeURIComponent(lead.id))).json();
  for (const view of [card, details.lead]) {
    assert.ok(!Object.hasOwn(view, 'firstResponse') && !Object.hasOwn(view, 'followupResponse'));
    assert.ok(view.events.every(row => row.type !== 'first-response-confirmed'));
  }
  const projected = card.events;
  const persisted = storage.getCustomer(lead.id).body;
  assert.deepEqual(persisted.firstResponse, history.firstResponse);
  assert.deepEqual(persisted.followupResponse, history.followupResponse);
  assert.deepEqual(storage.doc('first-response-links').get('old-chat'), { customerId: lead.id });
  assert.deepEqual(projected.map(row => row.actorName), ['alice', '未知操作人', undefined]);
  assert.deepEqual(storage.getCustomer(lead.id).body.events, events);
});

test('notify-settings saves both groups and timings, checks membership read-only and sends exactly one explicit drill', async t => {
  const { team, adminA, alice, outgoing, edits } = await setup(t);
  const input = { chatId: 'oc_first_response', dailyChatId: 'oc_first_response', followupMinutes1: 45, followupMinutes2: 90 };
  const saved = await team(adminA, 'notify-settings', input);
  assert.equal(saved.status, 200, await saved.clone().text());
  const view = await (await team(adminA, 'notify-settings', { minutes1: 4 })).json();
  assert.deepEqual([view.chatId, view.dailyChatId], [input.chatId, input.dailyChatId]);
  assert.ok(!Object.hasOwn(view, 'followupStages') && !Object.hasOwn(view, 'stages'));
  const checked = await (await team(adminA, 'notify-settings', { action: 'check' })).json();
  assert.equal(checked.ok, true);
  assert.equal(checked.groups.length, 1);
  assert.ok(checked.groups[0].mentions.some(row => row.personId === alice.id && row.matchedBy === 'open_id'));
  assert.equal(outgoing.length, 0);
  assert.equal((await team(alice, 'notify-settings', { action: 'test-notify' })).status, 403);
  const drill = await (await team(adminA, 'notify-settings', { action: 'test-notify' })).json();
  assert.equal(drill.mentioned, true);
  assert.equal(outgoing.length, 1);
  assert.equal(edits.length, 1);
  assert.equal(drill.messageId, outgoing[0].id);
  assert.equal(edits[0].id, drill.messageId);
  assert.equal(edits[0].card.header.template, 'green');
});

test('due, overdue, daily-review, collection and handoff use Feishu by default and dry-run never fetches', async t => {
  const folder = folderFor(t);
  const fake = platform();
  const seller = { id: 'P-alice', name: 'Alice' };
  const admin = { id: 'P-admin', name: 'Admin' };
  const people = new Map([seller, admin].map(person => [person.id, { ...person, status: 'active', feishu_tenant: tenantKey,
    feishu_app_id: appId, feishu_open_id: 'ou_' + person.name }]));
  const lead = { id: 'WECOM-fixture', owner: seller, name: '合成客户', enteredAt: iso(start), wecom: { externalId: 'test' },
    events: [{ id: 'handoff', type: 'handoff', toOwner: seller }], nextAt: '2026-11-23' };
  const now = () => start + 11 * 3600000 + 45 * 60000;
  let config = { collector: { mode: 'realtime' }, notify: { enabled: false, workbenchUrl }, daily: { autoUpload: true } };
  const feishu = createFeishuNotify({ readConfig: () => config, env, companyIdentity: () => ({ tenantKey }), now,
    fetchImpl: fake.fetch, directory: { get: id => people.get(id), feishuOpenIdFor: () => null } });
  const create = () => createNotifications({ folder, readConfig: () => config, loadLeads: () => [lead], feishu, now,
    fetchImpl: () => assert.fail('optional WeCom transport was called'), peopleFor: () => [seller, admin],
    recipients: { admins: () => [admin.id] },
    collectionEmployees: () => [{ tenant: tenantKey, employeeId: seller.id, ownerId: seller.id, freshness: 'stale' }],
    dailyReviewRows: () => [{ id: seller.id, hasBusiness: true, automaticallyCounted: 1, aiRecognized: 1 }],
    overdueDailyRows: () => [{ name: seller.name, dailyStatus: '待上传' }] });
  await create().tick();
  assert.deepEqual(fake.requests, []);
  assert.ok(create().status().recent.every(row => row.status === 'dry-run' && row.channel === 'feishu'));
  rmSync(join(folder, 'wecom-notifications.sqlite'));
  config = { ...config, notify: { ...config.notify, enabled: true } };
  await create().tick();
  await create().tick();
  assert.deepEqual(fake.outgoing.map(row => row.card.header.title.content).sort(),
    ['今日到期汇总', '逾期汇总', '昨日日报逾期汇总', '今日日报', '本机企微采集超时', '客户转交'].sort());
  assert.ok(create().status().recent.every(row => row.status === 'sent' && row.channel === 'feishu'));
});

test('yesterday daily digest is revalidated independently of rated customer plans', async t => {
  for (const remaining of [[], [{ name: '乙', dailyStatus: '有改动，要重新上传' }]]) {
    const folder = folderFor(t);
    const sent = [];
    let queries = 0;
    const service = createNotifications({ folder, now: () => start + 11 * 3600000, loadLeads: () => [], peopleFor: () => [],
      readConfig: () => ({ corpId: 'wwFixture', secret: 'fixture',
        notify: { enabled: true, channel: 'wecom', agentId: 7, managerUserIds: ['boss'] }, daily: { autoUpload: true } }),
      readRating: () => assert.fail('no customers in this digest'),
      overdueDailyRows: () => queries++ === 0 ? [{ name: '甲', dailyStatus: '待上传' }] : remaining,
      async fetchImpl(url, options) {
        if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fixture' });
        sent.push(JSON.parse(options.body).text.content);
        return Response.json({ errcode: 0 });
      },
    });
    await service.tick();
    assert.equal(queries, 2);
    const digest = service.status().recent.find(row => row.type === 'daily-overdue');
    assert.equal(digest.status, remaining.length ? 'sent' : 'skipped');
    assert.equal(sent.length, Boolean(remaining.length) ? 1 : 0);
    if (remaining.length) {
      assert.match(sent[0], /昨日日报逾期汇总.*\n.*\n乙 · 有改动，要重新上传/);
      assert.doesNotMatch(sent[0], /甲/);
    }
  }
});
