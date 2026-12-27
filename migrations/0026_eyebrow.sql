-- Official list check by eyebrow (eyebrow.cc): is a stock token's contract on Robinhood's own published list.
-- One row per check, once a day per stock token; the latest non-error row per address is the one shown.
CREATE TABLE eyebrow_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,              -- when the check ran (ISO, UTC)
  token_key TEXT NOT NULL,
  address TEXT NOT NULL,         -- lower case
  state TEXT NOT NULL,           -- eyebrow's state (official, other, ...) or error
  list_source TEXT,              -- live | snapshot
  paused TEXT,                   -- yes | no | null when the contract has no pause read
  drift TEXT,                    -- JSON array of fields that differ from the list
  isin TEXT,
  chain_name TEXT,               -- name() on chain as eyebrow read it
  snapshot_date TEXT,
  added_after_snapshot INTEGER,
  error TEXT
);
CREATE INDEX eyebrow_checks_addr ON eyebrow_checks(address, at DESC);
