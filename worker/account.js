// Accounts. Sign in with a wallet signature (EIP-4361, "Sign-In with Ethereum"): no password, no gas, no email.
// The browser asks for a nonce, the wallet signs a message that names this site, the nonce and chain 4663,
// and the Worker checks the signature. A session is a random cookie; only its sha256 is stored. API keys work
// the same way: shown once, stored as a hash.
//
// Tiers: visitors read summaries and the last 30 days without a key; a free account gets full history, a watchlist,
// API keys and a small private-ask quota. Holder tiers read the $AUSPEX balance of the signed-in wallet. They stay
// off until AUSPEX_TOKEN (the token contract) is set; the thresholds come from TIER_HOLDER_MIN and TIER_PRO_MIN
// (whole tokens). Partner tiers work the same way for a partner project's token: PARTNERS in the environment
// lists each one ({ id, name, symbol, token, decimals, min }), and a wallet that holds at least `min` whole tokens
// of one of them, and no AUSPEX tier, gets the partner limits.
import { createPublicClient, defineChain, getAddress, http, recoverMessageAddress } from 'viem';
import { createSiweMessage, parseSiweMessage } from 'viem/siwe';
import { fetchRetry } from './net.js';
import * as alerts from './alerts.js';
import { claim } from './seals.js';
import { KINDS, used } from './watch.js';

export const CHAIN_ID = 4663;
const COOKIE = 'auspex_s';
const SESSION_DAYS = 30;
const NONCE_MINUTES = 10;
const MAX_KEYS = 3;

export const LIMITS = {
  anon: { label: 'Visitor', signs_delay_minutes: 0, signs_max: 25, history_days: 30, per_minute: 60, ask_per_day: 0, api_per_day: 0, watches: 0, contract_requests: 0 },
  free: { label: 'Free account', signs_delay_minutes: 0, signs_max: 200, ask_per_day: 5, api_per_day: 2000, watches: 3, contract_requests: 1 },
  partner: { label: 'Partner', signs_delay_minutes: 0, signs_max: 200, ask_per_day: 10, api_per_day: 5000, watches: 5, contract_requests: 2 },
  holder: { label: 'Holder', signs_delay_minutes: 0, signs_max: 200, ask_per_day: 25, api_per_day: 20000, watches: 10, contract_requests: 5 },
  pro: { label: 'Large holder', signs_delay_minutes: 0, signs_max: 200, ask_per_day: 100, api_per_day: 100000, watches: 25, contract_requests: 10 },
};

const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
export const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const now = () => new Date().toISOString();
const isDev = (host) => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);

const chain = defineChain({ id: CHAIN_ID, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: ['https://robinhood.drpc.org'] } } });

function cookieOf(req) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})`).exec(req.headers.get('cookie') ?? '');
  return m ? m[1] : null;
}
function setCookie(url, value, maxAge) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isDev(url.host) ? '' : '; Secure'}`;
}
// A readable flag with no secret in it, so pages only ask /v1/me when someone may be signed in.
function hintCookie(url, on, maxAge) {
  return `auspex_in=${on ? 1 : ''}; Path=/; SameSite=Lax; Max-Age=${maxAge}${isDev(url.host) ? '' : '; Secure'}`;
}

/** Holder tiers are off until the token contract is set. */
export const holderTiersOn = (env) => /^0x[0-9a-fA-F]{40}$/.test(env.AUSPEX_TOKEN ?? '');

