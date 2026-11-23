import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLocalWeComChats } from '../sales-inbox/local-wecom-chats.mjs';
import { createChatWorkspace } from '../sales-inbox/chat-workspace.mjs';
import { createGradeSuggestions } from '../sales-inbox/sales-grading.mjs';
import { businessDate, createSalesDaily, salesCustomerCard } from '../sales-inbox/sales-daily.mjs';
import { createCustomerMaster } from '../sales-inbox/customer-master.mjs';
import { makePersonnelPreview } from '../sales-inbox/personnel-preview.mjs';
import { createDesktopOnboarding } from '../sales-inbox/setup/employee-harness/local-onboarding.mjs';
import { digest } from '../sales-inbox/setup/employee-harness/archive-onboarding.mjs';
import { runCollection } from '../sales-inbox/setup/employee-harness/chat-sync.mjs';

const day = '2026-11-18';
const at = day + 'T02:00:00Z';
const actor = { tenant: 'tenant-fixture', employee: 'employee-one', owner: 'employee-one', name: '模拟销售' };
const request = body => new Request('http://127.0.0.1/sales/team-api/local-wecom-onboarding', body
  ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});

function fixture(archiveHome) {
  mkdirSync(join(archiveHome, 'serverData'), { recursive: true });
  const db = new DatabaseSync(join(archiveHome, 'serverData', 'archive.db'));
  db.exec(`
    CREATE TABLE collection_batches (batch_id TEXT PRIMARY KEY, source_instance_id TEXT, collected_at TEXT, status TEXT);
    CREATE TABLE conversations (conversation_id TEXT, display_name TEXT, conversation_type TEXT);
    CREATE TABLE participants (participant_id TEXT, display_name TEXT, participant_kind TEXT, metadata_json TEXT);
    CREATE TABLE messages (stable_message_id TEXT, source_instance_id TEXT, conversation_id TEXT,
      sender_id TEXT, sent_at TEXT, direction TEXT, message_type TEXT, body_text TEXT);
    INSERT INTO collection_batches VALUES ('old-batch', 'old-account', '2026-11-15', 'completed');
    INSERT INTO participants VALUES ('me', '模拟工作账号', NULL, '{"organization":"测试企业"}'),
       ('external-a', '同名客户', 'external_contact', NULL), ('external-b', '同名客户', 'external_contact', NULL),
       ('employee', '模拟同事', 'internal', NULL), ('unknown', '待核销售会话', NULL, NULL);
    INSERT INTO conversations VALUES ('thread1', '同名客户', 'direct'), ('thread2', '同名客户', 'direct'),
       ('thread3', '模拟同事', 'direct'), ('thread4', '待核销售会话', 'direct'),
       ('group', '群聊', 'group'), ('history', '旧账号聊天', 'direct');
  `);
  const insert = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const [thread, sender] of [['thread1', 'external-a'], ['thread2', 'external-b'],
    ['thread3', 'employee'], ['thread4', 'unknown'], ['group', 'external-b']]) {
    insert.run(thread + '-in', 'active-account', thread, sender, at, 'incoming', 'text', '我想确认销售工作台需求。');
  }
  insert.run('thread1-out', 'active-account', 'thread1', 'me', at, 'outgoing', 'text', '约时间核对。');
  insert.run('thread1-out-second', 'active-account', 'thread1', 'me', at, 'outgoing', 'text', '约时间核对。');
  insert.run('old', 'old-account', 'history', 'external-b', at, 'incoming', 'text', '历史账号内容');
  return db;
}

