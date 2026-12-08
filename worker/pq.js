// Post-quantum signing for Auspex. Two schemes from different math families (hybrid):
//   ML-DSA-65 (FIPS 204, lattice) signs every verdict at reveal time and every anchor;
//   SLH-DSA-SHA2-128s (FIPS 205, hash-based only) also signs every anchor. Its signing takes
//   about 1.4 s, so it only runs in the hourly cron, never on a request.
// Both key pairs come from one 32-byte secret, PQ_SEED, so rotating means one secret.
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';

const enc = new TextEncoder();
export const bytes = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));
export const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
export const sha = (u8) => hex(sha256(u8));
export const shaText = (s) => sha(enc.encode(s));

export const ALG = { ml: 'ML-DSA-65 (FIPS 204)', slh: 'SLH-DSA-SHA2-128s (FIPS 205)' };

let ml = null, slh = null, seedSeen = null;
function load(env, needSlh) {
  if (!/^[0-9a-f]{64}$/.test(env.PQ_SEED || '')) return false;
  if (seedSeen !== env.PQ_SEED) { ml = slh = null; seedSeen = env.PQ_SEED; }
  const seed = bytes(env.PQ_SEED);
  if (!ml) ml = ml_dsa65.keygen(sha256(cat(enc.encode('auspex-pq/ml-dsa-65/'), seed)));
  if (needSlh && !slh) slh = slh_dsa_sha2_128s.keygen(sha512(cat(enc.encode('auspex-pq/slh-dsa-sha2-128s/'), seed)).slice(0, 48));
  return true;
}

export const ready = (env) => load(env, false);

export function publicKeys(env) {
  if (!load(env, true)) return null;
  return { ml: hex(ml.publicKey), slh: hex(slh.publicKey), fp: sha(cat(ml.publicKey, slh.publicKey)) };
}

export function signMl(env, text) {
  if (!load(env, false)) return null;
  return hex(ml_dsa65.sign(enc.encode(text), ml.secretKey));
}

export function signBoth(env, text) {
  if (!load(env, true)) return null;
  const m = enc.encode(text);
  const a = ml_dsa65.sign(m, ml.secretKey);
  const b = slh_dsa_sha2_128s.sign(m, slh.secretKey);
  return { sig_ml: hex(a), sig_slh: hex(b), sigs_hash: sha(cat(a, b)), key_fp: sha(cat(ml.publicKey, slh.publicKey)) };
}

// Finder keys (Q2): ML-DSA-65 only, made in the finder's browser.
export const revealMessage = (commit) => `AUSPEX-PQ1 reveal\ncommit=${commit}`;
export function verifyFinder(pkHex, sigHex, text) {
  try { return ml_dsa65.verify(bytes(sigHex), enc.encode(text), bytes(pkHex)); } catch { return false; }
}
export const FINDER_PK_HEX = 1952 * 2;
export const ML_SIG_HEX = 3309 * 2;

export const verdictText = (v) => [
  'AUSPEX-PQ1 verdict',
  `commit=${v.commit_hash}`,
  `sealed_at=${v.sealed_at}`,
  `revealed_at=${v.revealed_at}`,
  `body_sha256=${v.body_sha256}`,
  `kind=${v.kind}`,
  `ref=${v.ref ?? '-'}`,
  `status=${v.status}`,
  `new_to_auspex=${v.new_to_auspex ? 1 : 0}`,
  `finder=${v.finder ?? '-'}`,
  `signed_at=${v.signed_at}`,
].join('\n');

export const anchorText = (a) => [
  'AUSPEX-PQ1 anchor',
  `id=${a.id}`,
  'chain=4663',
  `root=${a.root}`,
  `seals=${a.seals_n}`,
  `verdicts=${a.verdicts_n}`,
  ...(a.signs_n != null ? [`signs=${a.signs_n}`] : []),
  `first_at=${a.first_at}`,
  `last_at=${a.last_at}`,
  `created_at=${a.created_at}`,
].join('\n');
