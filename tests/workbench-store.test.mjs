import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { apply } from '../sales-inbox/index.js';
import { createLocalWeComChats, openLocalWeComDatabase } from '../sales-inbox/local-wecom-chats.mjs';
import { initializeWorkbench, storeLead } from '../sales-inbox/store/index.mjs';
import { files } from '../sales-inbox/store/layout.mjs';
import { migrateJsonToSqlite } from '../sales-inbox/store/migrate.mjs';
import { connect } from '../sales-inbox/store/schema.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { migrateCustomerIdentity } from '../scripts/migrate-customer-identity.mjs';

const repo = new URL('../sales-inbox/store/index.mjs', import.meta.url).href;
const migration = new URL('../sales-inbox/store/migrate.mjs', import.meta.url).href;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const corp = 'wwFixture';
const at = '2026-10-18T00:00:00Z';
const owner = { id: 'sales-one', name: '销售甲' };
const customer = { id: weComCustomerId(corp, 'anchor'), owner, name: '客户甲',
  wecom: { corpId: corp, externalId: 'anchor' }, events: [], stage: '待首联' };
const imported = { ...customer, id: weComCustomerId(corp, 'imported'), name: '本机客户', localWeComImported: true };

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'workbench-sqlite-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function bytesAt(root, within = '') {
  return Object.fromEntries(readdirSync(join(root, within), { withFileTypes: true })
    .flatMap(entry => {
      const path = join(within, entry.name);
      return entry.isDirectory() ? Object.entries(bytesAt(root, path)) : [[path, readFileSync(join(root, path))]];
    }));
}

function runWorkers(folder, id, patches) {
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const results = patches.map(({ patch, expectedVersion }) => {
    const worker = new Worker(`
      import { parentPort, workerData } from 'node:worker_threads';
      import { workbenchFor } from ${JSON.stringify(repo)};
      const { folder, id, patch, expectedVersion, gate } = workerData;
      const db = workbenchFor(folder);
      parentPort.postMessage('ready');
      Atomics.wait(gate, 0, 0, 5000);
      try {
        const result = db.updateCustomer(id, current => ({ ...current, ...patch }), { expectedVersion });
        parentPort.postMessage({ version: result.version });
      } catch (error) { parentPort.postMessage({ status: error.status, message: error.message }); }
    `, { eval: true, workerData: { folder, id, patch, expectedVersion, gate } });
    return { worker, ready: new Promise((resolve, reject) => {
      worker.once('error', reject);
      worker.once('message', resolve);
    }) };
  });
  return (async () => {
    try {
      assert.deepEqual(await Promise.all(results.map(result => result.ready)), ['ready', 'ready']);
      const done = results.map(({ worker }) => new Promise((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
      }));
      Atomics.store(gate, 0, 1);
      Atomics.notify(gate, 0);
      return await Promise.all(done);
    } finally { await Promise.all(results.map(({ worker }) => worker.terminate())); }
  })();
}

test('concurrent customer edits keep both fields and reject a stale expected version with 409', async t => {
  const folder = fixture(t);
  const store = initializeWorkbench(folder);
  store.insertCustomer(customer);
  const writes = await runWorkers(folder, customer.id, [{ patch: { grade: 'A' } }, { patch: { nextStep: '复核报价' } }]);
  assert.deepEqual(writes.map(row => row.version).sort(), [2, 3]);
  assert.deepEqual(store.getCustomer(customer.id).body, { ...customer, grade: 'A', nextStep: '复核报价' });
  const expectedVersion = store.getCustomer(customer.id).version;
  const conflicting = await runWorkers(folder, customer.id, [{ expectedVersion, patch: { grade: 'B' } },
    { expectedVersion, patch: { grade: 'C' } }]);
  assert.equal(conflicting.filter(row => row.version === 4).length, 1);
  assert.equal(conflicting.filter(row => row.status === 409).length, 1);
  assert.equal(store.getCustomer(customer.id).body.grade, conflicting[0].version ? 'B' : 'C');
});

