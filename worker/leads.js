// Lead times: for each token, the time between its public signs. Computed on request from stored signs only;
// nothing is estimated. Pairs with no data are left out, and every answer carries the time it was computed.

// Milestones in the order a token usually meets them.
export const STEPS = ['proposed', 'merged', 'ofc', 'trading_contract', 'oracle', 'listing'];
export const PAIRS = [
  ['proposed', 'merged'],   // a BitGo pull request opened → merged into master
  ['merged', 'oracle'],     // in the registry → Chainlink feed
  ['merged', 'listing'],    // in the registry → tradable in the Robinhood app
  ['proposed', 'listing'],
  ['trading_contract', 'listing'],
];

const H = 3600e3;
const hours = (a, b) => Math.round(((Date.parse(b) - Date.parse(a)) / H) * 10) / 10;

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round(((s[m - 1] + s[m]) / 2) * 10) / 10;
}

/** rows: [{symbol, kind, proposed, merged, ofc, trading_contract, oracle, listing}] (ISO or null) */
export function compute(rows, now = new Date().toISOString()) {
  const tokens = [];
  const byPair = new Map(PAIRS.map((p) => [p.join('>'), []]));
  for (const r of rows) {
    const deltas = [];
    for (const [a, b] of PAIRS) {
      if (!r[a] || !r[b]) continue;
      const h = hours(r[a], r[b]);
      deltas.push({ from: a, to: b, hours: h });
      byPair.get(`${a}>${b}`).push(h);
    }
    if (deltas.length) tokens.push({ symbol: r.symbol, kind: r.kind, milestones: Object.fromEntries(STEPS.filter((s) => r[s]).map((s) => [s, r[s]])), deltas });
  }
  const pairs = PAIRS.map(([a, b]) => {
    const xs = byPair.get(`${a}>${b}`);
    return xs.length ? { from: a, to: b, n: xs.length, median_hours: median(xs), min_hours: Math.min(...xs), max_hours: Math.max(...xs) } : { from: a, to: b, n: 0 };
  });
  return { computed_at: now, pairs, tokens };
}

/** Reads the milestones from D1. merged comes from the pull request that first merged the token. */
export async function load(db, symbol) {
  const where = symbol ? 'WHERE t.symbol = ?' : '';
  const q = db.prepare(`SELECT t.key, t.symbol, t.kind,
      (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'proposed') AS proposed,
      (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'ofc') AS ofc,
      (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'trading_contract') AS trading_contract,
      (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'listing') AS listing,
      (SELECT MIN(at) FROM signs WHERE kind = 'oracle' AND ticker = t.symbol AND baseline = 0) AS oracle
    FROM tokens t ${where}`);
  const [rows, merged] = await Promise.all([
    (symbol ? q.bind(symbol) : q).all(),
    db.prepare("SELECT keys, merged_at FROM proposals WHERE state = 'merged' AND merged_at IS NOT NULL").all(),
  ]);
  const firstMerge = new Map();
  for (const p of merged.results) for (const k of JSON.parse(p.keys)) if (!firstMerge.has(k) || p.merged_at < firstMerge.get(k)) firstMerge.set(k, p.merged_at);
  return rows.results.map((r) => ({ ...r, merged: firstMerge.get(r.key) ?? null }));
}
