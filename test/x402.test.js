import { test } from 'node:test';
import assert from 'node:assert/strict';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { readPayment, termsMatch, requirements, paid, PAY_TO, USDG, NETWORK, index } from '../worker/x402.js';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64');
const fromB64 = (s) => JSON.parse(Buffer.from(s, 'base64').toString());

function db() {
  const nonces = new Set(), payments = [];
  return {
    nonces, payments,
    prepare(sql) {
      return { bind: (...a) => ({ run: async () => {
        if (sql.startsWith('INSERT INTO x402_nonces')) { if (nonces.has(a[0])) return { meta: { changes: 0 } }; nonces.add(a[0]); return { meta: { changes: 1 } }; }
        if (sql.startsWith('DELETE FROM x402_nonces')) { nonces.delete(a[0]); return { meta: { changes: 1 } }; }
        if (sql.startsWith('INSERT INTO payments')) { payments.push(a); return { meta: { changes: 1 } }; }
        throw new Error(sql);
      } }) };
    },
  };
}

async function signed(req, over = {}) {
  const acct = privateKeyToAccount(generatePrivateKey());
  const now = Math.floor(Date.now() / 1000);
  const a = { from: acct.address, to: req.payTo, value: req.amount, validAfter: String(now - 60), validBefore: String(now + 120), nonce: `0x${'ab'.repeat(32)}`, ...over };
  const signature = await acct.signTypedData({
    domain: { name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: USDG },
    types: { TransferWithAuthorization: ['from:address', 'to:address', 'value:uint256', 'validAfter:uint256', 'validBefore:uint256', 'nonce:bytes32'].map((x) => ({ name: x.split(':')[0], type: x.split(':')[1] })) },
    primaryType: 'TransferWithAuthorization',
    message: { ...a, value: BigInt(a.value), validAfter: BigInt(a.validAfter), validBefore: BigInt(a.validBefore) },
  });
  return { x402Version: 2, accepted: req, payload: { signature, authorization: a } };
}

const url = new URL('https://auspexagent.com/x402/brief/CASHCAT');
const reqWith = (p) => new Request(url, { headers: p ? { 'payment-signature': b64(p) } : {} });
const fac = (verify, settle) => async (u) => ({ status: 200, json: async () => (u.endsWith('/verify') ? verify : settle) });

test('quote pays USDG on Robinhood Chain to the builder wallet', () => {
  const r = requirements('brief');
  assert.deepEqual([r.network, r.asset, r.payTo, r.amount, r.extra.name], [NETWORK, USDG, PAY_TO, '10000', 'Global Dollar']);
  assert.equal(requirements('export').amount, '50000');
  assert.equal(index({}).resources.length, 2);
});

test('no payment gets 402 with the quote in body and header', async () => {
  const env = { DB: db() };
  const r = await paid(reqWith(null), env, url, 'brief', async () => { throw new Error('must not build'); });
  assert.equal(r.status, 402);
  const body = await r.json();
  assert.deepEqual(fromB64(r.headers.get('payment-required')), body);
  assert.equal(body.accepts[0].payTo, PAY_TO);
});

test('readPayment rejects junk and termsMatch catches wrong amount, payee and expiry', async () => {
  assert.equal(readPayment(new Request(url, { headers: { 'payment-signature': 'not base64!' } })), 'bad');
  const q = requirements('brief');
  assert.equal(termsMatch(await signed(q), q), null);
  assert.match(termsMatch(await signed(q, { value: '1' }), q), /amount/);
  assert.match(termsMatch(await signed(q, { to: '0x0000000000000000000000000000000000000001' }), q), /recipient/);
  assert.match(termsMatch(await signed(q, { validBefore: '1' }), q), /expired/);
});

test('valid payment: verify, build, settle, receipt; nonce can not be reused', async () => {
  const env = { DB: db() };
  const p = await signed(requirements('brief'));
  const tx = `0x${'cd'.repeat(32)}`;
  const f = fac({ isValid: true, payer: p.payload.authorization.from }, { success: true, transaction: tx, payer: p.payload.authorization.from });
  const r = await paid(reqWith(p), env, url, 'brief', async () => ({ status: 200, body: { brief: { symbol: 'CASHCAT' } } }), f);
  assert.equal(r.status, 200);
  const body = await r.json();
  assert.equal(body.brief.symbol, 'CASHCAT');
  assert.equal(body.payment.transaction, tx);
  assert.equal(fromB64(r.headers.get('payment-response')).transaction, tx);
  assert.equal(env.DB.payments.length, 1);
  const again = await paid(reqWith(p), env, url, 'brief', async () => ({ status: 200, body: {} }), f);
  assert.equal((await again.json()).error, 'nonce_already_used');
});

