import test from 'node:test';
import assert from 'node:assert/strict';
import { check, MODEL, MODELS } from '../worker/ask.js';

const H = (o = {}) => new Headers({ 'x-e2ee-version': '2', 'x-client-pub-key': '04ab', 'x-model-pub-key': '04cd', 'x-e2ee-nonce': 'ef01', 'x-e2ee-timestamp': '1796650000', ...o });
const body = (o = {}) => ({ model: MODEL, max_tokens: 500, stream: false, messages: [{ role: 'system', content: 'aa11' }, { role: 'user', content: 'bb22' }], ...o });

test('accepts an encrypted request', () => assert.equal(check(body(), H()), null));
test('refuses plain text content', () => assert.equal(check(body({ messages: [{ role: 'user', content: 'hello there' }] }), H()), 'messages_must_be_encrypted'));
test('refuses missing E2EE headers', () => assert.equal(check(body(), new Headers({ 'x-e2ee-version': '2' })), 'e2ee_headers_required'));
test('refuses E2EE v1 or none', () => assert.equal(check(body(), H({ 'x-e2ee-version': '1' })), 'e2ee_v2_required'));
const H3 = (o = {}) => new Headers({ 'x-e2ee-version': '3', 'x-model-pub-key': '1ce8ab49', 'x-e2ee-encap': 'ab'.repeat(1120), 'x-e2ee-nonce': 'ef01', 'x-e2ee-timestamp': '1796650000', ...o });
test('Locksley takes E2EE v3 with the X-Wing ciphertext', () => {
  assert.equal(check(body({ model: 'locksley-27b' }), H3()), null);
  assert.equal(check(body({ model: 'locksley-27b' }), H()), 'e2ee_v3_required');
  assert.equal(check(body({ model: 'locksley-27b' }), H3({ 'x-e2ee-encap': '' })), 'e2ee_headers_required');
  assert.equal(check(body(), H3()), 'e2ee_v2_required');
});
test('refuses oversized E2EE headers', () => assert.equal(check(body(), H({ 'x-client-pub-key': 'a'.repeat(201) })), 'e2ee_headers_required'));
test('refuses other models', () => assert.equal(check(body({ model: 'kimi-k3' }), H()), 'model_not_allowed'));
test('caps max_tokens per model', () => {
  for (const m of MODELS) {
    const h = m.version === '3' ? H3() : H();
    assert.equal(check(body({ model: m.id, max_tokens: m.max_tokens }), h), null);
    assert.equal(check(body({ model: m.id, max_tokens: m.max_tokens + 1 }), h), `max_tokens_1_to_${m.max_tokens}`);
  }
});
test('fallback models are allowed, primary first', () => {
  assert.equal(MODELS[0].id, MODEL);
  assert.ok(MODELS.length >= 2);
  for (const m of MODELS) assert.equal(check(body({ model: m.id }), m.version === '3' ? H3() : H()), null);
});
test('refuses tools and other fields', () => assert.equal(check(body({ tools: [] }), H()), 'field_not_allowed:tools'));
test('refuses streaming', () => assert.equal(check(body({ stream: true }), H()), 'stream_not_supported'));
test('refuses assistant turns and too many messages', () => {
  assert.equal(check(body({ messages: [{ role: 'assistant', content: 'aa' }] }), H()), 'messages_must_be_encrypted');
  assert.equal(check(body({ messages: Array(4).fill({ role: 'user', content: 'aa' }) }), H()), 'messages_1_to_3');
});

import { ask } from '../worker/ask.js';
// A fake D1: answers COUNT queries from a table of counts keyed by a word in the SQL.
const fakeDb = (counts) => ({ prepare: (sql) => ({ bind: () => ({ first: async () => ({ n: sql.includes('account_id IS NULL') ? (sql.includes('ip_hash') ? counts.visitorMine : counts.visitorAll) : 0 }), run: async () => ({}) }) }) });
const json = (o, status) => new Response(JSON.stringify(o), { status });
const req = () => new Request('https://auspexagent.com/v1/ask', { method: 'POST', headers: H({ 'cf-connecting-ip': '1.2.3.4' }), body: JSON.stringify(body()) });

test('visitors get 2 questions a day, then a sign-in hint', async () => {
  const r = await ask(req(), { OFFROUTER_KEY: 'k', DB: fakeDb({ visitorMine: 2, visitorAll: 2 }) }, json, null);
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, 'account_required');
});

test('the visitor budget for the whole site caps visitors', async () => {
  const r = await ask(req(), { OFFROUTER_KEY: 'k', DB: fakeDb({ visitorMine: 0, visitorAll: 40 }) }, json, null);
  assert.equal(r.status, 401);
});

test('a visitor under the limit is forwarded to OffRouter', async () => {
  const real = globalThis.fetch;
  let sent = null;
  globalThis.fetch = async (url, init) => { sent = { url, init }; return new Response('{"ok":1}', { status: 200, headers: { 'x-e2ee-applied': 'true' } }); };
  try {
    const r = await ask(req(), { OFFROUTER_KEY: 'k', DB: fakeDb({ visitorMine: 1, visitorAll: 5 }) }, json, null);
    assert.equal(r.status, 200);
    assert.match(sent.url, /offrouter\.org\/v1\/chat\/completions$/);
    assert.equal(sent.init.headers.authorization, 'Bearer k');
  } finally { globalThis.fetch = real; }
});
