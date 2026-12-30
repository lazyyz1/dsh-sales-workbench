// Offline only. Never initialize the workbench, M1, their migrations or any publishers.
import { DatabaseSync } from 'node:sqlite';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCustomerAccess } from '../sales-inbox/modules/mobile-api/customer-access.mjs';
import { businessTimezone, validBusinessDate } from '../sales-inbox/business-clock.mjs';
import { acquisitionKind, intakeDay, ledgerMethod, reconcileAdditions } from '../sales-inbox/modules/intake-master/acquisition.mjs';
import { bindingAt } from '../sales-inbox/modules/intake-master/facts.mjs';
import { ownershipDiff, ownershipEvidence } from '../sales-inbox/modules/intake-master/ownership-review.mjs';
import { createSalesPolicy } from '../sales-inbox/sales-access-policy.mjs';
import { validWeComId, weComCustomerId } from '../sales-inbox/wecom-leads.mjs';

const tally = (rows, field) => Object.fromEntries([...Map.groupBy(rows, row => row[field])].map(([k,v]) => [k,v.length]));
const hasTable = (db, table) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);

function snapshotDate(value) {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value)))
    throw new TypeError('Missing snapshot time or timezone');
  return new Date(value).toISOString();
}

function source(meta) {
  if (!/^[0-9a-f]{7,40}$/.test(meta?.revision)) throw new TypeError('Missing source revision');
  return { revision: meta.revision, capturedAt: snapshotDate(meta.capturedAt) };
}

// Missing tables mean "not observed", not an empty queue. Never load payloads, credentials or media.
export function transferBacklog(core, m1, tenant, corpId) {
  const counts = (db,table,sql,...params) => {
    if (!hasTable(db,table)) return null;
    const rows = db.prepare(sql).all(...params);
    return Object.fromEntries(rows.map(row => [row.state,row.n]));
  };
  return {
    screenshots:counts(core,'screenshot_jobs',`SELECT state,count(*) n FROM screenshot_jobs
      WHERE tenant_key=? AND corp_id=? GROUP BY state`,tenant,corpId),
    recordings:counts(core,'audio_transcription_jobs',`SELECT j.state,count(*) n FROM audio_transcription_jobs j
      JOIN phone_recordings r USING(recording_id,customer_id) JOIN customers c ON c.id=j.customer_id
      WHERE r.tenant=? AND c.body->>'$.wecom.corpId'=? GROUP BY j.state`,tenant,corpId),
    archive:counts(core,'documents',`SELECT d.body->>'$.phase' state,count(*) n FROM documents d
      JOIN customers c ON c.id=d.body->>'$.customerId' WHERE d.namespace='customer-followup-outbox'
      AND c.body->>'$.wecom.corpId'=? AND (c.body->>'$.tenantKey' IS NULL OR c.body->>'$.tenantKey'=?)
      AND d.body->>'$.phase' IN ('queued','creating','writing-document','partial','retry','permission-denied','needs-review','waiting-target')
      GROUP BY state`,corpId,tenant),
    intake:counts(m1,'publish_receipts',`SELECT kind || '/' || status state,count(*) n FROM publish_receipts
      WHERE corp_id=? AND status IN ('pending','sending','needs-review') GROUP BY kind,status`,corpId),
  };
}

// Scan the whole tenant/corp history. A date filter could hide an older batch
// that an unclassified reader would still count after a binary rollback.
function rollbackExposure(db, tenant, corpId) {
  const where = "tenant_key=? AND corp_id=? AND state_changed=1 AND event_type IN ('added','re_added')";
  const isolatedAdditions = hasTable(db, 'intake_replay_facts') ? db.prepare(
    'SELECT count(*) n FROM intake_replay_facts WHERE ' + where).get(tenant, corpId).n : 0;
  const fields = new Set(db.prepare('PRAGMA table_info(intake_event_facts)').all().map(c => c.name));
  const live = fields.has('acquisition_kind') ? db.prepare(`SELECT count(*) liveVersionedAdditions,
    count(*) FILTER (WHERE acquisition_kind <> 'external') legacyMiscounts
    FROM intake_event_facts WHERE ${where} AND acquisition_kind IS NOT NULL`).get(tenant, corpId)
    : { liveVersionedAdditions: 0, legacyMiscounts: 0 };
  return { isolatedAdditions, ...live, requiresIsolation: live.liveVersionedAdditions > 0 };
}

