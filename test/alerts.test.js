import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import * as alerts from '../worker/alerts.js';
import { matches, used, KINDS, LABEL, labelOf, line } from '../worker/watch.js';

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE signs (id INTEGER PRIMARY KEY); CREATE TABLE watches (id TEXT, account_id INTEGER, disabled INTEGER DEFAULT 0); INSERT INTO signs VALUES (10);');
  db.exec(readFileSync(new URL('../migrations/0017_alerts.sql', import.meta.url), 'utf8'));
  // A bound "?1" used twice is one argument, as in D1.
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { raw: db, prepare: (sql) => stmt(sql) };
}
const json = (b, status = 200) => Response.json(b, { status });
const sign = (id, o = {}) => ({ id, kind: 'registry', symbol: 'CASHCAT', at: '2026-12-14T01:00:00Z', note: 'Added <b>here</b>', source_url: 'https://github.com/BitGo/BitGoJS/commit/abc', ...o });
const recent = async () => [sign(10, { kind: 'lock', symbol: 'X' }), sign(9), sign(8, { symbol: 'NVDA', kind: 'oracle' })];
const W = { account: { id: 1 } }, LIM = { watches: 3 };

function world(t, over = {}) {
  const mails = [], tg = [];
  const env = { DB: d1(), TG_TOKEN: '1:x', TG_HOOK_SECRET: 'hook', TG_BOT: 'auspex_test_bot', ALERT_EMAIL: 'on', EMAIL: { send: async (m) => { mails.push(m); return { messageId: '1' }; } }, ...over };
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { tg.push({ url, body: JSON.parse(init.body) }); return Response.json(env.tgReply ?? { ok: true }, { status: env.tgStatus ?? 200 }); };
  t.after(() => { globalThis.fetch = real; });
  const me = (method, path, body, w = W, lim = LIM) => { const u = new URL(`https://auspexagent.com${path}`); return alerts.manage(new Request(u, { method, body: body && JSON.stringify(body), headers: { 'cf-connecting-ip': '203.0.113.9' } }), env, u, w, lim, json, recent); };
  const pub = (method, path, body, headers = {}) => { const u = new URL(path, 'https://auspexagent.com'); return alerts.open(new Request(u, { method, body: body && JSON.stringify(body), headers }), env, u, recent); };
  const bot = (text, chat = 777, secret = 'hook') => pub('POST', '/v1/telegram', { message: { text, chat: { id: chat, type: 'private' } } }, { 'x-telegram-bot-api-secret-token': secret });
  const rows = () => env.DB.raw.prepare('SELECT * FROM alerts').all();
  return { env, mails, tg, me, pub, bot, rows };
}

test('every kind has a label, and a channel is off until it is set up', async (t) => {
  for (const k of KINDS) assert.ok(LABEL[k], k);
  const w = world(t, { TG_TOKEN: undefined, ALERT_EMAIL: undefined });
  assert.deepEqual(alerts.available(w.env), { telegram: false, email: false });
  assert.equal((await w.me('POST', '/v1/me/alerts', { channel: 'telegram' })).status, 503);
  assert.equal((await w.me('POST', '/v1/me/alerts', { channel: 'email', email: 'a@example.com' })).status, 503);
  assert.equal((await w.bot('/stop')).status, 404);
  assert.equal(w.rows().length, 0);
});

test('checkEmail takes plain addresses only', () => {
  assert.equal(alerts.checkEmail(' Me+x@Example.com '), 'me+x@example.com');
  for (const e of ['', 'a', 'a@b', 'a@b.c', 'a b@example.com', 'a@example.com,b@example.com', 'a@example.com\r\nBcc: b@example.com', 'a..b@example.com', '<a@example.com>']) assert.throws(() => alerts.checkEmail(e), { message: 'email_invalid' }, e);
});

