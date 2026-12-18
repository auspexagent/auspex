import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isoWeek, weekRange, build, sentence } from '../worker/week.js';

test('ISO weeks, including the ones that cross a year', () => {
  assert.equal(isoWeek(new Date('2026-12-18T09:00:00Z')), '2026-W51');
  assert.equal(isoWeek(new Date('2026-12-14T00:00:00Z')), '2026-W51');
  assert.equal(isoWeek(new Date('2026-12-13T23:59:59Z')), '2026-W50');
  assert.equal(isoWeek(new Date('2027-01-01T12:00:00Z')), '2026-W53');
  assert.equal(isoWeek(new Date('2027-01-04T00:00:00Z')), '2027-W01');
  assert.equal(isoWeek(new Date('2024-12-30T00:00:00Z')), '2025-W01');
});

test('weekRange: current week, a named week, bad labels', () => {
  const now = new Date('2026-12-18T09:00:00Z');
  const cur = weekRange(null, now);
  assert.deepEqual([cur.week, cur.from, cur.to, cur.running, cur.prev, cur.next], ['2026-W51', '2026-12-14T00:00:00.000Z', '2026-12-21T00:00:00.000Z', true, '2026-W50', null]);
  const past = weekRange('2026-W50', now);
  assert.deepEqual([past.from, past.running, past.next], ['2026-12-07T00:00:00.000Z', false, '2026-W51']);
  assert.equal(weekRange('2026-W53', now).from, '2026-12-28T00:00:00.000Z');
  assert.equal(weekRange('2025-W53', now), null);
  assert.equal(weekRange('2026-51', now), null);
  assert.equal(weekRange('2026-W00', now), null);
});

const range = weekRange('2026-W51', new Date('2026-12-18T09:00:00Z'));
const sign = (id, kind, at, symbol = 'DJT') => ({ id, kind, at, symbol, note: 'n', source_url: 'https://example.com' });

test('build sorts signs into the path and around, counts locks, keeps only PRs of that week', () => {
  const rows = [sign(1, 'trading_contract', '2026-12-16T17:46:04Z'), sign(2, 'trading_contract', '2026-12-18T01:46:01Z'), sign(3, 'contract', '2026-12-14T20:30:57Z')];
  const prs = [
    { pr: 1, title: 'add hood tokens', url: 'u', state: 'open', created_at: '2026-12-15T00:00:00Z', merged_at: null, keys: '["hoodeth:abc"]' },
    { pr: 2, title: 'older', url: 'u', state: 'merged', created_at: '2026-11-01T00:00:00Z', merged_at: '2026-12-16T00:00:00Z', keys: '["hoodeth:xyz"]' },
    { pr: 3, title: 'old', url: 'u', state: 'merged', created_at: '2026-11-01T00:00:00Z', merged_at: '2026-11-02T00:00:00Z', keys: '["hoodeth:q"]' },
  ];
  const r = build(range, { rows, prs, locks: 9 }, {});
  assert.equal(r.counts.trading_contract, 2);
  assert.equal(r.counts.contract, 1);
  assert.equal(r.counts.lock, 9);
  assert.deepEqual(r.path.map((s) => s.id), [1, 2]);
  assert.deepEqual(r.around.map((s) => s.id), [3]);
  assert.deepEqual(r.pull_requests.map((p) => [p.pr, p.symbols]), [[1, ['ABC']], [2, ['XYZ']]]);
  assert.equal(r.open_pull_requests, 1);
  assert.equal(r.quiet, false);
  assert.equal(r.summary, 'So far this week on the listing path: 2 first transfers into the trading contract.');
});

test('a quiet week says so, and lists read naturally', () => {
  const q = build(weekRange('2026-W50', new Date('2026-12-18T09:00:00Z')), { rows: [sign(1, 'contract', '2026-12-08T00:00:00Z')], prs: [] }, {});
  assert.equal(q.quiet, true);
  assert.equal(q.summary, 'That week, nothing new on the listing path.');
  const counts = { proposed: 1, registry: 2, ofc: 0, oracle: 1, trading_contract: 0, listing: 0 };
  assert.equal(sentence({ running: false, counts }), 'That week on the listing path: 1 BitGo pull request, 2 tokens added to the custody registry and 1 new Chainlink feed.');
});
