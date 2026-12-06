import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRegistry, parseOfc, parsePatch } from '../worker/parse.js';

test('parseRegistry reads names written in double quotes', () => {
  const src = `erc20Token(
    '016e077a-fa0f-4cb1-88bd-119ffed412bd',
    'hoodeth:kss',
    "Kohl's Corporation • Robinhood",
    18,
    '0x12e3c047bf9aecaf9ddc98c05c31bfd1dd043993',
    UnderlyingAsset['hoodeth:kss'],`;
  assert.deepEqual(parseRegistry(src).get('hoodeth:kss'), { symbol: 'KSS', name: "Kohl's Corporation • Robinhood", decimals: 18, address: '0x12e3c047bf9aecaf9ddc98c05c31bfd1dd043993' });
});

test('parseOfc maps mainnet OFC ids to registry keys and skips testnet', () => {
  const src = `ofcerc20('a', 'ofchoodeth:amd', 'AMD', 18, UnderlyingAsset['hoodeth:amd']),
  tofcerc20('b', 'tofchoodeth:amzn', 'AMZN', 18, UnderlyingAsset['thoodeth:amzn']),
  ofcerc20('c', 'ofchoodeth:cashcat', 'Cash Cat', 18, UnderlyingAsset['hoodeth:cashcat']),`;
  assert.deepEqual([...parseOfc(src)], ['hoodeth:amd', 'hoodeth:cashcat']);
});

test('parsePatch reads only entries on added lines', () => {
  const patch = `@@ -3064,6 +3064,16 @@ export const hoodethTokens = [
     Networks.main.hoodeth,
     EVM_ERC20_TOKEN_FEATURES_EXCLUDE_SINGAPORE
   ),
+  erc20Token(
+    '6bf06fc1-6f8e-44fe-b995-817978dcfbb2',
+    'hoodeth:rlusd',
+    'Ripple USD',
+    18,
+    '0x8d58c0c60b8d6b88fa98b291a646db34d0f98258',
+    UnderlyingAsset['hoodeth:rlusd'],
+  ),
-  erc20Token('x', 'hoodeth:gone', 'Removed', 18, '0x00000000000000000000000000000000000000ee',
   erc20Token(
     '3493d608-fd3e-45dc-926d-783d54a8fe4d',
     'thoodeth:amzn',`;
  assert.deepEqual([...parsePatch(patch).keys()], ['hoodeth:rlusd']);
  assert.equal(parsePatch(undefined).size, 0);
});
