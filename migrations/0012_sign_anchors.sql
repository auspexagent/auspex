-- Signs go into anchors too (8 Dec 2026): each new sign becomes a Merkle leaf, sha256 of its canonical text.
-- Anchors can be sent through the AuspexAnchors contract; `contract` is its address, null for older anchors
-- that were a 0-value transaction from the signer to itself.
ALTER TABLE signs ADD COLUMN anchor_id INTEGER;
ALTER TABLE signs ADD COLUMN leaf_index INTEGER;
ALTER TABLE anchors ADD COLUMN signs_n INTEGER;
ALTER TABLE anchors ADD COLUMN contract TEXT;
CREATE INDEX IF NOT EXISTS signs_anchor ON signs (anchor_id, leaf_index);
