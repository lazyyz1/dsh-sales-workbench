import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createRecordings } from '../sales-inbox/recordings.mjs';
import { connect, databaseName } from '../sales-inbox/store/schema.mjs';
import { createCrmV2Migration } from '../sales-inbox/modules/crm-v2/migrate.mjs';
import { createCrmV2WriteHook, crmV2MigrationName } from '../sales-inbox/modules/crm-v2/sync.mjs';

const now = Date.parse('2026-12-10T02:00:00Z');
const owner = { id: 'P-1', name: '王硕' };
const ids = ['a', 'b', 'c'].map(letter => 'WECOM-' + letter.repeat(24));
const seed = storage => {
  storage.insertCustomer({ id: ids[0], name: '甲', owner, stage: '待首联', events: [] });
  storage.insertCustomer({ id: ids[1], name: '乙', owner, stage: '已跟进', nextAt: '2026-12-20', nextStep: '回访', events: [] });
  storage.insertCustomer({ id: ids[2], name: '丙', owner, stage: '已跟进', queueOverride: 'closed', events: [] });
};
function withStorage(run) {
  const dir = mkdtempSync(join(tmpdir(), 'crm-v2-migrate-'));
  const storage = initializeWorkbench(dir);
  try { return run(storage, dir); } finally { storage.close?.(); rmSync(dir, { recursive: true, force: true }); }
}
const contextOf = storage => id => ({ lead: storage.getCustomer(id).body,
  chatGrade: id === ids[1] ? { grade: 'A', aiGrade: 'S', source: 'AI', lastCustomerAt: '2026-12-01T00:00:00Z' } : undefined });
const crmOf = (storage, id) => storage.getCustomer(id).body.crmV2;
const registered = storage => storage.read(db => db.prepare('SELECT 1 FROM workbench_migrations WHERE name = ?').get(crmV2MigrationName));

// 用测试目录的文件接收真实子进程输出，兼容 Windows 沙箱的管道限制。
function runMigrationCli(dir, args, nodeArgs = []) {
  const stdout = join(dir, 'cli.stdout'), stderr = join(dir, 'cli.stderr');
  const out = openSync(stdout, 'w');
  try {
    const err = openSync(stderr, 'w');
    try {
      const result = spawnSync(process.execPath, [...nodeArgs, 'scripts/migrate-crm-v2.mjs', '--data-dir', dir, ...args],
        { stdio: ['ignore', out, err], env: { ...process.env, DSH_SALES_CONFIG_KEY: 'ab'.repeat(32) } });
      if (result.error) throw result.error;
      return { status: result.status, stdout: readFileSync(stdout, 'utf8'), stderr: readFileSync(stderr, 'utf8') };
    } finally { closeSync(err); }
  } finally { closeSync(out); }
}

