-- Personal beta-reader invitations: one per reader, each working on one
-- device. Tokens and device secrets are stored only as SHA-256 hashes.
CREATE TABLE IF NOT EXISTS reader_invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  device_hash TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_seen_at TEXT,
  opens INTEGER NOT NULL DEFAULT 0,
  agreed_at TEXT,
  chapter_limit INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  blocked_attempts INTEGER NOT NULL DEFAULT 0,
  last_blocked_at TEXT,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_reader_invites_project ON reader_invites(project_id);
-- The old open share links stop working.
DELETE FROM shares;
