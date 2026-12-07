import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkQuote } from '../scripts/src/swap-entry.js';

// A real quote from OffRouter's desk (7 December 2026): 0.001 ETH -> USDG.
const q = JSON.parse(readFileSync(new URL('./fixtures/swap-quote-eth.json', import.meta.url)));
const desk = { chain_id: 4663, swap: '0x2B64C08086EDe360BA8F25Ea8e7201cade96d7A7' };
const asked = { tokenIn: q.intent.token_in, tokenOut: q.intent.token_out, amountIn: q.intent.amount_in, payer: q.intent.payer, recipient: q.intent.recipient };
const clone = () => JSON.parse(JSON.stringify(q));

test('rebuilds the openNative call byte for byte', () => {
  const r = checkQuote(desk, asked, q);
  assert.equal(r.method, 'native');
  assert.equal(r.tx.data.toLowerCase(), q.tx.data.toLowerCase());
});
test('refuses a different amount than asked', () => assert.throws(() => checkQuote(desk, { ...asked, amountIn: '2' }, q), /not the one you asked for/));
test('refuses a different recipient', () => assert.throws(() => checkQuote(desk, { ...asked, recipient: '0x000000000000000000000000000000000000dEaD' }, q), /not the one you asked for/));
test('refuses a changed minimum in the intent', () => {
  const t = clone(); t.intent.min_amount_out = '1';
  assert.throws(() => checkQuote(desk, asked, t), /not the one you asked for/);
});
test('refuses a transaction to another contract', () => {
  const t = clone(); t.tx.to = '0x000000000000000000000000000000000000dEaD';
  assert.throws(() => checkQuote(desk, asked, t), /does not match your order/);
});
test('refuses tampered calldata', () => {
  const t = clone(); t.tx.data = t.tx.data.slice(0, -1) + (t.tx.data.endsWith('0') ? '1' : '0');
  assert.throws(() => checkQuote(desk, asked, t), /does not match your order/);
});
