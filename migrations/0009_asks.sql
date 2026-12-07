-- Ask Auspex: one row per question forwarded to OffRouter. Only counts and receipts, never content
-- (the Worker only ever holds ciphertext).
CREATE TABLE IF NOT EXISTS asks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  status INTEGER NOT NULL,
  receipt TEXT,
  charge_usd TEXT,
  e2ee INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS asks_at ON asks (at);
CREATE INDEX IF NOT EXISTS asks_ip ON asks (ip_hash, at);
