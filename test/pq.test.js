import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';
import * as pq from '../worker/pq.js';

// Test-only seed. Production keys come from the PQ_SEED secret (scripts/set-pq-key.mjs).
const env = { PQ_SEED: 'a5'.repeat(32) };
const other = { PQ_SEED: '5a'.repeat(32) };
const enc = (s) => new TextEncoder().encode(s);

test('no seed, no keys', () => {
  assert.equal(pq.ready({}), false);
  assert.equal(pq.ready({ PQ_SEED: 'not-hex' }), false);
  assert.equal(pq.signMl({}, 'x'), null);
  assert.equal(pq.publicKeys({}), null);
});

test('keys are deterministic per seed and differ across seeds', () => {
  const a = pq.publicKeys(env), b = pq.publicKeys(env), c = pq.publicKeys(other);
  assert.deepEqual(a, b);
  assert.notEqual(a.ml, c.ml);
  assert.notEqual(a.slh, c.slh);
  assert.equal(a.ml.length, 1952 * 2, 'ML-DSA-65 public key is 1952 bytes');
  assert.equal(a.slh.length, 32 * 2, 'SLH-DSA-SHA2-128s public key is 32 bytes');
  assert.equal(a.fp, pq.sha(Uint8Array.from([...pq.bytes(a.ml), ...pq.bytes(a.slh)])));
});

test('verdict statement is signed with ML-DSA-65 and checks against the public key', () => {
  const statement = pq.verdictText({
    commit_hash: 'ab'.repeat(32), sealed_at: '2026-12-01T00:00:00.000Z', revealed_at: '2026-12-02T00:00:00.000Z',
    body_sha256: 'cd'.repeat(32), kind: 'registry', ref: 'commit:0123abc', status: 'true', new_to_auspex: 1, signed_at: '2026-12-02T00:00:01.000Z',
  });
  assert.match(statement, /^AUSPEX-PQ1 verdict\ncommit=(ab){32}\n/);
  assert.match(statement, /\nfinder=-\n/);
  const sig = pq.signMl(env, statement);
  assert.equal(sig.length, pq.ML_SIG_HEX);
  const pk = pq.bytes(pq.publicKeys(env).ml);
  assert.ok(ml_dsa65.verify(pq.bytes(sig), enc(statement), pk));
  assert.ok(!ml_dsa65.verify(pq.bytes(sig), enc(statement.replace('status=true', 'status=false')), pk), 'a changed verdict fails');
  assert.ok(!ml_dsa65.verify(pq.bytes(sig), enc(statement), pq.bytes(pq.publicKeys(other).ml)), 'another key fails');
});

test('anchor statement carries both signatures, their hash and the key fingerprint', () => {
  const text = pq.anchorText({ id: 7, root: 'ef'.repeat(32), seals_n: 2, verdicts_n: 1, first_at: 'a', last_at: 'b', created_at: 'c' });
  assert.match(text, /\nchain=4663\n/);
  const s = pq.signBoth(env, text);
  const keys = pq.publicKeys(env);
  assert.ok(ml_dsa65.verify(pq.bytes(s.sig_ml), enc(text), pq.bytes(keys.ml)));
  assert.ok(slh_dsa_sha2_128s.verify(pq.bytes(s.sig_slh), enc(text), pq.bytes(keys.slh)));
  assert.equal(s.sigs_hash, pq.sha(Uint8Array.from([...pq.bytes(s.sig_ml), ...pq.bytes(s.sig_slh)])));
  assert.equal(s.key_fp, keys.fp);
});

test('finder reveal signatures: only the right key and message pass', () => {
  const finder = ml_dsa65.keygen(new Uint8Array(32).fill(7));
  const msg = pq.revealMessage('12'.repeat(32));
  const sig = pq.hex(ml_dsa65.sign(enc(msg), finder.secretKey));
  const pk = pq.hex(finder.publicKey);
  assert.equal(pk.length, pq.FINDER_PK_HEX);
  assert.ok(pq.verifyFinder(pk, sig, msg));
  assert.ok(!pq.verifyFinder(pk, sig, pq.revealMessage('34'.repeat(32))));
  assert.equal(pq.verifyFinder('zz', sig, msg), false, 'malformed key returns false, never throws');
});