test('telegram: link, test sign, one use, /stop deletes', async (t) => {
  const w = world(t);
  const r = await (await w.me('POST', '/v1/me/alerts', { channel: 'telegram', symbols: ['cashcat'] })).json();
  const code = /^https:\/\/t\.me\/auspex_test_bot\?start=([0-9a-f]{48})$/.exec(r.link)[1];
  assert.ok(!JSON.stringify(w.rows()).includes(code), 'only the hash is stored');
  assert.equal((await w.bot(`/start ${code}`, 777, 'wrong')).status, 404);
  assert.equal(w.rows()[0].status, 'pending');
  await w.bot(`/start ${code}`);
  assert.deepEqual([w.rows()[0].status, w.rows()[0].target, w.rows()[0].last_sign_id, w.rows()[0].code_hash], ['active', '777', 10, null]);
  assert.match(w.tg[0].body.text, /^Linked\. Following CASHCAT/);
  assert.match(w.tg[1].body.text, /^Test sign[\s\S]*CASHCAT[\s\S]*https:\/\/github\.com\/BitGo/);
  await w.bot(`/start ${code}`, 888);
  assert.match(w.tg.at(-1).body.text, /used already/);
  assert.equal(w.rows()[0].target, '777');
  const list = await (await w.me('GET', '/v1/me/alerts')).json();
  assert.equal(list.channels[0].to, 'chat …777');
  await w.bot('/stop');
  assert.equal(w.rows().length, 0);
});

test('telegram: an expired code does nothing, blocking the bot deletes the chat', async (t) => {
  const w = world(t);
  const link = async () => /start=(\w+)/.exec((await (await w.me('POST', '/v1/me/alerts', { channel: 'telegram' })).json()).link)[1];
  const old = await link();
  w.env.DB.raw.exec("UPDATE alerts SET code_expires_at = '2020-01-01'");
  await w.bot(`/start ${old}`);
  assert.equal(w.rows()[0].status, 'pending');
  await w.bot(`/start ${await link()}`);
  assert.equal(w.rows().length, 1);
  await w.pub('POST', '/v1/telegram', { my_chat_member: { chat: { id: 777 }, new_chat_member: { status: 'kicked' } } }, { 'x-telegram-bot-api-secret-token': 'hook' });
  assert.equal(w.rows().length, 0);
});

