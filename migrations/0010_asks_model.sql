-- Which OffRouter model answered (the browser falls back to another model when one is unavailable).
ALTER TABLE asks ADD COLUMN model TEXT;
