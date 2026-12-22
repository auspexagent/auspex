-- S6: owner() of each watched token contract, so an ownership transfer or renounce becomes a contract sign.
-- Null until first read, and stays null for contracts without owner(). The first read is a baseline.
ALTER TABLE contract_state ADD COLUMN owner TEXT;
ALTER TABLE contract_state ADD COLUMN owner_at TEXT;
