-- Rewards for true, first seals. Off until REWARD_FIRST is set above 0 in wrangler.jsonc vars.
-- A row is a promise in the open: pending until the team pays it on Robinhood Chain and records the transaction.
CREATE TABLE IF NOT EXISTS rewards (
  commit_hash TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  ref TEXT NOT NULL,
  amount TEXT NOT NULL,              -- whole $AUSPEX
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | paid | void
  created_at TEXT NOT NULL,
  paid_at TEXT,
  tx_hash TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS rewards_ref ON rewards (ref);
