import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { migrateLocalChats } from '../scripts/migrate-local-chats-to-evidence.mjs';
import { contextHash } from '../sales-inbox/customer-ai-context.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { createCustomerAnalysis } from '../sales-inbox/customer-analysis.mjs';
import { openLocalWeComDatabase } from '../scripts/legacy-chat-db.mjs';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { databaseName, ensureSchema } from '../sales-inbox/store/schema.mjs';
import { createEvidenceStore, readChatMessages } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { outgoingMessageKind } from '../sales-inbox/outgoing-message.mjs';
import { followupRecommendation } from '../sales-inbox/followup-recommendation.mjs';
import { businessDate } from '../sales-inbox/sales-daily.mjs';

const corpId = 'wwFixture', tenantKey = 'tenant-test';
const id = weComCustomerId(corpId, 'external');
const at = '2026-12-01T01:01:00.000Z';
const claim = { type: 'identity-claim', id: 'claim-1', actor: '操作员', employeeId: 'operator',
  fromOwner: { id: 'old' }, crossOwner: true, action: 'attach', at };
const scope = { tenantKey, corpId, customerId: id };

function setup(t) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-residue2-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const config = join(folder, 'core.json');
  writeFileSync(config, JSON.stringify({ company: { tenantKey } }));
  const args = ['--data-dir', folder, '--config', config];
  const file = join(folder, databaseName);
  const db = new DatabaseSync(file);
  try {
    ensureSchema(db);
    db.exec(`CREATE TABLE local_chat_messages(owner,lead,id,sent_at,direction,body,kind,raw_type);
      CREATE TABLE employee_chat_claim_events(claim PRIMARY KEY,lead,body);
      CREATE TABLE evidence_messages (
        id TEXT PRIMARY KEY,tenant_key TEXT,corp_id TEXT,customer_id TEXT,external_userid TEXT,owner_userid TEXT,
        direction TEXT,msg_type TEXT,content TEXT,media_ref TEXT,
        source TEXT NOT NULL CHECK(source IN ('screenshot_vlm','phone_asr','wecom_archive')),
        native_id TEXT,batch_id TEXT,version INTEGER,revoked_at TEXT,confidence REAL,occurred_at TEXT,observed_at TEXT,
        text_fingerprint TEXT,time_estimated INTEGER);
      CREATE TABLE dirty(id TEXT);
      CREATE TRIGGER daily_window_evidence_update AFTER UPDATE OF revoked_at ON evidence_messages
        BEGIN INSERT INTO dirty VALUES (NEW.id); END;`);
    const lead = { id, owner: { id: 'current' }, wecom: { corpId, externalId: 'external' },
      events: [{ id: 'follow', type: 'follow', at: '2026-12-02T00:00:00Z' }] };
    db.prepare('INSERT INTO customers VALUES (?,?,?,?,?)').run(id, 'current', JSON.stringify(lead), 7, at);
    db.prepare('INSERT INTO employee_chat_claim_events VALUES (?,?,?)').run(claim.id, id, JSON.stringify(claim));
    const insert = db.prepare('INSERT INTO local_chat_messages VALUES (?,?,?,?,?,?,?,?)');
    insert.run('current', id, 'one', at, 'incoming', '历史原文', 'text', null);
    insert.run('old', id, 'one', at, 'incoming', '镜像', 'text', null);
    insert.run('old', id, 'two', at, 'outgoing', '[非文本消息]', 'placeholder', 10000);
    insert.run('old', id, 'three', at, 'outgoing', '[链接] 资料', 'link', 2);
    insert.run('old', id, 'four', at, 'incoming', '未知类型', 'opaque', 99);
    insert.run('old', id, 'five', 'bad', 'incoming', '无效日期', 'text', null);
    insert.run('old', 'missing', 'six', at, 'incoming', '未知客户', 'text', null);
    db.prepare(`INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,source,content,occurred_at,observed_at,time_estimated)
      VALUES ('shot',?,?,?,'incoming','screenshot_vlm','截图','2026-12-04T00:00:00.000Z',?,1)`).run(tenantKey, corpId, id, at);
  } finally { db.close(); }
  return { args, file, folder };
}