export async function readBalance(env, address, token = env.AUSPEX_TOKEN) {
  const data = '0x70a08231' + address.slice(2).toLowerCase().padStart(64, '0');
  const r = await fetchRetry(env.RPC_URL || 'https://robinhood.drpc.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: token, data }, 'latest'] }) });
  const j = await r.json();
  if (!j.result) throw new Error('balance_unreadable');
  return BigInt(j.result).toString();
}

/** free, holder or pro. The balance is cached for 10 minutes. */
export async function tierOf(env, acct) {
  if (!holderTiersOn(env)) return 'free';
  let bal = acct.balance;
  if (!acct.balance_at || Date.now() - Date.parse(acct.balance_at) > 600e3) {
    try {
      bal = await readBalance(env, acct.address);
      await env.DB.prepare('UPDATE accounts SET balance = ?, balance_at = ? WHERE id = ?').bind(bal, now(), acct.id).run();
      acct.balance = bal;
    } catch { /* keep the cached value */ }
  }
  const whole = BigInt(bal ?? '0') / 10n ** BigInt(Number(env.AUSPEX_DECIMALS ?? 18));
  const pro = BigInt(env.TIER_PRO_MIN ?? '0'), holder = BigInt(env.TIER_HOLDER_MIN ?? '0');
  if (pro > 0n && whole >= pro) return 'pro';
  if (holder > 0n && whole >= holder) return 'holder';
  return (await partnerOf(env, acct)) ? 'partner' : 'free';
}

/** The partner projects from PARTNERS, with bad entries left out. */
export function partners(env) {
  let list = [];
  try { list = typeof env.PARTNERS === 'string' ? JSON.parse(env.PARTNERS) : (env.PARTNERS ?? []); } catch { return []; }
  return (Array.isArray(list) ? list : []).filter((p) => p && /^[a-z0-9-]{1,24}$/.test(p.id) && /^0x[0-9a-fA-F]{40}$/.test(p.token) && /^[1-9][0-9]*$/.test(String(p.min)));
}

/** The partner this wallet qualifies through, or null. Cached on the account for 10 minutes, like the AUSPEX balance. */
export async function partnerOf(env, acct, read = readBalance) {
  const list = partners(env);
  if (!list.length) return null;
  const fresh = acct.partner_at && Date.now() - Date.parse(acct.partner_at) <= 600e3;
  let id = acct.partner ?? '';
  if (!fresh) {
    id = '';
    try {
      for (const p of list) {
        const whole = BigInt(await read(env, acct.address, p.token)) / 10n ** BigInt(Number(p.decimals ?? 18));
        if (whole >= BigInt(p.min)) { id = p.id; break; }
      }
      await env.DB?.prepare('UPDATE accounts SET partner = ?, partner_at = ? WHERE id = ?').bind(id, now(), acct.id).run();
      acct.partner = id;
      acct.partner_at = now();
    } catch { id = acct.partner ?? ''; }
  }
  return list.find((p) => p.id === id) ?? null;
}

/**
 * Who is calling: a session cookie (same-origin only for writes) or an API key
 * (Authorization: Bearer ak_..., X-API-Key, or ?key= for feed readers). Returns null for anonymous.
 */
// Keys go in a header. ?key= is accepted on GET for clients that can only fetch a URL (feed readers, agents
// whose fetch tool sends no headers); it ends up in their logs, so give such a client its own key.
export async function who(req, env, url) {
  const db = env.DB;
  const auth = req.headers.get('authorization') ?? '';
  const key = (/^Bearer\s+(ak_[0-9a-f]{40})$/.exec(auth)?.[1]) ?? req.headers.get('x-api-key') ?? (req.method === 'GET' && (url.pathname === '/feed.xml' || url.pathname.startsWith('/v1/')) ? url.searchParams.get('key') : null);
  if (key && /^ak_[0-9a-f]{40}$/.test(key)) {
    const row = await db.prepare('SELECT k.id key_id, a.* FROM api_keys k JOIN accounts a ON a.id = k.account_id WHERE k.hash = ? AND k.revoked = 0').bind(await sha(key)).first();
    if (!row) return { invalid: true };
    const { key_id, ...acct } = row;
    return { account: acct, via: 'key', key_id, tier: await tierOf(env, acct) };
  }
  const c = cookieOf(req);
  if (!c) return null;
  // Writes with the cookie must come from this site.
  const origin = req.headers.get('origin');
  if (req.method !== 'GET' && req.method !== 'HEAD' && origin && new URL(origin).host !== url.host) return null;
  const row = await db.prepare('SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.hash = ? AND s.expires_at > ?').bind(await sha(c), now()).first();
  if (!row) return null;
  return { account: row, via: 'session', tier: await tierOf(env, row) };
}

/** Counts one API-key request against the daily limit. Returns false when over. */
export async function meter(env, w) {
  if (w?.via !== 'key') return true;
  const day = now().slice(0, 10);
  const r = await env.DB.prepare('INSERT INTO api_usage (key_id, day, n) VALUES (?, ?, 1) ON CONFLICT (key_id, day) DO UPDATE SET n = n + 1 RETURNING n').bind(w.key_id, day).first();
  env.DB.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').bind(now(), w.key_id).run().catch(() => {});
  return (r?.n ?? 0) <= LIMITS[w.tier].api_per_day;
}

export const limitsFor = (w) => LIMITS[w?.tier ?? 'anon'];

const priv = (json) => (data, status = 200) => {
  const r = json(data, status, 0);
  r.headers.set('cache-control', 'private, no-store');
  return r;
};

const STATEMENT = 'Sign in to Auspex. This signature costs nothing and moves no funds.';

// With ?address=, the reply carries the exact message to sign, so the page needs no Ethereum library.
async function nonce(env, url, json) {
  const n = rand(12);
  await env.DB.prepare('INSERT INTO auth_nonces (nonce, created_at) VALUES (?, ?)').bind(n, now()).run();
  // Old nonces go when new ones are made, so the table stays small.
  await env.DB.prepare('DELETE FROM auth_nonces WHERE created_at < ?').bind(new Date(Date.now() - 86400e3).toISOString()).run().catch(() => {});
  const a = url.searchParams.get('address');
  const message = /^0x[0-9a-fA-F]{40}$/.test(a ?? '')
    ? createSiweMessage({ address: getAddress(a), chainId: CHAIN_ID, domain: url.host, nonce: n, uri: url.origin, version: '1', issuedAt: new Date(), statement: STATEMENT })
    : null;
  return json({ nonce: n, chain_id: CHAIN_ID, statement: STATEMENT, message });
}

/** Checks the EIP-4361 message and its signature. Returns the lowercase address or throws with a reason. */
export async function checkSignIn(env, url, message, signature, { recover = recoverMessageAddress, client } = {}) {
  if (typeof message !== 'string' || message.length > 2000 || !/^0x[0-9a-fA-F]+$/.test(signature ?? '')) throw new Error('bad_request');
  const m = parseSiweMessage(message);
  if (!m.address || !m.nonce || !m.domain) throw new Error('bad_message');
  if (m.domain !== url.host) throw new Error('wrong_domain');
  if (m.uri && new URL(m.uri).host !== url.host) throw new Error('wrong_uri');
  if (m.chainId !== CHAIN_ID) throw new Error('wrong_chain');
  const issued = m.issuedAt ? m.issuedAt.getTime() : 0;
  if (!issued || Math.abs(Date.now() - issued) > NONCE_MINUTES * 60e3) throw new Error('message_expired');
  if (m.expirationTime && m.expirationTime.getTime() < Date.now()) throw new Error('message_expired');
  const n = await env.DB.prepare('UPDATE auth_nonces SET used = 1 WHERE nonce = ? AND used = 0 AND created_at > ? RETURNING nonce')
    .bind(m.nonce, new Date(Date.now() - NONCE_MINUTES * 60e3).toISOString()).first();
  if (!n) throw new Error('nonce_used_or_expired');
  const addr = m.address.toLowerCase();
  let ok = false;
  try { ok = (await recover({ message, signature })).toLowerCase() === addr; } catch {}
  if (!ok) {
    // Smart-contract wallets sign with EIP-1271; ask the chain.
    const c = client ?? createPublicClient({ chain, transport: http(env.RPC_URL || 'https://robinhood.drpc.org') });
    try { ok = await c.verifyMessage({ address: m.address, message, signature }); } catch {}
  }
  if (!ok) throw new Error('bad_signature');
  return addr;
}

async function verify(req, env, url, json) {
  const body = await req.json().catch(() => ({}));
  let addr;
  try { addr = await checkSignIn(env, url, body.message, body.signature); }
  catch (e) { return json({ error: e.message }, 401); }
  const db = env.DB;
  const t = now();
  await db.prepare('INSERT INTO accounts (address, created_at, last_seen_at, record_id) VALUES (?, ?, ?, ?) ON CONFLICT (address) DO UPDATE SET last_seen_at = excluded.last_seen_at, record_id = COALESCE(record_id, excluded.record_id)').bind(addr, t, t, rand(8)).run();
  const acct = await db.prepare('SELECT * FROM accounts WHERE address = ?').bind(addr).first();
  const token = rand(32);
  await db.prepare('INSERT INTO sessions (hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha(token), acct.id, t, new Date(Date.now() + SESSION_DAYS * 86400e3).toISOString()).run();
  const r = json({ address: addr, tier: await tierOf(env, acct) });
  r.headers.append('set-cookie', setCookie(url, token, SESSION_DAYS * 86400));
  r.headers.append('set-cookie', hintCookie(url, true, SESSION_DAYS * 86400));
  return r;
}

async function logout(req, env, url, json) {
  const c = cookieOf(req);
  if (c) await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(await sha(c)).run();
  const r = json({ signed_out: true });
  r.headers.append('set-cookie', setCookie(url, '', 0));
  r.headers.append('set-cookie', hintCookie(url, false, 0));
  return r;
}

const dayAgo = () => new Date(Date.now() - 86400e3).toISOString();

export async function me(env, w, json) {
  const db = env.DB;
  const id = w.account.id;
  const [wl, keys, asks, seals, watches, usage] = await Promise.all([
    db.prepare('SELECT symbols, kinds, updated_at FROM watchlists WHERE account_id = ?').bind(id).first(),
    db.prepare('SELECT id, prefix, name, created_at, last_used_at FROM api_keys WHERE account_id = ? AND revoked = 0 ORDER BY created_at').bind(id).all(),
    db.prepare('SELECT COUNT(*) n FROM asks WHERE account_id = ? AND at > ? AND status < 500').bind(id, dayAgo()).first(),
    db.prepare("SELECT COUNT(*) n, SUM(status = 'true') t, SUM(first) f, SUM(revealed_at IS NOT NULL) r FROM seals WHERE account_id = ?").bind(id).first(),
    used(db, id),
    db.prepare('SELECT COALESCE(SUM(u.n), 0) n FROM api_usage u JOIN api_keys k ON k.id = u.key_id WHERE k.account_id = ? AND u.day = ?').bind(id, now().slice(0, 10)).first(),
  ]);
  const L = LIMITS[w.tier];
  const partner = w.tier === 'partner' ? partners(env).find((p) => p.id === w.account.partner) : null;
  return json({
    address: w.account.address,
    created_at: w.account.created_at,
    tier: w.tier,
    tier_label: w.tier === 'partner' && partner ? `Partner · ${partner.symbol} holder` : L.label,
    partner: w.tier === 'partner' && partner ? { id: partner.id, name: partner.name, symbol: partner.symbol, token: partner.token, min: String(partner.min) } : null,
    holder_tiers: holderTiersOn(env) ? { token: env.AUSPEX_TOKEN, holder_min: env.TIER_HOLDER_MIN ?? null, pro_min: env.TIER_PRO_MIN ?? null } : null,
    limits: L,
    usage: { asks_24h: asks?.n ?? 0, api_today: usage?.n ?? 0, watches },
    seals: { total: seals?.n ?? 0, true: seals?.t ?? 0, first: seals?.f ?? 0 },
    record: seals?.r ? w.account.record_id : null,
    watchlist: wl ? { symbols: JSON.parse(wl.symbols), kinds: JSON.parse(wl.kinds), updated_at: wl.updated_at } : { symbols: [], kinds: [], updated_at: null },
    keys: keys.results,
  });
}

async function saveWatchlist(req, env, w, json) {
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== 'object') return json({ error: 'json_body_required' }, 400);
  const symbols = [...new Set((Array.isArray(b.symbols) ? b.symbols : []).map((s) => String(s).toUpperCase().replace(/^\$/, '').trim()))].filter((s) => /^[A-Z0-9.]{1,24}$/.test(s));
  const kinds = [...new Set(Array.isArray(b.kinds) ? b.kinds.map(String) : [])].filter((k) => KINDS.includes(k));
  if (symbols.length > 100) return json({ error: 'too_many_symbols', hint: '100 at most' }, 400);
  await env.DB.prepare('INSERT INTO watchlists (account_id, symbols, kinds, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (account_id) DO UPDATE SET symbols = excluded.symbols, kinds = excluded.kinds, updated_at = excluded.updated_at')
    .bind(w.account.id, JSON.stringify(symbols), JSON.stringify(kinds), now()).run();
  return json({ symbols, kinds });
}

async function makeKey(req, env, w, json) {
  const b = await req.json().catch(() => ({}));
  const n = await env.DB.prepare('SELECT COUNT(*) n FROM api_keys WHERE account_id = ? AND revoked = 0').bind(w.account.id).first();
  if (n.n >= MAX_KEYS) return json({ error: 'too_many_keys', hint: `${MAX_KEYS} keys at most; revoke one first` }, 400);
  const key = `ak_${rand(20)}`;
  const id = rand(6);
  await env.DB.prepare('INSERT INTO api_keys (id, account_id, hash, prefix, name, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, w.account.id, await sha(key), key.slice(0, 9), String(b.name ?? '').slice(0, 40) || null, now()).run();
  return json({ id, key, note: 'Shown once. Send it as Authorization: Bearer <key> or X-API-Key.' }, 201);
}

async function revokeKey(env, w, id, json) {
  const r = await env.DB.prepare('UPDATE api_keys SET revoked = 1 WHERE id = ? AND account_id = ?').bind(id, w.account.id).run();
  return r.meta.changes ? json({ revoked: id }) : json({ error: 'not_found' }, 404);
}

async function mySeals(env, w, json) {
  const rows = await env.DB.prepare('SELECT commit_hash, sealed_at, revealed_at, status, kind, ref, first, finder, anchor_id FROM seals WHERE account_id = ? ORDER BY sealed_at DESC LIMIT 100').bind(w.account.id).all();
  return json({ seals: rows.results });
}

/** /v1/auth/* and /v1/me/*. Returns null when the path is not one of these. */
export async function route(req, env, url, json, selectRecent) {
  const p = url.pathname;
  const pj = priv(json);
  if (p === '/v1/auth/nonce' && req.method === 'GET') return nonce(env, url, pj);
  if (p === '/v1/auth/verify' && req.method === 'POST') return verify(req, env, url, pj);
  if (p === '/v1/auth/logout' && req.method === 'POST') return logout(req, env, url, pj);
  if (p !== '/v1/me' && !p.startsWith('/v1/me/')) return null;
  const w = await who(req, env, url);
  if (!w || w.invalid || w.via !== 'session') return pj({ error: 'sign_in_required', hint: 'Sign in with your wallet at https://auspexagent.com/account' }, 401);
  if (p === '/v1/me' && req.method === 'GET') return me(env, w, pj);
  if (p === '/v1/me/watchlist' && req.method === 'PUT') return saveWatchlist(req, env, w, pj);
  if (p === '/v1/me/keys' && req.method === 'POST') return makeKey(req, env, w, pj);
  const km = /^\/v1\/me\/keys\/([0-9a-f]{12})$/.exec(p);
  if (km && req.method === 'DELETE') return revokeKey(env, w, km[1], pj);
  if (p === '/v1/me/seals' && req.method === 'GET') return mySeals(env, w, pj);
  if (p === '/v1/me/cup/claim' && req.method === 'POST') return claim(env, w, pj);
  const al = await alerts.manage(req, env, url, w, LIMITS[w.tier], pj, selectRecent);
  if (al) return al;
  return pj({ error: 'not_found' }, 404);
}
