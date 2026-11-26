import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrateCustomerIdentity } from '../scripts/migrate-customer-identity.mjs';
import { migratedChatId } from '../sales-inbox/customer-identity-db.mjs';
import { contextHash } from '../sales-inbox/customer-ai-context.mjs';
import { createLocalWeComChats, messageFingerprint, openLocalWeComDatabase } from '../sales-inbox/local-wecom-chats.mjs';
import { createVersionedUpload } from '../sales-inbox/versioned-upload.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';

const date = '2026-11-24';
const at = date + 'T01:00:00.000Z';
const before = date + 'T00:00:00.000Z';
const corpId = 'wwFixture';
const a = weComCustomerId(corpId, 'a');
const b = weComCustomerId(corpId, 'b');
const c = weComCustomerId(corpId, 'c');
const aliased = 'local-wecom-verified';
const sameName = 'local-wecom-name';
const unknown = 'local-wecom-pending';
const pending = migratedChatId(unknown);
const scope = 'd'.repeat(64);
const primary = { id: 'team-a', name: '销售甲' };
const secondary = { id: 'team-b', name: '销售乙' };
const oldRef = '["desktop","old"]';
const newRef = '["desktop","current"]';
const policy = { now: () => Date.parse(date + 'T05:00:00Z') };
const dupe = { id: 'one-follow', type: 'follow', at: before, text: '已确认' };
const queuedLead = 'customer_dossier_jobs';
const tables = ['local_chat_messages', 'local_chat_revisions', 'local_chats', 'employee_chat_threads', queuedLead];
const historyFiles = ['communication-reviews.json', 'appointment-reviews.json', 'diagnosis-reviews.json'];
const uploadFiles = ['customer-master-sync.json', 'customer-dossier-sync.json'];
const jsonFiles = ['leads.json', 'lead.json', 'customer-dossier-target.json', 'chat-workspace.json', ...historyFiles, ...uploadFiles,
  'customer-dossiers.json', 'customer-long-term-facts.json', 'sales-grade-suggestions.json', 'wecom-test-notices.json'];
