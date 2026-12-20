// Anchoring. Once an hour the new seal commits, the new signed verdicts and the new signs are folded into a
// sha256 Merkle root. A sign's leaf is sha256 of its canonical text (signText). The root's statement is signed
// with ML-DSA-65 and SLH-DSA, and the root, the hash of both signatures and the key fingerprint go on Robinhood
// Chain: through the AuspexAnchors contract (contracts/AuspexAnchors.sol) once it is deployed, before that as
// the data of a 0-value transaction from the anchor wallet to itself. Anyone can rebuild the root from
// /v1/anchors/{id}, check both signatures against /v1/pq, and compare with the transaction input.
import { createPublicClient, createWalletClient, defineChain, encodeFunctionData, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import * as pq from './pq.js';
import { proofFor } from './merkle.js';
import * as signsOnchain from './signs-onchain.js';
import { BYTECODE } from '../contracts/bytecode.js';

const RPC = 'https://robinhood.drpc.org';
const TAG = '41555350455832'; // "AUSPEX2": root (32) + sigs_hash (32) + key_fp (32)
const chain = defineChain({ id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const HOUR = 3600e3;

export const signer = (env) => (env.ANCHOR_KEY ? privateKeyToAccount(env.ANCHOR_KEY).address : null);
const pub = () => createPublicClient({ chain, transport: http(RPC) });
const ABI = [{ type: 'function', name: 'anchor', stateMutability: 'nonpayable', inputs: [{ name: 'id', type: 'uint256' }, { name: 'root', type: 'bytes32' }, { name: 'sigsHash', type: 'bytes32' }, { name: 'keyFp', type: 'bytes32' }], outputs: [] }];
export const dataOf = (a) => {
  if (!a.sigs_hash) return null;
  if (a.contract) return encodeFunctionData({ abi: ABI, functionName: 'anchor', args: [BigInt(a.id), `0x${a.root}`, `0x${a.sigs_hash}`, `0x${a.key_fp}`] });
  return `0x${TAG}${a.root}${a.sigs_hash}${a.key_fp}`;
};

/** The exact text whose sha256 is a sign's leaf. Fields never change after a sign is written. */
export const signText = (r) => ['AUSPEX-SIGN1', `id=${r.id}`, `kind=${r.kind}`, `at=${r.at}`, `token_key=${r.token_key ?? ''}`, `ticker=${r.ticker ?? ''}`, `ref=${r.ref ?? ''}`, `source_url=${r.source_url}`, `note=${r.note ?? ''}`].join('\n');
const sha256 = async (t) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t)))].map((x) => x.toString(16).padStart(2, '0')).join('');

/** The AuspexAnchors address: ANCHOR_CONTRACT if set, else the one this Worker deployed. */
async function contractOf(env) {
  if (/^0x[0-9a-fA-F]{40}$/.test(env.ANCHOR_CONTRACT ?? '')) return env.ANCHOR_CONTRACT.toLowerCase();
  return (await env.DB.prepare("SELECT v FROM meta WHERE k = 'anchor_contract'").first())?.v ?? null;
}

