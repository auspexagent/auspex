import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { checkUrl, filters, matches, payload, hmac } from '../worker/watch.js';

test('checkUrl accepts public https hosts only', () => {
  assert.equal(checkUrl('https://hooks.example.org/a?b=1'), 'https://hooks.example.org/a?b=1');
  for (const [u, why] of [
    ['http://hooks.example.org/a', 'url_https_only'],
    ['https://127.0.0.1/x', 'url_public_host_only'],
    ['https://[::1]/x', 'url_public_host_only'],
    ['https://localhost/x', 'url_public_host_only'],
    ['https://box.internal/x', 'url_public_host_only'],
    ['https://u:p@hooks.example.org/', 'url_no_credentials'],
    ['https://hooks.example.org:8443/', 'url_port_443_only'],
    ['https://auspexagent.com/v1/watch', 'url_not_self'],
    ['not a url', 'url_invalid'],
  ]) assert.throws(() => checkUrl(u), { message: why }, u);
});

test('filters normalise symbols and drop unknown kinds', () => {
  assert.deepEqual(filters({ symbols: ['cashcat', 'CASHCAT', 'bad symbol!'], kinds: ['registry', 'nope'] }), { symbols: ['CASHCAT'], kinds: ['registry'] });
  assert.throws(() => filters({ symbols: Array.from({ length: 51 }, (_, i) => `T${i}`) }), { message: 'too_many_symbols' });
});

test('matches applies symbol and kind filters; empty means all', () => {
  const s = { kind: 'proposed', symbol: 'CASHCAT' };
  assert.ok(matches({ symbols: '[]', kinds: '[]' }, s));
  assert.ok(matches({ symbols: '["CASHCAT"]', kinds: '["proposed"]' }, s));
  assert.ok(!matches({ symbols: '["AAPL"]', kinds: '[]' }, s));
  assert.ok(!matches({ symbols: '[]', kinds: '["oracle"]' }, s));
});

test('payload is shaped for Discord, Slack and plain JSON', () => {
  const signs = [{ id: 1, kind: 'registry', symbol: 'CASHCAT', at: '2026-07-28T06:22:33Z', note: 'onboard', source_url: 'https://github.com/x' }];
  assert.ok(payload('https://discord.com/api/webhooks/1/abc', signs).content.includes('CASHCAT'));
  assert.ok(payload('https://hooks.slack.com/services/T/B/x', signs).text.includes('Custody registry'));
  const p = payload('https://hooks.example.org/a', signs);
  assert.equal(p.type, 'auspex.signs');
  assert.deepEqual(p.signs, signs);
});

test('hmac matches node:crypto HMAC-SHA256', async () => {
  assert.equal(await hmac('s3cret', '{"a":1}'), createHmac('sha256', 's3cret').update('{"a":1}').digest('hex'));
});