const customer = (id, name, owner = primary) => ({ id, name, owner, wecom: { corpId, externalId: id }, events: [] });
function snapshot(folder) {
  const result = new Map();
  function walk(dir, prefix) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      if (entry.isDirectory()) walk(join(dir, entry.name), relative + '/');
      else result.set(relative, readFileSync(join(dir, entry.name)));
    }
  }
  walk(folder, '');
  return result;
}

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-migrate-'));
  let db;
  t.after(() => { db?.close(); rmSync(folder, { recursive: true, force: true }); });
  const put = (name, value) => writeFileSync(join(folder, name), JSON.stringify(value, null, 2) + '\n');
  const get = name => JSON.parse(readFileSync(join(folder, name), 'utf8'));
  const api = { ...customer(a, '接口名称'), grade: 'A', events: [dupe,
    { id: 'canonical-grade', type: 'grade', decision: 'manual', at: before, toGrade: 'A' }] };
  const old = (id, name, owner = primary) => ({ id, name, owner, wecom: { local: true },
    localWeComImported: true, enteredAt: null, events: [] });
  const manual = { ...old(aliased, '名字不同'), grade: 'C', cReason: '暂无意向',
    events: [dupe, { id: 'old-grade', type: 'grade', decision: 'manual', at, toGrade: 'C' }] };
  const named = { ...old(sameName, 'Ｎａｍｅ'), participantId: '12345678901234567', metadata: { organization: 'Fixture Company' } };
  const orphan = { ...old(unknown, '重复名称'), note: '经营主题必须保留', grade: 'B',
    events: [{ id: 'pending-followup', type: 'follow', text: '待合并的历史跟进', at }] };
  const timed = customer(b, 'name');
  timed.wecom.corpName = 'Fixture Company';
  timed.wecom.createtime = Date.parse(at) / 1000;
  const anchors = [api, timed, customer(c, '重复名称', secondary)];
  put('leads.json', anchors);
  put('lead.json', manual);
  put('customer-dossier-target.json', { rows: { [a]: 'recCanonical', [sameName]: 'recOldB' },
    sourceIds: { [a]: { externalId: 'external-a', corpId }, [aliased]: { externalId: 'legacy-a', corpId } },
    verifiedDialogue: { [a]: { local: aliased, owner: primary.id, recordId: 'recCanonical' } } });
  put('sales-feishu-company.json', { tenantKey: 'company-fixture' });
  put('sales-grade-suggestions.json', { [a]: { automatic: { grade: 'B' } },
    [aliased]: { automatic: { grade: 'C' }, automaticHistory: [{ grade: 'A' }] }, [unknown]: { grade: 'B' } });
  put('customer-long-term-facts.json', { [a]: { owner: primary.id, entries: { new: ['x'] } },
    [aliased]: { owner: primary.id, entries: { legacy: ['y'] } }, [unknown]: { owner: primary.id, entries: { orphan: ['z'] } } });
  put('chat-workspace.json', {
    bindings: [{ leadId: aliased, chatKey: oldRef }, { leadId: a, chatKey: newRef }],
    analyses: [{ id: 'review', leadId: sameName, chatKey: null }, { id: 'ancient', leadId: aliased, chatKey: oldRef }],
    cases: [{ id: 'case', reviewLeadId: unknown }, { id: 'case2', reviewLeadId: sameName }],
  });
  put('wecom-test-notices.json', { [sameName]: { delivered: true } });
  put('personnel-feishu-sync.json', { [date + '|' + primary.id]: { receipt: { recordId: 'recDaily' } } });
  const dEvidence = { id: 'old-hash', evidenceId: 'one-message', field: 'company', value: '原机构', version: 'v1' };
  put('customer-dossiers.json', { [a]: { revision: 2, overrides: { company: { value: '接口字段' } }, corrections: [{ at, revision: 2 }] },
    [aliased]: { evidence: { 'old-hash:v1': dEvidence }, overrides: { company: { value: '本机字段' } }, corrections: [{ at: before, revision: 1 }] },
    [unknown]: { overrides: { needs: { value: '待认领档案' } } } });
  for (const file of historyFiles) {
    const record = (id, eventId, revision, time) => ({ customerId: id, eventId, revision, by: primary.id, at: time, confirmed: true });
    put(file, { [date + '|' + a]: { businessEvents: [record(a, 'target', 1, before)] },
      [date + '|' + aliased]: { businessEvents: [record(aliased, 'old', 1, before), record(aliased, 'old', 2, at)] },
      [date + '|' + unknown]: { businessEvents: [record(unknown, 'pending', 1, at)] } });
  }
  for (const file of uploadFiles) put(file, {
    [aliased]: { receipt: { recordId: 'recOld' } },
    [a]: { receipt: { recordId: 'recCanonical' } },
    [scope + ':' + sameName]: { operation: { businessKey: sameName, recordId: 'recOldB', state: 'not-sent',
      fields: { '客户 ID': sameName } }, protections: { '人工字段': true } },
    [unknown]: { pendingCreate: true },
  });
  for (const file of historyFiles) writeFileSync(join(folder, file + '.before-business-events'), 'historical backup');

  db = openLocalWeComDatabase(join(folder, 'employee-wecom-chats.sqlite'));
  db.exec('PRAGMA journal_mode = WAL');
  const recordLead = db.prepare('INSERT INTO employee_chat_leads VALUES (?, ?, ?)');
  const insertMessage = db.prepare('INSERT INTO local_chat_messages (owner, lead, id, sent_at, direction, body) VALUES (?, ?, ?, ?, ?, ?)');
  insertMessage.run(primary.id, a, 'one-message', at, 'incoming', '企微当前正文');
  for (const lead of [manual, named, orphan]) {
    recordLead.run(lead.id, lead.owner.id, JSON.stringify(lead));
    insertMessage.run(primary.id, lead.id, 'one-message', at, 'incoming', '本机旧正文 ' + lead.id);
    db.prepare('INSERT INTO local_chat_revisions VALUES (?, ?, ?, ?)').run(primary.id, lead.id, 'one-message', 'old-revision');
    db.prepare('INSERT INTO local_chats VALUES (?, ?, ?)').run(primary.id, lead.id, lead.id + '-source');
    db.prepare('INSERT INTO employee_chat_threads VALUES (?, ?, ?, ?, ?, ?)').run('company-fixture',
      lead.id + '-source', 'conversation', primary.id, lead.id, lead.name);
    db.prepare('INSERT INTO employee_chat_batches (tenant, source, batch, payload, receipt) VALUES (?, ?, ?, ?, ?)').run('company-fixture',
      lead.id + '-source', 'batch', 'hash', JSON.stringify({ customerId: lead.id, newCustomers: 1 }));
    db.prepare('INSERT INTO customer_dossier_jobs VALUES (?, ?, ?, ?, ?)').run(lead.id, 1, 1234, 0, '');
  }
  db.prepare('INSERT INTO local_chats VALUES (?, ?, ?)').run(primary.id, a, 'canonical-source');
  db.prepare('INSERT INTO employee_chat_legacy_links VALUES (?, ?, ?)').run(primary.id, 'older-source', aliased);
  db.prepare('INSERT INTO customer_dossier_jobs VALUES (?, ?, ?, ?, ?)').run(a, 3, 5678, 2, '原错误未解决');
  db.prepare('INSERT INTO employee_chat_claim_events VALUES (?, ?, ?)').run('historical-claim', aliased, JSON.stringify({ type: 'identity-claim' }));
  const notifications = new DatabaseSync(join(folder, 'wecom-notifications.sqlite'));
  notifications.exec(`CREATE TABLE wecom_notifications (
    type TEXT, lead TEXT, batch TEXT, recipient TEXT, body TEXT, status TEXT, reason TEXT,
    attempts INTEGER, next_at INTEGER, updated INTEGER, PRIMARY KEY(type, lead, batch, recipient));
    INSERT INTO wecom_notifications VALUES ('assigned', '${aliased}', 'new', 'any', 'title', 'sent', '', 1, NULL, 1);
    INSERT INTO wecom_notifications VALUES ('first-response', '${unknown}', 'old', 'any', 'title', 'pending', '', 0, 1, 1);`);
  notifications.close();

  return { folder, db, get, api, anchors };
}

