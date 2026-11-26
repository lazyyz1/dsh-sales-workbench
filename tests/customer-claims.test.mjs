import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { createSalesTeam } from '../sales-inbox/sales-accounts.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { isEmployeeTeamRoute } from '../sales-inbox/setup/employee-harness/bridge.mjs';
import { createDesktopOnboarding } from '../sales-inbox/setup/employee-harness/local-onboarding.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const corpId = 'wwFixture';
const date = '2026-11-24T12:00:00Z';
const people = {
  a: { id: 'a', name: '甲销售' }, b: { id: 'b', name: '乙销售' }, boss: { id: 'boss', name: '老板' },
};
const record = (owner, externalId) => ({ id: weComCustomerId(corpId, externalId), owner, name: '同名客户',
  wecom: { corpId, externalId }, events: [] });
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-claims-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const local = createLocalWeComChats(folder, { corpId: () => corpId });
  const first = record(people.a, 'wx-one');
  const second = record(people.b, 'wx-two');
  const extra = [];
  const all = owner => [first, second, ...extra, ...local.importedLeads()].filter(lead => owner === 'manager' || lead.owner.id === owner);
  const accounts = {
    teamSession(cookie) {
      const [tenant, name] = (cookie || '').split(':');
      return people[name] && { person: people[name], role: name === 'boss' ? 'owner' : 'sales', identity: { tenantKey: tenant } };
    },
    salesPerson: session => session.person,
  };
  const team = createSalesTeam({ accounts, localWeCom: local, leadsFor: all, ownedLeadsFor: all,
    notificationStatus: () => ({ notifications: { enabled: false, recent: [] }, noContactPermission: [{ memberId: 'b', code: 84061 }] }) });
  const call = (endpoint, owner = 'a', body, tenant = 'fixture') => team(new Request('https://office.example.test/sales/team-api/' + endpoint, {
    method: body ? 'POST' : 'GET', headers: { cookie: tenant + ':' + owner, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }));
  const source = 'a'.repeat(64);
  const onboard = (body, owner) => call('local-wecom-onboarding', owner, body && { collectorProtocolVersion: 2, ...body });
  const identify = ({ messages, batch, kind, ...clues }, owner) => onboard({ ...clues, action: 'identify' }, owner);
  const upload = async (input, owner) => {
    const response = await identify(input, owner);
    const grant = await response.clone().json();
    return grant.admission ? onboard({ ...input, admission: grant.admission }, owner) : response;
  };
  const confirm = owner => onboard({ action: 'confirm', source: owner === 'b' ? 'b'.repeat(64) : source, label: '来源名称' }, owner);
  const batch = (key, options = {}) => ({
    action: 'batch', source, name: '同名客户', conversation: key.repeat(64), batch: key.repeat(64), kind: 'external',
    messages: [{ id: key.repeat(64), at: date, text: '待核对的业务来意', direction: 'incoming' }], ...options,
  });
  const list = async (owner, tenant) => (await (await call('customer-claims', owner, undefined, tenant)).json()).claims;
  const act = (id, action, fields, owner) => call('customer-claims', owner, { id, action, ...fields });
  const inspect = query => {
    const db = new DatabaseSync(join(folder, 'employee-wecom-chats.sqlite'), { readOnly: true });
    try { return db.prepare(query).all(); } finally { db.close(); }
  };
    const seedHistoricalBody = (claimId, input) => {
    const db = new DatabaseSync(join(folder, 'employee-wecom-chats.sqlite'));
    try {
      for (const msg of input.messages) db.prepare('INSERT INTO local_chat_messages (owner, lead, id, sent_at, direction, body) VALUES (?, ?, ?, ?, ?, ?)')
        .run('a', claimId, msg.id, new Date(msg.at).toISOString(), msg.direction, msg.text);
      db.prepare('INSERT INTO employee_chat_batches (tenant, source, batch, payload, receipt) VALUES (?, ?, ?, ?, ?)')
        .run('fixture', input.source, input.batch, 'legacy-digest', JSON.stringify({ claimId, pendingClaim: 1 }));
    } finally { db.close(); }
  };
  return { folder, local, first, second, extra, all, call, onboard, identify, upload, confirm, batch, list, act, inspect, seedHistoricalBody };
}

