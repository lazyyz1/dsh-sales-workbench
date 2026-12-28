// All SQL identifiers and predicates below are internal constants. No connection-local
// UDFs: revocation must work on other connections, even with the feature disabled.
const changed = fields => fields.split(' ').map(key => `OLD.${key} IS NOT NEW.${key}`).join(' OR ');
const jsonChanged = fields => fields.split(' ').map(key =>
  `OLD.body->>'$.${key}' IS NOT NEW.body->>'$.${key}'`).join(' OR ');

const stores = {
  evidence: [
    ['confirmed_screenshot_batches','screenshot_batch','batch_id','tenant_id',
      `NEW.revoked_at IS NOT NULL OR ${changed('committed_at corp_id customer_id')}`],
    ['evidence_messages','evidence_message','id','tenant_key',
      `NEW.revoked_at IS NOT NULL OR ${changed('version corp_id customer_id')}`],
  ],
  audio: [
    ['phone_recordings','recording','recording_id','tenant',
      `OLD.customer_id IS NOT NEW.customer_id OR CASE WHEN json_valid(NEW.body) AND json_valid(OLD.body)
       THEN NEW.body->>'$.revokedAt' IS NOT NULL OR ${jsonChanged('transcriptVersion tenant customerId id corpId')}
       ELSE 1 END`],
  ],
  speaker: [
    ['transcript_materials','markdown','id','tenant',changed('hash corp customer')],
  ],
  core: [
    // Deal keys and customer IDs are globally unique. Legacy deals have no tenant field.
    ['documents','deal','key',null,
      `${changed('namespace version')} OR NEW.body->>'$.status' IS NOT 'confirmed'
       OR NEW.body->>'$.revokedAt' IS NOT NULL OR ${jsonChanged('customerId tenantKey tenant corpId')}`,
      "OLD.namespace='customer-deals'"],
    ['customers','customer','id',null,
      `${jsonChanged('tenantKey id wecom.corpId')} OR NEW.body->>'$.deletedAt' IS NOT NULL
       OR NEW.body->>'$.deleted'=1`],
  ],
  playbook: [
    ['sales_playbook_source_cursors','manual_archive_doc','document_id','tenant_key',
      `NEW.auth_status IS NOT 'granted' OR NEW.revoked_at IS NOT NULL OR
       ${changed('source_kind grant_revision node_token grant_owner_id grant_actor_id grant_at last_seen_revision')}`,
      "OLD.source_kind='manual_archive'"],
  ],
};

function revoke(predicate) {
  return `UPDATE sales_playbook_template_sources SET source_status='revoked'
    WHERE source_status<>'revoked' AND (${predicate});`;
}

const customerMatch = "(source_group_id='customer:'||OLD.id OR customer_id=OLD.id)";
function installStore(db, table, type, id, tenant, invalid, guard='1') {
  const match = `source_type='${type}' AND source_ref=OLD.${id}` +
    (tenant ? ' AND tenant_key=OLD.'+tenant : '') + (type==='customer' ? ' OR '+customerMatch : '');
  const invalidate = revoke(match);
  // REPLACE suppresses the implicit DELETE when recursive_triggers is off.
  // A newly inserted identity must never inherit a pre-existing proof.
  const inserted = match.replaceAll('OLD.', 'NEW.');
  db.exec(`CREATE TRIGGER IF NOT EXISTS playbook_${type}_update AFTER UPDATE ON ${table}
    WHEN ${guard} AND (${changed(tenant ? id+' '+tenant : id)} OR ${invalid})
    BEGIN ${invalidate} END;
    CREATE TRIGGER IF NOT EXISTS playbook_${type}_delete AFTER DELETE ON ${table}
    WHEN ${guard} BEGIN ${invalidate} END;
    CREATE TRIGGER IF NOT EXISTS playbook_${type}_insert AFTER INSERT ON ${table}
    WHEN ${guard.replaceAll('OLD.', 'NEW.')} BEGIN ${revoke(inserted)} END;`);
}

// Compare the individual event, never the whole customer document. A second event
// with the same ID destroys the proof even when the original is still present.
function installPaste(db) {
  const events = row => `SELECT e.value FROM json_each(${row}.body,'$.events') e
    WHERE e.type='object' AND e.value->>'$.id'=source_ref`;
  db.exec(`CREATE TRIGGER IF NOT EXISTS playbook_paste_update AFTER UPDATE OF body ON customers
    WHEN OLD.body IS NOT NEW.body
    BEGIN
      ${revoke(`source_type='paste_note' AND ${customerMatch} AND (
        json_type(NEW.body,'$.events') IS NOT 'array'
        OR (SELECT count(*) FROM (${events('NEW')}))<>1
        OR NOT EXISTS (${events('NEW')} AND e.value->>'$.source'='paste' AND e.value->>'$.type'='follow'
          AND e.value->>'$.revokedAt' IS NULL AND NOT coalesce(e.value->>'$.revoked',0)
          AND e.value=(${events('OLD')})))`)}
    END;`);
}

function installSpeaker(db) {
  const invalidate = ref => revoke(`tenant_key=${ref}.tenant AND source_ref=${ref}.id
    AND source_type IN ('speaker_review','markdown','recording')`);
  db.exec(`CREATE INDEX IF NOT EXISTS playbook_speaker_source ON speaker_reviews(tenant,id,version);
    CREATE TRIGGER IF NOT EXISTS playbook_speaker_insert AFTER INSERT ON speaker_reviews
    BEGIN ${invalidate('NEW')} END;
    CREATE TRIGGER IF NOT EXISTS playbook_speaker_update AFTER UPDATE ON speaker_reviews
    WHEN ${changed('body tenant corp customer id version')}
    BEGIN ${invalidate('OLD')} ${invalidate('NEW')} END;
    CREATE TRIGGER IF NOT EXISTS playbook_speaker_delete AFTER DELETE ON speaker_reviews
    BEGIN ${invalidate('OLD')} END;`);
}

export function installPlaybookSourceTriggers(db, kind='all') {
  const exists = name => !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
  if (!exists('sales_playbook_template_sources') || !exists('sales_playbook_templates')) return;
  // B1 already indexes tenant/type/ref. Global keys and customer-wide invalidation
  // also need lookups without a tenant prefix.
  db.exec(`CREATE INDEX IF NOT EXISTS playbook_global_source ON sales_playbook_template_sources(source_type,source_ref);
    CREATE INDEX IF NOT EXISTS playbook_source_group ON sales_playbook_template_sources(source_group_id);
    CREATE INDEX IF NOT EXISTS playbook_source_customer ON sales_playbook_template_sources(customer_id);
    CREATE TRIGGER IF NOT EXISTS playbook_source_revoked AFTER UPDATE OF source_status ON sales_playbook_template_sources
    WHEN NEW.source_status='revoked'
    BEGIN
      UPDATE sales_playbook_templates SET status='source_stale', recall_paused=1,
        policy_version=policy_version+1, updated_at=round(unixepoch('now','subsec')*1000)
      WHERE tenant_key=NEW.tenant_key AND template_id=NEW.template_id AND content_version=NEW.content_version
        AND (status NOT IN ('source_stale','human_disabled') OR recall_paused=0);
    END;`);
  for (const [name, tables] of Object.entries(stores)) {
    if (kind!=='all' && kind!==name) continue;
    for (const spec of tables) if (exists(spec[0])) installStore(db,...spec);
    if (name==='speaker' && exists('speaker_reviews')) installSpeaker(db);
    if (name==='core' && exists('customers')) installPaste(db);
  }
}
