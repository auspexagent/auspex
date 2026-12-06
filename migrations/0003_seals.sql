-- Sealed Signs: commit now, reveal later (research_notes/greenlit/05-sealed-signs.md)
CREATE TABLE seals (
  commit_hash TEXT PRIMARY KEY,    -- sha256(body + ':' + salt), hex
  sealed_at TEXT NOT NULL,         -- server time when the commit arrived (ISO, UTC)
  ip_hash TEXT NOT NULL,           -- rate limit only, never shown
  revealed_at TEXT,
  body TEXT,                       -- the sealed JSON, public after reveal
  kind TEXT,                       -- registry | wallet | oracle | other
  ref TEXT,                        -- canonical proof id (commit sha, tx hash, proxy, url)
  status TEXT NOT NULL DEFAULT 'sealed',  -- sealed | true | false | review
  first INTEGER NOT NULL DEFAULT 0,
  new_to_auspex INTEGER NOT NULL DEFAULT 0,
  detail TEXT
);
CREATE INDEX seals_time ON seals(sealed_at DESC);
CREATE INDEX seals_ref ON seals(ref);
CREATE INDEX seals_ip ON seals(ip_hash, sealed_at);