test('external ID binds to the owner’s canonical customer and a verified thread keeps that binding', async t => {
  const env = fixture(t);
  await env.confirm();
  const firstBatch = env.batch('c', { externalId: 'wx-one' });
  const first = await env.upload(firstBatch);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).customerId, env.first.id);
  assert.equal(env.local.summary(env.first).count, 1);
  const subsequent = await env.upload({ ...firstBatch, externalId: 'wx-two', batch: 'd'.repeat(64) });
  assert.equal((await subsequent.json()).customerId, env.first.id);
  assert.deepEqual(await env.list('boss'), []);
  assert.equal(env.local.importedLeads().length, 0);
});

test('unmatched preflights stage only clues under a claim without creating local-wecom IDs', async t => {
  const env = fixture(t);
  await env.confirm();
  const input = env.batch('c', { externalId: 'wx-two' });
  const receipt = await (await env.identify(input)).json();
  assert.equal(receipt.pendingClaim, 1);
  assert.equal(receipt.customerId, undefined);
  assert.equal(receipt.newMessages, undefined);
  assert.equal(receipt.newCustomers, undefined);
  assert.deepEqual(await (await env.identify(input)).json(), receipt);
  assert.equal(env.all('manager').length, 2);
  assert.equal(env.inspect("SELECT * FROM employee_chat_leads WHERE id GLOB 'local-wecom-*'").length, 0);
  const [claim] = await env.list('a');
  assert.equal(claim.id, receipt.claimId);
  assert.equal(claim.name, '同名客户');
  assert.equal(claim.ownerName, people.a.name);
  assert.equal(claim.source, '来源名称');
  assert.equal(claim.lastAt, null);
  assert.equal(claim.messageCount, 0);
  assert.deepEqual(await env.list('b'), []);
  assert.deepEqual(await env.list('boss', 'another-tenant'), []);
  assert.deepEqual((await env.list('boss')).map(row => row.id), [claim.id]);
  assert.equal((await env.call('customer-claims', 'unknown')).status, 401);
});

test('pre-migration thread still accepts messages without exposing the old customer ID', async t => {
  const env = fixture(t);
  await env.confirm();
  const input = env.batch('e');
  const oldId = 'local-wecom-fixture';
  const db = new DatabaseSync(join(env.folder, 'employee-wecom-chats.sqlite'));
  try {
    db.prepare('INSERT INTO employee_chat_leads VALUES (?, ?, ?)').run(oldId, 'a',
      JSON.stringify({ id: oldId, owner: people.a, name: input.name, localWeComImported: true }));
    db.prepare('INSERT INTO employee_chat_threads VALUES (?, ?, ?, ?, ?, ?)').run('fixture',
      input.source, input.conversation, 'a', oldId, input.name);
    db.prepare('INSERT INTO customer_dossier_jobs VALUES (?, ?, ?, ?, ?)').run(oldId, 1, 0, 0, '');
  } finally { db.close(); }
  const response = await env.upload(input);
  const receipt = await response.json();
  assert.equal(receipt.customerId, undefined);
  assert.equal(receipt.legacyBinding, true);
  assert.equal(env.inspect('SELECT lead FROM local_chat_messages')[0].lead, oldId);
  assert.deepEqual(env.local.dossierJobs({ canonicalOnly: true }), []);
});

test('attach checks owner, supports audited manager override, and moves messages, thread, receipt and one dossier job', async t => {
  const env = fixture(t);
  await env.confirm();
  const input = env.batch('c');
  const { claimId } = await (await env.identify(input)).json();
  env.seedHistoricalBody(claimId, input);
  assert.equal((await env.act(claimId, 'attach', { customerId: env.second.id }, 'b')).status, 404);
  assert.equal((await env.act(claimId, 'attach', { customerId: env.second.id })).status, 403);
  assert.equal((await env.act(claimId, 'attach', { customerId: env.second.id }, 'boss')).status, 200);
  assert.equal((await env.act(claimId, 'attach', { customerId: env.second.id }, 'boss')).status, 200);
  assert.deepEqual(await env.list('boss'), []);
  assert.equal(env.local.summary(env.second).count, 1);
  assert.equal(env.inspect('SELECT lead FROM employee_chat_threads')[0].lead, env.second.id);
  assert.equal((await (await env.identify(input)).json()).code, 'OWNERSHIP_CHANGED');
  assert.equal(JSON.parse(env.inspect('SELECT receipt FROM employee_chat_batches')[0].receipt).customerId, env.second.id);
  assert.equal(env.inspect('SELECT generation FROM customer_dossier_jobs')[0].generation, 1);
  const [[id, event]] = env.local.claimEvents();
  assert.equal(id, env.second.id);
  assert.equal(event.crossOwner, true);
  assert.deepEqual(event.fromOwner, people.a);
  assert.equal(env.local.summary(env.second).count, 1);
  const next = env.batch('e');
  const sameOwner = await (await env.identify(next)).json();
  assert.equal((await env.act(sameOwner.claimId, 'attach', { customerId: env.first.id })).status, 200);
  assert.equal((await env.upload(next)).status, 200);
  assert.equal(env.local.summary(env.first).count, 1);
});

