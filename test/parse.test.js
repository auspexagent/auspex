import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRegistry, classify, parseFeeds } from '../worker/parse.js';

// Trimmed to the shape of BitGo's modules/statics/src/coins/hoodethTokens.ts.
const REGISTRY = `
export const hoodethTokens = [
  erc20Token(
    '1a2b3c4d-0000-4000-8000-000000000001',
    'hoodeth:tsla',
    'Tesla • Robinhood',
    18,
    '0x00000000000000000000000000000000000000AA',
    UnderlyingAsset['hoodeth:tsla'],
  ),
  erc20Token('1a2b3c4d-0000-4000-8000-000000000002', 'hoodeth:usdg', 'Global Dollar', 6, '0x00000000000000000000000000000000000000bb', UnderlyingAsset['hoodeth:usdg']),
  erc20Token('1a2b3c4d-0000-4000-8000-000000000003', 'hoodeth:cashcat', 'Cash Cat', 18, '0x00000000000000000000000000000000000000cc', UnderlyingAsset['hoodeth:cashcat']),
  // not a hoodeth entry, must be skipped
  erc20Token('1a2b3c4d-0000-4000-8000-000000000004', 'eth:usdc', 'USD Coin', 6, '0x00000000000000000000000000000000000000dd', UnderlyingAsset['eth:usdc']),
];`;

test('parseRegistry reads every hoodeth entry and nothing else', () => {
  const m = parseRegistry(REGISTRY);
  assert.deepEqual([...m.keys()], ['hoodeth:tsla', 'hoodeth:usdg', 'hoodeth:cashcat']);
  assert.deepEqual(m.get('hoodeth:tsla'), { symbol: 'TSLA', name: 'Tesla • Robinhood', decimals: 18, address: '0x00000000000000000000000000000000000000aa' });
});

test('classify: stock tokens, stablecoins, everything else', () => {
  const m = parseRegistry(REGISTRY);
  assert.equal(classify(m.get('hoodeth:tsla')), 'stock');
  assert.equal(classify(m.get('hoodeth:usdg')), 'stable');
  assert.equal(classify(m.get('hoodeth:cashcat')), 'token');
});

test('parseFeeds keeps feeds with a proxy and reads the ticker', () => {
  const feeds = parseFeeds([
    { name: 'Robinhood TSLA / USD', proxyAddress: '0x00000000000000000000000000000000000000AB' },
    { name: 'ETH / USD', proxyAddress: '0x00000000000000000000000000000000000000AC' },
    { name: 'BRK.B-USD', proxyAddress: '0x00000000000000000000000000000000000000AD' },
    { name: 'No proxy yet', proxyAddress: null },
  ]);
  assert.deepEqual(feeds.map((f) => [f.ticker, f.assetClass]), [['TSLA', 'stock'], ['ETH', 'crypto'], ['BRK.B', 'crypto']]);
  assert.equal(feeds[0].proxy, '0x00000000000000000000000000000000000000ab');
});

test('parseFeeds marks stock feeds that lack the Robinhood prefix', () => {
  const proxyAddress = '0x00000000000000000000000000000000000000AB';
  const feeds = parseFeeds([
    { name: 'GLD / USD', assetName: 'SPDR Gold Shares • Robinhood Token', docs: { assetClass: 'Crypto' }, proxyAddress },
    { name: 'ANT / USD', assetName: 'Anthropic', docs: { assetClass: 'Equities' }, proxyAddress },
    { name: 'WBTC / USD', assetName: 'Wrapped Bitcoin', docs: { assetClass: 'Crypto' }, proxyAddress },
  ]);
  assert.deepEqual(feeds.map((f) => [f.ticker, f.assetClass]), [['GLD', 'stock'], ['ANT', 'stock'], ['WBTC', 'crypto']]);
});
