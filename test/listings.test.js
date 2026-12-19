import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAvailability, sameAsset } from '../worker/parse.js';
import { listings } from '../worker/sources.js';

const row = (name, sym, a = 'Yes', b = 'Yes') => `<tr><td class="x"><a href="https://robinhood.com/crypto/${sym}"><span value="${name}">${name}</span></a><span value=" (${sym})"> (${sym})¹ ³</span></td><td><span>${a}</span></td><td><span>${b}</span></td><td>No</td><td>Yes</td></tr>`;
const page = (rows) => `<html><table><thead><tr><td><span>Crypto</span></td><td>Tradable in-app and on web classic with market maker routing</td><td>Tradable in-app with fee tiers</td><td>Tradable on Legend with fee tiers</td><td>Viewable on Legend</td></tr></thead><tbody>${rows.join('')}</tbody></table><p>Tether (USDT)</p></html>`;
const filler = Array.from({ length: 45 }, (_, i) => row(`Coin ${i}`, `C${i}`));

test('parseAvailability keeps only crypto tradable in the app and drops footnote marks', () => {
  assert.deepEqual(parseAvailability(page([row('Pons', 'PONS'), row('USD Coin', 'USDC', 'Yes', 'No'), row('Only Viewable', 'OV', 'No', 'No')])),
    [{ name: 'Pons', symbol: 'PONS' }, { name: 'USD Coin', symbol: 'USDC' }]);
  assert.deepEqual(parseAvailability('<table><tr><td>Fee</td></tr></table>'), []);
});

test('sameAsset needs the name as well as the ticker', () => {
  const t = { symbol: 'AI', name: 'Artificial Inu', kind: 'token' };
  assert.equal(sameAsset({ symbol: 'AI', name: 'Sleepless AI' }, t), false);
  assert.equal(sameAsset({ symbol: 'ORBIO', name: 'Orbio.so' }, { symbol: 'ORBIO', name: 'Orbio', kind: 'token' }), true);
  assert.equal(sameAsset({ symbol: 'UP', name: 'Superform UP' }, { symbol: 'UP', name: 'up', kind: 'token' }), false);
  assert.equal(sameAsset({ symbol: 'USDG', name: 'Global Dollar' }, { symbol: 'USDG', name: 'USDG', kind: 'stable' }), true);
  assert.equal(sameAsset({ symbol: 'F', name: 'Ford' }, { symbol: 'F', name: 'Ford • Robinhood', kind: 'stock' }), false);
});

// Enough of D1 for one source: meta, the tokens read and the sign insert.
function fakeDb(tokens) {
  const meta = {}, signs = [];
  const stmt = (sql, a = []) => ({
    bind: (...x) => stmt(sql, x),
    first: async () => (a[0] in meta ? { v: meta[a[0]] } : null),
    all: async () => ({ results: tokens.map((t) => ({ ...t, listed: signs.some((s) => s.key === t.key) ? 1 : 0 })) }),
    exec: () => { if (/INTO meta/.test(sql)) meta[a[0]] = a[1]; else signs.push({ key: a[0], at: a[1], url: a[2], note: a[3] }); },
  });
  return { prepare: (sql) => stmt(sql), batch: async (xs) => xs.forEach((x) => x.exec()), signs, meta };
}
const read = async (db, rows, status = 200) => {
  const real = globalThis.fetch;
  globalThis.fetch = async () => new Response(page(rows), { status });
  try { return await listings({ DB: db }); } finally { globalThis.fetch = real; }
};
const ANTH = { key: 'hoodeth:anth', symbol: 'ANTH', name: 'Anthropic', kind: 'token' };
const PONS = { key: 'hoodeth:pons', symbol: 'PONS', name: 'Pons', kind: 'token' };

test('the first read is a baseline; a ticker that appears later is one sign', async () => {
  const db = fakeDb([ANTH, PONS]);
  assert.deepEqual(await read(db, [...filler, row('Pons', 'PONS')]), { tradable: 46, registry_tokens: 1, new: 0 });
  assert.equal(db.signs.length, 0);
  const next = [...filler, row('Pons', 'PONS'), row('Anthropic', 'ANTH')];
  assert.equal((await read(db, next)).new, 1);
  assert.equal((await read(db, next)).new, 0);
  assert.equal(db.signs.length, 1);
  assert.equal(db.signs[0].key, 'hoodeth:anth');
  assert.match(db.signs[0].note, /lists Anthropic \(ANTH\) as tradable/);
});

test('a token that leaves the page and returns makes no new sign, and a listing seen before the registry keeps its date', async () => {
  const tokens = [PONS];
  const db = fakeDb(tokens);
  await read(db, [...filler, row('Pons', 'PONS')]);
  await read(db, filler);
  assert.equal((await read(db, [...filler, row('Pons', 'PONS'), row('Anthropic', 'ANTH')])).new, 0);
  const first = JSON.parse(db.meta.app_seen).ANTH;
  tokens.push(ANTH);
  await read(db, [...filler, row('Anthropic', 'ANTH')]);
  assert.equal(db.signs[0].at, first);
});

test('a page that changed shape fails instead of reading as empty', async () => {
  const db = fakeDb([PONS]);
  await assert.rejects(read(db, [row('Pons', 'PONS')]), /parse gave 1 entries/);
  await assert.rejects(read(db, filler, 403), /403/);
  assert.equal(db.meta.app_seen, undefined);
});
