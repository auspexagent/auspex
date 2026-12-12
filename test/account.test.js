import { test } from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { createSiweMessage } from 'viem/siwe';
import { checkSignIn, tierOf, holderTiersOn, LIMITS } from '../worker/account.js';

const url = new URL('https://auspexagent.com/v1/auth/verify');

// Just enough of D1 for the nonce check: a nonce can be used once.
function dbWith(nonces) {
  const live = new Set(nonces);
  return {
    prepare: (sql) => ({
      bind: (...a) => ({
        first: async () => {
          if (sql.startsWith('UPDATE auth_nonces')) { if (!live.has(a[0])) return null; live.delete(a[0]); return { nonce: a[0] }; }
          return null;
        },
        run: async () => ({ meta: { changes: 1 } }),
      }),
    }),
  };
}

const noChain = { verifyMessage: async () => false };

async function signed(over = {}) {
  const acct = privateKeyToAccount(generatePrivateKey());
  const message = createSiweMessage({ address: acct.address, chainId: 4663, domain: 'auspexagent.com', nonce: 'abcdef123456abcdef123456', uri: 'https://auspexagent.com', version: '1', issuedAt: new Date(), statement: 'Sign in to Auspex.', ...over });
  return { acct, message, signature: await acct.signMessage({ message }) };
}

test('a fresh signed message signs in once, and the nonce can not be reused', async () => {
  const { acct, message, signature } = await signed();
  const env = { DB: dbWith(['abcdef123456abcdef123456']) };
  assert.equal(await checkSignIn(env, url, message, signature, { client: noChain }), acct.address.toLowerCase());
  await assert.rejects(checkSignIn(env, url, message, signature, { client: noChain }), /nonce_used_or_expired/);
});

test('wrong domain, wrong chain, old message or someone else signing are refused', async () => {
  const env = () => ({ DB: dbWith(['abcdef123456abcdef123456']) });
  const a = await signed({ domain: 'evil.example' });
  await assert.rejects(checkSignIn(env(), url, a.message, a.signature, { client: noChain }), /wrong_domain/);
  const b = await signed({ chainId: 1 });
  await assert.rejects(checkSignIn(env(), url, b.message, b.signature, { client: noChain }), /wrong_chain/);
  const c = await signed({ issuedAt: new Date(Date.now() - 3600e3) });
  await assert.rejects(checkSignIn(env(), url, c.message, c.signature, { client: noChain }), /message_expired/);
  const d = await signed();
  const other = privateKeyToAccount(generatePrivateKey());
  const forged = await other.signMessage({ message: d.message });
  await assert.rejects(checkSignIn(env(), url, d.message, forged, { client: noChain }), /bad_signature/);
});

test('holder tiers stay off until the token is set; everyone signed in is free', async () => {
  assert.equal(holderTiersOn({}), false);
  assert.equal(await tierOf({}, { id: 1, address: '0x' + '1'.repeat(40) }), 'free');
  assert.equal(holderTiersOn({ AUSPEX_TOKEN: '0x' + 'a'.repeat(40) }), true);
});

test('visitors read the last 30 days with a per-IP limit and no private asks', () => {
  assert.equal(LIMITS.anon.signs_delay_minutes, 0);
  assert.equal(LIMITS.anon.history_days, 30);
  assert.equal(LIMITS.anon.signs_max, 25);
  assert.equal(LIMITS.anon.per_minute, 60);
  assert.equal(LIMITS.anon.ask_per_day, 0);
  assert.ok(LIMITS.free.ask_per_day > 0 && LIMITS.holder.ask_per_day > LIMITS.free.ask_per_day);
});

test('an API key in ?key= works on GET only', async () => {
  const { who } = await import('../worker/account.js');
  const seen = [];
  const env = { DB: { prepare: () => ({ bind: (h) => ({ first: async () => { seen.push(h); return null; } }) }) } };
  const k = 'ak_' + 'a'.repeat(40);
  const get = new Request(`https://auspexagent.com/v1/signs?key=${k}`);
  assert.deepEqual(await who(get, env, new URL(get.url)), { invalid: true });
  const post = new Request(`https://auspexagent.com/v1/watch?key=${k}`, { method: 'POST' });
  assert.equal(await who(post, env, new URL(post.url)), null);
  assert.equal(seen.length, 1);
});

test('partner tier: a wallet with enough of a partner token and no AUSPEX tier gets the partner limits', async () => {
  const { partnerOf, partners } = await import('../worker/account.js');
  const PAPA = '0x8adB88F79c991d572D82144aE6CA8516df2420FC';
  const env = { PARTNERS: JSON.stringify([{ id: 'papa', name: 'Paparazzi', symbol: 'PAPA', token: PAPA, decimals: 18, min: '1000000' }, { id: 'BAD', token: 'x', min: '1' }]) };
  assert.deepEqual(partners(env).map((p) => p.id), ['papa']);
  assert.deepEqual(partners({ PARTNERS: 'not json' }), []);
  const wei = (n) => (BigInt(n) * 10n ** 18n).toString();
  const acct = () => ({ id: 1, address: '0x' + '1'.repeat(40) });
  let asked;
  const enough = async (_e, _a, token) => { asked = token; return wei(1_000_000); };
  assert.equal((await partnerOf(env, acct(), enough))?.symbol, 'PAPA');
  assert.equal(asked, PAPA);
  assert.equal(await partnerOf(env, acct(), async () => wei(999_999)), null);
  // A fresh cached answer is used without reading the chain again.
  const cached = { ...acct(), partner: 'papa', partner_at: new Date().toISOString() };
  assert.equal((await partnerOf(env, cached, async () => { throw new Error('should not read'); }))?.id, 'papa');
  assert.equal(await partnerOf({}, acct(), enough), null);
  assert.ok(LIMITS.partner.ask_per_day > LIMITS.free.ask_per_day && LIMITS.partner.ask_per_day < LIMITS.holder.ask_per_day);
  assert.ok(LIMITS.partner.watches > LIMITS.free.watches && LIMITS.partner.watches < LIMITS.holder.watches);
});
