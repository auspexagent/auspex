// Shared by the Worker and scripts/backfill.mjs.

const ENTRY = /erc20Token\(\s*'[^']*',\s*'(hoodeth:[a-z0-9]+)',\s*'([^']*)',\s*(\d+),\s*'(0x[0-9a-fA-F]{40})'/g;

/** BitGo hoodethTokens.ts source -> Map<key, {symbol, name, decimals, address}> */
export function parseRegistry(src) {
  const out = new Map();
  for (const m of src.matchAll(ENTRY)) {
    out.set(m[1], { symbol: m[1].slice(8).toUpperCase(), name: m[2], decimals: Number(m[3]), address: m[4].toLowerCase() });
  }
  return out;
}

const STABLES = new Set(['hoodeth:usdg', 'hoodeth:rlusd']);

/** stock: Robinhood stock token, stable: stablecoin, token: everything else (memecoins, project tokens) */
export function classify(t) {
  const key = 'hoodeth:' + t.symbol.toLowerCase();
  if (STABLES.has(key)) return 'stable';
  if (t.name.includes('Robinhood')) return 'stock';
  return 'token';
}

/** Chainlink reference-data-directory JSON -> [{name, ticker, assetClass, proxy}] */
export function parseFeeds(list) {
  return list
    .filter((f) => f.proxyAddress && f.name)
    .map((f) => {
      const rh = /^Robinhood\s+([A-Z.]+)/.exec(f.name);
      const plain = /^([A-Z0-9.]+)\s*[/-]/.exec(f.name);
      return {
        name: f.name,
        ticker: (rh ? rh[1] : plain ? plain[1] : f.name).toUpperCase(),
        assetClass: rh ? 'stock' : 'crypto',
        proxy: f.proxyAddress.toLowerCase(),
      };
    });
}