test('storeLead writes only its target row; documents and customer changes roll back together', t => {
  const store = initializeWorkbench(fixture(t));
  const other = { id: 'OTHER', owner: { id: 'another-owner' } };
  store.insertCustomer(customer);
  store.insertCustomer(other);
  const db = connect(store.filename);
  try {
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.ok(db.prepare('PRAGMA index_list(customers)').all().some(row => row.name === 'customers_owner'));
    db.exec(`CREATE TABLE writes(id);
      CREATE TRIGGER count_customer_changes AFTER UPDATE ON customers BEGIN INSERT INTO writes VALUES (NEW.id); END;`);
    assert.equal(storeLead(store, customer.id, lead => ({ ...lead, grade: 'B' })).grade, 'B');
    assert.deepEqual(db.prepare('SELECT id FROM writes').all().map(row => row.id), [customer.id]);
    assert.deepEqual(store.listCustomers({ ownerId: owner.id }).map(row => row.body), [{ ...customer, grade: 'B' }]);
    assert.equal(store.getCustomer(other.id).version, 1);
    const doc = store.doc('revisions');
    doc.set('one', { count: 1 });
    assert.throws(() => store.transaction(() => {
      doc.update('one', row => ({ count: row.count + 1 }));
      storeLead(store, customer.id, lead => ({ ...lead, grade: 'C' }));
      throw new Error('撤销整批');
    }), /撤销整批/);
    assert.deepEqual(doc.entries(), [['one', { count: 1 }]]);
    assert.equal(store.getCustomer(customer.id).body.grade, 'B');
    doc.update('one', row => ({ count: row.count + 1 }));
    assert.deepEqual(doc.get('one'), { count: 2 });
    doc.delete('one');
    assert.deepEqual(doc.entries(), []);
  } finally { db.close(); }
});

const allBusinessJson = {
  'leads.json': [customer],
  'lead.json': { id: 'OLD', note: '单客户旧档' },
  'sales-grade-suggestions.json': { [customer.id]: { suggestion: 'A' } },
  'communication-reviews.json': { ['2026-10-18|' + customer.id]: { decision: 'effective' } },
  'appointment-reviews.json': { ['2026-10-18|' + customer.id]: { acceptedAt: at } },
  'diagnosis-reviews.json': { ['2026-10-18|' + customer.id]: { completedOn: '2026-10-18' } },
  'customer-dossiers.json': { [customer.id]: { revision: 2 } },
  'customer-long-term-facts.json': { [customer.id]: { owner: owner.id, entries: {} } },
  'chat-workspace.json': { analyses: [], cases: [], bindings: [{ leadId: customer.id, chatKey: '["fixture","1"]' }] },
  'chat-product-notes.json': [{ title: '产品介绍', body: '产品资料' }],
  'customer-master-sync.json': { [customer.id]: { operation: { state: 'unknown' } } },
  'customer-dossier-sync.json': { [customer.id]: { receipt: { recordId: 'recFixture' } } },
  'personnel-feishu-sync.json': { ['2026-10-18|' + owner.id]: { receipt: { recordId: 'recDaily' } } },
  'sales-accounts.json': { [owner.id]: { member: { name: owner.name }, sessions: [] } },
  'sales-team-owner.json': { appId: 'app', tenantKey: 'tenant', openId: 'open' },
  'sales-wecom-login.json': { agentId: '1000003', required: true, redirectUrl: 'https://fixture.test/sales/wecom-return' },
  'customer-dossier-target.json': { table: 'tblFixture', rows: { [customer.id]: 'recFixture' }, autoGrade: true },
  'wecom-test-notices.json': { [customer.id]: { delivered: true } },
  'daily-feishu-simulation.json': [{ scenario: '历史演练' }],
  'feishu-manual-test.json': { recordedAt: at },
};

