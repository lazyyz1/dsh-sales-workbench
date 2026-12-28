import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync, constants } from 'node:sqlite';
import { ensureSchema } from '../sales-inbox/store/schema.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { createRecordings } from '../sales-inbox/recordings.mjs';
import { extractStageSignals } from '../sales-inbox/modules/crm-v2/stage-signals.mjs';

const now = Date.parse('2026-12-28T09:00:00+08:00');
const at = new Date(now).toISOString();
const scope = ['tenant', 'corp', 'lead'];
const empty = {
  hasUploadedEvidence: false, uploadedSources: { screenshots: 0, recordings: 0, markdowns: 0, notes: 0 },
  hasConfirmedAppointment: false, appointmentLabel: '', hasClearProposalSignal: false, proposalLabel: '',
  evidenceDigest: '',
};
const plan = { id: 'p1', version: 1, state: 'open', origin: 'manual', kind: 'message',
  title: '预约体验（合成保密内容）', day: '2026-12-29', start: '10:30', updatedAt: at };
const note = { id: 'n1', type: 'follow', source: 'note', at, text: '合成保密内容' };
const paste = { ...note, id: 'n2', source: 'paste' };

function fixture(t, full = true) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  if (full) {
    ensureSchema(db);
    ensureEvidenceSchema(db);
    setupSpeakerStore(db);
    createRecordings({ storage: { read: fn => fn(db), transaction: fn => fn() } });
  }
  const lead = { id: scope[2], tenantKey: scope[0], wecom: { corpId: scope[1] }, events: [] };
  const read = (overrides = {}) => extractStageSignals(db, {
    tenantKey: scope[0], corpId: scope[1], lead, now, ...overrides,
  });
  return { db, lead, read };
}