test('历史聊天试运行无写入，备份在升级前，保留原截图、触发器、认领时间线及负责人，重复执行无新增', t => {
  const { args, file, folder } = setup(t);
  const bytes = readFileSync(file), files = readdirSync(folder);
  const preview = migrateLocalChats(args);
  assert.deepEqual(readFileSync(file), bytes);
  assert.deepEqual(readdirSync(folder), files);
  assert.deepEqual(preview, { applied: false, backup: null,
    nonWecomCustomers: { count: 1, customerIds: ['missing'] }, profileChatsOnly: { count: 0, customerIds: [] },
    messages: { total: 7, insert: 3, customers: 1, skipped: 4,
      reasons: { mirror: 1, unsupportedType: 1, invalidMessage: 1, unknownCustomer: 1 } },
    claims: { total: 1, insert: 1, customers: 1, skipped: 0, reasons: {} } });
  const result = migrateLocalChats([...args, '--apply']);
  assert.deepEqual(result.messages, preview.messages);
  const backup = new DatabaseSync(result.backup, { readOnly: true });
  try {
    assert.equal(backup.prepare('SELECT count(*) n FROM evidence_messages').get().n, 1);
    assert.equal(backup.prepare('SELECT version FROM customers').get().version, 7);
    assert.doesNotMatch(backup.prepare("SELECT sql FROM sqlite_schema WHERE name='evidence_messages'").get().sql, /legacy_collector/);
  } finally { backup.close(); }
  const again = migrateLocalChats([...args, '--apply']);
  assert.equal(again.messages.insert, 0);
  assert.equal(again.claims.reasons.alreadyMigrated, 1);
  const db = new DatabaseSync(file);
  try {
    const row = db.prepare('SELECT * FROM customers').get();
    assert.equal(row.version, 8);
    assert.equal(row.owner_id, 'current');
    assert.deepEqual(JSON.parse(row.body).owner, { id: 'current' });
    assert.deepEqual(JSON.parse(row.body).events[1], claim);
    const store = createEvidenceStore(db);
    const list = store.listForCustomer(scope);
    assert.equal(list.messages.length, 4);
    assert.equal(list.latestActive.source, 'screenshot_vlm');
    const legacy = list.messages.find(item => item.nativeId === 'one');
    assert.deepEqual([legacy.source, legacy.occurredAt, legacy.content], ['legacy_collector', at, '历史原文']);
    const chat = readChatMessages(db, tenantKey, corpId, id);
    assert.deepEqual(chat.map(item => Object.hasOwn(item, 'timeEstimated')), [false, false, false, true]);
    const old = chat.find(item => item.id === 'two');
    assert.deepEqual([old.senderOwnerId, old.kind, old.raw_type], ['old', 'placeholder', 10000]);
    assert.equal(outgoingMessageKind(old), 'system');
    assert.equal(outgoingMessageKind(chat.find(item => item.id === 'three')), 'human');
    assert.equal(store.upsertNativeMessage({ ...legacy, version: 2, content: '改写' }).inserted, false);
    assert.throws(() => store.revokeByNativeId(legacy), { status: 403 });
    db.exec("UPDATE evidence_messages SET revoked_at='revoked' WHERE id='shot'");
    assert.equal(db.prepare('SELECT id FROM dirty').get().id, 'shot');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  } finally { db.close(); }
});

test('R4 试运行列出非企微编号和仅有画像聊天的客户，重复编号只报一次，不导入画像聊天', t => {
  const { args, file } = setup(t);
  const db = new DatabaseSync(file);
  const only = weComCustomerId(corpId, 'profile');
  try {
    const add = db.prepare('INSERT INTO customers VALUES (?,?,?,?,?)');
    for (const [customerId, chats] of [[only, [{ text: '仅画像' }]], ['local-card', []], ['WECOM-empty', []]]) {
      add.run(customerId, 'current', JSON.stringify({ id: customerId, profile: { chats } }), 1, at);
    }
    db.prepare("UPDATE customers SET body=json_set(body,'$.profile.chats',json_array('两边都有')) WHERE id=?").run(id);
    db.exec("INSERT INTO local_chat_messages SELECT * FROM local_chat_messages WHERE lead='missing'");
    const preview = migrateLocalChats(args);
    assert.deepEqual(preview.nonWecomCustomers, { count: 2, customerIds: ['local-card', 'missing'] });
    assert.deepEqual(preview.profileChatsOnly, { count: 1, customerIds: [only] });
    assert.equal(preview.messages.insert, 3);
    assert.equal(migrateLocalChats([...args, '--apply']).messages.insert, 3);
    assert.equal(db.prepare('SELECT count(*) n FROM evidence_messages WHERE customer_id<>?').get(id).n, 0);
    db.exec('DROP TABLE local_chat_messages');
    assert.deepEqual(migrateLocalChats(args).profileChatsOnly, { count: 2, customerIds: [only, id].sort() });
  } finally { db.close(); }
});

