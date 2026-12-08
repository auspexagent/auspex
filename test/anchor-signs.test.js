import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { signText, dataOf } from '../worker/anchor.js';
import { anchorText } from '../worker/pq.js';

const row = { id: 1023, kind: 'proposed', at: '2026-07-27T09:26:00Z', token_key: 'hoodeth:cashcat', ticker: '', ref: '#9871', source_url: 'https://github.com/BitGo/BitGoJS/pull/9871', note: 'feat(statics): onboard tokens' };

test('a sign leaf is sha256 of one fixed text', () => {
  const t = signText(row);
  assert.ok(t.startsWith('AUSPEX-SIGN1\nid=1023\nkind=proposed\n'));
  assert.equal(signText({ ...row }), t);
  assert.notEqual(signText({ ...row, note: 'changed' }), t);
  assert.match(createHash('sha256').update(t).digest('hex'), /^[0-9a-f]{64}$/);
});

test('older anchors keep their statement; new ones name the sign count', () => {
  const a = { id: 1, root: 'aa', seals_n: 1, verdicts_n: 1, first_at: 'x', last_at: 'y', created_at: 'z' };
  assert.ok(!anchorText(a).includes('signs='));
  assert.ok(anchorText({ ...a, signs_n: 5 }).includes('\nverdicts=1\nsigns=5\n'));
});

test('anchor data: self-transaction tag before the contract, anchor() call after', () => {
  const a = { id: 2, root: '1'.repeat(64), sigs_hash: '2'.repeat(64), key_fp: '3'.repeat(64) };
  assert.equal(dataOf(a), `0x41555350455832${a.root}${a.sigs_hash}${a.key_fp}`);
  const c = dataOf({ ...a, contract: '0x' + 'a'.repeat(40) });
  assert.equal(c.length, 2 + 8 + 64 * 4);
  assert.ok(c.endsWith(a.root + a.sigs_hash + a.key_fp));
  assert.equal(c.slice(10, 74), '0'.repeat(63) + '2');
  assert.equal(dataOf({ ...a, sigs_hash: null }), null);
});
