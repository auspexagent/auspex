// x402 v2, scheme "exact", USDG on Robinhood Chain (eip155:4663). A paid call without a payment gets 402 with the
// quote in the body and, base64-encoded, in PAYMENT-REQUIRED. The client signs an EIP-3009 transfer of exactly the
// quoted amount to PAY_TO and resends the call with it in PAYMENT-SIGNATURE. Elsa's public facilitator verifies it,
// the response is built, then the transfer is settled (the facilitator pays the gas) and the response goes out with
// PAYMENT-RESPONSE. If anything fails before settlement, nothing is charged and the nonce can be used again.
//
// Holder price: a second quote at half the amount. It is accepted when the wallet that signs the transfer holds at
// least TIER_HOLDER_MIN whole AUSPEX when the call is made, read on chain before anything is verified or settled.
import { holderTiersOn, readBalance } from './account.js';

export const NETWORK = 'eip155:4663';
// Global Dollar (USDG, Paxos), 6 decimals. EIP-712 domain "Global Dollar" version "1".
export const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';
// The builder wallet that made Auspex in OffRouter Studio.
export const PAY_TO = '0x9242641911A5a9c79BE5427d78258eDbfd4c9658';
export const FACILITATOR = 'https://facilitator.heyelsa.build';
const TIMEOUT = 120;

/** Paid resources. amount is in USDG base units (6 decimals). */
export const PRICES = {
  brief: { amount: '10000', usd: '0.01', holder_amount: '5000', holder_usd: '0.005', description: 'One token in one call: registry entry, Chainlink feed, every sign, lead times, BitGo pull requests and source status, signed with ML-DSA-65.' },
  export: { amount: '50000', usd: '0.05', holder_amount: '25000', holder_usd: '0.025', description: 'Up to 1000 signs after since_id, oldest first, filterable by kind and symbol.' },
};

const b64 = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o))));
const addr = (v) => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v);

export const holderPriceOn = (env) => holderTiersOn(env) && /^[1-9][0-9]*$/.test(String(env.TIER_HOLDER_MIN ?? ''));
const holderNote = (env) => `Half price when the paying wallet holds at least ${Number(env.TIER_HOLDER_MIN).toLocaleString('en-US')} AUSPEX`;

export function requirements(name, env = {}, holder = false) {
  return {
    scheme: 'exact',
    network: NETWORK,
    amount: holder ? PRICES[name].holder_amount : PRICES[name].amount,
    asset: USDG,
    payTo: env.PAY_TO || PAY_TO,
    maxTimeoutSeconds: TIMEOUT,
    extra: { name: 'Global Dollar', version: '1', ...(holder ? { price: 'holder', needs: holderNote(env), token: env.AUSPEX_TOKEN } : {}) },
  };
}

/** The full price first, so a client that takes the first quote always pays an amount that works. */
export const quotes = (name, env = {}) => [requirements(name, env), ...(holderPriceOn(env) ? [requirements(name, env, true)] : [])];

/** Whole AUSPEX held by a wallet now, or null when the chain cannot be read. */
async function heldBy(env, address, read) {
  try { return BigInt(await read(env, address)) / 10n ** BigInt(Number(env.AUSPEX_DECIMALS ?? 18)); } catch { return null; }
}

export const resource = (url, name) => ({ url: `https://auspexagent.com${url.pathname}`, description: PRICES[name].description, mimeType: 'application/json' });

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-expose-headers': 'payment-required, payment-response', 'cache-control': 'no-store' };

export function paymentRequired(url, name, env, error = 'payment_required', extra = {}) {
  const body = { x402Version: 2, error, resource: resource(url, name), accepts: quotes(name, env), ...extra };
  return new Response(JSON.stringify(body), { status: 402, headers: { ...HEADERS, 'payment-required': b64(body) } });
}

/** Decoded PAYMENT-SIGNATURE (or legacy X-PAYMENT); null when absent, 'bad' when unreadable. */
export function readPayment(req) {
  const raw = req.headers.get('payment-signature') ?? req.headers.get('x-payment');
  if (!raw) return null;
  try {
    const p = JSON.parse(decodeURIComponent(escape(atob(raw.trim()))));
    const a = p?.payload?.authorization;
    if (p?.x402Version !== 2 || typeof p.payload?.signature !== 'string' || !a) return 'bad';
    if (!addr(a.from) || !addr(a.to) || !/^\d+$/.test(a.value) || !/^0x[0-9a-fA-F]{64}$/.test(a.nonce)) return 'bad';
    return p;
  } catch { return 'bad'; }
}

/** What the client signed must be exactly what was quoted. Returns a reason, or null when it matches. */
export function termsMatch(p, req) {
  const a = p.payload.authorization;
  if (p.accepted?.network && p.accepted.network !== req.network) return `network ${p.accepted.network} is not accepted; use ${req.network}`;
  if (p.accepted?.asset && p.accepted.asset.toLowerCase() !== req.asset.toLowerCase()) return 'asset does not match';
  if (a.value !== req.amount) return `amount ${a.value} does not match the quoted ${req.amount}`;
  if (a.to.toLowerCase() !== req.payTo.toLowerCase()) return 'recipient does not match payTo';
  if (Number(a.validBefore) * 1000 < Date.now() + 5000) return 'authorization expired';
  return null;
}