test('email: a GET never confirms, the POST does once, and the unsubscribe link deletes the address', async (t) => {
  const w = world(t);
  assert.equal((await w.me('POST', '/v1/me/alerts', { channel: 'email', email: 'me@example.com' })).status, 201);
  assert.equal(w.mails.length, 1);
  const path = new URL(/https:\S+/.exec(w.mails[0].text)[0]).pathname + new URL(/https:\S+/.exec(w.mails[0].text)[0]).search;
  assert.equal((await w.pub('GET', path)).status, 200);
  assert.equal(w.rows()[0].status, 'pending');
  assert.equal((await w.pub('POST', path)).status, 200);
  assert.equal(w.rows()[0].status, 'active');
  assert.match(w.mails[1].subject, /^Test sign: CASHCAT/);
  assert.ok(!w.mails[1].html.includes('<b>here</b>'), 'notes are escaped');
  assert.equal((await w.pub('POST', path)).status, 410);
  const stop = w.mails[1].headers['List-Unsubscribe'].slice(1, -1);
  assert.equal(w.mails[1].headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  await w.pub('GET', stop);
  await w.pub('POST', stop.replace(/t=\w+/, 't=00'));
  assert.equal(w.rows().length, 1);
  await w.pub('POST', stop);
  assert.equal(w.rows().length, 0);
});

test('email: confirmations are limited, and a failed send leaves nothing behind', async (t) => {
  const w = world(t);
  const ask = (email, id = 1) => w.me('POST', '/v1/me/alerts', { channel: 'email', email }, { account: { id } });
  assert.equal((await ask('x@example.com')).status, 201);
  assert.equal((await ask('x@example.com', 2)).status, 201);
  assert.equal((await ask('x@example.com', 3)).status, 429, 'two a day for one address');
  w.env.EMAIL.send = async () => { throw Object.assign(new Error('no'), { code: 'E_RECIPIENT_SUPPRESSED' }); };
  assert.equal((await ask('y@example.com', 4)).status, 502);
  assert.equal(w.rows().filter((r) => r.target === 'y@example.com').length, 0);
});

test('limits count webhooks too, and one account cannot touch another', async (t) => {
  const w = world(t);
  w.env.DB.raw.exec("INSERT INTO watches VALUES ('a', 1, 0), ('b', 1, 0), ('c', 1, 1)");
  assert.equal(await used(w.env.DB, 1), 2);
  const r = await (await w.me('POST', '/v1/me/alerts', { channel: 'telegram' })).json();
  assert.equal((await w.me('DELETE', `/v1/me/alerts/${r.id}`, null, { account: { id: 2 } })).status, 404);
  await w.bot(`/start ${/start=(\w+)/.exec(r.link)[1]}`);
  assert.equal((await w.me('POST', '/v1/me/alerts', { channel: 'telegram' })).status, 429);
  assert.equal((await w.me('DELETE', `/v1/me/alerts/${r.id}`)).status, 200);
});

test('deliver: filters, cursor, retry, stop, and no starvation by an alert that is behind', async (t) => {
  const w = world(t);
  const add = (id, o) => w.env.DB.prepare("INSERT INTO alerts (id, account_id, channel, target, status, stop, symbols, kinds, created_at, last_sign_id) VALUES (?, 1, ?, ?, 'active', 's', ?, ?, 'x', ?)").bind(id, o.channel ?? 'telegram', o.target ?? id, JSON.stringify(o.symbols ?? []), JSON.stringify(o.kinds ?? []), o.last ?? 10).run();
  await add('all', {}); await add('lock', { kinds: ['lock'] }); await add('nvda', { symbols: ['NVDA'] }); await add('behind', { last: 0 });
  const signs = [...Array.from({ length: 10 }, (_, i) => sign(i + 1)), sign(11), sign(12, { kind: 'lock' })];
  const select = async (after, n) => signs.filter((s) => s.id > after).slice(0, Math.min(n, 5));
  const got = {};
  let reply = { ok: false, status: '500', later: true };
  const send = async (_, a, s) => { got[a.id] = s.map((x) => x.id); return a.id === 'behind' ? reply : { ok: true, status: '200' }; };
  const r = await alerts.deliver(w.env, select, send);
  assert.deepEqual(got, { all: [11], lock: [12], behind: [1, 2, 3, 4, 5] });
  assert.equal(r.sent, 2);
  const at = (id) => w.rows().find((x) => x.id === id);
  assert.deepEqual([at('all').last_sign_id, at('nvda').last_sign_id, at('behind').last_sign_id, at('behind').fails], [12, 12, 0, 0]);
  reply = { ok: false, status: '403', gone: true };
  await alerts.deliver(w.env, select, send);
  assert.equal(at('behind').status, 'stopped');
});

test('deliver: an email alert over its daily limit keeps its place', async (t) => {
  const w = world(t);
  w.env.DB.raw.exec("INSERT INTO alerts (id, account_id, channel, target, status, stop, created_at, last_sign_id) VALUES ('e', 1, 'email', 'a@example.com', 'active', 's', 'x', 10)");
  w.env.DB.prepare('INSERT INTO alert_counts VALUES (?, ?, ?)').bind('email:e', new Date().toISOString().slice(0, 10), alerts.DAILY.email_one).run();
  await alerts.deliver(w.env, async () => [sign(11)]);
  assert.equal(w.mails.length, 0);
  assert.equal(w.rows()[0].last_sign_id, 10);
});

test('messages: counts, plural, the rest is counted, length fits Telegram', () => {
  const many = Array.from({ length: 14 }, (_, i) => sign(i, { note: 'n'.repeat(400) }));
  const text = alerts.telegramText(many);
  assert.match(text, /^14 new signs/); assert.match(text, /4 more: https:\/\/auspexagent\.com/); assert.ok(text.length <= 4096);
  assert.match(alerts.telegramText([sign(1)]), /^1 new sign\n/);
  const m = alerts.mail([sign(1, { source_url: 'javascript:alert(1)' })], 'https://auspexagent.com/v1/alerts/stop?id=1&t=2');
  assert.ok(!m.html.includes('javascript:'));
  assert.ok(matches({ symbols: '[]', kinds: '["check"]' }, sign(1, { kind: 'check' })));
});

test('labels: a first deployment is not called a change', () => {
  const dkng = sign(1, { kind: 'contract', symbol: 'DKNG', token_kind: 'stock', note: 'Proxy beacon changed: none → 0xe10b6f6b275de231345c20d14ab812db62151b00' });
  assert.equal(labelOf(dkng), 'Contract deployed');
  assert.match(line(dkng), /^Contract deployed · DKNG/);
  assert.match(alerts.telegramText([dkng]), /Contract deployed · DKNG/);
  assert.equal(labelOf({ ...dkng, note: 'Proxy beacon changed: 0xe10b → 0xaaaa' }), 'Contract change');
  assert.equal(labelOf({ ...dkng, token_kind: 'watched' }), 'Contract change');
  assert.equal(labelOf(sign(2, { kind: 'contract', note: undefined })), 'Contract change');
});