test('first read, explicit source consent, stable customer and message import, and shared evidence', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-onboarding-'));
  const archiveHome = join(folder, 'client');
  const db = fixture(archiveHome);
  const store = createLocalWeComChats(folder);
  const owned = owner => store.importedLeads().filter(lead => lead.owner.id === owner);
  let collection = 0;
  let loseReply = true;
  let teamWrites = 0;
  const create = () => createDesktopOnboarding({
    archiveHome, checkClient: () => {}, chooseDirectory: () => undefined,
    collect() { db.prepare('INSERT INTO collection_batches VALUES (?, ?, ?, ?)').run('batch-' + ++collection,
      'active-account', new Date().toISOString(), 'completed'); },
  });
  let bridge = create();
  async function callTeam(body) {
    if (body) teamWrites++;
    const answer = await store.onboard(request(body), actor, owned);
    const receipt = await answer.json();
    if (!answer.ok) throw Object.assign(new Error(receipt.error), { status: answer.status });
    if (body?.action === 'batch' && loseReply) { loseReply = false; throw new Error('fixture lost response after commit'); }
    return receipt;
  }
  const click = (command, params = {}) => bridge({ account: { person: { id: actor.employee }, leads: owned(actor.owner) },
    command, params, callTeam });
  const preview = await click('read');
  assert.equal(teamWrites, 0);
  assert.deepEqual(owned(actor.owner), []);
  assert.equal(preview.sources.length, 1);
  assert.equal(preview.sources[0].label, '模拟工作账号');
  assert.equal(preview.sources[0].customers, 2);
  assert.equal(preview.sources[0].unknown.length, 1);
  const source = preview.sources[0].key;
  const partial = await click('confirm', { source });
  assert.equal(partial.receipt.failures.length, 1);
  assert.equal(partial.resumable, true);
  assert.equal(owned(actor.owner).length, 1);
  bridge = create();
  const first = await click('resume');
  assert.equal(first.receipt.newCustomers, 2);
  assert.equal(first.receipt.newMessages, 4);
  assert.equal(first.resumable, false);
  assert.equal(first.sources[0].unknown.length, 1);
  const leads = owned(actor.owner);
  const lead = leads.find(item => store.summary(item).count === 3);
  assert.ok(lead);
  assert.equal(lead.enteredAt, null);
  assert.equal(salesCustomerCard(lead, store.summary(lead).firstOutgoingAt).queueStatus, 'following');

  const workspace = createChatWorkspace({ folder, archivePath: join(folder, 'unavailable.db'), loadLeads: () => leads, localWeCom: store });
  assert.equal(workspace.readMessages(lead).length, 3);
  const view = await workspace(new Request('http://127.0.0.1/sales/team-api/chat?lead=' + lead.id), actor.owner);
  assert.equal((await view.json()).active.messages.length, 3);
  const grading = createGradeSuggestions({ file: join(folder, 'grades.json'), readMessages: workspace.readMessages });
  assert.equal(grading.inspect(lead).messageCount, 3);
  const daily = day => makePersonnelPreview(leads, [lead.owner], { date: day, today: '2026-11-23', dateFor: businessDate,
    reviewRecords: {}, readMessages: workspace.readMessages });
  assert.equal(daily(day).totals.communicationPending, 2);
  assert.equal(daily(day).totals.communicationConfirmed, 0);
  assert.equal(daily('2026-11-23').totals.wechatAdded, 0);
  assert.equal(daily('2026-11-23').totals.communicationPending, 0);
  store.saveImportedLeads([{ ...lead, grade: 'A', nextStep: '手工跟进' }]);
  db.prepare('UPDATE participants SET display_name = ? WHERE participant_id = ?').run('改过备注', 'external-a');
  db.prepare('UPDATE messages SET body_text = ? WHERE stable_message_id = ?').run('调整后的消息', 'thread1-in');
  const second = await click('sync');
  assert.equal(second.receipt.newCustomers, 0);
  assert.equal(second.receipt.updatedCustomers, 1);
  assert.equal(second.receipt.existingMessages, 4);
  assert.equal(second.receipt.revisedMessages, 1);
  const updated = owned(actor.owner).find(item => item.id === lead.id);
  assert.equal(updated.name, '改过备注');
  assert.equal(updated.grade, 'A');
  assert.equal(updated.nextStep, '手工跟进');
  const blocked = await store.onboard(request({ action: 'confirm', source }), { ...actor, employee: 'other', owner: 'other' }, owned);
  assert.equal(blocked.status, 409);
  const recognized = await click('recognize', { conversations: [second.sources[0].unknown[0].conversation] });
  assert.equal(recognized.receipt.newCustomers, 1);
  assert.equal(owned(actor.owner).length, 3);
  db.close();
});

