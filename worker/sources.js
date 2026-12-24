// The scheduled reads of public sources. Each one records its own health in meta ('src:<name>'), so
// /v1/status can say when a source was last read and what the last error was.
import { encodeFunctionData, decodeFunctionResult, decodeAbiParameters, hexToString } from 'viem';
import { parseRegistry, parseOfc, parsePatch, parseFeeds, parseAvailability, sameAsset, classify } from './parse.js';
import { fetchRetry } from './net.js';

export const REPO = 'BitGo/BitGoJS';
const DIR = 'modules/statics/src/coins';
export const FILES = { registry: `${DIR}/hoodethTokens.ts`, ofc: `${DIR}/ofcHoodethTokens.ts` };
const FEEDS = 'https://reference-data-directory.vercel.app/feeds-robinhood-mainnet.json';
export const RPC = 'https://robinhood.drpc.org';
const EXPLORER = 'https://robinhoodchain.blockscout.com';
// A high-volume trading contract on Robinhood Chain (27M+ token transfers on Blockscout) that held CASHCAT before
// its app listing. It has no public owner label, so Auspex names it only by address and reports what the chain
// shows: the first time it holds a registry token.
export const MM = '0x51c72848c68a965f66fa7a88855f9f7784502a7f';
const MULTICALL = '0xcA11bde05977b3631167028862bE2a173976CA11';
const SLOT = {
  impl: '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc', // EIP-1967 implementation
  beacon: '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50', // EIP-1967 beacon
};
const SLOT_BATCH = 20; // tokens whose proxy slots are re-read per poll (all of them every ~4 hours)

const gh = (env) => ({
  'User-Agent': 'auspex-indexer',
  Accept: 'application/vnd.github+json',
  ...(env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {}),
});

async function ghJson(env, path) {
  const r = await fetchRetry(`https://api.github.com${path}`, { headers: gh(env) });
  if (!r.ok) throw new Error(`github ${path.split('?')[0]}${r.headers.get('x-ratelimit-remaining') === '0' ? ' (rate limit, no GITHUB_TOKEN)' : ''} ${r.status}`);
  return r.json();
}

const getMeta = async (db, k) => (await db.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first())?.v ?? null;
const setMeta = (db, k, v) => db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').bind(k, v);

// Runs one source and stores {ok_at, err_at, err, last} under src:<name>; a failing source never stops the others.
export async function run(env, name, fn) {
  const db = env.DB;
  const prev = JSON.parse((await getMeta(db, `src:${name}`)) ?? '{}');
  const now = new Date().toISOString();
  try {
    const last = await fn(env);
    await setMeta(db, `src:${name}`, JSON.stringify({ ...prev, ok_at: now, last })).run();
    return last;
  } catch (e) {
    await setMeta(db, `src:${name}`, JSON.stringify({ ...prev, err_at: now, err: String(e.message).slice(0, 200) })).run();
    return { error: String(e.message) };
  }
}

async function latestCommit(env, path) {
  const [c] = await ghJson(env, `/repos/${REPO}/commits?path=${path}&per_page=1`);
  return c ? { sha: c.sha, date: c.commit.committer.date, msg: c.commit.message.split('\n')[0] } : null;
}

async function raw(sha, path) {
  const r = await fetchRetry(`https://raw.githubusercontent.com/${REPO}/${sha}/${path}`);
  if (!r.ok) throw new Error(`raw ${path.split('/').pop()} ${r.status}`);
  return r.text();
}

// The newest commit touching a file. When the GitHub API refuses (rate limit without a token), the raw file on
// master is read instead: raw.githubusercontent.com has no API limit, but then the commit is not known, so a new
// entry is dated by the read and linked to the file's history.
async function head(env, path) {
  try {
    const c = await latestCommit(env, path);
    if (c) return { ...c, url: `https://github.com/${REPO}/commit/${c.sha}`, ref: c.sha.slice(0, 7), via: 'api' };
  } catch (e) {
    if (!/ 40[34]$/.test(e.message)) throw e;
  }
  return { sha: 'master', date: new Date().toISOString(), msg: `Seen in BitGo ${path.split('/').pop()}`, url: `https://github.com/${REPO}/commits/master/${path}`, ref: null, via: 'raw' };
}