test('create requires a reason and generates a canonical independent customer; ignore stays ignored', async t => {
  const env = fixture(t);
  await env.confirm();
  const { claimId } = await (await env.identify(env.batch('c'))).json();
  assert.equal((await env.act(claimId, 'create', {})).status, 400);
  const creation = await env.act(claimId, 'create', { reason: '客户未出现在接口列表，已核对' });
  assert.equal(creation.status, 200);
  const { customerId } = await creation.json();
  const [lead] = env.local.importedLeads();
  assert.equal(customerId, weComCustomerId(corpId, lead.wecom.externalId));
  assert.equal(lead.id, customerId);
  assert.equal(lead.enteredAt, null);
  assert.equal(env.local.summary(lead).count, 0);
  assert.equal((await (await env.upload(env.batch('c'))).json()).newMessages, 1);
  assert.equal(env.local.summary(lead).count, 1);
  assert.match(env.local.claimEvents()[0][1].reason, /客户未出现在接口列表/);
  const other = env.batch('d', { externalId: 'wx-two' });
  const { claimId: otherId } = await (await env.identify(other)).json();
  assert.equal((await env.act(otherId, 'create', { reason: '需要建卡' })).status, 409);
  env.seedHistoricalBody(otherId, other);
  assert.equal((await env.act(otherId, 'ignore', {})).status, 200);
  assert.deepEqual(await env.list('a'), []);
  const resync = await env.identify(other);
  assert.deepEqual(await resync.json(), { eligible: false, code: 'CONVERSATION_IGNORED' });
  assert.equal(env.inspect("SELECT * FROM local_chat_messages WHERE lead LIKE 'claim-%'").length, 0);
  assert.equal(env.inspect("SELECT * FROM employee_chat_batches WHERE json_extract(receipt, '$.claimId') IS NOT NULL").length, 0);
  assert.equal(env.local.importedLeads().length, 1);
});

test('team gateway admits GET and POST for customer claims with its existing origin checks', async t => {
  const allowed = [];
  const origin = new URL('https://office.example.test');
  const gateway = createSalesGateway({ readConfig: () => ({ origin }), listener: {}, upstream: 'http://upstream.example.test',
    fetchImpl(url, options) {
      allowed.push([new URL(url).pathname, options.method]);
      return Response.json({ ok: true });
    } });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => { gateway.closeAllConnections(); gateway.close(); });
  const call = (method, from = origin.origin, endpoint = 'customer-claims') => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port: gateway.address().port, path: '/sales/team-api/' + endpoint,
      method, headers: { host: origin.host, origin: from, 'content-type': 'application/json' } }, res => {
      res.resume();
      res.once('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end(method === 'POST' ? '{}' : undefined);
  });
  assert.equal(await call('GET'), 200);
  assert.equal(await call('POST'), 200);
  assert.equal(await call('POST', 'https://different.example.test'), 403);
  assert.equal(await call('DELETE'), 404);
  assert.equal(await call('GET', origin.origin, 'customer-unknown'), 404);
  assert.deepEqual(allowed, [['/sales/team-api/customer-claims', 'GET'], ['/sales/team-api/customer-claims', 'POST']]);
  assert.equal(isEmployeeTeamRoute('customer-claims', 'GET'), true);
  assert.equal(isEmployeeTeamRoute('customer-claims', 'POST'), true);
  assert.equal(isEmployeeTeamRoute('customer-claims', 'DELETE'), false);
});

test('notifications and denied member status in team setup are read-only and manager-only', async t => {
  const env = fixture(t);
  assert.equal((await env.call('notification-status')).status, 403);
  assert.equal((await env.call('notification-status', 'boss', {})).status, 404);
  const result = await env.call('notification-status', 'boss');
  assert.deepEqual(await result.json(), { notifications: { enabled: false, recent: [] }, noContactPermission: [{ memberId: 'b', code: 84061 }] });
  assert.equal(isEmployeeTeamRoute('notification-status', 'GET'), true);
  assert.equal(isEmployeeTeamRoute('notification-status', 'POST'), false);
});

