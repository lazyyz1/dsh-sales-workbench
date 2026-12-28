import { installPlaybookSourceTriggers } from './source-triggers.mjs';

// V2.2.2 §4.5. The deny list must also work before private reviews have been installed.
const registry = `
CREATE TABLE IF NOT EXISTS sales_playbook_meta (
  tenant_key TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at)='integer' AND updated_at > 0),
  PRIMARY KEY (tenant_key, key)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS sales_playbook_restricted_nodes (
  tenant_key TEXT NOT NULL,
  resource_id TEXT NOT NULL CHECK (typeof(resource_id)='text' AND length(trim(resource_id)) > 0),
  kind TEXT NOT NULL CHECK (kind IN ('root','node','document')),
  reason TEXT NOT NULL DEFAULT 'playbook_isolation',
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer' AND created_at > 0),
  PRIMARY KEY (tenant_key, resource_id)
) WITHOUT ROWID;
`;

const foundation = `
-- 前置：在既有 sales_private_reviews 补复合租户唯一索引（零改原表结构）
CREATE UNIQUE INDEX IF NOT EXISTS uq_private_reviews_tenant_id
  ON sales_private_reviews(tenant_key, id);

CREATE TABLE IF NOT EXISTS sales_playbook_templates (
  tenant_key TEXT NOT NULL,
  template_id TEXT NOT NULL CHECK (
    typeof(template_id)='text'
    AND instr(template_id, char(0)) = 0
    AND length(template_id) BETWEEN 7 AND 16
    AND substr(template_id, 1, 3) = 'PB-'
    AND substr(template_id, 4) NOT GLOB '*[^0-9]*'
  ),
  scene_key TEXT NOT NULL CHECK (scene_key IN ('icebreak','discovery','price','time_partner','wakeup_rescue','close_invite','pitfalls')),
  method_class TEXT NOT NULL DEFAULT 'objection_empathy' CHECK (method_class IN ('opening_question','pain_discovery','value_reframe','soft_invite','objection_empathy','pitfall_caution')),
  style_tag TEXT NOT NULL CHECK (style_tag IN ('温暖破冰型','专业顾问型','算账拆解型','权威救场型','轻推邀约型','避坑警示')),
  objection_tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(objection_tags_json) AND json_type(objection_tags_json)='array'),
  target_grades_json TEXT NOT NULL DEFAULT '["all"]' CHECK (json_valid(target_grades_json) AND json_type(target_grades_json)='array' AND json_array_length(target_grades_json) >= 1),
  title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 48),
  trigger_pattern TEXT NOT NULL CHECK (length(trim(trigger_pattern)) BETWEEN 4 AND 180),
  thinking_logic TEXT NOT NULL CHECK (length(trim(thinking_logic)) BETWEEN 8 AND 260),
  reply_skeleton TEXT NOT NULL CHECK (length(trim(reply_skeleton)) BETWEEN 8 AND 280),
  pitfall_codes_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pitfall_codes_json) AND json_type(pitfall_codes_json)='array' AND json_array_length(pitfall_codes_json) <= 2),
  exclude_when_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(exclude_when_json) AND json_type(exclude_when_json)='array'),
  ai_supplement_note TEXT NOT NULL DEFAULT '' CHECK (length(ai_supplement_note) <= 180),
  is_anti_pattern INTEGER NOT NULL DEFAULT 0 CHECK (typeof(is_anti_pattern)='integer' AND is_anti_pattern IN (0,1)),
  status TEXT NOT NULL CHECK (status IN ('active','cold','human_disabled','quarantined','source_stale','identity_review_needed')),
  recall_paused INTEGER NOT NULL DEFAULT 0 CHECK (typeof(recall_paused)='integer' AND recall_paused IN (0,1)),
  human_locked INTEGER NOT NULL DEFAULT 0 CHECK (typeof(human_locked)='integer' AND human_locked IN (0,1)),
  human_edited_at INTEGER CHECK (human_edited_at IS NULL OR (typeof(human_edited_at)='integer' AND human_edited_at > 0)),
  quarantine_reason TEXT NOT NULL DEFAULT '' CHECK (quarantine_reason IN (
    '','COMMERCIAL_TERM','PRIVACY_UNCERTAIN','PROMPT_INJECTION','MATCHES_SUPPRESSION','UNVERIFIED_METHOD','SOURCE_UNVERIFIED','MANUAL_HOLD'
  )),
  evidence_count INTEGER NOT NULL DEFAULT 1 CHECK (typeof(evidence_count)='integer' AND evidence_count >= 0),
  last_evidenced_at INTEGER NOT NULL CHECK (typeof(last_evidenced_at)='integer' AND last_evidenced_at > 0),
  recall_count INTEGER NOT NULL DEFAULT 0 CHECK (typeof(recall_count)='integer' AND recall_count >= 0),
  positive_signal_count INTEGER NOT NULL DEFAULT 0 CHECK (typeof(positive_signal_count)='integer' AND positive_signal_count >= 0),
  last_positive_signal_at INTEGER CHECK (last_positive_signal_at IS NULL OR (typeof(last_positive_signal_at)='integer' AND last_positive_signal_at > 0)),
  heat_score REAL NOT NULL DEFAULT 10 CHECK (heat_score >= 0),
  content_version INTEGER NOT NULL DEFAULT 1 CHECK (typeof(content_version)='integer' AND content_version >= 1),
  policy_version INTEGER NOT NULL DEFAULT 1 CHECK (typeof(policy_version)='integer' AND policy_version >= 1),
  sync_revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(sync_revision)='integer' AND sync_revision >= 0),
  stats_version INTEGER NOT NULL DEFAULT 1 CHECK (typeof(stats_version)='integer' AND stats_version >= 1),
  remote_content_version INTEGER NOT NULL DEFAULT 0 CHECK (typeof(remote_content_version)='integer' AND remote_content_version >= 0),
  pending_content_version INTEGER CHECK (pending_content_version IS NULL OR (typeof(pending_content_version)='integer' AND pending_content_version >= 1)),
  last_pushed_content_hash TEXT NOT NULL DEFAULT '',
  last_pulled_content_hash TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer' AND created_at > 0),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at)='integer' AND updated_at > 0),
  PRIMARY KEY (tenant_key, template_id)
);
CREATE INDEX IF NOT EXISTS idx_playbook_recall
  ON sales_playbook_templates(tenant_key, status, recall_paused, scene_key, heat_score DESC);

-- 禁止模板同主键 INSERT OR REPLACE 替换写（修改须走显式 UPDATE，关闭 R3-P0-01）
CREATE TRIGGER IF NOT EXISTS playbook_template_no_replace
BEFORE INSERT ON sales_playbook_templates
WHEN EXISTS (
  SELECT 1 FROM sales_playbook_templates
  WHERE tenant_key = NEW.tenant_key AND template_id = NEW.template_id
)
BEGIN SELECT RAISE(ABORT, 'template replace forbidden'); END;

-- 模板正文及适用条件版本一致性护栏（关闭 R4-P1-01 / B38）：
-- 12 个内容影响字段任一变更必须严格递增 content_version，且严禁 content_version 倒退；
-- ai_supplement_note 在人工采纳前独立保留，统计/同步元数据更新不触内容失效。
CREATE TRIGGER IF NOT EXISTS playbook_template_version_guard
BEFORE UPDATE ON sales_playbook_templates
WHEN NEW.content_version < OLD.content_version
  OR (
    NEW.content_version = OLD.content_version
    AND (
      NEW.scene_key IS NOT OLD.scene_key
      OR NEW.method_class IS NOT OLD.method_class
      OR NEW.style_tag IS NOT OLD.style_tag
      OR NEW.objection_tags_json IS NOT OLD.objection_tags_json
      OR NEW.target_grades_json IS NOT OLD.target_grades_json
      OR NEW.title IS NOT OLD.title
      OR NEW.trigger_pattern IS NOT OLD.trigger_pattern
      OR NEW.thinking_logic IS NOT OLD.thinking_logic
      OR NEW.reply_skeleton IS NOT OLD.reply_skeleton
      OR NEW.pitfall_codes_json IS NOT OLD.pitfall_codes_json
      OR NEW.exclude_when_json IS NOT OLD.exclude_when_json
      OR NEW.is_anti_pattern IS NOT OLD.is_anti_pattern
    )
  )
BEGIN SELECT RAISE(ABORT, 'content change requires higher content_version'); END;

-- 模板主表四组受控 JSON 枚举数组校验
CREATE TRIGGER IF NOT EXISTS playbook_template_validate_ins
BEFORE INSERT ON sales_playbook_templates
WHEN EXISTS (SELECT 1 FROM json_each(NEW.pitfall_codes_json) WHERE type <> 'text' OR value NOT IN (
       'NO_UNOFFICIAL_DISCOUNT','NO_UNOFFICIAL_GIFT','NO_OUTCOME_GUARANTEE','NO_PRESSURE_ON_REJECT','VERIFY_DECISION_MAKER','NO_EARLY_QUOTING'))
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.pitfall_codes_json)) <> json_array_length(NEW.pitfall_codes_json)
  OR EXISTS (SELECT 1 FROM json_each(NEW.objection_tags_json) WHERE type <> 'text' OR value NOT IN (
       'price','distance','time','hesitation','trust','effect','decision_maker'))
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.objection_tags_json)) <> json_array_length(NEW.objection_tags_json)
  OR EXISTS (SELECT 1 FROM json_each(NEW.target_grades_json) WHERE type <> 'text' OR value NOT IN ('all','S','A','B','C'))
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.target_grades_json)) <> json_array_length(NEW.target_grades_json)
  OR EXISTS (SELECT 1 FROM json_each(NEW.exclude_when_json) WHERE type <> 'text' OR value NOT IN (
       'dnd','no_call','explicit_reject','price_unverified','non_target','custom_high_ticket'))
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.exclude_when_json)) <> json_array_length(NEW.exclude_when_json)
BEGIN SELECT RAISE(ABORT, 'invalid playbook enum array'); END;

CREATE TRIGGER IF NOT EXISTS playbook_template_validate_upd
BEFORE UPDATE ON sales_playbook_templates
WHEN EXISTS (SELECT 1 FROM json_each(NEW.pitfall_codes_json) WHERE type <> 'text' OR value NOT IN (
       'NO_UNOFFICIAL_DISCOUNT','NO_UNOFFICIAL_GIFT','NO_OUTCOME_GUARANTEE','NO_PRESSURE_ON_REJECT','VERIFY_DECISION_MAKER','NO_EARLY_QUOTING'))
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.pitfall_codes_json)) <> json_array_length(NEW.pitfall_codes_json)
  OR EXISTS (SELECT 1 FROM json_each(NEW.objection_tags_json) WHERE type <> 'text' OR value NOT IN (
       'price','distance','time','hesitation','trust','effect','decision_maker'))
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.objection_tags_json)) <> json_array_length(NEW.objection_tags_json)
  OR EXISTS (SELECT 1 FROM json_each(NEW.target_grades_json) WHERE type <> 'text' OR value NOT IN ('all','S','A','B','C'))
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.target_grades_json)) <> json_array_length(NEW.target_grades_json)
  OR EXISTS (SELECT 1 FROM json_each(NEW.exclude_when_json) WHERE type <> 'text' OR value NOT IN (
       'dnd','no_call','explicit_reject','price_unverified','non_target','custom_high_ticket'))
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.exclude_when_json)) <> json_array_length(NEW.exclude_when_json)
BEGIN SELECT RAISE(ABORT, 'invalid playbook enum array'); END;

-- 真实内容版本实体表（仅允许追加，禁止替换与原地改写，关闭 R3-P0-01）
CREATE TABLE IF NOT EXISTS sales_playbook_content_versions (
  tenant_key TEXT NOT NULL,
  template_id TEXT NOT NULL,
  content_version INTEGER NOT NULL CHECK (typeof(content_version)='integer' AND content_version >= 1),
  content_hash TEXT NOT NULL CHECK (length(trim(content_hash)) > 0),
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer' AND created_at > 0),
  PRIMARY KEY (tenant_key, template_id, content_version),
  FOREIGN KEY (tenant_key, template_id) REFERENCES sales_playbook_templates(tenant_key, template_id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS playbook_cv_no_replace
BEFORE INSERT ON sales_playbook_content_versions
WHEN EXISTS (
  SELECT 1 FROM sales_playbook_content_versions
  WHERE tenant_key = NEW.tenant_key AND template_id = NEW.template_id AND content_version = NEW.content_version
)
BEGIN SELECT RAISE(ABORT, 'content version replace forbidden'); END;

CREATE TRIGGER IF NOT EXISTS playbook_cv_no_update
BEFORE UPDATE ON sales_playbook_content_versions
BEGIN SELECT RAISE(ABORT, 'immutable content version'); END;

CREATE TRIGGER IF NOT EXISTS playbook_cv_before_delete
BEFORE DELETE ON sales_playbook_content_versions
BEGIN
  UPDATE sales_private_reviews
  SET status = 'invalidated', payload_json = NULL, lease = NULL, lease_expires_at = NULL,
      invalidated_reason = 'playbook_version_removed',
      invalidated_at = round(unixepoch('now','subsec') * 1000),
      updated_at = round(unixepoch('now','subsec') * 1000)
  WHERE status <> 'invalidated'
    AND tenant_key = OLD.tenant_key
    AND id IN (
      SELECT review_id FROM sales_private_review_playbooks
      WHERE tenant_key = OLD.tenant_key AND template_id = OLD.template_id AND content_version = OLD.content_version
    );
END;

-- 细粒度多户来源关联表
CREATE TABLE IF NOT EXISTS sales_playbook_template_sources (
  tenant_key TEXT NOT NULL,
  template_id TEXT NOT NULL,
  content_version INTEGER NOT NULL CHECK (typeof(content_version)='integer' AND content_version >= 1),
  source_group_id TEXT NOT NULL CHECK (length(trim(source_group_id)) > 0),
  customer_id TEXT,
  corp_id TEXT,
  source_type TEXT NOT NULL CHECK (source_type IN (
    'screenshot_batch','evidence_message','recording','markdown','speaker_review','paste_note','deal','customer','manual_archive_doc'
  )),
  source_ref TEXT NOT NULL CHECK (length(trim(source_ref)) > 0),
  source_version TEXT NOT NULL DEFAULT '',
  grant_revision INTEGER CHECK (grant_revision IS NULL OR (typeof(grant_revision)='integer' AND grant_revision >= 0)),
  source_status TEXT NOT NULL DEFAULT 'valid' CHECK (source_status IN ('valid','revoked','pending_check')),
  document_id TEXT NOT NULL DEFAULT '',
  document_revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(document_revision)='integer' AND document_revision >= 0),
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer' AND created_at > 0),
  PRIMARY KEY (tenant_key, template_id, content_version, source_type, source_ref),
  FOREIGN KEY (tenant_key, template_id, content_version)
    REFERENCES sales_playbook_content_versions(tenant_key, template_id, content_version) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_playbook_source_reverse
  ON sales_playbook_template_sources(tenant_key, source_type, source_ref, source_status);

-- 不可变版本快照表
CREATE TABLE IF NOT EXISTS sales_playbook_revisions (
  tenant_key TEXT NOT NULL,
  template_id TEXT NOT NULL,
  revision_seq INTEGER NOT NULL CHECK (typeof(revision_seq)='integer' AND revision_seq >= 1),
  content_version INTEGER NOT NULL CHECK (typeof(content_version)='integer' AND content_version >= 1),
  policy_version INTEGER NOT NULL CHECK (typeof(policy_version)='integer' AND policy_version >= 1),
  change_source TEXT NOT NULL CHECK (change_source IN (
    'ai_create','ai_merge','feishu_human_create','feishu_human_edit','feishu_human_delete',
    'source_revoked','system_decay','system_reactivate','system_quarantine','system_restore'
  )),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json) AND json_type(snapshot_json)='object'),
  summary TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer' AND created_at > 0),
  PRIMARY KEY (tenant_key, template_id, revision_seq)
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS playbook_revision_no_update
BEFORE UPDATE ON sales_playbook_revisions
BEGIN SELECT RAISE(ABORT, 'immutable playbook revision'); END;

CREATE TRIGGER IF NOT EXISTS playbook_revision_no_delete
BEFORE DELETE ON sales_playbook_revisions
BEGIN SELECT RAISE(ABORT, 'immutable playbook revision'); END;

CREATE TRIGGER IF NOT EXISTS playbook_revision_no_duplicate
BEFORE INSERT ON sales_playbook_revisions
WHEN EXISTS (
  SELECT 1 FROM sales_playbook_revisions
  WHERE tenant_key = NEW.tenant_key AND template_id = NEW.template_id AND revision_seq = NEW.revision_seq
)
BEGIN SELECT RAISE(ABORT, 'duplicate playbook revision'); END;

-- 人工禁用抑制表 + 辅助 JSON 成员约束触发器（关闭 R3-P1-01）
CREATE TABLE IF NOT EXISTS sales_playbook_suppressions (
  tenant_key TEXT NOT NULL,
  suppression_id TEXT NOT NULL CHECK (typeof(suppression_id)='text' AND length(trim(suppression_id)) > 0),
  origin_template_id TEXT NOT NULL,
  scene_key TEXT NOT NULL,
  style_tag TEXT NOT NULL,
  objection_tags_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(objection_tags_json) AND json_type(objection_tags_json)='array'),
  normalized_fingerprint TEXT NOT NULL,
  token_set_json TEXT NOT NULL CHECK (json_valid(token_set_json) AND json_type(token_set_json)='array' AND json_array_length(token_set_json) <= 128),
  source_group_fingerprint TEXT NOT NULL DEFAULT '',
  applicability_fingerprint TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT 'human_deleted',
  allow_human_restore INTEGER NOT NULL DEFAULT 1 CHECK (typeof(allow_human_restore)='integer' AND allow_human_restore IN (0,1)),
  disabled_at INTEGER NOT NULL CHECK (typeof(disabled_at)='integer' AND disabled_at > 0),
  disabled_by TEXT NOT NULL DEFAULT 'feishu_editor',
  restored_at INTEGER CHECK (restored_at IS NULL OR (typeof(restored_at)='integer' AND restored_at > 0)),
  restored_by TEXT,
  PRIMARY KEY (tenant_key, suppression_id)
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS playbook_suppression_validate_ins
BEFORE INSERT ON sales_playbook_suppressions
WHEN EXISTS (SELECT 1 FROM json_each(NEW.token_set_json) WHERE type <> 'text' OR length(trim(value)) = 0)
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.token_set_json)) <> json_array_length(NEW.token_set_json)
  OR EXISTS (SELECT 1 FROM json_each(NEW.objection_tags_json) WHERE type <> 'text' OR value NOT IN (
       'price','distance','time','hesitation','trust','effect','decision_maker'))
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.objection_tags_json)) <> json_array_length(NEW.objection_tags_json)
BEGIN SELECT RAISE(ABORT, 'invalid suppression json array'); END;

CREATE TRIGGER IF NOT EXISTS playbook_suppression_validate_upd
BEFORE UPDATE ON sales_playbook_suppressions
WHEN EXISTS (SELECT 1 FROM json_each(NEW.token_set_json) WHERE type <> 'text' OR length(trim(value)) = 0)
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.token_set_json)) <> json_array_length(NEW.token_set_json)
  OR EXISTS (SELECT 1 FROM json_each(NEW.objection_tags_json) WHERE type <> 'text' OR value NOT IN (
       'price','distance','time','hesitation','trust','effect','decision_maker'))
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.objection_tags_json)) <> json_array_length(NEW.objection_tags_json)
BEGIN SELECT RAISE(ABORT, 'invalid suppression json array'); END;

-- 正向业务采纳信号去重表
CREATE TABLE IF NOT EXISTS sales_playbook_positive_signals (
  tenant_key TEXT NOT NULL,
  template_id TEXT NOT NULL,
  signal_kind TEXT NOT NULL CHECK (signal_kind IN ('draft_copied','human_locked','human_endorsed')),
  signal_ref TEXT NOT NULL CHECK (length(trim(signal_ref)) > 0),
  occurred_at INTEGER NOT NULL CHECK (typeof(occurred_at)='integer' AND occurred_at > 0),
  PRIMARY KEY (tenant_key, template_id, signal_kind, signal_ref),
  FOREIGN KEY (tenant_key, template_id) REFERENCES sales_playbook_templates(tenant_key, template_id) ON DELETE CASCADE
) WITHOUT ROWID;

-- 独立建档意图恢复表
CREATE TABLE IF NOT EXISTS sales_playbook_create_intents (
  tenant_key TEXT NOT NULL,
  scene_key TEXT NOT NULL CHECK (scene_key IN ('overview','icebreak','discovery','price','time_partner','wakeup_rescue','close_invite','pitfalls')),
  space_id TEXT NOT NULL,
  parent_node_token TEXT NOT NULL,
  intended_title TEXT NOT NULL,
  intent_id TEXT NOT NULL CHECK (typeof(intent_id)='text' AND length(trim(intent_id)) > 0),
  status TEXT NOT NULL CHECK (status IN ('prepared','sending','verifying','committed','unknown','blocked')),
  node_token TEXT,
  document_id TEXT,
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer' AND created_at > 0),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at)='integer' AND updated_at > 0),
  PRIMARY KEY (tenant_key, scene_key),
  UNIQUE (tenant_key, intent_id)
);

-- 飞书场景文档映射表 + 第一层 SQLite block_map_json 严格结构与跨模板冲突校验（关闭 R4-P1-02 / B39）
CREATE TABLE IF NOT EXISTS sales_playbook_feishu_docs (
  tenant_key TEXT NOT NULL,
  scene_key TEXT NOT NULL CHECK (scene_key IN ('overview','icebreak','discovery','price','time_partner','wakeup_rescue','close_invite','pitfalls')),
  node_token TEXT NOT NULL,
  document_id TEXT NOT NULL,
  title TEXT NOT NULL,
  last_synced_revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(last_synced_revision)='integer' AND last_synced_revision >= 0),
  block_map_format_version INTEGER NOT NULL DEFAULT 1 CHECK (typeof(block_map_format_version)='integer' AND block_map_format_version >= 1),
  block_map_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(block_map_json) AND json_type(block_map_json)='object'),
  sync_frozen INTEGER NOT NULL DEFAULT 0 CHECK (typeof(sync_frozen)='integer' AND sync_frozen IN (0,1)),
  sync_status TEXT NOT NULL DEFAULT 'ok' CHECK (sync_status IN ('ok','format_review_needed','identity_review_needed','permission_denied','error')),
  acl_verified_at INTEGER CHECK (acl_verified_at IS NULL OR (typeof(acl_verified_at)='integer' AND acl_verified_at > 0)),
  last_error TEXT NOT NULL DEFAULT '',
  last_pull_at INTEGER CHECK (last_pull_at IS NULL OR (typeof(last_pull_at)='integer' AND last_pull_at > 0)),
  last_push_at INTEGER CHECK (last_push_at IS NULL OR (typeof(last_push_at)='integer' AND last_push_at > 0)),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at)='integer' AND updated_at > 0),
  PRIMARY KEY (tenant_key, scene_key),
  UNIQUE (tenant_key, node_token),
  UNIQUE (tenant_key, document_id)
);

CREATE TRIGGER IF NOT EXISTS playbook_feishu_doc_validate_ins
BEFORE INSERT ON sales_playbook_feishu_docs
WHEN EXISTS (
  SELECT 1 FROM json_each(NEW.block_map_json) e
  WHERE typeof(e.key) <> 'text'
     OR instr(e.key, char(0)) <> 0
     OR length(e.key) NOT BETWEEN 7 AND 16
     OR substr(e.key, 1, 3) <> 'PB-'
     OR substr(e.key, 4) GLOB '*[^0-9]*'
     OR e.type IS NOT 'object'
     OR json_type(e.value, '$.anchorBlockId') IS NOT 'text'
     OR length(trim(json_extract(e.value, '$.anchorBlockId'))) = 0
     OR (json_type(e.value, '$.metaBlockId') IS NOT NULL
         AND (json_type(e.value, '$.metaBlockId') IS NOT 'text' OR length(trim(json_extract(e.value, '$.metaBlockId'))) = 0))
     OR json_type(e.value, '$.bodyBlockIds') IS NOT 'array'
     OR EXISTS (
       SELECT 1 FROM json_each(e.value, '$.bodyBlockIds') b
       WHERE b.type IS NOT 'text' OR length(trim(b.value)) = 0
     )
)
OR EXISTS (
  WITH used(bid) AS (
    SELECT json_extract(e.value, '$.anchorBlockId') FROM json_each(NEW.block_map_json) e
    UNION ALL
    SELECT json_extract(e.value, '$.metaBlockId') FROM json_each(NEW.block_map_json) e
      WHERE json_type(e.value, '$.metaBlockId') = 'text'
    UNION ALL
    SELECT b.value FROM json_each(NEW.block_map_json) e, json_each(e.value, '$.bodyBlockIds') b
  )
  SELECT 1 FROM used GROUP BY bid HAVING COUNT(*) > 1
)
OR EXISTS (
  SELECT 1 FROM json_each(NEW.block_map_json) p
  GROUP BY p.key HAVING COUNT(*) > 1
)
OR EXISTS (
  SELECT 1 FROM json_each(NEW.block_map_json) p,
       json_each(CASE WHEN p.type = 'object' THEN p.value ELSE '{}' END) f
  GROUP BY p.id, f.key HAVING COUNT(*) > 1
)
BEGIN SELECT RAISE(ABORT, 'invalid block_map_json entry'); END;

CREATE TRIGGER IF NOT EXISTS playbook_feishu_doc_validate_upd
BEFORE UPDATE ON sales_playbook_feishu_docs
WHEN EXISTS (
  SELECT 1 FROM json_each(NEW.block_map_json) e
  WHERE typeof(e.key) <> 'text'
     OR instr(e.key, char(0)) <> 0
     OR length(e.key) NOT BETWEEN 7 AND 16
     OR substr(e.key, 1, 3) <> 'PB-'
     OR substr(e.key, 4) GLOB '*[^0-9]*'
     OR e.type IS NOT 'object'
     OR json_type(e.value, '$.anchorBlockId') IS NOT 'text'
     OR length(trim(json_extract(e.value, '$.anchorBlockId'))) = 0
     OR (json_type(e.value, '$.metaBlockId') IS NOT NULL
         AND (json_type(e.value, '$.metaBlockId') IS NOT 'text' OR length(trim(json_extract(e.value, '$.metaBlockId'))) = 0))
     OR json_type(e.value, '$.bodyBlockIds') IS NOT 'array'
     OR EXISTS (
       SELECT 1 FROM json_each(e.value, '$.bodyBlockIds') b
       WHERE b.type IS NOT 'text' OR length(trim(b.value)) = 0
     )
)
OR EXISTS (
  WITH used(bid) AS (
    SELECT json_extract(e.value, '$.anchorBlockId') FROM json_each(NEW.block_map_json) e
    UNION ALL
    SELECT json_extract(e.value, '$.metaBlockId') FROM json_each(NEW.block_map_json) e
      WHERE json_type(e.value, '$.metaBlockId') = 'text'
    UNION ALL
    SELECT b.value FROM json_each(NEW.block_map_json) e, json_each(e.value, '$.bodyBlockIds') b
  )
  SELECT 1 FROM used GROUP BY bid HAVING COUNT(*) > 1
)
OR EXISTS (
  SELECT 1 FROM json_each(NEW.block_map_json) p
  GROUP BY p.key HAVING COUNT(*) > 1
)
OR EXISTS (
  SELECT 1 FROM json_each(NEW.block_map_json) p,
       json_each(CASE WHEN p.type = 'object' THEN p.value ELSE '{}' END) f
  GROUP BY p.id, f.key HAVING COUNT(*) > 1
)
BEGIN SELECT RAISE(ABORT, 'invalid block_map_json entry'); END;

-- 持久化飞书同步操作账本（NOT NULL 主键 + 区块 ID 校验触发器，关闭 R3-P1-01/03）
CREATE TABLE IF NOT EXISTS sales_playbook_sync_ops (
  op_id TEXT PRIMARY KEY NOT NULL CHECK (typeof(op_id)='text' AND length(trim(op_id)) > 0),
  tenant_key TEXT NOT NULL,
  scene_key TEXT NOT NULL,
  document_id TEXT NOT NULL CHECK (length(trim(document_id)) > 0),
  expected_revision INTEGER NOT NULL CHECK (typeof(expected_revision)='integer' AND expected_revision >= 0),
  result_revision INTEGER CHECK (result_revision IS NULL OR (typeof(result_revision)='integer' AND result_revision >= 0)),
  op_kind TEXT NOT NULL CHECK (op_kind IN ('append_card','patch_meta','patch_system_body','update_overview')),
  target_template_id TEXT NOT NULL DEFAULT '',
  target_block_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(target_block_ids_json) AND json_type(target_block_ids_json)='array'),
  before_hash TEXT NOT NULL DEFAULT '',
  after_hash TEXT NOT NULL DEFAULT '',
  client_token TEXT NOT NULL CHECK (typeof(client_token)='text' AND length(trim(client_token)) > 0),
  status TEXT NOT NULL CHECK (status IN ('prepared','sending','verifying','committed','unknown','conflict','blocked')),
  returned_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(returned_ids_json) AND json_type(returned_ids_json)='array'),
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer' AND created_at > 0),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at)='integer' AND updated_at > 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_playbook_open_sync_operation
  ON sales_playbook_sync_ops(tenant_key, document_id)
  WHERE status IN ('prepared','sending','verifying','unknown','conflict','blocked');

CREATE TRIGGER IF NOT EXISTS playbook_sync_op_validate_ins
BEFORE INSERT ON sales_playbook_sync_ops
WHEN EXISTS (SELECT 1 FROM json_each(NEW.target_block_ids_json) WHERE type <> 'text' OR length(trim(value)) = 0)
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.target_block_ids_json)) <> json_array_length(NEW.target_block_ids_json)
  OR EXISTS (SELECT 1 FROM json_each(NEW.returned_ids_json) WHERE type <> 'text' OR length(trim(value)) = 0)
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.returned_ids_json)) <> json_array_length(NEW.returned_ids_json)
BEGIN SELECT RAISE(ABORT, 'invalid sync op block ids'); END;

CREATE TRIGGER IF NOT EXISTS playbook_sync_op_validate_upd
BEFORE UPDATE ON sales_playbook_sync_ops
WHEN EXISTS (SELECT 1 FROM json_each(NEW.target_block_ids_json) WHERE type <> 'text' OR length(trim(value)) = 0)
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.target_block_ids_json)) <> json_array_length(NEW.target_block_ids_json)
  OR EXISTS (SELECT 1 FROM json_each(NEW.returned_ids_json) WHERE type <> 'text' OR length(trim(value)) = 0)
  OR (SELECT COUNT(DISTINCT value) FROM json_each(NEW.returned_ids_json)) <> json_array_length(NEW.returned_ids_json)
BEGIN SELECT RAISE(ABORT, 'invalid sync op block ids'); END;

-- 客户档案增量扫描游标表（默认严格 pending_grant）
CREATE TABLE IF NOT EXISTS sales_playbook_source_cursors (
  tenant_key TEXT NOT NULL,
  document_id TEXT NOT NULL,
  node_token TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('bound_followup','manual_archive')),
  customer_id TEXT NOT NULL DEFAULT '',
  auth_status TEXT NOT NULL DEFAULT 'pending_grant' CHECK (auth_status IN ('granted','pending_grant','revoked')),
  grant_actor_id TEXT,
  grant_at INTEGER CHECK (grant_at IS NULL OR (typeof(grant_at)='integer' AND grant_at > 0)),
  grant_revision INTEGER CHECK (grant_revision IS NULL OR (typeof(grant_revision)='integer' AND grant_revision >= 0)),
  grant_owner_id TEXT,
  revoked_at INTEGER CHECK (revoked_at IS NULL OR (typeof(revoked_at)='integer' AND revoked_at > 0)),
  priority_tier INTEGER NOT NULL DEFAULT 1 CHECK (typeof(priority_tier)='integer' AND priority_tier IN (0,1,2)),
  last_seen_edit_time TEXT NOT NULL DEFAULT '',
  last_seen_revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(last_seen_revision)='integer' AND last_seen_revision >= 0),
  last_distilled_revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(last_distilled_revision)='integer' AND last_distilled_revision >= 0),
  last_content_hash TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','distilled','skipped','failed')),
  fail_count INTEGER NOT NULL DEFAULT 0 CHECK (typeof(fail_count)='integer' AND fail_count >= 0),
  cooldown_until INTEGER NOT NULL DEFAULT 0 CHECK (typeof(cooldown_until)='integer' AND cooldown_until >= 0),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at)='integer' AND updated_at > 0),
  PRIMARY KEY (tenant_key, document_id)
);

-- 七维持久化预算、任务级重试表、请求预占账本（NOT NULL 主键）与租约表（关闭 R3-P1-03/10）
CREATE TABLE IF NOT EXISTS sales_playbook_budget (
  tenant_key TEXT NOT NULL,
  budget_date TEXT NOT NULL CHECK (budget_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  docs_used INTEGER NOT NULL DEFAULT 0 CHECK (typeof(docs_used)='integer' AND docs_used >= 0),
  model_calls_used INTEGER NOT NULL DEFAULT 0 CHECK (typeof(model_calls_used)='integer' AND model_calls_used >= 0),
  input_tokens_used INTEGER NOT NULL DEFAULT 0 CHECK (typeof(input_tokens_used)='integer' AND input_tokens_used >= 0),
  output_tokens_used INTEGER NOT NULL DEFAULT 0 CHECK (typeof(output_tokens_used)='integer' AND output_tokens_used >= 0),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at)='integer' AND updated_at > 0),
  PRIMARY KEY (tenant_key, budget_date)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS sales_playbook_doc_budget (
  tenant_key TEXT NOT NULL,
  budget_date TEXT NOT NULL,
  document_id TEXT NOT NULL,
  document_revision INTEGER NOT NULL DEFAULT 0 CHECK (typeof(document_revision)='integer' AND document_revision >= 0),
  candidate_count INTEGER NOT NULL DEFAULT 0 CHECK (typeof(candidate_count)='integer' AND candidate_count >= 0),
  merge_calls INTEGER NOT NULL DEFAULT 0 CHECK (typeof(merge_calls)='integer' AND merge_calls >= 0),
  lease_generation INTEGER NOT NULL DEFAULT 1 CHECK (typeof(lease_generation)='integer' AND lease_generation >= 1),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at)='integer' AND updated_at > 0),
  PRIMARY KEY (tenant_key, budget_date, document_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS sales_playbook_tasks (
  task_id TEXT PRIMARY KEY NOT NULL CHECK (typeof(task_id)='text' AND length(trim(task_id)) > 0),
  tenant_key TEXT NOT NULL,
  document_id TEXT NOT NULL,
  document_revision INTEGER NOT NULL CHECK (typeof(document_revision)='integer' AND document_revision >= 0),
  task_kind TEXT NOT NULL CHECK (task_kind IN ('distill','merge','re_distill')),
  task_version INTEGER NOT NULL DEFAULT 1 CHECK (typeof(task_version)='integer' AND task_version >= 1),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (typeof(retry_count)='integer' AND retry_count >= 0),
  max_retries INTEGER NOT NULL DEFAULT 2 CHECK (typeof(max_retries)='integer' AND max_retries >= 0),
  status TEXT NOT NULL CHECK (status IN ('queued','running','done','failed','cancelled')),
  lease_generation INTEGER NOT NULL DEFAULT 1 CHECK (typeof(lease_generation)='integer' AND lease_generation >= 1),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at)='integer' AND updated_at > 0)
);

CREATE TABLE IF NOT EXISTS sales_playbook_budget_reservations (
  reservation_id TEXT PRIMARY KEY NOT NULL CHECK (typeof(reservation_id)='text' AND length(trim(reservation_id)) > 0),
  tenant_key TEXT NOT NULL,
  budget_date TEXT NOT NULL CHECK (budget_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  document_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  call_kind TEXT NOT NULL CHECK (call_kind IN ('distill','merge')),
  reserved_input_tokens INTEGER NOT NULL CHECK (typeof(reserved_input_tokens)='integer' AND reserved_input_tokens >= 0),
  reserved_output_tokens INTEGER NOT NULL CHECK (typeof(reserved_output_tokens)='integer' AND reserved_output_tokens >= 0),
  actual_input_tokens INTEGER CHECK (actual_input_tokens IS NULL OR (typeof(actual_input_tokens)='integer' AND actual_input_tokens >= 0)),
  actual_output_tokens INTEGER CHECK (actual_output_tokens IS NULL OR (typeof(actual_output_tokens)='integer' AND actual_output_tokens >= 0)),
  status TEXT NOT NULL CHECK (status IN ('reserved','dispatched','settled','unknown','cancelled_before_dispatch')),
  lease_generation INTEGER NOT NULL CHECK (typeof(lease_generation)='integer' AND lease_generation >= 1),
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer' AND created_at > 0),
  settled_at INTEGER CHECK (settled_at IS NULL OR (typeof(settled_at)='integer' AND settled_at > 0))
);

CREATE TABLE IF NOT EXISTS sales_playbook_worker_lease (
  tenant_key TEXT PRIMARY KEY,
  owner_token TEXT NOT NULL,
  lease_generation INTEGER NOT NULL DEFAULT 1 CHECK (typeof(lease_generation)='integer' AND lease_generation >= 1),
  lease_until INTEGER NOT NULL CHECK (typeof(lease_until)='integer' AND lease_until > 0),
  updated_at INTEGER NOT NULL CHECK (typeof(updated_at)='integer' AND updated_at > 0)
) WITHOUT ROWID;

-- 私评完整依赖证明表（区分 0 命中合法回执 vs 已使用依赖丢失，关闭 R3-P0-01）
CREATE TABLE IF NOT EXISTS sales_private_review_dep_proofs (
  review_id TEXT PRIMARY KEY NOT NULL,
  tenant_key TEXT NOT NULL,
  expected_playbook_count INTEGER NOT NULL DEFAULT 0 CHECK (typeof(expected_playbook_count)='integer' AND expected_playbook_count BETWEEN 0 AND 3),
  expected_tactic_count INTEGER NOT NULL DEFAULT 0 CHECK (typeof(expected_tactic_count)='integer' AND expected_tactic_count BETWEEN 0 AND 3),
  deps_digest TEXT NOT NULL CHECK (length(trim(deps_digest)) > 0),
  created_at INTEGER NOT NULL CHECK (typeof(created_at)='integer' AND created_at > 0),
  CHECK (expected_playbook_count + expected_tactic_count <= 3),
  FOREIGN KEY (tenant_key, review_id) REFERENCES sales_private_reviews(tenant_key, id) ON DELETE CASCADE
);

-- 私人复盘与活体模板复合租户 + 真实内容版本关联表（禁替换写 + 关联删除前失效，关闭 R3-P0-01）
CREATE TABLE IF NOT EXISTS sales_private_review_playbooks (
  review_id TEXT NOT NULL,
  tenant_key TEXT NOT NULL,
  template_id TEXT NOT NULL,
  content_version INTEGER NOT NULL CHECK (typeof(content_version)='integer' AND content_version >= 1),
  policy_version INTEGER NOT NULL CHECK (typeof(policy_version)='integer' AND policy_version >= 1),
  PRIMARY KEY (review_id, template_id),
  FOREIGN KEY (tenant_key, review_id)
    REFERENCES sales_private_reviews(tenant_key, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_key, template_id, content_version)
    REFERENCES sales_playbook_content_versions(tenant_key, template_id, content_version) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_review_playbook_reverse
  ON sales_private_review_playbooks(tenant_key, template_id, review_id);

CREATE TRIGGER IF NOT EXISTS review_playbook_link_no_replace
BEFORE INSERT ON sales_private_review_playbooks
WHEN EXISTS (
  SELECT 1 FROM sales_private_review_playbooks
  WHERE review_id = NEW.review_id AND template_id = NEW.template_id
)
BEGIN SELECT RAISE(ABORT, 'review playbook link replace forbidden'); END;

CREATE TRIGGER IF NOT EXISTS review_playbook_link_delete
BEFORE DELETE ON sales_private_review_playbooks
BEGIN
  UPDATE sales_private_reviews
  SET status = 'invalidated', payload_json = NULL, lease = NULL, lease_expires_at = NULL,
      invalidated_reason = 'playbook_link_removed',
      invalidated_at = round(unixepoch('now','subsec') * 1000),
      updated_at = round(unixepoch('now','subsec') * 1000)
  WHERE id = OLD.review_id
    AND tenant_key = OLD.tenant_key
    AND status <> 'invalidated';
END;

CREATE TRIGGER IF NOT EXISTS review_playbook_UPDATE
AFTER UPDATE ON sales_playbook_templates
WHEN NEW.status <> 'active' OR NEW.recall_paused <> 0
     OR NEW.content_version <> OLD.content_version
     OR NEW.policy_version <> OLD.policy_version
BEGIN
  UPDATE sales_private_reviews
  SET status = 'invalidated', payload_json = NULL, lease = NULL, lease_expires_at = NULL,
      invalidated_reason = 'playbook_changed',
      invalidated_at = round(unixepoch('now','subsec') * 1000),
      updated_at = round(unixepoch('now','subsec') * 1000)
  WHERE status <> 'invalidated'
    AND tenant_key = OLD.tenant_key
    AND id IN (
      SELECT review_id FROM sales_private_review_playbooks
      WHERE tenant_key = OLD.tenant_key AND template_id = OLD.template_id
    );
END;

CREATE TRIGGER IF NOT EXISTS review_playbook_DELETE
BEFORE DELETE ON sales_playbook_templates
BEGIN
  UPDATE sales_private_reviews
  SET status = 'invalidated', payload_json = NULL, lease = NULL, lease_expires_at = NULL,
      invalidated_reason = 'playbook_deleted',
      invalidated_at = round(unixepoch('now','subsec') * 1000),
      updated_at = round(unixepoch('now','subsec') * 1000)
  WHERE status <> 'invalidated'
    AND tenant_key = OLD.tenant_key
    AND id IN (
      SELECT review_id FROM sales_private_review_playbooks
      WHERE tenant_key = OLD.tenant_key AND template_id = OLD.template_id
    );
END;
`;

