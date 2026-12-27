import * as seals from './seals.js';
import * as anchor from './anchor.js';
import * as signsOnchain from './signs-onchain.js';
import * as src from './sources.js';
import * as hoodlock from './hoodlock.js';
import * as leads from './leads.js';
import * as watch from './watch.js';
import * as alerts from './alerts.js';
import * as mcp from './mcp.js';
import * as x402 from './x402.js';
import * as stream from './stream.js';
import * as pq from './pq.js';
import * as askAi from './ask.js';
import * as account from './account.js';
import { fetchRetry } from './net.js';
import * as hey from './hey.js';
import * as enclaus from './enclaus.js';
import * as eyebrow from './eyebrow.js';
import * as week from './week.js';
import * as contracts from './contracts.js';

const RPC = src.RPC;
const SOURCES = ['registry', 'ofc', 'proposals', 'feeds', 'listings', 'contracts', 'trading_contract', 'hoodlock', 'enclaus', 'eyebrow'];
const POLL_MINUTES = 15;

const json = (data, status = 200, maxAge = 30) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'cache-control': `public, max-age=${maxAge}`,
    },
  });

const SIGN_SELECT = `
  SELECT s.id, s.kind, s.at, s.source_url, s.ref, s.note,
         COALESCE(t.symbol, w.symbol, NULLIF(s.ticker, ''), NULLIF(UPPER(SUBSTR(s.token_key, 9)), '')) AS symbol, COALESCE(t.name, w.name) AS name,
         COALESCE(t.kind, CASE WHEN w.key IS NOT NULL THEN 'watched' END) AS token_kind, COALESCE(t.address, w.address) AS address
  FROM signs s LEFT JOIN tokens t ON t.key = s.token_key LEFT JOIN watched w ON w.key = s.token_key`;

// Signs after an id, oldest first (deliveries), and the newest ones (test alerts).
const signsAfter = (db) => async (afterId, limit) => (await db.prepare(`${SIGN_SELECT} WHERE s.baseline = 0 AND s.id > ? ORDER BY s.id ASC LIMIT ?`).bind(afterId, limit).all()).results;
const signsRecent = (db) => async (limit) => (await db.prepare(`${SIGN_SELECT} WHERE s.baseline = 0 ORDER BY s.at DESC, s.id DESC LIMIT ?`).bind(limit).all()).results;

async function stats(db) {
  const [kinds, feeds, signs, last, poll, prs] = await Promise.all([
    db.prepare('SELECT kind, COUNT(*) n FROM tokens GROUP BY kind').all(),
    db.prepare('SELECT asset_class, COUNT(*) n FROM feeds GROUP BY asset_class').all(),
    db.prepare('SELECT kind, COUNT(*) n FROM signs WHERE baseline = 0 GROUP BY kind').all(),
    db.prepare(`${SIGN_SELECT} WHERE s.baseline = 0 ORDER BY s.at DESC LIMIT 1`).first(),
    db.prepare("SELECT v FROM meta WHERE k = 'last_poll'").first(),
    db.prepare("SELECT COUNT(*) n FROM proposals WHERE keys != '[]' AND state = 'open'").first().catch(() => null),
  ]);
  const gaps = await gapData(db);
  const by = (rows, k) => Object.fromEntries(rows.results.map((r) => [r[k], r.n]));
  return {
    registry: by(kinds, 'kind'),
    feeds: by(feeds, 'asset_class'),
    signs: by(signs, 'kind'),
    last_sign: last,
    gaps: { stock_without_feed: gaps.stock_without_feed.length, feed_without_registry: gaps.feed_without_registry.length },
    last_poll: poll?.v ?? null,
    open_proposals: prs?.n ?? null,
  };
}

async function gapData(db) {
  const [stocks, feeds] = await Promise.all([
    db.prepare("SELECT symbol, name, address FROM tokens WHERE kind = 'stock' ORDER BY symbol").all(),
    db.prepare("SELECT ticker, name, proxy FROM feeds WHERE asset_class = 'stock' ORDER BY ticker").all(),
  ]);
  const fed = new Set(feeds.results.map((f) => f.ticker));
  const reg = new Set(stocks.results.map((s) => s.symbol));
  return {
    stock_without_feed: stocks.results.filter((s) => !fed.has(s.symbol)),
    feed_without_registry: feeds.results.filter((f) => !reg.has(f.ticker)),
    covered: stocks.results.filter((s) => fed.has(s.symbol)).map((s) => s.symbol),
  };
}