export function auditSalesIntake(core, m1, manifest, salt) {
  const { tenant, corpId, from, through } = manifest;
  if (!tenant || !validWeComId(corpId) || !validBusinessDate(from) || !validBusinessDate(through) ||
      through < from || typeof salt !== 'string' || salt.length < 16) throw new TypeError('Invalid audit scope or salt');
  const token = (...parts) => createHmac('sha256', salt).update(JSON.stringify([tenant, corpId, ...parts])).digest('hex').slice(0, 24);
  const scope = { company: token('company'), from, through, timezone: businessTimezone, cutoff: '22:00',
    workbench: source(manifest.workbench), intake: source(manifest.intake) };
  const storage = { read: fn => fn(core), doc: namespace => ({
    get: key => JSON.parse(core.prepare('SELECT body FROM documents WHERE namespace=? AND key=?').get(namespace,key)?.body ?? 'null')
  }) };
  const people = new Map(core.prepare('SELECT id,feishu_tenant FROM people').all().map(p => [p.id, p.feishu_tenant]));
  const { companyProof } = createCustomerAccess({ storage, configuredCorps: () =>
    manifest.verifiedCompany === true ? [corpId] : [] }).snapshot({
    actor: { tenantId: tenant }, workspaceTenant: () => tenant, ownerTenantFor: id => people.get(id),
  });
  const cards = new Map(core.prepare(`SELECT id,body FROM customers
    WHERE json_extract(body,'$.wecom.corpId')=? ORDER BY id`).all(corpId).map(row => [row.id, JSON.parse(row.body)]));
  const jobs = hasTable(core, 'customer_dossier_jobs') ? new Map(core.prepare(`SELECT lead,
    CASE WHEN issue<>'' THEN 'issue' WHEN due IS NOT NULL THEN 'queued' ELSE 'idle' END status
    FROM customer_dossier_jobs`).all().map(r => [r.lead, r.status])) : new Map();
  const provisional = new Set(m1.prepare('PRAGMA table_info(intake_ledger)').all().map(r => r.name)).has('time_provisional');
  const ledger = m1.prepare(`SELECT corp_id,customer_id,external_userid,follow_userid,relation_epoch,entered_at,add_way,
    ${provisional ? 'time_provisional' : '0 AS time_provisional'},
    friend_status FROM intake_ledger WHERE corp_id=? ORDER BY customer_id,entered_at,follow_userid`).all(corpId);
  const relations = Map.groupBy(ledger, r => r.customer_id);
  // Only grants visible in the closed snapshot can be verified offline. Never load runtime config.
  const policy = createSalesPolicy({storage,office:{}});
  const ownershipReview = ownershipDiff(core,{tenant,corp:corpId,companyProof,
    cards:Array.from(cards,([id,body])=>({id,body})),now:Date.parse(scope.workbench.capturedAt),
    evidence:ownershipEvidence(m1,corpId,Date.parse(scope.intake.capturedAt),ledger),
    eligible:id=>{
      const person = core.prepare('SELECT * FROM people WHERE id=?').get(id);
      const access = core.prepare('SELECT roles FROM people_access WHERE person_id=?').get(id);
      return policy.resolve(person,access && JSON.parse(access.roles)).plugins.sales;
    }}).summary;
  const customers = [];
  for (const [id, card] of cards) {
    const { memberId } = card.wecom;
    const matches = relations.get(id) || [];
    const active = matches.filter(r => r.friend_status === 'active');
    const alignment = !matches.length ? 'workbench_only' : !active.length ? 'no_active_relation' :
      active.length > 1 && active[0].entered_at === active[1].entered_at ? 'ambiguous_primary' :
      active[0].follow_userid !== memberId ? 'different_primary' : 'matched';
    const proof = id === card.id ? companyProof(card) : { decision: 'review', reason: 'invalid_source' };
    const review = proof.decision !== 'review' ? proof.decision :
      ['missing_member','unverified_company','invalid_source'].includes(proof.reason) ? 'insufficient' : 'conflict';
    customers.push({ customer: token('customer', id), account: token('account', memberId), ...proof, review,
      alignment, active: active.length, archiveJob: jobs.get(id) ?? 'none' });
  }
  const intakeOnly = [...relations.keys()].filter(id => !cards.has(id)).map(id => token('customer', id));
  const cols = new Set(m1.prepare('PRAGMA table_info(intake_events)').all().map(r => r.name));
  const events = m1.prepare(`SELECT event_key eventKey,corp_id corpId,customer_id customerId,external_userid externalId,
    follow_userid followUserId,relation_epoch relationEpoch,entered_at enteredAt,type,state_code stateCode,
    ${cols.has('state_changed') ? 'state_changed' : '0'} stateChanged,
    ${cols.has('time_provisional') ? 'time_provisional' : '0'} timeProvisional,
    ${cols.has('add_way') ? 'add_way' : 'NULL'} addWay FROM intake_events WHERE corp_id=? ORDER BY seq`).all(corpId);
  for (const e of events) {
    if (weComCustomerId(corpId, e.externalId) !== e.customerId) throw new Error('Invalid M1 customer identity');
    e.stateChanged = Boolean(e.stateChanged);
  }
  const additions = reconcileAdditions(events);
  function operator(member, enteredAt) {
    const binding = bindingAt(core, tenant, corpId, member, enteredAt);
    return binding ? token('employee', binding.employee_id) : null;
  }
  const rows = [];
  const seen = new Map();
  for (const item of additions) {
    const { customerId, followUserId, enteredAt, relationEpoch } = item;
    const member = relations.get(customerId)?.find(r => r.follow_userid === followUserId && r.relation_epoch === relationEpoch);
    const method = ledgerMethod(item, member);
    const supplement = !item.addWay && method;
    const conflict = item.conflict || Boolean(method && item.addWay && item.addWay !== method);
    const addWay = item.addWay || method;
    const key = JSON.stringify([customerId, followUserId, enteredAt]);
    const row = { customer: token('customer', customerId), account: token('account', followUserId),
      epoch: relationEpoch, day: item.day, employee: operator(followUserId, enteredAt),
      kind: acquisitionKind({ ...item, addWay, conflict }),
      evidence: item.evidence.map(k => token('event', k)), method: addWay, channelRecorded: Boolean(item.stateCode),
      source: supplement ? 'same_epoch_ledger' : 'm1', conflict };
    rows.push(row);
    if (seen.has(key)) {
      row.kind = seen.get(key).kind = 'pending';
      row.conflict = seen.get(key).conflict = true;
    }
    seen.set(key, row);
  }
  for (const [id, card] of cards) {
    for (const r of card.wecom.relations ?? []) {
      const key = JSON.stringify([id, r.memberId, r.enteredAt]);
      const match = seen.get(key);
      if (match) {
        match.pollMatched = true;
        if (r.conflict || (r.addWay && match.method && r.addWay !== match.method)) {
          match.conflict = true;
          match.kind = 'pending';
        } else if (!match.method && r.addWay && !match.conflict) {
          match.method = r.addWay;
          match.kind = acquisitionKind(r);
          match.source = 'same_time_poll';
        }
        continue;
      }
      const row = { customer: token('customer', id), account: token('account', r.memberId), epoch: null,
        day: intakeDay(r.enteredAt), employee: operator(r.memberId, r.enteredAt),
        kind: acquisitionKind({ ...r, backfill: card.wecom.backfill }),
        source: 'poll_only', method: r.addWay, channelRecorded: Boolean(r.state),
        evidence: [token('poll', key)] };
      rows.push(row);
      seen.set(key, row);
    }
  }
  const inWindow = rows.filter(r => r.day && r.day >= from && r.day <= through);
  return { scope, rollback: rollbackExposure(core, tenant, corpId),
    queues:transferBacklog(core,m1,tenant,corpId), counts: { customers: customers.length, access: tally(customers, 'decision'),
    review: tally(customers, 'review'), reasons: tally(customers, 'reason'),
    alignment: tally(customers, 'alignment'), ownershipReview, intakeOnly: intakeOnly.length,
    archiveJobs: tally(customers, 'archiveJob'), additions: tally(inWindow, 'kind') },
    customers, intakeOnly, additions: inWindow, undated: rows.filter(r => !r.day) };
}

