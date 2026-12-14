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
  assert.match(v.detail, /3\.5 h after the seal/); assert.equal(v.lead_s, 12600);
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
  assert.equal(r.on, false, 'no pool set'); assert.equal(r.amount, 50000); assert.equal(r.weekly_cap, 5);
});

test('call_merge MCP tool posts to /v1/calls and is not read-only', () => {
  const t = TOOLS.find((x) => x.name === 'call_merge');
  assert.deepEqual(t.path({ url: 'https://github.com/BitGo/BitGoJS/pull/1' }), { post: '/v1/calls', body: { url: 'https://github.com/BitGo/BitGoJS/pull/1', note: '' } });
  assert.equal(t.annotations.readOnlyHint, false);
});

import { qualifies } from '../worker/seals.js';

test('reward needs pool, an hour of lead for merge calls, and a new find for registry seals', () => {
  assert.equal(rewardRule({ REWARD_FIRST: '1000000', REWARD_POOL: '0' }).on, false, 'no pool, no reward');
  const r = rewardRule({ REWARD_FIRST: '1000000', REWARD_POOL: '1000000', REWARD_WEEKLY_CAP: '5' });
  assert.equal(r.on, true);
  const base = { sealed_at: '2026-12-11T00:00:00.000Z', status: 'true', first: 1, account_id: 7 };
  assert.equal(qualifies(r, { ...base, kind: 'merge', lead_s: 3600 }), true);
  assert.equal(qualifies(r, { ...base, kind: 'merge', lead_s: 600 }), false);
  assert.equal(qualifies(r, { ...base, kind: 'registry', new_to_auspex: 1 }), true);
  assert.equal(qualifies(r, { ...base, kind: 'registry', new_to_auspex: 0 }), false);
  assert.equal(qualifies(r, { ...base, kind: 'merge', lead_s: 9999, account_id: null }), false);
  assert.equal(qualifies(r, { ...base, kind: 'merge', lead_s: 9999, first: 0 }), false);
});

import { CUP, cupState, cupPlaces } from '../worker/seals.js';

test('First Find Cup: window, one place per account, judged order, hold and payment', () => {
  assert.equal(cupState(CUP, '2026-12-09T23:59:59.000Z'), 'upcoming');
  assert.equal(cupState(CUP, CUP.opens), 'open');
  assert.equal(cupState(CUP, CUP.closes), 'closed');
  const row = (o) => ({ status: 'true', first: 1, new_to_auspex: 1, kind: 'registry', lead_s: null, address: '0x' + 'ab'.repeat(20), ref: 'r', commit_hash: 'c', ...o });
  const rows = [
    row({ account_id: 1, sealed_at: '2026-12-11T00:00:00.000Z', judged_at: '2026-12-11T00:00:01.000Z' }),
    row({ account_id: 1, sealed_at: '2026-12-11T01:00:00.000Z', judged_at: '2026-12-11T01:00:01.000Z' }), // same account: no second place
    row({ account_id: 2, kind: 'merge', lead_s: 600, sealed_at: '2026-12-12T00:00:00.000Z', judged_at: '2026-12-12T02:00:00.000Z' }), // under an hour
    row({ account_id: 3, new_to_auspex: 0, sealed_at: '2026-12-12T00:00:00.000Z', judged_at: '2026-12-12T00:00:01.000Z' }), // Auspex had it
    row({ account_id: 4, sealed_at: '2026-12-09T00:00:00.000Z', judged_at: '2026-12-10T01:00:00.000Z' }), // sealed before the cup
    row({ account_id: 5, kind: 'merge', lead_s: 7200, sealed_at: '2026-12-10T00:00:00.000Z', judged_at: '2026-12-13T00:00:00.000Z' }),
    row({ account_id: 6, kind: 'wallet', sealed_at: '2026-12-10T00:00:00.000Z', judged_at: '2026-12-10T00:00:01.000Z' }), // kind not in the cup
    row({ account_id: 7, sealed_at: '2026-12-14T00:00:00.000Z', judged_at: '2026-12-14T00:00:01.000Z' }),
    row({ account_id: 8, sealed_at: '2026-12-15T00:00:00.000Z', judged_at: '2026-12-15T00:00:01.000Z' }), // fourth: no place left
  ];
  const p = cupPlaces(CUP, rows, { 1: '0x' + '1'.repeat(64) }, '2026-12-15T12:00:00.000Z', { c: '2026-12-15T00:00:00.000Z' });
  assert.deepEqual(p.map((x) => x.prize), [2000000, 1000000, 500000]);
  assert.deepEqual(p.map((x) => x.judged_at), ['2026-12-11T00:00:01.000Z', '2026-12-13T00:00:00.000Z', '2026-12-14T00:00:01.000Z']);
  assert.deepEqual(p.map((x) => x.status), ['paid', 'owed', 'holding']);
  assert.equal(CUP.prizes.reduce((a, b) => a + b, 0), 3500000);
});
