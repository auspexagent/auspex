CREATE TABLE tokens (
  key TEXT PRIMARY KEY,          -- BitGo id, e.g. hoodeth:cashcat
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,            -- stock | stable | token
  address TEXT NOT NULL,
  decimals INTEGER NOT NULL
);
CREATE INDEX tokens_symbol ON tokens(symbol);

CREATE TABLE feeds (
  name TEXT PRIMARY KEY,
  ticker TEXT NOT NULL,
  asset_class TEXT NOT NULL,     -- stock | crypto
  proxy TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  baseline INTEGER NOT NULL DEFAULT 0  -- 1 = already there when Auspex started watching
);

CREATE TABLE signs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,            -- registry | oracle | listing | market_maker
  token_key TEXT NOT NULL DEFAULT '',  -- registry/listing signs ('' keeps UNIQUE working; NULLs never collide)
  ticker TEXT NOT NULL DEFAULT '',     -- oracle signs
  at TEXT NOT NULL,              -- when the public record appeared (ISO, UTC)
  source_url TEXT NOT NULL,
  ref TEXT,
  note TEXT,
  baseline INTEGER NOT NULL DEFAULT 0,
  UNIQUE (kind, token_key, ticker)
);
CREATE INDEX signs_at ON signs(at DESC);

CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
