-- More sources (proposed, ofc, contract), lead times, watches, source health.
-- signs is rebuilt so one token can carry several signs of the same kind (a pull request, a contract event):
-- uniq names the record ('' for one-per-token kinds, the PR number, or tx:logIndex). Ids are kept.
CREATE TABLE signs_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,            -- registry | ofc | proposed | oracle | listing | contract | trading_contract
  token_key TEXT NOT NULL DEFAULT '',
  ticker TEXT NOT NULL DEFAULT '',
  at TEXT NOT NULL,
  source_url TEXT NOT NULL,
  ref TEXT,
  note TEXT,
  baseline INTEGER NOT NULL DEFAULT 0,
  uniq TEXT NOT NULL DEFAULT '',
  UNIQUE (kind, token_key, ticker, uniq)
);
INSERT INTO signs_new (id, kind, token_key, ticker, at, source_url, ref, note, baseline)
  SELECT id, kind, token_key, ticker, at, source_url, ref, note, baseline FROM signs;
DROP TABLE signs;
ALTER TABLE signs_new RENAME TO signs;
CREATE INDEX signs_at ON signs(at DESC);
CREATE INDEX signs_token ON signs(token_key, kind);

-- Pull requests to BitGo that change hoodethTokens.ts.
CREATE TABLE proposals (
  pr INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  state TEXT NOT NULL,           -- open | merged | closed
  created_at TEXT NOT NULL,
  merged_at TEXT,
  closed_at TEXT,
  head_sha TEXT,
  keys TEXT NOT NULL DEFAULT '[]',  -- registry keys the PR adds, JSON
  checked_at TEXT
);

-- Webhook watches. The secret signs each delivery (HMAC-SHA256) and deletes the watch.
CREATE TABLE watches (
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  symbols TEXT NOT NULL DEFAULT '[]',
  kinds TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  last_sign_id INTEGER NOT NULL DEFAULT 0,
  fails INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  last_status TEXT,
  last_at TEXT
);
CREATE INDEX watches_ip ON watches(ip_hash, created_at);

-- S6: last seen proxy slots and pause state per token contract, and each beacon's implementation.
CREATE TABLE contract_state (
  address TEXT PRIMARY KEY,
  token_key TEXT NOT NULL,
  impl TEXT,
  beacon TEXT,
  slots_at TEXT,
  paused INTEGER,
  paused_at TEXT
);
CREATE TABLE beacons (address TEXT PRIMARY KEY, impl TEXT NOT NULL, tokens INTEGER NOT NULL, checked_at TEXT NOT NULL);

-- S2: whether the trading contract has ever held each registry token (1 stays 1).
CREATE TABLE mm_state (token_key TEXT PRIMARY KEY, held INTEGER NOT NULL, seen_at TEXT NOT NULL);
