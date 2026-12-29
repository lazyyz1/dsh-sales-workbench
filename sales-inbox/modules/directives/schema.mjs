// Weak customer and conversation references preserve history after deletion.
const live = "status IN ('dispatched','accepted')";
const customer = "department='sales' AND context_kind='sales.customer' AND context_id=OLD.id";
const cancel = (reason, where) => `
      UPDATE directives SET status='cancelled', cancel_reason=${reason},
        version=version+1, card_version=card_version+1,
        cancelled_at=round(unixepoch('subsec')*1000), updated_at=round(unixepoch('subsec')*1000)
      WHERE ${live} AND ${where};`;
const offboard = cancel("CASE WHEN assignee_person_id=OLD.id THEN 'assignee_offboarded' ELSE 'issuer_offboarded' END",
  "(assignee_person_id=OLD.id OR issuer_person_id=OLD.id)");
const deleted = "NEW.id IS NOT OLD.id OR NEW.body->>'$.deleted' OR NEW.body->>'$.deletedAt' IS NOT NULL";
const transferred = "NEW.owner_id IS NOT OLD.owner_id OR NEW.body->>'$.owner.id' IS NOT OLD.owner_id";

export function ensureDirectiveSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS directives (
      id TEXT PRIMARY KEY NOT NULL CHECK(length(id)=28 AND substr(id,1,4)='DIR-'
        AND substr(id,5) NOT GLOB '*[^0-9a-f]*'),
      tenant_key TEXT NOT NULL,
      department TEXT NOT NULL,
      issuer_person_id TEXT NOT NULL,
      issuer_epoch INTEGER NOT NULL,
      assignee_person_id TEXT NOT NULL,
      assignee_epoch INTEGER NOT NULL,
      conversation_id TEXT,
      action_type TEXT NOT NULL CHECK(action_type IN ('internal_check','customer_followup')),
      channel TEXT CHECK(channel IS NULL OR channel IN ('wechat','phone','any')),
      purchase_item_id TEXT,
      title TEXT NOT NULL,
      instruction TEXT NOT NULL,
      priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('normal','high')),
      due_at INTEGER,
      context_kind TEXT,
      context_id TEXT,
      context_label TEXT,
      restriction_snapshot_json TEXT CHECK(restriction_snapshot_json IS NULL OR json_valid(restriction_snapshot_json)),
      status TEXT NOT NULL CHECK(status IN ('draft','dispatched','accepted','completed','cancelled')),
      cancel_reason TEXT,
      receipt_text TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      card_version INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      confirmed_at INTEGER,
      accepted_at INTEGER,
      completed_at INTEGER,
      cancelled_at INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS directives_assignee ON directives(tenant_key, department, assignee_person_id, status, updated_at);
    CREATE INDEX IF NOT EXISTS directives_issuer ON directives(tenant_key, issuer_person_id, status, updated_at);
    CREATE INDEX IF NOT EXISTS directives_context ON directives(tenant_key, context_kind, context_id, status);
    CREATE INDEX IF NOT EXISTS directives_pending_issuer ON directives(tenant_key, issuer_person_id, issuer_epoch)
      WHERE status='draft' AND confirmed_at IS NULL;

    -- Independent of draft lifetime: cancelling or discarding a turn never refunds rate quota.
    CREATE TABLE IF NOT EXISTS directive_draft_rate_events (
      id INTEGER PRIMARY KEY,
      tenant_key TEXT NOT NULL,
      issuer_person_id TEXT NOT NULL,
      directive_id TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS directive_draft_rate_issuer
      ON directive_draft_rate_events(tenant_key, issuer_person_id, created_at);
    CREATE INDEX IF NOT EXISTS directive_draft_rate_expiry ON directive_draft_rate_events(created_at);

    CREATE TABLE IF NOT EXISTS directive_idempotency (
      tenant_key TEXT NOT NULL,
      department TEXT NOT NULL,
      actor_person_id TEXT NOT NULL,
      op_type TEXT NOT NULL,
      request_key TEXT NOT NULL,
      input_hash TEXT NOT NULL,
      directive_id TEXT NOT NULL,
      response_json TEXT NOT NULL CHECK(json_valid(response_json)),
      created_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_key, department, actor_person_id, op_type, request_key)
    );

    CREATE TABLE IF NOT EXISTS directive_events (
      id INTEGER PRIMARY KEY,
      directive_id TEXT NOT NULL,
      tenant_key TEXT NOT NULL,
      actor_type TEXT NOT NULL CHECK(actor_type IN ('boss','sales','system')),
      actor_person_id TEXT CHECK(actor_type='system' OR actor_person_id IS NOT NULL),
      event_type TEXT NOT NULL,
      detail_json TEXT CHECK(detail_json IS NULL OR json_valid(detail_json)),
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS directive_events_dir ON directive_events(tenant_key, directive_id, id);

    CREATE TABLE IF NOT EXISTS directive_feishu_cards (
      directive_id TEXT NOT NULL,
      tenant_key TEXT NOT NULL,
      app_id TEXT NOT NULL,
      assignee_person_id TEXT NOT NULL,
      assignee_epoch INTEGER NOT NULL,
      open_id TEXT,
      send_uuid TEXT NOT NULL,
      message_id TEXT,
      delivery_status TEXT NOT NULL CHECK(delivery_status IN ('pending','sending','sent','unknown','failed','unmapped')),
      target_card_version INTEGER NOT NULL DEFAULT 1,
      synced_card_version INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      lease_token TEXT,
      lease_until INTEGER,
      next_attempt_at INTEGER NOT NULL,
      last_error TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (directive_id, app_id, assignee_person_id)
    );
    CREATE INDEX IF NOT EXISTS directive_cards_due ON directive_feishu_cards(delivery_status, next_attempt_at);

    CREATE TABLE IF NOT EXISTS directive_overdue_reminders (
      tenant_key TEXT NOT NULL,
      directive_id TEXT NOT NULL,
      business_date TEXT NOT NULL,
      app_id TEXT NOT NULL,
      assignee_person_id TEXT NOT NULL,
      assignee_epoch INTEGER NOT NULL,
      open_id TEXT,
      send_uuid TEXT NOT NULL,
      message_id TEXT,
      delivery_status TEXT NOT NULL CHECK(delivery_status IN ('pending','sending','sent','unknown','failed','unmapped','suppressed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      lease_token TEXT,
      lease_until INTEGER,
      next_attempt_at INTEGER NOT NULL,
      last_error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_key, directive_id, business_date)
    );
    CREATE INDEX IF NOT EXISTS directive_reminders_leases ON directive_overdue_reminders(lease_until)
      WHERE delivery_status='sending';
    CREATE INDEX IF NOT EXISTS directive_reminders_unresolved ON directive_overdue_reminders(tenant_key,directive_id)
      WHERE delivery_status IN ('sending','unknown');

    CREATE INDEX IF NOT EXISTS directives_live_customer ON directives(context_id) WHERE ${live};
    CREATE INDEX IF NOT EXISTS directives_live_employee ON directives(assignee_person_id) WHERE ${live};
    CREATE INDEX IF NOT EXISTS directives_live_boss ON directives(issuer_person_id) WHERE ${live};

    CREATE TRIGGER IF NOT EXISTS directive_auto_event AFTER UPDATE OF status ON directives
    WHEN NEW.status='cancelled' AND NEW.cancel_reason<>'boss_cancelled'
    BEGIN
      INSERT INTO directive_events(directive_id,tenant_key,actor_type,event_type,detail_json,created_at)
      VALUES(NEW.id,NEW.tenant_key,'system','cancelled',
        json_object('reason',NEW.cancel_reason,'version',NEW.version),NEW.updated_at);
    END;

    -- Stop pending sends, preserve in-flight leases and unknown outcomes.
    CREATE TRIGGER IF NOT EXISTS directive_card_changed AFTER UPDATE OF card_version ON directives
    WHEN NEW.card_version>OLD.card_version
    BEGIN
      UPDATE directive_feishu_cards SET target_card_version=NEW.card_version,
        next_attempt_at=CASE WHEN delivery_status='sent' THEN NEW.updated_at ELSE next_attempt_at END,
        delivery_status=CASE WHEN NEW.status='cancelled' AND delivery_status='pending' THEN 'failed' ELSE delivery_status END,
        last_error=CASE WHEN NEW.status='cancelled' AND delivery_status='pending' THEN NEW.cancel_reason ELSE last_error END,
        updated_at=NEW.updated_at
      WHERE directive_id=NEW.id AND tenant_key=NEW.tenant_key;
    END;

  `);

  // Standalone empty databases may lack one or both host tables. Core creates both before calling us.
  if (db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN ('customers','people')").get().n < 2) return;
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS directive_customer_deleted AFTER DELETE ON customers
    BEGIN ${cancel("'customer_deleted'",customer)} END;

    CREATE TRIGGER IF NOT EXISTS directive_customer_changed AFTER UPDATE OF id,owner_id,body ON customers
    WHEN EXISTS(SELECT 1 FROM directives WHERE ${customer} AND ${live})
    BEGIN
      ${cancel(`CASE WHEN ${deleted} THEN 'customer_deleted' WHEN ${transferred} THEN 'customer_transferred'
        ELSE 'pool_exited' END`, `${customer} AND (${deleted} OR ${transferred}
          OR NEW.body->>'$.wecom.removed' OR NEW.body->>'$.tenantKey' IS NOT NULL AND NEW.body->>'$.tenantKey'<>tenant_key)`)}
      ${cancel("'dnd_restricted'", `${customer} AND action_type='customer_followup' AND (
        NEW.body->>'$.contactRestricted' OR NEW.body->>'$.crmV2.contactRestricted' OR
        COALESCE(NULLIF(trim(coalesce(NEW.body->>'$.grade.official',NEW.body->>'$.grade.grade',NEW.body->>'$.grade')),''),
          (SELECT trim(g.value->>'$.toGrade') FROM json_each(NEW.body,'$.events') g
            WHERE g.type='object' AND g.value->>'$.type'='grade' LIMIT 1))='D'
        OR NEW.body->>'$.contactRestriction' LIKE '%勿扰%'
        OR NEW.body->>'$.contactRestriction' IN ('stop','全面禁联','我不想再被打扰')
        OR EXISTS(SELECT 1 FROM json_each('["不要","别","请勿","不许","禁止","拒绝","停止","不再"]') s
          CROSS JOIN json_each('["","再","主动","给我","与我","继续","跟我","和我"]') m
          WHERE NEW.body->>'$.contactRestriction' LIKE '%'||s.value||m.value||'联系%'
             OR NEW.body->>'$.contactRestriction' LIKE '%'||s.value||m.value||'触达%'))`)}
    END;

    CREATE TRIGGER IF NOT EXISTS directive_person_changed AFTER UPDATE ON people
    WHEN NEW.status IS NOT 'active' OR NEW.sales_removed OR NEW.roster_dismissed OR NEW.placeholder
      OR OLD.sales_epoch IS NOT NEW.sales_epoch OR OLD.feishu_tenant IS NOT NEW.feishu_tenant
      OR OLD.id IS NOT NEW.id
    BEGIN ${offboard} END;
    CREATE TRIGGER IF NOT EXISTS directive_person_deleted AFTER DELETE ON people
    BEGIN ${offboard} END;
  `);
}
