// sha256 Merkle tree used by the hourly anchors. Pairs are sorted before hashing, so an inclusion
// proof is a plain list of sibling hashes with no left/right flags. An odd node at the end of a
// level moves up unchanged. scripts/verify-pq.mjs and public/quantum.js rebuild the same tree
// independently; test/merkle.test.js keeps the three in step.

const bytes = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

export async function pair(a, b) {
  const [x, y] = a < b ? [a, b] : [b, a];
  const buf = new Uint8Array(64); buf.set(bytes(x)); buf.set(bytes(y), 32);
  return hex(await crypto.subtle.digest('SHA-256', buf));
}

// Levels from leaves to root.
export async function levels(leaves) {
  if (!leaves.length) throw new Error('a tree needs at least one leaf');
  const out = [leaves];
  while (out.at(-1).length > 1) {
    const cur = out.at(-1), next = [];
    for (let i = 0; i < cur.length; i += 2) next.push(i + 1 < cur.length ? await pair(cur[i], cur[i + 1]) : cur[i]);
    out.push(next);
  }
  return out;
}

export async function proofFor(leaves, index) {
  if (!Number.isInteger(index) || index < 0 || index >= leaves.length) throw new RangeError(`leaf ${index} out of range`);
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

// Walk a proof from a leaf up to the root it implies.
export async function fold(leaf, proof) {
  let h = leaf;
  for (const s of proof) h = await pair(h, s);
  return h;
}
