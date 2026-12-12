import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toSign, amount, firstBlock, run, TYPES } from '../worker/hoodlock.js';

const [LOCKED, BURNED, VESTED] = Object.values(TYPES).map((t) => t.event);
const pad = (x) => BigInt(x).toString(16).padStart(64, '0');
const addr = (a) => `0x${a.slice(2).padStart(64, '0')}`;
const GME = '0x00000000000000000000000000000000000000aa';
const tokens = new Map([[GME, { key: 'hoodeth:gme', symbol: 'GME', decimals: 18 }]]);
const E18 = 10n ** 18n;

test('amount: whole tokens with up to 2 decimals', () => {
  assert.equal(amount(1250000n * E18, 18), '1,250,000');
  assert.equal(amount(E18 / 2n, 18), '0.5');
  assert.equal(amount(1234n, 2), '12.34');
});

test('toSign: a lock on a tracked token links to its HoodLock proof page', () => {
  const log = { address: '0xD0F7D8C6E9F6D80C297BEBE4F7FD1B9C8125C32F', topics: [LOCKED, `0x${pad(551)}`, addr('0x01'), addr(GME)], data: `0x${pad(1000n * E18)}${pad(1798761600)}`, transactionHash: '0xabcdef1234567890' };
  const s = toSign(log, tokens, '2026-12-01T00:00:00.000Z');
  assert.deepEqual(s, { kind: 'lock', token_key: 'hoodeth:gme', at: '2026-12-01T00:00:00.000Z', source_url: 'https://hoodlock.tech/proof/lock/551', ref: 'tx 0xabcdef12', note: 'HoodLock lock #551: 1,000 GME locked until 2027-01-01 UTC', uniq: 'lock:551' });
});

test('toSign: burn and vesting; untracked tokens and other contracts are skipped', () => {
  const burn = { address: '0x6bf43ca706faa8ea46803299c191484e82280652', topics: [BURNED, `0x${pad(7)}`, addr("0x02"), addr(GME)], data: `0x${pad(5n * E18)}`, transactionHash: '0x11' };
  assert.equal(toSign(burn, tokens, 'x').note, 'HoodLock burn #7: 5 GME sent to the dead address');
  const vest = { address: '0x910e19bcC4bce46999994Ed7297E0Fc4431ec72E', topics: [VESTED, `0x${pad(1)}`, addr(GME), addr('0x03')], data: `0x${pad('0x04')}${pad(100n * E18)}${pad(1798761600)}${pad(1798761600)}${pad(1830297600)}`, transactionHash: '0x22' };
  const v = toSign(vest, tokens, 'x');
  assert.equal(v.source_url, 'https://hoodlock.tech/proof/vesting/1');
  assert.match(v.note, /100 GME vesting from 2027-01-01 to 2028-01-01 UTC/);
  assert.equal(toSign({ ...burn, topics: [BURNED, pad(7), addr('0x02'), addr('0xbb')] }, tokens, 'x'), null);
  assert.equal(toSign({ ...burn, address: '0x0000000000000000000000000000000000000001' }, tokens, 'x'), null);
});

test('firstBlock: the first block where the running total passed the id', async () => {
  const totals = [0, 0, 1, 1, 3, 3, 4];
  assert.equal(await firstBlock(0, 0, 6, async (b) => totals[b]), 2);
  assert.equal(await firstBlock(1, 0, 6, async (b) => totals[b]), 4);
  assert.equal(await firstBlock(3, 0, 6, async (b) => totals[b]), 6);
});

test('run: dates tracked records only, then keeps its cursor', async () => {
  const GMEW = GME.slice(2).padStart(64, '0'), OTHER = '0'.repeat(63) + 'b';
  const lockTok = [OTHER, GMEW, OTHER]; // ids 0..2 on the locker; only id 1 is a tracked token
  const D = TYPES.lock.deploy;
  const totalAt = (b) => (b < D + 10 ? 0 : b < D + 20 ? 1 : b < D + 30 ? 2 : 3);
  const rpc = {
    head: async () => D + 40,
    read: async (to, data, b) => `0x${(to === TYPES.lock.contract ? totalAt(b) : 0).toString(16).padStart(64, '0')}`,
    multicall: async (calls) => calls.map((c) => `0x${'0'.repeat(64)}${lockTok[parseInt(c.data.slice(10), 16)]}`),
    logs: async (f) => [{ address: TYPES.lock.contract, topics: [LOCKED, f.topics[1], addr('0x01'), addr(GME)], data: `0x${pad(2n * E18)}${pad(1798761600)}`, transactionHash: '0xfeed000000' }],
    time: async (b) => `block-${b - D}`,
  };
  let meta = null; const rows = [];
  const DB = { prepare(sql) { return { sql, bind(...a) { this.a = a; return this; }, first: async () => (meta ? { v: meta } : null), all: async () => ({ results: [{ key: 'hoodeth:gme', symbol: 'GME', address: GME, decimals: 18 }] }) }; },
    batch: async (st) => st.forEach((s) => (s.sql.includes('signs') ? rows.push(s.a) : (meta = s.a[0]))) };
  const r = await run({ DB }, { rpc });
  assert.equal(r.signs, 1);
  assert.deepEqual(rows[0], ['lock', 'hoodeth:gme', 'block-20', 'https://hoodlock.tech/proof/lock/1', 'tx 0xfeed0000', 'HoodLock lock #1: 2 GME locked until 2027-01-01 UTC', 'lock:1']);
  assert.equal(JSON.parse(meta).lock, 3);
  assert.equal((await run({ DB }, { rpc })).signs, 0);
});
