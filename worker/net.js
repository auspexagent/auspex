// Reads from upstream sources (GitHub, the Chainlink feed list, Robinhood Chain RPC) go through fetchRetry: each try
// has a timeout, and a network error, a timeout, 429 or a 5xx is tried again with exponential backoff and jitter,
// honouring Retry-After up to 5 s. Only for reads that are safe to repeat; webhook posts and transactions do not use it.

const RETRY = new Set([408, 425, 429, 500, 502, 503, 504]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function backoff(attempt, base = 250, retryAfter = null) {
  const s = Number(retryAfter);
  if (Number.isFinite(s) && s >= 0) return Math.min(s * 1000, 5000);
  return Math.min(base * 2 ** attempt, 4000) + Math.floor(Math.random() * base);
}

export async function fetchRetry(url, init = {}, { tries = 3, base = 250, timeout = 10000, sleep = wait, fetcher = fetch } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetcher(url, { ...init, signal: AbortSignal.timeout(timeout) });
      if (!RETRY.has(r.status) || i === tries - 1) return r;
      last = new Error(`${r.status}`);
      await sleep(backoff(i, base, r.headers.get('retry-after')));
    } catch (err) {
      last = err;
      if (i === tries - 1) break;
      await sleep(backoff(i, base));
    }
  }
  throw new Error(`upstream unreachable after ${tries} tries: ${last?.message ?? last}`);
}