test('migration defaults to a byte-identical dry run and reports verified, corroborated and pending candidates', t => {
  const env = fixture(t);
  const original = snapshot(env.folder);
  const report = migrateCustomerIdentity(env.folder, policy);
  assert.equal(report.mode, 'dry-run');
  assert.deepEqual(report.counts, { verified: 1, matched: 1, pending: 1 });
  assert.equal(report.customers.find(row => row.from === aliased).to, a);
  assert.equal(report.customers.find(row => row.from === sameName).to, b);
  assert.equal(report.customers.find(row => row.from === sameName).match.method, 'name+org');
  assert.equal(report.customers.find(row => row.from === unknown).to, pending);
  assert.deepEqual([...report.json].sort(), [...jsonFiles].sort());
  assert.deepEqual(snapshot(env.folder), original);
});

test('apply aborts on backup failure without touching JSON or SQLite', t => {
  const env = fixture(t);
  writeFileSync(join(env.folder, '.customer-identity-backups'), 'cannot-create-directory');
  const original = snapshot(env.folder);
  assert.throws(() => migrateCustomerIdentity(env.folder, { ...policy, apply: true }), /EEXIST|ENOTDIR/);
  assert.deepEqual(snapshot(env.folder), original);
});

test('apply snapshots every changed store, including WAL, migrates all keys and histories, and second apply is byte-identical', async t => {
  const env = fixture(t);
  const original = snapshot(env.folder);
  const report = migrateCustomerIdentity(env.folder, { ...policy, apply: true });
  assert.equal(report.mode, 'apply');
  const manifest = JSON.parse(readFileSync(join(report.backup, 'manifest.json'), 'utf8'));
  assert.deepEqual([...manifest.copied].sort(), [...jsonFiles, 'employee-wecom-chats.sqlite', 'wecom-notifications.sqlite'].sort());
  assert.deepEqual(manifest.created, []);
  for (const name of jsonFiles) assert.deepEqual(readFileSync(join(report.backup, name)), original.get(name));
  const copy = new DatabaseSync(join(report.backup, 'employee-wecom-chats.sqlite'), { readOnly: true });
  try { assert.equal(copy.prepare('SELECT count(*) n FROM local_chat_messages').get().n, 4); }
  finally { copy.close(); }

  const [lead] = env.get('leads.json');
  assert.equal(lead.id, a);
  assert.equal(lead.grade, 'A');
  assert.equal(lead.cReason, undefined);
  assert.equal(lead.events.filter(event => event.id === dupe.id).length, 1);
  assert.deepEqual(lead.events.slice(0, 2).map(event => event.id.startsWith('identity-grade-') ? 'conflict' : event.id),
    ['conflict', 'old-grade']);
  assert.deepEqual([lead.events[0].type, lead.events[0].fromGrade, lead.events[0].toGrade], ['grade', 'C', 'A']);
  assert.equal(env.get('lead.json').id, a);
  assert.equal(env.get('customer-dossier-target.json').verifiedDialogue, undefined);
  assert.equal(env.get('customer-dossier-target.json').rows[b], 'recOldB');
  assert.equal(env.get('customer-dossier-target.json').sourceIds[a].externalId, 'external-a');
  for (const table of tables) {
    assert.equal(env.db.prepare(`SELECT count(*) n FROM ${table} WHERE lead GLOB 'local-wecom-*'`).get().n, 0);
  }
  assert.equal(env.db.prepare('SELECT count(*) n FROM employee_chat_leads').get().n, 0);
  assert.equal(env.db.prepare('SELECT count(*) n FROM customer_identity_files').get().n, 0);
  assert.deepEqual(env.db.prepare('SELECT participant_id, lead, method FROM employee_chat_participants').all()
    .map(row => [row.participant_id, row.lead, row.method]), [['12345678901234567', b, 'migration']]);
  assert.equal(env.db.prepare('SELECT generation FROM customer_dossier_jobs WHERE lead = ?').get(a).generation, 4);
  assert.equal(env.db.prepare('SELECT lead FROM local_chats WHERE source = ?').get('canonical-source').lead, a);
  assert.equal(env.db.prepare('SELECT lead FROM employee_chat_legacy_links WHERE source = ?').get(aliased + '-source').lead, a);
  assert.equal(env.db.prepare('SELECT lead FROM employee_chat_legacy_links WHERE source = ?').get('older-source').lead, a);
  assert.deepEqual(env.db.prepare('SELECT lead FROM employee_chat_claim_events').all().map(row => row.lead), [a]);
  assert.equal(env.db.prepare('SELECT body FROM local_chat_messages WHERE lead = ?').get(a).body, '企微当前正文');
  const revisions = env.db.prepare('SELECT fingerprint FROM local_chat_revisions WHERE lead = ?').all(a).map(row => row.fingerprint);
  assert.deepEqual(new Set(revisions), new Set(['old-revision', messageFingerprint(at, 'incoming', '本机旧正文 ' + aliased)]));
  const claim = env.db.prepare('SELECT * FROM employee_chat_claims').get();
  assert.equal(claim.id, pending);
  assert.equal(claim.tenant, 'company-fixture');
  assert.equal(JSON.parse(claim.legacy).events[0].id, 'pending-followup');
  const receipts = env.db.prepare('SELECT receipt FROM employee_chat_batches ORDER BY rowid').all().map(row => JSON.parse(row.receipt));
  assert.deepEqual(receipts.map(row => row.customerId ?? row.claimId), [a, b, pending]);
  assert.equal(receipts[2].pendingClaim, 1);
  const notices = new DatabaseSync(join(env.folder, 'wecom-notifications.sqlite'), { readOnly: true });
  try {
    const rows = notices.prepare('SELECT lead, status, next_at FROM wecom_notifications ORDER BY type').all();
    assert.deepEqual(rows.map(row => [row.lead, row.status, row.next_at]), [[a, 'sent', null], [pending, 'skipped', null]]);
    assert.equal(notices.prepare('SELECT count(*) n FROM wecom_notification_identity_history').get().n, 2);
  } finally { notices.close(); }

  for (const file of historyFiles) {
    const entries = env.get(file);
    const history = entries[date + '|' + a].businessEvents;
    assert.deepEqual(history.map(row => [row.eventId, row.revision, row.customerId]),
      [['target', 1, a], ['old', 1, a], ['old', 2, a]]);
    assert.equal(entries[date + '|' + pending].businessEvents[0].customerId, pending);
    assert.equal(readFileSync(join(env.folder, file + '.before-business-events'), 'utf8'), 'historical backup');
  }
  const workspace = env.get('chat-workspace.json');
  assert.deepEqual(workspace.bindings.map(row => [row.leadId, row.chatKey]), [[a, newRef], [a, oldRef]]);
  assert.deepEqual(workspace.analyses.map(row => row.leadId), [b, a]);
  assert.deepEqual(workspace.cases.map(row => row.reviewLeadId), [pending, b]);
  const dossier = env.get('customer-dossiers.json')[a];
  assert.equal(dossier.overrides.company.value, '接口字段');
  assert.equal(dossier.corrections.length, 2);
  assert.equal(Object.keys(dossier.evidence)[0], contextHash([a, 'one-message', 'company']) + ':v1');
  assert.deepEqual(env.get('customer-long-term-facts.json')[a].entries, { legacy: ['y'], new: ['x'] });
  assert.deepEqual(env.get('sales-grade-suggestions.json')[a].automaticHistory.map(row => row.grade), ['A', 'C']);
  assert.equal(env.get('wecom-test-notices.json')[b].delivered, true);
  for (const file of uploadFiles) {
    const uploads = env.get(file);
    assert.equal(uploads[a].receipt.recordId, 'recCanonical');
    assert.equal(uploads[a].identityHistory[0].receipt.recordId, 'recOld');
    assert.equal(uploads[scope + ':' + b].operation.businessKey, b);
    assert.equal(uploads[scope + ':' + b].identityRecordId, 'recOldB');
    assert.equal(uploads[scope + ':' + b].operation.fields['客户 ID'], sameName);
    assert.equal(uploads[pending].pendingCreate, true);
  }
  assert.deepEqual(readFileSync(join(env.folder, 'personnel-feishu-sync.json')), original.get('personnel-feishu-sync.json'));

  const after = snapshot(env.folder);
  assert.equal(migrateCustomerIdentity(env.folder, { ...policy, apply: true }).backup, null);
  assert.deepEqual(snapshot(env.folder), after);

  const local = createLocalWeComChats(env.folder, { corpId: () => corpId });
  const request = new Request('https://office.example.test/sales/team-api/customer-claims', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'attach', id: pending, customerId: c }),
  });
  assert.equal((await local.claims(request, { tenant: 'company-fixture', owner: 'manager', employee: 'manager' },
    () => env.get('leads.json'))).status, 200);
  assert.ok(env.get('leads.json').find(row => row.id === c).events.some(row => row.id === 'pending-followup'));
  assert.equal(local.summary(env.anchors[2]).count, 1);
  assert.equal(env.get('customer-dossiers.json')[c].overrides.needs.value, '待认领档案');
  assert.equal(env.get('customer-master-sync.json')[c].pendingCreate, true);
  assert.ok(env.get('chat-workspace.json').cases.some(row => row.reviewLeadId === c));
});