// One-time deploy, only while ANCHOR_DEPLOY = "1": send the creation code from the anchor wallet, then record
// the address from the receipt on a later run.
async function deploy(env) {
  if (env.ANCHOR_DEPLOY !== '1' || !env.ANCHOR_KEY || (await contractOf(env))) return;
  const db = env.DB;
  const sent = (await db.prepare("SELECT v FROM meta WHERE k = 'anchor_contract_tx'").first())?.v;
  if (sent) {
    const r = await pub().getTransactionReceipt({ hash: sent }).catch(() => null);
    if (r?.status === 'success' && r.contractAddress) await db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('anchor_contract', ?)").bind(r.contractAddress.toLowerCase()).run();
    else if (r) await db.prepare("DELETE FROM meta WHERE k = 'anchor_contract_tx'").run();
    return;
  }
  const account = privateKeyToAccount(env.ANCHOR_KEY);
  const tx = await createWalletClient({ account, chain, transport: http(RPC) }).deployContract({ abi: ABI, bytecode: BYTECODE });
  await db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('anchor_contract_tx', ?)").bind(tx).run();
}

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
    const tx = await wallet.sendTransaction({ to: a.contract ?? account.address, value: 0n, data: dataOf(a) });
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

  // 3. the contract, once
  try { await deploy(env); } catch { /* retried next run */ }

  // 4. new batch, at most once an hour; while the contract is being deployed, wait so the batch goes through it
  if (env.ANCHOR_DEPLOY === '1' && !(await contractOf(env))) return;
  const last = await db.prepare('SELECT created_at FROM anchors ORDER BY id DESC LIMIT 1').first();
  if (last && now - new Date(last.created_at) < HOUR - 5 * 60e3) return;
  const cutoff = new Date(now - 60e3).toISOString();
  const seals = (await db.prepare('SELECT commit_hash, sealed_at FROM seals WHERE anchor_id IS NULL AND sealed_at < ? ORDER BY sealed_at, commit_hash LIMIT 2048').bind(cutoff).all()).results;
  const verdicts = (await db.prepare('SELECT id, hash, created_at FROM verdicts WHERE anchor_id IS NULL AND created_at < ? ORDER BY id LIMIT 2048').bind(cutoff).all()).results;
  const signs = (await db.prepare('SELECT id, kind, at, token_key, ticker, ref, source_url, note FROM signs WHERE anchor_id IS NULL AND baseline = 0 ORDER BY id LIMIT ?').bind(Math.max(0, 2048 - seals.length - verdicts.length)).all().catch(() => ({ results: [] }))).results;
  if (!seals.length && !verdicts.length && !signs.length) return;
  const signHashes = await Promise.all(signs.map((r) => sha256(signText(r))));
  const leaves = [...seals.map((r) => r.commit_hash), ...verdicts.map((v) => v.hash), ...signHashes];
  const { root } = await proofFor(leaves, 0);
  const times = [...seals.map((r) => r.sealed_at), ...verdicts.map((v) => v.created_at), ...signs.map((r) => r.at)].sort();
  const a = { root, count: leaves.length, seals_n: seals.length, verdicts_n: verdicts.length, signs_n: signs.length, first_at: times[0], last_at: times.at(-1), created_at: now.toISOString(), contract: await contractOf(env) };
  const ins = await db.prepare('INSERT INTO anchors (root, count, seals_n, verdicts_n, signs_n, first_at, last_at, created_at, contract) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(a.root, a.count, a.seals_n, a.verdicts_n, a.signs_n, a.first_at, a.last_at, a.created_at, a.contract).run();
  a.id = ins.meta.last_row_id;
  const off = seals.length + verdicts.length;
  await db.batch([
    ...seals.map((r, i) => db.prepare('UPDATE seals SET anchor_id = ?, leaf_index = ? WHERE commit_hash = ?').bind(a.id, i, r.commit_hash)),
    ...verdicts.map((v, j) => db.prepare('UPDATE verdicts SET anchor_id = ?, leaf_index = ? WHERE id = ?').bind(a.id, seals.length + j, v.id)),
    ...signs.map((r, k) => db.prepare('UPDATE signs SET anchor_id = ?, leaf_index = ? WHERE id = ?').bind(a.id, off + k, r.id)),
  ]);
  await send(env, a);
}

// Leaves of one anchor in order: seal commits, then verdict hashes, then signs (with the text that hashes to them).
export async function leavesOf(env, id) {
  const s = (await env.DB.prepare('SELECT commit_hash h, leaf_index i FROM seals WHERE anchor_id = ?').bind(id).all()).results.map((r) => ({ type: 'seal', hash: r.h, i: r.i }));
  const v = (await env.DB.prepare('SELECT hash h, leaf_index i, id FROM verdicts WHERE anchor_id = ?').bind(id).all()).results.map((r) => ({ type: 'verdict', hash: r.h, i: r.i, verdict_id: r.id }));
  const g = (await env.DB.prepare('SELECT id, kind, at, token_key, ticker, ref, source_url, note, leaf_index i FROM signs WHERE anchor_id = ?').bind(id).all()).results;
  const gl = await Promise.all(g.map(async (r) => { const text = signText(r); return { type: 'sign', hash: await sha256(text), i: r.i, sign_id: r.id, text }; }));
  return [...s, ...v, ...gl].sort((x, y) => x.i - y.i);
}

const PUBLIC_A = 'id, root, count, seals_n, verdicts_n, signs_n, first_at, last_at, created_at, status, tx_hash, block, anchored_at, note, sigs_hash, key_fp, contract';

