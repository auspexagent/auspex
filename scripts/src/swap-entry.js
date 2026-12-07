// Built into public/vendor/swap.js by: npm run build:swap
// Rebuilds a Private Swap order from what the user asked for and compares it with OffRouter's quote.
// Same rule as OffRouter's own page: the wallet is asked to sign or send only if every byte matches.
import { hashTypedData, encodeFunctionData, getAddress } from 'viem';

const ETH = '0x0000000000000000000000000000000000000000';
const INTENT = { Intent: [
  { name: 'tokenOut', type: 'address' }, { name: 'minAmountOut', type: 'uint256' },
  { name: 'recipient', type: 'address' }, { name: 'deadline', type: 'uint64' }, { name: 'salt', type: 'bytes32' }] };
const RWA = { ReceiveWithAuthorization: [
  { name: 'from', type: 'address' }, { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' },
  { name: 'validAfter', type: 'uint256' }, { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] };
const OPEN = { Open: [
  { name: 'token', type: 'address' }, { name: 'payer', type: 'address' }, { name: 'value', type: 'uint256' },
  { name: 'deadline', type: 'uint256' }, { name: 'nonce', type: 'bytes32' }] };
const OPEN_NATIVE = [{ type: 'function', name: 'openNative', stateMutability: 'payable',
  inputs: [{ name: 'nonce', type: 'bytes32' }, { name: 'deadline', type: 'uint256' }], outputs: [{ type: 'bytes32' }] }];

const lc = (a) => String(a).toLowerCase();
const plain = (o) => JSON.parse(JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));

export function orderHash(chainId, swap, i) {
  return hashTypedData({
    domain: { name: 'OffRouter Private Swap', version: '1', chainId, verifyingContract: swap },
    types: INTENT, primaryType: 'Intent',
    message: { tokenOut: getAddress(i.token_out), minAmountOut: BigInt(i.min_amount_out), recipient: getAddress(i.recipient), deadline: BigInt(i.deadline), salt: lc(i.salt) },
  });
}

// asked: { tokenIn, tokenOut, amountIn, payer, recipient }. desk: GET /v1/swap. q: POST /v1/swap/quote.
export function checkQuote(desk, asked, q) {
  const i = q?.intent;
  if (!i || !/^0x[0-9a-f]{64}$/i.test(i.salt ?? '') || !Number.isInteger(i.deadline)) throw new Error('The quote has no valid order. Nothing was signed.');
  if (lc(i.token_in) !== lc(asked.tokenIn) || lc(i.token_out) !== lc(asked.tokenOut) || String(i.amount_in) !== String(asked.amountIn)
    || lc(i.payer) !== lc(asked.payer) || lc(i.recipient) !== lc(asked.recipient ?? asked.payer) || String(i.min_amount_out) !== String(q.quote?.min_amount_out)) {
    throw new Error('The quoted order is not the one you asked for. Nothing was signed.');
  }
  const nonce = orderHash(desk.chain_id, desk.swap, i);
  if (lc(i.token_in) === ETH) {
    const data = encodeFunctionData({ abi: OPEN_NATIVE, functionName: 'openNative', args: [nonce, BigInt(i.deadline)] });
    if (q.method !== 'native' || !q.tx || lc(q.tx.to) !== lc(desk.swap) || String(q.tx.value) !== String(i.amount_in) || lc(q.tx.data) !== lc(data)) {
      throw new Error('The transaction to send does not match your order. Nothing was sent.');
    }
    return { method: 'native', tx: { to: desk.swap, value: BigInt(i.amount_in), data }, nonce };
  }
  const want = q.method === 'eip3009'
    ? { domain: { name: q.sign?.domain?.name, version: q.sign?.domain?.version, chainId: desk.chain_id, verifyingContract: getAddress(i.token_in) }, types: RWA, primaryType: 'ReceiveWithAuthorization',
        message: { from: getAddress(i.payer), to: desk.swap, value: BigInt(i.amount_in), validAfter: 0n, validBefore: BigInt(i.deadline), nonce } }
    : { domain: { name: 'OffRouter Private Swap', version: '1', chainId: desk.chain_id, verifyingContract: desk.swap }, types: OPEN, primaryType: 'Open',
        message: { token: getAddress(i.token_in), payer: getAddress(i.payer), value: BigInt(i.amount_in), deadline: BigInt(i.deadline), nonce } };
  const got = q.sign ?? {};
  const same = lc(got.domain?.verifyingContract) === lc(want.domain.verifyingContract) && got.domain?.chainId === want.domain.chainId
    && got.primaryType === want.primaryType && JSON.stringify(got.types) === JSON.stringify(want.types)
    && Object.keys(want.message).every((k) => lc(plain(want.message)[k]) === lc(got.message?.[k]))
    && Object.keys(got.message ?? {}).length === Object.keys(want.message).length;
  if (!same) throw new Error('The message to sign does not match your order. Nothing was signed.');
  return { method: q.method, typed: want, nonce };
}
