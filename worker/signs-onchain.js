// The on-chain sign check. After an anchor is confirmed, the root over its signs alone goes into the AuspexSigns
// contract (contracts/AuspexSigns.sol), so a contract or an agent can check a sign with one call. Off until
// SIGNS_CONTRACT names the contract, or SIGNS_DEPLOY = "1" lets the Worker deploy it once from the anchor wallet.
import { createPublicClient, createWalletClient, defineChain, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { proofFor } from './merkle.js';
import { BYTECODE } from '../contracts/signs-bytecode.js';

const RPC = 'https://robinhood.drpc.org';
const chain = defineChain({ id: 4663, name: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
export const PER_RUN = 25; // anchors per run; the first runs also store the older ones
export const ABI = [
  { type: 'function', name: 'store', stateMutability: 'nonpayable', inputs: [{ name: 'anchorIds', type: 'uint256[]' }, { name: 'roots', type: 'bytes32[]' }], outputs: [] },
  { type: 'function', name: 'signsRoot', stateMutability: 'view', inputs: [{ name: 'anchorId', type: 'uint256' }], outputs: [{ type: 'bytes32' }] },
  { type: 'function', name: 'signer', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'verify', stateMutability: 'view', inputs: [{ name: 'anchorId', type: 'uint256' }, { name: 'text', type: 'bytes' }, { name: 'proof', type: 'bytes32[]' }], outputs: [{ type: 'bool' }] },
];

const meta = async (env, k) => (await env.DB.prepare('SELECT v FROM meta WHERE k = ?').bind(k).first())?.v ?? null;
const setMeta = (env, k, v) => env.DB.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').bind(k, String(v)).run();

export async function contractOf(env) {
  if (/^0x[0-9a-fA-F]{40}$/.test(env.SIGNS_CONTRACT ?? '')) return env.SIGNS_CONTRACT.toLowerCase();
  return meta(env, 'signs_contract');
}

/** Root and proof over the signs of one anchor, in leaf order. `leaves` as served at /v1/anchors/{id}. */
export async function signsTree(leaves, signId) {
  const signs = leaves.filter((l) => l.type === 'sign');
  if (!signs.length) return null;
  return proofFor(signs.map((l) => l.hash), signId == null ? 0 : signs.findIndex((l) => l.sign_id === signId));
}

// One-time deploy. The transaction hash is saved first, so a run that ends before the receipt arrives is finished by the next.
async function deploy(env, pub, wallet) {
  let tx = await meta(env, 'signs_contract_tx');
  if (!tx) await setMeta(env, 'signs_contract_tx', tx = await wallet.deployContract({ abi: ABI, bytecode: BYTECODE }));
  const r = await pub.waitForTransactionReceipt({ hash: tx, timeout: 20_000 });
  if (r.status !== 'success') { await env.DB.prepare("DELETE FROM meta WHERE k = 'signs_contract_tx'").run(); return null; }
  await setMeta(env, 'signs_contract', r.contractAddress.toLowerCase());
  return r.contractAddress.toLowerCase();
}

/**
 * Stores the roots the contract does not have yet, oldest anchor first. The chain is the record of what is stored:
 * `signs_stored_upto` moves only past anchors whose root was read back from the contract. Stops at an anchor that is
 * not confirmed yet, so none is skipped. `clients` is for tests.
 */
export async function run(env, leavesOf, clients) {
  if (!env.ANCHOR_KEY) return null;
  let address = await contractOf(env);
  if (!address && env.SIGNS_DEPLOY !== '1') return null;
  const pub = clients?.pub ?? createPublicClient({ chain, transport: http(RPC) });
  const wallet = clients?.wallet ?? createWalletClient({ account: privateKeyToAccount(env.ANCHOR_KEY), chain, transport: http(RPC) });
  if (!address && !(address = await deploy(env, pub, wallet))) return null;

  let upto = Number((await meta(env, 'signs_stored_upto')) ?? 0);
  const before = upto, ids = [], roots = [];
  const rows = (await env.DB.prepare('SELECT id, status FROM anchors WHERE id > ? ORDER BY id LIMIT ?').bind(upto, PER_RUN).all()).results;
  for (const a of rows) {
    if (a.status !== 'confirmed' && a.status !== 'failed') break;
    const t = a.status === 'confirmed' ? await signsTree(await leavesOf(env, a.id)) : null;
    if (t) {
      const on = await pub.readContract({ address, abi: ABI, functionName: 'signsRoot', args: [BigInt(a.id)] });
      if (/^0x0+$/.test(on)) { ids.push(BigInt(a.id)); roots.push(`0x${t.root}`); continue; }
      if (on.toLowerCase() !== `0x${t.root}`) throw new Error(`anchor ${a.id}: the stored signs root differs from the record`);
    }
    if (!ids.length) upto = a.id;
  }
  if (upto !== before) await setMeta(env, 'signs_stored_upto', upto);
  if (!ids.length) return { stored: 0, upto };
  const tx = await wallet.writeContract({ address, abi: ABI, functionName: 'store', args: [ids, roots] });
  return { stored: ids.length, upto, tx };
}

/** What a caller needs to check one sign on chain; null while there is no contract. */
export async function proof(env, leaves, anchorId, signId) {
  const contract = await contractOf(env);
  if (!contract) return null;
  const t = await signsTree(leaves, signId);
  return { contract, chain: 4663, function: 'verify(uint256 anchorId, bytes text, bytes32[] proof)', anchor_id: anchorId, signs_root: t.root, proof: t.proof, stored: anchorId <= Number((await meta(env, 'signs_stored_upto')) ?? 0) };
}
