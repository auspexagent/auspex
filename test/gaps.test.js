import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listingGaps } from '../worker/index.js';

// Two queries: the listed tokens, then the count of registry tokens with no listing.
function db(listed, unlisted) {
  return { prepare: (sql) => ({ all: async () => ({ results: listed }), first: async () => ({ n: unlisted }), sql }) };
}

test('listing gaps mark each listed token by registry and list the ones missing from it', async () => {
  const r = await listingGaps(db([
    { symbol: 'CASHCAT', listed_at: '2026-08-06T13:31:00Z', in_registry: 1 },
    { symbol: 'NEWCO', listed_at: '2026-09-01T00:00:00Z', in_registry: 0 },
  ], 306));
  assert.deepEqual(r.listed.map((x) => [x.symbol, x.in_registry]), [['CASHCAT', true], ['NEWCO', false]]);
  assert.deepEqual(r.listed_without_registry, ['NEWCO']);
  assert.equal(r.registry_without_listing, 306);
});

test('no listing signs gives empty lists, not an error', async () => {
  const r = await listingGaps(db([], 0));
  assert.deepEqual(r, { listed: [], listed_without_registry: [], registry_without_listing: 0 });
});
