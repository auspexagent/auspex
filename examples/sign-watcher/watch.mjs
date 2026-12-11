// Sign watcher: a small agent on top of the Auspex MCP server. No dependencies, Node 20 or newer.
//
//   node watch.mjs            check every 15 minutes, the same rhythm Auspex reads its sources
//   node watch.mjs --once     one pass, then exit (for cron or CI)
//
// Each pass it asks the MCP server for the newest signs, keeps the ones it has not seen, and checks
// every new sign itself before reporting it:
//   1. the leaf is sha256 of the sign's AUSPEX-SIGN1 text, and that text names the same source link;
//   2. once anchored, the Merkle proof folds the leaf up to the anchor root;
//   3. the anchor transaction on Robinhood Chain went to the AuspexAnchors contract and carries that root.
// A sign that is not anchored yet is held and checked again on a later pass (anchors are written hourly).
//
// Settings, all optional, read from the environment:
//   WATCH=CASHCAT,AAPL   only these tickers
//   KINDS=registry,proposed   only these kinds of sign
//   WEBHOOK_URL=...      also post each verified sign there (Discord and Slack incoming webhooks both work)
//   AUSPEX_KEY=...       free API key from auspexagent.com/account, for full history and higher limits
//   STATE=./seen.json    where seen and held sign ids are kept between runs

import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const BASE = process.env.AUSPEX_URL ?? 'https://auspexagent.com';
const RPC = process.env.RPC_URL ?? 'https://robinhood.drpc.org';
const STATE = process.env.STATE ?? new URL('./seen.json', import.meta.url).pathname;
const list = (v) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : []);
const WATCH = list(process.env.WATCH).map((s) => s.toUpperCase());
const KINDS = list(process.env.KINDS);
const EVERY_MIN = 15;
const auth = process.env.AUSPEX_KEY ? { authorization: `Bearer ${process.env.AUSPEX_KEY}` } : {};

// ---- MCP over Streamable HTTP: plain JSON-RPC POSTs, the server is stateless.
let rpcId = 0;
async function mcp(method, params) {
  const r = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...auth },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
async function tool(name, args = {}) {
  const res = await mcp('tools/call', { name, arguments: args });
  if (res.isError) throw new Error(`${name}: ${res.content?.[0]?.text}`);
  return res.structuredContent ?? JSON.parse(res.content[0].text);
}

// ---- Checks, written here from scratch so the agent trusts nothing it did not recompute.
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const pair = (a, b) => (a < b ? sha(Buffer.from(a + b, 'hex')) : sha(Buffer.from(b + a, 'hex')));
const fold = (leaf, proof) => proof.reduce(pair, leaf);

async function txOf(hash) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionByHash', params: [hash] }) });
  return (await r.json()).result;
}

/** Returns { state: 'verified' | 'held' | 'failed', checks, anchor } for one sign id. */
async function verify(id) {
  const p = await (await fetch(`${BASE}/v1/signs/${id}/proof`, { headers: auth })).json();
  const checks = {
    leaf_is_sha256_of_text: typeof p.text === 'string' && p.text.startsWith('AUSPEX-SIGN1\n') && sha(p.text) === p.leaf,
    text_names_source: typeof p.text === 'string' && p.text.includes(`\nsource_url=${p.sign?.source_url}\n`),
  };
  if (!p.anchor) return { state: Object.values(checks).every(Boolean) ? 'held' : 'failed', checks };
  const a = p.anchor;
  checks.proof_folds_to_root = fold(p.leaf, a.proof) === a.root;
  if (a.tx_hash) {
    const tx = await txOf(a.tx_hash);
    checks.tx_to_anchor_contract = !!a.contract && tx?.to?.toLowerCase() === a.contract.toLowerCase();
    checks.tx_carries_root = !!tx?.input && tx.input.toLowerCase().includes(a.root.toLowerCase());
  } else return { state: 'held', checks };
  return { state: Object.values(checks).every(Boolean) ? 'verified' : 'failed', checks, anchor: a };
}

// ---- State between runs: ids already reported, and ids held until their anchor lands.
async function load() {
  try { return JSON.parse(await readFile(STATE, 'utf8')); } catch { return { seen: [], held: [] }; }
}
const save = (s) => writeFile(STATE, JSON.stringify({ seen: s.seen.slice(-500), held: s.held }, null, 2));

function line(sign, v) {
  const who = sign.symbol ? `${sign.symbol} · ` : '';
  const anchor = v.anchor ? `anchor ${v.anchor.id}, tx ${v.anchor.tx_hash.slice(0, 10)}…` : '';
  return `${sign.at} UTC · ${who}${sign.kind} · ${sign.note ?? ''}\n  source: ${sign.source_url}\n  verified: leaf, proof, ${anchor}`;
}

async function notify(text) {
  console.log(text);
  if (!process.env.WEBHOOK_URL) return;
  await fetch(process.env.WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text, text }) })
    .catch((e) => console.error(`webhook: ${e.message}`));
}

async function pass(first) {
  const state = await load();
  const { signs } = await tool('latest_signs', { limit: 50 });
  const wanted = signs.filter((s) => (!WATCH.length || WATCH.includes((s.symbol ?? '').toUpperCase())) && (!KINDS.length || KINDS.includes(s.kind)));

  // On the very first run, remember what is already there instead of replaying it.
  if (first && !state.seen.length) {
    state.seen = signs.map((s) => s.id);
    await save(state);
    console.log(`watching ${WATCH.join(', ') || 'every ticker'}${KINDS.length ? `, kinds ${KINDS.join(', ')}` : ''}; ${signs.length} existing signs marked as seen`);
    return;
  }

  const byId = new Map(wanted.map((s) => [s.id, s]));
  const fresh = wanted.filter((s) => !state.seen.includes(s.id) && !state.held.includes(s.id));
  const queue = [...state.held.map((id) => byId.get(id) ?? { id }), ...fresh].sort((a, b) => a.id - b.id);
  state.held = [];

  for (const sign of queue) {
    const v = await verify(sign.id);
    if (v.state === 'held') { state.held.push(sign.id); continue; }
    state.seen.push(sign.id);
    if (v.state === 'verified') await notify(line(sign, v));
    else console.error(`sign ${sign.id} FAILED a check, not reported: ${JSON.stringify(v.checks)}`);
  }
  await save(state);
  console.log(`${new Date().toISOString()} · ${queue.length - state.held.length} checked, ${state.held.length} waiting for their anchor`);
}

const once = process.argv.includes('--once');
const info = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'sign-watcher', version: '0.1.0' } });
console.log(`connected to ${info.serverInfo.title} MCP ${info.serverInfo.version}`);
await pass(true);
if (!once) setInterval(() => pass(false).catch((e) => console.error(e.message)), EVERY_MIN * 60_000);
