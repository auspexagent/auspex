import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Auspex, AuspexError } from '../kit/index.js';

const fake = (routes) => {
  const seen = [];
  const f = async (url, init) => {
    seen.push({ url, auth: init.headers.authorization });
    const h = routes(url, seen.length);
    return new Response(JSON.stringify(h.body), { status: h.status ?? 200 });
  };
  f.seen = seen;
  return f;
};

test('builds paths, sends the key, cleans tickers', async () => {
  const f = fake(() => ({ body: { signs: [], proposals: [] } }));
  const a = new Auspex({ key: 'ak_test', fetch: f });
  await a.signs({ kind: ['registry', 'oracle'], symbol: '$cashcat', limit: 5 });
  await a.token('aapl');
  await a.week('2026-W51');
  await a.proposals();
  assert.deepEqual(f.seen.map((s) => s.url.replace('https://auspexagent.com', '')), [
    '/v1/signs?kind=registry%2Coracle&symbol=CASHCAT&limit=5', '/v1/tokens/AAPL', '/v1/week?week=2026-W51', '/v1/proposals?state=open',
  ]);
  assert.ok(f.seen.every((s) => s.auth === 'Bearer ak_test'));
  assert.throws(() => a.token('../x'), TypeError);
});

test('errors carry status, code and hint; 429 is retried', async () => {
  const f = fake((url, n) => (n === 1 ? { status: 429, body: { error: 'rate_limited' } } : { status: 401, body: { error: 'account_required', hint: 'sign in' } }));
  const a = new Auspex({ fetch: f, retries: 1 });
  const e = await a.proposals('all').catch((x) => x);
  assert.ok(e instanceof AuspexError);
  assert.deepEqual([e.status, e.code, e.hint, f.seen.length], [401, 'account_required', 'sign in', 2]);
  assert.equal(f.seen[0].auth, undefined);
});

test('follow yields each new sign once, oldest first, and stops on abort', async () => {
  const ctl = new AbortController();
  const f = fake((url) => {
    const since = Number(new URL(url).searchParams.get('since_id'));
    if (!url.includes('since_id')) return { body: { signs: [{ id: 10 }] } };
    if (since === 10) return { body: { signs: [{ id: 12 }, { id: 11 }] } };
    ctl.abort();
    return { body: { signs: [] } };
  });
  const got = [];
  for await (const s of new Auspex({ fetch: f }).follow({ interval: 5, signal: ctl.signal })) got.push(s.id);
  assert.deepEqual(got, [11, 12]);
});
