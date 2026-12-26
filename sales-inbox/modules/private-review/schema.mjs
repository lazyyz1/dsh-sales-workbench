// These triggers also cover direct SQL changes and revocations while the pilot is off.
const invalidate = reason => `UPDATE sales_private_reviews SET status='invalidated',
  payload_json=NULL, lease=NULL, lease_expires_at=NULL, invalidated_reason='${reason}',
  invalidated_at=round(unixepoch('now','subsec')*1000), updated_at=round(unixepoch('now','subsec')*1000)
  WHERE status!='invalidated' AND `;

export function ensurePrivateReviewSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS sales_private_reviews (
    id TEXT PRIMARY KEY NOT NULL, tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    owner_person_id TEXT NOT NULL, creator_person_id TEXT NOT NULL CHECK(creator_person_id=owner_person_id),
    employment_epoch TEXT NOT NULL, owner_relation_version TEXT NOT NULL, binding_version TEXT NOT NULL,
    purchase_id TEXT NOT NULL DEFAULT '', material_version_hash TEXT NOT NULL,
    prompt_version TEXT NOT NULL, rule_version TEXT NOT NULL, knowledge_version TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK(status IN ('queued','running','ready','insufficient','stale','failed','invalidated')),
    trigger_kind TEXT NOT NULL CHECK(trigger_kind IN ('screenshot','recording','markdown','paste')),
    trigger_source_id TEXT NOT NULL, trigger_at INTEGER NOT NULL, window_start_at INTEGER NOT NULL, due_at INTEGER NOT NULL,
    lease TEXT, lease_expires_at INTEGER, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
    payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)),
    invalidated_reason TEXT, invalidated_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    CHECK(status!='invalidated' OR (payload_json IS NULL AND lease IS NULL AND lease_expires_at IS NULL))
  );
  CREATE INDEX IF NOT EXISTS private_review_owner ON sales_private_reviews
    (tenant_key,corp_id,customer_id,owner_person_id,status,updated_at);
  CREATE INDEX IF NOT EXISTS private_review_queue ON sales_private_reviews(status,due_at);
  CREATE INDEX IF NOT EXISTS private_review_lease ON sales_private_reviews(status,lease_expires_at);
  CREATE INDEX IF NOT EXISTS private_review_customer ON sales_private_reviews(customer_id);
  CREATE INDEX IF NOT EXISTS private_review_person ON sales_private_reviews(owner_person_id);
  CREATE TABLE IF NOT EXISTS sales_private_review_sources (
    review_id TEXT NOT NULL REFERENCES sales_private_reviews(id) ON DELETE CASCADE,
    tenant_key TEXT NOT NULL, corp_id TEXT NOT NULL, customer_id TEXT NOT NULL,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('screenshot_batch','evidence_message','recording','markdown','paste_note')),
    source_id TEXT NOT NULL, source_version TEXT NOT NULL, occurred_at TEXT, uploaded_at TEXT,
    PRIMARY KEY(review_id,source_kind,source_id)
  );
  CREATE INDEX IF NOT EXISTS private_review_source ON sales_private_review_sources
    (tenant_key,corp_id,customer_id,source_kind,source_id);
  CREATE INDEX IF NOT EXISTS private_review_recording ON sales_private_review_sources
    (tenant_key,customer_id,source_id) WHERE source_kind='recording';
  CREATE TRIGGER IF NOT EXISTS private_review_terminal BEFORE UPDATE ON sales_private_reviews
    WHEN OLD.status='invalidated' BEGIN SELECT RAISE(ABORT,'private review invalidated'); END;
  CREATE TRIGGER IF NOT EXISTS private_review_transfer AFTER UPDATE ON customers
    WHEN OLD.owner_id IS NOT NEW.owner_id OR NEW.body->>'$.wecom.removed'=1
      OR NEW.body->>'$.crmV2.contactRestricted'=1 OR OLD.body->>'$.tenantKey' IS NOT NEW.body->>'$.tenantKey'
      OR OLD.body->>'$.wecom.corpId' IS NOT NEW.body->>'$.wecom.corpId'
    BEGIN ${invalidate('customer_changed')} customer_id=OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS private_review_delete AFTER DELETE ON customers
    BEGIN DELETE FROM sales_private_reviews WHERE customer_id=OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS private_review_offboard AFTER UPDATE ON people
    WHEN NEW.status!='active' OR NEW.sales_removed=1 OR NEW.roster_dismissed=1
      OR OLD.sales_epoch IS NOT NEW.sales_epoch OR OLD.feishu_tenant IS NOT NEW.feishu_tenant
    BEGIN ${invalidate('person_revoked')} owner_person_id=OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS private_review_credentials AFTER INSERT ON people_events
    WHEN NEW.detail->>'$.credentialsRevoked'=1
    BEGIN ${invalidate('person_revoked')} owner_person_id=NEW.person_id; END;
  CREATE TRIGGER IF NOT EXISTS private_review_person_delete AFTER DELETE ON people
    BEGIN DELETE FROM sales_private_reviews WHERE owner_person_id=OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS private_review_binding_update AFTER UPDATE ON employee_wecom_accounts
    WHEN OLD.status IS NOT NEW.status OR OLD.binding_status IS NOT NEW.binding_status OR OLD.user_id IS NOT NEW.user_id
      OR OLD.corp_id IS NOT NEW.corp_id OR OLD.employee_id IS NOT NEW.employee_id OR OLD.bound_at IS NOT NEW.bound_at
      OR OLD.is_primary IS NOT NEW.is_primary
    BEGIN
      ${invalidate('binding_changed')} owner_person_id=OLD.employee_id AND binding_version LIKE OLD.id||':%';
      ${invalidate('binding_changed')} owner_person_id=NEW.employee_id AND binding_version='unbound'
        AND NEW.status='active' AND NEW.binding_status='verified';
    END;
  CREATE TRIGGER IF NOT EXISTS private_review_binding_delete AFTER DELETE ON employee_wecom_accounts
    BEGIN ${invalidate('binding_changed')} owner_person_id=OLD.employee_id AND binding_version LIKE OLD.id||':%'; END;
  CREATE TRIGGER IF NOT EXISTS private_review_binding_insert AFTER INSERT ON employee_wecom_accounts
    WHEN NEW.status='active' AND NEW.binding_status='verified'
    BEGIN ${invalidate('binding_changed')} owner_person_id=NEW.employee_id AND binding_version='unbound'; END;`);
}

// Material stores are initialized lazily and can also run standalone without the workbench.
export function installSourceTriggers(db, store) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='sales_private_review_sources'").get()) return;
  const source = (kind, id, scope) => `${invalidate('source_changed')} id IN (
    SELECT review_id FROM sales_private_review_sources WHERE ${scope} AND source_kind=${kind} AND source_id=${id});`;
  if (store === 'evidence') {
    for (const [table, kind, id, tenant, changed] of [
      ['confirmed_screenshot_batches','screenshot_batch','batch_id','tenant_id','OLD.evidence_ids_json IS NOT NEW.evidence_ids_json'],
      ['evidence_messages','evidence_message','id','tenant_key','OLD.version IS NOT NEW.version'],
    ]) {
      const update = source(`'${kind}'`, 'OLD.' + id, `tenant_key=OLD.${tenant} AND corp_id=OLD.corp_id AND customer_id=OLD.customer_id`);
      db.exec(`CREATE TRIGGER IF NOT EXISTS private_review_${kind} AFTER UPDATE ON ${table}
        WHEN NEW.revoked_at IS NOT NULL OR ${changed} BEGIN ${update} END;
        CREATE TRIGGER IF NOT EXISTS private_review_${kind}_delete AFTER DELETE ON ${table} BEGIN ${update} END;`);
    }
  } else if (store === 'speaker') {
    for (const [event,ref] of [['INSERT','NEW'],['UPDATE','OLD'],['DELETE','OLD']]) {
      const update = source(`CASE WHEN ${ref}.id LIKE 'md-%' THEN 'markdown' ELSE 'recording' END`,
        ref+'.id', `tenant_key=${ref}.tenant AND corp_id=${ref}.corp AND customer_id=${ref}.customer`);
      db.exec(`CREATE TRIGGER IF NOT EXISTS private_review_speaker_${event} AFTER ${event} ON speaker_reviews
        BEGIN ${update} END;`);
    }
  } else if (store === 'audio') {
    const update = source("'recording'",'OLD.recording_id','tenant_key=OLD.tenant AND customer_id=OLD.customer_id');
    db.exec(`CREATE TRIGGER IF NOT EXISTS private_review_audio AFTER UPDATE ON phone_recordings
      WHEN NEW.body->>'$.revokedAt' IS NOT NULL OR NEW.body->>'$.state' IS NOT 'ready'
        OR OLD.body->>'$.transcriptVersion' IS NOT NEW.body->>'$.transcriptVersion'
      BEGIN ${update} END;
      CREATE TRIGGER IF NOT EXISTS private_review_audio_delete AFTER DELETE ON phone_recordings BEGIN ${update} END;`);
  }
}
