-- Failed sign-ins per email, stored only as a hash: five in a row lock the
-- email for 15 minutes, whether or not an account exists.
CREATE TABLE IF NOT EXISTS login_attempts (
  email_hash TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);
