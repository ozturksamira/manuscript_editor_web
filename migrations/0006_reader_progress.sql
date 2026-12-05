-- How far each reader of a shared manuscript got, kept anonymously: the
-- reader key is a random id the reader's browser made, nothing else.
-- The Worker also creates this table on first use.
CREATE TABLE IF NOT EXISTS reader_progress (
  project_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  reader_key TEXT NOT NULL,
  furthest INTEGER NOT NULL DEFAULT 0,
  chapters INTEGER NOT NULL DEFAULT 0,
  finished INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, reader_key),
  FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
