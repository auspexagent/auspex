import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeMerge, proofOf } from '../worker/seals.js';

const PATH = 'modules/statics/src/coins/hoodethTokens.ts';
const files = [{ filename: PATH }];
const sealed = '2026-12-09T10:00:00Z';

test('merge call needs a BitGoJS pull request link', () => {
  assert.deepEqual(proofOf('merge', 'https://github.com/BitGo/BitGoJS/pull/10172'), { type: 'pull', id: '10172' });
  assert.ok(proofOf('merge', 'https://github.com/BitGo/BitGoJS/commit/abc1234').err);
});

test('merged after the seal is true, with the lead time', () => {
  const v = judgeMerge({ number: 1, state: 'closed', merged_at: '2026-12-09T13:30:00Z' }, files, sealed);
  assert.equal(v.status, 'true');
  assert.equal(v.ref, 'merge:1');
  assert.match(v.detail, /3\.5 h after the seal/);
});

test('sealed after the merge is false', () => {
  assert.equal(judgeMerge({ number: 1, state: 'closed', merged_at: '2026-12-09T09:00:00Z' }, files, sealed).status, 'false');
});

test('open stays in review, closed unmerged is false, other files are false', () => {
  assert.equal(judgeMerge({ number: 1, state: 'open', merged_at: null }, files, sealed).status, 'review');
  assert.equal(judgeMerge({ number: 1, state: 'closed', merged_at: null }, files, sealed).status, 'false');
  assert.equal(judgeMerge({ number: 1, state: 'closed', merged_at: '2026-12-09T13:00:00Z' }, [{ filename: 'README.md' }], sealed).status, 'false');
});
