-- Contract checks by Enclaus (enclaus.dev): Kestrel deploys a token's verified contract on a fresh chain and tries
-- known exploits. One row per check; the latest non-error row per address is the one shown.
CREATE TABLE enclaus_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,              -- when the check ran (ISO, UTC)
  token_key TEXT NOT NULL,
  address TEXT NOT NULL,         -- lower case
  status TEXT NOT NULL,          -- none-found | exploit-found | could-not-check | error
  summary TEXT,                  -- Enclaus's own words, or why it could not check
  contract TEXT,                 -- contract name Kestrel deployed
  tried INTEGER,                 -- candidate exploits tried
  conditions INTEGER,            -- ways to break it that were checked
  left_today INTEGER,            -- partner quota Enclaus returned
  per_day INTEGER,
  error TEXT
);
CREATE INDEX enclaus_checks_addr ON enclaus_checks(address, at DESC);
