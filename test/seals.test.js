import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proofOf } from '../worker/seals.js';

test('registry signs need a BitGoJS commit or pull request', () => {
  assert.deepEqual(proofOf('registry', 'https://github.com/BitGo/BitGoJS/commit/ABCDEF1234'), { type: 'commit', id: 'abcdef1234' });
  assert.deepEqual(proofOf('registry', 'https://github.com/BitGo/BitGoJS/pull/5821/files'), { type: 'pull', id: '5821' });
  assert.ok(proofOf('registry', 'https://github.com/someone/BitGoJS/commit/abcdef1').err, 'other repos are refused');
  assert.ok(proofOf('registry', 'https://example.com').err);
});

test('wallet signs need a 32-byte transaction hash', () => {
  const tx = '0x' + 'Ab'.repeat(32);
  assert.deepEqual(proofOf('wallet', `https://robinhoodchain.blockscout.com/tx/${tx}`), { type: 'tx', id: tx.toLowerCase() });
  assert.ok(proofOf('wallet', '0x1234').err);
});

test('oracle signs need a 20-byte address, not a longer hash', () => {
  const a = '0x' + 'cD'.repeat(20);
  assert.deepEqual(proofOf('oracle', a), { type: 'proxy', id: a.toLowerCase() });
  assert.ok(proofOf('oracle', '0x' + 'ab'.repeat(32)).err);
});

test('other signs need an http(s) link', () => {
  assert.deepEqual(proofOf('other', 'https://example.com/a?b=1'), { type: 'url', id: 'https://example.com/a?b=1' });
  assert.ok(proofOf('other', 'javascript:alert(1)').err);
  assert.ok(proofOf('other', 'not a link').err);
});

test('probeLink: other-kind links open only on public https, never follow redirects', async () => {
  const { probeLink } = await import('../worker/seals.js');
  const calls = [];
  const fetcher = async (u, init) => { calls.push([u, init.redirect]); return { ok: false, status: 302 }; };
  for (const bad of ['http://10.0.0.1/', 'http://httpbin.org/get', 'https://127.0.0.1/', 'https://[::1]/', 'https://metadata.internal/', 'https://x.localhost/']) {
    assert.match(await probeLink(bad, fetcher), /^Not opened/);
  }
  assert.equal(calls.length, 0);
  assert.match(await probeLink('https://httpbin.org/redirect-to?url=x', fetcher), /redirects; not followed/);
  assert.deepEqual(calls, [['https://httpbin.org/redirect-to?url=x', 'manual']]);
  assert.match(await probeLink('https://example.org/', async () => ({ ok: true, status: 200 })), /^Link opens/);
  assert.match(await probeLink('https://example.org/', async () => { throw new Error('x'); }), /did not open/);
});
