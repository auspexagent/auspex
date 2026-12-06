import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compute } from '../worker/leads.js';

test('compute gives per-token deltas in hours and medians per pair', () => {
  const rows = [
    { symbol: 'CASHCAT', kind: 'token', proposed: '2026-07-27T09:28:36Z', merged: '2026-07-28T07:09:00Z', listing: '2026-08-06T13:31:00Z' },
    { symbol: 'AAA', kind: 'stock', proposed: '2026-01-01T00:00:00Z', merged: '2026-01-01T10:00:00Z' },
    { symbol: 'BBB', kind: 'stock', proposed: '2026-01-01T00:00:00Z', merged: '2026-01-02T00:00:00Z' },
    { symbol: 'NONE', kind: 'stock', merged: '2026-01-01T00:00:00Z' },
  ];
  const out = compute(rows, '2026-12-06T00:00:00Z');
  assert.equal(out.computed_at, '2026-12-06T00:00:00Z');
  assert.equal(out.tokens.length, 3, 'a token with a single milestone has no delta');
  const cc = out.tokens.find((t) => t.symbol === 'CASHCAT');
  assert.deepEqual(cc.deltas.map((d) => [d.from, d.to, d.hours]), [['proposed', 'merged', 21.7], ['merged', 'listing', 222.4], ['proposed', 'listing', 244.0]]);
  const pm = out.pairs.find((p) => p.from === 'proposed' && p.to === 'merged');
  assert.deepEqual(pm, { from: 'proposed', to: 'merged', n: 3, median_hours: 21.7, min_hours: 10, max_hours: 24 });
  assert.deepEqual(out.pairs.find((p) => p.to === 'oracle'), { from: 'merged', to: 'oracle', n: 0 });
});
