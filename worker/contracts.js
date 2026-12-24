// Contract watch. A signed-in account asks Auspex to read a token contract on Robinhood Chain that is not in BitGo's
// registry. Auspex reads it once on the spot, keeps that read as the baseline, and from then on the 15-minute poll
// reads its owner and pause switch, and its proxy slots every few hours. A change becomes a contract sign, signed
// and anchored like every other sign. Being watched says nothing about the token: it is not a review and not a listing.
//
// One token per symbol: a symbol already used by a registry token, a Chainlink feed or another watched contract is
// refused, so a copy cannot borrow a known name in the feed, the alerts or the token lookup.
import { firstRead as readChain } from './sources.js';

export const MAX_WATCHED = 500;
const EXPLORER = 'https://robinhoodchain.blockscout.com';
const DAY = 86400e3;

export class Refused extends Error {
  constructor(code, hint, status = 400, extra = {}) { super(code); this.hint = hint; this.status = status; this.extra = extra; }
}

/** What the first read must show before a contract is watched. Returns the clean symbol and name. */
export function vet(read) {
  if (read.code === 'none') throw new Refused('not_a_contract', 'There is no contract at this address on Robinhood Chain (chain 4663).');
  if (read.code === 'delegated_wallet') throw new Refused('not_a_contract', 'This address is a wallet with an EIP-7702 delegation, not a token contract.');
  if (!read.symbol || read.decimals == null || !read.total_supply) throw new Refused('not_a_token', 'The contract did not answer symbol(), decimals() and totalSupply() like an ERC-20 token.');
  if (BigInt(read.total_supply) === 0n) throw new Refused('not_a_token', 'The token has a total supply of zero.');
  const symbol = read.symbol.trim().toUpperCase();
  if (!/^[A-Z0-9.]{1,24}$/.test(symbol)) throw new Refused('symbol_unsupported', 'Auspex keys tokens by symbol and takes letters, digits and dots only, up to 24.');
  const name = (read.name ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 64) || symbol;
  return { symbol, name };
}

/** A plain line for what the first read found, kept with the entry. */
export function describe(r) {
  const proxy = r.impl ? `a proxy (implementation ${r.impl})` : r.beacon ? `a beacon proxy (beacon ${r.beacon})` : 'not a proxy';
  const pause = r.paused == null ? 'no paused() switch' : r.paused ? 'paused' : 'pausable, not paused';
  const owner = { renounced: 'owner renounced', no_owner_function: 'no owner()', wallet: `owner is a wallet, ${r.owner}`, contract: `owner is a contract, ${r.owner}`, delegated_wallet: `owner is a wallet with a delegation, ${r.owner}` }[r.owner_kind] ?? `owner ${r.owner}`;
  return `At block ${r.block}: ${proxy}, ${pause}, ${owner}.`;
}

const publicRow = (w) => ({
  symbol: w.symbol, name: w.name, address: w.address, via: w.via, added_at: w.added_at, source_url: w.source_url, note: w.note,
  first_read: w.first_read ? JSON.parse(w.first_read) : null,
  now: { owner: w.owner ?? null, owner_seen_at: w.owner_at ?? null, paused: w.paused ?? null, impl: w.impl ?? null, beacon: w.beacon ?? null, checked_at: w.paused_at ?? w.slots_at ?? null },
  changes: w.changes ?? 0,
});

/** GET /v1/contracts: every watched contract, newest first, with its state now and how many changes were signed. */
export async function list(db) {
  const rows = (await db.prepare(`SELECT w.*, c.impl, c.beacon, c.paused, c.owner, c.owner_at, c.paused_at, c.slots_at,
      (SELECT COUNT(*) FROM signs s WHERE s.token_key = w.key AND s.kind = 'contract' AND s.baseline = 0) AS changes
    FROM watched w LEFT JOIN contract_state c ON c.address = w.address ORDER BY w.added_at DESC`).all()).results;
  return {
    note: 'Contracts outside BitGo\'s registry that Auspex reads every 15 minutes: owner and pause switch each poll, proxy slots every few hours. Watched is not a review and not a listing.',
    count: rows.length, max: MAX_WATCHED,
    request: 'POST /v1/contracts {"address":"0x…"} with an account (session or API key). How many a day depends on the tier.',
    contracts: rows.map(publicRow),
  };
}