const permanent = `
CREATE TRIGGER IF NOT EXISTS playbook_restriction_no_delete
BEFORE DELETE ON sales_playbook_restricted_nodes
BEGIN SELECT RAISE(ABORT, 'permanent restriction'); END;

CREATE TRIGGER IF NOT EXISTS playbook_restriction_no_update
BEFORE UPDATE ON sales_playbook_restricted_nodes
BEGIN SELECT RAISE(ABORT, 'permanent restriction'); END;

CREATE TRIGGER IF NOT EXISTS playbook_restriction_no_replace
BEFORE INSERT ON sales_playbook_restricted_nodes
WHEN EXISTS (SELECT 1 FROM sales_playbook_restricted_nodes
  WHERE tenant_key=NEW.tenant_key AND resource_id=NEW.resource_id)
BEGIN SELECT RAISE(ABORT, 'permanent restriction'); END;

CREATE TRIGGER IF NOT EXISTS playbook_generation_no_delete
BEFORE DELETE ON sales_playbook_meta WHEN OLD.key='restriction_version'
BEGIN SELECT RAISE(ABORT, 'permanent restriction version'); END;

CREATE TRIGGER IF NOT EXISTS playbook_generation_no_replace
BEFORE INSERT ON sales_playbook_meta
WHEN NEW.key='restriction_version' AND EXISTS (SELECT 1 FROM sales_playbook_meta
  WHERE tenant_key=NEW.tenant_key AND key=NEW.key)
BEGIN SELECT RAISE(ABORT, 'restriction version replace forbidden'); END;

CREATE TRIGGER IF NOT EXISTS playbook_generation_guard
BEFORE UPDATE ON sales_playbook_meta
WHEN (OLD.key='restriction_version' OR NEW.key='restriction_version') AND
  (OLD.key<>NEW.key OR OLD.tenant_key<>NEW.tenant_key OR NEW.value<>CAST(OLD.value+1 AS TEXT))
BEGIN SELECT RAISE(ABORT, 'invalid restriction version'); END;

CREATE TRIGGER IF NOT EXISTS playbook_restriction_add
AFTER INSERT ON sales_playbook_restricted_nodes
BEGIN
  UPDATE sales_playbook_meta SET value=value+1, updated_at=NEW.created_at
    WHERE tenant_key=NEW.tenant_key AND key='restriction_version';
  INSERT INTO sales_playbook_meta(tenant_key,key,value,updated_at)
    SELECT NEW.tenant_key,'restriction_version','1',NEW.created_at WHERE changes()=0;
END;

`;