function message(db, id = 'm1', { text = '合成保密内容', source = 'screenshot_vlm', direction = 'incoming',
  revoked = null, corp = scope[1] } = {}) {
  db.prepare(`INSERT INTO evidence_messages
    (id,tenant_key,corp_id,customer_id,source,direction,content,revoked_at,occurred_at,observed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, scope[0], corp, scope[2], source, direction, text, revoked, at, at);
}

function batch(db, ids = ['m1'], id = 'b1', revoked = null) {
  db.prepare(`INSERT INTO confirmed_screenshot_batches
    (tenant_id,corp_id,customer_id,batch_id,evidence_ids_json,committed_at,revoked_at)
    VALUES (?,?,?,?,?,?,?)`).run(...scope, id, JSON.stringify(ids), now, revoked);
}

function audio(db, id = 'r1', changes = {}) {
  const body = { id, tenant: scope[0], corpId: scope[1], customerId: scope[2], state: 'queued',
    transcriptVersion: 0, uploadedAt: at, occurredAt: at, ...changes };
  db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)')
    .run(id, scope[2], scope[0], id, at, JSON.stringify(body));
}

function markdown(db) {
  db.prepare('INSERT INTO transcript_materials VALUES (?,?,?,?,?,?,?,?,?)')
    .run(...scope, 'md-1', 'hash1', '合成保密内容', at, at, 'actor');
}

function speaker(db, version = 1, changes = {}, keys = scope) {
  db.prepare('INSERT INTO speaker_reviews VALUES (?,?,?,?,?,?,?,?)')
    .run(...keys, 'md-1', version, 'actor', at, JSON.stringify({ lines: [], ...changes }));
}

function savePlans(db, plans, keys = scope) {
  db.prepare(`INSERT INTO documents (namespace,key,body,version,updated_at)
    VALUES ('a-followup-plans-v1',?,?,1,?) ON CONFLICT(namespace,key)
    DO UPDATE SET body=excluded.body, version=version+1`).run(JSON.stringify(keys), JSON.stringify(plans), at);
}

function fact(db, { id = 'f1', field = 'needs', value = '需要招生方案', quote = '我需要招生方案（合成保密内容）',
  speaker = '客户', status = 'active', confirmed = 1, decision = null, detail = {}, keys = scope } = {}) {
  db.prepare(`INSERT INTO customer_facts
    (tenant,corp,customer,id,field,value,quote,speaker,source,source_version,occurred_at,detail,rule,confirmed,status,decision)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(...keys, id, field, value, quote, speaker, 'm1', 'v1', at,
    JSON.stringify(detail), 'rule', confirmed, status, decision);
}

test('空库、最小客户表和仅初始化一侧的关联表均可只读查询', t => {
  const { db, read, lead } = fixture(t, false);
  assert.deepEqual(read(), empty);
  db.exec('CREATE TABLE customers(id TEXT PRIMARY KEY)');
  assert.deepEqual(read(), empty);
  db.exec('CREATE TABLE confirmed_screenshot_batches(batch_id TEXT); CREATE TABLE speaker_reviews(id TEXT)');
  assert.deepEqual(read(), empty);
  db.exec('DROP TABLE speaker_reviews; CREATE TABLE transcript_materials(id TEXT)');
  lead.events.push(note);
  assert.equal(read().uploadedSources.notes, 1);
});

test('尝试、未接通、撤销、失败、草稿和未核对的 MD 均不解锁阶段', t => {
  const { db, lead, read } = fixture(t);
  lead.events.push({ ...note, type: 'attempt' }, { ...paste, action: 'attempt' },
    { ...note, text: '电话未接通，稍后再试' }, { ...paste, text: '未接通' }, { ...paste, text: '电话未接通' },
    { ...note, quickTags: ['未接通'] }, { ...paste, quickTags: ['未接通'] },
    { ...note, revoked: true }, { ...paste, revokedAt: at }, { ...note, text: ' ' },
    { ...note, source: 'other' }, { ...note, actor: '企微归档' });
  message(db, 'draft');
  db.prepare(`INSERT INTO pending_screenshot_batches
    (batch_id,person_id,tenant_key,corp_id,customer_id,mismatch_reason,payload_json,media_refs_json,created_at,expires_at)
    VALUES ('pending','actor',?,?,?,'待确认','{}','[]',?,?)`).run(...scope, now, now + 10000);
  message(db);
  batch(db, ['m1'], 'revoked', now);
  const invalid = [{ text: ' \t\n　' }, { text: '［未接通］' }, { text: '对方未接听' }, { direction: 'unknown' },
    { source: 'wecom_archive' }, { revoked: at }, { corp: 'other' }];
  invalid.forEach((opts, i) => message(db, 'bad' + i, opts));
  batch(db, invalid.map((_, i) => 'bad' + i));
  audio(db, 'failed', { state: 'failed' });
  audio(db, 'revoked', { state: 'ready', revokedAt: at });
  markdown(db);
  speaker(db, 1, {}, ['tenant','other','lead']);
  assert.deepEqual(read(), empty);
});

const materials = [
  ['确认截图', 'screenshots', ({ db }) => { message(db); batch(db); },
    ({ db }) => db.exec('UPDATE confirmed_screenshot_batches SET revoked_at=1')],
  ['排队转写的有效录音', 'recordings', ({ db }) => audio(db),
    ({ db }) => db.exec("UPDATE phone_recordings SET body=json_set(body,'$.revokedAt','revoked')")],
  ['已核对 MD', 'markdowns', ({ db }) => { markdown(db); speaker(db); },
    ({ db }) => db.exec('DELETE FROM speaker_reviews')],
  ['粘贴', 'notes', ({ lead }) => lead.events.push({ ...paste }),
    ({ lead }) => { lead.events[0].revokedAt = at; }],
  ['有效速记', 'notes', ({ lead }) => lead.events.push({ ...note }),
    ({ lead }) => { lead.events[0].revoked = true; }],
];
for (const [name, key, add, revoke] of materials) {
  test(name + '独立计数，增加、重复读取及撤销的摘要正确', t => {
    const f = fixture(t);
    assert.deepEqual(f.read(), empty);
    add(f);
    const result = f.read();
    assert.match(result.evidenceDigest, /^[a-f0-9]{64}$/);
    assert.deepEqual(result, { ...empty, hasUploadedEvidence: true, evidenceDigest: result.evidenceDigest,
      uploadedSources: { ...empty.uploadedSources, [key]: 1 } });
    assert.deepEqual(f.read({ now: now + 12345 }), result);
    revoke(f);
    assert.deepEqual(f.read(), empty);
  });
}

test('截图按批次计数，重放去重，同批消息撤销或版本变化也能改变摘要', t => {
  const { db, read } = fixture(t);
  message(db);
  message(db, 'm2', { direction: 'outgoing' });
  batch(db, ['m1','m2']);
  const a = read();
  assert.equal(a.uploadedSources.screenshots, 1);
  batch(db, ['m1'], 'duplicate');
  assert.deepEqual(read(), a);
  db.exec("UPDATE evidence_messages SET version=2 WHERE id='m1'");
  const b = read();
  assert.notEqual(b.evidenceDigest, a.evidenceDigest);
  db.exec("UPDATE evidence_messages SET revoked_at='revoked' WHERE id='m1'");
  assert.notEqual(read().evidenceDigest, b.evidenceDigest);
  assert.equal(read().uploadedSources.screenshots, 1);
  db.exec("UPDATE evidence_messages SET revoked_at='revoked' WHERE id='m2'");
  assert.deepEqual(read(), empty);
});

test('混合材料按 ID 和版本生成稳定摘要，顺序无关，任一撤销都改变摘要', t => {
  const f = fixture(t);
  const digests = [''];
  for (const [, , add] of materials) {
    add(f);
    digests.push(f.read().evidenceDigest);
  }
  assert.equal(new Set(digests).size, 6);
  const all = f.read();
  assert.deepEqual(all.uploadedSources, { screenshots: 1, recordings: 1, markdowns: 1, notes: 2 });
  f.lead.events.reverse();
  assert.deepEqual(f.read(), all);
  f.lead.events.reverse();
  f.lead.events[1].text = '更正后的内容';
  assert.notEqual(f.read().evidenceDigest, all.evidenceDigest);
  f.lead.events[1].revoked = true;
  assert.equal(f.read().evidenceDigest, digests[4]);
  for (let i = 3; i >= 0; i--) {
    const [, , , revoke] = materials[i];
    revoke(f);
    assert.equal(f.read().evidenceDigest, digests[i]);
  }
});

test('录音转写和 MD 核对版本改变摘要，最新核对撤销不回退到旧版本', t => {
  const { db, read } = fixture(t);
  audio(db);
  markdown(db);
  speaker(db);
  const first = read();
  speaker(db, 2);
  const second = read();
  assert.equal(second.uploadedSources.markdowns, 1);
  assert.notEqual(first.evidenceDigest, second.evidenceDigest);
  db.exec("UPDATE phone_recordings SET body=json_set(body,'$.state','ready','$.transcriptVersion',1)");
  assert.notEqual(read().evidenceDigest, second.evidenceDigest);
  speaker(db, 3, { revokedAt: at });
  assert.equal(read().uploadedSources.markdowns, 0);
});

test('仅有标签的正式速记有效，聊天时间、速记和旧计划不生成预约', t => {
  const { db, lead, read } = fixture(t);
  lead.events.push({ ...note, text: '', quickTags: ['已约时间'] });
  lead.crmV2 = { nextFollowAt: plan.day, nextStep: '已约到访' };
  message(db, 'm1', { text: '明天下午三点到访' });
  batch(db);
  assert.equal(read().uploadedSources.notes, 1);
  assert.equal(read().hasConfirmedAppointment, false);
});

test('正式预约必须仍为 open，排除待核、暂停、取消、完成、旧版和普通任务', t => {
  const { db, lead, read } = fixture(t);
  for (const changes of [
    ...['review','hold','cancel','cancelled','done','retry'].map(state => ({ state })),
    { origin: 'legacy' }, { change: 'cancel' }, { cancelledAt: at }, { title: '已取消到访' },
    { kind: 'paper', title: '发送资料' }, { title: '发消息邀请到访' }, { title: '日常跟进' },
    { kind: 'check', actionType: 'internal_verify', title: '核对资料' },
    { kind: 'call', title: '以后再跟进', start: null }, { origin: 'evidence', sourceId: 'gone' },
  ]) {
    savePlans(db, [{ ...plan, ...changes }]);
    assert.deepEqual(read(), empty, JSON.stringify(changes));
  }
  for (const changes of [{}, { title: '到访', start: null }, { kind: 'call', title: '约定回电' }]) {
    savePlans(db, [{ ...plan, ...changes }]);
    const result = read();
    assert.equal(result.hasConfirmedAppointment, true);
    assert.equal(result.hasUploadedEvidence, false);
    assert.equal(result.appointmentLabel, '已确认预约');
    assert.match(result.evidenceDigest, /^[a-f0-9]{64}$/);
  }
  lead.crmV2 = { contactRestricted: true };
  assert.deepEqual(read(), empty);
});

test('未初始化材料表时仍可投影独立保存的预约', t => {
  const { db, read } = fixture(t, false);
  ensureSchema(db);
  savePlans(db, [plan]);
  assert.equal(read().hasConfirmedAppointment, true);
  savePlans(db, []);
  assert.deepEqual(read(), empty);
});

test('预约摘要包含所有有效计划的版本，与存放顺序和文档版本无关', t => {
  const { db, read } = fixture(t);
  const other = { ...plan, id: 'p2' };
  savePlans(db, [plan]);
  const first = read();
  savePlans(db, [plan, other]);
  const both = read();
  assert.notEqual(first.evidenceDigest, both.evidenceDigest);
  savePlans(db, [other, plan]);
  assert.deepEqual(read(), both);
  savePlans(db, [{ ...other, version: 2 }, plan]);
  assert.notEqual(read().evidenceDigest, both.evidenceDigest);
  savePlans(db, [{ ...other, state: 'cancel' }, plan]);
  assert.deepEqual(read(), first);
});

test('客户本人已确认的需求、产品关注、报价询问及人工采纳，按事实版本解锁', t => {
  const { db, read, lead } = fixture(t);
  for (const changes of [{}, { field: 'focus', value: '招生产品' }, { field: 'inquiry', value: '怎么收费' },
    { confirmed: 0, decision: 'accept' }, { speaker: 'MD 转述', detail: { location: { side: '客户方', primary: true } } }]) {
    fact(db, changes);
    const result = read();
    assert.equal(result.hasClearProposalSignal, true);
    assert.equal(result.hasUploadedEvidence, false);
    assert.ok(result.proposalLabel);
    assert.match(result.evidenceDigest, /^[a-f0-9]{64}$/);
    db.exec("UPDATE customer_facts SET source_version='v2'");
    assert.notEqual(read().evidenceDigest, result.evidenceDigest);
    assert.deepEqual(read({ lead: { ...lead, nonTarget: true } }), empty);
    assert.deepEqual(read({ lead: { ...lead, crmV2: { nonTarget: true } } }), empty);
    db.exec("UPDATE customer_facts SET status='revoked'");
    assert.deepEqual(read(), empty);
    db.exec('DELETE FROM customer_facts');
  }
});

test('待定、拒绝、撤回、非本人、寒暄和无关画像均不产生方案信号', t => {
  const { db, read } = fixture(t);
  const invalid = [
    ...['candidate','rejected','withdrawn','superseded','revoked'].map(status => ({ status })),
    { confirmed: 0 }, { decision: 'reject' }, { detail: { action: 'withdraw' } },
    ...['销售','销售转述','未知','说话人待核对','客户方其他人','MD 转述'].map(speaker => ({ speaker, decision: 'accept' })),
    { value: '你好，老师！' }, { quote: '您好！👋' }, { field: 'company' }, { field: 'agreement' },
    { field: 'concerns', value: '时间不便' }, { value: '不需要方案' },
  ];
  invalid.forEach((row, i) => fact(db, { ...row, id: 'bad' + i }));
  assert.deepEqual(read(), empty);
});

test('多条有效事实按 ID 和版本参与摘要，待核事实不解锁，撤回后恢复原摘要', t => {
  const { db, read } = fixture(t);
  fact(db);
  const first = read();
  fact(db, { id: 'f2', confirmed: 0, field: 'inquiry', value: '报价', quote: '请发报价' });
  assert.deepEqual(read(), first);
  db.exec("UPDATE customer_facts SET decision='accept',changed=2 WHERE id='f2'");
  const both = read();
  assert.notEqual(both.evidenceDigest, first.evidenceDigest);
  db.exec("UPDATE customer_facts SET status='superseded' WHERE id='f2'");
  assert.deepEqual(read(), first);
});

test('同 ID 跨租户、跨企业、跨客户材料与计划隔离，lead 归属冲突不读事件', t => {
  const { db, read, lead } = fixture(t);
  for (const i of [0,1,2]) {
    const keys = scope.with(i, 'other');
    fact(db, { keys });
    savePlans(db, [plan], keys);
    speaker(db, 1, {}, keys);
  }
  markdown(db);
  audio(db, 'other', { corpId: 'other' });
  audio(db, 'wrong', { customerId: 'other' });
  assert.deepEqual(read(), empty);
  lead.events.push(note);
  assert.deepEqual(read({ corpId: 'other' }), empty);
  assert.deepEqual(read({ tenantKey: 'other' }), empty);
});

test('SQLite authorizer 只放行公开材料和计划的只读查询，返回值无原文', t => {
  const f = fixture(t);
  const { db, read, lead } = f;
  for (const [, , add] of materials) add(f);
  fact(db);
  savePlans(db, [plan]);
  const before = structuredClone(lead);
  const allowed = new Set(['sqlite_master','sqlite_schema','json_each','pragma_table_info','documents',
    'confirmed_screenshot_batches','evidence_messages','phone_recordings','audio_transcript_versions',
    'transcript_materials','speaker_reviews','customer_facts']);
  const denied = [], reads = new Set();
  db.setAuthorizer((action, table, column) => {
    if (action === constants.SQLITE_READ && allowed.has(table)) {
      reads.add(table);
      return constants.SQLITE_OK;
    }
    if ([constants.SQLITE_SELECT, constants.SQLITE_FUNCTION].includes(action) ||
        (action === constants.SQLITE_PRAGMA && table === 'table_info' && column === 'evidence_messages'))
      return constants.SQLITE_OK;
    denied.push([action,table,column]);
    return constants.SQLITE_DENY;
  });
  try {
    const result = read();
    assert.deepEqual(result.uploadedSources, { screenshots: 1, recordings: 1, markdowns: 1, notes: 2 });
    assert.ok(result.hasConfirmedAppointment && result.hasClearProposalSignal);
    assert.doesNotMatch(JSON.stringify(result), /合成保密内容|我需要招生方案/);
    assert.deepEqual(read(), result);
  } finally {
    db.setAuthorizer(null);
  }
  assert.deepEqual(denied, []);
  for (const table of ['customer_facts','documents','confirmed_screenshot_batches','phone_recordings','speaker_reviews'])
    assert.ok(reads.has(table), table);
  assert.deepEqual(lead, before);
});
