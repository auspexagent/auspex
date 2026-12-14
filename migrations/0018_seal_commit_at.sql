-- When the sealed BitGo commit was made (committer date, UTC). The First Find Cup and the seal reward count only
-- commits made after the cup opened. Null for every other kind and for seals judged before this rule.
ALTER TABLE seals ADD COLUMN commit_at TEXT;