test('dry-run and apply migrate every business JSON with hashes and backups, preserving deployment files and idempotency', t => {
  const folder = fixture(t);
  assert.deepEqual(Object.keys(allBusinessJson).sort(), Object.keys(files).sort());
  for (const [name, value] of Object.entries(allBusinessJson)) {
    writeFileSync(join(folder, name), '\uFEFF' + JSON.stringify(value, null, 2) + '\r\n');
  }
  const retained = ['sales-team-access.json', 'sales-feishu-company.json', 'sales-local-chat-sources.json',
    'wecom-sync.config.json', 'wecom-sync.state.json'];
  for (const name of retained) writeFileSync(join(folder, name), '{ "配置": true }\r\n');
  const legacy = openLocalWeComDatabase(join(folder, 'employee-wecom-chats.sqlite'));
  try {
    legacy.prepare('INSERT INTO employee_chat_leads VALUES (?, ?, ?)').run(imported.id, owner.id, JSON.stringify(imported));
    legacy.prepare('INSERT INTO employee_chat_participants VALUES (?, ?, ?, ?, ?, ?)')
      .run('tenant', 'source', '12001', imported.id, 'migration', at);
  } finally { legacy.close(); }
  const original = bytesAt(folder);
  const script = new URL('../scripts/migrate-json-to-sqlite.mjs', import.meta.url);
  const preview = spawnSync(process.execPath, [join('scripts', basename(script.pathname)), '--data-dir', folder, '--dry-run'], { encoding: 'utf8' });
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(bytesAt(folder), original);
  const report = JSON.parse(preview.stdout);
  assert.equal(report.status, 'dry-run');
  assert.equal(report.files.length, Object.keys(allBusinessJson).length);
  for (const row of report.files) {
    assert.equal(row.namespace, files[row.file]);
    assert.equal(row.sha256, hash(original[row.file]));
    const count = row.file === 'leads.json' ? 1 :
      ['lead.json', 'chat-product-notes.json', 'daily-feishu-simulation.json', 'feishu-manual-test.json',
        'sales-team-owner.json', 'sales-wecom-login.json'].includes(row.file) ? 1 : Object.keys(allBusinessJson[row.file]).length;
    assert.equal(row.count, count);
  }
  const store = initializeWorkbench(folder);
  assert.equal(store.readOnly, false);
  assert.deepEqual(store.listCustomers().map(row => row.body), [customer, imported]);
  for (const [name, value] of Object.entries(allBusinessJson)) {
    assert.equal(existsSync(join(folder, name)), false);
    assert.deepEqual(readFileSync(join(folder, name + '.migrated')), original[name]);
    if (name !== 'leads.json') assert.deepEqual(store.readFile(name), value);
  }
  const [backup] = readdirSync(join(folder, 'workbench-backups'));
  assert.match(backup, /^\d{4}-\d\d-\d\dT/);
  for (const row of report.files) assert.deepEqual(readFileSync(join(folder, 'workbench-backups', backup, row.file)), original[row.file]);
  for (const name of [...retained, 'employee-wecom-chats.sqlite']) assert.deepEqual(readFileSync(join(folder, name)), original[name]);
  const db = new DatabaseSync(store.filename, { readOnly: true });
  try { assert.equal(db.prepare('SELECT lead FROM employee_chat_participants').get().lead, imported.id); }
  finally { db.close(); }
  const migrated = bytesAt(folder);
  assert.deepEqual(migrateJsonToSqlite(folder, { apply: true }), { status: 'completed', files: [] });
  assert.deepEqual(migrateJsonToSqlite(folder), { status: 'completed', files: [] });
  const reapplied = spawnSync(process.execPath, [join('scripts', basename(script.pathname)), '--data-dir', folder, '--apply'], { encoding: 'utf8' });
  assert.equal(reapplied.status, 0, reapplied.stderr);
  assert.deepEqual(JSON.parse(reapplied.stdout), { status: 'completed', files: [] });
  assert.deepEqual(migrateCustomerIdentity(folder, { apply: true }).counts, { verified: 0, matched: 0, pending: 0 });
  assert.deepEqual(bytesAt(folder), migrated);
});

