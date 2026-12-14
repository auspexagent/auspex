-- The id in a finder's public page (/finder/{id}). Random, so the page address says nothing about the wallet.
ALTER TABLE accounts ADD COLUMN record_id TEXT;
UPDATE accounts SET record_id = lower(hex(randomblob(8)));
CREATE UNIQUE INDEX IF NOT EXISTS accounts_record ON accounts (record_id);
