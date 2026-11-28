import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter, once } from 'node:events';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';
import { syntheticArchive, fixtureAt, fixtureOwn, fixtureSource } from './archive-fixture.mjs';
import { digest } from '../sales-inbox/setup/employee-harness/archive-onboarding.mjs';
import { createAutomaticCollection, createCollectionLock, readCollectionConfig } from '../sales-inbox/setup/employee-harness/automatic-collection.mjs';
import { collectionWindow } from '../sales-inbox/setup/employee-harness/collection-hours.mjs';
import { checkOffice } from '../sales-inbox/setup/employee-harness/check-office.mjs';
import { hasWeComWorkspace } from '../sales-inbox/setup/employee-harness/bridge.mjs';
import { automaticClientStatus } from '../sales-inbox/collector/windows-wecom.mjs';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { createEmployeeCollectionStatus } from '../sales-inbox/employee-collection-status.mjs';
import { createSalesAccounts, createSalesTeam } from '../sales-inbox/sales-accounts.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { maxMessageBytes, maxMessageCharacters } from '../sales-inbox/collector/archive-messages.mjs';
import { maxBatchBytes } from '../sales-inbox/collector/protocol.mjs';

const corpId = 'wwFixture';
const actor = { employee: 'employee-fixture', name: '测试销售', owner: 'sales-fixture', tenant: 'tenant-fixture' };
const source = digest(['installation-fixture', fixtureSource]);
const contact = digest([source, 'contact']);
const claimChat = digest([source, 'unknown']);
const time = clock => Date.parse('2026-11-24T' + clock + ':00+08:00');
const lead = { id: weComCustomerId(corpId, 'customer'), name: '测试客户', owner: { id: actor.owner, name: actor.name },
  wecom: { corpId, externalId: 'customer', remark_mobiles: ['13800138001'] }, events: [] };