test('迁移前后历史消息逐字段、同刻顺序、截图形状、聊天版本和统一分析签名一致', t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-chat-signature-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const config = join(folder, 'core.json');
  writeFileSync(config, JSON.stringify({ company: { tenantKey } }));
  const args = ['--data-dir', folder, '--config', config, '--apply'];
  const lead = { id, owner: { id: 'current' }, wecom: { corpId, externalId: 'external' }, events: [] };
  storage.insertCustomer(lead);
  const db = openLocalWeComDatabase(storage.filename);
  const offset = '2026-12-01T09:01:00+08:00';
  const shot = { id: 'shot-0', at, observedAt: '2026-12-03T00:00:00.000Z', direction: 'incoming',
    text: '截图原文', source: '截图', type: 'text', timeEstimated: true };
  try {
    const add = db.prepare('INSERT INTO local_chat_messages(owner,lead,id,sent_at,direction,body,kind,raw_type) VALUES(?,?,?,?,?,?,?,?)');
    add.run('old', id, 'a', offset, 'outgoing', '[非文本消息]', 'placeholder', 10000);
    add.run('current', id, 'z', at, 'incoming', '我们需要管理系统，预算三万元', 'text', null);
    add.run('old', id, 'z', offset, 'incoming', '旧镜像', 'text', null);
    add.run('current', id, 'b', offset, 'outgoing', '[链接] 详情', 'link', 0);
    add.run('current', id, 'c', '2026-12-01T01:02:00Z', 'outgoing', '稍后回复', 'text', null);
    createEvidenceStore(db).insertMessage({ ...scope, source: 'screenshot_vlm', id: '0', direction: shot.direction,
      content: shot.text, occurredAt: shot.at, observedAt: shot.observedAt, timeEstimated: true });
  } finally { db.close(); }

  // 旧 summary 的固定结果，含原始时间、同刻排序、当前归属优先及字段顺序（用于签名）。
  const history = [
    { id: 'z', at, direction: 'incoming', text: '我们需要管理系统，预算三万元', source: 'employee-local', type: 'text' },
    { id: 'a', at: offset, direction: 'outgoing', text: '[非文本消息]', source: 'employee-local', type: 'placeholder',
      senderOwnerId: 'old', kind: 'placeholder', raw_type: 10000 },
    { id: 'b', at: offset, direction: 'outgoing', text: '[链接] 详情', source: 'employee-local', type: 'link',
      senderOwnerId: 'current', kind: 'link', raw_type: 0 },
    { id: 'c', at: '2026-12-01T01:02:00Z', direction: 'outgoing', text: '稍后回复', source: 'employee-local',
      type: 'text', senderOwnerId: 'current' },
  ];
  const chronological = (a, b) => Date.parse(a.at) - Date.parse(b.at);
  const before = createChatWorkspace({ folder, evidenceMessages: () => [...history, shot].sort(chronological) });
  const signature = workspace => createCustomerAnalysis({ folder, readMessages: workspace.readMessages,
    readContext: workspace.readAnalysisContext, dateFor: businessDate, model: () => 'fixture', generate: assert.fail }).signature(lead);
  const previousSignature = signature(before);
  const previousVersion = before.customerFacts(lead).version;
  assert.equal(migrateLocalChats(args).messages.insert, 4);
  const read = () => storage.read(conn => readChatMessages(conn, tenantKey, corpId, id));
  const after = createChatWorkspace({ folder, evidenceMessages: read });
  assert.deepStrictEqual(read().map(row => row.id), ['z', 'a', 'b', 'shot-0', 'c']);
  assert.deepStrictEqual(read().filter(row => row.source === 'employee-local'), history.toSorted(chronological));
  assert.deepStrictEqual(read().find(row => row.source === '截图'), shot);
  // 两版 readMessages 都在 summary 对象末尾附加 from，分析时还会替换占位文本。
  const messages = after.readMessages(lead, undefined, false);
  assert.deepStrictEqual(messages.filter(row => row.source === 'employee-local'), history.toSorted(chronological)
    .map(row => ({ ...row, from: row.direction === 'outgoing' ? '我' : '客户' })));
  assert.deepStrictEqual(messages, before.readMessages(lead, undefined, false));
  assert.deepStrictEqual(after.readMessages(lead), before.readMessages(lead));
  assert.equal(after.customerFacts(lead).version, previousVersion);
  assert.equal(signature(after), previousSignature);

  // 模拟首版脚本已经执行过的数据库，重跑仅修复原始时间字符串。
  storage.transaction(() => storage.read(conn => conn.exec('ALTER TABLE evidence_messages DROP COLUMN legacy_sent_at')));
  assert.equal(migrateLocalChats(args.slice(0, -1)).messages.restoreTimes, 4);
  const repaired = migrateLocalChats(args);
  assert.equal(repaired.messages.insert, 0);
  assert.equal(repaired.messages.restoreTimes, 4);
  assert.equal(signature(after), previousSignature);
  assert.equal(migrateLocalChats(args.slice(0, -1)).messages.restoreTimes, undefined);
});