// Tokens with an app-listing sign, each marked by whether BitGo's custody registry has it, plus how many registry
// tokens have no listing sign yet.
export async function listingGaps(db) {
  const [listed, unlisted] = await Promise.all([
    db.prepare(`SELECT COALESCE(t.symbol, NULLIF(s.ticker, ''), UPPER(SUBSTR(s.token_key, 9))) AS symbol, MIN(s.at) AS listed_at,
        EXISTS (SELECT 1 FROM signs r WHERE r.kind = 'registry' AND r.token_key = s.token_key) AS in_registry
      FROM signs s LEFT JOIN tokens t ON t.key = s.token_key WHERE s.kind = 'listing' GROUP BY s.token_key ORDER BY listed_at DESC`).all(),
    db.prepare(`SELECT COUNT(*) AS n FROM tokens t WHERE EXISTS (SELECT 1 FROM signs r WHERE r.kind = 'registry' AND r.token_key = t.key)
      AND NOT EXISTS (SELECT 1 FROM signs l WHERE l.kind = 'listing' AND l.token_key = t.key)`).first(),
  ]);
  const rows = listed.results.map((r) => ({ symbol: r.symbol, listed_at: r.listed_at, in_registry: !!r.in_registry }));
  return { listed: rows, listed_without_registry: rows.filter((r) => !r.in_registry).map((r) => r.symbol), registry_without_listing: unlisted?.n ?? 0 };
}

// Each source's last good read and last error. A source is ok when it was read within two poll intervals.
async function status(db) {
  const rows = (await db.prepare("SELECT k, v FROM meta WHERE k LIKE 'src:%' OR k = 'last_poll'").all()).results;
  const m = Object.fromEntries(rows.map((r) => [r.k, r.v]));
  const now = Date.now();
  const sources = SOURCES.map((name) => {
    const s = JSON.parse(m[`src:${name}`] ?? '{}');
    const fresh = s.ok_at && now - Date.parse(s.ok_at) < 2 * POLL_MINUTES * 60e3 + 120e3;
    const failing = s.err_at && (!s.ok_at || s.err_at > s.ok_at);
    return { name, ok: !!fresh && !failing, ok_at: s.ok_at ?? null, err_at: s.err_at ?? null, err: failing ? s.err : null, last: s.last ?? null };
  });
  const a = await db.prepare('SELECT id, status, created_at, anchored_at FROM anchors ORDER BY id DESC LIMIT 1').first().catch(() => null);
  return { ok: sources.every((s) => s.ok), poll_minutes: POLL_MINUTES, last_poll: m.last_poll ?? null, sources, last_anchor: a, checked_at: new Date(now).toISOString() };
}

const XML = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

