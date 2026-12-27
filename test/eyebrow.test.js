import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { shape, due, run, latest, PAGE } from '../worker/eyebrow.js';

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE tokens (key TEXT PRIMARY KEY, symbol TEXT, name TEXT, kind TEXT, address TEXT, decimals INTEGER);
    CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
  db.exec(readFileSync(new URL('../migrations/0026_eyebrow.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { raw: db, prepare: (sql) => stmt(sql) };
}

const AAPL = '0xaf3d76f1834a1d425780943c99ea8a608f8a93f9';
const official = { address: '0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9', claimsRobinhood: false, onChain: { name: 'Apple • Robinhood Token', symbol: 'AAPL' }, drift: [], paused: 'no', listSource: 'live', addedAfterSnapshot: false, snapshotDate: '2026-12-14', state: 'official', token: { symbol: 'AAPL', isin: 'US0378331005' } };
const seed = (DB) => DB.raw.exec(`INSERT INTO tokens VALUES ('hoodeth:aapl', 'AAPL', 'Apple', 'stock', '${AAPL}', 18), ('hoodeth:tsla', 'TSLA', 'Tesla', 'stock', '0x02', 18), ('hoodeth:cashcat', 'CASHCAT', 'Cash Cat', 'token', '0x03', 18);`);
const reply = (status, body) => async () => ({ status, json: async () => body });

test('shape: official, other, error', () => {
  const at = '2026-12-27T00:00:00.000Z';
  const o = shape(200, official, at);
  assert.deepEqual([o.state, o.paused, o.isin, o.chain_name, o.drift, o.list_source], ['official', 'no', 'US0378331005', 'Apple • Robinhood Token', '[]', 'live']);
  const other = shape(200, { ...official, state: 'other', token: null, paused: null, drift: ['name'] }, at);
  assert.deepEqual([other.state, other.isin, other.paused, other.drift], ['other', null, null, '["name"]']);
  assert.equal(shape(500, { error: 'x' }, at).state, 'error');
  assert.equal(shape(0, null, at).state, 'error');
});

test('run: only stock tokens, once a day, then shown by latest', async () => {
  const DB = d1(); seed(DB);
  const now = Date.parse('2026-12-27T00:00:00Z');
  const calls = [];
  const fetcher = async (url, init) => { calls.push(JSON.parse(init.body).address); return { status: 200, json: async () => official }; };
  const r = await run({ DB }, { fetcher, now });
  assert.equal(r.due, 2);
  assert.deepEqual(calls.sort(), ['0x02', AAPL]);
  assert.equal((await due(DB, now + 3600e3)).length, 0);
  assert.equal((await due(DB, now + 25 * 3600e3)).length, 2);
  const l = await latest(DB, AAPL.toUpperCase());
  assert.deepEqual([l.official, l.isin, l.page, l.drift.length], [true, 'US0378331005', PAGE, 0]);
});

test('run: switched off by flag; all errors fail the source; an error is not shown', async () => {
  const DB = d1(); seed(DB);
  assert.deepEqual(await run({ DB, EYEBROW_OFF: '1' }, { fetcher: reply(200, official) }), { skipped: 'off' });
  await assert.rejects(run({ DB }, { fetcher: reply(503, { error: 'down' }) }), /eyebrow 503 down/);
  assert.equal(await latest(DB, AAPL), null);
});
