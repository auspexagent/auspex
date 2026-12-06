import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { pair, proofFor, fold, levels } from '../worker/merkle.js';

const leaf = (s) => createHash('sha256').update(s).digest('hex');
const leaves = (n) => Array.from({ length: n }, (_, i) => leaf(`leaf-${i}`));

// Second, independent implementation with node:crypto, the same way scripts/verify-pq.mjs builds it.
const nodePair = (x, y) => {
  const [a, b] = x < y ? [x, y] : [y, x];
  return createHash('sha256').update(Buffer.concat([Buffer.from(a, 'hex'), Buffer.from(b, 'hex')])).digest('hex');
};
const nodeRoot = (ls) => {
  let cur = ls;
  while (cur.length > 1) { const n = []; for (let i = 0; i < cur.length; i += 2) n.push(i + 1 < cur.length ? nodePair(cur[i], cur[i + 1]) : cur[i]); cur = n; }
  return cur[0];
};

test('pair is order-independent', async () => {
  const [a, b] = leaves(2);
  assert.equal(await pair(a, b), await pair(b, a));
  assert.equal(await pair(a, b), nodePair(a, b));
});

test('a single leaf is its own root with an empty proof', async () => {
  const [a] = leaves(1);
  assert.deepEqual(await proofFor([a], 0), { root: a, proof: [] });
});

for (const n of [2, 3, 5, 8, 13, 100]) {
  test(`every leaf of a ${n}-leaf tree folds to the root`, async () => {
    const ls = leaves(n);
    const expected = nodeRoot(ls);
    for (let i = 0; i < n; i++) {
      const { root, proof } = await proofFor(ls, i);
      assert.equal(root, expected);
      assert.equal(await fold(ls[i], proof), expected, `leaf ${i}`);
    }
  });
}

test('an odd node moves up unchanged', async () => {
  const ls = leaves(3);
  const L = await levels(ls);
  assert.equal(L[1][1], ls[2]);
});

test('a proof does not fold a different leaf to the root', async () => {
  const ls = leaves(8);
  const { root, proof } = await proofFor(ls, 3);
  assert.notEqual(await fold(leaf('not in the tree'), proof), root);
  assert.notEqual(await fold(ls[4], proof), root);
});

test('bad input is refused', async () => {
  await assert.rejects(() => levels([]));
  await assert.rejects(() => proofFor(leaves(4), 4), RangeError);
  await assert.rejects(() => proofFor(leaves(4), -1), RangeError);
});
