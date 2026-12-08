-- Seconds between a merge call's seal and the merge, for the reward rule (at least one hour).
ALTER TABLE seals ADD COLUMN lead_s INTEGER;
