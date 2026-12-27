// Official list check by eyebrow (eyebrow.cc, @eyebrowCC). eyebrow compares a contract with Robinhood's own
// published list of stock tokens. Auspex sends each stock token in BitGo's registry to their public lookup once a
// day (no key, agreed with eyebrow by DM) and shows the answer as a box of its own on the token's page, with a link
// back. Auspex adds no judgement to it and it is not a sign.

const LOOKUP = 'https://eyebrow.cc/stock-token-check/lookup';
export const PAGE = 'https://eyebrow.cc/stock-token-check';
const FRESH_MS = 24 * 3600e3;
const RETRY_MS = 3600e3; // after a network error
const PER_POLL = 6; // 96 polls a day cover the ~300 stock tokens well inside a day
const TIMEOUT_MS = 8000;

const str = (v, n = 120) => (typeof v === 'string' && v ? v.slice(0, n) : null);

/** eyebrow's answer → one row. Never throws. */
export function shape(status, body, at) {
  if (status === 200 && body && typeof body.state === 'string') {
    return {
      at,
      state: body.state.slice(0, 40),
      list_source: str(body.listSource, 20),
      paused: str(body.paused, 10),
      drift: Array.isArray(body.drift) ? JSON.stringify(body.drift.slice(0, 20).map((d) => (typeof d === 'string' ? d.slice(0, 60) : d?.field ? String(d.field).slice(0, 60) : JSON.stringify(d).slice(0, 80)))) : '[]',
      isin: str(body.token?.isin, 20),
      chain_name: str(body.onChain?.name),
      snapshot_date: str(body.snapshotDate, 20),
      added_after_snapshot: body.addedAfterSnapshot ? 1 : 0,
      error: null,
    };
  }
  return { at, state: 'error', list_source: null, paused: null, drift: null, isin: null, chain_name: null, snapshot_date: null, added_after_snapshot: null, error: `${status} ${String(body?.error ?? '').slice(0, 160)}`.trim() };
}

export async function lookup(address, { fetcher = fetch, at = new Date().toISOString() } = {}) {
  try {
    const r = await fetcher(LOOKUP, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'auspexagent.com' }, body: JSON.stringify({ address }), signal: AbortSignal.timeout(TIMEOUT_MS) });
    return shape(r.status, await r.json().catch(() => null), at);
  } catch (e) {
    return shape(0, { error: `unreachable (${e?.name ?? 'error'})` }, at);
  }
}

/** Stock tokens due a check: never checked first, then the oldest; an error is retried after an hour. */
export async function due(db, now = Date.now()) {
  const { results } = await db.prepare(`
    SELECT t.key, t.symbol, lower(t.address) AS address,
      (SELECT at FROM eyebrow_checks e WHERE e.address = lower(t.address) ORDER BY at DESC LIMIT 1) AS last_at,
      (SELECT state FROM eyebrow_checks e WHERE e.address = lower(t.address) ORDER BY at DESC LIMIT 1) AS last_state
    FROM tokens t WHERE t.kind = 'stock' AND t.address IS NOT NULL ORDER BY last_at IS NOT NULL, last_at`).all();
  return results.filter((t) => !t.last_at || now - Date.parse(t.last_at) >= (t.last_state === 'error' ? RETRY_MS : FRESH_MS));
}

export async function run(env, { fetcher = fetch, now = Date.now(), perPoll = PER_POLL } = {}) {
  const db = env.DB;
  if (env.EYEBROW_OFF === '1') return { skipped: 'off' };
  const list = await due(db, now);
  const out = { due: list.length, checked: [] };
  for (const t of list.slice(0, perPoll)) {
    const c = await lookup(t.address, { fetcher, at: new Date(now).toISOString() });
    await db.prepare('INSERT INTO eyebrow_checks (at, token_key, address, state, list_source, paused, drift, isin, chain_name, snapshot_date, added_after_snapshot, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(c.at, t.key, t.address, c.state, c.list_source, c.paused, c.drift, c.isin, c.chain_name, c.snapshot_date, c.added_after_snapshot, c.error).run();
    out.checked.push(`${t.symbol} ${c.state}`);
    if (c.state === 'error') { out.error = c.error; if (/^429/.test(c.error ?? '')) break; }
  }
  if (out.checked.length && out.checked.every((x) => x.endsWith(' error'))) throw new Error(`eyebrow ${out.error}`);
  return out;
}

/** The answer shown on a stock token's page: the latest one that is not a network error. */
export async function latest(db, address) {
  if (!address) return null;
  const r = await db.prepare("SELECT at, state, list_source, paused, drift, isin, chain_name, snapshot_date, added_after_snapshot FROM eyebrow_checks WHERE address = ? AND state != 'error' ORDER BY at DESC LIMIT 1")
    .bind(address.toLowerCase()).first();
  if (!r) return null;
  return {
    source: 'eyebrow',
    ...r,
    drift: r.drift ? JSON.parse(r.drift) : [],
    added_after_snapshot: !!r.added_after_snapshot,
    official: r.state === 'official',
    page: PAGE,
    note: "eyebrow's answer, shown as they give it. Read once a day.",
  };
}
