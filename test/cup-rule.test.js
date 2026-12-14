import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { addedTokens, CUP, COMMITS_FROM, RULE_FROM, HELD, cupPlaces, leaders, onMaster, qualifies, reveal, recheck } from '../worker/seals.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const SHA = 'a'.repeat(40);
const entry = (k, name = k, dec = 18) => `erc20Token(\n  'id-${k}',\n  'hoodeth:${k}',\n  '${name}',\n  ${dec},\n  '0x${'1'.repeat(40)}',\n)`;
const OLD = entry('aapl', 'Apple Inc.');
const json = (b, status = 200) => Response.json(b, { status });

function d1() {
  const db = new DatabaseSync(':memory:');
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), 'utf8'));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { raw: db, prepare: (sql) => stmt(sql), batch: async (l) => { for (const s of l) await s.run(); } };
}

// GitHub as the worker sees it: the commit exists, and "compare" says where master stands against it.
function world(t, { compare = 'ahead', compareStatus = 200, date = '2026-12-16T09:00:00Z', after = `${OLD}\n${entry('newtok')}` } = {}) {
  const gh = { compare, compareStatus, rawStatus: 200 };
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => (String(url).startsWith('https://raw.') ? new Response(String(url).includes(SHA) ? after : OLD, { status: gh.rawStatus }) : String(url).includes('/compare/')
    ? Response.json({ status: gh.compare }, { status: gh.compareStatus })
    : Response.json({ sha: SHA, parents: [{ sha: 'c'.repeat(40) }], files: [{ filename: 'modules/statics/src/coins/hoodethTokens.ts' }], commit: { committer: { date } } }));
  t.after(() => { globalThis.fetch = real; });
  const env = { DB: d1(), REWARD_FIRST: '1000000', REWARD_WEEKLY_CAP: '5', REWARD_POOL: '10000000' };
  const run = async (sealed_at = '2026-12-16T10:00:00.000Z') => {
    const body = JSON.stringify({ v: 1, kind: 'registry', url: `https://github.com/BitGo/BitGoJS/commit/${SHA}`, note: '' }), salt = 'b'.repeat(64);
    const commit = sha(`${body}:${salt}`);
    env.DB.raw.prepare('INSERT INTO seals (commit_hash, sealed_at, ip_hash, account_id) VALUES (?, ?, ?, 1)').run(commit, sealed_at, 'x');
    const r = await reveal(new Request('https://auspexagent.com/v1/reveal', { method: 'POST', body: JSON.stringify({ commit, salt, body }) }), env, json);
    return (await r.json()).seal;
  };
  return { env, gh, run, rewards: () => env.DB.raw.prepare('SELECT * FROM rewards').all(), row: () => env.DB.raw.prepare('SELECT * FROM seals').get() };
}

test('onMaster: only ahead and identical mean master contains the commit', () => {
  assert.ok(onMaster({ status: 'ahead' })); assert.ok(onMaster({ status: 'identical' }));
  for (const s of [{ status: 'diverged' }, { status: 'behind' }, {}, null]) assert.equal(onMaster(s), false);
});

test('a new commit on master is true, new and rewarded', async (t) => {
  const w = world(t);
  const s = await w.run();
  assert.deepEqual([s.status, s.first, s.new_to_auspex], ['true', 1, 1]);
  assert.equal(w.row().commit_at, '2026-12-16T09:00:00.000Z');
  assert.equal(w.rewards().length, 1);
});

test('a commit that exists only in a fork is false and earns nothing', async (t) => {
  for (const o of [{ compare: 'diverged' }, { compare: 'behind' }, { compareStatus: 404 }]) {
    const w = world(t, o);
    const s = await w.run();
    assert.deepEqual([s.status, s.first, s.detail], ['false', 0, "Not in BitGo's master branch."]);
    assert.equal(w.rewards().length, 0);
  }
});

test('a commit from before the cup opened is still a true seal, with no reward', async (t) => {
  const w = world(t, { date: '2026-09-29T09:15:45Z' });
  const s = await w.run();
  assert.deepEqual([s.status, s.first], ['true', 1]);
  assert.equal(w.rewards().length, 0);
});

