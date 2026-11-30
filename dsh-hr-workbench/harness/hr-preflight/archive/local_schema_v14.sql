CREATE TABLE cloud_approved (
  link_id TEXT NOT NULL REFERENCES feishu_document_links(id),
  unit TEXT NOT NULL,
  scope TEXT NOT NULL,
  version INTEGER NOT NULL,
  contents BLOB NOT NULL,
  PRIMARY KEY(link_id, unit)
);
CREATE TABLE cloud_reviews (
  id TEXT PRIMARY KEY, link_id TEXT NOT NULL REFERENCES feishu_document_links(id), unit TEXT NOT NULL,
  scope TEXT NOT NULL, version INTEGER NOT NULL, direction TEXT NOT NULL, status TEXT NOT NULL,
  author TEXT NOT NULL, reviewer TEXT, created_at TEXT NOT NULL, payload BLOB NOT NULL,
  notification TEXT NOT NULL, result TEXT
);
CREATE UNIQUE INDEX cloud_active_review ON cloud_reviews(link_id, unit)
  WHERE status IN ('pending','executing','uncertain');