test('failed verify, failed build or failed settle charge nothing and free the nonce', async () => {
  const q = requirements('brief');
  for (const [verify, settle, buildStatus, want] of [
    [{ isValid: false, invalidReason: 'insufficient_funds' }, {}, 200, 402],
    [{ isValid: true }, {}, 404, 404],
    [{ isValid: true }, { success: false, errorReason: 'boom' }, 200, 402],
  ]) {
    const env = { DB: db() };
    const r = await paid(reqWith(await signed(q)), env, url, 'brief', async () => ({ status: buildStatus, body: { error: 'x' } }), fac(verify, settle));
    assert.equal(r.status, want);
    assert.ok((await r.json()).not_charged);
    assert.equal(env.DB.nonces.size, 0);
    assert.equal(env.DB.payments.length, 0);
  }
});

const HOLD = { AUSPEX_TOKEN: '0x5f1637c4ad068f4ac79c20935f882f63bab9f85a', AUSPEX_DECIMALS: '18', TIER_HOLDER_MIN: '1000000' };
const whole = (n) => (BigInt(n) * 10n ** 18n).toString();

test('holder price: second quote at half, only with holder tiers on', async () => {
  assert.equal((await (await paid(reqWith(null), { DB: db() }, url, 'brief', async () => ({}))).json()).accepts.length, 1);
  const body = await (await paid(reqWith(null), { DB: db(), ...HOLD }, url, 'brief', async () => ({}))).json();
  assert.deepEqual(body.accepts.map((q) => q.amount), ['10000', '5000']);
  assert.equal(body.accepts[1].extra.price, 'holder');
  assert.equal(body.accepts[1].extra.name, 'Global Dollar');
  const ix = index(HOLD);
  assert.deepEqual(ix.resources.map((r) => r.holder_price_usd), ['0.005', '0.025']);
  assert.equal(ix.holder_price.min_whole_tokens, '1000000');
});

test('holder price is charged only when the payer holds enough, read before verify', async () => {
  const q = requirements('brief', HOLD, true);
  const tx = `0x${'ef'.repeat(32)}`;
  let calls = 0;
  const f = async (u) => { calls++; return { status: 200, json: async () => (u.endsWith('/verify') ? { isValid: true } : { success: true, transaction: tx }) }; };
  const build = async () => ({ status: 200, body: { brief: {} } });
  // Short of the minimum: refused, the facilitator is never called, nonce stays free.
  const env1 = { DB: db(), ...HOLD };
  const short = await paid(reqWith(await signed(q)), env1, url, 'brief', build, f, async () => whole(999999));
  assert.equal(short.status, 402);
  assert.match((await short.json()).error, /holder_price_needs_1000000_auspex/);
  assert.equal(calls, 0);
  assert.equal(env1.DB.nonces.size, 0);
  // Chain unreadable: refused, not charged.
  const down = await paid(reqWith(await signed(q)), { DB: db(), ...HOLD }, url, 'brief', build, f, async () => { throw new Error('rpc'); });
  assert.match((await down.json()).error, /holder_balance_unreadable/);
  // Enough: settled at 5000 with price 'holder'.
  const env2 = { DB: db(), ...HOLD };
  const ok = await paid(reqWith(await signed(q)), env2, url, 'brief', build, f, async () => whole(1000000));
  assert.equal(ok.status, 200);
  const b = await ok.json();
  assert.deepEqual([b.payment.amount, b.payment.price], ['5000', 'holder']);
  assert.equal(env2.DB.payments[0][3], '5000');
  // Without holder tiers the half amount is just a wrong amount.
  const off = await paid(reqWith(await signed(q)), { DB: db() }, url, 'brief', build, f, async () => whole(5000000));
  assert.match((await off.json()).error, /amount 5000 does not match/);
});
