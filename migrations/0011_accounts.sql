-- Accounts (8 Dec 2026): sign in with a wallet signature (EIP-4361), no password, no email needed.
-- An account is its address. Sessions and API keys are stored as sha256 hashes only.
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  address TEXT NOT NULL UNIQUE,      -- lowercase 0x address
  created_at TEXT NOT NULL,
  last_seen_at TEXT,
  balance TEXT,                      -- $AUSPEX balance in base units, cached; null until the token is set
  balance_at TEXT
);

-- One-time nonces for the sign-in message. Used once, valid for 10 minutes.
CREATE TABLE IF NOT EXISTS auth_nonces (
  nonce TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  hash TEXT PRIMARY KEY,             -- sha256 of the cookie value
  account_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_account ON sessions (account_id);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,               -- short public id, shown in the list
  account_id INTEGER NOT NULL,
  hash TEXT NOT NULL UNIQUE,         -- sha256 of the full key
  prefix TEXT NOT NULL,              -- first characters, so the owner can tell keys apart
  name TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS api_keys_account ON api_keys (account_id);

-- Requests per key per UTC day, for the daily limit.
CREATE TABLE IF NOT EXISTS api_usage (
  key_id TEXT NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, day)
);

CREATE TABLE IF NOT EXISTS watchlists (
  account_id INTEGER PRIMARY KEY,
  symbols TEXT NOT NULL DEFAULT '[]',
  kinds TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

-- Who made it, when signed in. Older rows stay null.
ALTER TABLE seals ADD COLUMN account_id INTEGER;
ALTER TABLE asks ADD COLUMN account_id INTEGER;
ALTER TABLE watches ADD COLUMN account_id INTEGER;
CREATE INDEX IF NOT EXISTS seals_account ON seals (account_id, sealed_at);
CREATE INDEX IF NOT EXISTS asks_account ON asks (account_id, at);
