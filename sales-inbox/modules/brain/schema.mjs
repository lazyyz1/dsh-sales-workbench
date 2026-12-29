export function ensureBrainSchema(db) {
  db.exec('SAVEPOINT ensure_brain');
  try {
    install(db);
    db.exec('RELEASE ensure_brain');
  } catch (error) {
    db.exec('ROLLBACK TO ensure_brain; RELEASE ensure_brain');
    throw error;
  }
}

function install(db) {
  const purgePerson = `
    UPDATE feishu_boss_draft_cards SET card_status=CASE WHEN card_status='pending' THEN 'blocked' ELSE card_status END,
      patch_status='idle',patch_lease_token=NULL,patch_lease_until=NULL WHERE issuer_person_id=OLD.id;
    UPDATE feishu_boss_dm_tasks SET status=CASE WHEN status='replying' THEN 'unknown'
        WHEN status IN ('pending','running') THEN 'blocked' ELSE status END,
      question_text=NULL,card_json=NULL,lease_token=NULL,lease_until=NULL
      WHERE person_id=OLD.id;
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
    CREATE INDEX IF NOT EXISTS brain_request_history ON brain_requests(conversation_id);

    CREATE TABLE IF NOT EXISTS brain_budget_charges (
      tenant_key TEXT NOT NULL, person_id TEXT NOT NULL, request_id TEXT NOT NULL,
      business_date TEXT NOT NULL, charged_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_key,person_id,request_id)
    );
    CREATE TABLE IF NOT EXISTS feishu_boss_dm_tasks (
      tenant_key TEXT NOT NULL, app_id TEXT NOT NULL, event_id TEXT NOT NULL, message_id TEXT NOT NULL,
      chat_id TEXT NOT NULL, open_id TEXT NOT NULL, person_id TEXT NOT NULL, sales_epoch INTEGER NOT NULL,
      auth_version TEXT, switch_hash TEXT, question_text TEXT, conversation_id TEXT, request_id TEXT,
      status TEXT NOT NULL CHECK(status IN ('pending','running','replying','sent','unknown','failed','blocked')),
      reply_uuid TEXT NOT NULL, reply_message_id TEXT, card_json TEXT CHECK(card_json IS NULL OR json_valid(card_json)),
      lease_token TEXT, lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL, last_error TEXT, created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_key,app_id,message_id), UNIQUE(tenant_key,app_id,event_id)
    );
    CREATE INDEX IF NOT EXISTS feishu_boss_dm_due ON feishu_boss_dm_tasks(status,next_attempt_at);
    CREATE INDEX IF NOT EXISTS feishu_boss_dm_lease ON feishu_boss_dm_tasks(lease_until)
      WHERE status IN ('running','replying');
    CREATE INDEX IF NOT EXISTS feishu_boss_dm_person ON feishu_boss_dm_tasks(person_id);

    CREATE TABLE IF NOT EXISTS feishu_boss_draft_cards (
      tenant_key TEXT NOT NULL, app_id TEXT NOT NULL, open_message_id TEXT NOT NULL, directive_id TEXT NOT NULL,
      chat_id TEXT NOT NULL, issuer_person_id TEXT NOT NULL, issuer_epoch INTEGER NOT NULL, issuer_open_id TEXT NOT NULL,
      expected_version INTEGER NOT NULL, action_token_hash TEXT NOT NULL, full_dnd INTEGER NOT NULL DEFAULT 0,
      card_status TEXT NOT NULL DEFAULT 'pending' CHECK(card_status IN ('pending','confirmed','cancelled','expired','blocked')),
      patch_status TEXT NOT NULL DEFAULT 'idle' CHECK(patch_status IN ('idle','pending','patching','synced','failed')),
      patch_attempts INTEGER NOT NULL DEFAULT 0, patch_lease_token TEXT, patch_lease_until INTEGER,
      patch_next_attempt_at INTEGER NOT NULL DEFAULT 0, synced_state TEXT, last_error TEXT,
      expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_key,app_id,open_message_id,directive_id),
      UNIQUE (tenant_key,app_id,open_message_id)
    );
    CREATE INDEX IF NOT EXISTS feishu_boss_draft_cards_patch ON feishu_boss_draft_cards(patch_status,patch_next_attempt_at);
    CREATE INDEX IF NOT EXISTS feishu_boss_draft_cards_person ON feishu_boss_draft_cards(issuer_person_id);
    CREATE INDEX IF NOT EXISTS feishu_boss_draft_cards_directive ON feishu_boss_draft_cards(directive_id);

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
  `);
  for (const table of ['brain_conversations','brain_requests']) {
    const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
    const add = (column, type) => {
      if (!columns.has(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    };
    add('channel', "TEXT NOT NULL DEFAULT 'web'");
    add('channel_app_id', "TEXT NOT NULL DEFAULT ''");
    if (table === 'brain_conversations') add('channel_chat_id','TEXT');
  }
  // Replace old definitions atomically. The one-inflight index stays company/person wide.
  const definition = name => db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name)?.sql;
  const idem = definition('brain_requests_idem');
  if (idem && !idem.includes('channel_app_id')) db.exec('DROP INDEX brain_requests_idem');
  const departure = db.prepare('PRAGMA table_info(people)').all().some(c => c.name === 'company_departure_source');
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS brain_requests_idem
      ON brain_requests(tenant_key,person_id,channel,channel_app_id,request_key);
    CREATE INDEX IF NOT EXISTS brain_channel_history ON brain_conversations
      (tenant_key,person_id,channel,channel_app_id,channel_chat_id,sales_epoch,auth_version,updated_at DESC);
  `);
  const triggers = {
    brain_offboard:`AFTER UPDATE ON people
    WHEN NEW.status IS NOT 'active' OR NEW.sales_removed OR NEW.roster_dismissed OR NEW.placeholder
      OR OLD.sales_epoch IS NOT NEW.sales_epoch OR OLD.feishu_tenant IS NOT NEW.feishu_tenant
      OR OLD.id IS NOT NEW.id
      ${departure ? "OR coalesce(NEW.company_departure_source,'')<>''" : ''}
    BEGIN ${purgePerson} END`,
    brain_person_delete:`AFTER DELETE ON people BEGIN ${purgePerson} END`,
  };
  const normalize = sql => sql?.trim().replace(/;$/, '').replace(/\s+/g,' ');
  for (const [name,body] of Object.entries(triggers)) {
    const expected = `CREATE TRIGGER ${name} ${body}`;
    if (normalize(definition(name)) === normalize(expected)) continue;
    db.exec(`DROP TRIGGER IF EXISTS ${name}; ${expected};`);
  }
}
