// HoodLock (hoodlock.tech): locks, burns and vesting schedules on Robinhood Chain. Each record HoodLock's
// contracts create for a token Auspex tracks becomes a 'lock' sign, dated by its block and linked to HoodLock's
// public proof page. Everything is read from HoodLock's verified contracts; HoodLock runs none of this.
//
// How: the contracts number records 0, 1, 2, … and expose totalLocks() / totalBurns() / totalSchedules() and a
// getter per id. Each poll reads the records created since the last one, keeps those for a tracked token, finds the
// block each was created in (the first block where the total passed its id, by binary search on archive state),
// and reads that block's event for the transaction and the exact amounts. The free RPC serves eth_call at any
// block and eth_getLogs over one block, which is all this needs.
import { keccak256, toHex } from 'viem';
import { fetchRetry } from './net.js';
import { multicall } from './sources.js';

const RPC = 'https://robinhood.drpc.org';
const PROOF = 'https://hoodlock.tech/proof';
const BUDGET = 300; // archive reads per poll for dating records; a backfill spreads over polls
const MAX_IDS = 400; // ids considered per type per poll
const sel = (sig) => keccak256(toHex(sig)).slice(0, 10);
const topic = (sig) => keccak256(toHex(sig));

// token: which 32-byte word of the getter holds the token address. deploy: the contract's deploy block.
export const TYPES = {
  lock: { contract: '0xd0f7d8c6e9f6d80c297bebe4f7fd1b9c8125c32f', total: sel('totalLocks()'), get: sel('getLock(uint256)'), token: 1, deploy: 4591195,
    event: topic('Locked(uint256,address,address,uint256,uint256)'), tokenTopic: 3 },
  burn: { contract: '0x6bf43ca706faa8ea46803299c191484e82280652', total: sel('totalBurns()'), get: sel('getBurn(uint256)'), token: 1, deploy: 16820186,
    event: topic('Burned(uint256,address,address,uint256)'), tokenTopic: 3 },
  vesting: { contract: '0x910e19bcc4bce46999994ed7297e0fc4431ec72e', total: sel('totalSchedules()'), get: sel('getSchedule(uint256)'), token: 4, deploy: 20301744,
    event: topic('VestingCreated(uint256,address,address,address,uint256,uint64,uint64,uint64)'), tokenTopic: 2 },
};

const CONTRACTS = Object.values(TYPES).map((t) => t.contract);
const EVENT_TOPICS = Object.values(TYPES).map((t) => t.event);
const TOKEN_TOPIC = Object.fromEntries(Object.values(TYPES).map((t) => [t.event, t.tokenTopic]));
const SYMBOL = sel('symbol()');
const DECIMALS = sel('decimals()');
const words = (data) => (data.slice(2).match(/.{64}/g) ?? []).map((w) => BigInt(`0x${w}`));
const day = (s) => new Date(Number(s) * 1000).toISOString().slice(0, 10);
const word = (n) => n.toString(16).padStart(64, '0');

/** Whole-token amount with at most 2 decimals, e.g. 1,250,000 or 0.5. */
export function amount(raw, decimals) {
  const d = 10n ** BigInt(decimals);
  const whole = raw / d;
  const cents = ((raw % d) * 100n) / d;
  return `${whole.toLocaleString('en-US')}${cents ? `.${String(cents).padStart(2, '0').replace(/0$/, '')}` : ''}`;
}

const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** One HoodLock event log → a sign row, or null if it is not a record event. A registry token is tied to its record
 *  (token_key); any other token keeps its own symbol as the ticker and its address in the note, so a token that
 *  copies a registry symbol never joins that token's lookup. info: address → { symbol, decimals } for those. */
export function toSign(log, tokens, at, info = new Map()) {
  const [type, t] = Object.entries(TYPES).find(([, v]) => v.event === log.topics?.[0]) ?? [];
  if (!t || log.address?.toLowerCase() !== t.contract) return null;
  const addr = `0x${log.topics[t.tokenTopic].slice(-40)}`.toLowerCase();
  const reg = tokens.get(addr);
  const token = reg ?? info.get(addr) ?? { symbol: '', decimals: 18 };
  const id = BigInt(log.topics[1]).toString();
  const w = words(log.data);
  const sym = reg ? token.symbol : `${token.symbol || 'token'} (${short(addr)})`;
  let note;
  if (type === 'lock') note = `HoodLock lock #${id}: ${amount(w[0], token.decimals)} ${sym} locked until ${day(w[1])} UTC`;
  else if (type === 'burn') note = `HoodLock burn #${id}: ${amount(w[0], token.decimals)} ${sym} sent to the dead address`;
  else note = `HoodLock vesting #${id}: ${amount(w[1], token.decimals)} ${sym} vesting from ${day(w[2])} to ${day(w[4])} UTC, cliff ${day(w[3])}`;
  return { kind: 'lock', token_key: reg ? reg.key : '', ticker: reg ? '' : token.symbol.slice(0, 24), at, source_url: `${PROOF}/${type}/${id}`, ref: `tx ${log.transactionHash.slice(0, 10)}`, note, uniq: `${type}:${id}` };
}

/** First block in [lo, hi] where count(block) > id. count is monotonic (records are never deleted). */
export async function firstBlock(id, lo, hi, count) {
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await count(mid)) > id) hi = mid; else lo = mid + 1;
  }
  return lo;
}

/** Creation blocks for consecutive ids, all at once: split the block range in halves and send each id to the half it
 *  was created in, so ids share the reads above them. Needs count(lo) <= ids[0] and count(hi) > ids.at(-1).
 *  Stops when `budget.left` runs out; the result is always a prefix of ids (earliest first). */