const identity = `
CREATE TRIGGER IF NOT EXISTS playbook_template_identity
BEFORE UPDATE OF tenant_key,template_id ON sales_playbook_templates
WHEN OLD.tenant_key IS NOT NEW.tenant_key OR OLD.template_id IS NOT NEW.template_id
BEGIN SELECT RAISE(ABORT, 'immutable template identity'); END;

CREATE TRIGGER IF NOT EXISTS review_playbook_link_no_update
BEFORE UPDATE ON sales_private_review_playbooks
BEGIN SELECT RAISE(ABORT, 'immutable review playbook link'); END;
`;

// Register the new identity in the same commit, even for migration or a partially completed create.
function registrationTriggers(table, hasNode) {
  return ['INSERT','UPDATE'].map(event => `
    CREATE TRIGGER IF NOT EXISTS restrict_${table}_${event}
    AFTER ${event} ON ${table}
    BEGIN
      ${(hasNode ? ['node','document'] : ['document']).map(kind => {
        const field = kind === 'node' ? 'node_token' : 'document_id';
        return `INSERT INTO sales_playbook_restricted_nodes(tenant_key,resource_id,kind,created_at)
          SELECT NEW.tenant_key, NEW.${field}, '${kind}', NEW.updated_at
          WHERE NEW.${field} IS NOT NULL AND NEW.${field} <> ''
            AND NOT EXISTS (SELECT 1 FROM sales_playbook_restricted_nodes
              WHERE tenant_key=NEW.tenant_key AND resource_id=NEW.${field});`;
      }).join('\n')}
    END;`).join('\n');
}

export function ensurePlaybookSchema(db) {
  if (!db.prepare('PRAGMA foreign_keys').get().foreign_keys) throw new Error('Playbook requires foreign keys');
  db.exec('SAVEPOINT playbook_schema');
  try {
    db.exec(registry);
    const ready = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sales_private_reviews'").get();
    if (ready) db.exec(foundation);
    db.exec(permanent);
    if (ready) {
      db.exec(identity);
      db.exec(registrationTriggers('sales_playbook_feishu_docs',true));
      db.exec(registrationTriggers('sales_playbook_create_intents',true));
      db.exec(registrationTriggers('sales_playbook_sync_ops',false));
      installPlaybookSourceTriggers(db, 'all');
    }
    db.exec('RELEASE playbook_schema');
    return ready;
  } catch (error) {
    db.exec('ROLLBACK TO playbook_schema; RELEASE playbook_schema');
    throw error;
  }
}
