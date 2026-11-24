import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const digest = /^[a-f0-9]{64}$/;
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const messageFingerprint = (at, direction, body) => hash([Date.parse(at), direction, body.trim()]);
const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

function parseRows(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 100) return null;
  const rows = [];
  for (const row of messages) {
    if (typeof row?.id !== 'string' || !digest.test(row.id) ||
        typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at)) ||
        !['incoming', 'outgoing'].includes(row.direction) ||
        typeof row.text !== 'string' || !row.text.trim() || row.text.length > 8000) return null;
    rows.push({ id: row.id, at: new Date(row.at).toISOString(), direction: row.direction, text: row.text });
  }
  return rows;
}

function upsertMessages(db, owner, lead, rows) {
  const read = db.prepare('SELECT sent_at, direction, body FROM local_chat_messages WHERE owner = ? AND lead = ? AND id = ?');
  const update = db.prepare(`INSERT INTO local_chat_messages VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner, lead, id) DO UPDATE SET sent_at = excluded.sent_at, direction = excluded.direction, body = excluded.body`);
  const remember = db.prepare('INSERT OR IGNORE INTO local_chat_revisions VALUES (?, ?, ?, ?)');
  const result = { newMessages: 0, existingMessages: 0, revisedMessages: 0 };
  for (const row of rows) {
    const previous = read.get(owner, lead, row.id);
    if (!previous) result.newMessages++;
    else {
      result.existingMessages++;
      if (previous.sent_at === row.at && previous.direction === row.direction && previous.body === row.text) continue;
      remember.run(owner, lead, row.id, messageFingerprint(previous.sent_at, previous.direction, previous.body));
      result.revisedMessages++;
    }
    update.run(owner, lead, row.id, row.at, row.direction, row.text);
  }
  return result;
}

