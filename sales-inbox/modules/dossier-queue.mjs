import { join } from 'node:path';
import { workbenchFor } from '../store/index.mjs';
import { immediate } from '../store/schema.mjs';
import { projectionDatabase } from '../store/projection.mjs';
import { hasTable } from '../customer-identity-db.mjs';
import { DatabaseSync } from 'node:sqlite';

export const factBackfillPrefix='@facts:';

function ensureQueue(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS customer_dossier_jobs (
    lead TEXT PRIMARY KEY, generation INTEGER NOT NULL, due INTEGER, attempts INTEGER NOT NULL, issue TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS employee_chat_projection_repairs (lead TEXT PRIMARY KEY)`);
}

export function createDossierQueue(folder, { storage, now = Date.now } = {}) {
  const legacy = join(folder, 'employee-wecom-chats.sqlite');
  const filename = storage?.readOnly && !storage.sqlite ? legacy : storage?.filename || legacy;
  const open = () => {
    if (storage?.readOnly) throw storage.unavailable();
    const db = new DatabaseSync(filename);
    db.exec('PRAGMA busy_timeout = 3000');
    return db;
  };
  const readExisting = (callback, fallback) => projectionDatabase(filename, callback, fallback);

  function markDossier(db, lead) {
    ensureQueue(db);
    db.prepare(`INSERT INTO customer_dossier_jobs VALUES (?, 1, ?, 0, '')
      ON CONFLICT (lead) DO UPDATE SET generation = generation + 1,
        due = excluded.due, attempts = 0, issue = ''`)
      .run(lead, now() + 120000);
  }

  function queueDossier(lead, transactionDb) {
    if (transactionDb) return markDossier(transactionDb, lead);
    const db = open();
    try { immediate(db, () => markDossier(db, lead)); } finally { db.close(); }
  }

  function dossierJobs({ canonicalOnly = false, includeLocal = false, exclude = [], backfill = [] } = {}) {
    const canonical = "(length(lead) = 30 AND lead GLOB 'WECOM-*' AND substr(lead, 7) NOT GLOB '*[^a-f0-9]*')";
    const subject = canonicalOnly ? (includeLocal ? '(' + canonical + " OR lead GLOB 'local-wecom-*')" : canonical)
      : "lead NOT GLOB 'claim-*'";
    return readExisting(db => hasTable(db, 'customer_dossier_jobs')
      ? db.prepare(`SELECT * FROM customer_dossier_jobs WHERE due <= ?
        AND ((${subject} AND lead NOT GLOB '@facts:*') OR lead IN (SELECT value FROM json_each(?)))
        AND lead NOT IN (SELECT value FROM json_each(?)) ORDER BY due LIMIT 4`)
        .all(now(),JSON.stringify(backfill),JSON.stringify(exclude)) : [], []);
  }

  function dossierJob(lead) {
    return readExisting(db => hasTable(db, 'customer_dossier_jobs')
      ? db.prepare('SELECT issue, due FROM customer_dossier_jobs WHERE lead = ?').get(lead) || null : null, null);
  }

  function projectionPending(lead) {
    return readExisting(db => hasTable(db, 'employee_chat_projection_repairs') && Boolean(db.prepare(
      'SELECT 1 FROM employee_chat_projection_repairs WHERE lead = ?').get(lead)), false);
  }

  function finishProjection(job) {
    const db = open();
    try { immediate(db, () => db.prepare(`DELETE FROM employee_chat_projection_repairs WHERE lead = ? AND EXISTS
      (SELECT 1 FROM customer_dossier_jobs WHERE lead = ? AND generation = ?)`).run(job.lead, job.lead, job.generation)); }
    finally { db.close(); }
  }

  function finishDossier(job, error) {
    const db = open();
    try { immediate(db, () => {
      if (!error) db.prepare('DELETE FROM customer_dossier_jobs WHERE lead = ? AND generation = ?').run(job.lead, job.generation);
      else {
        const blocked = error.retryable === false || (error.status === 409 && error.retryable !== true);
        const delay = error.code === 'history-progress' ? 10000 : error.code === 'waiting-model' ? 60000 : null;
        const due = blocked ? null : now() + (delay ?? Math.min(3600000, 60000 * (2 ** Math.min(job.attempts, 6))));
        db.prepare('UPDATE customer_dossier_jobs SET due = ?, issue = ?, attempts = attempts + 1 WHERE lead = ? AND generation = ?')
          .run(due, error.code === 'waiting-model' ? 'waiting-model' : String(error.message || '').trim().slice(0, 240), job.lead, job.generation);
      }
    }); } finally { db.close(); }
  }

  function commitCustomerAnalysis(changes) {
    const target = storage || workbenchFor(folder);
    target.transaction(() => {
      for (const [name, body] of changes) target.writeFile(name, body);
    });
  }

  // 只提前已有合并任务，不新建任务、不改变失败退避或代次。
  function prioritize(id) {
    storage.transaction(() => storage.read(db => {
      if (hasTable(db, 'customer_dossier_jobs')) db.prepare(
        "UPDATE customer_dossier_jobs SET due=? WHERE lead=? AND attempts=0 AND issue='' AND due>?").run(now(), id, now());
    }));
  }
  return { queueDossier, prioritize, dossierJobs, dossierJob, projectionPending, finishProjection, finishDossier, commitCustomerAnalysis };
}
