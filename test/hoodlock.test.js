import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toSign, amount, firstBlock, dateAll, symbolOf, run, TYPES } from '../worker/hoodlock.js';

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
  assert.deepEqual(s, { kind: 'lock', token_key: 'hoodeth:gme', ticker: '', at: '2026-12-01T00:00:00.000Z', source_url: 'https://hoodlock.tech/proof/lock/551', ref: 'tx 0xabcdef12', note: 'HoodLock lock #551: 1,000 GME locked until 2027-01-01 UTC', uniq: 'lock:551' });
});

test('toSign: burn and vesting; untracked tokens and other contracts are skipped', () => {
  const burn = { address: '0x6bf43ca706faa8ea46803299c191484e82280652', topics: [BURNED, `0x${pad(7)}`, addr("0x02"), addr(GME)], data: `0x${pad(5n * E18)}`, transactionHash: '0x11' };
  assert.equal(toSign(burn, tokens, 'x').note, 'HoodLock burn #7: 5 GME sent to the dead address');
  const vest = { address: '0x910e19bcC4bce46999994Ed7297E0Fc4431ec72E', topics: [VESTED, `0x${pad(1)}`, addr(GME), addr('0x03')], data: `0x${pad('0x04')}${pad(100n * E18)}${pad(1798761600)}${pad(1798761600)}${pad(1830297600)}`, transactionHash: '0x22' };
  const v = toSign(vest, tokens, 'x');
  assert.equal(v.source_url, 'https://hoodlock.tech/proof/vesting/1');
  assert.match(v.note, /100 GME vesting from 2027-01-01 to 2028-01-01 UTC/);
  const other = toSign({ ...burn, topics: [BURNED, `0x${pad(7)}`, addr('0x02'), addr('0x00000000000000000000000000000000000000bb')] }, tokens, 'x', new Map([['0x00000000000000000000000000000000000000bb', { symbol: 'GME', decimals: 18 }]]));
  assert.equal(other.token_key, '');
  assert.equal(other.ticker, 'GME');
  assert.equal(other.note, 'HoodLock burn #7: 5 GME (0x0000…00bb) sent to the dead address');
  assert.equal(toSign({ ...burn, address: '0x0000000000000000000000000000000000000001' }, tokens, 'x'), null);
});

test('firstBlock: the first block where the running total passed the id', async () => {
  const totals = [0, 0, 1, 1, 3, 3, 4];
  assert.equal(await firstBlock(0, 0, 6, async (b) => totals[b]), 2);
  assert.equal(await firstBlock(1, 0, 6, async (b) => totals[b]), 4);
  assert.equal(await firstBlock(3, 0, 6, async (b) => totals[b]), 6);
});

test('dateAll: dates a run of ids with shared reads, and stops on budget as a prefix', async () => {
  const created = [3, 3, 9, 14, 30]; // id i was created in block created[i]
  const count = async (b) => created.filter((c) => c <= b).length;
  const all = await dateAll([0, 1, 2, 3, 4], 0, 40, count, { left: 99 });
  assert.deepEqual([...all], [[0, 3], [1, 3], [2, 9], [3, 14], [4, 30]]);
  const part = await dateAll([0, 1, 2, 3, 4], 0, 40, count, { left: 5 });
  assert.deepEqual([...part.keys()], [0, 1]);
  const failing = { left: 99 };
  const none = await dateAll([0], 0, 40, async () => { throw new Error('rpc 429'); }, failing);
  assert.equal(none.size, 0);
  assert.match(failing.err, /429/);
});

test('symbolOf: string and bytes32 symbols, printable only', () => {
  const str = (t) => `0x${pad(32)}${pad(t.length)}${Buffer.from(t).toString('hex').padEnd(64, '0')}`;
  assert.equal(symbolOf(str('PEPE')), 'PEPE');
  assert.equal(symbolOf(`0x${Buffer.from('MKR').toString('hex').padEnd(64, '0')}`), 'MKR');
  assert.equal(symbolOf(str('A\u0000B')), 'AB');
  assert.equal(symbolOf('0x'), '');
});

test('run: every record becomes a sign; registry tokens keep their key, others their address', async () => {
  const D = TYPES.lock.deploy;
  const OTHER = '0x00000000000000000000000000000000000000bb';
  const created = [D + 10, D + 20]; // lock 0 on an outside token, lock 1 on GME
  const rpc = {
    head: async () => D + 40,
    read: async (to, _data, b) => `0x${(to === TYPES.lock.contract ? created.filter((c) => c <= b).length : 0).toString(16).padStart(64, '0')}`,
    logs: async (f) => { const id = created.indexOf(parseInt(f.fromBlock, 16)); return [{ address: TYPES.lock.contract, topics: [LOCKED, `0x${pad(id)}`, addr('0x01'), addr(id ? GME : OTHER)], data: `0x${pad(2n * E18)}${pad(1798761600)}`, transactionHash: '0xfeed000000' }]; },
    time: async (b) => `block-${b - D}`,
    multicall: async () => [`0x${pad(32)}${pad(4)}${Buffer.from('PEPE').toString('hex').padEnd(64, '0')}`, `0x${pad(9)}`],
  };
  let meta = null; const rows = [];
  const DB = { prepare(sql) { return { sql, bind(...a) { this.a = a; return this; }, first: async () => (meta ? { v: meta } : null), all: async () => ({ results: [{ key: 'hoodeth:gme', symbol: 'GME', address: GME, decimals: 18 }] }) }; },
    batch: async (st) => st.forEach((s) => (s.sql.includes('signs') ? rows.push(s.a) : (meta = s.a[0]))) };
  const r = await run({ DB }, { rpc });
  assert.equal(r.signs, 2);
  assert.deepEqual(rows.map((x) => [x[1], x[2], x[3], x[6]]), [
    ['', 'PEPE', 'block-10', 'HoodLock lock #0: 2,000,000,000 PEPE (0x0000…00bb) locked until 2027-01-01 UTC'],
    ['hoodeth:gme', '', 'block-20', 'HoodLock lock #1: 2 GME locked until 2027-01-01 UTC'],
  ]);
  assert.deepEqual(JSON.parse(meta).lock, { next: 2, lo: D + 19 });
  assert.equal((await run({ DB }, { rpc })).signs, 0);
});
