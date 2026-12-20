import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { encodeFunctionData } from 'viem';
import { ABI, PER_RUN, proof, run, signsTree } from '../worker/signs-onchain.js';
import { BYTECODE } from '../contracts/signs-bytecode.js';
import { changed, encodeVerify } from '../public/signcall.js';

const sha = (t) => createHash('sha256').update(t).digest('hex');
const sign = (id) => ({ type: 'sign', sign_id: id, text: `AUSPEX-SIGN1\nid=${id}`, hash: sha(`AUSPEX-SIGN1\nid=${id}`) });
const seal = (n) => ({ type: 'seal', hash: sha(`seal ${n}`) });
const KEY = '0x' + '11'.repeat(32), C = '0x' + 'ab'.repeat(20);

function fake(anchors, vars = {}) {
  const meta = new Map(), chain = new Map(), calls = [];
  const env = { ANCHOR_KEY: KEY, ...vars, DB: { prepare: (q) => ({ bind: (...a) => ({
    first: async () => (meta.has(a[0]) ? { v: meta.get(a[0]) } : null),
    run: async () => { meta.set(a[0], a[1]); },
    all: async () => ({ results: anchors.filter((x) => x.id > a[0]).slice(0, a[1]) }),
  }), run: async () => { if (q.startsWith('DELETE')) meta.delete('signs_contract_tx'); } }) } };
  const clients = {
    pub: { readContract: async ({ args }) => chain.get(args[0]) ?? '0x' + '0'.repeat(64), waitForTransactionReceipt: async () => ({ status: 'success', contractAddress: C }) },
    wallet: { deployContract: async () => { calls.push('deploy'); return '0xd'; }, writeContract: async ({ args: [ids, roots] }) => { calls.push(ids.map(Number)); ids.forEach((id, i) => chain.set(id, roots[i])); return '0xt'; } },
  };
  return { env, meta, chain, calls, go: () => run(env, async (_, id) => anchors.find((a) => a.id === id).leaves, clients) };
}

test('off by default: no contract and no deploy flag means no call at all', async () => {
  const f = fake([{ id: 1, status: 'confirmed', leaves: [sign(1)] }]);
  assert.equal(await f.go(), null);
  assert.deepEqual([f.calls, f.meta.size], [[], 0]);
});

test('deploys once, then stores, then moves on only after reading the roots back', async () => {
  const f = fake([{ id: 1, status: 'confirmed', leaves: [seal(1)] }, { id: 2, status: 'confirmed', leaves: [seal(2), sign(1), sign(2)] }], { SIGNS_DEPLOY: '1' });
  assert.equal((await f.go()).stored, 1);
  assert.equal(f.meta.get('signs_contract'), C);
  assert.equal(f.meta.get('signs_stored_upto'), '1');
  assert.equal((await f.go()).stored, 0);
  assert.equal(f.meta.get('signs_stored_upto'), '2');
  assert.deepEqual(f.calls, ['deploy', [2]]);
});

test('waits at an unconfirmed anchor, passes a failed one, and caps a run', async () => {
  const f = fake([{ id: 1, status: 'failed' }, { id: 2, status: 'confirmed', leaves: [sign(1)] }, { id: 3, status: 'sent' }, { id: 4, status: 'confirmed', leaves: [sign(2)] }], { SIGNS_CONTRACT: C });
  await f.go(); await f.go();
  assert.deepEqual([f.calls, f.meta.get('signs_stored_upto')], [[[2]], '2']);
  const g = fake(Array.from({ length: PER_RUN + 5 }, (_, i) => ({ id: i + 1, status: 'confirmed', leaves: [sign(i + 1)] })), { SIGNS_CONTRACT: C });
  for (let i = 0; i < 4; i++) await g.go();
  assert.deepEqual([g.calls.map((c) => c.length), g.meta.get('signs_stored_upto')], [[PER_RUN, 5], String(PER_RUN + 5)]);
});

test('a stored root that differs from the record stops the run', async () => {
  const f = fake([{ id: 1, status: 'confirmed', leaves: [sign(1)] }], { SIGNS_CONTRACT: C });
  f.chain.set(1n, '0x' + 'ff'.repeat(32));
  await assert.rejects(f.go(), /differs/);
});

test('seals are not in the signs tree', async () => {
  assert.equal(await signsTree([seal(1)]), null);
  const leaves = [seal(1), sign(1), sign(2)];
  assert.deepEqual(await signsTree(leaves), await signsTree(leaves.slice(1)));
  const f = fake([], { SIGNS_CONTRACT: C });
  assert.deepEqual((await proof(f.env, leaves, 8, 2)).proof, [sign(1).hash]);
  assert.equal((await proof(f.env, leaves, 8, 2)).stored, false);
});

test('the browser encodes the call exactly as viem does', () => {
  for (const text of ['AUSPEX-SIGN1\nid=1\nnote=0x51c7…2a7f', 'x'.repeat(64), 'é'.repeat(33)]) for (const n of [0, 1, 11]) {
    const p = Array.from({ length: n }, (_, i) => sha(String(i)));
    assert.equal(encodeVerify(33, text, p), encodeFunctionData({ abi: ABI, functionName: 'verify', args: [33n, `0x${Buffer.from(text).toString('hex')}`, p.map((h) => `0x${h}`)] }));
    assert.notEqual(changed(text), text);
  }
});

test('the bytecode and verification input match the source file', () => {
  const j = JSON.parse(readFileSync(new URL('../contracts/AuspexSigns.json', import.meta.url)));
  assert.equal(j.bytecode, BYTECODE);
  assert.equal(j.input.sources['contracts/AuspexSigns.sol'].content, readFileSync(new URL('../contracts/AuspexSigns.sol', import.meta.url), 'utf8'));
});