test('写入认领事件失败时连同证据表升级及消息一起回滚，默认从工作台读取公司归属', t => {
  const { file, folder } = setup(t);
  writeFileSync(join(folder, 'sales-feishu-company.json'), JSON.stringify({ tenantKey }));
  const db = new DatabaseSync(file);
  try {
    db.exec("CREATE TRIGGER reject_claim BEFORE UPDATE ON customers BEGIN SELECT RAISE(ABORT, 'claim failed'); END");
    const args = ['--data-dir', folder, '--config', ''];
    assert.equal(migrateLocalChats(args).claims.insert, 1);
    assert.throws(() => migrateLocalChats([...args, '--apply']), /claim failed/);
    assert.equal(db.prepare('SELECT count(*) n FROM evidence_messages').get().n, 1);
    assert.equal(db.prepare('SELECT version FROM customers').get().version, 7);
    assert.doesNotMatch(db.prepare("SELECT sql FROM sqlite_schema WHERE name='evidence_messages'").get().sql, /legacy_collector/);
  } finally { db.close(); }
});

test('R4 聊天同分钟同向同文优先历史消息，跨分钟、反向和同来源重复保留，证据全部可查', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = createEvidenceStore(db);
  const shot = { ...scope, source: 'screenshot_vlm', content: 'ab 1', direction: 'incoming', occurredAt: at };
  store.appendMessages([
    { ...shot, source: 'legacy_collector', nativeId: 'old', content: 'ＡＢ１', occurredAt: '2026-12-01T09:01:59+08:00' },
    shot, { ...shot, direction: 'outgoing' },
    { ...shot, occurredAt: '2026-12-01T01:02:00Z' }, { ...shot, occurredAt: '2026-12-01T01:02:01Z' },
  ]);
  const chat = readChatMessages(db, tenantKey, corpId, id);
  assert.deepEqual(chat.map(m => [m.source, m.direction, m.text]), [
    ['截图', 'outgoing', 'ab 1'], ['employee-local', 'incoming', 'ＡＢ１'],
    ['截图', 'incoming', 'ab 1'], ['截图', 'incoming', 'ab 1'],
  ]);
  assert.equal(chat[1].id, 'old');
  assert.equal(store.listForCustomer(scope).messages.length, 5);
});

