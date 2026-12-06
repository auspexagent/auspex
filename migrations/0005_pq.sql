-- Quantum-sealed signs: post-quantum signed verdicts and anchors, finder keys.
-- A verdict row is never edited: a changed verdict (review -> true) gets a new signed row.
CREATE TABLE verdicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  commit_hash TEXT NOT NULL,
  statement TEXT NOT NULL,        -- the exact UTF-8 text that was signed
  hash TEXT NOT NULL,             -- sha256(statement), the Merkle leaf
  sig_ml TEXT NOT NULL,           -- ML-DSA-65 signature over statement, hex
  created_at TEXT NOT NULL,
  anchor_id INTEGER,
  leaf_index INTEGER
);
CREATE INDEX verdicts_commit ON verdicts(commit_hash, id);
CREATE INDEX verdicts_anchor ON verdicts(anchor_id, leaf_index);

CREATE TABLE finders (
  fp TEXT PRIMARY KEY,            -- sha256(ML-DSA-65 public key)
  pk TEXT NOT NULL,
  first_seen TEXT NOT NULL
);

ALTER TABLE seals ADD COLUMN finder TEXT;
ALTER TABLE seals ADD COLUMN finder_sig TEXT;   -- finder's ML-DSA-65 signature over the reveal message
ALTER TABLE seals ADD COLUMN verdict_id INTEGER;
CREATE INDEX seals_finder ON seals(finder);

ALTER TABLE anchors ADD COLUMN seals_n INTEGER;
ALTER TABLE anchors ADD COLUMN verdicts_n INTEGER;
ALTER TABLE anchors ADD COLUMN statement TEXT;
ALTER TABLE anchors ADD COLUMN sig_ml TEXT;      -- ML-DSA-65 over statement
ALTER TABLE anchors ADD COLUMN sig_slh TEXT;     -- SLH-DSA-SHA2-128s over statement
ALTER TABLE anchors ADD COLUMN sigs_hash TEXT;   -- sha256(sig_ml || sig_slh), written on chain
ALTER TABLE anchors ADD COLUMN key_fp TEXT;      -- sha256(pk_ml || pk_slh), written on chain
