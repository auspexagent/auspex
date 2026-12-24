-- Contract watch: any signed-in account can ask Auspex to read a token contract on Robinhood Chain that is not in
-- BitGo's registry. via says how a contract got here ('team' when added by hand after its team pointed to it,
-- 'request' from POST /v1/contracts); requested_by is the account id and is never served; first_read keeps the
-- checks made when it was added (JSON).
ALTER TABLE watched ADD COLUMN via TEXT NOT NULL DEFAULT 'team';
ALTER TABLE watched ADD COLUMN requested_by TEXT;
ALTER TABLE watched ADD COLUMN first_read TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS watched_address ON watched (address);
CREATE INDEX IF NOT EXISTS watched_requested ON watched (requested_by, added_at);