test('old conversation mapping is kept and batch ownership comes from the signed-in employee', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-onboarding-legacy-'));
  const store = createLocalWeComChats(folder);
  const lead = { id: 'existing-lead', name: '手工客户名', owner: { id: actor.owner }, wecom: { externalId: 'verified' },
    grade: 'B', nextStep: '下周回访', events: [{ type: 'follow' }] };
  const oldScope = digest(['archive-source', 'conversation']);
  const message = { id: digest(['archive-source', 'message']), direction: 'incoming', at, text: '客户问题' };
  const owned = id => id === actor.owner ? [lead] : [];
  assert.equal((await store.receive(request({ leadId: lead.id, source: oldScope, messages: [message] }), actor.owner, owned)).status, 200);
  const source = 'a'.repeat(64);
  const batch = { action: 'batch', source, legacy: oldScope, batch: 'b'.repeat(64),
    conversation: 'c'.repeat(64), owner: 'other', kind: 'external', messages: [message] };
  assert.equal((await store.onboard(request(batch), actor, owned)).status, 409);
  await store.onboard(request({ action: 'confirm', source }), actor, owned);
  const result = await (await store.onboard(request(batch), actor, owned)).json();
  assert.equal(result.customerId, lead.id);
  assert.equal(result.newCustomers, 0);
  assert.equal(result.existingMessages, 1);
  assert.equal(store.summary(lead).count, 1);
  assert.equal(lead.grade, 'B');
  assert.equal(lead.nextStep, '下周回访');
  assert.deepEqual(store.importedLeads(), []);
  const nextSource = 'd'.repeat(64);
  await store.onboard(request({ action: 'confirm', source: nextSource }), actor, owned);
  assert.equal((await store.onboard(request(batch), actor, owned)).status, 409);
  assert.equal(store.summary(lead).count, 1);
});

test('unclassified 0.0.18 conversations require one employee review before importing', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-onboarding-real-shape-'));
  const archiveHome = join(folder, 'client');
  const db = fixture(archiveHome);
  db.exec(`UPDATE participants SET participant_kind = NULL
    WHERE participant_id IN ('external-a', 'external-b');
    UPDATE participants SET metadata_json = '{"organization":"单聊对方"}'
    WHERE participant_id = 'external-a';`);
  const store = createLocalWeComChats(folder);
  const owned = owner => store.importedLeads().filter(lead => lead.owner.id === owner);
  let sequence = 0;
  const bridge = createDesktopOnboarding({ archiveHome, checkClient() {},
    collect() { db.prepare('INSERT INTO collection_batches VALUES (?, ?, ?, ?)').run('batch-' + ++sequence,
      'active-account', new Date().toISOString(), 'completed'); } });
  const click = (command, params = {}) => bridge({
    account: { person: { id: actor.employee }, leads: [] }, command, params,
    async callTeam(body) {
      const response = await store.onboard(request(body), actor, owned);
      assert.equal(response.status, 200);
      return response.json();
    },
  });
  const read = await click('read');
  assert.equal(read.sources[0].customers, 0);
  const state = await click('confirm', { source: read.sources[0].key });
  assert.equal(state.phase, 'review-needed');
  assert.equal(state.imported, false);
  assert.equal(store.importedLeads().length, 0);
  const completed = await click('recognize', { conversations: [state.sources[0].unknown[0].conversation] });
  assert.equal(completed.imported, true);
  assert.equal(completed.receipt.newCustomers, 1);
  const repeated = await click('sync');
  assert.equal(repeated.receipt.newCustomers, 0);
  assert.equal(store.importedLeads().length, 1);
  db.close();
});

