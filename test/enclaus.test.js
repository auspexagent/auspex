import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { shape, signNote, due, run, latest, RERUN } from '../worker/enclaus.js';

// A D1-shaped wrapper over an in-memory SQLite, so the real SQL runs.
function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE tokens (key TEXT PRIMARY KEY, symbol TEXT, name TEXT, kind TEXT, address TEXT, decimals INTEGER);
    CREATE TABLE signs (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, token_key TEXT NOT NULL DEFAULT '', ticker TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, source_url TEXT NOT NULL, ref TEXT, note TEXT, baseline INTEGER NOT NULL DEFAULT 0, uniq TEXT NOT NULL DEFAULT '', UNIQUE (kind, token_key, ticker, uniq));
    CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);`);
  db.exec(readFileSync(new URL('../migrations/0016_enclaus.sql', import.meta.url), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { raw: db, prepare: (sql) => stmt(sql), batch: async (list) => { for (const s of list) await s.run(); } };
}

const CAT = '0x020bfc650a365f8bb26819deaabf3e21291018b4';
const NEW = '0x00000000000000000000000000000000000000aa';
function seed(DB) {
  DB.raw.exec(`INSERT INTO tokens VALUES ('hoodeth:cashcat', 'CASHCAT', 'Cash Cat', 'token', '${CAT}', 18), ('hoodeth:new', 'NEW', 'New', 'token', '${NEW.toUpperCase().replace('0X', '0x')}', 18), ('hoodeth:aapl', 'AAPL', 'Apple', 'stock', '0x01', 18);
    INSERT INTO signs (kind, token_key, at, source_url) VALUES ('registry', 'hoodeth:cashcat', '2026-11-20T00:00:00Z', 'x'), ('registry', 'hoodeth:new', '2026-12-14T00:00:00Z', 'x');`);
}
const clean = { found: false, summary: 'No working exploit found. Kestrel tried 20 candidate exploits.', tried: 20, contractName: 'PonsV2LauncherToken', conditionsChecked: [{}, {}, {}, {}, {}], partner: { name: 'Auspex', leftToday: 199, perDay: 200 } };
const fetcher = (map) => async (url) => { const a = url.split('/').pop(); const [status, body] = map[a]; return { status, json: async () => body }; };

test('shape: none found, exploit found, could not check, error', () => {
  const at = '2026-12-14T00:00:00.000Z';
  assert.deepEqual(shape(200, clean, at), { at, status: 'none-found', summary: clean.summary, contract: 'PonsV2LauncherToken', tried: 20, conditions: 5, left_today: 199, per_day: 200, error: null });
  assert.equal(shape(200, { ...clean, found: true }, at).status, 'exploit-found');
  const nc = shape(422, { error: 'Source has several files', kind: 'multi-file' }, at);
  assert.deepEqual([nc.status, nc.summary, nc.error], ['could-not-check', 'Source has several files.', 'multi-file']);
  assert.equal(shape(429, { error: 'quota' }, at).status, 'error');
  assert.equal(shape(401, { error: 'bad key' }, at).status, 'error');
  assert.equal(shape(0, null, at).status, 'error');
});

test('shape: found false with nothing tried is could not check; reasons are one clean sentence', () => {
  const r = shape(200, { found: false, tried: 0, contractName: 'BeaconProxy', summary: 'No result: Kestrel could not set BeaconProxy up on a fresh local chain on its own.' }, 'x');
  assert.deepEqual([r.status, r.contract, r.summary], ['could-not-check', 'BeaconProxy', 'No result: Kestrel could not set BeaconProxy up on a fresh local chain on its own.']);
  assert.equal(shape(422, { error: 'PonsLauncherToken was fetched but could not be scanned: Compiling 1 files with Solc 0.8.37\nSolc 0.8.37 finished' }, 'x').summary, 'PonsLauncherToken was fetched but could not be scanned.');
  assert.equal(shape(422, { error: 'this contract is Yul, which Kestrel does not scan' }, 'x').summary, 'This contract is Yul, which Kestrel does not scan.');
});

test('signNote: never says safe or audited', () => {
  for (const c of [shape(200, clean, 'x'), shape(200, { ...clean, found: true }, 'x'), shape(422, { error: 'Not verified' }, 'x')]) {
    const n = signNote('CASHCAT', CAT, c);
    assert.match(n, /^Contract check by Enclaus: /);
    assert.doesNotMatch(n, /\bsafe\b|\baudited\b/i);
  }
  assert.equal(signNote('CASHCAT', CAT, shape(200, clean, 'x')), 'Contract check by Enclaus: no exploit found in 20 tries on CASHCAT (0x020b…18b4). Not an audit.');
});

test('run: checks project tokens only, signs the first result, baseline for tokens listed before checks began', async () => {
  const DB = d1(); seed(DB);
  const now = Date.parse('2026-12-14T06:00:00Z');
  const f = fetcher({ [CAT]: [200, clean], [NEW]: [422, { error: 'Not verified on the explorer' }] });
  const r = await run({ DB, ENCLAUS_KEY: 'k' }, { fetcher: f, now });
  assert.deepEqual(r.checked.sort(), ['CASHCAT none-found', 'NEW could-not-check']);
  const signs = DB.raw.prepare("SELECT token_key, baseline, source_url, note FROM signs WHERE kind = 'check' ORDER BY token_key").all().map((x) => ({ ...x }));
  assert.deepEqual(signs.map((s) => [s.token_key, s.baseline, s.source_url]), [['hoodeth:cashcat', 1, RERUN], ['hoodeth:new', 0, RERUN]]);
  // Nothing is due again within a day, and the same result a day later makes no new sign.
  assert.equal((await due(DB, now + 3600e3)).length, 0);
  await run({ DB, ENCLAUS_KEY: 'k' }, { fetcher: f, now: now + 25 * 3600e3 });
  assert.equal(DB.raw.prepare("SELECT COUNT(*) n FROM signs WHERE kind = 'check'").get().n, 2);
  // A changed outcome is a new sign.
  await run({ DB, ENCLAUS_KEY: 'k' }, { fetcher: fetcher({ [CAT]: [200, { ...clean, found: true }], [NEW]: [422, { error: 'Not verified on the explorer' }] }), now: now + 50 * 3600e3 });
  assert.equal(DB.raw.prepare("SELECT COUNT(*) n FROM signs WHERE kind = 'check' AND token_key = 'hoodeth:cashcat'").get().n, 2);
  assert.equal((await latest(DB, CAT)).headline, 'Enclaus found a working exploit');
});

test('run: an unreachable Enclaus makes no sign, is retried after an hour, and fails the source', async () => {
  const DB = d1(); seed(DB);
  const now = Date.parse('2026-12-14T06:00:00Z');
  const down = async () => { throw Object.assign(new Error('x'), { name: 'TimeoutError' }); };
  await assert.rejects(run({ DB, ENCLAUS_KEY: 'k' }, { fetcher: down, now }), /enclaus 0 unreachable/);
  assert.equal(DB.raw.prepare("SELECT COUNT(*) n FROM signs WHERE kind = 'check'").get().n, 0);
  assert.equal(await latest(DB, CAT), null);
  assert.equal((await due(DB, now + 30 * 60e3)).length, 0);
  assert.equal((await due(DB, now + 61 * 60e3)).length, 2);
});

test('run: no key, no checks', async () => {
  assert.deepEqual(await run({ DB: d1() }), { skipped: 'no key' });
});
