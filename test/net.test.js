import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchRetry, backoff } from '../worker/net.js';

const res = (status, headers = {}) => new Response(status === 204 ? null : '{}', { status, headers });
const noSleep = async () => {};

test('a 503 then a 200 returns the 200 after one retry', async () => {
  const seen = [];
  const fetcher = async () => { seen.push(1); return seen.length === 1 ? res(503) : res(200); };
  const r = await fetchRetry('https://x.test', {}, { fetcher, sleep: noSleep });
  assert.equal(r.status, 200);
  assert.equal(seen.length, 2);
});

test('a 404 is an answer, not a failure: no retry', async () => {
  let n = 0;
  const r = await fetchRetry('https://x.test', {}, { fetcher: async () => { n++; return res(404); }, sleep: noSleep });
  assert.equal(r.status, 404);
  assert.equal(n, 1);
});

test('network errors are retried, then reported after the last try', async () => {
  let n = 0;
  await assert.rejects(
    fetchRetry('https://x.test', {}, { tries: 3, fetcher: async () => { n++; throw new TypeError('fetch failed'); }, sleep: noSleep }),
    /unreachable after 3 tries: fetch failed/,
  );
  assert.equal(n, 3);
});

test('the last 5xx is returned so the caller can report its status', async () => {
  const r = await fetchRetry('https://x.test', {}, { tries: 2, fetcher: async () => res(502), sleep: noSleep });
  assert.equal(r.status, 502);
});

test('each try gets a timeout signal', async () => {
  let signal;
  await fetchRetry('https://x.test', {}, { fetcher: async (u, init) => { signal = init.signal; return res(200); }, sleep: noSleep });
  assert.ok(signal instanceof AbortSignal);
});

test('backoff grows, is capped, and honours Retry-After up to 5 s', () => {
  assert.ok(backoff(0, 250) < backoff(3, 250) + 250);
  assert.ok(backoff(10, 250) <= 4250);
  assert.equal(backoff(0, 250, '2'), 2000);
  assert.equal(backoff(0, 250, '60'), 5000);
});
