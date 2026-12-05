-- Read-only share links for beta readers: one token per project, revocable.
-- The Worker also creates this table on first use.
CREATE TABLE IF NOT EXISTS shares (
  token TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL UNIQUE,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