export function createLocalWeComChats(folder, { trackDossier = false, dossierLeadId = id => id } = {}) {
  const filename = join(folder, 'employee-wecom-chats.sqlite');

  function open() {
    const db = new DatabaseSync(filename);
    db.exec(`PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS local_chats (
        owner TEXT NOT NULL, lead TEXT NOT NULL, source TEXT NOT NULL,
        PRIMARY KEY (owner, lead), UNIQUE (owner, source)
      );
      CREATE TABLE IF NOT EXISTS local_chat_messages (
        owner TEXT NOT NULL, lead TEXT NOT NULL, id TEXT NOT NULL,
        sent_at TEXT NOT NULL, direction TEXT NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY (owner, lead, id)
      );
      CREATE INDEX IF NOT EXISTS local_chat_timeline ON local_chat_messages (owner, lead, sent_at);
      CREATE INDEX IF NOT EXISTS local_chat_customer ON local_chat_messages (lead, sent_at);
      CREATE TABLE IF NOT EXISTS local_chat_revisions (
        owner TEXT NOT NULL, lead TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY (owner, lead, id, fingerprint)
      );
      CREATE TABLE IF NOT EXISTS employee_chat_sources (
        tenant TEXT NOT NULL, source TEXT NOT NULL, employee TEXT NOT NULL, label TEXT NOT NULL,
        PRIMARY KEY (tenant, source)
      );
      CREATE TABLE IF NOT EXISTS employee_chat_active (
        tenant TEXT NOT NULL, employee TEXT NOT NULL, source TEXT NOT NULL,
        PRIMARY KEY (tenant, employee)
      );
      CREATE TABLE IF NOT EXISTS employee_chat_threads (
        tenant TEXT NOT NULL, source TEXT NOT NULL, conversation TEXT NOT NULL,
        owner TEXT NOT NULL, lead TEXT NOT NULL, last_name TEXT NOT NULL,
        PRIMARY KEY (tenant, source, conversation)
      );
      CREATE TABLE IF NOT EXISTS employee_chat_leads (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS employee_chat_batches (
        tenant TEXT NOT NULL, source TEXT NOT NULL, batch TEXT NOT NULL,
        payload TEXT NOT NULL, receipt TEXT NOT NULL,
        PRIMARY KEY (tenant, source, batch)
      );
      CREATE TABLE IF NOT EXISTS customer_dossier_jobs (
        lead TEXT PRIMARY KEY, generation INTEGER NOT NULL, due INTEGER,
        attempts INTEGER NOT NULL, issue TEXT NOT NULL
      );`);
    return db;
  }

  function readExisting(callback, fallback) {
    if (!existsSync(filename)) return fallback;
    const db = new DatabaseSync(filename, { readOnly: true });
    try { return callback(db); } finally { db.close(); }
  }

  function hasTable(db, table) {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
  }

  function currentSource(actor) {
    return readExisting(db => hasTable(db, 'employee_chat_active') ? db.prepare(`SELECT a.source, s.label
      FROM employee_chat_active a JOIN employee_chat_sources s
      ON a.tenant = s.tenant AND a.source = s.source AND a.employee = s.employee
      WHERE a.tenant = ? AND a.employee = ?`).get(actor.tenant, actor.employee) ?? null : null, null);
  }

  function importedLeads() {
    return readExisting(db => hasTable(db, 'employee_chat_leads')
      ? db.prepare('SELECT body FROM employee_chat_leads ORDER BY rowid').all().map(row => JSON.parse(row.body))
      : [], []);
  }

  function markDossier(db, lead) {
    if (!trackDossier) return;
    db.prepare(`INSERT INTO customer_dossier_jobs VALUES (?, 1, ?, 0, '')
      ON CONFLICT (lead) DO UPDATE SET generation = generation + 1,
        due = min(coalesce(due, excluded.due), excluded.due), attempts = 0, issue = ''`)
      .run(dossierLeadId(lead), Date.now() + 60000);
  }

  function queueDossier(lead) {
    if (!trackDossier) return;
    const db = open();
    try { markDossier(db, lead); } finally { db.close(); }
  }

  function dossierJobs() {
    return readExisting(db => hasTable(db, 'customer_dossier_jobs')
      ? db.prepare('SELECT * FROM customer_dossier_jobs WHERE due <= ? ORDER BY due LIMIT 4').all(Date.now()) : [], []);
  }

  function dossierJob(lead) {
    return readExisting(db => hasTable(db, 'customer_dossier_jobs')
      ? db.prepare('SELECT issue, due FROM customer_dossier_jobs WHERE lead = ?').get(lead) || null : null, null);
  }

  function finishDossier(job, error) {
    const db = open();
    try {
      if (!error) db.prepare('DELETE FROM customer_dossier_jobs WHERE lead = ? AND generation = ?').run(job.lead, job.generation);
      else {
        const blocked = error.retryable === false || (error.status === 409 && error.retryable !== true);
        const due = blocked ? null : Date.now() + Math.min(3600000, 60000 * (2 ** Math.min(job.attempts, 6)));
        db.prepare('UPDATE customer_dossier_jobs SET due = ?, issue = ?, attempts = attempts + 1 WHERE lead = ? AND generation = ?')
          .run(due, clean(error.message, 240), job.lead, job.generation);
      }
    } finally { db.close(); }
  }

  function saveImportedLeads(leads) {
    if (!leads.length) return;
    const db = open();
    try {
      db.exec('BEGIN IMMEDIATE');
      const update = db.prepare('UPDATE employee_chat_leads SET body = ? WHERE id = ? AND owner = ?');
      for (const lead of leads) update.run(JSON.stringify(lead), lead.id, lead.owner?.id ?? '');
      db.exec('COMMIT');
    } finally { db.close(); }
  }

  function summary(lead, includeMessages = false, limit = 250) {
    const owner = lead?.owner?.id;
    if (!owner || !existsSync(filename)) return { count: 0, lastAt: '', messages: [] };
    const db = new DatabaseSync(filename, { readOnly: true });
    try {
      if (!hasTable(db, 'local_chat_messages')) return { count: 0, lastAt: '', messages: [] };
      const canonical = /^WECOM-[a-f0-9]{24}$/.test(lead.id);
      const target = canonical ? 'lead = ?' : 'lead = ? AND owner = ?';
      const params = canonical ? [lead.id] : [lead.id, owner];
      const { count, lastAt, firstOutgoingAt } = db.prepare(
        "SELECT count(DISTINCT id) count, max(sent_at) lastAt, min(CASE WHEN direction = 'outgoing' THEN sent_at END) firstOutgoingAt FROM local_chat_messages WHERE " + target
      ).get(...params);
      const messages = includeMessages && count ? db.prepare(
        `SELECT id, sent_at at, direction, body text FROM (
          SELECT *, row_number() OVER (PARTITION BY id ORDER BY owner = ? DESC, sent_at DESC, owner) AS position
          FROM local_chat_messages WHERE ${target}
        ) WHERE position = 1 ORDER BY sent_at DESC, id DESC LIMIT ?`
      ).all(owner, ...params, limit).reverse().map(row => ({ ...row, source: 'employee-local', type: 'text' })) : [];
      const revisions = includeMessages && count && hasTable(db, 'local_chat_revisions')
        ? db.prepare('SELECT DISTINCT id, fingerprint FROM local_chat_revisions WHERE ' + target).all(...params) : [];
      return { count, lastAt: lastAt || '', firstOutgoingAt, messages, revisions };
    } finally { db.close(); }
  }

  async function receive(request, actor, leadsFor) {
    if (actor === 'manager') return reply({ error: '请使用负责此客户的销售账号' }, 403);
    if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: '上传格式有误' }, 415);
    let body;
    try { body = await request.json(); }
    catch { return reply({ error: '上传格式有误' }, 400); }
    const lead = body && leadsFor(actor).find(row => row.id === body.leadId && row.wecom);
    if (!lead) return reply({ error: '找不到你负责的这位企微客户' }, 404);
    const rows = parseRows(body.messages);
    if (typeof body.source !== 'string' || !digest.test(body.source) || !rows) {
      return reply({ error: '上传的企微会话格式有误' }, 400);
    }
    const db = open();
    try {
      db.exec('BEGIN IMMEDIATE');
      const ownerLink = db.prepare('SELECT source FROM local_chats WHERE owner = ? AND lead = ?').get(actor, lead.id);
      const sourceLink = db.prepare('SELECT lead FROM local_chats WHERE owner = ? AND source = ?').get(actor, body.source);
      if ((ownerLink && ownerLink.source !== body.source) || (sourceLink && sourceLink.lead !== lead.id)) {
        db.exec('ROLLBACK');
        return reply({ error: '这个客户与本机单聊的关联有冲突，请核对账号和客户' }, 409);
      }
      if (!ownerLink) db.prepare('INSERT INTO local_chats VALUES (?, ?, ?)').run(actor, lead.id, body.source);
      const changes = upsertMessages(db, actor, lead.id, rows);
      if (changes.newMessages || changes.revisedMessages) markDossier(db, lead.id);
      const { count } = db.prepare('SELECT count(*) count FROM local_chat_messages WHERE owner = ? AND lead = ?').get(actor, lead.id);
      db.exec('COMMIT');
      return reply({ customer: lead.name, stored: count });
    } finally { db.close(); }
  }

  async function onboard(request, actor, leadsFor) {
    if (!actor.tenant || !actor.employee || !actor.owner || actor.owner === 'manager') {
      return reply({ error: '请使用公司的销售账号' }, 403);
    }
    if (request.method === 'GET') return reply({ source: currentSource(actor) });
    if (!request.headers.get('content-type')?.startsWith('application/json')) return reply({ error: '提交格式有误' }, 415);
    let body;
    try { body = await request.json(); }
    catch { return reply({ error: '提交格式有误' }, 400); }
    if (typeof body?.source !== 'string' || !digest.test(body.source) || !['confirm', 'batch'].includes(body.action)) {
      return reply({ error: '本机来源格式有误' }, 400);
    }
    if (body.action === 'confirm') {
      const db = open();
      try {
        db.exec('BEGIN IMMEDIATE');
        const binding = db.prepare('SELECT employee FROM employee_chat_sources WHERE tenant = ? AND source = ?')
          .get(actor.tenant, body.source);
        if (binding && binding.employee !== actor.employee) {
          return reply({ error: '此本机来源已由另一名员工确认，请在本机切换到自己的企微账号' }, 409);
        }
        db.prepare(`INSERT INTO employee_chat_sources VALUES (?, ?, ?, ?)
          ON CONFLICT (tenant, source) DO UPDATE SET label = excluded.label`)
          .run(actor.tenant, body.source, actor.employee, clean(body.label, 100) || '本机企微来源');
        db.prepare(`INSERT INTO employee_chat_active VALUES (?, ?, ?)
          ON CONFLICT (tenant, employee) DO UPDATE SET source = excluded.source`).run(actor.tenant, actor.employee, body.source);
        db.exec('COMMIT');
        return reply({ source: currentSource(actor) });
      } finally { db.close(); }
    }

    const rows = parseRows(body.messages);
    if (typeof body.conversation !== 'string' || !digest.test(body.conversation) ||
        typeof body.batch !== 'string' || !digest.test(body.batch) || !rows ||
        !['external', 'confirmed-external'].includes(body.kind)) return reply({ error: '客户或消息格式有误' }, 400);
    const leads = leadsFor(actor.owner);
    const db = open();
    try {
      db.exec('BEGIN IMMEDIATE');
      const active = db.prepare('SELECT source FROM employee_chat_active WHERE tenant = ? AND employee = ?').get(actor.tenant, actor.employee);
      if (active?.source !== body.source) return reply({ error: '请先确认当前本机企微来源' }, 409);
      const payload = hash(body);
      const saved = db.prepare('SELECT payload, receipt FROM employee_chat_batches WHERE tenant = ? AND source = ? AND batch = ?')
        .get(actor.tenant, body.source, body.batch);
      if (saved) return saved.payload === payload ? reply(JSON.parse(saved.receipt)) : reply({ error: '此批次内容已变化，请重新读取' }, 409);

      const thread = db.prepare('SELECT owner, lead, last_name FROM employee_chat_threads WHERE tenant = ? AND source = ? AND conversation = ?')
        .get(actor.tenant, body.source, body.conversation);
      const legacy = typeof body.legacy === 'string' && digest.test(body.legacy)
        ? db.prepare('SELECT lead FROM local_chats WHERE owner = ? AND source = ?').get(actor.owner, body.legacy) : null;
      const external = typeof body.externalId === 'string' && body.externalId
        ? leads.filter(lead => lead.wecom?.externalId === body.externalId) : [];
      const identifiers = new Set([thread?.lead, legacy?.lead, ...external.map(lead => lead.id)].filter(Boolean));
      if (identifiers.size > 1) return reply({ error: '此会话的历史客户关联存在冲突，请先核对' }, 409);
      const [existingId] = identifiers;
      const existing = existingId && leads.find(lead => lead.id === existingId);
      if ((thread && thread.owner !== actor.owner) || (existingId && !existing)) {
        return reply({ error: '原客户的归属已变化，请核对后再同步' }, 409);
      }
      const name = clean(body.name, 140);
      const newId = 'local-wecom-' + hash([actor.tenant, body.source, body.conversation]);
      const lead = existing || {
        id: newId, name: name || '企微客户', owner: { id: actor.owner, name: actor.name },
        source: '企微本机导入', enteredAt: null, importedAt: new Date().toISOString(),
        stage: '待首联', events: [], wecom: { local: true }, localWeComImported: true,
      };
      let updatedCustomers = 0;
      if (!existing) db.prepare('INSERT INTO employee_chat_leads VALUES (?, ?, ?)').run(lead.id, actor.owner, JSON.stringify(lead));
      else if (lead.localWeComImported && thread && name && lead.name === thread.last_name && name !== lead.name) {
        db.prepare('UPDATE employee_chat_leads SET body = ? WHERE id = ? AND owner = ?')
          .run(JSON.stringify({ ...lead, name }), lead.id, actor.owner);
        updatedCustomers = 1;
      }
      db.prepare(`INSERT INTO employee_chat_threads VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (tenant, source, conversation) DO UPDATE SET last_name = excluded.last_name`)
        .run(actor.tenant, body.source, body.conversation, actor.owner, lead.id, name || thread?.last_name || lead.name);
      const receipt = { customerId: lead.id, newCustomers: existing ? 0 : 1, updatedCustomers,
        matchNeedsReview: !existing && name && leads.some(item => item.name === name) ? 1 : 0,
        ...upsertMessages(db, actor.owner, lead.id, rows) };
      if (receipt.newCustomers || receipt.updatedCustomers || receipt.newMessages || receipt.revisedMessages) markDossier(db, lead.id);
      db.prepare('INSERT INTO employee_chat_batches VALUES (?, ?, ?, ?, ?)')
        .run(actor.tenant, body.source, body.batch, payload, JSON.stringify(receipt));
      db.exec('COMMIT');
      return reply(receipt);
    } finally { db.close(); }
  }

  return { summary, receive, onboard, importedLeads, saveImportedLeads, queueDossier, dossierJobs, dossierJob, finishDossier };
}