test('跨批截图只匹配同向连续片段或规范化后至少八字的单条，返回原 ID，撤销后可重传', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let now = Date.parse(at);
  const store = createEvidenceStore(db, { now: () => now });
  const shot = (content, direction = 'incoming') => ({ ...scope, direction, content, source: 'screenshot_vlm' });
  const a = store.appendMessages([shot('好的'), shot('嗯嗯', 'outgoing'), shot('1234567'), shot('ＡＢＣＤ １２３４')]);
  db.prepare('UPDATE evidence_messages SET text_fingerprint=NULL WHERE id=?').run(a.ids[0]);
  now += 15 * 86400000;
  const b = store.appendMessages([shot('新消息'), shot('好的'), shot('嗯嗯', 'outgoing'), shot('别的内容')]);
  assert.deepEqual(b.evidenceIds, [b.ids[0], a.ids[0], a.ids[1], b.ids[1]]);
  assert.equal(b.inserted, 2);
  assert.deepEqual(store.appendMessages([shot('abcd1234')]).evidenceIds, [a.ids[3]]);
  for (const row of [shot('好的'), shot('嗯嗯', 'outgoing'), shot('1234567'), shot('abcd1234', 'outgoing')]) {
    assert.equal(store.insertMessage(row).inserted, true);
  }
  db.prepare('UPDATE evidence_messages SET revoked_at=? WHERE id=?').run(at, a.ids[3]);
  assert.equal(store.insertMessage(shot('abcd1234')).inserted, true);
  const same = store.appendMessages([shot('同一批连续相同长句'), shot('同一批连续相同长句')]);
  assert.equal(same.inserted, 2);
  assert.deepEqual(store.appendMessages([shot('同一批连续相同长句'), shot('同一批连续相同长句')]).evidenceIds, same.ids);
});

test('无聊天时建议和手动整理均提示上传聊天截图或补记沟通，日报排除系统和自动消息', () => {
  const advice = followupRecommendation({ lead: {}, messages: [], picture: {}, dateFor: businessDate, now: Date.parse(at) });
  assert.match(advice.action, /上传聊天截图，或补记一次沟通/);
  assert.match(readFileSync(new URL('../sales-inbox/customer-followup.mjs', import.meta.url), 'utf8'), /请先上传聊天截图，或补记一次沟通/);
  for (const source of ['截图', 'employee-local']) {
    const row = { source, direction: 'outgoing', kind: 'placeholder' };
    assert.equal(outgoingMessageKind(row), 'human');
    for (const flag of ['system', 'autoWelcome', 'automated']) assert.equal(outgoingMessageKind({ ...row, [flag]: true }), 'system');
  }
});

test('旧绑定不参与聊天、分析或案例发布，证据仍可见且历史文档保留', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-binding-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder, { recursive: true, force: true }); });
  const lead = { id, owner: { id: 'current' }, events: [] };
  const message = { id: 'one', at, direction: 'incoming', text: '证据原文' };
  const bindings = [{ leadId: id, chatKey: 'invalid-json' }];
  const versions = [{ id: message.id, version: contextHash([at, message.direction, message.text]) }];
  storage.writeFile('chat-workspace.json', {
    bindings, analyses: [{ id: 'old', leadId: id, kind: 'reply', chatKey: bindings[0].chatKey }],
    cases: [{ id: 'draft', status: 'draft', reviewLeadId: id, reviewBinding: bindings[0].chatKey, reviewEvidence: versions }],
  });
  const workspace = createChatWorkspace({ folder, loadLeads: () => [lead], evidenceMessages: () => [message],
    generate: () => ({ draft: '新回复' }) });
  const post = body => workspace(new Request('https://fixture.test/', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), 'manager');
  const status = await workspace(new Request('https://fixture.test/?view=archive-status'), 'manager');
  assert.deepEqual(await status.json(), { readable: false, linkedCustomers: 0, messageCount: 0 });
  const response = await post({ action: 'reply', leadId: id });
  assert.equal(response.status, 200);
  const { active } = await response.json();
  assert.equal(active.bindingId, null);
  assert.equal(active.count, 1);
  assert.deepEqual(active.messages, [message]);
  assert.deepEqual(active.replyHistory.map(item => [item.chatKey, item.draft]), [[null, '新回复']]);
  assert.deepEqual(storage.readFile('chat-workspace.json').bindings, bindings);
  assert.equal((await post({ action: 'case-publish', caseId: 'draft' })).status, 409);
});