test('migrated Feishu record identity blocks a duplicate row when the canonical key does not resolve', async t => {
  const env = fixture(t);
  const uploadTarget = ['customer-master', 'fixture', 'https://office.example.test/table'];
  const file = join(env.folder, 'customer-master-sync.json');
  const targetKey = contextHash(uploadTarget);
  writeFileSync(file, JSON.stringify({ [targetKey + ':' + sameName]: { operation: {
    state: 'not-sent', recordId: 'recOldB', businessKey: sameName, fields: {},
  } } }));
  migrateCustomerIdentity(env.folder, { ...policy, apply: true });
  const transfer = createVersionedUpload({ file, target: uploadTarget, url: uploadTarget[2],
    ErrorType: class extends Error { constructor(status, message) { super(message); this.status = status; } },
    lookup: async () => null, send: () => assert.fail('would create a second remote row') });
  await assert.rejects(transfer.upload(b, { '客户 ID': b }), /迁移前的飞书原行暂未匹配/);
});

test('after migration the canonical chat workspace reads both bindings with no identity alias', t => {
  const env = fixture(t);
  migrateCustomerIdentity(env.folder, { ...policy, apply: true });
  const archivePath = join(env.folder, 'synthetic-archive.db');
  const db = new DatabaseSync(archivePath);
  db.exec(`CREATE TABLE conversations(conversation_id, conversation_type);
    CREATE TABLE messages(conversation_id, sent_at, direction, message_type, body_text, source_instance_id);
    INSERT INTO conversations VALUES ('old', 'direct'), ('current', 'direct');
    INSERT INTO messages VALUES ('old', '${at}', 'incoming', 'text', '本机归档聊天', 'desktop'),
      ('current', '${at}', 'incoming', 'text', '企微原归档聊天', 'desktop');`);
  db.close();
  const workspace = createChatWorkspace({ folder: env.folder, archivePath, loadLeads: () => env.get('leads.json'),
    localWeCom: createLocalWeComChats(env.folder) });
  assert.deepEqual(new Set(workspace.readMessages(env.get('leads.json')[0]).map(row => row.text)),
    new Set(['本机归档聊天', '企微原归档聊天', '企微当前正文']));
});

