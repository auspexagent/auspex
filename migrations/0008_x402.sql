-- x402: a nonce is claimed before the facilitator is asked, so one signed transfer can't pay for two calls.
CREATE TABLE IF NOT EXISTS x402_nonces (nonce TEXT PRIMARY KEY, payer TEXT NOT NULL, at TEXT NOT NULL);
-- Settled payments, one row per paid call.
CREATE TABLE IF NOT EXISTS payments (
  nonce TEXT PRIMARY KEY,
  payer TEXT NOT NULL,
  resource TEXT NOT NULL,
  amount TEXT NOT NULL,
  tx TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_at ON payments (at);
