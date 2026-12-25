import { test } from 'node:test';
import assert from 'node:assert/strict';
import { open, options, frame, BACKLOG } from '../worker/stream.js';

const req = (h = {}) => new Request('https://auspexagent.com/v1/stream', { headers: h });
const u = (q = '') => new URL(`https://auspexagent.com/v1/stream${q}`);

test('options: filters, since_id or Last-Event-ID, bad input refused', () => {
  assert.deepEqual(options(u('?kind=contract,listing&symbol=ixs'), req()), { kinds: ['contract', 'listing'], sym: 'IXS', since: null });
  assert.equal(options(u(), req({ 'last-event-id': '42' })).since, 42);
  assert.equal(options(u('?since_id=7'), req({ 'last-event-id': '42' })).since, 7);
  assert.throws(() => options(u('?since_id=-1'), req()), /bad_since_id/);
  assert.throws(() => options(u('?symbol=a b'), req()), /bad_symbol/);
});

test('frame is one SSE event with the sign id', () => {
  assert.equal(frame({ id: 9, kind: 'contract' }), 'id: 9\nevent: sign\ndata: {"id":9,"kind":"contract"}\n\n');
});

test('stream sends signs after the cursor, keeps going, then says bye', async () => {
  const all = [{ id: 11, kind: 'contract', symbol: 'IXS' }, { id: 12, kind: 'listing', symbol: 'PONS' }];
  const seen = [];
  let round = 0;
  const select = async (where, args, limit) => {
    seen.push({ where, args, limit });
    round++;
    return round === 1 ? [all[0]] : round === 2 ? [all[1]] : [];
  };
  let t = 0;
  const realNow = Date.now;
  Date.now = () => realNow() + t;
  try {
    const r = open({ kinds: [], sym: null, since: null }, select, async () => 10, { wait: async (ms) => { t += ms; }, check: 1000, openFor: 3500 });
    assert.equal(r.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const text = await r.text();
    assert.match(text, /^retry: 15000\n: auspex signs after 10\./);
    assert.ok(text.indexOf('id: 11\n') < text.indexOf('id: 12\n'));
    assert.match(text, /event: bye\ndata: \{"reconnect_after_id":12\}/);
    assert.deepEqual(seen.map((x) => x.args[0]), [10, 11, 12, 12].slice(0, seen.length));
    assert.equal(seen[0].limit, BACKLOG);
  } finally { Date.now = realNow; }
});

test('symbol and kind filters go into the query', async () => {
  let got;
  const r = open({ kinds: ['contract'], sym: 'IXS', since: 5 }, async (where, args) => { got = { where, args }; return []; }, async () => 0, { wait: async () => {}, openFor: 0 });
  await r.text();
  assert.equal(got, undefined);
  const r2 = open({ kinds: ['contract'], sym: 'IXS', since: 5 }, async (where, args) => { got = { where, args }; return []; }, async () => 0, { wait: async () => {}, openFor: 50 });
  await r2.text();
  assert.match(got.where, /s\.kind IN \(\?\)/);
  assert.deepEqual(got.args, [5, 'contract', 'IXS', 'IXS', 'hoodeth:ixs', 'watch:ixs']);
});