export async function dateAll(ids, lo, hi, count, budget, out = new Map()) {
  if (!ids.length || budget.stop) return out;
  if (hi - lo <= 1) { for (const id of ids) out.set(id, hi); return out; }
  if (budget.left <= 0) { budget.stop = true; return out; }
  const mid = Math.floor((lo + hi) / 2);
  budget.left--;
  let c;
  try { c = await count(mid); } catch (e) { budget.stop = true; budget.err = String(e.message); return out; }
  await dateAll(ids.filter((id) => id < c), lo, mid, count, budget, out);
  await dateAll(ids.filter((id) => id >= c), mid, hi, count, budget, out);
  return out;
}

/** ERC-20 symbol() as a string or bytes32, printable characters only. */
export function symbolOf(hex) {
  if (!hex || hex === '0x') return '';
  const b = hex.slice(2);
  let raw;
  if (b.length >= 192 && BigInt(`0x${b.slice(0, 64)}`) === 32n) raw = b.slice(128, 128 + Number(BigInt(`0x${b.slice(64, 128)}`)) * 2);
  else raw = b.slice(0, 64).replace(/(00)+$/, '');
  const text = (raw.match(/.{2}/g) ?? []).map((h) => String.fromCharCode(parseInt(h, 16))).join('');
  return text.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 24);
}

export function client(fetcher = fetch) {
  const call = async (method, params) => {
    const r = await fetchRetry(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }, { fetcher });
    const body = r.ok ? await r.json().catch(() => null) : null;
    if (!body || body.error) throw new Error(`rpc ${method} ${body?.error?.message?.slice(0, 80) ?? r.status}`);
    return body.result;
  };
  return {
    head: async () => parseInt(await call('eth_blockNumber', []), 16),
    read: async (to, data, block = 'latest') => call('eth_call', [{ to, data }, typeof block === 'number' ? toHex(block) : block]),
    logs: (filter) => call('eth_getLogs', [filter]),
    multicall: (calls, block) => multicall(calls, toHex(block)),
    time: async (block) => new Date(parseInt((await call('eth_getBlockByNumber', [toHex(block), false])).timestamp, 16) * 1000).toISOString(),
  };
}

// State in meta 'hoodlock:all': per type the next id to date and the block the last dated id was created in.
// Every record is read, for any token. Dating costs reads of archive state, so a poll spends at most BUDGET of them
// and the rest wait for the next poll; INSERT OR IGNORE keeps each record once.
export async function run(env, { rpc = client(), budget = BUDGET } = {}) {
  const db = env.DB;
  const state = JSON.parse((await db.prepare("SELECT v FROM meta WHERE k = 'hoodlock:all'").first())?.v ?? '{}');
  const tokens = new Map((await db.prepare('SELECT key, symbol, lower(address) AS address, decimals FROM tokens').all()).results.map((t) => [t.address, t]));
  const head = await rpc.head();
  const b = { left: budget, stop: false };
  const found = [];
  const out = {};
  for (const [type, t] of Object.entries(TYPES)) {
    const st = state[type] ?? { next: 0, lo: t.deploy };
    const total = Number(BigInt(await rpc.read(t.contract, t.total, head)));
    const ids = Array.from({ length: Math.max(0, Math.min(total - st.next, MAX_IDS)) }, (_, i) => st.next + i);
    const dated = await dateAll(ids, st.lo, head, async (blk) => Number(BigInt(await rpc.read(t.contract, t.total, blk))), b);
    for (const [id, block] of dated) found.push({ type, t, id, block });
    if (dated.size) state[type] = { next: st.next + dated.size, lo: Math.max(...dated.values()) - 1 };
    else state[type] = st;
    out[type] = { next: state[type].next, total };
  }
  // One eth_getLogs and one block read per block that holds a dated record.
  const blocks = [...new Set(found.map((f) => f.block))];
  const logs = new Map();
  const times = new Map();
  for (const blk of blocks) {
    for (const l of await rpc.logs({ address: CONTRACTS, topics: [EVENT_TOPICS], fromBlock: toHex(blk), toBlock: toHex(blk) })) logs.set(`${l.topics[0]}:${BigInt(l.topics[1])}`, l);
    times.set(blk, await rpc.time(blk));
  }
  // Symbol and decimals for tokens outside the registry, one multicall.
  const others = [...new Set(found.map((f) => logs.get(`${f.t.event}:${f.id}`)).filter(Boolean).map((l) => `0x${l.topics[TOKEN_TOPIC[l.topics[0]]].slice(-40)}`.toLowerCase()).filter((a) => !tokens.has(a)))];
  const info = new Map();
  if (others.length) {
    const res = await rpc.multicall(others.flatMap((a) => [{ to: a, data: SYMBOL }, { to: a, data: DECIMALS }]), head);
    others.forEach((a, i) => info.set(a, { symbol: symbolOf(res[2 * i]), decimals: res[2 * i + 1] ? Math.min(Number(BigInt(res[2 * i + 1].slice(0, 66))), 36) : 18 }));
  }
  const stmts = [];
  for (const f of found) {
    const log = logs.get(`${f.t.event}:${f.id}`);
    if (!log) throw new Error(`no ${f.type} event for id ${f.id} in block ${f.block}`);
    const s = toSign(log, tokens, times.get(f.block), info);
    stmts.push(db.prepare('INSERT OR IGNORE INTO signs (kind, token_key, ticker, at, source_url, ref, note, uniq) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(s.kind, s.token_key, s.ticker, s.at, s.source_url, s.ref, s.note, s.uniq));
  }
  stmts.push(db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('hoodlock:all', ?)").bind(JSON.stringify(state)));
  await db.batch(stmts);
  return { block: head, ...out, signs: found.length, reads_left: b.left, ...(b.err ? { paused_on: b.err.slice(0, 80) } : {}) };
}
