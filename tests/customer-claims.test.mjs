import assert from 'node:assert/strict';
import { test } from 'node:test';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { createSalesTeam } from '../sales-inbox/sales-accounts.mjs';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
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
  const all = owner => [first, second, ...local.importedLeads()].filter(lead => owner === 'manager' || lead.owner.id === owner);
  const accounts = {
    teamSession(cookie) {
      const [tenant, name] = (cookie || '').split(':');
      return people[name] && { person: people[name], role: name === 'boss' ? 'owner' : 'sales', identity: { tenantKey: tenant } };
    },
    salesPerson: session => session.person,
  };
  const team = createSalesTeam({ accounts, localWeCom: local, leadsFor: all, ownedLeadsFor: all });
  const call = (endpoint, owner = 'a', body, tenant = 'fixture') => team(new Request('https://office.example.test/sales/team-api/' + endpoint, {
    method: body ? 'POST' : 'GET', headers: { cookie: tenant + ':' + owner, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }));
  const source = 'a'.repeat(64);
  const onboard = (body, owner) => call('local-wecom-onboarding', owner, body);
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
  return { local, first, second, all, call, onboard, confirm, batch, list, act, inspect };
}

test('external ID binds to the owner’s canonical customer and a verified thread keeps that binding', async t => {
  const env = fixture(t);
  await env.confirm();
  const firstBatch = env.batch('c', { externalId: 'wx-one' });
  const first = await env.onboard(firstBatch);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).customerId, env.first.id);
  assert.equal(env.local.summary(env.first).count, 1);
  const subsequent = await env.onboard({ ...firstBatch, externalId: 'wx-two', batch: 'd'.repeat(64) });
  assert.equal((await subsequent.json()).customerId, env.first.id);
  assert.deepEqual(await env.list('boss'), []);
  assert.equal(env.local.importedLeads().length, 0);
});

test('unmatched batches stage messages and receipts under a claim without creating local-wecom IDs', async t => {
  const env = fixture(t);
  await env.confirm();
  const input = env.batch('c', { externalId: 'wx-two' });
  const receipt = await (await env.onboard(input)).json();
  assert.equal(receipt.pendingClaim, 1);
  assert.equal(receipt.customerId, undefined);
  assert.equal(receipt.newMessages, 1);
  assert.equal(receipt.newCustomers, 0);
  assert.deepEqual(await (await env.onboard(input)).json(), receipt);
  assert.equal(env.all('manager').length, 2);
  assert.equal(env.inspect("SELECT * FROM employee_chat_leads WHERE id GLOB 'local-wecom-*'").length, 0);
  const [claim] = await env.list('a');
  assert.equal(claim.id, receipt.claimId);
  assert.equal(claim.name, '同名客户');
  assert.equal(claim.ownerName, people.a.name);
  assert.equal(claim.source, '来源名称');
  assert.equal(claim.lastAt, new Date(date).toISOString());
  assert.equal(claim.messageCount, 1);
  assert.deepEqual(await env.list('b'), []);
  assert.deepEqual(await env.list('boss', 'another-tenant'), []);
  assert.deepEqual((await env.list('boss')).map(row => row.id), [claim.id]);
  assert.equal((await env.call('customer-claims', 'unknown')).status, 401);
});

test('attach checks owner, supports audited manager override, and moves messages, thread, receipt and one dossier job', async t => {
  const env = fixture(t);
  await env.confirm();
  const input = env.batch('c');
  const { claimId } = await (await env.onboard(input)).json();
  assert.equal((await env.act(claimId, 'attach', { customerId: env.second.id }, 'b')).status, 404);
  assert.equal((await env.act(claimId, 'attach', { customerId: env.second.id })).status, 403);
  assert.equal((await env.act(claimId, 'attach', { customerId: env.second.id }, 'boss')).status, 200);
  assert.equal((await env.act(claimId, 'attach', { customerId: env.second.id }, 'boss')).status, 200);
  assert.deepEqual(await env.list('boss'), []);
  assert.equal(env.local.summary(env.second).count, 1);
  assert.equal(env.inspect('SELECT lead FROM employee_chat_threads')[0].lead, env.second.id);
  assert.equal((await (await env.onboard(input)).json()).customerId, env.second.id);
  assert.equal(env.inspect('SELECT generation FROM customer_dossier_jobs')[0].generation, 1);
  const [[id, event]] = env.local.claimEvents();
  assert.equal(id, env.second.id);
  assert.equal(event.crossOwner, true);
  assert.deepEqual(event.fromOwner, people.a);
  const appended = await env.onboard({ ...input, batch: 'd'.repeat(64), messages: env.batch('d').messages });
  assert.equal(appended.status, 200);
  assert.equal(env.local.summary(env.second).count, 2);
  const sameOwner = await (await env.onboard(env.batch('e'))).json();
  assert.equal((await env.act(sameOwner.claimId, 'attach', { customerId: env.first.id })).status, 200);
  assert.equal(env.local.summary(env.first).count, 1);
});

test('create requires a reason and generates a canonical independent customer; ignore stays ignored', async t => {
  const env = fixture(t);
  await env.confirm();
  const { claimId } = await (await env.onboard(env.batch('c'))).json();
  assert.equal((await env.act(claimId, 'create', {})).status, 400);
  const creation = await env.act(claimId, 'create', { reason: '客户未出现在接口列表，已核对' });
  assert.equal(creation.status, 200);
  const { customerId } = await creation.json();
  const [lead] = env.local.importedLeads();
  assert.equal(customerId, weComCustomerId(corpId, lead.wecom.externalId));
  assert.equal(lead.id, customerId);
  assert.equal(lead.enteredAt, null);
  assert.equal(env.local.summary(lead).count, 1);
  assert.match(env.local.claimEvents()[0][1].reason, /客户未出现在接口列表/);
  const other = env.batch('d', { externalId: 'wx-two' });
  const { claimId: otherId } = await (await env.onboard(other)).json();
  assert.equal((await env.act(otherId, 'create', { reason: '需要建卡' })).status, 409);
  assert.equal((await env.act(otherId, 'ignore', {})).status, 200);
  assert.deepEqual(await env.list('a'), []);
  const resync = await env.onboard({ ...other, batch: 'e'.repeat(64) });
  assert.equal((await resync.json()).ignored, true);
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
});

