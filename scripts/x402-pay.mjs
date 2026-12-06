// Pays for one Auspex x402 call with USDG on Robinhood Chain and prints the response.
//   PAYER_KEY=0x… node scripts/x402-pay.mjs /x402/brief/CASHCAT [out.json]
// With out.json the whole paid response is saved there (check a brief with scripts/verify-brief.mjs out.json).
// The key is read from the environment and never printed. Without PAYER_KEY it only shows the 402 quote.
import { privateKeyToAccount } from 'viem/accounts';
import { randomBytes } from 'node:crypto';

const base = process.env.AUSPEX_URL ?? 'https://auspexagent.com';
const path = process.argv[2] ?? '/x402/brief/CASHCAT';
const url = new URL(path, base);

const quoteRes = await fetch(url);
const quote = await quoteRes.json();
if (quoteRes.status !== 402) { console.log(quoteRes.status, JSON.stringify(quote, null, 2)); process.exit(0); }
const req = quote.accepts[0];
console.log(`quote: ${Number(req.amount) / 1e6} USDG to ${req.payTo} on ${req.network}`);
if (!process.env.PAYER_KEY) { console.log('set PAYER_KEY to pay'); process.exit(0); }

const account = privateKeyToAccount(process.env.PAYER_KEY);
const now = Math.floor(Date.now() / 1000);
const authorization = { from: account.address, to: req.payTo, value: req.amount, validAfter: String(now - 60), validBefore: String(now + req.maxTimeoutSeconds), nonce: `0x${randomBytes(32).toString('hex')}` };
const signature = await account.signTypedData({
  domain: { name: req.extra.name, version: req.extra.version, chainId: Number(req.network.split(':')[1]), verifyingContract: req.asset },
  types: { TransferWithAuthorization: [
    { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
  ] },
  primaryType: 'TransferWithAuthorization',
  message: { ...authorization, value: BigInt(authorization.value), validAfter: BigInt(authorization.validAfter), validBefore: BigInt(authorization.validBefore) },
});
const header = Buffer.from(JSON.stringify({ x402Version: 2, accepted: req, resource: quote.resource, payload: { signature, authorization } })).toString('base64');
const res = await fetch(url, { headers: { 'payment-signature': header } });
const body = await res.json();
if (process.argv[3]) (await import('node:fs')).writeFileSync(process.argv[3], JSON.stringify(body, null, 2));
console.log(res.status, JSON.stringify(body.payment ?? body, null, 2));
