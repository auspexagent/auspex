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
const PER_POLL = 6; // tracked records dated per poll at most (each costs ~30 calls); the rest wait for the next poll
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

/** One HoodLock event log → a sign row, or null if it is not a record event or the token is not tracked. */
export function toSign(log, tokens, at) {
  const [type, t] = Object.entries(TYPES).find(([, v]) => v.event === log.topics?.[0]) ?? [];
  if (!t || log.address?.toLowerCase() !== t.contract) return null;
  const token = tokens.get(`0x${log.topics[t.tokenTopic].slice(-40)}`.toLowerCase());
  if (!token) return null;
  const id = BigInt(log.topics[1]).toString();
  const w = words(log.data);
  const sym = token.symbol;
  let note;
  if (type === 'lock') note = `HoodLock lock #${id}: ${amount(w[0], token.decimals)} ${sym} locked until ${day(w[1])} UTC`;
  else if (type === 'burn') note = `HoodLock burn #${id}: ${amount(w[0], token.decimals)} ${sym} sent to the dead address`;
  else note = `HoodLock vesting #${id}: ${amount(w[1], token.decimals)} ${sym} vesting from ${day(w[2])} to ${day(w[4])} UTC, cliff ${day(w[3])}`;
  return { kind: 'lock', token_key: token.key, at, source_url: `${PROOF}/${type}/${id}`, ref: `tx ${log.transactionHash.slice(0, 10)}`, note, uniq: `${type}:${id}` };
}

/** First block in [lo, hi] where count(block) > id. count is monotonic (records are never deleted). */
export async function firstBlock(id, lo, hi, count) {
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if ((await count(mid)) > id) hi = mid; else lo = mid + 1;
  }
  return lo;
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

// State in meta 'hoodlock': { lock: next id to read, burn: …, vesting: …, block: head at the last full read }.
// Ids are advanced only past records that were read and, if tracked, dated; anything left waits for the next poll.
export async function run(env, { rpc = client() } = {}) {
  const db = env.DB;
  const state = JSON.parse((await db.prepare("SELECT v FROM meta WHERE k = 'hoodlock'").first())?.v ?? '{}');
  const tokens = new Map((await db.prepare('SELECT key, symbol, lower(address) AS address, decimals FROM tokens').all()).results.map((t) => [t.address, t]));
  const head = await rpc.head();
  const stmts = [];
  let dated = 0;
  const out = {};
  for (const [type, t] of Object.entries(TYPES)) {
    const total = Number(BigInt(await rpc.read(t.contract, t.total, head)));
    let next = state[type] ?? 0;
    let lo = t.deploy;
    // Getters for every new id, 200 per multicall; tracked ids are dated in order, up to PER_POLL a poll.
    const ids = Array.from({ length: Math.max(0, total - next) }, (_, i) => next + i);
    const tracked = [];
    for (let i = 0; i < ids.length; i += 200) {
      const batch = ids.slice(i, i + 200);
      const res = await rpc.multicall(batch.map((id) => ({ to: t.contract, data: t.get + word(id) })), head);
      batch.forEach((id, j) => {
        const addr = res[j] ? `0x${(res[j].slice(2).match(/.{64}/g) ?? [])[t.token]?.slice(24) ?? ''}`.toLowerCase() : null;
        if (res[j] == null) throw new Error(`${type} ${id} did not read`);
        if (tokens.has(addr)) tracked.push(id);
      });
    }
    next = total;
    for (const id of tracked) {
      if (dated >= PER_POLL) { next = id; break; }
      const block = await firstBlock(id, lo, head, async (b) => Number(BigInt(await rpc.read(t.contract, t.total, b))));
      const [log] = await rpc.logs({ address: t.contract, topics: [t.event, `0x${word(id)}`], fromBlock: toHex(block), toBlock: toHex(block) });
      if (!log) throw new Error(`no ${type} event for id ${id} in block ${block}`);
      const s = toSign(log, tokens, await rpc.time(block));
      if (s) stmts.push(db.prepare('INSERT OR IGNORE INTO signs (kind, token_key, at, source_url, ref, note, uniq) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(s.kind, s.token_key, s.at, s.source_url, s.ref, s.note, s.uniq));
      dated++;
      lo = block;
    }
    state[type] = next;
    out[type] = { read_to: next, total };
  }
  state.block = head;
  stmts.push(db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('hoodlock', ?)").bind(JSON.stringify(state)));
  await db.batch(stmts);
  return { block: head, ...out, signs: dated };
}