// Accept only closed, explicitly selected copies in the ignored local audit directory.
export function auditFiles(manifestFile, salt) {
  const root = realpathSync(fileURLToPath(new URL('../.local/', import.meta.url)));
  function local(path) {
    const file = realpathSync(path);
    const rel = relative(root, file);
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Expected a local snapshot under .local/');
    return file;
  }
  const manifestPath = local(manifestFile);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const databases = [];
  try {
    const hashes = [];
    for (const entry of [manifest.workbench, manifest.intake]) {
      const file = local(resolve(dirname(manifestPath), entry.file));
      if (!/\.snapshot\.sqlite$/i.test(file) || ['-wal','-shm','-journal'].some(ext => existsSync(file + ext)))
        throw new Error('Expected a closed .snapshot.sqlite copy');
      hashes.push(createHash('sha256').update(readFileSync(file)).digest('hex'));
      const db = new DatabaseSync(file, { readOnly: true });
      databases.push(db);
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
    }
    const report = auditSalesIntake(...databases, manifest, salt);
    report.scope.workbench.sha256 = hashes[0];
    report.scope.intake.sha256 = hashes[1];
    return report;
  } finally {
    for (const db of databases) db.close();
  }
}

if (import.meta.main) {
  console.log(JSON.stringify(auditFiles(process.argv[2], process.env.SALES_AUDIT_SALT), null, 2));
}
