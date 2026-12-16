import { intakeDay, isAddition, reconcileAdditions } from './acquisition.mjs';

export function ensureIntakeFacts(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS intake_event_facts (
    event_key TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    follow_userid TEXT NOT NULL, owner_id TEXT NOT NULL DEFAULT '', event_type TEXT NOT NULL,
    occurred_at TEXT NOT NULL, business_date TEXT NOT NULL, state_changed INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ief_tenant_date ON intake_event_facts(tenant_key,business_date,event_type);
  CREATE INDEX IF NOT EXISTS idx_ief_corp_user_date ON intake_event_facts(corp_id,follow_userid,business_date)`);
  const columns = new Set(db.prepare('PRAGMA table_info(intake_event_facts)').all().map(c => c.name));
  for (const [key, type] of Object.entries({
    event_version: 'INTEGER', relation_epoch: 'INTEGER', add_way: 'INTEGER', ledger_add_way: 'INTEGER', state_code: 'TEXT',
    platform_at: 'TEXT', observed_at: 'TEXT', entered_at: 'TEXT', acquisition_kind: 'TEXT',
    source_seq: 'INTEGER', source_epoch: 'TEXT', prefix_hash: 'TEXT', time_provisional: 'INTEGER',
    binding_id: 'INTEGER', bound_at: 'TEXT', unbound_at: 'TEXT', method_conflict: 'INTEGER',
  })) {
    if (!columns.has(key)) db.exec('ALTER TABLE intake_event_facts ADD COLUMN ' + key + ' ' + type);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_ief_relation ON intake_event_facts
    (tenant_key,corp_id,customer_id,follow_userid,relation_epoch);
    CREATE TABLE IF NOT EXISTS intake_replay_facts AS SELECT * FROM intake_event_facts WHERE 0;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_replay_event ON intake_replay_facts(event_key);
    CREATE INDEX IF NOT EXISTS idx_replay_relation ON intake_replay_facts
    (tenant_key,corp_id,customer_id,follow_userid,relation_epoch)`);
}

// Never credit an old acquisition to the current user of a recycled account.
// A gap or an overlap in the verified intervals leaves the employee unassigned.
export function bindingAt(db, tenant, corpId, member, time) {
  if (!time || !db.prepare("SELECT 1 FROM pragma_table_info('employee_wecom_accounts') WHERE name='bound_at'").get()) return;
  const rows = db.prepare(`SELECT a.id,a.employee_id,a.bound_at,a.unbound_at,p.feishu_tenant
    FROM employee_wecom_accounts a JOIN people p ON p.id=a.employee_id
    WHERE a.corp_id=? AND a.user_id=? AND a.binding_status='verified'
    AND unixepoch(a.bound_at,'subsec')<=unixepoch(?,'subsec')
    AND ((a.unbound_at IS NULL AND a.status='active') OR unixepoch(a.unbound_at,'subsec')>unixepoch(?,'subsec'))
    LIMIT 2`).all(corpId, member, time, time);
  if (rows.length === 1 && rows[0].feishu_tenant === tenant) return rows[0];
}

// Raw timestamps, channel and method stay on their original rows. Only the derived
// business time and eligibility of the first actual add in this epoch may change.
export function recordIntakeFact(db, tenant, event, ownerId, receivedAt, replay = false) {
  // Older readers count every changed addition, irrespective of acquisition_kind.
  // Keep replay out of both their table and the daily publication triggers.
  const table = replay ? 'intake_replay_facts' : 'intake_event_facts';
  const { eventKey, corpId, customerId, followUserId, relationEpoch, type, occurredAt } = event;
  if (replay) {
    // A live reader can encounter the same v1 prefix as an earlier comparison.
    const prior = db.prepare('SELECT * FROM intake_replay_facts WHERE event_key=?').get(eventKey);
    if (prior) {
      if (prior.source_epoch !== event.instanceEpoch || prior.source_seq !== event.seq || prior.prefix_hash !== event.prefixHash ||
          prior.tenant_key !== tenant || prior.corp_id !== corpId || prior.customer_id !== customerId ||
          prior.follow_userid !== followUserId || prior.relation_epoch !== relationEpoch || prior.event_type !== type ||
          prior.platform_at !== occurredAt || prior.entered_at !== (event.enteredAt ?? null) ||
          prior.add_way !== (event.addWay ?? null) || prior.ledger_add_way !== (event.ledgerAddWay ?? null))
        throw new Error('Intake replay evidence changed');
      return false;
    }
  }
  const added = isAddition(type) && event.stateChanged === true;
  const at = added && event.enteredAt && !event.timeProvisional ? event.enteredAt : occurredAt;
  db.prepare(`INSERT INTO ${table}(event_key,tenant_key,corp_id,customer_id,follow_userid,
    owner_id,event_type,occurred_at,business_date,state_changed,created_at,event_version,relation_epoch,
    add_way,state_code,platform_at,observed_at,entered_at,acquisition_kind,source_seq,source_epoch,prefix_hash,time_provisional,ledger_add_way)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(eventKey, tenant, corpId, customerId,
      followUserId, ownerId, type, at, intakeDay(at), Number(event.stateChanged === true), receivedAt,
      event.eventVersion ?? 1, relationEpoch, event.addWay ?? null, event.stateCode ?? null, occurredAt,
      event.createdAt ?? null, event.enteredAt ?? null, added ? 'pending' : null, event.seq, event.instanceEpoch,
      event.prefixHash ?? null, Number(Boolean(event.timeProvisional)), event.ledgerAddWay ?? null);
  if (!added && type !== 'profile_updated') return true;
  const events = db.prepare(`SELECT event_key eventKey,event_type type,state_changed stateChanged,
      add_way addWay,ledger_add_way ledgerAddWay,state_code stateCode,entered_at enteredAt,time_provisional timeProvisional,
      occurred_at AS effectiveAt,acquisition_kind AS kind,method_conflict AS conflict
    FROM ${table} WHERE tenant_key=? AND corp_id=? AND customer_id=? AND follow_userid=? AND relation_epoch=?
      AND (event_type='profile_updated' OR (event_type IN ('added','re_added') AND state_changed=1))
    ORDER BY source_seq`).all(tenant, corpId, customerId, followUserId, relationEpoch)
    .map(row => ({ ...row, corpId, customerId, followUserId, relationEpoch, stateChanged: Boolean(row.stateChanged) }));
  const original = events.find(row => isAddition(row.type));
  if (!original) return true;
  const [fact] = reconcileAdditions(events);
  if (added && original.eventKey !== eventKey)
    db.prepare(`UPDATE ${table} SET acquisition_kind='duplicate' WHERE event_key=?`).run(eventKey);
  const first = added && original.eventKey === eventKey;
  if (first || original.kind !== fact.kind || Boolean(original.conflict) !== Boolean(fact.conflict) ||
      (fact.enteredAt && original.effectiveAt !== fact.enteredAt)) {
    const binding = bindingAt(db, tenant, corpId, followUserId, fact.enteredAt);
    db.prepare(`UPDATE ${table} SET acquisition_kind=?,method_conflict=?,occurred_at=coalesce(?,occurred_at),
      business_date=coalesce(?,business_date),owner_id=?,binding_id=?,bound_at=?,unbound_at=? WHERE event_key=?`)
      .run(fact.kind, Number(Boolean(fact.conflict)), fact.enteredAt ?? null, fact.day, binding?.employee_id ?? '', binding?.id ?? null,
        binding?.bound_at ?? null, binding?.unbound_at ?? null, original.eventKey);
  }
  return !added || original.eventKey === eventKey;
}
