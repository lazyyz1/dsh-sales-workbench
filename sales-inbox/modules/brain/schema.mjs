export function ensureBrainSchema(db) {
  const purgePerson = `
    DELETE FROM brain_turns WHERE person_id=OLD.id;
    DELETE FROM brain_requests WHERE person_id=OLD.id;
    DELETE FROM brain_conversations WHERE person_id=OLD.id;`;
  db.exec(`
    CREATE TABLE IF NOT EXISTS brain_conversations (
      id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, person_id TEXT NOT NULL,
      sales_epoch INTEGER NOT NULL, auth_version TEXT NOT NULL, title TEXT NOT NULL,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS brain_history ON brain_conversations
      (tenant_key,person_id,sales_epoch,auth_version,updated_at DESC);
    CREATE INDEX IF NOT EXISTS brain_expiry ON brain_conversations(expires_at);
    CREATE TABLE IF NOT EXISTS brain_turns (
      id INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL, tenant_key TEXT NOT NULL,
      person_id TEXT NOT NULL, request_id TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('user','assistant')), content TEXT NOT NULL,
      payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)), created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS brain_turn_order ON brain_turns(conversation_id,id);
    CREATE TABLE IF NOT EXISTS brain_requests (
      id TEXT PRIMARY KEY, tenant_key TEXT NOT NULL, person_id TEXT NOT NULL,
      conversation_id TEXT NOT NULL, request_key TEXT NOT NULL, input_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed','aborted')),
      lease_token TEXT, lease_until INTEGER,
      response_json TEXT CHECK(response_json IS NULL OR json_valid(response_json)),
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS brain_requests_one_inflight
      ON brain_requests(tenant_key,person_id) WHERE status='running';
    CREATE UNIQUE INDEX IF NOT EXISTS brain_requests_idem ON brain_requests(tenant_key,person_id,request_key);
    CREATE INDEX IF NOT EXISTS brain_request_history ON brain_requests(conversation_id);

    CREATE TABLE IF NOT EXISTS boss_daily_brief_deliveries (
      tenant_key TEXT NOT NULL, boss_person_id TEXT NOT NULL, business_date TEXT NOT NULL,
      issuer_epoch INTEGER NOT NULL, app_id TEXT NOT NULL, open_id TEXT,
      send_uuid TEXT NOT NULL, message_id TEXT,
      delivery_status TEXT NOT NULL CHECK(delivery_status IN
        ('pending','sending','sent','failed','unknown','unmapped','blocked')),
      lease_token TEXT, lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL, payload_hash TEXT, last_error TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_key,boss_person_id,business_date)
    );
    CREATE INDEX IF NOT EXISTS boss_daily_brief_due ON boss_daily_brief_deliveries
      (delivery_status,next_attempt_at);
    CREATE INDEX IF NOT EXISTS boss_daily_brief_lease ON boss_daily_brief_deliveries
      (lease_until) WHERE delivery_status='sending';

    CREATE TRIGGER IF NOT EXISTS brain_conversation_delete AFTER DELETE ON brain_conversations
    BEGIN
      DELETE FROM brain_turns WHERE conversation_id=OLD.id;
      DELETE FROM brain_requests WHERE conversation_id=OLD.id;
    END;
    CREATE TRIGGER IF NOT EXISTS brain_offboard AFTER UPDATE ON people
    WHEN NEW.status IS NOT 'active' OR NEW.sales_removed OR NEW.roster_dismissed OR NEW.placeholder
      OR OLD.sales_epoch IS NOT NEW.sales_epoch OR OLD.feishu_tenant IS NOT NEW.feishu_tenant
      OR OLD.id IS NOT NEW.id
    BEGIN ${purgePerson} END;
    CREATE TRIGGER IF NOT EXISTS brain_person_delete AFTER DELETE ON people
    BEGIN ${purgePerson} END;
  `);
}
