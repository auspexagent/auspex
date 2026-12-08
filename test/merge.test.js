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

import { rewardRule } from '../worker/seals.js';
import { TOOLS } from '../worker/mcp.js';

test('rewards are off until REWARD_FIRST is above 0', () => {
  assert.equal(rewardRule({}).on, false);
  assert.equal(rewardRule({ REWARD_FIRST: '0' }).on, false);
  const r = rewardRule({ REWARD_FIRST: '50000', REWARD_WEEKLY_CAP: '5' });
  assert.equal(r.on, true); assert.equal(r.amount, 50000); assert.equal(r.weekly_cap, 5);
});

test('call_merge MCP tool posts to /v1/calls and is not read-only', () => {
  const t = TOOLS.find((x) => x.name === 'call_merge');
  assert.deepEqual(t.path({ url: 'https://github.com/BitGo/BitGoJS/pull/1' }), { post: '/v1/calls', body: { url: 'https://github.com/BitGo/BitGoJS/pull/1', note: '' } });
  assert.equal(t.annotations.readOnlyHint, false);
});