// S1: BitGo custody registry (hoodethTokens.ts).
export async function registry(env) {
  const db = env.DB;
  const commit = await head(env, FILES.registry);
  if (commit.via === 'api' && commit.sha === (await getMeta(db, 'registry_sha'))) return { new: 0, sha: commit.ref, via: 'api' };
  const live = parseRegistry(await raw(commit.sha, FILES.registry));
  if (live.size < 100) throw new Error(`registry parse gave ${live.size} entries`);
  const have = new Set((await db.prepare('SELECT key FROM tokens').all()).results.map((r) => r.key));
  const fresh = [...live].filter(([key]) => !have.has(key));
  // Without the API the file is re-read every poll; tokens are only rewritten when something is new.
  if (commit.via === 'raw' && !fresh.length) return { new: 0, via: 'raw' };
  const stmts = [];
  for (const [key, t] of commit.via === 'api' ? live : fresh) {
    stmts.push(db.prepare('INSERT OR REPLACE INTO tokens (key, symbol, name, kind, address, decimals) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(key, t.symbol, t.name, classify(t), t.address, t.decimals));
  }
  for (const [key] of fresh) {
    stmts.push(db.prepare("INSERT OR IGNORE INTO signs (kind, token_key, at, source_url, ref, note) VALUES ('registry', ?, ?, ?, ?, ?)")
      .bind(key, commit.date, commit.url, commit.ref, commit.msg));
  }
  if (commit.via === 'api') stmts.push(setMeta(db, 'registry_sha', commit.sha));
  if (stmts.length) await db.batch(stmts);
  return { new: fresh.length, sha: commit.ref, via: commit.via };
}

// BitGo's OFC list (ofcHoodethTokens.ts): the off-chain counterpart of each registry token.
export async function ofc(env) {
  const db = env.DB;
  const commit = await head(env, FILES.ofc);
  if (commit.via === 'api' && commit.sha === (await getMeta(db, 'ofc_sha'))) return { new: 0, sha: commit.ref, via: 'api' };
  const live = parseOfc(await raw(commit.sha, FILES.ofc));
  if (live.size < 100) throw new Error(`ofc parse gave ${live.size} entries`);
  const have = new Set((await db.prepare("SELECT token_key FROM signs WHERE kind = 'ofc'").all()).results.map((r) => r.token_key));
  const stmts = [];
  for (const key of live) {
    if (have.has(key)) continue;
    stmts.push(db.prepare("INSERT OR IGNORE INTO signs (kind, token_key, at, source_url, ref, note) VALUES ('ofc', ?, ?, ?, ?, ?)")
      .bind(key, commit.date, commit.url, commit.ref, commit.msg));
  }
  const n = stmts.length;
  if (commit.via === 'api') stmts.push(setMeta(db, 'ofc_sha', commit.sha));
  if (stmts.length) await db.batch(stmts);
  return { new: n, sha: commit.ref, via: commit.via };
}

// Pull requests to BitGo that would add registry entries. Open ones are found by title and by search, and their
// files are read only when the head commit changed. Tracked ones that left the open list get their final state.
const LIKELY = /token|onboard|statics|hood|ofc|asset/i;
const MAX_FILE_READS = 6;

export async function proposals(env) {
  const db = env.DB;
  const open = await ghJson(env, `/repos/${REPO}/pulls?state=open&sort=updated&direction=desc&per_page=50`);
  const found = await ghJson(env, `/search/issues?q=${encodeURIComponent(`repo:${REPO} is:pr is:open hoodeth`)}&per_page=30`).catch(() => ({ items: [] }));
  const byNum = new Map(open.map((p) => [p.number, p]));
  const want = new Set([...open.filter((p) => LIKELY.test(p.title)).map((p) => p.number), ...found.items.map((i) => i.number)]);
  const known = new Map((await db.prepare('SELECT pr, head_sha, state FROM proposals').all()).results.map((r) => [r.pr, r]));
  const stmts = [];
  let reads = 0, added = 0;
  for (const num of want) {
    const p = byNum.get(num) ?? (await ghJson(env, `/repos/${REPO}/pulls/${num}`));
    if (p.state !== 'open') continue;
    const k = known.get(num);
    if (k && k.head_sha === p.head.sha) continue;
    if (reads++ >= MAX_FILE_READS) break;
    const files = await ghJson(env, `/repos/${REPO}/pulls/${num}/files?per_page=100`);
    const f = files.find((x) => x.filename === FILES.registry);
    const keys = f ? [...parsePatch(f.patch).keys()] : [];
    stmts.push(db.prepare(`INSERT INTO proposals (pr, title, url, state, created_at, head_sha, keys, checked_at) VALUES (?, ?, ?, 'open', ?, ?, ?, ?)
      ON CONFLICT(pr) DO UPDATE SET title = excluded.title, head_sha = excluded.head_sha, keys = excluded.keys, checked_at = excluded.checked_at`)
      .bind(num, p.title, p.html_url, p.created_at, p.head.sha, JSON.stringify(keys), new Date().toISOString()));
    for (const key of keys) {
      added++;
      stmts.push(db.prepare("INSERT OR IGNORE INTO signs (kind, token_key, at, source_url, ref, note, uniq) VALUES ('proposed', ?, ?, ?, ?, ?, ?)")
        .bind(key, p.created_at, p.html_url, `#${num}`, p.title, String(num)));
    }
  }
  // Final state for tracked PRs that are no longer open.
  for (const [num, k] of known) {
    if (k.state !== 'open' || byNum.has(num)) continue;
    const p = await ghJson(env, `/repos/${REPO}/pulls/${num}`);
    if (p.state === 'open') continue;
    stmts.push(db.prepare('UPDATE proposals SET state = ?, merged_at = ?, closed_at = ?, checked_at = ? WHERE pr = ?')
      .bind(p.merged_at ? 'merged' : 'closed', p.merged_at, p.closed_at, new Date().toISOString(), num));
  }
  if (stmts.length) await db.batch(stmts);
  return { open: open.length, candidates: want.size, read: Math.min(reads, MAX_FILE_READS), new_entries: added };
}

// S4: Chainlink feeds on Robinhood Chain.
export async function feeds(env) {
  const db = env.DB;
  const r = await fetchRetry(FEEDS);
  if (!r.ok) throw new Error(`feed list ${r.status}`);
  const list = parseFeeds(await r.json());
  if (!list.length) throw new Error('feed list empty');
  const have = new Set((await db.prepare('SELECT name FROM feeds').all()).results.map((x) => x.name));
  const now = new Date().toISOString();
  const stmts = [];
  for (const f of list) {
    if (have.has(f.name)) continue;
    stmts.push(db.prepare('INSERT INTO feeds (name, ticker, asset_class, proxy, first_seen, baseline) VALUES (?, ?, ?, ?, ?, 0)')
      .bind(f.name, f.ticker, f.assetClass, f.proxy, now));
    stmts.push(db.prepare("INSERT OR IGNORE INTO signs (kind, ticker, at, source_url, ref, note) VALUES ('oracle', ?, ?, ?, ?, ?)")
      .bind(f.ticker, now, `https://data.chain.link/feeds/robinhood/mainnet/${f.proxy}`, f.proxy.slice(0, 10), `Chainlink feed added: ${f.name}`));
  }
  if (stmts.length) await db.batch(stmts);
  return { feeds: list.length, new: stmts.length / 2 };
}

// S3: app listings, from the help page where Robinhood lists the crypto its app can trade. Auspex keeps when it first
// saw each ticker there. Tickers on the page at the first read have no known date (null) and never make a sign.
export const AVAILABILITY = 'https://robinhood.com/us/en/support/articles/coin-availability/';

export async function listings(env) {
  const db = env.DB;
  const r = await fetchRetry(AVAILABILITY, { headers: { 'User-Agent': 'auspex-indexer (+https://auspexagent.com)', Accept: 'text/html' } });
  if (!r.ok) throw new Error(`crypto availability page ${r.status}`);
  const rows = parseAvailability(await r.text());
  if (rows.length < 40) throw new Error(`crypto availability parse gave ${rows.length} entries`);
  const now = new Date().toISOString();
  const prev = JSON.parse((await getMeta(db, 'app_seen')) ?? 'null');
  const seen = { ...prev };
  for (const { symbol } of rows) if (!(symbol in seen)) seen[symbol] = prev ? now : null;

  const tokens = (await db.prepare("SELECT t.key, t.symbol, t.name, t.kind, EXISTS (SELECT 1 FROM signs s WHERE s.kind = 'listing' AND s.token_key = t.key) AS listed FROM tokens t WHERE t.kind != 'stock'").all()).results;
  const stmts = [];
  let matched = 0, added = 0;
  for (const t of tokens) {
    const row = rows.find((x) => sameAsset(x, t));
    if (!row) continue;
    matched++;
    if (t.listed || !seen[row.symbol]) continue;
    added++;
    stmts.push(db.prepare("INSERT OR IGNORE INTO signs (kind, token_key, at, source_url, ref, note) VALUES ('listing', ?, ?, ?, 'Robinhood', ?)")
      .bind(t.key, seen[row.symbol], AVAILABILITY, `Robinhood's crypto availability page lists ${row.name} (${row.symbol}) as tradable in the app`));
  }
  if (!prev || Object.keys(seen).length !== Object.keys(prev).length) stmts.push(setMeta(db, 'app_seen', JSON.stringify(seen)));
  if (stmts.length) await db.batch(stmts);
  return { tradable: rows.length, registry_tokens: matched, new: added };
}

/* ---------- On-chain state: S6 contract changes and S2 trading-contract holdings ---------- */

async function rpc(method, params) {
  const r = await fetchRetry(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = r.ok ? await r.json().catch(() => null) : null;
  if (!body || body.error) throw new Error(`rpc ${method} ${body?.error?.message?.slice(0, 80) ?? r.status}`);
  return body.result;
}

const AGG3 = [{
  name: 'aggregate3', type: 'function', stateMutability: 'payable',
  inputs: [{ name: 'calls', type: 'tuple[]', components: [{ name: 'target', type: 'address' }, { name: 'allowFailure', type: 'bool' }, { name: 'callData', type: 'bytes' }] }],
  outputs: [{ name: 'returnData', type: 'tuple[]', components: [{ name: 'success', type: 'bool' }, { name: 'returnData', type: 'bytes' }] }],
}];

// One eth_call for many view calls; a failing call comes back as null.
export async function multicall(calls, block) {
  const data = encodeFunctionData({ abi: AGG3, functionName: 'aggregate3', args: [calls.map((c) => ({ target: c.to, allowFailure: true, callData: c.data }))] });
  const out = await rpc('eth_call', [{ to: MULTICALL, data }, block]);
  const res = decodeFunctionResult({ abi: AGG3, functionName: 'aggregate3', data: out });
  return res.map((r) => (r.success && r.returnData.length > 2 ? r.returnData : null));
}

const word = (hex) => (hex ? BigInt(hex.slice(0, 66)) : null);
const addrOf = (hex) => (hex && BigInt(hex) !== 0n ? `0x${hex.slice(-40)}`.toLowerCase() : null);
const SEL = { paused: '0x5c975abb', implementation: '0x5c60da1b', balanceOf: '0x70a08231', owner: '0x8da5cb5b' };
const ZERO = '0x0000000000000000000000000000000000000000';

// S6: a token's proxy points to a new implementation, its beacon is upgraded, it is paused or unpaused, or its owner()
// changes (a transfer, or a renounce to the zero address).
// State is compared poll to poll (the free RPC does not serve log ranges), so a sign gives the block where the
// change was first seen, not the transaction. The first read of each contract is a baseline and makes no sign.
export async function contracts(env) {
  const db = env.DB;
  const block = await rpc('eth_blockNumber', []);
  const bn = parseInt(block, 16);
  const now = new Date().toISOString();
  // Registry tokens plus the contracts added by hand in watched (not in BitGo's registry).
  const tokens = (await db.prepare(`SELECT t.key, t.symbol, t.address, c.impl, c.beacon, c.paused, c.owner, c.slots_at FROM tokens t LEFT JOIN contract_state c ON c.address = t.address
    UNION ALL SELECT w.key, w.symbol, w.address, c.impl, c.beacon, c.paused, c.owner, c.slots_at FROM watched w LEFT JOIN contract_state c ON c.address = w.address`).all()).results;
  const stmts = [];
  const sign = (key, uniq, note, url) => stmts.push(db.prepare("INSERT OR IGNORE INTO signs (kind, token_key, at, source_url, ref, note, uniq) VALUES ('contract', ?, ?, ?, ?, ?, ?)")
    .bind(key, now, url, `block ${bn}`, note, uniq));

  // Proxy slots, a rotating batch per poll (oldest read first).
  const due = [...tokens].sort((a, b) => (a.slots_at ?? '').localeCompare(b.slots_at ?? '')).slice(0, SLOT_BATCH);
  for (const t of due) {
    const [impl, beacon] = await Promise.all([rpc('eth_getStorageAt', [t.address, SLOT.impl, block]), rpc('eth_getStorageAt', [t.address, SLOT.beacon, block])]).then((v) => v.map(addrOf));
    if (t.slots_at) {
      if (impl !== t.impl) sign(t.key, `impl:${impl}`, `Proxy implementation changed: ${t.impl ?? 'none'} → ${impl ?? 'none'}`, `${EXPLORER}/address/${t.address}`);
      if (beacon !== t.beacon) sign(t.key, `beacon:${beacon}`, `Proxy beacon changed: ${t.beacon ?? 'none'} → ${beacon ?? 'none'}`, `${EXPLORER}/address/${t.address}`);
    }
    stmts.push(db.prepare(`INSERT INTO contract_state (address, token_key, impl, beacon, slots_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET impl = excluded.impl, beacon = excluded.beacon, slots_at = excluded.slots_at`).bind(t.address, t.key, impl, beacon, now));
    t.beacon = beacon;
  }

  // paused() for every token and implementation() of every beacon, in one multicall.
  const beacons = [...new Set(tokens.map((t) => t.beacon).filter(Boolean))];
  const res = await multicall([...tokens.map((t) => ({ to: t.address, data: SEL.paused })), ...beacons.map((b) => ({ to: b, data: SEL.implementation }))], block);
  tokens.forEach((t, i) => {
    if (res[i] == null) return;
    const paused = word(res[i]) === 1n ? 1 : 0;
    if (t.paused != null && paused !== t.paused) sign(t.key, `paused:${paused}:${bn}`, paused ? 'Token paused' : 'Token unpaused', `${EXPLORER}/address/${t.address}`);
    stmts.push(db.prepare(`INSERT INTO contract_state (address, token_key, paused, paused_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET paused = excluded.paused, paused_at = excluded.paused_at`).bind(t.address, t.key, paused, now));
  });
  // owner() for every token, in its own multicall. A failed call (no owner(), or the read failed) changes nothing, so a
  // sign only comes from two good reads that differ.
  const owners = await multicall(tokens.map((t) => ({ to: t.address, data: SEL.owner })), block);
  tokens.forEach((t, i) => {
    if (owners[i] == null || owners[i].length < 66) return;
    const owner = `0x${owners[i].slice(26, 66)}`.toLowerCase();
    if (t.owner && owner !== t.owner) {
      const note = owner === ZERO ? `Ownership renounced: ${t.owner} → none` : `Owner changed: ${t.owner} → ${owner}`;
      sign(t.key, `owner:${owner}:${bn}`, note, `${EXPLORER}/address/${t.address}`);
    }
    if (owner !== t.owner) stmts.push(db.prepare(`INSERT INTO contract_state (address, token_key, owner, owner_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET owner = excluded.owner, owner_at = excluded.owner_at`).bind(t.address, t.key, owner, now));
  });
  const prevBeacons = new Map((await db.prepare('SELECT address, impl FROM beacons').all()).results.map((r) => [r.address, r.impl]));
  beacons.forEach((b, j) => {
    const impl = addrOf(res[tokens.length + j]);
    if (!impl) return;
    const before = prevBeacons.get(b);
    if (before && before !== impl) {
      const n = tokens.filter((t) => t.beacon === b && t.key.startsWith('hoodeth:')).length;
      stmts.push(db.prepare("INSERT OR IGNORE INTO signs (kind, token_key, at, source_url, ref, note, uniq) VALUES ('contract', '', ?, ?, ?, ?, ?)")
        .bind(now, `${EXPLORER}/address/${b}`, `block ${bn}`, `Beacon ${b} upgraded: ${before} → ${impl}. It serves ${n} registry tokens.`, `beacon:${b}:${impl}`));
    }
    stmts.push(db.prepare('INSERT OR REPLACE INTO beacons (address, impl, tokens, checked_at) VALUES (?, ?, ?, ?)').bind(b, impl, tokens.filter((t) => t.beacon === b).length, now));
  });
  if (stmts.length) await db.batch(stmts);
  return { block: bn, slots_read: due.length, beacons: beacons.length };
}

// A string return value: ABI-encoded string, or a bytes32 padded with zero bytes (older tokens). null when neither.
export function readString(hex) {
  if (!hex) return null;
  try {
    if (hex.length >= 130) return decodeAbiParameters([{ type: 'string' }], hex)[0];
    if (hex.length === 66) return hexToString(hex).replace(/\0+$/, '');
  } catch { /* not a string */ }
  return null;
}

// The first read of a contract someone asks Auspex to watch: what it is (a token or not), and the same four things the
// poll reads (implementation and beacon slots, paused(), owner()), at one block. Nothing here is a judgement.
export async function firstRead(address) {
  const block = await rpc('eth_blockNumber', []);
  const code = await rpc('eth_getCode', [address, block]);
  const out = { block: parseInt(block, 16), code: code === '0x' ? 'none' : code.startsWith('0xef0100') ? 'delegated_wallet' : 'contract' };
  if (out.code !== 'contract') return out;
  const T = { symbol: '0x95d89b41', name: '0x06fdde03', decimals: '0x313ce567', totalSupply: '0x18160ddd' };
  const [r, impl, beacon] = await Promise.all([
    multicall([T.symbol, T.name, T.decimals, T.totalSupply, SEL.paused, SEL.owner].map((data) => ({ to: address, data })), block),
    rpc('eth_getStorageAt', [address, SLOT.impl, block]).then(addrOf),
    rpc('eth_getStorageAt', [address, SLOT.beacon, block]).then(addrOf),
  ]);
  const decimals = word(r[2]);
  const owner = r[5] && r[5].length >= 66 ? `0x${r[5].slice(26, 66)}`.toLowerCase() : null;
  Object.assign(out, {
    symbol: readString(r[0]), name: readString(r[1]),
    decimals: decimals != null && decimals <= 255n ? Number(decimals) : null,
    total_supply: r[3] ? word(r[3]).toString() : null,
    impl, beacon,
    paused: r[4] == null ? null : word(r[4]) === 1n ? 1 : 0,
    owner,
  });
  if (owner && owner !== ZERO) {
    const oc = await rpc('eth_getCode', [owner, block]).catch(() => null);
    out.owner_kind = oc == null ? null : oc === '0x' ? 'wallet' : oc.startsWith('0xef0100') ? 'delegated_wallet' : 'contract';
  } else out.owner_kind = owner === ZERO ? 'renounced' : 'no_owner_function';
  return out;
}

// S2: the first time the trading contract holds a registry token (balanceOf > 0). One multicall per poll.
export async function tradingContract(env) {
  const db = env.DB;
  const block = await rpc('eth_blockNumber', []);
  const bn = parseInt(block, 16);
  const now = new Date().toISOString();
  const tokens = (await db.prepare(`SELECT t.key, t.address, m.held FROM tokens t LEFT JOIN mm_state m ON m.token_key = t.key`).all()).results;
  const data = `${SEL.balanceOf}${MM.slice(2).padStart(64, '0')}`;
  const res = await multicall(tokens.map((t) => ({ to: t.address, data })), block);
  const stmts = [];
  let first = 0;
  tokens.forEach((t, i) => {
    if (res[i] == null) return;
    const held = word(res[i]) > 0n ? 1 : 0;
    if (held && t.held === 0) {
      first++;
      stmts.push(db.prepare("INSERT OR IGNORE INTO signs (kind, token_key, at, source_url, ref, note) VALUES ('trading_contract', ?, ?, ?, ?, ?)")
        .bind(t.key, now, `${EXPLORER}/token/${t.address}?a=${MM}`, `block ${bn}`, `Trading contract ${MM.slice(0, 6)}…${MM.slice(-4)} holds this token for the first time`));
    }
    // A token already held at the first read is recorded with held = 1 and makes no sign (baseline).
    if (t.held == null || held > t.held) stmts.push(db.prepare('INSERT OR REPLACE INTO mm_state (token_key, held, seen_at) VALUES (?, ?, ?)').bind(t.key, held, now));
  });
  if (stmts.length) await db.batch(stmts);
  return { block: bn, tokens: tokens.length, held: res.filter((r) => r && word(r) > 0n).length, first };
}