async function facilitator(env, path, p, req, res, fetcher = fetch) {
  const body = { x402Version: 2, paymentPayload: { ...p, accepted: req, resource: res }, paymentRequirements: req };
  const r = await fetcher(`${env.X402_FACILITATOR || FACILITATOR}/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

export async function lockNonce(db, p) {
  const a = p.payload.authorization;
  const r = await db.prepare('INSERT INTO x402_nonces (nonce, payer, at) VALUES (?, ?, ?) ON CONFLICT (nonce) DO NOTHING')
    .bind(a.nonce.toLowerCase(), a.from.toLowerCase(), new Date().toISOString()).run();
  return (r.meta?.changes ?? 0) > 0;
}
export const releaseNonce = (db, p) => db.prepare('DELETE FROM x402_nonces WHERE nonce = ?').bind(p.payload.authorization.nonce.toLowerCase()).run();

/** Anyone can check they were not charged: the authorization stays unused on the token contract. */
const notCharged = (p) => ({
  token: USDG,
  check: `authorizationState(${p.payload.authorization.from}, ${p.payload.authorization.nonce}) on USDG returns false: this signed transfer was never used. After validBefore it can never be used.`,
});

/**
 * Runs a paid call. build() returns { status, body } for the paid response; it only runs after the payment
 * verified, and it is only charged for when status is 200.
 */
export async function paid(req, env, url, name, build, fetcher = fetch, read = readBalance) {
  const p = readPayment(req);
  if (!p) return paymentRequired(url, name, env);
  if (p === 'bad') return paymentRequired(url, name, env, 'payment_unreadable');
  const holder = holderPriceOn(env) && p.payload.authorization.value === PRICES[name].holder_amount;
  const quote = requirements(name, env, holder);
  const mismatch = termsMatch(p, quote);
  if (mismatch) return paymentRequired(url, name, env, mismatch);
  if (holder) {
    const held = await heldBy(env, p.payload.authorization.from, read);
    if (held == null) return paymentRequired(url, name, env, 'holder_balance_unreadable: try again, or pay the full price');
    if (held < BigInt(env.TIER_HOLDER_MIN)) return paymentRequired(url, name, env, `holder_price_needs_${env.TIER_HOLDER_MIN}_auspex: ${p.payload.authorization.from} holds ${held}`);
  }
  const db = env.DB;
  if (!(await lockNonce(db, p))) return paymentRequired(url, name, env, 'nonce_already_used');
  const res = resource(url, name);
  let settled = false;
  try {
    const v = await facilitator(env, 'verify', p, quote, res, fetcher);
    if (!v.json?.isValid) {
      await releaseNonce(db, p);
      return paymentRequired(url, name, env, `payment_invalid: ${v.json?.invalidReason ?? v.json?.invalidMessage ?? `facilitator ${v.status}`}`, { not_charged: notCharged(p) });
    }
    const out = await build();
    if (out.status !== 200) {
      await releaseNonce(db, p);
      return new Response(JSON.stringify({ ...out.body, not_charged: notCharged(p) }), { status: out.status, headers: HEADERS });
    }
    const s = await facilitator(env, 'settle', p, quote, res, fetcher);
    if (!s.json?.success || !/^0x[0-9a-fA-F]{64}$/.test(s.json.transaction ?? '')) {
      await releaseNonce(db, p);
      return paymentRequired(url, name, env, `settle_failed: ${s.json?.errorReason ?? s.json?.errorMessage ?? `facilitator ${s.status}`}`, { not_charged: notCharged(p) });
    }
    settled = true;
    const payer = (s.json.payer ?? p.payload.authorization.from).toLowerCase();
    const at = new Date().toISOString();
    await db.prepare('INSERT INTO payments (nonce, payer, resource, amount, tx, at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(p.payload.authorization.nonce.toLowerCase(), payer, name, quote.amount, s.json.transaction, at).run().catch(() => {});
    const receipt = { network: NETWORK, transaction: s.json.transaction, payer, amount: quote.amount, price: holder ? 'holder' : 'full', asset: USDG, pay_to: quote.payTo, at };
    return new Response(JSON.stringify({ ...out.body, payment: receipt }), {
      status: 200,
      headers: { ...HEADERS, 'payment-response': b64({ success: true, transaction: s.json.transaction, network: NETWORK, payer }) },
    });
  } catch (e) {
    if (!settled) await releaseNonce(db, p).catch(() => {});
    return new Response(JSON.stringify({ error: 'server_error', not_charged: settled ? undefined : notCharged(p) }), { status: 500, headers: HEADERS });
  }
}

/** Discovery document for GET /x402. */
export function index(env) {
  return {
    x402Version: 2,
    note: 'The /v1 API is free: visitors read the last 30 days without a key, a free account (wallet sign-in at https://auspexagent.com/account) adds full history and higher limits. These paid resources need no account: one-call briefs signed with ML-DSA-65 and bulk export, paid per call.',
    facilitator: FACILITATOR,
    holder_price: holderPriceOn(env) ? { note: `${holderNote(env)} (${env.AUSPEX_TOKEN}) when the call is made. Sign the second quote in accepts; the balance is read on chain before anything is verified or settled.`, min_whole_tokens: env.TIER_HOLDER_MIN } : null,
    resources: [
      { path: '/x402/brief/{symbol}', method: 'GET', price_usd: PRICES.brief.usd, ...(holderPriceOn(env) ? { holder_price_usd: PRICES.brief.holder_usd } : {}), description: PRICES.brief.description, accepts: quotes('brief', env) },
      { path: '/x402/export?since_id=&kind=&symbol=', method: 'GET', price_usd: PRICES.export.usd, ...(holderPriceOn(env) ? { holder_price_usd: PRICES.export.holder_usd } : {}), description: PRICES.export.description, accepts: quotes('export', env) },
    ],
  };
}

/** The text a brief's ML-DSA-65 signature covers. body_sha256 is over the JSON of `brief` as returned. */
export const briefText = (symbol, bodySha, signedAt) => ['AUSPEX-PQ1 brief', `symbol=${symbol}`, `body_sha256=${bodySha}`, `signed_at=${signedAt}`].join('\n');