test('mid-import failure rolls back SQLite and starts the plugin with the original JSON readable and writes blocked', async t => {
  const folder = fixture(t);
  writeFileSync(join(folder, 'leads.json'), '\uFEFF' + JSON.stringify([customer]) + '\r\n');
  writeFileSync(join(folder, 'sales-accounts.json'), '{}\n');
  const originals = bytesAt(folder);
  const source = openLocalWeComDatabase(join(folder, 'employee-wecom-chats.sqlite'));
  try { source.prepare('INSERT INTO employee_chat_leads VALUES (?, ?, ?)')
    .run(customer.id, owner.id, JSON.stringify(customer)); }
  finally { source.close(); }
  const previous = process.env.DSH_SALES_LAB_DATA;
  process.env.DSH_SALES_LAB_DATA = folder;
  t.after(() => {
    if (previous === undefined) delete process.env.DSH_SALES_LAB_DATA;
    else process.env.DSH_SALES_LAB_DATA = previous;
  });
  const messages = [];
  t.mock.method(console, 'error', (...parts) => messages.push(parts.join(' ')));
  const requests = new Map();
  const disposers = [];
  const scope = {
    connection: { requestRejection: () => null,
      fetch: { register: route => { requests.set(route.path, route); } } },
    effect(effect) { const disposer = effect(); if (typeof disposer === 'function') disposers.push(disposer); },
    webServer: { protocol: 'http:', register: () => () => {} },
    inject(_names, register) { register(this); },
  };
  apply(scope);
  t.after(() => disposers.forEach(dispose => dispose()));
  assert.match(messages[0], /SQLite 迁移失败.*只读/);
  const result = await requests.get('/api/sales/lead').fetch();
  assert.equal(result.status, 200);
  assert.equal((await result.json()).leads[0].id, customer.id);
  const rejected = await requests.get('/api/sales/wecom-follow').fetch(new Request('https://fixture.test/api/sales/wecom-follow', {
    method: 'POST', body: JSON.stringify({ id: customer.id, action: 'follow' }),
  }));
  assert.equal(rejected.status, 503);
  assert.match((await rejected.json()).error, /只读/);
  for (const [name, bytes] of Object.entries(originals)) {
    assert.deepEqual(readFileSync(join(folder, name)), bytes);
    assert.equal(existsSync(join(folder, name + '.migrated')), false);
  }
  const db = new DatabaseSync(join(folder, 'workbench.sqlite'), { readOnly: true });
  try { assert.equal(db.prepare("SELECT count(*) AS size FROM sqlite_schema WHERE name IN ('customers','documents','workbench_migrations')").get().size, 0); }
  finally { db.close(); }
});