const teamRequest = (endpoint, body, cookie = 'sales') => new Request('https://fixture.test/sales/team-api/' + endpoint, {
  method: body ? 'POST' : 'GET', headers: { cookie, ...(body ? { 'content-type': 'application/json' } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});

async function setup(t, { confirmedUnknown = true } = {}) {
  const archive = syntheticArchive(t);
  const { archiveHome, folder } = archive;
  const stateFile = join(folder, 'collection-state.json');
  const config = readCollectionConfig(join(folder, 'absent.json'));
  const local = createLocalWeComChats(folder, { corpId: () => corpId });
  let now = time('10:00');
  const statuses = createEmployeeCollectionStatus(folder, { now: () => now });
  let roster = [lead];
  const leads = owner => roster.filter(row => owner === 'manager' || row.owner.id === owner);
  const reports = [];
  const uploads = [];
  const probes = [];
  const logs = [];
  const assertResults = async result => {
    const value = await result.json();
    if (!result.ok) throw Object.assign(new Error(value.error), { status: result.status, code: value.code });
    return value;
  };
  const onboard = body => local.onboard(teamRequest('local-wecom-onboarding', body), actor, leads);
  await onboard({ action: 'confirm', source, label: actor.name });
  writeFileSync(join(archiveHome, 'onboarding-state.json'), JSON.stringify({ installation: 'installation-fixture', users: {
    [actor.owner]: { accepted: { [source]: confirmedUnknown ? [claimChat] : [] } },
  } }));
  const flags = { running: true, loggedIn: true, network: true, collector: 'idle', authenticated: true, current: true };
  const lock = createCollectionLock();
  let collectCount = 0;
  let interceptCollect;
  let interceptUpload;
  let loseReply = false;
  const session = {
    isCurrent: () => flags.current,
    account() {
      if (!flags.authenticated) throw Object.assign(new Error('fixture session expired'), { status: 401 });
      return { person: { id: actor.owner, role: 'sales' }, leads: leads(actor.owner) };
    },
    async onboard(body) {
      if (body?.action === 'batch') uploads.push(body);
      if (body?.action === 'identify') probes.push(body);
      await interceptUpload?.(body);
      const result = await assertResults(await onboard(body));
      if (loseReply && body?.action === 'batch') {
        loseReply = false;
        throw new Error('fixture reply lost after commit');
      }
      return result;
    },
    async report(body) {
      reports.push(body);
      return assertResults(await statuses.receive(teamRequest('collection-status', body), actor));
    },
  };
  const create = () => createAutomaticCollection({ archiveHome, stateFile, config, lock, sessionFor: () => session,
    checkOffice: () => flags.network, checkClient: () => flags, checkCollector: () => flags.collector,
    discoverAccounts: () => [{ id: fixtureSource, directory: archiveHome }], now: () => now, log: text => logs.push(text),
    async collect(directory) {
      assert.equal(directory, archiveHome);
      collectCount++;
      await interceptCollect?.();
      archive.collected('batch-' + collectCount, new Date(now).toISOString());
    },
  });
  return { archive, local, statuses, flags, lock, reports, uploads, probes, logs, create, config,
    onboard, leads, roster: value => { roster = value; }, interceptUpload: fn => { interceptUpload = fn; },
    clock: value => { now = value; }, collectCount: () => collectCount,
    checkpoint: () => Object.values(JSON.parse(readFileSync(stateFile, 'utf8')).sources)[0],
    intercept: fn => { interceptCollect = fn; }, loseReply: () => { loseReply = true; } };
}

test('uses default and configurable work hours, skips unmet prerequisites and logs each reason once per hour across restarts', async t => {
  const env = await setup(t);
  assert.deepEqual(env.config, { enabled: true, intervalMinutes: 10, workHours: '08:30-21:30' });
  const config = join(env.archive.folder, 'collection.config.json');
  writeFileSync(config, '{"intervalMinutes":5,"workHours":"22:00-06:00"}');
  assert.equal(readCollectionConfig(config).intervalMinutes, 5);
  assert.equal(collectionWindow(time('00:15'), readCollectionConfig(config).workHours).working, true);
  env.clock(time('08:29'));
  assert.equal(await env.create().tick(), undefined);
  assert.equal(env.reports.length, 0);
  env.clock(time('08:30'));
  env.flags.network = false;
  assert.equal((await env.create().tick()).reason, 'office-offline');
  env.clock(time('09:29'));
  await env.create().tick();
  assert.equal(env.logs.length, 1);
  env.clock(time('09:30'));
  await env.create().tick();
  assert.equal(env.logs.length, 2);
  env.flags.network = true;
  env.flags.running = false;
  assert.equal((await env.create().tick()).reason, 'wecom-closed');
  env.flags.running = true;
  env.flags.loggedIn = false;
  assert.equal((await env.create().tick()).reason, 'wecom-login');
  env.flags.loggedIn = true;
  env.flags.collector = 'busy';
  assert.equal((await env.create().tick()).reason, 'collector-busy');
  env.flags.collector = 'unavailable';
  assert.equal((await env.create().tick()).reason, 'collector-unavailable');
  env.flags.authenticated = false;
  assert.equal((await env.create().tick()).reason, 'team-session');
  env.flags.authenticated = true;
  unlinkSync(join(env.archive.archiveHome, 'onboarding-state.json'));
  assert.equal((await env.create().tick()).reason, 'source-unconfirmed');
  assert.equal(env.collectCount(), 0);
  assert.equal(env.reports.length, 9);
  assert.equal(hasWeComWorkspace(['消息', '通讯录']), true);
  assert.equal(hasWeComWorkspace(['消息', '通讯录', '扫码登录']), false);
  assert.equal(hasWeComWorkspace(['企业微信']), false);
  assert.deepEqual(automaticClientStatus(true, ['企业微信']), { running: true, loggedIn: null });
  assert.deepEqual(automaticClientStatus(true, ['扫码登录']), { running: true, loggedIn: false });
  assert.deepEqual(automaticClientStatus(true, ['消息', '通讯录']), { running: true, loggedIn: true });
  assert.deepEqual(automaticClientStatus(false, []), { running: false, loggedIn: false });
});

test('reuses the TLS office probe and admits only the expected workbench response', async () => {
  function fake(statusCode, fragments) {
    return (url, options, emit) => {
      assert.equal(url.href, 'https://office.fixture.test/sales/team');
      assert.equal(options.ca, 'fixture-ca');
      queueMicrotask(() => {
        const response = Object.assign(new EventEmitter(), { statusCode, setEncoding: value => assert.equal(value, 'utf8') });
        emit(response);
        for (const part of fragments) response.emit('data', part);
        response.emit('end');
      });
      return new EventEmitter();
    };
  }
  const check = (status, payload) => checkOffice({ ca: 'fixture-ca', origin: 'https://office.fixture.test', getImpl: fake(status, payload) });
  assert.equal(await check(200, ['/sales/team-', 'static/sales-team.js']), true);
  assert.equal(await check(200, ['other page']), false);
  assert.equal(await check(503, ['/sales/team-static/sales-team.js']), false);
});

test('preflights both external branches and stages unmatched clues without including bot, group, document or system data', async t => {
  const env = await setup(t);
  env.archive.write(db => db.exec("UPDATE participants SET participant_kind = 'external' WHERE display_name = '测试客户'"));
  env.archive.message('out', { direction: 'outgoing', from: fixtureOwn });
  env.archive.message('in');
  env.archive.message('unknown', { conversation: 'unknown', from: '12345678901234567' });
  env.archive.message('bot', { conversation: 'bot', from: '66666' });
  for (const conversation of ['group', 'document', 'system']) env.archive.message(conversation, { conversation });
  const result = await env.create().tick();
  assert.deepEqual([result.outcome, result.uploaded, result.pendingClaim], ['success', 2, 1]);
  assert.deepEqual(new Set(env.uploads.map(row => row.conversation)), new Set([contact]));
  assert.equal(env.local.summary(lead).count, 2);
  const claims = await env.local.claims(teamRequest('customer-claims'), actor, () => [lead]);
  assert.equal((await claims.json()).claims[0].name, '陌生会话');
  assert.deepEqual(new Set(env.probes.map(row => row.conversation)), new Set([contact, claimChat]));
  assert.ok(env.probes.every(row => row.messages === undefined));
  assert.ok(env.uploads.every(row => row.kind === 'external' && row.admission));
  const [status] = env.statuses.list(actor.tenant);
  assert.deepEqual([status.freshness, status.uploaded, status.pendingClaim], ['fresh', 2, 1]);
});

test('keeps unclassified chats without a customer match local until employee review and blocks mismatched collection sources', async t => {
  const env = await setup(t, { confirmedUnknown: false });
  env.archive.message('unknown', { conversation: 'unknown', from: '12345678901234567' });
  assert.equal((await env.create().tick()).uploaded, 0);
  assert.deepEqual(env.probes.map(row => row.conversation), [claimChat]);
  assert.equal(env.uploads.length, 0);
  env.intercept(() => env.archive.collected('other-batch', fixtureAt, 'other-account'));
  env.archive.message('known');
  assert.equal((await env.create().tick()).reason, 'source-unconfirmed');
  assert.equal(env.uploads.length, 0);
});

test('checkpoints ordered stable IDs, sends only new messages and earlier revisions, and resumes across restarts', async t => {
  const env = await setup(t);
  env.archive.message('a');
  env.archive.message('b', { type: 'unsupported', raw: 673 });
  await env.create().tick();
  assert.deepEqual(env.checkpoint().chats[contact].cursor, { sent_at: fixtureAt, stable_message_id: 'b' });
  env.archive.message('c');
  assert.equal((await env.create().tick()).uploaded, 1);
  assert.deepEqual(env.uploads.at(-1).messages.map(row => row.id), [digest([fixtureSource, 'c'])]);
  assert.equal((await env.create().tick()).uploaded, 0);
  env.archive.write(db => db.prepare("UPDATE messages SET body_text = ? WHERE stable_message_id = 'a'").run('历史正文修订'));
  assert.equal((await env.create().tick()).uploaded, 1);
  assert.deepEqual(env.uploads.at(-1).messages.map(row => [row.id, row.text]), [[digest([fixtureSource, 'a']), '历史正文修订']]);
  assert.equal(env.local.summary(lead).count, 3);
  assert.equal(env.local.summary(lead, true).revisions.length, 1);
});

test('replays seven days on missing cursor or rebuilt archive and keeps stable messages unique', async t => {
  const env = await setup(t);
  env.archive.message('a');
  env.archive.message('b');
  env.archive.message('old', { at: '2026-11-16T01:00:00Z' });
  await env.create().tick();
  env.archive.write(db => db.exec("DELETE FROM messages WHERE stable_message_id='b'"));
  assert.equal((await env.create().tick()).uploaded, 1);
  assert.deepEqual(env.uploads.at(-1).messages.map(row => row.id), [digest([fixtureSource, 'a'])]);
  env.intercept(() => {
    unlinkSync(env.archive.file);
    env.archive.initialize();
    env.archive.message('a');
    env.archive.message('c', { type: 'link', payload: '{"description":"新链接"}' });
    env.archive.message('old', { at: '2026-11-16T01:00:00Z' });
  });
  assert.equal((await env.create().tick()).uploaded, 2);
  assert.deepEqual(env.uploads.at(-1).messages.map(row => row.id), ['a', 'c'].map(id => digest([fixtureSource, id])));
  assert.equal(env.local.summary(lead).count, 3);
  assert.equal(env.local.summary(lead, true).messages.find(row => row.kind === 'link').text, '[链接] 新链接');
});

test('retries a lost receipt with the same batch and leaves source checkpoint behind until upload is confirmed', async t => {
  const env = await setup(t);
  env.archive.message('a');
  env.loseReply();
  assert.equal((await env.create().tick()).outcome, 'failed');
  assert.equal(env.local.summary(lead).count, 1);
  assert.equal(env.checkpoint().chats[contact].cursor, undefined);
  assert.equal((await env.create().tick()).outcome, 'success');
  assert.equal(env.uploads[0].batch, env.uploads[1].batch);
  assert.equal(env.local.summary(lead).count, 1);
  assert.equal(env.checkpoint().chats[contact].cursor.stable_message_id, 'a');
});

test('denied external and confirmed-external conversations send no body before or after ignore', async t => {
  const env = await setup(t);
  env.archive.write(db => db.exec(`UPDATE participants SET participant_kind = 'external', metadata_json = '{}'
    WHERE display_name = '测试客户'`));
  env.archive.message('private-external', { body: '隐私正文外部标记' });
  env.archive.message('private-reviewed', { conversation: 'unknown', from: '12345678901234567', body: '隐私正文已确认标记' });
  assert.equal((await env.create().tick()).pendingClaim, 2);
  const list = await env.local.claims(teamRequest('customer-claims'), actor, env.leads);
  for (const claim of (await list.json()).claims) {
    assert.equal(claim.messageCount, 0);
    const response = await env.local.claims(teamRequest('customer-claims', { action: 'ignore', id: claim.id }), actor, env.leads);
    assert.equal(response.status, 200);
  }
  env.archive.write(db => db.exec(`UPDATE participants SET metadata_json = '{"mobile":"13800138001"}' WHERE display_name = '测试客户'`));
  assert.equal((await env.create().tick()).pendingClaim, 0);
  assert.equal(env.uploads.length, 0);
  assert.equal(env.probes.length, 4);
  assert.ok(!JSON.stringify(env.probes).includes('隐私正文'));
});

test('consumes a late completed batch after timeout without starting a second native collection', async t => {
  const env = await setup(t);
  env.archive.message('late-message');
  env.intercept(() => { throw Object.assign(new Error('fixture timed out'), { code: 'COLLECTION_TIMEOUT' }); });
  assert.equal((await env.create().tick()).reason, 'collector-busy');
  assert.equal(env.checkpoint().batch, undefined);
  env.archive.collected('late-batch', fixtureAt);
  assert.equal((await env.create().tick()).uploaded, 1);
  assert.equal(env.collectCount(), 1);
  assert.equal(env.checkpoint().batch.id, 'late-batch');
  assert.equal(env.local.summary(lead).count, 1);
});

test('truncates by wire character and byte budgets and isolates malformed rows until repaired', async t => {
  const env = await setup(t);
  env.archive.message('ascii', { body: 'a'.repeat(9001) });
  env.archive.message('cjk', { body: '编'.repeat(7400) });
  env.archive.message('json-escape', { body: 'x' + '\u0000'.repeat(8000) });
  env.archive.message('bad', { at: 'invalid-date', body: '坏消息' });
  env.archive.message('untouched', { body: '正常消息' });
  const first = await env.create().tick();
  assert.equal(first.uploaded, 4);
  assert.equal(first.pendingRepair, 1);
  assert.equal(first.evidenceCutoffAt, undefined);
  assert.ok(env.uploads.every(batch => Buffer.byteLength(JSON.stringify(batch)) <= maxBatchBytes));
  const rows = env.uploads.flatMap(batch => batch.messages);
  const [ascii, cjk] = ['ascii', 'cjk'].map(id => rows.find(row => row.id === digest([fixtureSource, id])).text);
  assert.equal(ascii.length, maxMessageCharacters);
  assert.ok(Buffer.byteLength(cjk) <= maxMessageBytes && cjk.length < maxMessageCharacters);
  assert.ok([ascii, cjk].every(body => body.endsWith('[已截断]')));
  env.archive.write(db => db.prepare("UPDATE messages SET sent_at = ? WHERE stable_message_id = 'bad'").run(fixtureAt));
  const repaired = await env.create().tick();
  assert.equal(repaired.uploaded, 1);
  assert.equal(repaired.pendingRepair, 0);
  assert.equal(repaired.evidenceCutoffAt, Date.parse(fixtureAt));
  assert.equal(env.local.summary(lead).count, 5);
});

test('replays original stored batch bytes after a receipt is lost and the archive message changes', async t => {
  const env = await setup(t);
  env.archive.message('changed', { body: 'original' });
  env.loseReply();
  assert.equal((await env.create().tick()).outcome, 'failed');
  env.archive.write(db => db.exec("UPDATE messages SET body_text = 'edited' WHERE stable_message_id = 'changed'"));
  assert.equal((await env.create().tick()).outcome, 'failed');
  assert.deepEqual(env.uploads[1], env.uploads[0]);
  assert.equal((await env.create().tick()).outcome, 'success');
  assert.notEqual(env.uploads[2].batch, env.uploads[0].batch);
  assert.equal(env.local.summary(lead, true).messages[0].text, 'edited');
  assert.equal(env.local.summary(lead).count, 1);
});

test('persists termination only for ownership changes and continues with other conversations', async t => {
  const env = await setup(t);
  const second = { ...lead, id: weComCustomerId(corpId, '12345678901234567'), name: '陌生会话',
    wecom: { corpId, externalId: '12345678901234567' } };
  env.roster([lead, second]);
  env.archive.message('old-owner');
  env.archive.message('second', { conversation: 'unknown', from: '12345678901234567' });
  await env.create().tick();
  const watermark = env.checkpoint().chats[contact].watermark;
  env.archive.message('next-first');
  env.archive.message('next-second', { conversation: 'unknown', from: '12345678901234567' });
  env.interceptUpload(body => {
    if (body?.conversation === contact && body.action === 'batch') {
      throw Object.assign(new Error('fixture changed batch'), { status: 409, code: 'BATCH_CHANGED' });
    }
  });
  const conflict = await env.create().tick();
  assert.equal(conflict.uploaded, 1);
  assert.equal(env.checkpoint().chats[contact].status, 'recalibrating');
  env.interceptUpload(undefined);
  env.roster([{ ...lead, owner: { id: 'other-owner' } }, second]);
  env.archive.message('third-second', { conversation: 'unknown', from: '12345678901234567' });
  const result = await env.create().tick();
  assert.equal(result.uploaded, 1);
  assert.equal(env.checkpoint().chats[contact].status, 'terminated');
  assert.deepEqual(env.checkpoint().chats[contact].watermark, watermark);
  assert.equal(env.local.summary(second).count, 3);
});

test('shares the manual lock in both directions and reports automatic collection to the disabled manual button', async t => {
  const env = await setup(t);
  const manual = Promise.withResolvers();
  const pending = env.lock.run('manual', () => manual.promise);
  assert.equal((await env.create().tick()).reason, 'manual-busy');
  assert.equal(env.collectCount(), 0);
  manual.resolve();
  await pending;
  const entered = Promise.withResolvers();
  const automatic = Promise.withResolvers();
  env.intercept(() => { entered.resolve(); return automatic.promise; });
  const current = env.create().tick();
  await entered.promise;
  assert.equal(env.lock.active, 'automatic');
  await assert.rejects(env.lock.run('manual', () => assert.fail('manual ran')), { status: 409, message: '自动采集中' });
  automatic.resolve();
  await current;
  assert.equal(env.lock.active, undefined);
  assert.match(readFileSync(new URL('../sales-inbox/client.js', import.meta.url), 'utf8'), /automatic \? '自动采集中'/);
});

test('does not disturb a timed-out manual collection awaiting verification', async t => {
  const env = await setup(t);
  const path = join(env.archive.archiveHome, 'onboarding-state.json');
  const onboarding = JSON.parse(readFileSync(path, 'utf8'));
  const user = onboarding.users[actor.owner];
  user.collectorPending = { accountId: fixtureSource };
  writeFileSync(path, JSON.stringify(onboarding));
  assert.equal((await env.create().tick()).reason, 'manual-busy');
  assert.equal(env.collectCount(), 0);
  user.collectorPending.cancelled = true;
  writeFileSync(path, JSON.stringify(onboarding));
  assert.equal((await env.create().tick()).outcome, 'success');
  assert.equal(env.collectCount(), 1);
});

test('stores authenticated per-employee status and exposes scoped freshness only to the manager', async t => {
  const env = await setup(t);
  const accounts = { teamSession(cookie) {
    if (cookie === 'visitor') return null;
    return { role: cookie === 'boss' ? 'owner' : 'sales', person: { id: actor.employee, name: actor.name },
      identity: { tenantKey: actor.tenant } };
  }, salesPerson: () => ({ id: actor.owner, name: actor.name }) };
  const readStatus = () => ({ collectionEmployees: env.statuses.list(actor.tenant) });
  const team = createSalesTeam({ accounts, leadsFor: () => [], collectionStatus: env.statuses, notificationStatus: readStatus });
  const report = { outcome: 'skipped', reason: 'wecom-login', workHours: '08:30-21:30', uploaded: 0, pendingClaim: 0,
    employee: 'forged-staff', tenant: 'forged-tenant', lastSuccessAt: 42 };
  assert.equal((await team(teamRequest('collection-status', report, 'visitor'))).status, 401);
  assert.equal((await team(teamRequest('collection-status', report, 'boss'))).status, 403);
  assert.equal((await team(teamRequest('collection-status', { ...report, uploaded: -1 }))).status, 400);
  assert.equal((await team(teamRequest('collection-status', report))).status, 200);
  env.clock(time('10:10'));
  assert.equal((await team(teamRequest('collection-status', { ...report, outcome: 'success', reason: '', uploaded: 3, pendingClaim: 1 }))).status, 200);
  assert.equal((await team(teamRequest('notification-status'))).status, 403);
  const result = await team(teamRequest('notification-status', undefined, 'boss'));
  const [person] = (await result.json()).collectionEmployees;
  assert.deepEqual([person.employeeId, person.lastSuccessAt, person.lastFailure, person.uploaded, person.pendingClaim],
    [actor.employee, time('10:10'), 'wecom-login', 3, 1]);
  assert.deepEqual(env.statuses.list('forged-tenant'), []);
});

test('keeps verified staff on the freshness roster after logout and excludes other tenants and the boss', async t => {
  const { folder } = syntheticArchive(t);
  const accounts = createSalesAccounts({ file: join(folder, 'accounts.json') });
  const appId = 'fixture-app';
  const create = async (openId, tenantKey) => {
    const result = accounts.loginCompanyFeishu({ appId, openId, tenantKey, name: openId }, { tenantKey }, false);
    const { person } = await result.json();
    const session = accounts.teamSession(result.headers.get('set-cookie'), appId, tenantKey);
    accounts.linkWeCom(session, { corpId, userId: openId, name: openId });
    return { person, session };
  };
  const { person: sales, session } = await create('sales', actor.tenant);
  const { person: boss } = await create('boss', actor.tenant);
  await create('other-tenant', 'other');
  assert.equal(accounts.setTeamOwner(boss.id, appId, actor.tenant), true);
  accounts.logout(session, false);
  const staff = accounts.collectionMembers(actor.tenant, corpId);
  assert.deepEqual(staff.filter(row => row.role !== 'owner').map(row => row.employeeId), [sales.id]);
  assert.deepEqual(staff.filter(row => row.role === 'owner').map(row => row.employeeId), [boss.id]);
});

test('routes collection status through the gateway with existing origin and method restrictions', async t => {
  const origin = new URL('https://office.fixture.test');
  const forwarded = [];
  const gateway = createSalesGateway({ listener: {}, readConfig: () => ({ origin }), upstream: 'http://upstream.fixture.test',
    fetchImpl(url, options) {
      forwarded.push([new URL(url).pathname, options.method]);
      return Response.json({ ok: true });
    } });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  const call = (method, from = origin.origin) => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port: gateway.address().port, path: '/sales/team-api/collection-status',
      method, headers: { host: origin.host, origin: from, 'content-type': 'application/json' } }, res => {
      res.resume();
      res.once('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(method === 'POST' ? '{}' : undefined);
  });
  assert.equal(await call('POST'), 200);
  assert.equal(await call('POST', 'https://wrong.fixture.test'), 403);
  assert.equal(await call('GET'), 404);
  assert.deepEqual(forwarded, [['/sales/team-api/collection-status', 'POST']]);
});

test('sends collection-stale once per person per business day and only after two working hours', async t => {
  const env = await setup(t);
  let now = time('10:30');
  const sent = [];
  const members = [{ employeeId: actor.employee, ownerId: actor.owner, memberId: 'sales-a' },
    { employeeId: 'employee-b', ownerId: 'sales-b', memberId: 'sales-b', workHours: '09:30-21:30' }];
  const create = () => createNotifications({
    folder: env.archive.folder, now: () => now,
    readConfig: () => ({ corpId, secret: 'fixture', collector: { mode: 'realtime' }, notify: { enabled: true, channel: 'wecom', agentId: 10001 } }),
    loadLeads: () => [], peopleFor: () => [], collectionEmployees: () => {
      env.clock(now);
      return env.statuses.list(actor.tenant, members);
    },
    fetchImpl(url, init) {
      if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fake' });
      assert.equal(url.pathname, '/cgi-bin/message/send');
      sent.push(JSON.parse(init.body).touser);
      return Response.json({ errcode: 0 });
    },
  });
  await create().tick();
  assert.deepEqual(sent, []);
  now = time('10:31');
  await create().tick();
  assert.deepEqual(sent, ['sales-a']);
  members[0].memberId = 'renamed-a';
  now = time('11:31');
  await create().tick();
  await create().tick();
  assert.deepEqual(sent, ['sales-a', 'sales-b']);
  now = time('22:01');
  await create().tick();
  assert.equal(sent.length, 2);
  now += 86400000 - (22 * 60 + 1 - (11 * 60 + 31)) * 60000;
  await create().tick();
  assert.deepEqual(sent, ['sales-a', 'sales-b', 'renamed-a', 'sales-b']);
  assert.ok(create().status().recent.every(row => row.type === 'collection-stale'));
});
