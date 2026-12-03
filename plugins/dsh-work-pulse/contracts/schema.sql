-- Work Pulse Core SQLite Schema (Migration 001 - Frozen Contract C0)
-- Every business table is tenant-scoped (tenant_id). Timestamps are UTC ISO-8601 strings or Unix ms integers.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS wp_schema_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wp_profiles (
  tenant_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  department_id TEXT NOT NULL DEFAULT 'general',
  role_title TEXT NOT NULL DEFAULT '',
  responsibilities TEXT NOT NULL DEFAULT '',
  projects_json TEXT NOT NULL DEFAULT '[]',
  default_template_id TEXT NOT NULL DEFAULT 'outcome-daily',
  privacy_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  authz_version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, person_id)
);

CREATE TABLE IF NOT EXISTS wp_identities (
  tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  app_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  person_id TEXT NOT NULL,
  external_ref TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, provider, app_id, subject),
  FOREIGN KEY (tenant_id, person_id) REFERENCES wp_profiles(tenant_id, person_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_wp_identities_person ON wp_identities(tenant_id, person_id);

CREATE TABLE IF NOT EXISTS wp_memberships (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('employee', 'manager', 'boss', 'admin')),
  managed_departments_json TEXT NOT NULL DEFAULT '[]',
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id, person_id) REFERENCES wp_profiles(tenant_id, person_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_wp_memberships_person ON wp_memberships(tenant_id, person_id, effective_from);

CREATE TABLE IF NOT EXISTS wp_sessions (
  token_hash TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  authz_version INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  FOREIGN KEY (tenant_id, person_id) REFERENCES wp_profiles(tenant_id, person_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_wp_sessions_person ON wp_sessions(tenant_id, person_id);

CREATE TABLE IF NOT EXISTS wp_oauth_states (
  state_hash TEXT PRIMARY KEY,
  pkce_verifier TEXT NOT NULL,
  redirect_next TEXT NOT NULL DEFAULT '/work-pulse',
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER
);

CREATE TABLE IF NOT EXISTS wp_devices (
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT '',
  public_key TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  agent_version TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT 'win32',
  policy_version INTEGER NOT NULL DEFAULT 1,
  requested_policy_json TEXT NOT NULL DEFAULT '{}',
  applied_policy_version INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  l2_enabled INTEGER NOT NULL DEFAULT 0,
  l2_status TEXT NOT NULL DEFAULT 'disabled',
  displays_json TEXT NOT NULL DEFAULT '[]',
  last_heartbeat_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, device_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES wp_profiles(tenant_id, person_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_wp_devices_person ON wp_devices(tenant_id, person_id);

CREATE TABLE IF NOT EXISTS wp_pairings (
  pairing_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL DEFAULT '',
  person_id TEXT,
  device_name TEXT NOT NULL DEFAULT '',
  public_key TEXT NOT NULL,
  challenge TEXT NOT NULL,
  short_code TEXT NOT NULL,
  approved_at INTEGER,
  claimed_at INTEGER,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS wp_agent_nonces (
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY (tenant_id, device_id, nonce)
);

CREATE TABLE IF NOT EXISTS wp_batches (
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  receipt_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, device_id, batch_id)
);

-- Raw window titles, URLs, images, and image hashes are NEVER stored in wp_activity_blocks.
CREATE TABLE IF NOT EXISTS wp_activity_blocks (
  tenant_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  business_date TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  duration_sec INTEGER NOT NULL CHECK (duration_sec >= 0),
  app_id TEXT NOT NULL,
  display_id TEXT NOT NULL DEFAULT 'display-1',
  state TEXT NOT NULL CHECK (state IN ('active', 'idle')),
  category TEXT NOT NULL DEFAULT 'other',
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, device_id, event_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES wp_profiles(tenant_id, person_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_wp_activity_person_date ON wp_activity_blocks(tenant_id, person_id, business_date, start_at);

CREATE TABLE IF NOT EXISTS wp_timeline_entries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  business_date TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('auto_l1', 'vision_l2', 'manual', 'task_done', 'feishu_bot', 'sales_fact', 'hr_fact')),
  source_id TEXT NOT NULL,
  source_version TEXT NOT NULL DEFAULT '1',
  activity_id TEXT,
  summary TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other',
  project TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  ref_url TEXT NOT NULL DEFAULT '',
  revoked_at TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, source, source_id, source_version),
  FOREIGN KEY (tenant_id, person_id) REFERENCES wp_profiles(tenant_id, person_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_wp_timeline_person_date ON wp_timeline_entries(tenant_id, person_id, business_date, occurred_at);

CREATE TABLE IF NOT EXISTS wp_tasks (
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'done', 'cancelled')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  category TEXT NOT NULL DEFAULT 'other',
  project TEXT NOT NULL DEFAULT '',
  due_at TEXT,
  subtasks_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'manual',
  external_ref TEXT,
  external_version TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, task_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES wp_profiles(tenant_id, person_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wp_tasks_external ON wp_tasks(tenant_id, source, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_wp_tasks_person_status ON wp_tasks(tenant_id, person_id, status, due_at);

CREATE TABLE IF NOT EXISTS wp_task_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wp_department_targets (
  tenant_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  department_name TEXT NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  daily_cutoff TEXT NOT NULL DEFAULT '21:30',
  default_template_id TEXT NOT NULL DEFAULT 'outcome-daily',
  wiki_space_id TEXT NOT NULL DEFAULT '',
  wiki_parent_node TEXT NOT NULL DEFAULT '',
  bitable_app_token TEXT NOT NULL DEFAULT '',
  bitable_table_id TEXT NOT NULL DEFAULT '',
  bitable_url TEXT NOT NULL DEFAULT '',
  field_mapping_json TEXT NOT NULL DEFAULT '{}',
  acl_policy_json TEXT NOT NULL DEFAULT '{}',
  uses_sales_daily_attach INTEGER NOT NULL DEFAULT 0,
  config_version INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, department_id)
);

CREATE TABLE IF NOT EXISTS wp_reports (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  report_type TEXT NOT NULL CHECK (report_type IN ('daily', 'weekly', 'monthly')),
  from_date TEXT NOT NULL,
  to_date TEXT NOT NULL,
  template_id TEXT NOT NULL,
  department_id TEXT NOT NULL DEFAULT 'general',
  current_revision INTEGER NOT NULL DEFAULT 1,
  title TEXT NOT NULL,
  headline_summary TEXT NOT NULL DEFAULT '',
  markdown TEXT NOT NULL,
  metrics_json TEXT NOT NULL DEFAULT '{}',
  is_official_daily INTEGER NOT NULL DEFAULT 0,
  manual_locked INTEGER NOT NULL DEFAULT 0,
  withdrawn_at TEXT,
  doc_status TEXT NOT NULL DEFAULT 'draft' CHECK (doc_status IN ('draft', 'doc_verified', 'unknown', 'needs_review')),
  row_status TEXT NOT NULL DEFAULT 'pending' CHECK (row_status IN ('pending', 'row_pending', 'synced', 'unknown', 'needs_review')),
  feishu_doc_url TEXT NOT NULL DEFAULT '',
  feishu_record_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, person_id, report_type, from_date, to_date, template_id),
  FOREIGN KEY (tenant_id, person_id) REFERENCES wp_profiles(tenant_id, person_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wp_reports_official_daily
  ON wp_reports(tenant_id, person_id, from_date)
  WHERE report_type = 'daily' AND is_official_daily = 1;

CREATE TABLE IF NOT EXISTS wp_report_versions (
  id TEXT PRIMARY KEY,
  report_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  markdown TEXT NOT NULL,
  metrics_json TEXT NOT NULL DEFAULT '{}',
  edited_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (report_id, revision),
  FOREIGN KEY (report_id) REFERENCES wp_reports(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS wp_archives (
  archive_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  month_key TEXT NOT NULL,
  department_id TEXT NOT NULL,
  wiki_space_id TEXT NOT NULL DEFAULT '',
  root_node_token TEXT NOT NULL DEFAULT '',
  root_document_id TEXT NOT NULL DEFAULT '',
  root_url TEXT NOT NULL DEFAULT '',
  acl_verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (tenant_id, person_id, month_key)
);

CREATE TABLE IF NOT EXISTS wp_archive_parts (
  part_id TEXT PRIMARY KEY,
  archive_id TEXT NOT NULL,
  part_no INTEGER NOT NULL,
  node_token TEXT NOT NULL DEFAULT '',
  document_id TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  block_count INTEGER NOT NULL DEFAULT 0,
  remote_revision INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (archive_id, part_no),
  FOREIGN KEY (archive_id) REFERENCES wp_archives(archive_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS wp_day_sections (
  archive_id TEXT NOT NULL,
  business_date TEXT NOT NULL,
  part_no INTEGER NOT NULL,
  heading_block_id TEXT NOT NULL DEFAULT '',
  owned_block_ids_json TEXT NOT NULL DEFAULT '[]',
  content_hash TEXT NOT NULL DEFAULT '',
  remote_revision INTEGER NOT NULL DEFAULT 0,
  section_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (archive_id, business_date),
  FOREIGN KEY (archive_id) REFERENCES wp_archives(archive_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS wp_jobs (
  job_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  business_date TEXT NOT NULL,
  job_kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'needs_review')),
  payload_json TEXT NOT NULL DEFAULT '{}',
  result_json TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wp_jobs_nightly
  ON wp_jobs(tenant_id, person_id, business_date, job_kind)
  WHERE job_kind = 'nightly_daily_publish';
CREATE UNIQUE INDEX IF NOT EXISTS idx_wp_jobs_idem
  ON wp_jobs(tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS wp_publish_steps (
  step_id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  report_id TEXT NOT NULL,
  step_kind TEXT NOT NULL,
  client_token TEXT NOT NULL,
  intent_json TEXT NOT NULL DEFAULT '{}',
  state TEXT NOT NULL CHECK (state IN ('pending', 'confirmed', 'unknown', 'failed')),
  remote_id TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wp_row_receipts (
  tenant_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  person_id TEXT NOT NULL,
  business_date TEXT NOT NULL,
  sync_key TEXT NOT NULL,
  record_id TEXT NOT NULL DEFAULT '',
  payload_hash TEXT NOT NULL DEFAULT '',
  report_revision INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, department_id, person_id, business_date)
);

CREATE TABLE IF NOT EXISTS wp_bridge_inbox (
  tenant_id TEXT NOT NULL,
  bridge_source TEXT NOT NULL,
  event_id TEXT NOT NULL,
  source_version TEXT NOT NULL DEFAULT '1',
  processed_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, bridge_source, event_id, source_version)
);

CREATE TABLE IF NOT EXISTS wp_bridge_cursors (
  tenant_id TEXT NOT NULL,
  bridge_source TEXT NOT NULL,
  cursor_value TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, bridge_source)
);

CREATE TABLE IF NOT EXISTS wp_budgets (
  tenant_id TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  business_date TEXT NOT NULL,
  vision_calls INTEGER NOT NULL DEFAULT 0,
  report_calls INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_fen INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, scope_key, business_date)
);

CREATE TABLE IF NOT EXISTS wp_audit (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_scope TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL,
  request_id TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wp_audit_tenant_at ON wp_audit(tenant_id, created_at);
