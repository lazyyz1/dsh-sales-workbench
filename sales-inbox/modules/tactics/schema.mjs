const states = "CHECK (status IN ('draft','approved','stale','revoked'))";
export const sourceTypes = ['screenshot_batch','evidence_message','recording','speaker_review','paste_note','deal','customer'];

export function ensureTacticSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS sales_case_cards (
    tenant_key TEXT NOT NULL, case_id TEXT NOT NULL,
    source_customer_ref TEXT, source_deal_ref TEXT, source_version TEXT NOT NULL DEFAULT '',
    scenario_tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(scenario_tags_json)),
    redacted_summary TEXT NOT NULL, created_by TEXT NOT NULL, reviewer_id TEXT,
    approved_at INTEGER, revoked_at INTEGER, stale_reason TEXT,
    status TEXT NOT NULL ${states}, version INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (tenant_key, case_id)
  );
  CREATE INDEX IF NOT EXISTS tactic_status ON sales_case_cards(tenant_key,status,updated_at);
  CREATE INDEX IF NOT EXISTS tactic_customer ON sales_case_cards(source_customer_ref);
  CREATE INDEX IF NOT EXISTS tactic_deal ON sales_case_cards(source_deal_ref);
  CREATE TABLE IF NOT EXISTS sales_tactic_atoms (
    tenant_key TEXT NOT NULL, tactic_id TEXT NOT NULL, case_id TEXT NOT NULL,
    product_id TEXT NOT NULL DEFAULT '', actor_tier TEXT NOT NULL DEFAULT 'all',
    objection_tag TEXT NOT NULL DEFAULT '', scenario_tag TEXT NOT NULL DEFAULT '',
    tactic_text TEXT NOT NULL, forbidden_use TEXT NOT NULL DEFAULT '',
    usage_scope TEXT NOT NULL DEFAULT 'internal_tactic' CHECK (usage_scope = 'internal_tactic'),
    manual_rank INTEGER NOT NULL DEFAULT 100, status TEXT NOT NULL ${states},
    version INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (tenant_key, tactic_id),
    FOREIGN KEY (tenant_key, case_id) REFERENCES sales_case_cards(tenant_key, case_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS tactic_case ON sales_tactic_atoms(tenant_key,case_id);
  CREATE TABLE IF NOT EXISTS sales_case_sources (
    tenant_key TEXT NOT NULL, case_id TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK (source_type IN ('${sourceTypes.join("','")}')),
    source_id TEXT NOT NULL, source_version TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
    PRIMARY KEY (tenant_key, case_id, source_type, source_id),
    FOREIGN KEY (tenant_key, case_id) REFERENCES sales_case_cards(tenant_key, case_id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS tactic_source ON sales_case_sources(source_type,source_id,tenant_key,case_id);

  -- 审计独立保留。无 rowid，显式检查重复键，防止 REPLACE 跳过删除触发器。
  CREATE TABLE IF NOT EXISTS sales_case_audit (
    tenant_key TEXT NOT NULL, case_id TEXT NOT NULL, version INTEGER NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('create','update','approve','revoke','stale')),
    actor_id TEXT NOT NULL CHECK(length(trim(actor_id))>0),
    reason TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (tenant_key,case_id,version)
  ) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS tactic_audit_update BEFORE UPDATE ON sales_case_audit
    BEGIN SELECT RAISE(ABORT,'immutable case audit'); END;
  CREATE TRIGGER IF NOT EXISTS tactic_audit_delete BEFORE DELETE ON sales_case_audit
    BEGIN SELECT RAISE(ABORT,'immutable case audit'); END;
  CREATE TRIGGER IF NOT EXISTS tactic_audit_insert BEFORE INSERT ON sales_case_audit
    WHEN EXISTS (SELECT 1 FROM sales_case_audit WHERE tenant_key=NEW.tenant_key AND case_id=NEW.case_id AND version=NEW.version)
      OR NOT EXISTS (SELECT 1 FROM sales_case_cards WHERE tenant_key=NEW.tenant_key AND case_id=NEW.case_id
        AND version=NEW.version AND updated_at=NEW.created_at
        AND CASE NEW.action
          WHEN 'create' THEN status='draft' AND version=1 AND created_by=NEW.actor_id
          WHEN 'update' THEN status='draft' AND version>1
          WHEN 'approve' THEN status='approved' AND reviewer_id=NEW.actor_id
          WHEN 'revoke' THEN status='revoked'
          WHEN 'stale' THEN status='stale' AND NEW.actor_id='system' AND stale_reason=NEW.reason END)
    BEGIN SELECT RAISE(ABORT,'invalid case audit'); END;

  -- 撤销与失效在原事务内传播，多个原件同时撤销也只产生一条失效记录。
  CREATE TRIGGER IF NOT EXISTS tactic_transition AFTER UPDATE OF status ON sales_case_cards
    WHEN OLD.status<>NEW.status AND NEW.status IN ('approved','stale','revoked')
    BEGIN
      UPDATE sales_tactic_atoms SET status=NEW.status,version=version+1,updated_at=NEW.updated_at
        WHERE tenant_key=NEW.tenant_key AND case_id=NEW.case_id;
      INSERT INTO sales_case_audit SELECT NEW.tenant_key,NEW.case_id,NEW.version,'stale','system',
        NEW.stale_reason,NEW.updated_at WHERE NEW.status='stale';
    END;`);
  db.exec(`CREATE TABLE IF NOT EXISTS sales_private_review_tactics (
    review_id TEXT NOT NULL REFERENCES sales_private_reviews(id) ON DELETE CASCADE,
    tenant_key TEXT NOT NULL, case_id TEXT NOT NULL, tactic_id TEXT NOT NULL, case_version INTEGER NOT NULL,
    PRIMARY KEY(review_id,case_id,tactic_id)
  );
  CREATE INDEX IF NOT EXISTS review_tactic_case ON sales_private_review_tactics(tenant_key,case_id);`);
  for (const event of ['UPDATE','DELETE']) {
    const when = event==='UPDATE' ? "WHEN NEW.status<>'approved' OR NEW.version<>OLD.version" : '';
    db.exec(`CREATE TRIGGER IF NOT EXISTS review_tactic_${event} AFTER ${event} ON sales_case_cards
      ${when} BEGIN
        UPDATE sales_private_reviews SET status='invalidated',payload_json=NULL,lease=NULL,lease_expires_at=NULL,
          invalidated_reason='tactic_changed',invalidated_at=round(unixepoch('now','subsec')*1000),
          updated_at=round(unixepoch('now','subsec')*1000)
        WHERE status<>'invalidated' AND tenant_key=OLD.tenant_key AND id IN
          (SELECT review_id FROM sales_private_review_tactics WHERE tenant_key=OLD.tenant_key AND case_id=OLD.case_id);
      END;`);
  }
  for (const kind of ['core','evidence','audio','speaker']) installTacticSourceTriggers(db, kind);
}

export const staleSql = `UPDATE sales_case_cards SET status='stale',stale_reason='source_revoked',
  version=version+1,updated_at=round(unixepoch('now','subsec')*1000) WHERE status IN ('draft','approved') AND `;

// 材料表可独立、延迟初始化。客户和成交的主键在工作台内全局唯一。
const stores = {
  core: [
    ['documents','deal','key',null,`NEW.namespace IS NOT OLD.namespace OR NEW.body->>'$.status' IS NOT 'confirmed'
      OR NEW.body->>'$.revokedAt' IS NOT NULL OR NEW.body->>'$.customerId' IS NOT OLD.body->>'$.customerId'`],
    ['customers','customer','id',null,`NEW.body->>'$.tenantKey' IS NOT OLD.body->>'$.tenantKey'
      OR NEW.body->>'$.deletedAt' IS NOT NULL OR NEW.body->>'$.deleted'=1`],
  ],
  evidence: [
    ['confirmed_screenshot_batches','screenshot_batch','batch_id','tenant_id','NEW.revoked_at IS NOT NULL'],
    ['evidence_messages','evidence_message','id','tenant_key','NEW.revoked_at IS NOT NULL'],
  ],
  audio: [['phone_recordings','recording','recording_id','tenant',"NEW.body->>'$.revokedAt' IS NOT NULL"]],
};

function installSpeakerTriggers(db) {
  const revoked = "CASE WHEN json_valid(NEW.body) THEN NEW.body->>'$.revokedAt' IS NOT NULL ELSE 1 END";
  db.exec('CREATE INDEX IF NOT EXISTS tactic_speaker_source ON speaker_reviews(tenant,id,version)');
  for (const [event,ref,guard] of [
    ['INSERT','NEW',`CAST(source_version AS INTEGER)<NEW.version OR ${revoked}`],
    ['UPDATE','OLD',`NEW.body IS NOT OLD.body OR ${revoked}
      OR NEW.tenant IS NOT OLD.tenant OR NEW.corp IS NOT OLD.corp OR NEW.customer IS NOT OLD.customer
      OR NEW.id IS NOT OLD.id OR NEW.version IS NOT OLD.version`],
    ['DELETE','OLD','1'],
  ]) {
    db.exec(`CREATE TRIGGER IF NOT EXISTS tactic_speaker_review_${event.toLowerCase()} AFTER ${event} ON speaker_reviews
      BEGIN
        ${staleSql} (tenant_key,case_id) IN (SELECT tenant_key,case_id FROM sales_case_sources
          WHERE source_type='speaker_review' AND source_id=${ref}.id AND tenant_key=${ref}.tenant AND (${guard}));
      END;`);
  }
}

export function installTacticSourceTriggers(db, kind) {
  const exists = name => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
  if (!exists('sales_case_sources')) return;
  if (kind === 'speaker') {
    if (exists('speaker_reviews')) installSpeakerTriggers(db);
    return;
  }
  for (const [table,type,id,tenant,invalid] of stores[kind]) {
    if (!exists(table)) continue;
    const guard = type === 'deal' ? "OLD.namespace='customer-deals' AND " : '';
    const scope = tenant ? ' AND tenant_key=OLD.' + tenant : '';
    const ref = tenant ? '' : `source_${type}_ref=OLD.${id} OR `;
    const invalidate = `${staleSql} (${ref}(tenant_key,case_id) IN (SELECT tenant_key,case_id FROM sales_case_sources
      WHERE source_type='${type}' AND source_id=OLD.${id}${scope}));`;
    db.exec(`CREATE TRIGGER IF NOT EXISTS tactic_${type}_update AFTER UPDATE ON ${table}
      WHEN ${guard}(${invalid} OR OLD.${id} IS NOT NEW.${id}${tenant ? ' OR OLD.'+tenant+' IS NOT NEW.'+tenant : ''})
      BEGIN ${invalidate} END;
      CREATE TRIGGER IF NOT EXISTS tactic_${type}_delete AFTER DELETE ON ${table}
      WHEN ${guard}1 BEGIN ${invalidate} END;`);
  }
  if (kind === 'core' && exists('customers')) db.exec(`CREATE TRIGGER IF NOT EXISTS tactic_paste_update AFTER UPDATE OF body ON customers
    WHEN EXISTS (SELECT 1 FROM sales_case_cards WHERE source_customer_ref=OLD.id AND status IN ('draft','approved'))
    BEGIN
      ${staleSql} source_customer_ref=OLD.id AND EXISTS (
        SELECT 1 FROM sales_case_sources s WHERE s.tenant_key=sales_case_cards.tenant_key
          AND s.case_id=sales_case_cards.case_id AND s.source_type='paste_note'
          AND NOT EXISTS (SELECT 1 FROM json_each(NEW.body,'$.events') e
            WHERE e.type='object' AND e.value->>'$.id'=s.source_id AND e.value->>'$.revokedAt' IS NULL
              AND NOT coalesce(e.value->>'$.revoked',0)));
    END;`);
}