test('the collection deadline starts before POST and aborts a waiting request', async () => {
  const timer = new AbortController();
  let calls = 0;
  const task = runCollection('fixture-token', 180000, undefined, {
    signal: timer.signal,
    call(path, _token, { method, signal }) {
      assert.equal(method, 'POST');
      assert.match(path, /\/collections\/local\?/);
      calls++;
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  timer.abort();
  await assert.rejects(task, { code: 'COLLECTION_TIMEOUT', status: 504 });
  assert.equal(calls, 1);
});

test('reopening tracks the running task and distinguishes a timed-out wait from collector completion', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-onboarding-window-'));
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let calls = 0;
  let collectorRunning = true;
  const create = () => createDesktopOnboarding({ archiveHome: folder, checkClient() {},
    async collect() { calls++; started.resolve(); return finish.promise; },
    collectionProgress: () => ({ running: collectorRunning }),
  });
  let bridge = create();
  const click = command => bridge({ account: { person: { id: actor.employee } }, command, params: {},
    callTeam: async () => ({ source: null }),
  });
  const first = click('read');
  await started.promise;
  assert.equal((await click('status')).phase, 'collecting');
  assert.equal((await click('read')).phase, 'collecting');
  assert.equal(calls, 1);
  finish.reject(Object.assign(new Error('等待超时'), { code: 'COLLECTION_TIMEOUT' }));
  assert.equal((await first).phase, 'collector-unknown');
  bridge = create();
  assert.equal((await click('status')).phase, 'collector-running');
  assert.equal((await click('read')).phase, 'collector-running');
  assert.equal(calls, 1);
  collectorRunning = false;
  assert.equal((await click('status')).phase, 'collector-ended');
});

test('a revised stable chat replaces its legacy mirror in the card, plan response and Feishu projection', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-canonical-facts-'));
  const person = { id: actor.owner, name: actor.name };
  const lead = { id: 'customer-facts', name: '测试客户', owner: person,
    stage: '待首联', events: [], wecom: { externalId: 'fixture-external' }, grade: 'B',
    profile: { chats: [{ at, from: '客户', text: '预算五万' }, { at, from: '客户', text: '另一条同秒消息' }] },
  };
  let leads = [lead];
  const store = createLocalWeComChats(folder);
  const owned = owner => leads.filter(item => item.owner.id === owner);
  const source = digest('facts-source');
  const message = { id: digest('facts-message'), at, direction: 'incoming', text: '预算五万' };
  const outgoing = { id: digest('facts-outgoing'), at, direction: 'outgoing', text: '已知悉' };
  assert.equal((await store.receive(request({ leadId: lead.id, source, messages: [message, outgoing] }), actor.owner, owned)).status, 200);
  const workspace = createChatWorkspace({ folder, archivePath: join(folder, 'missing.db'), loadLeads: () => leads, localWeCom: store });
  const original = workspace.customerFacts(lead);
  assert.equal(original.count, 3);
  assert.equal((await store.receive(request({ leadId: lead.id, source,
    messages: [{ ...message, text: '预算尚未批准' }] }), actor.owner, owned)).status, 200);
  const current = workspace.customerFacts(lead);
  assert.equal(current.count, 3);
  assert.notEqual(current.version, original.version);
  assert.deepEqual(current.recent.map(item => item.text).sort(), ['另一条同秒消息', '已知悉', '预算尚未批准'].sort());

  const projection = item => salesCustomerCard(item, workspace.customerFacts(item));
  assert.equal(projection(lead).queueStatus, 'following');
  const master = createCustomerMaster({ file: join(folder, 'master.json'), table: 'test-table',
    url: 'https://example.test', loadLead: () => leads[0], loadPortrait: () => null, loadSuggestion: () => null,
    dateFor: businessDate, readMessages: workspace.readMessages,
    callFeishu: () => assert.fail('No remote writes during projection test'),
  });
  assert.equal(master.view(lead).stage, '已跟进');
  assert.equal(master.view(lead).history.filter(item => item.type === '企微聊天').length, 3);
  assert.ok(master.view(lead).history.some(item => item.detail === '预算尚未批准'));
  const daily = createSalesDaily({ loadLeads: () => leads, saveLeads: value => { leads = value; },
    peopleFor: () => [person], includeLead: () => true, projectCustomer: projection });
  const saved = await daily(new Request('http://127.0.0.1/sales/team-api/daily', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      action: 'plan', id: lead.id, grade: 'B', nextAt: '2026-11-25', nextStep: '确认预算流程',
    }) }), actor.owner);
  assert.equal(saved.status, 200);
  const result = (await saved.json()).lead;
  assert.equal(result.queueStatus, 'following');
  assert.equal(result.chatFacts.count, 3);
  assert.equal(result.nextStep, '确认预算流程');
  assert.equal(leads[0].chatFacts, undefined);
});
