import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { matchConversation } from '../sales-inbox/conversation-matcher.mjs';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { applyWeComLifecycle, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { weComOwnerId } from '../sales-inbox/sales-wecom-login.mjs';

const corpId = 'wwFixture';
const owner = weComOwnerId(corpId, 'sales-a');
const other = weComOwnerId(corpId, 'sales-b');
const at = '2026-11-24T09:00:00+08:00';
const lead = (externalId, name, clues = {}, ownerId = owner) => ({
  id: weComCustomerId(corpId, externalId), name, owner: { id: ownerId }, events: [],
  wecom: { corpId, externalId, ...clues },
});
const number = '13800138001';
const a = lead('a', '李甲', { remark: '李 明', remark_mobiles: [number], corpName: '明远公司',
  createtime: Date.parse(at) / 1000 });
const match = (chat, leads, options) => matchConversation(chat, leads, { ownerId: owner, ...options });

test('matches a normalized mobile only when exactly one owner-scoped customer has it', () => {
  const chat = { name: '其他显示名', metadata: { mobile: '＋８６ １３８-００１３８００１' } };
  assert.equal(match(chat, [a]).method, 'mobile');
  for (const mobile of ['8613800138001', '0086 13800138001', '13800138001']) {
    assert.equal(match({ metadata: { mobile } }, [a]).method, 'mobile');
  }
  for (const name of ['李明@明远公司', '李明（明远公司）']) {
    assert.equal(match({ name, metadata: { organization: '明远公司' } }, [a]).method, 'name+org');
  }
  const duplicate = lead('b', '乙', { remark_mobiles: [number] });
  const result = match(chat, [duplicate, a]);
  assert.equal(result.decision, 'suggest');
  assert.equal(result.suggestions.length, 2);
  assert.deepEqual(result.suggestions[0].reasons, ['手机号一致']);
  assert.equal(match(chat, [lead('c', '其他', { remark_mobiles: [number] }, other)]).decision, 'none');
});

test('binds one exact normalized name with the same organization and keeps broad time matches as suggestions', () => {
  assert.equal(match({ name: '李明－明远公司', firstAt: '2026-11-26T09:00:00+08:00' }, [a]).decision, 'suggest');
  assert.equal(match({ name: '李明', firstAt: '2026-11-26T09:00:00.001+08:00' }, [a]).decision, 'suggest');
  assert.equal(match({ name: '本机名称', metadata: { english_name: '李 明', organization: '明远 公司' } }, [a]).method, 'name+org');
  assert.equal(match({ name: '李明', firstAt: '2025-11-01T00:00:00Z', addedAt: at }, [a]).decision, 'suggest');
});

test('suggests unique uncorroborated names and ranks at most three ambiguous matches with Chinese reasons', () => {
  assert.equal(match({ name: '李明' }, [a]).decision, 'suggest');
  const b = lead('b', '李明');
  const result = match({ name: '李明', firstAt: '2026-11-24T12:00:00+08:00' },
    [b, a, lead('c', '李明线上'), lead('d', '李明家人')]);
  assert.equal(result.decision, 'suggest');
  assert.deepEqual(result.suggestions.slice(0, 2).map(row => row.leadId), [a.id, b.id]);
  assert.deepEqual(result.suggestions[0].reasons, ['备注名一致', '添加时间相差 3 小时']);
  assert.equal(result.suggestions.length, 3);
  assert.ok(result.suggestions.every((row, index, all) => index === 0 || row.score <= all[index - 1].score));
});

test('suggests substring similarity even with corroboration and drops bound and foreign-owner candidates', () => {
  const chat = { name: '李明老师', firstAt: at, metadata: { organization: '明远公司' } };
  assert.equal(match(chat, [a]).decision, 'suggest');
  assert.equal(match(chat, [a], { boundLeadIds: new Set([a.id]) }).decision, 'none');
  assert.equal(match(chat, [{ ...a, owner: { id: other } }]).decision, 'none');
});

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-match-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const local = createLocalWeComChats(folder, { corpId: () => corpId });
  const source = 'a'.repeat(64);
  const actor = { tenant: 'tenant', employee: 'staff', owner, name: '销售' };
  let leads = [a];
  const leadsFor = id => leads.filter(lead => id === 'manager' || lead.owner.id === id);
  const request = body => new Request('https://fixture.test', body ? { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const send = (body, who) => local.onboard(request({ collectorProtocolVersion: 2, ...body }), who, leadsFor);
  const onboard = async (body, who = actor) => {
    if (body.action !== 'batch') return send(body, who);
    const { batch: _batch, messages: _messages, kind: _kind, ...clues } = body;
    const result = await send({ ...clues, action: 'identify' }, who);
    const grant = await result.clone().json();
    return grant.admission ? send({ ...body, admission: grant.admission }, who) : result;
  };
  const claims = (body, who = actor) => local.claims(request(body), who, leadsFor);
  const batch = (key, fields = {}) => ({ action: 'batch', source, conversation: key.repeat(64), batch: key.repeat(64),
    name: '李明', kind: 'confirmed-external', participantId: '1234567891234567',
    messages: [{ id: key.repeat(64), at, direction: 'incoming', text: '合成消息' }], ...fields });
  const query = sql => {
    const db = new DatabaseSync(join(folder, 'employee-wecom-chats.sqlite'));
    try { return db.prepare(sql).all(); } finally { db.close(); }
  };
  return { local, actor, onboard, claims, batch, query, confirm: () => onboard({ action: 'confirm', source }),
    setLeads: next => { leads = next; } };
}

test('binds numeric participants, reuses the binding across conversations, and follows current owner after handoff', async t => {
  const env = fixture(t);
  await env.confirm();
  assert.equal((await (await env.onboard(env.batch('b', { metadata: { mobile: number } }))).json()).customerId, a.id);
  assert.equal(env.query('SELECT method FROM employee_chat_participants')[0].method, 'mobile');
  assert.equal((await (await env.onboard(env.batch('c', { name: '客户改名' }))).json()).customerId, a.id);
  const moved = applyWeComLifecycle(a, { corpId, externalId: 'a', kind: 'owner-changed', memberId: 'sales-b',
    ownerName: '销售乙', operationId: 'op-one' }, at, Error);
  env.setLeads([moved, lead('alternative', '李明', { remark_mobiles: [number] })]);
  assert.equal((await env.onboard(env.batch('d', { metadata: { mobile: number } }))).status, 409);
  const newSource = 'f'.repeat(64);
  const successor = { ...env.actor, employee: 'another', owner: other };
  await env.onboard({ action: 'confirm', source: newSource }, successor);
  const { messages, ...incoming } = env.batch('e', { source: newSource, externalId: 'a', name: '改名' });
  const grant = await (await env.onboard({ ...incoming, action: 'identify' }, successor)).json();
  assert.equal(grant.startAt, Date.parse(at));
  const after = await env.onboard({ ...incoming, messages: [
    { ...messages[0], id: 'f'.repeat(64), at: '2026-11-24T08:59:59+08:00' }, ...messages,
  ] }, successor);
  const receipt = await after.json();
  assert.equal(receipt.customerId, a.id);
  assert.equal(receipt.beforeOwnership, 1);
  assert.equal(env.local.summary(moved).count, 3);
  assert.equal(env.query('SELECT count(*) n FROM employee_chat_participants')[0].n, 2);
});

test('stores suggestions for sales and manager, attaches the participant, and excludes that customer from future matching', async t => {
  const env = fixture(t);
  await env.confirm();
  const { claimId } = await (await env.onboard(env.batch('b'))).json();
  for (const actor of [env.actor, { ...env.actor, owner: 'manager' }]) {
    const { claims } = await (await env.claims(undefined, actor)).json();
    assert.equal(claims[0].suggestions[0].leadId, a.id);
    assert.deepEqual(claims[0].suggestions[0].reasons, ['备注名一致']);
  }
  const response = await env.claims({ id: claimId, action: 'attach', customerId: a.id });
  assert.equal(response.status, 200);
  assert.equal(env.query('SELECT method FROM employee_chat_participants')[0].method, 'manual-attach');
  assert.equal((await (await env.onboard(env.batch('c', { name: '再次改名' }))).json()).customerId, a.id);
  const receipt = await (await env.onboard(env.batch('d', { participantId: '55555', metadata: { mobile: number } }))).json();
  assert.equal(receipt.pendingClaim, 1);
  const { claims } = await (await env.claims()).json();
  assert.equal(claims[0].suggestions[0].leadId, a.id);
  const client = readFileSync(new URL('../sales-inbox/client.js', import.meta.url), 'utf8');
  assert.match(client, /suggestion\.reasons/);
  assert.match(client, /button\('并入这位', \{ onClick: \(\) => void resolve\(row, 'attach', \{ customerId: lead.id \}\)/);
});

test('resolves an existing pending conversation when refreshed clues establish a reliable match', async t => {
  const env = fixture(t);
  await env.confirm();
  const first = env.batch('b', { firstAt: at });
  env.setLeads([{ ...a, wecom: { ...a.wecom, createtime: null } }]);
  const waiting = await (await env.onboard(first)).json();
  assert.equal(waiting.pendingClaim, 1);
  env.setLeads([a]);
  const next = env.batch('c', { conversation: first.conversation, firstAt: at, metadata: { mobile: number } });
  assert.equal((await (await env.onboard(next)).json()).customerId, a.id);
  assert.equal(env.local.summary(a).count, 1);
  assert.equal(env.query('SELECT method FROM employee_chat_participants')[0].method, 'mobile');
  assert.deepEqual((await (await env.claims()).json()).claims, []);
  assert.equal((await (await env.onboard(first)).json()).customerId, a.id);
});
