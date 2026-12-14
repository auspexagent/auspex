import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { leaders, record } from '../worker/seals.js';
import worker from '../worker/index.js';

const json = (b, status = 200) => Response.json(b, { status });
const A = `0x${'a'.repeat(36)}1111`, B = `0x${'b'.repeat(36)}2222`;
const RA = 'a1'.repeat(8), RB = 'b2'.repeat(8), RC = 'c3'.repeat(8);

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
  const acct = raw.prepare('INSERT INTO accounts (id, address, created_at, record_id) VALUES (?, ?, ?, ?)');
  acct.run(1, A, '2026-12-01', RA); acct.run(2, B, '2026-12-01', RB); acct.run(3, `0x${'c'.repeat(40)}`, '2026-12-01', RC);
  let n = 0;
  const seal = (account, o) => {
    const c = String(++n).padStart(64, '0');
    const s = { sealed: '2026-12-05T10:00:00.000Z', judged: '2026-12-06T10:00:00.000Z', status: 'true', first: 0, kind: 'merge', ref: `merge:${n}`, lead: 7200, open: true, ...o };
    raw.prepare('INSERT INTO seals (commit_hash, sealed_at, ip_hash, account_id) VALUES (?, ?, ?, ?)').run(c, s.sealed, 'iphash', account);
    if (!s.open) return c;
    const v = raw.prepare('INSERT INTO verdicts (commit_hash, statement, hash, sig_ml, created_at) VALUES (?, ?, ?, ?, ?)').run(c, 'x', c, 'sig', s.judged);
    raw.prepare('UPDATE seals SET revealed_at = ?, body = ?, kind = ?, ref = ?, status = ?, first = ?, lead_s = ?, verdict_id = ? WHERE commit_hash = ?')
      .run(s.judged, '{"url":"https://example.com"}', s.kind, s.ref, s.status, s.first, s.lead, Number(v.lastInsertRowid), c);
    return c;
  };
  return { env: { DB: { prepare: (sql) => stmt(sql) } }, seal };
}

test('a record lists revealed seals only, with a short wallet and no private fields', async () => {
  const { env, seal } = setup();
  const shown = seal(1, { first: 1 }), hidden = seal(1, { open: false }), other = seal(2, {});
  const r = await record(RA, env, json);
  const text = await r.text(), j = JSON.parse(text);
  assert.equal(r.status, 200);
  assert.deepEqual(j.calls.map((c) => c.commit_hash), [shown]);
  assert.equal(j.finder, '0xaaaa…1111');
  assert.equal(j.calls[0].lead_s, 7200);
  assert.deepEqual(j.totals, { calls: 1, first: 1, true: 1, false: 0, open: 0 });
  for (const s of [A, 'iphash', 'account_id', hidden, other]) assert.ok(!text.includes(s), `leaks ${s}`);
});

test('an account with only closed seals looks the same as no account', async () => {
  const { env, seal } = setup();
  seal(3, { open: false });
  const [a, b] = [await record(RC, env, json), await record('0'.repeat(16), env, json)];
  assert.deepEqual([a.status, b.status], [404, 404]);
  assert.equal(await a.text(), await b.text());
});

test('a round counts the verdicts of its month; all time counts everything', async () => {
  const { env, seal } = setup();
  seal(1, { first: 1 }); seal(1, { first: 1 });
  seal(2, { first: 1, sealed: '2026-12-31T20:00:00.000Z', judged: '2027-01-02T08:00:00.000Z' });
  seal(1, { status: 'false', ref: null }); seal(1, { status: 'false', ref: null });
  const get = async (r) => (await leaders(env, json, r)).json();
  const all = await get(null), dec = await get('2026-12'), jan = await get('2027-01'), feb = await get('2027-02');
  assert.deepEqual(all.rounds, ['2027-01', '2026-12']);
  assert.deepEqual(all.leaders.map((l) => [l.record, l.first, l.false]), [[RA, 2, 2], [RB, 1, 0]]);
  assert.deepEqual(dec.leaders.map((l) => l.record), [RA]);
  assert.deepEqual(jan.leaders.map((l) => [l.rank, l.record]), [[1, RB]]);
  assert.deepEqual(feb.leaders, []);
  assert.equal((await leaders(env, json, "2026-13' OR 1")).status, 400);
});

test('/finder/{id} names the finder in the page head, and answers 404 for an unknown id', async () => {
  const { env, seal } = setup();
  seal(1, {});
  const html = readFileSync(new URL('../public/finder.html', import.meta.url), 'utf8');
  env.ASSETS = { fetch: async (r) => (new URL(r.url).pathname === '/finder' ? new Response(html) : new Response('', { status: 404 })) };
  const open = (id) => worker.fetch(new Request(`http://localhost/finder/${id}`), env);
  const ok = await open(RA), page = await ok.text();
  assert.equal(ok.status, 200);
  assert.match(page, /<title>Finder 0xaaaa…1111 · Auspex<\/title>/);
  assert.ok(page.includes(`rel="canonical" href="https://auspexagent.com/finder/${RA}"`));
  assert.match(page, /name="description" content="Every revealed call of 0xaaaa…1111: 1 true, 0 false, 0 in review\./);
  assert.ok(!page.includes(A));
  assert.equal((await open('0'.repeat(16))).status, 404);
});
