-- "Sign out everywhere else": sessions issued before this time (ms since
-- the epoch) are turned away.
ALTER TABLE users ADD COLUMN sessions_after INTEGER NOT NULL DEFAULT 0;