test('employee import replays a lost batch and counts each pending conversation once', async t => {
  const env = fixture(t);
  const archiveHome = join(env.folder, 'archive');
  mkdirSync(join(archiveHome, 'serverData'), { recursive: true });
  const file = join(archiveHome, 'serverData', 'archive.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE collection_batches (batch_id, source_instance_id, collected_at, status);
    CREATE TABLE conversations (conversation_id, display_name, conversation_type);
    CREATE TABLE participants (participant_id, display_name, participant_kind, metadata_json);
    CREATE TABLE messages (stable_message_id, source_instance_id, conversation_id, sender_id, sent_at, direction, message_type, body_text);
    INSERT INTO conversations VALUES ('one', '客户', 'direct');
    INSERT INTO participants VALUES ('me', '销售', 'employee', '{"organization":"测试公司"}'),
      ('peer', '客户', 'external_contact', NULL);`);
  const write = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  write.run('outgoing', 'archive-fixture', 'one', 'me', date, 'outgoing', 'text', '你好');
  for (let index = 0; index < 100; index++) write.run('msg-' + index, 'archive-fixture', 'one', 'peer', date, 'incoming', 'text', '客户消息');
  db.close();
  const create = () => createDesktopOnboarding({
    archiveHome, checkClient() {}, discoverAccounts: () => [{ id: 'archive-fixture', directory: archiveHome, organization: '测试公司' }],
    collect() {
      const writer = new DatabaseSync(file);
      try { writer.prepare('INSERT INTO collection_batches VALUES (?, ?, ?, ?)').run('one', 'archive-fixture', date, 'completed'); }
      finally { writer.close(); }
    },
  });
  let bridge = create();
  let lost = false;
  const click = (command, params) => bridge({ account: { person: people.a, leads: env.all('a') }, command, params,
    async callTeam(body) {
      const result = await env.onboard(body);
      const data = await result.json();
      if (!result.ok) throw Object.assign(new Error(data.error), { status: result.status });
      if (body?.action === 'batch' && !lost) { lost = true; throw new Error('fixture lost reply'); }
      return data;
    },
  });
  const preview = await click('read-account', { accountId: 'archive-fixture' });
  const pending = await click('confirm', { source: preview.sources[0].key });
  assert.equal(pending.receipt.pendingClaim, 1);
  const [claim] = await env.list('a');
  assert.equal(claim.messageCount, 0);
  assert.equal((await env.act(claim.id, 'attach', { customerId: env.first.id })).status, 200);
  const interrupted = await click('resume');
  assert.equal(interrupted.resumable, true);
  assert.equal(env.local.summary(env.first).count, 100);
  bridge = create();
  const finished = await click('resume');
  assert.equal(finished.resumable, false);
  assert.equal(finished.receipt.pendingClaim, 0);
  assert.equal(finished.receipt.newCustomers, 0);
  assert.equal(finished.receipt.newMessages, 101);
  assert.equal(env.local.summary(env.first).count, 101);
  assert.deepEqual(await env.list('a'), []);
});

test('cuts off old and unadmitted direct uploads and isolates invalid messages within an admitted batch', async t => {
  const env = fixture(t);
  await env.confirm();
  const input = env.batch('c', { externalId: 'wx-one' });
  const legacy = await env.onboard({ ...input, collectorProtocolVersion: undefined });
  assert.equal(legacy.status, 426);
  assert.equal((await legacy.json()).code, 'COLLECTOR_UPGRADE_REQUIRED');
  assert.equal((await env.call('local-wecom', 'a', { ...input, leadId: env.first.id })).status, 426);
  assert.equal((await (await env.onboard(input)).json()).code, 'ADMISSION_REQUIRED');
  const { admission } = await (await env.identify(input)).json();
  const [valid] = input.messages;
  const payload = { ...input, admission, messages: [{ ...valid, text: '大'.repeat(6000) }, valid,
    { ...valid, text: 'a'.repeat(7501) }, { ...valid, at: 'invalid' }] };
  const receipt = await (await env.onboard(payload)).json();
  assert.equal(receipt.newMessages, 1);
  assert.deepEqual(receipt.rejectedMessages.map(row => [row.index, row.code]),
    [[0, 'INVALID_MESSAGE'], [2, 'INVALID_MESSAGE'], [3, 'INVALID_MESSAGE']]);
  assert.deepEqual(await (await env.onboard(payload)).json(), receipt);
  assert.equal((await (await env.onboard({ ...payload, messages: [valid] })).json()).code, 'BATCH_CHANGED');
  assert.equal(env.local.summary(env.first).count, 1);
});

test('purges historical ignored bodies and private claim data when opening the active database', async t => {
  const env = fixture(t);
  await env.confirm();
  const input = env.batch('c');
  const { claimId } = await (await env.identify(input)).json();
  env.seedHistoricalBody(claimId, input);
  const db = new DatabaseSync(join(env.folder, 'employee-wecom-chats.sqlite'));
  try {
    db.prepare("UPDATE employee_chat_claims SET status = 'ignored', legacy = ?, clues_only = 0 WHERE id = ?")
      .run(JSON.stringify({ note: '历史隐私' }), claimId);
    db.prepare('INSERT INTO local_chat_revisions VALUES (?, ?, ?, ?)').run('a', claimId, input.messages[0].id, 'legacy-fingerprint');
  } finally { db.close(); }
  createLocalWeComChats(env.folder);
  assert.equal(env.inspect('SELECT count(*) n FROM local_chat_messages')[0].n, 0);
  assert.equal(env.inspect('SELECT count(*) n FROM local_chat_revisions')[0].n, 0);
  assert.equal(env.inspect('SELECT count(*) n FROM employee_chat_batches')[0].n, 0);
  const [ignored] = env.inspect('SELECT id, status, name, legacy FROM employee_chat_claims');
  assert.deepEqual({ ...ignored }, { id: claimId, status: 'ignored', name: '', legacy: null });
  assert.equal((await (await env.identify(input)).json()).code, 'CONVERSATION_IGNORED');
});

test('revalidates historical timestamp-only bindings before granting V2 body upload', async t => {
  const env = fixture(t);
  await env.confirm();
  const input = env.batch('c', { participantId: '12345' });
  const db = new DatabaseSync(join(env.folder, 'employee-wecom-chats.sqlite'));
  try {
    db.prepare('INSERT INTO employee_chat_threads VALUES (?, ?, ?, ?, ?, ?)')
      .run('fixture', input.source, input.conversation, 'a', env.first.id, input.name);
    db.prepare('INSERT INTO employee_chat_participants VALUES (?, ?, ?, ?, ?, ?)')
      .run('fixture', input.source, input.participantId, env.first.id, 'added-time', date);
  } finally { db.close(); }
  const denied = await env.identify(input);
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).code, 'BINDING_CONFLICT');
  assert.equal((await (await env.identify({ ...input, externalId: 'wx-one' })).json()).customerId, env.first.id);
});

test('unbind and rebind revoke prior admission, clear stale evidence, and let the original message replay to the corrected customer', async t => {
  const env = fixture(t);
  const corrected = record(people.a, 'corrected');
  env.extra.push(corrected);
  await env.confirm();
  const input = env.batch('c', { externalId: 'wx-one', participantId: '12345' });
  const grant = await (await env.identify(input)).json();
  const payload = { ...input, admission: grant.admission };
  assert.equal((await env.onboard(payload)).status, 200);
  const change = { source: input.source, conversation: input.conversation, reason: '已核对会话真实身份' };
  assert.equal((await env.call('customer-claims', 'b', { action: 'unbind', ...change })).status, 404);
  assert.equal((await env.call('customer-claims', 'a', { action: 'unbind', ...change })).status, 200);
  assert.equal((await (await env.onboard(payload)).json()).code, 'ADMISSION_REQUIRED');
  assert.equal((await (await env.identify(input)).json()).eligible, false);
  assert.equal(env.local.summary(env.first).count, 0);
  assert.equal(env.local.projectionPending(env.first.id), true);
  assert.equal((await env.call('customer-claims', 'a', { action: 'rebind', ...change, customerId: corrected.id })).status, 200);
  const correctedGrant = await (await env.identify(input)).json();
  assert.notEqual(correctedGrant.admission, grant.admission);
  assert.equal(correctedGrant.customerId, corrected.id);
  assert.equal((await (await env.onboard(payload)).json()).code, 'ADMISSION_CHANGED');
  assert.equal((await (await env.onboard({ ...input, admission: correctedGrant.admission })).json()).newMessages, 1);
  assert.equal(env.local.summary(corrected).count, 1);
  assert.equal(env.local.projectionPending(corrected.id), true);
  assert.deepEqual(env.inspect('SELECT lead FROM employee_chat_participants').map(row => row.lead), [corrected.id]);
});
