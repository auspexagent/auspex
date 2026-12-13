// Contract check by Enclaus (enclaus.dev, @EnclausPrivate). Their scanner, Kestrel, deploys a token's verified
// contract on a fresh chain and tries known exploits against it. Auspex checks every registry token that is not a
// stock token (stock tokens are Robinhood's own contracts) at most once a day, with a partner key (secret
// ENCLAUS_KEY, 200 checks a UTC day). Enclaus keeps no scan by address, so the source of a result is the check
// itself: anyone can rerun it on the same address at enclaus.dev/app/scan.
//
// Wording, as Enclaus asks: never "safe" or "audited". A clean result reads "No exploit found by Enclaus, not an
// audit"; a contract Kestrel cannot read reads "could not check". The result is a box of its own next to the signs;
// it is not a sign about the token's prospects and Auspex adds no judgement to it.
//
// A token's first check, and any later check whose outcome differs from the one before, becomes a 'check' sign.

const KESTREL = 'https://kestrel.enclaus.dev/v1/scan-address/';
export const RERUN = 'https://enclaus.dev/app/scan';
const FRESH_MS = 24 * 3600e3; // a contract's code does not change; once a day is plenty
const RETRY_MS = 3600e3; // after a network error
const PER_POLL = 4; // a scan takes about 20 s; four per 15-minute poll cover the project tokens in under an hour
const DAILY_CAP = 150; // our own ceiling under the 200 a day
// Registry tokens checked before this time were already listed when checks began: their first check is a baseline
// sign (shown, never sent as an alert).
const START = '2026-12-13T03:00:00Z';

