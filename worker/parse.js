// Shared by the Worker and scripts/backfill.mjs.

// Names with an apostrophe ("Kohl's Corporation") are written in double quotes, so both quote styles count.
const ENTRY = /erc20Token\(\s*'[^']*',\s*'(hoodeth:[a-z0-9]+)',\s*(?:'([^']*)'|"([^"]*)"),\s*(\d+),\s*'(0x[0-9a-fA-F]{40})'/g;

/** BitGo hoodethTokens.ts source -> Map<key, {symbol, name, decimals, address}> */
export function parseRegistry(src) {
  const out = new Map();
  for (const m of src.matchAll(ENTRY)) {
    out.set(m[1], { symbol: m[1].slice(8).toUpperCase(), name: m[2] ?? m[3], decimals: Number(m[4]), address: m[5].toLowerCase() });
  }
  return out;
}

/** BitGo ofcHoodethTokens.ts source -> Set of the matching registry keys ('ofchoodeth:amd' -> 'hoodeth:amd'). Testnet entries are skipped. */
export function parseOfc(src) {
  return new Set([...src.matchAll(/'ofchoodeth:([a-z0-9]+)'/g)].map((m) => `hoodeth:${m[1]}`));
}

/** Unified diff of hoodethTokens.ts (a pull request's patch) -> registry entries on added lines, mainnet only. */
export function parsePatch(patch) {
  const added = (patch ?? '').split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1)).join('\n');
  return parseRegistry(added);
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
      // Some stock feeds lack the "Robinhood" prefix: GLD / USD is only marked by its asset name, ANT / USD by its class.
      const stock = rh || /Robinhood Token/.test(f.assetName ?? '') || /^Equit/.test(f.docs?.assetClass ?? '');
      return {
        name: f.name,
        ticker: (rh ? rh[1] : plain ? plain[1] : f.name).toUpperCase(),
        assetClass: stock ? 'stock' : 'crypto',
        proxy: f.proxyAddress.toLowerCase(),
      };
    });
}

const text = (html) => html.replace(/<[^>]+>/g, '').replace(/&#x27;|&#39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/** Robinhood's "Crypto availability" help page -> [{name, symbol}] of the crypto its table marks tradable in the app. */
export function parseAvailability(html) {
  for (const table of html.match(/<table[\s\S]*?<\/table>/g) ?? []) {
    const rows = (table.match(/<tr[\s\S]*?<\/tr>/g) ?? []).map((r) => (r.match(/<t[dh][\s\S]*?<\/t[dh]>/g) ?? []).map(text));
    const cols = (rows[0] ?? []).flatMap((h, i) => (/^tradable in-app/i.test(h) ? [i] : []));
    if (!cols.length) continue;
    return rows.slice(1).flatMap((c) => {
      const m = /^(.+?)\s*\(([A-Za-z0-9.]+)\)/.exec(c[0] ?? '');
      return m && cols.some((i) => /^yes/i.test(c[i] ?? '')) ? [{ name: m[1], symbol: m[2].toUpperCase() }] : [];
    });
  }
  return [];
}

const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Is this row of Robinhood's table the given registry token? Tickers repeat across chains, so the names must agree too. */
export function sameAsset(row, token) {
  if (row.symbol !== token.symbol || token.kind === 'stock') return false;
  if (token.kind === 'stable') return true;
  const a = plain(row.name), b = plain(token.name);
  return a === b || (Math.min(a.length, b.length) > 3 && (a.includes(b) || b.includes(a)));
}
