-- How many tokens the sealed BitGo commit adds to the Robinhood Chain list that Auspex held no registry sign for when
-- it was judged. The First Find Cup and the seal reward need at least one. Null for other kinds and older seals.
ALTER TABLE seals ADD COLUMN adds_token INTEGER;