function migrationJson(dir, ...args) {
  const result = runMigrationCli(dir, args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test('试运行只出报告不写库', () => withStorage(storage => {
  seed(storage);
  const migration = createCrmV2Migration({ storage, contextFor: contextOf(storage), now: () => now });
  const result = migration.run();
  assert.equal(result.applied, false);
  assert.deepEqual(result.report.stages, { new: 1, contacting: 1, lost: 1 });
  assert.deepEqual(result.report.grades, { pending: 2, S: 1 });
  assert.deepEqual(result.report.customers, [{ id: ids[2], ownerId: 'P-1', stage: 'lost', notes: ['legacy_closed_without_reason'] }]);
  assert.equal(JSON.stringify(result.report).includes('甲'), false, '报告不含客户姓名');
  assert.equal(crmOf(storage, ids[0]), undefined);
  assert.equal(registered(storage), undefined);
}));

test('正式迁移：全部写入、登记迁移、留审计；再跑直接返回', () => withStorage(storage => {
  seed(storage);
  const migration = createCrmV2Migration({ storage, contextFor: contextOf(storage), now: () => now });
  const versions = ids.map(id => storage.getCustomer(id).version);
  const result = migration.run({ apply: true });
  assert.equal(result.applied, true);
  assert.equal(crmOf(storage, ids[0]).stage, 'new');
  assert.deepEqual([crmOf(storage, ids[1]).nextFollowAt, crmOf(storage, ids[1]).sabcGrade], ['2026-12-20', 'S']);
  assert.equal(crmOf(storage, ids[2]).terminalReason, 'legacy_closed');
  assert.equal(crmOf(storage, ids[2]).audit[0].source, 'migration');
  assert.deepEqual(crmOf(storage, ids[2]).audit[0].notes, ['legacy_closed_without_reason']);
  assert.deepEqual(ids.map(id => storage.getCustomer(id).version), versions.map(v => v + 1));
  assert.ok(registered(storage));
  assert.equal(storage.getCustomer(ids[1]).body.nextStep, '回访', '旧字段不动');
  assert.deepEqual(migration.run({ apply: true }), { alreadyApplied: true, completedAt: new Date(now).toISOString(), applied: false });
}));

test('已有 crmV2 的跳过；标了待补算的重算并保留审计；--force 补迁移后新增的老卡', () => withStorage(storage => {
  seed(storage);
  storage.updateCustomer(ids[0], lead => ({ ...lead, crmV2: { stage: 'proposal', keep: true } }));
  storage.updateCustomer(ids[1], lead => ({ ...lead, crmV2: { stage: 'new', needsResync: true, audit: [{ source: 'legacy' }] } }));
  const migration = createCrmV2Migration({ storage, contextFor: contextOf(storage), now: () => now });
  const { report } = migration.run({ apply: true });
  assert.deepEqual([report.skipped, report.resync, report.toWrite], [1, 1, 2]);
  assert.equal(crmOf(storage, ids[0]).keep, true);
  assert.equal(crmOf(storage, ids[1]).stage, 'contacting');
  assert.equal(crmOf(storage, ids[1]).needsResync, undefined);
  assert.deepEqual(crmOf(storage, ids[1]).audit.map(entry => entry.source), ['migration', 'legacy']);
  storage.insertCustomer({ id: 'WECOM-' + 'd'.repeat(24), name: '丁', owner, stage: '待首联', events: [] });
  assert.equal(migration.run({ apply: true }).alreadyApplied, true);
  assert.equal(migration.run({ apply: true, force: true }).report.toWrite, 1);
  assert.equal(crmOf(storage, 'WECOM-' + 'd'.repeat(24)).stage, 'new');
}));

test('取不到上下文时按客户卡本身迁移并标出', () => withStorage(storage => {
  seed(storage);
  const migration = createCrmV2Migration({ storage, now: () => now,
    contextFor: id => { if (id === ids[1]) throw new Error('chat db locked'); return { lead: storage.getCustomer(id).body }; } });
  const { report } = migration.run({ apply: true });
  assert.equal(report.contextFallback, 1);
  assert.ok(report.customers.find(row => row.id === ids[1]).notes.includes('context_unavailable'));
  assert.equal(crmOf(storage, ids[1]).nextFollowAt, '2026-12-20');
}));

test('中途出错整体回滚，不登记迁移', () => withStorage(storage => {
  seed(storage);
  let calls = 0;
  const flaky = { ...storage, updateCustomer(...args) { if (++calls === 2) throw new Error('disk full'); return storage.updateCustomer(...args); } };
  const migration = createCrmV2Migration({ storage: flaky, contextFor: contextOf(storage), now: () => now });
  assert.throws(() => migration.run({ apply: true }), /disk full/);
  assert.equal(crmOf(storage, ids[0]), undefined, '第一张也回滚了');
  assert.equal(registered(storage), undefined);
}));

test('迁移后写入钩子生效：新客自动带 crmV2，旧入口改计划同步', () => withStorage(storage => {
  seed(storage);
  storage.setCustomerWriteHook(createCrmV2WriteHook({ storage, now: () => now, log: () => {} }));
  storage.updateCustomer(ids[1], lead => ({ ...lead, nextAt: '2026-12-21' }));
  assert.equal(crmOf(storage, ids[1]), undefined, '迁移前不动');
  createCrmV2Migration({ storage, contextFor: contextOf(storage), now: () => now }).run({ apply: true });
  storage.updateCustomer(ids[1], lead => ({ ...lead, nextAt: '2026-12-22' }));
  assert.equal(crmOf(storage, ids[1]).nextFollowAt, '2026-12-22');
  storage.insertCustomer({ id: 'WECOM-' + 'e'.repeat(24), name: '戊', owner, stage: '待首联', events: [] });
  assert.equal(crmOf(storage, 'WECOM-' + 'e'.repeat(24)).stage, 'new');
}));

test('只读模式拒绝迁移', () => {
  const migration = createCrmV2Migration({ storage: { readOnly: true }, contextFor: () => null });
  assert.throws(() => migration.run(), { status: 503 });
});

test('CLI 预览与正式迁移保留人工原始评级和复核时钟', () => withStorage((storage, dir) => {
  const tenant = 'tenant', customerId = ids[0];
  storage.insertCustomer({ id: customerId, tenantKey: tenant, name: '客户', owner, stage: '已跟进',
    events: [{ type: 'grade', decision: 'manual', toGrade: 'A', at: '2026-10-01T00:00:00Z' }] });
  createRecordings({ storage, folder: dir, tenantFor: () => tenant });
  const row = { id: 'recording', customerId, tenant, occurredAt: '2026-10-02T00:00:00Z', state: 'ready',
    transcriptVersion: 1, transcript: { segments: [{ speaker: '客户', text: '我想了解课程安排' }] } };
  storage.transaction(() => storage.read(db => db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)')
    .run(row.id, customerId, tenant, 'hash', row.occurredAt, JSON.stringify(row))));
  storage.close();
  const before = readFileSync(join(dir, databaseName));
  const preview = migrationJson(dir);
  assert.deepEqual(readFileSync(join(dir, databaseName)), before);
  const applied = migrationJson(dir, '--apply');
  assert.deepEqual(JSON.parse(readFileSync(preview.report)).report, JSON.parse(readFileSync(applied.report)).report);
  assert.deepEqual(preview.summary.grades, { A: 1 });
  assert.equal(preview.summary.contextFallback, 0);
  assert.equal(crmOf(storage, customerId).sabcGrade, 'A');
  assert.equal(crmOf(storage, customerId).gradeSource, 'manual');
}));

test('报告路径已存在时保留原件，在备份和迁移前拒绝', () => withStorage((storage, dir) => {
  seed(storage);
  const report = join(dir, 'existing.json');
  writeFileSync(report, 'original');
  const run = runMigrationCli(dir, ['--apply', '--report', report]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /报告.*已存在/);
  assert.equal(readFileSync(report, 'utf8'), 'original');
  assert.equal(registered(storage), undefined);
  assert.equal(readdirSync(dir).some(name => name.startsWith(databaseName + '.bak-')), false);
}));

test('预检后报告被占用，独占写入失败时 stderr 说明已经提交及实际备份位置', () => withStorage((storage, dir) => {
  seed(storage);
  const report = join(dir, 'race.json');
  // 只在子进程写报告的瞬间模拟另一个写入者，避免依赖时序或文件权限。
  const preload = `import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const write = fs.writeFileSync;
    fs.writeFileSync = (path, ...args) => {
      if (path === process.argv.at(-1)) write(path, 'other writer', { flag: 'wx' });
      return write(path, ...args);
    };
    syncBuiltinESMExports();`;
  const run = runMigrationCli(dir, ['--apply', '--report', report], ['--import', 'data:text/javascript,' + encodeURIComponent(preload)]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /数据库迁移已提交/);
  const backups = readdirSync(dir).filter(name => name.startsWith(databaseName + '.bak-'));
  assert.equal(backups.length, 1);
  assert.ok(run.stderr.includes(join(dir, backups[0])));
  assert.ok(registered(storage));
  assert.equal(readFileSync(report, 'utf8'), 'other writer');
}));

test('命令行：试运行、正式迁移（先备份）、重复运行不再备份', () => withStorage((storage, dir) => {
  seed(storage);
  storage.close?.();
  const filename = join(dir, databaseName);
  const db = connect(filename);
  // 核心初始化会补回这个索引，借此验证预览和备份都在初始化之前。
  db.exec('DROP INDEX customers_owner');
  db.close();
  const digest = () => createHash('sha256').update(readFileSync(filename)).digest('hex');
  const before = digest();
  const dry = migrationJson(dir);
  assert.equal(digest(), before);
  assert.equal(dry.applied, false);
  assert.equal(dry.backup, null);
  assert.ok(existsSync(dry.report));
  const applied = migrationJson(dir, '--apply');
  assert.equal(applied.applied, true);
  assert.ok(existsSync(applied.backup));
  const backup = connect(applied.backup, true);
  try {
    assert.equal(backup.prepare('SELECT count(*) n FROM customers').get().n, 3);
    assert.equal(backup.prepare("SELECT 1 FROM sqlite_schema WHERE name='customers_owner'").get(), undefined);
    assert.equal(backup.prepare('SELECT 1 FROM workbench_migrations WHERE name=?').get(crmV2MigrationName), undefined);
  } finally { backup.close(); }
  assert.deepEqual(JSON.parse(readFileSync(dry.report)).report, JSON.parse(readFileSync(applied.report)).report);
  assert.equal(JSON.parse(readFileSync(applied.report, 'utf8')).report.toWrite, 3);
  const again = migrationJson(dir, '--apply');
  assert.deepEqual([again.applied, again.alreadyApplied, again.backup], [false, true, null]);
  assert.equal(readdirSync(dir).filter(name => name.startsWith(databaseName + '.bak-')).length, 1);
}));
