-- Sealed Signs v1: every hour, new seal commits are folded into one Merkle root and written to Robinhood Chain.
CREATE TABLE anchors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  root TEXT NOT NULL,             -- sha256 Merkle root over the commits, hex
  count INTEGER NOT NULL,
  first_at TEXT NOT NULL,         -- earliest sealed_at in the batch
  last_at TEXT NOT NULL,          -- latest sealed_at in the batch
  created_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'unsent',  -- unsent | sent | confirmed | failed
  tx_hash TEXT,
  block INTEGER,
  anchored_at TEXT,               -- block time of the anchor transaction
  note TEXT
);
ALTER TABLE seals ADD COLUMN anchor_id INTEGER;
ALTER TABLE seals ADD COLUMN leaf_index INTEGER;
CREATE INDEX seals_anchor ON seals(anchor_id, leaf_index);
