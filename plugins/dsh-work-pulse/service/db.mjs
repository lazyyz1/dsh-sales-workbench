import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DEPARTMENTS, isBusinessDate, MAX_DATE_RANGE_DAYS } from '../contracts/protocol.mjs';

export function fail(status, code) {
  throw Object.assign(new Error(code), { status, code });
}
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const secret = () => randomBytes(32).toString('base64url');
export const iso = (ms) => new Date(ms).toISOString();
export const shiftDate = (date, delta) => iso(Date.parse(date + 'T00:00:00Z') + delta * 86400000).slice(0, 10);
export function dates(from, to) {
  for (const d of [from, to]) if (!isBusinessDate(d) || shiftDate(d, 0) !== d) fail(400, 'INVALID_DATE');
  const n = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  if (n < 1 || n > MAX_DATE_RANGE_DAYS) fail(400, 'INVALID_DATE_RANGE');
  return Array.from({ length: n }, (_, i) => shiftDate(from, i));
}
const formats = new Map();
export function localTime(ms, timezone) {
  if (!formats.has(timezone))
    formats.set(
      timezone,
      new Intl.DateTimeFormat('sv-SE', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      }),
    );
  const text = formats.get(timezone).format(ms);
  return {
    date: text.slice(0, 10),
    hour: +text.slice(11, 13),
    minute: +text.slice(14, 16),
    second: +text.slice(17, 19),
    hm: text.slice(11, 16),
  };
}

export function startOfBusinessDay(date, timezone) {
  const midnight = Date.parse(date + 'T00:00Z');
  let low = midnight - 86400000,
    high = midnight + 86400000;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (localTime(mid, timezone).date < date) low = mid + 1;
    else high = mid;
  }
  if (localTime(low, timezone).date !== date) fail(400, 'NONEXISTENT_BUSINESS_DATE');
  return low;
}

export function openDatabase(dataDir) {
  mkdirSync(dataDir, { recursive: true });
  const lease = new DatabaseSync(join(dataDir, '.scheduler-lock.sqlite'));
  let db;
  try {
    try {
      lease.exec('PRAGMA busy_timeout=0; BEGIN IMMEDIATE');
    } catch (e) {
      if ([5, 6].includes(e.errcode & 255)) fail(409, 'WORK_PULSE_ALREADY_RUNNING');
      throw e;
    }
    db = new DatabaseSync(join(dataDir, 'work-pulse.sqlite'));
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
    db.exec(readFileSync(new URL('../contracts/schema.sql', import.meta.url), 'utf8'));
    db.exec(`
      INSERT OR IGNORE INTO wp_schema_meta VALUES ('schema_version','1');
      CREATE UNIQUE INDEX IF NOT EXISTS wp_table_binding ON wp_department_targets(bitable_app_token,bitable_table_id)
        WHERE bitable_app_token<>'' AND bitable_table_id<>'';
      CREATE UNIQUE INDEX IF NOT EXISTS wp_device_tokens ON wp_devices(token_hash);
      CREATE TABLE IF NOT EXISTS wp_received_events (
        tenant_id TEXT, device_id TEXT, event_id TEXT, original_start TEXT, PRIMARY KEY(tenant_id,device_id,event_id));
      CREATE TABLE IF NOT EXISTS wp_dirty_days (
        tenant_id TEXT, person_id TEXT, business_date TEXT, generation INTEGER NOT NULL,
        PRIMARY KEY(tenant_id,person_id,business_date));
      CREATE TABLE IF NOT EXISTS wp_custom_templates (
        tenant_id TEXT, person_id TEXT, id TEXT, name TEXT NOT NULL, sections_json TEXT NOT NULL,
        PRIMARY KEY(tenant_id,person_id,id));`);
    if (!db.prepare("SELECT 1 FROM pragma_table_info('wp_profiles') WHERE name='employment_epoch'").get()) {
      db.exec('ALTER TABLE wp_profiles ADD COLUMN employment_epoch INTEGER NOT NULL DEFAULT 0');
    }
    const old = db.prepare("SELECT 1 FROM pragma_table_info('wp_offboarding') WHERE name='disabled_at'").get();
    if (old) db.exec('ALTER TABLE wp_offboarding RENAME TO wp_offboarding_initial');
    db.exec(`CREATE TABLE IF NOT EXISTS wp_offboarding (
      tenant_id TEXT NOT NULL, person_id TEXT NOT NULL, employment_epoch INTEGER NOT NULL,
      detected_at INTEGER NOT NULL, may_restore INTEGER NOT NULL, receipt TEXT NOT NULL,
      PRIMARY KEY(tenant_id,person_id,employment_epoch))`);
    if (old) db.exec(`INSERT INTO wp_offboarding SELECT tenant_id,person_id,0,unixepoch(disabled_at)*1000,0,receipt
      FROM wp_offboarding_initial; DROP TABLE wp_offboarding_initial`);
    db.exec('COMMIT');
    let held = true;
    return {
      db,
      get held() {
        return held;
      },
      one: (sql, ...args) => db.prepare(sql).get(...args),
      all: (sql, ...args) => db.prepare(sql).all(...args),
      run: (sql, ...args) => db.prepare(sql).run(...args),
      transaction(fn) {
        db.exec('BEGIN IMMEDIATE');
        try {
          const result = fn();
          if (result?.then) throw new TypeError('SQLite transactions must be synchronous');
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
      close() {
        if (held) {
          try {
            db.close();
          } finally {
            lease.close();
            held = false;
          }
        }
      },
    };
  } catch (e) {
    try {
      db?.close();
    } finally {
      lease.close();
    }
    throw e;
  }
}

export function ensureDepartments(store, tenant, now) {
  for (const dep of DEPARTMENTS)
    store.run(
      `INSERT OR IGNORE INTO wp_department_targets
    (tenant_id,department_id,department_name,uses_sales_daily_attach,updated_at) VALUES(?,?,?,?,?)`,
      tenant,
      dep.id,
      dep.label,
      +dep.usesSalesDailyAttach,
      now,
    );
}
export function departmentFor(store, tenant, person) {
  return (
    store.one(
      `SELECT d.* FROM wp_profiles p JOIN wp_department_targets d USING(tenant_id,department_id)
    WHERE p.tenant_id=? AND p.person_id=?`,
      tenant,
      person,
    ) ?? fail(404, 'DEPARTMENT_NOT_FOUND')
  );
}
export function markDirty(store, tenant, person, date) {
  store.run(
    `INSERT INTO wp_dirty_days VALUES(?,?,?,1) ON CONFLICT DO UPDATE SET generation=generation+1`,
    tenant,
    person,
    date,
  );
}
