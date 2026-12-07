import test from 'node:test';
import assert from 'node:assert/strict';
import { check, MODEL, MAX_TOKENS } from '../worker/ask.js';

const H = (o = {}) => new Headers({ 'x-e2ee-version': '2', 'x-client-pub-key': '04ab', 'x-model-pub-key': '04cd', 'x-e2ee-nonce': 'ef01', 'x-e2ee-timestamp': '1796650000', ...o });
const body = (o = {}) => ({ model: MODEL, max_tokens: 500, stream: false, messages: [{ role: 'system', content: 'aa11' }, { role: 'user', content: 'bb22' }], ...o });

test('accepts an encrypted request', () => assert.equal(check(body(), H()), null));
test('refuses plain text content', () => assert.equal(check(body({ messages: [{ role: 'user', content: 'hello there' }] }), H()), 'messages_must_be_encrypted'));
test('refuses missing E2EE headers', () => assert.equal(check(body(), new Headers({ 'x-e2ee-version': '2' })), 'e2ee_headers_required'));
test('refuses E2EE v1 or none', () => assert.equal(check(body(), H({ 'x-e2ee-version': '1' })), 'e2ee_required'));
test('refuses other models', () => assert.equal(check(body({ model: 'kimi-k3' }), H()), 'model_not_allowed'));
test('caps max_tokens', () => assert.equal(check(body({ max_tokens: MAX_TOKENS + 1 }), H()), `max_tokens_1_to_${MAX_TOKENS}`));
test('refuses tools and other fields', () => assert.equal(check(body({ tools: [] }), H()), 'field_not_allowed:tools'));
test('refuses streaming', () => assert.equal(check(body({ stream: true }), H()), 'stream_not_supported'));
test('refuses assistant turns and too many messages', () => {
  assert.equal(check(body({ messages: [{ role: 'assistant', content: 'aa' }] }), H()), 'messages_must_be_encrypted');
  assert.equal(check(body({ messages: Array(4).fill({ role: 'user', content: 'aa' }) }), H()), 'messages_1_to_3');
});
