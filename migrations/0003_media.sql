CREATE TABLE IF NOT EXISTS media_files (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL,
  data_base64 TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
ALTER TABLE messages ADD COLUMN media_id TEXT REFERENCES media_files(id);
ALTER TABLE dm_messages ADD COLUMN media_id TEXT REFERENCES media_files(id);
CREATE INDEX IF NOT EXISTS media_files_owner_created ON media_files(owner_id, created_at DESC);