test('apply to an empty offline directory keeps it empty', t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-migrate-empty-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  assert.equal(migrateCustomerIdentity(folder, { ...policy, apply: true }).backup, null);
  assert.equal(existsSync(join(folder, 'employee-wecom-chats.sqlite')), false);
  assert.deepEqual(readdirSync(folder), []);
});

test('dry run reports bind and suggest, and apply binds strong evidence while keeping name-only suggestions in claims', t => {
  const env = fixture(t);
  const id = weComCustomerId(corpId, 'suggestion');
  const proposed = customer(id, '重复名称');
  const contacts = [...env.anchors, proposed];
  writeFileSync(join(env.folder, 'leads.json'), JSON.stringify(contacts));
  const before = snapshot(env.folder);
  const report = migrateCustomerIdentity(env.folder, policy);
  const matched = report.customers.find(row => row.from === sameName);
  const waiting = report.customers.find(row => row.from === unknown);
  assert.equal(matched.match.decision, 'bind');
  assert.equal(waiting.match.decision, 'suggest');
  assert.deepEqual(waiting.match.suggestions.map(row => row.leadId), [id]);
  assert.deepEqual(waiting.match.suggestions[0].reasons, ['客户名称一致']);
  assert.deepEqual(snapshot(env.folder), before);
  migrateCustomerIdentity(env.folder, { ...policy, apply: true });
  assert.equal(env.db.prepare('SELECT count(*) n FROM local_chat_messages WHERE lead = ?').get(b).n, 1);
  const claim = env.db.prepare('SELECT suggestions FROM employee_chat_claims WHERE id = ?').get(waiting.to);
  assert.deepEqual(JSON.parse(claim.suggestions), waiting.match.suggestions);
  assert.equal(env.db.prepare('SELECT count(*) n FROM local_chat_messages WHERE lead = ?').get(id).n, 0);
  const after = snapshot(env.folder);
  assert.equal(migrateCustomerIdentity(env.folder, { ...policy, apply: true }).backup, null);
  assert.deepEqual(snapshot(env.folder), after);
});
