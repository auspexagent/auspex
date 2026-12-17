-- GLD / USD and ANT / USD price stocks but were stored as crypto: their names lack the "Robinhood" prefix.
UPDATE feeds SET asset_class = 'stock' WHERE name IN ('GLD / USD', 'ANT / USD');