// Inclusion proof for one leaf (a seal commit or a verdict hash) in its anchor.
export async function proofOf(env, anchorId, index) {
  if (!anchorId) return null;
  const a = await env.DB.prepare(`SELECT ${PUBLIC_A} FROM anchors WHERE id = ?`).bind(anchorId).first();
  const l = await leavesOf(env, anchorId);
  const { proof } = await proofFor(l.map((x) => x.hash), index);
  return { ...a, index, proof, data: dataOf(a) };
}
export const anchorOf = (env, seal) => proofOf(env, seal?.anchor_id, seal?.leaf_index);

// One sign's inclusion proof: its canonical text, the leaf (sha256 of that text) and the path to its anchor's root.
export async function signProof(env, json, id) {
  const s = await env.DB.prepare('SELECT id, kind, at, token_key, ticker, ref, source_url, note, anchor_id, leaf_index, baseline FROM signs WHERE id = ?').bind(id).first();
  if (!s) return json({ error: 'not_found' }, 404, 0);
  const text = signText(s);
  const anchor = s.anchor_id ? await proofOf(env, s.anchor_id, s.leaf_index) : null;
  const onchain = anchor && (await signsOnchain.contractOf(env)) ? await signsOnchain.proof(env, await leavesOf(env, s.anchor_id), s.anchor_id, s.id) : null;
  return json({
    sign: { id: s.id, kind: s.kind, at: s.at, source_url: s.source_url },
    text, leaf: await sha256(text), anchor, ...(onchain ? { onchain } : {}),
    status: anchor ? (anchor.status === 'confirmed' ? 'anchored' : 'in an anchor not yet on chain') : s.baseline ? 'baseline (state when Auspex started reading, not a new sign)' : 'waiting for the next anchor, within the hour',
    check: `node scripts/verify-pq.mjs sign ${s.id}`,
  }, 200, 60);
}

export async function list(env, json) {
  const [rows, t, s, g] = await Promise.all([
    env.DB.prepare(`SELECT ${PUBLIC_A} FROM anchors ORDER BY id DESC LIMIT 24`).all().then((r) => r.results),
    env.DB.prepare("SELECT COUNT(*) AS anchors, COALESCE(SUM(seals_n), 0) AS seals, COALESCE(SUM(verdicts_n), 0) AS verdicts, COALESCE(SUM(signs_n), 0) AS signs FROM anchors WHERE status = 'confirmed'").first(),
    env.DB.prepare("SELECT COUNT(*) AS revealed, SUM(status = 'true') AS true_n, SUM(first = 1) AS first_n, MIN(anchor_id) AS first_anchor FROM seals WHERE verdict_id IS NOT NULL").first(),
    env.DB.prepare("SELECT SUM(baseline = 0) AS recorded, SUM(anchor_id IS NOT NULL) AS anchored FROM signs").first(),
  ]);
  return json({
    // Totals over every confirmed anchor, so the latest anchor (which may hold signs only) is not read as the whole record.
    totals: { anchors: t.anchors, seals: t.seals, verdicts: t.verdicts, signs: t.signs, signs_recorded: g.recorded ?? 0, signs_anchored: g.anchored ?? 0, signs_waiting: Math.max(0, (g.recorded ?? 0) - (g.anchored ?? 0)), sign_proof: '/v1/signs/{id}/proof', revealed_seals: s.revealed, true_seals: s.true_n ?? 0, first_seals: s.first_n ?? 0, first_seal_anchor: s.first_anchor, seals_list: '/v1/seals' },
    signer: signer(env), chain: 4663, pq: pq.ready(env),
    data_format: `0x${TAG} ("AUSPEX2") + root + sha256(sig_ml || sig_slh) + sha256(pk_ml || pk_slh), 32 bytes each`,
    tree: 'sha256, sorted pairs, odd node moves up; leaves = seal commits, then sha256(verdict statement), then sha256(sign text, AUSPEX-SIGN1)',
    contract: await contractOf(env),
    signs_contract: await signsOnchain.contractOf(env),
    keys: '/v1/pq',
    anchors: rows.map((a) => ({ ...a, data: dataOf(a) })),
  }, 200, 0);
}

export async function leaves(env, id, json) {
  const a = await env.DB.prepare('SELECT * FROM anchors WHERE id = ?').bind(id).first();
  if (!a) return json({ error: 'not_found' }, 404, 0);
  return json({ anchor: { ...a, data: dataOf(a) }, leaves: (await leavesOf(env, id)).map(({ i, ...x }) => x) }, 200, 30);
}
