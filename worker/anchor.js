// Sealed Signs anchoring. Once an hour the new seal commits and the new signed verdicts are folded
// into a sha256 Merkle root. The root's statement is signed with ML-DSA-65 and SLH-DSA, and the
// root, the hash of both signatures and the key fingerprint go on Robinhood Chain as the data of a
// 0-value transaction from the anchor wallet to itself. Anyone can rebuild the root from
// /v1/anchors/{id}, check both signatures against /v1/pq, and compare with the transaction input.
import { createPublicClient, createWalletClient, defineChain, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import * as pq from './pq.js';

const RPC = 'https://robinhood.drpc.org';
const TAG = '41555350455832'; // "AUSPEX2": root (32) + sigs_hash (32) + key_fp (32)
const chain = defineChain({ id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const HOUR = 3600e3;

const bytes = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
async function pair(a, b) {
  const [x, y] = a < b ? [a, b] : [b, a]; // sorted pairs: a proof needs no left/right flags
  const buf = new Uint8Array(64); buf.set(bytes(x)); buf.set(bytes(y), 32);
  return hex(await crypto.subtle.digest('SHA-256', buf));
}
// Levels from leaves to root. An odd node at the end moves up unchanged.
async function levels(leaves) {
  const out = [leaves];
  while (out.at(-1).length > 1) {
    const cur = out.at(-1), next = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? await pair(cur[i], cur[i + 1]) : cur[i]);
    out.push(next);
  }
  return out;
}
export async function proofFor(leaves, index) {
  const L = await levels(leaves);
  const proof = [];
  let i = index;
  for (let d = 0; d < L.length - 1; d++) {
    const sib = i ^ 1;
    if (sib < L[d].length) proof.push(L[d][sib]);
    i >>= 1;
  }
  return { root: L.at(-1)[0], proof };
}

export const signer = (env) => (env.ANCHOR_KEY ? privateKeyToAccount(env.ANCHOR_KEY).address : null);
const pub = () => createPublicClient({ chain, transport: http(RPC) });
const dataOf = (a) => (a.sigs_hash ? `0x${TAG}${a.root}${a.sigs_hash}${a.key_fp}` : null);

async function note(env, id, text) { await env.DB.prepare('UPDATE anchors SET note = ? WHERE id = ?').bind(text, id).run(); }

async function sign(env, a) {
  if (a.seals_n == null) a = { ...a, seals_n: a.count, verdicts_n: 0 }; // anchors made before verdict leaves
  const statement = pq.anchorText(a);
  const s = pq.signBoth(env, statement);
  if (!s) return null;
  await env.DB.prepare('UPDATE anchors SET seals_n = ?, verdicts_n = ?, statement = ?, sig_ml = ?, sig_slh = ?, sigs_hash = ?, key_fp = ? WHERE id = ?')
    .bind(a.seals_n, a.verdicts_n, statement, s.sig_ml, s.sig_slh, s.sigs_hash, s.key_fp, a.id).run();
  return { ...a, ...s };
}

async function send(env, a) {
  if (!a.sigs_hash) a = (await sign(env, a)) || a;
  if (!a.sigs_hash) return note(env, a.id, 'Post-quantum key not set yet.');
  if (!env.ANCHOR_KEY) return note(env, a.id, 'Anchor wallet not set yet.');
  const account = privateKeyToAccount(env.ANCHOR_KEY);
  try {
    const wallet = createWalletClient({ account, chain, transport: http(RPC) });
    const tx = await wallet.sendTransaction({ to: account.address, value: 0n, data: dataOf(a) });
    await env.DB.prepare("UPDATE anchors SET status = 'sent', tx_hash = ?, note = NULL WHERE id = ?").bind(tx, a.id).run();
  } catch (e) {
    const msg = String(e.shortMessage || e.message || e).slice(0, 200);
    await note(env, a.id, /insufficient funds|exceeds the balance/i.test(msg) ? 'Anchor wallet has no ETH for gas yet.' : msg);
  }
}

export async function run(env) {
  const db = env.DB;
  const now = new Date();

  // 1. confirm sent anchors
  for (const a of (await db.prepare("SELECT id, tx_hash FROM anchors WHERE status = 'sent'").all()).results) {
    try {
      const r = await pub().getTransactionReceipt({ hash: a.tx_hash });
      const b = await pub().getBlock({ blockNumber: r.blockNumber });
      await db.prepare('UPDATE anchors SET status = ?, block = ?, anchored_at = ? WHERE id = ?')
        .bind(r.status === 'success' ? 'confirmed' : 'failed', Number(r.blockNumber), new Date(Number(b.timestamp) * 1000).toISOString(), a.id).run();
    } catch { /* not mined yet */ }
  }

  // 2. retry anchors that could not be sent (no key or no gas yet)
  for (const a of (await db.prepare("SELECT * FROM anchors WHERE status = 'unsent' ORDER BY id").all()).results) await send(env, a);

  // 3. new batch, at most once an hour
  const last = await db.prepare('SELECT created_at FROM anchors ORDER BY id DESC LIMIT 1').first();
  if (last && now - new Date(last.created_at) < HOUR - 5 * 60e3) return;
  const cutoff = new Date(now - 60e3).toISOString();
  const seals = (await db.prepare('SELECT commit_hash, sealed_at FROM seals WHERE anchor_id IS NULL AND sealed_at < ? ORDER BY sealed_at, commit_hash LIMIT 2048').bind(cutoff).all()).results;
  const verdicts = (await db.prepare('SELECT id, hash, created_at FROM verdicts WHERE anchor_id IS NULL AND created_at < ? ORDER BY id LIMIT 2048').bind(cutoff).all()).results;
  if (!seals.length && !verdicts.length) return;
  const leaves = [...seals.map((r) => r.commit_hash), ...verdicts.map((v) => v.hash)];
  const { root } = await proofFor(leaves, 0);
  const times = [...seals.map((r) => r.sealed_at), ...verdicts.map((v) => v.created_at)].sort();
  const a = { root, count: leaves.length, seals_n: seals.length, verdicts_n: verdicts.length, first_at: times[0], last_at: times.at(-1), created_at: now.toISOString() };
  const ins = await db.prepare('INSERT INTO anchors (root, count, seals_n, verdicts_n, first_at, last_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(a.root, a.count, a.seals_n, a.verdicts_n, a.first_at, a.last_at, a.created_at).run();
  a.id = ins.meta.last_row_id;
  await db.batch([
    ...seals.map((r, i) => db.prepare('UPDATE seals SET anchor_id = ?, leaf_index = ? WHERE commit_hash = ?').bind(a.id, i, r.commit_hash)),
    ...verdicts.map((v, j) => db.prepare('UPDATE verdicts SET anchor_id = ?, leaf_index = ? WHERE id = ?').bind(a.id, seals.length + j, v.id)),
  ]);
  await send(env, a);
}

// Leaves of one anchor in order: seal commits first, then verdict hashes.
async function leavesOf(env, id) {
  const s = (await env.DB.prepare('SELECT commit_hash h, leaf_index i FROM seals WHERE anchor_id = ?').bind(id).all()).results.map((r) => ({ type: 'seal', hash: r.h, i: r.i }));
  const v = (await env.DB.prepare('SELECT hash h, leaf_index i, id FROM verdicts WHERE anchor_id = ?').bind(id).all()).results.map((r) => ({ type: 'verdict', hash: r.h, i: r.i, verdict_id: r.id }));
  return [...s, ...v].sort((x, y) => x.i - y.i);
}

const PUBLIC_A = 'id, root, count, seals_n, verdicts_n, first_at, last_at, created_at, status, tx_hash, block, anchored_at, note, sigs_hash, key_fp';

// Inclusion proof for one leaf (a seal commit or a verdict hash) in its anchor.
export async function proofOf(env, anchorId, index) {
  if (!anchorId) return null;
  const a = await env.DB.prepare(`SELECT ${PUBLIC_A} FROM anchors WHERE id = ?`).bind(anchorId).first();
  const l = await leavesOf(env, anchorId);
  const { proof } = await proofFor(l.map((x) => x.hash), index);
  return { ...a, index, proof, data: dataOf(a) };
}
export const anchorOf = (env, seal) => proofOf(env, seal?.anchor_id, seal?.leaf_index);

export async function list(env, json) {
  const rows = (await env.DB.prepare(`SELECT ${PUBLIC_A} FROM anchors ORDER BY id DESC LIMIT 24`).all()).results;
  return json({
    signer: signer(env), chain: 4663, pq: pq.ready(env),
    data_format: `0x${TAG} ("AUSPEX2") + root + sha256(sig_ml || sig_slh) + sha256(pk_ml || pk_slh), 32 bytes each`,
    tree: 'sha256, sorted pairs, odd node moves up; leaves = seal commits, then sha256(verdict statement)',
    keys: '/v1/pq',
    anchors: rows.map((a) => ({ ...a, data: dataOf(a) })),
  }, 200, 0);
}

export async function leaves(env, id, json) {
  const a = await env.DB.prepare('SELECT * FROM anchors WHERE id = ?').bind(id).first();
  if (!a) return json({ error: 'not_found' }, 404, 0);
  return json({ anchor: { ...a, data: dataOf(a) }, leaves: (await leavesOf(env, id)).map(({ i, ...x }) => x) }, 200, 30);
}