function interruptedMigration(folder, crash) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => {
      if (to.endsWith('sales-accounts.json.migrated')) {
        if (${crash}) process.exit(73);
        throw new Error('模拟第二个重命名失败');
      }
      return rename(from, to);
    };
    syncBuiltinESMExports();
    const { migrateJsonToSqlite } = await import(${JSON.stringify(migration)});
    migrateJsonToSqlite(process.argv[1], { apply: true });
  `, folder], { encoding: 'utf8' });
}

test('a failed rename restores every original byte and a killed migration can safely resume from its journal', t => {
  const folder = fixture(t);
  for (const name of ['leads.json', 'sales-accounts.json']) writeFileSync(join(folder, name), JSON.stringify(allBusinessJson[name]) + '\r\n');
  const original = bytesAt(folder);
  const failure = interruptedMigration(folder, false);
  assert.equal(failure.status, 1, failure.stderr);
  assert.match(failure.stderr, /模拟第二个重命名失败/);
  for (const [name, bytes] of Object.entries(original)) assert.deepEqual(readFileSync(join(folder, name)), bytes);
  assert.equal(existsSync(join(folder, 'leads.json.migrated')), false);
  const crash = interruptedMigration(folder, true);
  assert.equal(crash.status, 73, crash.stderr);
  assert.equal(existsSync(join(folder, 'leads.json')), false);
  assert.deepEqual(readFileSync(join(folder, 'leads.json.migrated')), original['leads.json']);
  const crashed = bytesAt(folder);
  assert.equal(migrateJsonToSqlite(folder).files.length, 2);
  assert.deepEqual(bytesAt(folder), crashed);
  const recovered = initializeWorkbench(folder);
  assert.equal(recovered.readOnly, false);
  assert.deepEqual(recovered.getCustomer(customer.id).body, customer);
  for (const [name, bytes] of Object.entries(original)) assert.deepEqual(readFileSync(join(folder, name + '.migrated')), bytes);
});

test('lone legacy customer and interrupted legacy identity projections migrate before the plugin serves traffic', t => {
  const lone = fixture(t);
  writeFileSync(join(lone, 'lead.json'), JSON.stringify(customer));
  const first = initializeWorkbench(lone);
  assert.deepEqual(first.getCustomer(customer.id).body, customer);
  assert.deepEqual(first.doc('legacy-lead').get('value'), customer);

  const folder = fixture(t);
  writeFileSync(join(folder, 'leads.json'), JSON.stringify([customer]));
  const old = openLocalWeComDatabase(join(folder, 'employee-wecom-chats.sqlite'));
  const moved = { ...customer, note: '已完成旧身份写入' };
  try {
    old.prepare('INSERT INTO customer_identity_files VALUES (?, ?)').run('leads.json', JSON.stringify([moved]));
    old.prepare('INSERT INTO customer_identity_files VALUES (?, ?)').run('customer-dossiers.json', JSON.stringify({ [customer.id]: { revision: 3 } }));
  } finally { old.close(); }
  const store = initializeWorkbench(folder);
  assert.equal(store.readOnly, false);
  assert.deepEqual(store.getCustomer(customer.id).body, moved);
  assert.deepEqual(store.doc('customer-dossiers').get(customer.id), { revision: 3 });
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'leads.json.migrated'), 'utf8')), [customer]);
});

test('claims update customer, binding, chat and keyed documents in one workbench transaction', async t => {
  const folder = fixture(t);
  const source = hash('source');
  const conversation = hash('conversation');
  const db = openLocalWeComDatabase(join(folder, 'employee-wecom-chats.sqlite'));
  const pending = 'claim-' + hash('pending');
  try {
    db.prepare(`INSERT INTO employee_chat_claims
      (id, tenant, source, conversation, name, owner, owner_name, legacy, participant_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(pending, 'tenant', source, conversation, '客户甲', owner.id, owner.name,
      JSON.stringify({ id: pending, events: [{ id: 'pending-followup', type: 'follow', at }] }), '12345');
    db.prepare('INSERT INTO local_chat_messages (owner,lead,id,sent_at,direction,body) VALUES (?, ?, ?, ?, ?, ?)')
      .run(owner.id, pending, hash('message'), at, 'incoming', '旧聊天证据');
  } finally { db.close(); }
  writeFileSync(join(folder, 'leads.json'), JSON.stringify([customer]));
  writeFileSync(join(folder, 'customer-dossiers.json'), JSON.stringify({ [pending]: { overrides: { needs: { value: '旧档案' } } } }));
  const store = initializeWorkbench(folder);
  const local = createLocalWeComChats(folder, { corpId: () => corp, storage: store });
  const actor = { tenant: 'tenant', owner: 'manager', employee: 'manager' };
  const leads = () => store.listCustomers().map(row => row.body);
  const attach = () => local.claims(new Request('https://fixture.test/claims', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: pending, action: 'attach', customerId: customer.id }),
  }), actor, leads);
  const connection = connect(store.filename);
  try {
    connection.exec(`CREATE TRIGGER break_claim BEFORE UPDATE ON employee_chat_claims
      WHEN NEW.status = 'attached' BEGIN SELECT RAISE(ABORT, 'claim fault'); END;`);
    await assert.rejects(attach(), /claim fault/);
    assert.equal(local.claimEvents(customer.id).length, 0);
    assert.equal(local.summary(customer).count, 0);
    assert.equal(store.getCustomer(customer.id).version, 1);
    assert.equal(store.doc('customer-dossiers').get(pending).overrides.needs.value, '旧档案');
    connection.exec('DROP TRIGGER break_claim');
    assert.equal((await attach()).status, 200);
    assert.equal(local.summary(customer, true).messages[0].text, '旧聊天证据');
    assert.equal(store.getCustomer(customer.id).body.events[0].id, 'pending-followup');
    assert.equal(store.doc('customer-dossiers').get(customer.id).overrides.needs.value, '旧档案');
    assert.equal(store.doc('customer-dossiers').get(pending), undefined);
    assert.equal(connection.prepare("SELECT lead FROM employee_chat_participants WHERE participant_id = '12345'").get().lead, customer.id);
    assert.equal((await attach()).status, 200);
    assert.equal(local.claimEvents(customer.id).length, 1);
  } finally { connection.close(); }
});