const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Enclaus's reason as one short sentence: the first line only (no compiler log), capitalised. */
export function reason(text, max = 200) {
  let t = String(text ?? '').split('\n')[0].trim();
  t = t.replace(/:\s*Compiling\b.*$/, '').replace(/\s+/g, ' ');
  if (t.length > max) t = `${t.slice(0, max - 1).replace(/\s+\S*$/, '')}…`;
  if (t && !/[.…!?]$/.test(t)) t += '.';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Kestrel's answer → one row. Never throws. */
export function shape(status, body, at) {
  const p = body?.partner;
  const base = { at, summary: null, contract: null, tried: null, conditions: null, left_today: Number.isFinite(p?.leftToday) ? p.leftToday : null, per_day: Number.isFinite(p?.perDay) ? p.perDay : null, error: null };
  // found: false with nothing tried means Kestrel could not set the contract up: that is could not check, not a pass.
  if (status === 200 && body?.found === false && !(body.tried > 0)) {
    return { ...base, status: 'could-not-check', summary: reason(body.summary || body.reason || 'Kestrel could not set this contract up'), contract: typeof body.contractName === 'string' ? body.contractName.slice(0, 80) : null, tried: 0, error: 'not-set-up' };
  }
  if (status === 200 && body && typeof body.found === 'boolean') {
    return {
      ...base,
      status: body.found ? 'exploit-found' : 'none-found',
      summary: typeof body.summary === 'string' ? body.summary.slice(0, 1200) : null,
      contract: typeof body.contractName === 'string' ? body.contractName.slice(0, 80) : null,
      tried: Number.isFinite(body.tried) ? body.tried : null,
      conditions: Array.isArray(body.conditionsChecked) ? body.conditionsChecked.length : null,
    };
  }
  // A 4xx with a reason (not verified, several source files, not a contract): Kestrel cannot check this one.
  if (status >= 400 && status < 500 && ![401, 403, 429].includes(status) && body?.error) {
    return { ...base, status: 'could-not-check', summary: reason(body.error), error: body.kind ? String(body.kind).slice(0, 60) : null };
  }
  return { ...base, status: 'error', error: `${status} ${String(body?.error ?? '').slice(0, 160)}`.trim() };
}

export async function scan(key, address, { fetcher = fetch, at = new Date().toISOString() } = {}) {
  try {
    const r = await fetcher(KESTREL + address.toLowerCase(), { headers: { 'x-partner-key': key, accept: 'application/json', 'user-agent': 'auspexagent.com' }, signal: AbortSignal.timeout(120_000) });
    return shape(r.status, await r.json().catch(() => null), at);
  } catch (e) {
    return shape(0, { error: `unreachable (${e?.name ?? 'error'})` }, at);
  }
}

/** The line a sign carries for a check. */
export function signNote(sym, address, c) {
  const who = `${sym} (${short(address)})`;
  if (c.status === 'none-found') return `Contract check by Enclaus: no exploit found in ${c.tried ?? 'its'} tries on ${who}. Not an audit.`;
  if (c.status === 'exploit-found') return `Contract check by Enclaus: Kestrel found a working exploit on ${who}. ${(c.summary ?? '').slice(0, 220)}`.trim();
  return `Contract check by Enclaus: could not check ${who}. ${c.summary ?? ''}`.trim();
}

/** Tokens due a check: never checked first, then the oldest; an error is retried after an hour. */
export async function due(db, now = Date.now()) {
  const { results } = await db.prepare(`
    SELECT t.key, t.symbol, lower(t.address) AS address,
      (SELECT at FROM enclaus_checks e WHERE e.address = lower(t.address) ORDER BY at DESC LIMIT 1) AS last_at,
      (SELECT status FROM enclaus_checks e WHERE e.address = lower(t.address) ORDER BY at DESC LIMIT 1) AS last_status,
      (SELECT status FROM enclaus_checks e WHERE e.address = lower(t.address) AND status != 'error' ORDER BY at DESC LIMIT 1) AS shown,
      (SELECT MIN(at) FROM signs s WHERE s.token_key = t.key AND s.kind = 'registry') AS registry_at
    FROM tokens t WHERE t.kind = 'token' AND t.address IS NOT NULL ORDER BY last_at IS NOT NULL, last_at`).all();
  return results.filter((t) => !t.last_at || now - Date.parse(t.last_at) >= (t.last_status === 'error' ? RETRY_MS : FRESH_MS));
}

export async function run(env, { fetcher = fetch, now = Date.now(), perPoll = PER_POLL } = {}) {
  const db = env.DB;
  if (!env.ENCLAUS_KEY) return { skipped: 'no key' };
  const day = new Date(now).toISOString().slice(0, 10);
  const usedKey = `enclaus:used:${day}`;
  let used = Number((await db.prepare('SELECT v FROM meta WHERE k = ?').bind(usedKey).first())?.v ?? 0);
  const list = await due(db, now);
  const out = { due: list.length, checked: [], used_today: used };
  for (const t of list.slice(0, perPoll)) {
    if (used >= DAILY_CAP) { out.capped = true; break; }
    const at = new Date(now).toISOString();
    const c = await scan(env.ENCLAUS_KEY, t.address, { fetcher, at });
    used++;
    const stmts = [
      db.prepare('INSERT INTO enclaus_checks (at, token_key, address, status, summary, contract, tried, conditions, left_today, per_day, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(c.at, t.key, t.address, c.status, c.summary, c.contract, c.tried, c.conditions, c.left_today, c.per_day, c.error),
      db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').bind(usedKey, String(used)),
    ];
    // A sign on the first result and whenever the outcome changes.
    if (c.status !== 'error' && c.status !== t.shown) {
      const baseline = !t.shown && (!t.registry_at || t.registry_at < START) ? 1 : 0;
      stmts.push(db.prepare('INSERT OR IGNORE INTO signs (kind, token_key, ticker, at, source_url, ref, note, baseline, uniq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind('check', t.key, '', c.at, RERUN, c.contract ? `Kestrel · ${c.contract}` : 'Kestrel', signNote(t.symbol, t.address, c), baseline, `enclaus:${t.address}:${c.at}`));
    }
    await db.batch(stmts);
    out.checked.push(`${t.symbol} ${c.status}`);
    if (c.status === 'error') { out.error = c.error; if (/^429/.test(c.error ?? '')) break; }
  }
  out.used_today = used;
  // A source error only when every check this poll failed to reach Enclaus.
  if (out.checked.length && out.checked.every((x) => x.endsWith(' error'))) throw new Error(`enclaus ${out.error}`);
  return out;
}

/** The result shown on a token's lookup: the latest one that is not a network error. */
export async function latest(db, address) {
  if (!address) return null;
  const r = await db.prepare("SELECT at, status, summary, contract, tried, conditions, left_today, per_day FROM enclaus_checks WHERE address = ? AND status != 'error' ORDER BY at DESC LIMIT 1")
    .bind(address.toLowerCase()).first();
  if (!r) return null;
  return {
    source: 'Enclaus',
    ...r,
    headline: r.status === 'none-found' ? 'No exploit found by Enclaus' : r.status === 'exploit-found' ? 'Enclaus found a working exploit' : 'Enclaus could not check this contract',
    note: 'Not an audit. Other bugs, or other ways to break the contract, may exist.',
    rerun: RERUN,
  };
}
