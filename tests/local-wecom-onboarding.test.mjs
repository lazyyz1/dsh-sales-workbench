import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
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
import { digest, discoverArchiveAccounts } from '../sales-inbox/setup/employee-harness/archive-onboarding.mjs';
import { runCollection } from '../sales-inbox/setup/employee-harness/chat-sync.mjs';

const day = '2026-11-18';
const at = day + 'T02:00:00Z';
const actor = { tenant: 'tenant-fixture', employee: 'employee-one', owner: 'employee-one', name: '模拟销售' };
const request = body => new Request('http://127.0.0.1/sales/team-api/local-wecom-onboarding', body
  ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});

async function customerClaims(store, body) {
  const req = new Request('http://127.0.0.1/sales/team-api/customer-claims', body
    ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const response = await store.claims(req, actor, () => store.importedLeads());
  assert.equal(response.status, 200);
  return response.json();
}

async function createClaimCustomer(store, claim) {
  const receipt = await customerClaims(store, { action: 'create', id: claim.id, reason: '已核对，模拟企微接口无此客户' });
  assert.equal(receipt.ok, true);
  assert.ok(store.importedLeads().some(lead => lead.id === receipt.customerId));
}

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
  const store = createLocalWeComChats(folder, { corpId: () => 'wwFixture' });
  const owned = owner => store.importedLeads().filter(lead => lead.owner.id === owner);
  let collection = 0;
  let loseReply = true;
  let lostReceipt;
  let teamWrites = 0;
  const create = () => createDesktopOnboarding({
    archiveHome, checkClient: () => {}, discoverAccounts: () => [{ id: 'active-account', directory: archiveHome }],
    collect() { db.prepare('INSERT INTO collection_batches VALUES (?, ?, ?, ?)').run('batch-' + ++collection,
      'active-account', new Date().toISOString(), 'completed'); },
  });
  let bridge = create();
  async function callTeam(body) {
    if (body) teamWrites++;
    const answer = await store.onboard(request(body), actor, owned);
    const receipt = await answer.json();
    if (!answer.ok) throw Object.assign(new Error(receipt.error), { status: answer.status });
    if (body?.action === 'batch' && loseReply) {
      loseReply = false;
      lostReceipt = receipt;
      throw new Error('fixture lost response after commit');
    }
    return receipt;
  }
  const click = (command, params = {}) => bridge({ account: { person: { id: actor.employee }, leads: owned(actor.owner) },
    command, params, callTeam });
  const preview = await click('read-account', { accountId: 'active-account' });
  assert.equal(teamWrites, 0);
  assert.deepEqual(owned(actor.owner), []);
  assert.equal(preview.sources.length, 1);
  assert.equal(preview.sources[0].label, '模拟工作账号');
  assert.equal(preview.sources[0].customers, 2);
  assert.equal(preview.sources[0].unknown.length, 1);
  const source = preview.sources[0].key;
  const pending = await click('confirm', { source });
  assert.equal(pending.receipt.pendingClaim, 2);
  assert.equal(pending.receipt.newMessages, 0);
  const { claims: partialClaims } = await customerClaims(store);
  await createClaimCustomer(store, partialClaims[0]);
  const partial = await click('resume');
  assert.equal(partial.receipt.failures.length, 1);
  assert.equal(partial.resumable, true);
  assert.equal(lostReceipt.newCustomers, 0);
  assert.ok(lostReceipt.customerId);
  assert.equal(owned(actor.owner).length, 1);
  bridge = create();
  const first = await click('resume');
  assert.equal(first.receipt.newCustomers, 0);
  assert.equal(first.receipt.pendingClaim, 1);
  assert.equal(first.receipt.newMessages, lostReceipt.newMessages);
  assert.equal(first.resumable, false);
  assert.equal(first.sources[0].unknown.length, 1);
  const { claims: resumedClaims } = await customerClaims(store);
  assert.equal(resumedClaims.length, 1);
  assert.equal(owned(actor.owner).length, 1);
  await createClaimCustomer(store, resumedClaims[0]);
  assert.equal((await click('resume')).receipt.newMessages, 4);
  const leads = owned(actor.owner);
  assert.equal(leads.length, 2);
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
  assert.equal(second.receipt.pendingClaim, 0);
  assert.equal(owned(actor.owner).length, 2);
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
  assert.equal(recognized.receipt.newCustomers, 0);
  assert.equal(recognized.receipt.pendingClaim, 1);
  assert.equal(owned(actor.owner).length, 2);
  const { claims: recognizedClaims } = await customerClaims(store);
  assert.equal(recognizedClaims.length, 1);
  await createClaimCustomer(store, recognizedClaims[0]);
  assert.equal(owned(actor.owner).length, 3);
  db.close();
});

