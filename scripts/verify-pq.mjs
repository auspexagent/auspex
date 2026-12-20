// Independent check of Auspex post-quantum records. Uses @noble/post-quantum and node:crypto, and
// public/signcall.js to ask the AuspexSigns contract; none of the Worker code. Usage:
//   node scripts/verify-pq.mjs anchor <id> [base]
//   node scripts/verify-pq.mjs seal <commit> [base]
//   node scripts/verify-pq.mjs sign <id> [base]
import { createHash } from 'node:crypto';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';

const [what, id, base = 'https://auspexagent.com'] = process.argv.slice(2);
const get = async (p) => (await fetch(base + p)).json();
const b = (h) => Buffer.from(h, 'hex');
const sha = (...parts) => createHash('sha256').update(Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : p)))).digest('hex');
const pair = (x, y) => (x < y ? sha(b(x), b(y)) : sha(b(y), b(x)));
function root(leaves) {
  let cur = leaves;
  while (cur.length > 1) { const n = []; for (let i = 0; i < cur.length; i += 2) n.push(i + 1 < cur.length ? pair(cur[i], cur[i + 1]) : cur[i]); cur = n; }
  return cur[0];
}
const fold = (leaf, proof) => proof.reduce((h, s) => pair(h, s), leaf);
let bad = 0;
const ok = (label, v) => { console.log(`${v ? 'OK  ' : 'FAIL'} ${label}`); if (!v) bad++; };

const keys = await get('/v1/pq');
const pkMl = b(keys.ml_dsa_65.public_key), pkSlh = b(keys.slh_dsa_sha2_128s.public_key);
ok('key fingerprint = sha256(pk_ml || pk_slh)', sha(pkMl, pkSlh) === keys.fingerprint);

async function anchor(n, expectRoot) {
  const { anchor: a, leaves } = await get(`/v1/anchors/${n}`);
  const r = root(leaves.map((l) => l.hash));
  ok(`anchor ${n}: root rebuilt from ${leaves.length} leaves`, r === a.root);
  const signLeaves = leaves.filter((l) => l.type === 'sign');
  if (signLeaves.length) ok(`anchor ${n}: ${signLeaves.length} sign leaves = sha256 of their AUSPEX-SIGN1 text`, signLeaves.every((l) => l.text.startsWith('AUSPEX-SIGN1\n') && sha(l.text) === l.hash));
  if (expectRoot) ok(`anchor ${n}: proof folds to this root`, expectRoot === a.root);
  ok(`anchor ${n}: statement names the root`, a.statement?.includes(`\nroot=${a.root}\n`));
  ok(`anchor ${n}: ML-DSA-65 signature`, ml_dsa65.verify(b(a.sig_ml), Buffer.from(a.statement), pkMl));
  ok(`anchor ${n}: SLH-DSA-SHA2-128s signature`, slh_dsa_sha2_128s.verify(b(a.sig_slh), Buffer.from(a.statement), pkSlh));
  ok(`anchor ${n}: sigs_hash = sha256(sig_ml || sig_slh)`, sha(b(a.sig_ml), b(a.sig_slh)) === a.sigs_hash);
  ok(`anchor ${n}: key_fp matches /v1/pq`, a.key_fp === keys.fingerprint);
  if (a.tx_hash) {
    const r2 = await fetch('https://robinhood.drpc.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionByHash', params: [a.tx_hash] }) }).then((x) => x.json());
    ok(`anchor ${n}: transaction input on Robinhood Chain equals the data`, r2.result?.input?.toLowerCase() === a.data);
    if (a.contract) ok(`anchor ${n}: sent to the AuspexAnchors contract ${a.contract}`, r2.result?.to?.toLowerCase() === a.contract);
  } else console.log(`---- anchor ${n}: not on chain yet (${a.status}${a.note ? `, ${a.note}` : ''})`);
}

if (what === 'anchor') await anchor(id);
else if (what === 'seal') {
  const j = await get(`/v1/seals/${id}`);
  if (j.anchor) { ok('seal commit folds to its anchor root', fold(j.seal.commit_hash, j.anchor.proof) === j.anchor.root); await anchor(j.anchor.id); }
  else console.log('---- seal not anchored yet');
  if (j.verdict) {
    const v = j.verdict;
    ok('verdict hash = sha256(statement)', sha(v.statement) === v.hash);
    ok('verdict statement matches the seal', v.statement.includes(`commit=${j.seal.commit_hash}\n`) && v.statement.includes(`\nstatus=${j.seal.status}\n`) && v.statement.includes(`body_sha256=${sha(j.seal.body)}\n`));
    ok('verdict ML-DSA-65 signature', ml_dsa65.verify(b(v.sig_ml), Buffer.from(v.statement), pkMl));
    if (v.anchor) { ok('verdict folds to its anchor root', fold(v.hash, v.anchor.proof) === v.anchor.root); if (v.anchor.id !== j.anchor?.id) await anchor(v.anchor.id); }
    else console.log('---- verdict not anchored yet');
  }
  if (j.finder) {
    const f = await get(j.finder.key);
    ok('finder fingerprint = sha256(finder key)', sha(b(f.finder.pk)) === j.finder.fp);
    ok('finder fingerprint is inside the sealed body', JSON.parse(j.seal.body).finder === j.finder.fp);
    ok('finder ML-DSA-65 reveal signature', ml_dsa65.verify(b(j.finder.reveal_sig), Buffer.from(j.finder.reveal_message), b(f.finder.pk)));
  }
} else if (what === 'sign') {
  const j = await get(`/v1/signs/${id}/proof`);
  ok(`sign ${id}: leaf = sha256 of its AUSPEX-SIGN1 text`, j.text?.startsWith('AUSPEX-SIGN1\n') && sha(j.text) === j.leaf);
  ok(`sign ${id}: text names its source link`, j.text?.includes(`\nsource_url=${j.sign.source_url}\n`));
  if (j.anchor) { ok(`sign ${id}: leaf folds to anchor ${j.anchor.id} root`, fold(j.leaf, j.anchor.proof) === j.anchor.root); await anchor(j.anchor.id); }
  else { console.log(`---- sign ${id}: ${j.status}`); bad++; }
  if (j.onchain?.stored) {
    const { callVerify, changed } = await import('../public/signcall.js'); // site code, not the Worker's
    const call = (t) => callVerify('https://robinhood.drpc.org', j.onchain.contract, j.onchain.anchor_id, t, j.onchain.proof);
    ok(`sign ${id}: AuspexSigns on Robinhood Chain returns true for this text`, await call(j.text));
    ok(`sign ${id}: and false with one character changed`, !(await call(changed(j.text))));
  }
} else { console.log('usage: node scripts/verify-pq.mjs anchor <id> | seal <commit> | sign <id> [base]'); process.exit(2); }
console.log(bad ? `${bad} check(s) failed` : 'all checks passed');
process.exit(bad ? 1 : 0);
