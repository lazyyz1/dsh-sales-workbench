import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { updateNotificationSettings } from '../sales-inbox/core/notifications.mjs';

function fingerprint(root) {
  const hash = createHash('sha256');
  function visit(relative) {
    for (const name of readdirSync(join(root, relative)).sort()) {
      const child = join(relative, name);
      const path = join(root, child);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) throw new Error('数据副本不能包含符号链接');
      hash.update(JSON.stringify([child, stat.isDirectory()]));
      if (stat.isDirectory()) visit(child);
      else hash.update(createHash('sha256').update(readFileSync(path)).digest());
    }
  }
  if (lstatSync(root).isSymbolicLink()) throw new Error('数据副本不能是符号链接');
  visit('');
  return hash.digest('hex');
}

function ledger(folder) {
  const file = join(folder, 'wecom-notifications.sqlite');
  if (!existsSync(file)) return { rows: [], timeouts: 0 };
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
    return { rows: table.get('wecom_notifications') ?
      db.prepare('SELECT type, lead, batch, recipient, status FROM wecom_notifications').all() : [],
    timeouts: table.get('first_response_timeouts') ? db.prepare('SELECT count(*) n FROM first_response_timeouts').get().n : 0 };
  } finally { db.close(); }
}

async function rehearse(source, link) {
  const original = fingerprint(source);
  const tempRoot = resolve(tmpdir());
  const folder = mkdtempSync(join(tempRoot, 'dsh-r2-rehearsal-'));
  let core;
  try {
    cpSync(source, folder, { recursive: true, force: false });
    const migration = spawnSync(process.execPath, [fileURLToPath(new URL('./migrate-people.mjs', import.meta.url)),
      '--data-dir', folder, '--apply', '--link', link], { encoding: 'utf8', windowsHide: true });
    if (migration.status !== 0) throw new Error('R1 人员迁移未完成');
    const before = ledger(folder);
    const now = Date.now();
    const file = join(folder, 'wecom-sync.config.json');
    const sourceConfig = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
    // Only the isolated copy receives the simulated first activation.
    const initial = { ...sourceConfig, notify: { ...sourceConfig.notify, enabledAt: null } };
    const active = updateNotificationSettings(initial, { enabled: true, channel: 'feishu', chatId: '' }, now);
    const rehearsal = updateNotificationSettings(active, { enabled: false, channel: 'feishu', chatId: '' }, now);
    writeFileSync(file, JSON.stringify(rehearsal));
    let at = now;
    let network = 0;
    let errors = 0;
    const timers = new Map();
    core = createWorkbenchCore({ dataDir: folder, config: { workerHome: folder, archiveHome: folder,
      prepareHost: false, syncDaemon: false, env: {} }, clock: {
      now: () => at, setInterval: (task, interval) => (timers.set(interval, task), interval),
      clearInterval: key => timers.delete(key),
    }, fetch() { network++; throw new Error('演练禁止网络调用'); },
    logger: { error() { errors++; } } });
    assert.equal(core.health().storage.status, 'ready');
    core.start();
    async function tick(time) {
      at = time;
      timers.get(15000)();
      for (let round = 0; core.health().scheduler.inFlight && round < 100; round++) {
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.equal(core.health().scheduler.inFlight, 0);
    }
    await tick(now);
    await tick(now + 1800000);
    await tick(now + 3600000);
    const route = core.routes.get('/api/sales/lead');
    const response = await route(new Request('https://rehearsal.invalid/api/sales/lead'));
    assert.equal(response.status, 200);
    const { leads } = await response.json();
    const states = Object.fromEntries(['replied', 'waiting', 'unknown', 'not-tracked'].map(state =>
      [state, leads.filter(lead => lead.firstResponse.state === state).length]));
    const activeCount = leads.length - states['not-tracked'];
    const key = row => JSON.stringify([row.type, row.lead, row.batch, row.recipient]);
    const previous = new Set(before.rows.map(key));
    const after = ledger(folder);
    const added = after.rows.filter(row => !previous.has(key(row)));
    const types = ['assigned', 'first-response', 'first-response-5', 'first-response-15', 'first-response-30',
      'due', 'overdue', 'daily-review', 'collection-stale', 'handoff'];
    const counts = Object.fromEntries(types.map(type => [type, added.filter(row => row.type === type).length]));
    const newTimeouts = after.timeouts - before.timeouts;
    const firstResponseNotices = counts.assigned + counts['first-response'] + counts['first-response-5'] +
      counts['first-response-15'] + counts['first-response-30'];
    const sent = added.filter(row => row.status === 'sent').length;
    assert.equal(activeCount + newTimeouts + firstResponseNotices + sent + network + errors, 0);
    const sourceChanges = Number(fingerprint(source) !== original);
    assert.equal(sourceChanges, 0);
    return { customers: leads.length, tracked: activeCount, states, notifications: counts, added: added.length,
      dryRun: added.filter(row => row.status === 'dry-run').length, skipped: added.filter(row => row.status === 'skipped').length,
      timeouts: newTimeouts, sent, outboundRequests: network, errors, sourceChanges };
  } finally {
    await core?.stop();
    if (dirname(folder) === tempRoot && basename(folder).startsWith('dsh-r2-rehearsal-')) rmSync(folder, { recursive: true, force: true });
  }
}

const { values } = parseArgs({ options: { source: { type: 'string' }, link: { type: 'string' } } });
if (!values.source || !values.link) throw new Error('用法：node scripts/rehearse-intake.mjs --source <只读数据副本> --link <R1 映射>');
console.log(JSON.stringify(await rehearse(resolve(values.source), values.link), null, 2));