test('the local account picker reads only the selected account and rejects mixed collection results', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-account-picker-'));
  const archiveHome = join(folder, 'archive');
  const db = fixture(archiveHome);
  const work = join(folder, 'WXWork');
  for (const account of [['A', 'Data'], ['B', 'Data'], ['B', 'Backup', 'Old', 'Data']]) {
    const directory = join(work, ...account);
    mkdirSync(directory, { recursive: true });
    for (const name of ['message.db', 'user.db', 'session.db']) writeFileSync(join(directory, name), '');
  }
  const scan = () => discoverArchiveAccounts(archiveHome, [work, join(work, 'B')]);
  const accounts = scan();
  assert.equal(accounts.length, 2);
  const first = accounts.find(item => item.directory.endsWith(join('A', 'Data')));
  const second = accounts.find(item => item.directory.endsWith(join('B', 'Data')));
  assert.ok(first && second && first.code !== second.code);
  db.prepare('UPDATE messages SET source_instance_id = ? WHERE source_instance_id = ?').run(first.id, 'active-account');
  db.prepare('UPDATE messages SET source_instance_id = ? WHERE source_instance_id = ?').run(second.id, 'old-account');
  db.prepare('UPDATE collection_batches SET source_instance_id = ? WHERE batch_id = ?').run(second.id, 'old-batch');
  const store = createLocalWeComChats(folder, { corpId: () => 'wwFixture' });
  const owned = owner => store.importedLeads().filter(lead => lead.owner.id === owner);
  const collected = [];
  const writes = [];
  let firstIdentityAvailable = false;
  let mixed = false;
  let includeSecond = true;
  const bridge = createDesktopOnboarding({
    archiveHome, checkClient() {},
    discoverAccounts: () => scan().filter(item => includeSecond || item.id !== second.id).map(item =>
      item.id === first.id && !firstIdentityAvailable ? { ...item, label: '本机企微账号', organization: '' } : item),
    collect(directory) {
      const choice = accounts.find(item => item.directory === directory);
      assert.ok(choice);
      collected.push(choice.id);
      const insert = db.prepare('INSERT INTO collection_batches VALUES (?, ?, ?, ?)');
      insert.run('chosen-' + collected.length, choice.id, at, 'completed');
      if (mixed) insert.run('unexpected-' + collected.length, choice.id === first.id ? second.id : first.id, at, 'completed');
      if (choice.id === first.id && !mixed) firstIdentityAvailable = true;
    },
  });
  const click = (command, params = {}, identity = actor) => bridge({
    command, params, account: { person: { id: identity.employee }, leads: owned(identity.owner) },
    async callTeam(body) {
      if (body) writes.push(body);
      const response = await store.onboard(request(body), identity, owned);
      const result = await response.json();
      if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
      return result;
    },
  });
  const list = await click('list-accounts');
  assert.equal(list.availableAccounts.length, 2);
  assert.equal(list.availableAccounts.find(item => item.id === first.id).needsIdentity, true);
  assert.ok(list.availableAccounts.every(item => !('directory' in item)));
  await assert.rejects(click('read-account', { accountId: first.directory }), { status: 409 });
  await assert.rejects(click('name-account', { accountId: second.id, name: '模拟姓名', company: '测试企业' }), { status: 409 });
  assert.deepEqual(collected, []);
  assert.deepEqual(writes, []);

  mixed = true;
  await assert.rejects(click('read-account', { accountId: first.id }), /未同步/);
  await assert.rejects(click('identify-account', { accountId: second.id }), /未能核对/);
  assert.equal((await click('list-accounts')).availableAccounts.find(item => item.id === second.id).canName, false);
  assert.deepEqual(writes, []);
  assert.equal((await click('status')).sources.length, 0);
  mixed = false;
  const named = await click('identify-account', { accountId: first.id });
  const firstProfile = named.availableAccounts.find(item => item.id === first.id);
  assert.equal(firstProfile.label, '模拟工作账号');
  assert.equal(firstProfile.organization, '测试企业');
  assert.equal(firstProfile.needsIdentity, false);
  assert.equal(named.sources.length, 0);
  assert.equal(named.active, null);
  const prepared = await click('read-account', { accountId: first.id });
  assert.equal(prepared.phase, 'awaiting-confirmation');
  assert.equal(collected.length, 3);
  const incomplete = await click('identify-account', { accountId: second.id });
  assert.equal(incomplete.availableAccounts.find(item => item.id === second.id).canName, true);
  await assert.rejects(click('name-account', { accountId: first.id, name: '不应覆盖', company: '错误公司' }), { status: 409 });
  await click('name-account', { accountId: second.id, name: '模拟第二账号', company: '另一家公司' });
  const secondProfile = (await click('list-accounts')).availableAccounts.find(item => item.id === second.id);
  assert.equal(secondProfile.label, '模拟第二账号');
  assert.equal(secondProfile.organization, '另一家公司');
  assert.equal(secondProfile.userNamed, true);
  assert.deepEqual(writes, []);
  const a = (await click('read-account', { accountId: first.id })).sources[0];
  assert.deepEqual(writes, []);
  const aImport = await click('confirm', { source: a.key });
  assert.equal(aImport.receipt.pendingClaim, 2);
  assert.equal(aImport.receipt.newCustomers, 0);
  assert.equal(owned(actor.owner).length, 0);
  const { claims: aClaims } = await customerClaims(store);
  assert.equal(aClaims.length, 2);
  for (const claim of aClaims) await createClaimCustomer(store, claim);
  assert.equal(owned(actor.owner).length, 2);
  assert.ok(writes.every(item => item.source === a.key));

  const b = (await click('read-account', { accountId: second.id })).sources[0];
  assert.equal(b.label, '模拟第二账号');
  assert.equal(b.organization, '另一家公司');
  await assert.rejects(click('confirm', { source: a.key }), { status: 409 });
  assert.notEqual(a.key, b.key);
  const bImport = await click('confirm', { source: b.key });
  assert.equal(bImport.receipt.pendingClaim, 1);
  assert.equal(bImport.receipt.newCustomers, 0);
  assert.equal(owned(actor.owner).length, 2);
  const { claims: bClaims } = await customerClaims(store);
  assert.equal(bClaims.length, 1);
  await createClaimCustomer(store, bClaims[0]);
  assert.equal(owned(actor.owner).length, 3);
  const repeated = await click('sync');
  assert.equal(repeated.receipt.pendingClaim, 0);
  assert.equal(repeated.receipt.newCustomers, 0);
  assert.deepEqual(collected, [first.id, second.id, first.id, second.id, first.id, second.id, second.id]);
  assert.equal(owned(actor.owner).length, 3);
  const bMessages = writes.filter(item => item.source === b.key && item.action === 'batch').flatMap(item => item.messages);
  assert.deepEqual(new Set(bMessages.map(item => item.text)), new Set(['历史账号内容']));

  const other = { ...actor, employee: 'employee-two', owner: 'employee-two' };
  const next = (await click('read-account', { accountId: first.id }, other)).sources[0];
  await assert.rejects(click('confirm', { source: next.key }, other), /另一名员工/);
  assert.deepEqual(owned(other.owner), []);

  includeSecond = false;
  const previousWrites = writes.length;
  const unmatched = await click('sync');
  assert.deepEqual(unmatched.availableAccounts.map(item => item.id), [first.id]);
  assert.equal(collected.length, 8);
  assert.equal(writes.length, previousWrites);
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
  const batch = { action: 'batch', collectorProtocolVersion: 2, source, legacy: oldScope, batch: 'b'.repeat(64),
    conversation: 'c'.repeat(64), owner: 'other', kind: 'external', messages: [message] };
  assert.equal((await store.onboard(request(batch), actor, owned)).status, 409);
  await store.onboard(request({ action: 'confirm', source }), actor, owned);
  const grant = await (await store.onboard(request({ action: 'identify', collectorProtocolVersion: 2, source,
    conversation: batch.conversation, legacy: oldScope }), actor, owned)).json();
  const result = await (await store.onboard(request({ ...batch, admission: grant.admission }), actor, owned)).json();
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
  const store = createLocalWeComChats(folder, { corpId: () => 'wwFixture' });
  const owned = owner => store.importedLeads().filter(lead => lead.owner.id === owner);
  let sequence = 0;
  const bridge = createDesktopOnboarding({ archiveHome, checkClient() {},
    discoverAccounts: () => [{ id: 'active-account', directory: archiveHome }],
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
  const read = await click('read-account', { accountId: 'active-account' });
  assert.equal(read.sources[0].customers, 0);
  const state = await click('confirm', { source: read.sources[0].key });
  assert.equal(state.phase, 'review-needed');
  assert.equal(state.imported, false);
  assert.equal(store.importedLeads().length, 0);
  assert.deepEqual((await customerClaims(store)).claims, []);
  const completed = await click('recognize', { conversations: [state.sources[0].unknown[0].conversation] });
  assert.equal(completed.imported, true);
  // 员工确认会话为外部后，同步只暂存待认领记录，客户由显式认领创建。
  assert.equal(completed.receipt.newCustomers, 0);
  assert.equal(completed.receipt.pendingClaim, 1);
  assert.equal(store.importedLeads().length, 0);
  const { claims } = await customerClaims(store);
  assert.equal(claims.length, 1);
  await createClaimCustomer(store, claims[0]);
  assert.equal(store.importedLeads().length, 1);
  const repeated = await click('sync');
  assert.equal(repeated.receipt.newCustomers, 0);
  assert.equal(repeated.receipt.pendingClaim, 0);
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
  const db = fixture(folder);
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let calls = 0;
  let collectorRunning = true;
  const create = () => createDesktopOnboarding({ archiveHome: folder, checkClient() {},
    discoverAccounts: () => [{ id: 'active-account', directory: folder }],
    async collect() { calls++; started.resolve(); return finish.promise; },
    collectionProgress: () => ({ running: collectorRunning }),
  });
  let bridge = create();
  const click = command => bridge({ account: { person: { id: actor.employee } }, command, params: { accountId: 'active-account' },
    callTeam: async payload => { assert.equal(payload, undefined); return { source: null }; },
  });
  const first = click('read-account');
  await started.promise;
  assert.equal((await click('status')).phase, 'collecting');
  assert.equal((await click('read-account')).phase, 'collecting');
  assert.equal(calls, 1);
  finish.reject(Object.assign(new Error('等待超时'), { code: 'COLLECTION_TIMEOUT' }));
  assert.equal((await first).phase, 'collector-unknown');
  bridge = create();
  assert.equal((await click('status')).phase, 'collector-running');
  assert.equal((await click('read-account')).phase, 'collector-running');
  assert.equal(calls, 1);
  collectorRunning = false;
  db.prepare('INSERT INTO collection_batches VALUES (?, ?, ?, ?)').run('late', 'active-account', at, 'completed');
  assert.equal((await click('status')).phase, 'collector-ready');
  assert.equal((await click('finish-read')).phase, 'awaiting-confirmation');
  assert.equal(calls, 1);
  assert.equal((await click('status')).phase, 'awaiting-confirmation');
  db.close();
});

test('employee onboarding opens WeCom and reads a single account without a folder or a second collection', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-onboarding-one-click-'));
  const db = fixture(folder);
  db.exec("UPDATE participants SET display_name = '', metadata_json = NULL WHERE participant_id = 'me'");
  const writes = [];
  let opened = false;
  let signedIn = false;
  let multiple = true;
  let collections = 0;
  const bridge = createDesktopOnboarding({
    archiveHome: folder, checkClient() { assert.ok(signedIn); },
    checkDevice: () => ({ installed: true, running: signedIn }),
    openClient() { opened = true; },
    discoverAccounts: () => [{ id: 'active-account', directory: folder },
      ...(multiple ? [{ id: 'other-account', directory: join(folder, 'other') }] : [])],
    collect(directory) {
      assert.equal(directory, folder);
      collections++;
      db.prepare('INSERT INTO collection_batches VALUES (?, ?, ?, ?)').run('one-click', 'active-account', at, 'completed');
    },
  });
  const click = (command, params) => bridge({ account: { person: { id: actor.employee } }, command, params,
    async callTeam(payload) { if (payload) writes.push(payload); return { source: null, newMessages: payload?.messages?.length ?? 0 }; },
  });
  assert.deepEqual((await click('connect')).device, { installed: true, running: false });
  assert.equal((await click('open-client')).clientOpened, true);
  assert.equal(opened, true);
  signedIn = true;
  assert.equal((await click('connect')).availableAccounts.length, 2);
  assert.equal(collections, 0);
  multiple = false;
  const preview = await click('connect');
  assert.equal(preview.phase, 'awaiting-confirmation');
  assert.equal(preview.sources[0].needsIdentity, true);
  assert.deepEqual(writes, []);
  const source = preview.sources[0].key;
  await assert.rejects(click('confirm', { source }), { status: 400 });
  assert.deepEqual(writes, []);
  const completed = await click('confirm', { source, name: '同事甲', company: '公司甲' });
  assert.equal(completed.active.label, '同事甲');
  assert.equal(collections, 1);
  assert.equal(writes[0].action, 'confirm');
  assert.ok(writes.every(payload => payload.source === source));
  db.close();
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
  const daily = createSalesDaily({ loadLeads: () => leads, updateLead: (id, update) => {
      const index = leads.findIndex(lead => lead.id === id);
      const saved = update(leads[index]);
      leads[index] = saved;
      return saved;
    },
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