/** POST /v1/contracts. read is injectable for tests. */
export async function request(req, env, json, w, limits, { read = readChain, now = () => new Date() } = {}) {
  if (!w || w.invalid) return json({ error: 'account_required', hint: 'Sign in with your wallet at https://auspexagent.com/account, free, to ask Auspex to watch a contract.' }, 401, 0);
  const body = await req.json().catch(() => null);
  const address = typeof body?.address === 'string' ? body.address.trim().toLowerCase() : '';
  if (!/^0x[0-9a-f]{40}$/.test(address)) return json({ error: 'bad_address', hint: 'Send {"address":"0x…"}, a token contract on Robinhood Chain.' }, 400, 0);
  const db = env.DB;
  const t = now();
  try {
    const known = await db.prepare("SELECT symbol, 'registry' AS src FROM tokens WHERE lower(address) = ?1 UNION ALL SELECT symbol, 'watched' AS src FROM watched WHERE address = ?1 LIMIT 1").bind(address).first();
    if (known) throw new Refused('already_watched', known.src === 'registry' ? `${known.symbol} is in BitGo's registry, so Auspex already reads it.` : `Auspex already watches this contract as ${known.symbol}.`, 409, { symbol: known.symbol });
    const perDay = limits?.contract_requests ?? 0;
    const [mine, all] = await Promise.all([
      db.prepare('SELECT COUNT(*) n FROM watched WHERE requested_by = ? AND added_at > ?').bind(w.account.id, new Date(t - DAY).toISOString()).first(),
      db.prepare('SELECT COUNT(*) n FROM watched').first(),
    ]);
    if (mine.n >= perDay) throw new Refused('daily_limit', `${perDay} a day on this tier. AUSPEX holders get more: https://auspexagent.com/token`, 429);
    if (all.n >= MAX_WATCHED) throw new Refused('watch_full', `Auspex watches up to ${MAX_WATCHED} contracts outside the registry for now.`, 503);
    const r = await read(address);
    const { symbol, name } = vet(r);
    const taken = await db.prepare("SELECT 'registry' AS src FROM tokens WHERE upper(symbol) = ?1 UNION ALL SELECT 'feed' FROM feeds WHERE upper(ticker) = ?1 UNION ALL SELECT 'watched' FROM watched WHERE upper(symbol) = ?1 OR key = ?2 LIMIT 1").bind(symbol, `watch:${symbol.toLowerCase()}`).first();
    if (taken) throw new Refused('symbol_taken', `${symbol} is already used by ${{ registry: 'a token in BitGo\'s registry', feed: 'a Chainlink feed', watched: 'another watched contract' }[taken.src]}. Auspex keeps one token per symbol so a copy cannot borrow a known name.`, 409, { symbol });
    const key = `watch:${symbol.toLowerCase()}`;
    const at = t.toISOString();
    const note = describe(r);
    await db.batch([
      db.prepare("INSERT INTO watched (key, symbol, name, address, added_at, source_url, note, via, requested_by, first_read) VALUES (?, ?, ?, ?, ?, ?, ?, 'request', ?, ?)")
        .bind(key, symbol, name, address, at, `${EXPLORER}/token/${address}`, note, w.account.id, JSON.stringify(r)),
      // The first read is the baseline: the next poll compares against it, so nothing found today becomes a sign.
      db.prepare(`INSERT INTO contract_state (address, token_key, impl, beacon, slots_at, paused, paused_at, owner, owner_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(address) DO UPDATE SET token_key = excluded.token_key, impl = excluded.impl, beacon = excluded.beacon, slots_at = excluded.slots_at, paused = excluded.paused, paused_at = excluded.paused_at, owner = excluded.owner, owner_at = excluded.owner_at`)
        .bind(address, key, r.impl, r.beacon, at, r.paused, at, r.owner, at),
    ]);
    return json({ ok: true, symbol, name, address, added_at: at, note, first_read: r, token: `https://auspexagent.com/?t=${encodeURIComponent(symbol)}#tokens`, left_today: perDay - mine.n - 1 }, 201, 0);
  } catch (e) {
    if (e instanceof Refused) return json({ error: e.message, hint: e.hint, ...e.extra }, e.status, 0);
    if (/^rpc /.test(e.message)) return json({ error: 'chain_unavailable', hint: 'Robinhood Chain did not answer. Try again in a minute.' }, 502, 0);
    throw e;
  }
}
