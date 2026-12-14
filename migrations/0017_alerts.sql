-- Alerts in Telegram and by email. One row per linked chat or address. A row is deleted when the owner removes the
-- alert, unsubscribes, or never confirms: nothing about the chat or the address is kept after that.
CREATE TABLE alerts (
  id TEXT PRIMARY KEY,               -- public id, 16 hex
  account_id INTEGER NOT NULL,
  channel TEXT NOT NULL,             -- telegram | email
  target TEXT,                       -- chat id or address; null until a Telegram chat is linked
  status TEXT NOT NULL,              -- pending | active | stopped (delivery kept failing)
  code_hash TEXT,                    -- sha256 of the one-time link code, cleared when it is used
  code_expires_at TEXT,
  stop TEXT NOT NULL,                -- token in the unsubscribe link
  symbols TEXT NOT NULL DEFAULT '[]',
  kinds TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  last_sign_id INTEGER NOT NULL DEFAULT 0,
  fails INTEGER NOT NULL DEFAULT 0,
  last_status TEXT,
  last_at TEXT
);
CREATE INDEX alerts_account ON alerts (account_id);
CREATE INDEX alerts_code ON alerts (code_hash);
CREATE INDEX alerts_target ON alerts (channel, target);

-- Daily counters for the sending limits. Keys are scopes or hashes, never an address. Old days are deleted.
CREATE TABLE alert_counts (
  k TEXT NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (k, day)
);
