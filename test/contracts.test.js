import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { vet, describe, request, list, Refused } from '../worker/contracts.js';
import { readString } from '../worker/sources.js';
import { LIMITS } from '../worker/account.js';

const json = (b, status = 200) => Response.json(b, { status });
const ADDR = `0x${'ab'.repeat(20)}`;
const OWNER = `0x${'cd'.repeat(20)}`;

function setup() {
  const raw = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) raw.exec(readFileSync(new URL(f, dir), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => raw.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }),
  });
  const DB = { prepare: (sql) => stmt(sql), batch: async (list) => { for (const s of list) await s.run(); } };
  return { raw, env: { DB } };
}

const good = (o = {}) => ({ block: 100, code: 'contract', symbol: 'Komp', name: 'Kompyutah', decimals: 18, total_supply: '1000', impl: null, beacon: null, paused: null, owner: null, owner_kind: 'no_owner_function', ...o });
const post = (body) => new Request('https://auspexagent.com/v1/contracts', { method: 'POST', body: JSON.stringify(body) });
const who = (id = 1, tier = 'free') => ({ account: { id }, tier });

test('vet refuses wallets, non-tokens and odd symbols, and cleans the name', () => {
  assert.throws(() => vet({ code: 'none' }), { message: 'not_a_contract' });
  assert.throws(() => vet({ code: 'delegated_wallet' }), { message: 'not_a_contract' });
  assert.throws(() => vet(good({ symbol: null })), { message: 'not_a_token' });
  assert.throws(() => vet(good({ total_supply: '0' })), { message: 'not_a_token' });
  assert.throws(() => vet(good({ symbol: 'TSLA ✓' })), { message: 'symbol_unsupported' });
  assert.deepEqual(vet(good({ name: 'Komp\u202e\u0000 ' })), { symbol: 'KOMP', name: 'Komp' });
  assert.ok(new Refused('x') instanceof Error);
});

test('describe says what the first read found, nothing more', () => {
  assert.equal(describe(good()), 'At block 100: not a proxy, no paused() switch, no owner().');
  assert.equal(describe(good({ impl: OWNER, paused: 0, owner: OWNER, owner_kind: 'wallet' })), `At block 100: a proxy (implementation ${OWNER}), pausable, not paused, owner is a wallet, ${OWNER}.`);
  assert.match(describe(good({ owner_kind: 'renounced' })), /owner renounced/);
});

test('readString reads ABI strings and bytes32 names', () => {
  const abi = '0x' + '20'.padStart(64, '0') + '4'.padStart(64, '0') + Buffer.from('KOMP').toString('hex').padEnd(64, '0');
  assert.equal(readString(abi), 'KOMP');
  assert.equal(readString('0x' + Buffer.from('MKR').toString('hex').padEnd(64, '0')), 'MKR');
  assert.equal(readString(null), null);
});

test('a request needs an account and a valid address', async () => {
  const { env } = setup();
  assert.equal((await request(post({ address: ADDR }), env, json, null, LIMITS.anon)).status, 401);
  assert.equal((await request(post({ address: 'nope' }), env, json, who(), LIMITS.free)).status, 400);
});

test('a good token is added with its first read as the baseline, and listed without who asked', async () => {
  const { raw, env } = setup();
  const r = await request(post({ address: ADDR.toUpperCase().replace('0X', '0x') }), env, json, who(), LIMITS.free, { read: async () => good({ paused: 0, owner: OWNER, owner_kind: 'wallet' }) });
  assert.equal(r.status, 201);
  const b = await r.json();
  assert.equal(b.symbol, 'KOMP');
  assert.equal(b.left_today, 0);
  const st = raw.prepare('SELECT * FROM contract_state WHERE address = ?').get(ADDR);
  assert.equal(st.token_key, 'watch:komp');
  assert.equal(st.owner, OWNER);
  assert.equal(st.paused, 0);
  const l = await list(env.DB);
  const row = l.contracts.find((c) => c.symbol === 'KOMP');
  assert.equal(row.via, 'request');
  assert.equal(row.now.owner, OWNER);
  assert.ok(!('requested_by' in row));
  assert.ok(l.contracts.some((c) => c.symbol === 'IXS' && c.via === 'team'));
});

test('the same address, a taken symbol and the daily limit are refused', async () => {
  const { env } = setup();
  const read = async () => good();
  assert.equal((await request(post({ address: ADDR }), env, json, who(), LIMITS.free, { read })).status, 201);
  const again = await request(post({ address: ADDR }), env, json, who(2), LIMITS.free, { read });
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, 'already_watched');
  const other = `0x${'ef'.repeat(20)}`;
  const limit = await request(post({ address: other }), env, json, who(), LIMITS.free, { read });
  assert.equal((await limit.json()).error, 'daily_limit');
  const copy = await request(post({ address: other }), env, json, who(3), LIMITS.free, { read: async () => good({ symbol: 'ixs' }) });
  assert.equal(copy.status, 409);
  assert.equal((await copy.json()).error, 'symbol_taken');
});

test('holders may ask more than free accounts', () => {
  assert.ok(LIMITS.holder.contract_requests > LIMITS.free.contract_requests);
  assert.equal(LIMITS.anon.contract_requests, 0);
});
