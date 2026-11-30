ALTER TABLE tasks ADD COLUMN due_time TEXT;

CREATE TABLE feishu_document_links (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL,
  source_token TEXT NOT NULL,
  table_id TEXT NOT NULL DEFAULT '',
  table_title TEXT NOT NULL DEFAULT '',
  source_url TEXT NOT NULL,
  source_title TEXT NOT NULL,
  label TEXT NOT NULL,
  binding TEXT,
  synced_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  customized INTEGER NOT NULL DEFAULT 0,
  removed INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX active_feishu_document_target
  ON feishu_document_links(source_type, source_token, table_id) WHERE removed = 0;
