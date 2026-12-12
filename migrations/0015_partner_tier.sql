-- Partner tier: which partner token qualified this account, and when that was last read from the chain.
ALTER TABLE accounts ADD COLUMN partner TEXT;
ALTER TABLE accounts ADD COLUMN partner_at TEXT;