test('when GitHub does not answer the seal waits, and the later check fills in the rest', async (t) => {
  const w = world(t, { compareStatus: 403 });
  assert.equal((await w.run()).status, 'review');
  w.gh.compareStatus = 200;
  await recheck(w.env);
  assert.deepEqual([w.row().status, w.row().new_to_auspex, w.row().commit_at], ['true', 1, '2026-12-16T09:00:00.000Z']);
  assert.equal(w.rewards().length, 1);
});

test('the date rule starts at RULE_FROM; earlier seals keep the rule they were made under', () => {
  const r = { kinds: CUP.kinds, min_lead_s: 3600 };
  const s = { status: 'true', first: 1, account_id: 1, kind: 'registry', new_to_auspex: 1 };
  assert.equal(COMMITS_FROM, CUP.opens);
  assert.equal(qualifies(r, { ...s, sealed_at: '2026-12-13T10:05:11.447Z', commit_at: null }), true);
  assert.equal(qualifies(r, { ...s, sealed_at: RULE_FROM, commit_at: null }), false);
  assert.equal(qualifies(r, { ...s, sealed_at: RULE_FROM, commit_at: '2026-12-09T23:59:59.000Z' }), false);
  assert.equal(qualifies(r, { ...s, sealed_at: RULE_FROM, commit_at: COMMITS_FROM, adds_token: 1 }), true);
  for (const n of [0, null, undefined]) assert.equal(qualifies(r, { ...s, sealed_at: RULE_FROM, commit_at: COMMITS_FROM, adds_token: n }), false);
});

test('a held place stays on the board, unpaid, past the 48 hours', async (t) => {
  const c = Object.keys(HELD)[0];
  const s = { status: 'true', first: 1, new_to_auspex: 1, kind: 'registry', account_id: 34, address: '0x' + 'ab'.repeat(20), ref: 'r', commit_hash: c, sealed_at: '2026-12-13T10:05:11.447Z', judged_at: '2026-12-13T10:05:15.109Z' };
  const [p] = cupPlaces(CUP, [s], {}, '2026-12-20T00:00:00.000Z');
  assert.deepEqual([p.place, p.status, p.tx_hash], [1, 'on hold', null]); assert.equal(p.note, HELD[c]);
  const w = world(t);
  w.env.DB.raw.exec(`INSERT INTO accounts (id, address, created_at) VALUES (34, '${s.address}', 'x')`);
  w.env.DB.raw.prepare("INSERT INTO rewards (commit_hash, account_id, ref, amount, created_at) VALUES (?, 34, 'r', '1000000', 'x')").run(c);
  const l = await (await leaders(w.env, json)).json();
  assert.equal(l.rewards.list[0].status, 'on hold');
  assert.equal(l.rewards.pool_left, 9000000, 'a held reward still counts against the pool');
});

test('addedTokens: a rename, a decimals fix and a removal add nothing', () => {
  assert.deepEqual(addedTokens(OLD, entry('aapl', 'Apple Inc. • Robinhood')), []);
  assert.deepEqual(addedTokens(OLD, entry('aapl', 'Apple Inc.', 6)), []);
  assert.deepEqual(addedTokens(OLD, ''), []);
  assert.deepEqual(addedTokens(OLD, `${entry('b')}\n${OLD}`), ['hoodeth:b']);
});

test('a commit that only renames tokens is true, with no reward', async (t) => {
  const w = world(t, { after: entry('aapl', 'Apple Inc. • Robinhood') });
  assert.equal((await w.run()).status, 'true');
  assert.equal(w.row().adds_token, 0); assert.equal(w.rewards().length, 0);
});

test('a token Auspex already recorded through another commit earns nothing', async (t) => {
  const w = world(t);
  w.env.DB.raw.exec("INSERT INTO signs (kind, token_key, at, source_url) VALUES ('registry', 'hoodeth:newtok', 'x', 'https://github.com/BitGo/BitGoJS/commit/other')");
  await w.run();
  assert.equal(w.row().adds_token, 0); assert.equal(w.rewards().length, 0);
});

test('when the list cannot be read the seal waits', async (t) => {
  const w = world(t); w.gh.rawStatus = 404;
  assert.equal((await w.run()).status, 'review');
  w.gh.rawStatus = 200; await recheck(w.env);
  assert.deepEqual([w.row().status, w.row().adds_token], ['true', 1]); assert.equal(w.rewards().length, 1);
});