// Atom feed of the newest signs, filterable like /v1/signs.
async function feed(url, env, w) {
  const q = new URLSearchParams({ limit: '50' });
  for (const k of ['kind', 'symbol']) if (url.searchParams.get(k)) q.set(k, url.searchParams.get(k));
  const { signs } = await (await api(new URL(`/v1/signs?${q}`, url), env, w)).json();
  const self = `https://auspexagent.com/feed.xml${url.search}`;
  const items = signs.map((s) => `<entry><id>tag:auspexagent.com,2026:sign:${s.id}</id><title>${XML(watch.line(s).split(' · ').slice(0, 2).join(' · '))}</title><updated>${XML(s.at)}</updated><link href="${XML(s.source_url)}"/><summary>${XML(s.note ?? '')}</summary></entry>`).join('');
  const xml = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Auspex signs</title><subtitle>Public signs on Robinhood Chain. A sign is a public record, not a prediction.</subtitle><id>${XML(self)}</id><link rel="self" href="${XML(self)}"/><link href="https://auspexagent.com/"/><updated>${XML(signs[0]?.at ?? new Date().toISOString())}</updated>${items}</feed>`;
  return new Response(xml, { headers: { 'content-type': 'application/atom+xml; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': w ? 'private, max-age=60' : 'public, max-age=120' } });
}

// Who sees what. Visitors read every summary: signs from the last 30 days (25 a request), any token, open pull
// requests, lead-time medians, coverage, and the trust endpoints; 60 requests a minute per IP. An account (session
// cookie or API key) adds full history, every proposal state, high daily limits, watches, private asks and seals.
const SIGN_IN = 'Free with a wallet signature at https://auspexagent.com/account. Scripts and agents: create an API key there and send Authorization: Bearer <key>.';
const needAccount = () => json({ error: 'account_required', hint: SIGN_IN }, 401, 0);

// What Auspex itself controls on Robinhood Chain, so a reader can tell our addresses from the contracts we only read.
async function ownAddresses(env) {
  const contract = (/^0x[0-9a-fA-F]{40}$/.test(env.ANCHOR_CONTRACT ?? '') ? env.ANCHOR_CONTRACT : (await env.DB.prepare("SELECT v FROM meta WHERE k = 'anchor_contract'").first())?.v) ?? null;
  const signsContract = await signsOnchain.contractOf(env);
  const EX = 'https://robinhoodchain.blockscout.com/address/';
  return {
    name: 'Auspex',
    site: 'https://auspexagent.com',
    source: 'https://github.com/auspexagent/auspex',
    x: 'https://x.com/AuspexAgent',
    chain: { name: 'Robinhood Chain', id: 4663 },
    controls: [
      { role: 'anchor signer', kind: 'EOA', address: anchor.signer(env), note: 'Sends every anchor transaction. Holds gas only.', explorer: anchor.signer(env) ? EX + anchor.signer(env) : null },
      { role: 'anchor log contract', kind: 'contract', address: contract, note: 'AuspexAnchors: emits one Anchored event per anchor. No owner, no upgrade, no funds. Source: contracts/AuspexAnchors.sol', explorer: contract ? EX + contract : null },
      { role: 'sign verifier contract', kind: 'contract', address: signsContract, note: 'AuspexSigns: keeps one Merkle root over the signs of each anchor and checks a sign against it. Only the anchor signer can store a root; a stored root never changes. No upgrade, no funds. Source: contracts/AuspexSigns.sol', explorer: signsContract ? EX + signsContract : null },
      { role: 'x402 payee', kind: 'EOA with an EIP-7702 delegation', address: x402.PAY_TO, note: 'Receives USDG for /x402 paid calls. A wallet, not a contract Auspex deployed: its code is the EIP-7702 pointer to MetaMask\'s EIP7702StatelessDeleGator, verified on Sourcify.', delegate: '0x63c0c19a282a1b52b07dd5a65b58948a07dae32b', delegate_source: 'https://repo.sourcify.dev/4663/0x63c0c19a282a1b52b07dd5a65b58948a07dae32b', explorer: EX + x402.PAY_TO },
    ].filter((c) => c.address),
    does_not_control: 'Auspex owns no token contract. The tokens, Chainlink proxies and trading contracts in its records belong to their issuers; Auspex only reads them.',
    post_quantum_keys: 'https://auspexagent.com/v1/pq',
    anchors: 'https://auspexagent.com/v1/anchors',
  };
}

async function api(url, env, w = null) {
  const db = env.DB;
  const p = url.pathname;
  const member = !!(w && !w.invalid);

  if (p === '/v1' || p === '/v1/') {
    return json({
      name: 'Auspex Signal API',
      note: 'Public records only. A sign is a public record, not a prediction.',
      access: { anonymous: 'No key needed to read: signs from the last 30 days (25 a request), any token, open pull requests, lead-time medians, coverage, stats, status, seals, anchors and keys. 60 requests a minute per IP.', account: 'Full history, every proposal state, 2,000+ requests a day, Telegram, email and webhook alerts, private asks and seals. ' + SIGN_IN },
      endpoints: ['GET /v1/auth/nonce', 'POST /v1/auth/verify', 'GET /v1/me', '/v1/stats', '/v1/status', '/v1/signs?kind=&symbol=&limit=&before=&since_id=', '/v1/tokens/{symbol or 0x address}', '/v1/proposals?state=open|merged|closed|all', '/v1/leads?symbol=&view=summary', '/v1/gaps', '/v1/gaps?view=summary', '/v1/week?week=YYYY-Www (listing watch)', '/v1/contracts (contract watch)', 'POST /v1/contracts {address}', '/v1/sky', '/v1/head', 'POST /v1/watch', 'GET|DELETE /v1/watch/{id}', '/feed.xml?kind=&symbol=', 'GET /v1/stream?kind=&symbol=&since_id= (Server-Sent Events, account)', 'POST /mcp', 'GET /x402 (paid: brief, export)', 'GET|POST /v1/ask (E2EE only)', 'POST /v1/seal', 'POST /v1/reveal', 'POST /v1/calls (merge call in one step)', '/v1/seals', '/v1/seals/leaders?round=YYYY-MM', '/v1/records/{id} (one finder\'s revealed seals)', '/v1/cup (First Find Cup standings)', 'POST /v1/me/cup/claim (signed-in winner)', '/v1/seals/{commit}', '/v1/anchors', '/v1/anchors/{id}', '/v1/signs/{id}/proof', '/v1/pq', '/v1/finders/{fingerprint}'],
    }, 200, 300);
  }
  if (p === '/v1/stats') return json(await stats(db));
  if (p === '/v1/status') return json(await status(db), 200, 30);

  if (p === '/v1/proposals') {
    const st = url.searchParams.get('state') ?? 'open';
    if (!member && st !== 'open') return needAccount();
    const rows = await db.prepare(`SELECT pr, title, url, state, created_at, merged_at, closed_at, keys, checked_at FROM proposals
      WHERE keys != '[]' ${st === 'all' ? '' : 'AND state = ?'} ORDER BY created_at DESC LIMIT 100`).bind(...(st === 'all' ? [] : [st])).all();
    return json({ state: st, proposals: rows.results.map((r) => ({ ...r, symbols: JSON.parse(r.keys).map((k) => k.slice(8).toUpperCase()), keys: undefined })) }, 200, 60);
  }

  if (p === '/v1/leads') {
    const sym = url.searchParams.get('symbol')?.toUpperCase();
    // Visitors get the medians or one token; the per-token list for every token needs an account.
    if (!member && !sym && url.searchParams.get('view') !== 'summary') return needAccount();
    if (sym && !/^[A-Z0-9.]{1,24}$/.test(sym)) return json({ error: 'bad_symbol' }, 400);
    const out = leads.compute(await leads.load(db, sym));
    if (url.searchParams.get('view') === 'summary') delete out.tokens;
    return json(out, 200, 300);
  }

  if (p === '/v1/head') {
    const r = await fetchRetry(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
    }, { tries: 2, timeout: 5000 }).catch(() => ({ ok: false }));
    const body = r.ok ? await r.json().catch(() => null) : null;
    if (!body?.result) return json({ error: 'rpc_unavailable' }, 502, 0);
    return json({ chain: 4663, block: parseInt(body.result, 16), at: new Date().toISOString() }, 200, 5);
  }

  if (p === '/v1/signs') {
    const kind = url.searchParams.get('kind');
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 30, 1), 200);
    const before = url.searchParams.get('before');
    const sinceId = Number(url.searchParams.get('since_id')) || 0;
    const sym = url.searchParams.get('symbol')?.toUpperCase();
    const where = ['s.baseline = 0'];
    const args = [];
    // Visitors: the last 30 days, 25 a request, paging allowed inside that window.
    if (!member) { where.push('s.at >= ?'); args.push(new Date(Date.now() - account.LIMITS.anon.history_days * 86400e3).toISOString()); }
    // kind takes one kind or a comma-separated list.
    const kinds = (kind ?? '').split(',').map((k) => k.trim()).filter((k) => /^[a-z_]{2,20}$/.test(k)).slice(0, 10);
    if (kinds.length) { where.push(`s.kind IN (${kinds.map(() => '?').join(', ')})`); args.push(...kinds); }
    if (before) { where.push('s.at < ?'); args.push(before); }
    if (sinceId) { where.push('s.id > ?'); args.push(sinceId); }
    if (sym) { where.push("(t.symbol = ? OR (s.ticker = ? AND s.kind = 'oracle') OR s.token_key IN (?, ?))"); args.push(sym, sym, `hoodeth:${sym.toLowerCase()}`, `watch:${sym.toLowerCase()}`); }
    const rows = await db.prepare(`${SIGN_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.at DESC, s.id DESC LIMIT ?`)
      .bind(...args, member ? limit : Math.min(limit, account.LIMITS.anon.signs_max)).all();
    if (!member) return json({ signs: rows.results, limited: true, window_days: account.LIMITS.anon.history_days, max_per_request: account.LIMITS.anon.signs_max, hint: SIGN_IN }, 200, 60);
    return json({ signs: rows.results });
  }

  // A token by its contract address: the same answer as by its symbol, for tools that only hold the address.
  const addr = /^\/v1\/tokens\/(0x[0-9a-fA-F]{40})$/.exec(p);
  const byAddress = addr ? await db.prepare("SELECT symbol, key, 'registry' AS src FROM tokens WHERE lower(address) = ?1 UNION ALL SELECT symbol, key, 'watched' AS src FROM watched WHERE lower(address) = ?1 LIMIT 1").bind(addr[1].toLowerCase()).first() : null;
  // A watched contract found by its address is answered as itself, even if a registry token later takes its symbol.
  const viaWatched = byAddress?.src === 'watched';
  if (addr && !byAddress) return json({ error: 'not_found', address: addr[1].toLowerCase() }, 404, 300);
  const tm = addr ? [null, byAddress.symbol] : /^\/v1\/tokens\/([A-Za-z0-9.]{1,24})$/.exec(p);
  if (tm) {
    const sym = tm[1].toUpperCase();
    const token = viaWatched ? null : await db.prepare('SELECT * FROM tokens WHERE symbol = ?').bind(sym).first();
    const feed = viaWatched ? null : await db.prepare('SELECT * FROM feeds WHERE ticker = ?').bind(sym).first();
    // A contract outside BitGo's registry (added for its team, or on request): its own field, never read as a registry entry.
    const watched = token ? null : await db.prepare(`SELECT w.key, w.symbol, w.name, w.address, w.added_at, w.source_url, w.note, w.via, w.first_read, c.impl, c.beacon, c.paused, c.owner, c.owner_at AS owner_seen_at, c.paused_at AS checked_at
      FROM watched w LEFT JOIN contract_state c ON c.address = w.address WHERE ${viaWatched ? 'w.key' : 'w.symbol'} = ?`).bind(viaWatched ? byAddress.key : sym).first();
    if (watched) watched.first_read = watched.first_read ? JSON.parse(watched.first_read) : null;
    const key = token?.key ?? watched?.key ?? `hoodeth:${sym.toLowerCase()}`;
    const signs = await db.prepare(`${SIGN_SELECT} WHERE (s.token_key = ? OR (s.ticker = ? AND s.kind = 'oracle')) ORDER BY s.at ASC`).bind(key, viaWatched ? '' : sym).all();
    if (!token && !feed && !watched && !signs.results.length) return json({ error: 'not_found', symbol: sym }, 404);
    // Builder context from HEY for project tokens (not stock tokens, which HEY does not cover), read in parallel.
    const [lead, builder] = await Promise.all([
      token ? leads.load(db, sym).then((l) => leads.compute(l).tokens[0] ?? null) : null,
      token && token.kind !== 'stock' ? hey.builder(token.address) : null,
    ]);
    // Contract check by Enclaus, for project tokens; its own field, never mixed into the signs' reading.
    const contract_check = token && token.kind === 'token' ? await enclaus.latest(db, token.address).catch(() => null) : null;
    // Official list check by eyebrow, for stock tokens; its own field as well.
    const list_check = token && token.kind === 'stock' ? await eyebrow.latest(db, token.address).catch(() => null) : null;
    return json({ token, feed, ...(watched ? { watched: { ...watched, in_registry: false, reads: 'owner and pause state every 15 minutes, proxy slots every few hours', note_watched: 'Watched is not a review and not a listing.' } } : {}), signs: signs.results, lead, builder, contract_check, list_check });
  }

  if (p === '/v1/contracts') return json(await contracts.list(db), 200, 60);

  if (p === '/v1/gaps') {
    const g = await gapData(db);
    if (url.searchParams.get('view') !== 'summary') return json(g, 200, 120);
    // Compact form for agents and scripts: counts and symbols only, with the time the sources were last read.
    const [poll, lst] = await Promise.all([
      db.prepare("SELECT v FROM meta WHERE k = 'last_poll'").first(),
      listingGaps(db),
    ]);
    return json({
      read_at: poll?.v ?? null,
      counts: { stock_without_feed: g.stock_without_feed.length, feed_without_registry: g.feed_without_registry.length, covered: g.covered.length, listed: lst.listed.length, listed_without_registry: lst.listed_without_registry.length, registry_without_listing: lst.registry_without_listing },
      stock_without_feed: g.stock_without_feed.map((s) => s.symbol),
      feed_without_registry: g.feed_without_registry.map((f) => f.ticker),
      covered: g.covered,
      // App listings against the custody registry, so "listed but not in the registry" is one call.
      listed: lst.listed,
      listed_without_registry: lst.listed_without_registry,
    }, 200, 120);
  }
  if (p === '/v1/week') {
    const range = week.weekRange(url.searchParams.get('week'));
    if (!range) return json({ error: 'bad_week', hint: 'ISO week as YYYY-Www, e.g. 2026-W51. Leave it out for the week running now.' }, 400);
    if (range.from > new Date().toISOString()) return json({ error: 'future_week', week: range.week }, 400);
    // Visitors read the weeks inside their 30-day window; older weeks need an account, like /v1/signs.
    if (!member && Date.parse(range.to) < Date.now() - account.LIMITS.anon.history_days * 86400e3) return needAccount();
    const [data, g] = await Promise.all([week.load(db, SIGN_SELECT, range), gapData(db)]);
    const out = week.build(range, data, { stock_without_feed: g.stock_without_feed.length, feed_without_registry: g.feed_without_registry.length, covered: g.covered.length, as_of: 'now' });
    return json({ read_at: data.read_at, ...out }, 200, range.running ? 120 : 3600);
  }
  if (p === '/v1/seals') return seals.list(url, env, json);
  if (p === '/v1/seals/leaders') return seals.leaders(env, json, url.searchParams.get('round'));
  if (p === '/v1/cup') return seals.cup(env, json);
  const sm = /^\/v1\/seals\/([0-9a-fA-F]{64})$/.exec(p);
  if (sm) return seals.get(sm[1], env, json, anchor);
  const gp = /^\/v1\/signs\/(\d{1,9})\/proof$/.exec(p);
  if (gp) return anchor.signProof(env, json, Number(gp[1]));
  if (p === '/v1/anchors') return anchor.list(env, json);
  if (p === '/v1/pq' || p === '/.well-known/auspex-pq.json') return seals.keys(env, json);
  if (p === '/.well-known/auspex.json') return json(await ownAddresses(env), 200, 300);
  const fm = /^\/v1\/finders\/([0-9a-fA-F]{64})$/.exec(p);
  if (fm) return seals.finder(fm[1], env, json);
  const rm = /^\/v1\/records\/([0-9a-f]{16})$/.exec(p);
  if (rm) return seals.record(rm[1], env, json);
  const am = /^\/v1\/anchors\/(\d{1,9})$/.exec(p);
  if (am) return anchor.leaves(env, Number(am[1]), json);

  if (p === '/v1/sky') {
    const rows = await db.prepare(`
      SELECT t.symbol, t.kind,
        (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'registry') AS registry_at,
        (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'listing') AS listed_at,
        EXISTS (SELECT 1 FROM feeds f WHERE f.ticker = t.symbol) AS has_feed
      FROM tokens t`).all();
    return json({ points: rows.results }, 200, 120);
  }

  return json({ error: 'not_found' }, 404);
}

const INTERNAL = { internal: true, tier: 'pro' };

// Paid resources (x402). Both read the same public records as /v1; brief adds an ML-DSA-65 signature, export a bigger page.
async function brief(url, env, sym) {
  const get = async (path) => { const r = await api(new URL(path, url), env, INTERNAL); return { status: r.status, body: await r.json() }; };
  const tok = await get(`/v1/tokens/${encodeURIComponent(sym)}`);
  if (tok.status !== 200) return { status: tok.status, body: { error: 'not_found', symbol: sym } };
  const [props, gaps, st] = await Promise.all([get('/v1/proposals?state=all'), get('/v1/gaps?view=summary'), get('/v1/status')]);
  const data = {
    symbol: sym,
    token: tok.body.token,
    feed: tok.body.feed,
    signs: tok.body.signs,
    lead: tok.body.lead,
    proposals: props.body.proposals.filter((p) => p.symbols.includes(sym)),
    gap: gaps.body.stock_without_feed.includes(sym) ? 'stock_without_feed' : gaps.body.feed_without_registry.includes(sym) ? 'feed_without_registry' : gaps.body.covered.includes(sym) ? 'covered' : null,
    sources: { ok: st.body.ok, last_poll: st.body.last_poll },
    note: 'A sign is a public record, not a prediction.',
  };
  const signedAt = new Date().toISOString();
  const bodySha = pq.shaText(JSON.stringify(data));
  const sig = pq.signMl(env, x402.briefText(sym, bodySha, signedAt));
  if (!sig) return { status: 503, body: { error: 'signing_unavailable' } };
  return { status: 200, body: { brief: data, signature: { alg: pq.ALG.ml, text: x402.briefText(sym, bodySha, signedAt), body_sha256: bodySha, signed_at: signedAt, sig, key: 'https://auspexagent.com/v1/pq' } } };
}

async function exportSigns(url, env) {
  const sinceId = Math.max(Number(url.searchParams.get('since_id')) || 0, 0);
  const where = ['s.baseline = 0', 's.id > ?'];
  const args = [sinceId];
  const kinds = (url.searchParams.get('kind') ?? '').split(',').map((k) => k.trim()).filter((k) => /^[a-z_]{2,20}$/.test(k)).slice(0, 10);
  if (kinds.length) { where.push(`s.kind IN (${kinds.map(() => '?').join(', ')})`); args.push(...kinds); }
  const sym = url.searchParams.get('symbol')?.toUpperCase();
  if (sym) { if (!/^[A-Z0-9.]{1,24}$/.test(sym)) return { status: 400, body: { error: 'bad_symbol' } }; where.push("(t.symbol = ? OR (s.ticker = ? AND s.kind = 'oracle') OR s.token_key = ?)"); args.push(sym, sym, `hoodeth:${sym.toLowerCase()}`); }
  const rows = (await env.DB.prepare(`${SIGN_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.id ASC LIMIT 1000`).bind(...args).all()).results;
  return { status: 200, body: { since_id: sinceId, count: rows.length, next_since_id: rows.length === 1000 ? rows.at(-1).id : null, signs: rows } };
}

// Scheduled poll: each source in turn (one failing source never stops the rest), then alerts, seals and anchors.
async function poll(env) {
  const db = env.DB;
  const report = {
    registry: await src.run(env, 'registry', src.registry),
    ofc: await src.run(env, 'ofc', src.ofc),
    proposals: await src.run(env, 'proposals', src.proposals),
    feeds: await src.run(env, 'feeds', src.feeds),
    listings: await src.run(env, 'listings', src.listings),
    contracts: await src.run(env, 'contracts', src.contracts),
    trading_contract: await src.run(env, 'trading_contract', src.tradingContract),
    hoodlock: await src.run(env, 'hoodlock', (e) => hoodlock.run(e)),
    enclaus: await src.run(env, 'enclaus', (e) => enclaus.run(e)),
    eyebrow: await src.run(env, 'eyebrow', (e) => eyebrow.run(e)),
  };
  await db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('last_poll', ?)").bind(new Date().toISOString()).run();
  report.watch = await watch.deliver(env, signsAfter(db)).catch((e) => ({ error: String(e.message) }));
  report.alerts = await alerts.deliver(env, signsAfter(db)).catch((e) => ({ error: String(e.message) }));
  await seals.recheck(env).catch(() => {});
  await anchor.run(env).catch(() => {});
  await signsOnchain.run(env, anchor.leavesOf).catch((e) => console.error('signs on chain:', e.shortMessage || e.message));
  return report;
}

// /finder/{id}: the static page with this finder's name in the title and link preview. The calls load from
// /v1/records/{id}. An unknown id gets the same page with a 404, and the page says so.
async function finderPage(env, url, id) {
  const r = await env.ASSETS.fetch(new Request(new URL('/finder', url)));
  const h = await seals.recordOf(env.DB, id).catch(() => undefined);
  let html = await r.text();
  if (h) {
    const who = `${h.address.slice(0, 6)}…${h.address.slice(-4)}`;
    html = html.replaceAll('Finder record · Auspex', `Finder ${who} · Auspex`)
      .replaceAll('https://auspexagent.com/finder"', `https://auspexagent.com/finder/${id}"`)
      .replaceAll('Every revealed call of one finder', `Every revealed call of ${who}: ${h.true_n} true, ${h.false_n} false, ${h.open_n} in review. Each`);
  }
  return new Response(html, { status: h === null ? 404 : 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' } });
}

const HOME = 'auspexagent.com';
const REDIRECT = true;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    // One home: www and any older address move to auspexagent.com (308 keeps POST bodies for API clients).
    // Local dev and workers.dev previews are left alone.
    const dev = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname.endsWith('.workers.dev');
    if (REDIRECT && url.hostname !== HOME && !dev) {
      return Response.redirect(`https://${HOME}${url.pathname}${url.search}`, req.method === 'GET' || req.method === 'HEAD' ? 301 : 308);
    }
    if (req.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, PUT, DELETE', 'access-control-allow-headers': 'content-type, authorization, x-api-key, x-auspex-secret, x-e2ee-version, x-client-pub-key, x-model-pub-key, x-e2ee-nonce, x-e2ee-timestamp, x-e2ee-encap, mcp-protocol-version, mcp-session-id, payment-signature, x-payment', 'access-control-expose-headers': 'payment-required, payment-response' } });
    if (url.pathname.startsWith('/v1/auth/') || url.pathname === '/v1/me' || url.pathname.startsWith('/v1/me/')) {
      try { const r = await account.route(req, env, url, json, signsRecent(env.DB)); if (r) return r; } catch { return json({ error: 'server_error' }, 500, 0); }
    }
    if (url.pathname === '/v1/telegram' || url.pathname === '/v1/alerts/confirm' || url.pathname === '/v1/alerts/stop') {
      try { return await alerts.open(req, env, url, signsRecent(env.DB)); } catch { return new Response('Something went wrong. Try again in a minute.', { status: 500 }); }
    }
    // Account (session cookie or API key) for everything below. A bad key is an error, not anonymous.
    const gated = url.pathname === '/mcp' || url.pathname === '/feed.xml' || url.pathname.startsWith('/v1');
    const w = gated ? await account.who(req, env, url).catch(() => null) : null;
    if (w?.invalid) return json({ error: 'invalid_api_key' }, 401, 0);
    // Visitors without a key: a per-IP limit on reads (Workers rate limiting, no storage).
    if (gated && !w && env.VISITOR_RL) {
      const ip = req.headers.get('cf-connecting-ip') || 'unknown';
      const { success } = await env.VISITOR_RL.limit({ key: ip }).catch(() => ({ success: true }));
      if (!success) return json({ error: 'rate_limited', hint: `${account.LIMITS.anon.per_minute} requests a minute without a key. ${SIGN_IN}` }, 429, 0);
    }
    if (w && !(await account.meter(env, w))) return json({ error: 'daily_limit', hint: `${account.LIMITS[w.tier].api_per_day} requests a day for this tier` }, 429, 0);
    if (url.pathname === '/mcp') {
      return mcp.serve(req, async (path) => {
        const r = typeof path === 'object'
          ? await seals.callMerge(new Request(new URL(path.post, url), { method: 'POST', headers: { 'cf-connecting-ip': req.headers.get('cf-connecting-ip') || 'local' }, body: JSON.stringify(path.body) }), env, json, w).catch(() => json({ error: 'server_error' }, 500, 0))
          : await api(new URL(path, url), env, w).catch(() => json({ error: 'server_error' }, 500, 0));
        return { status: r.status, body: await r.json() };
      });
    }
    if (url.pathname === '/x402' || url.pathname.startsWith('/x402/')) {
      if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, 0);
      if (url.pathname === '/x402') return json(x402.index(env), 200, 300);
      const bm = /^\/x402\/brief\/([A-Za-z0-9.]{1,24})$/.exec(url.pathname);
      if (bm) return x402.paid(req, env, url, 'brief', () => brief(url, env, bm[1].toUpperCase()));
      if (url.pathname === '/x402/export') return x402.paid(req, env, url, 'export', () => exportSigns(url, env));
      return json({ error: 'not_found' }, 404, 0);
    }
    if (url.pathname === '/v1/stream') {
      if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, 0);
      if (!w) return json({ error: 'account_required', hint: `The stream needs a free account (session or API key). ${SIGN_IN}` }, 401, 0);
      let o;
      try { o = stream.options(url, req); } catch (e) { return json({ error: e.message }, 400, 0); }
      const db = env.DB;
      return stream.open(o,
        async (where, args, limit) => (await db.prepare(`${SIGN_SELECT} WHERE ${where} ORDER BY s.id ASC LIMIT ?`).bind(...args, limit).all()).results,
        async () => (await db.prepare('SELECT COALESCE(MAX(id), 0) m FROM signs').first()).m);
    }
    if (url.pathname === '/feed.xml') { try { return await feed(url, env, w); } catch { return new Response('feed unavailable', { status: 500 }); } }
    const wm = /^\/v1\/watch(?:\/([0-9a-f]{16}))?$/.exec(url.pathname);
    if (wm) {
      try {
        if (!wm[1] && req.method === 'POST') return await watch.create(req, env, json, w, account.limitsFor(w));
        if (wm[1] && req.method === 'GET') return await watch.get(req, env, wm[1], json);
        if (wm[1] && req.method === 'DELETE') return await watch.remove(req, env, wm[1], json);
        return json({ error: 'method_not_allowed' }, 405, 0);
      } catch { return json({ error: 'server_error' }, 500, 0); }
    }
    if (url.pathname === '/v1/ask') {
      try {
        if (req.method === 'POST') return await askAi.ask(req, env, json, w, account.limitsFor(w));
        if (req.method === 'GET') return json({ ...askAi.info(env), served: await askAi.stats(env.DB) }, 200, 60);
        return json({ error: 'method_not_allowed' }, 405, 0);
      } catch { return json({ error: 'server_error' }, 500, 0); }
    }
    if (url.pathname.startsWith('/v1') || url.pathname === '/.well-known/auspex-pq.json' || url.pathname === '/.well-known/auspex.json') {
      if (req.method === 'POST' && url.pathname === '/v1/seal') { try { return await seals.seal(req, env, json, w); } catch { return json({ error: 'server_error' }, 500, 0); } }
      if (req.method !== 'POST' && (url.pathname === '/v1/seal' || url.pathname === '/v1/reveal')) return json({ error: 'method_not_allowed', hint: 'POST only. How sealing works: https://auspexagent.com/docs#seals' }, 405, 0);
      if (req.method === 'POST' && url.pathname === '/v1/contracts') { try { return await contracts.request(req, env, json, w, account.limitsFor(w)); } catch { return json({ error: 'server_error' }, 500, 0); } }
      if (req.method === 'POST' && url.pathname === '/v1/calls') { try { return await seals.callMerge(req, env, json, w); } catch { return json({ error: 'server_error' }, 500, 0); } }
      if (req.method === 'POST' && url.pathname === '/v1/reveal') { try { return await seals.reveal(req, env, json); } catch { return json({ error: 'server_error' }, 500, 0); } }
      if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
      try {
        const r = await api(url, env, w);
        // What a caller sees depends on who they are: never let a shared cache mix the two.
        if (w) r.headers.set('cache-control', 'private, max-age=30');
        r.headers.set('vary', 'cookie, authorization, x-api-key');
        return r;
      } catch (e) { return json({ error: 'server_error' }, 500, 0); }
    }
    const pg = /^\/finder\/([0-9a-f]{16})\/?$/.exec(url.pathname);
    if (pg) return finderPage(env, url, pg[1]);
    return env.ASSETS.fetch(req);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(poll(env));
  },
};
