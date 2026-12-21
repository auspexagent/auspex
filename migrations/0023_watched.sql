-- Contracts Auspex reads for S6 (pause and proxy changes) that are not in BitGo's registry. Each one is added by hand
-- after its team points to the address. token_key in signs and contract_state is "watch:<symbol>".
CREATE TABLE watched (
  key TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  added_at TEXT NOT NULL,
  source_url TEXT NOT NULL,
  note TEXT
);
INSERT OR IGNORE INTO watched (key, symbol, name, address, added_at, source_url, note) VALUES
  ('watch:ixs', 'IXS', 'IXS', '0xdcd7face6a1d0bdd0665ea1b0842fc9ce797862b', '2026-12-21T09:09:02.000Z',
   'https://www.coingecko.com/en/coins/ixs', 'Address on the CoinGecko page the IXS team sent, and in the robinhood.ixs.finance app. Pausable, not a proxy when added.');
