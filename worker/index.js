import { parseRegistry, parseFeeds, classify } from './parse.js';
import * as seals from './seals.js';
import * as anchor from './anchor.js';

const REPO = 'BitGo/BitGoJS';
const PATH = 'modules/statics/src/coins/hoodethTokens.ts';
const FEEDS = 'https://reference-data-directory.vercel.app/feeds-robinhood-mainnet.json';
const RPC = 'https://robinhood.drpc.org';
const UA = { 'User-Agent': 'auspex-indexer', Accept: 'application/vnd.github+json' };

const json = (data, status = 200, maxAge = 30) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': '*',
      'cache-control': `public, max-age=${maxAge}`,
    },
  });

const SIGN_SELECT = `
  SELECT s.id, s.kind, s.at, s.source_url, s.ref, s.note,
         COALESCE(t.symbol, s.ticker) AS symbol, t.name, t.kind AS token_kind, t.address
  FROM signs s LEFT JOIN tokens t ON t.key = s.token_key`;

async function stats(db) {
  const [kinds, feeds, signs, last, poll] = await Promise.all([
    db.prepare('SELECT kind, COUNT(*) n FROM tokens GROUP BY kind').all(),
    db.prepare('SELECT asset_class, COUNT(*) n FROM feeds GROUP BY asset_class').all(),
    db.prepare('SELECT kind, COUNT(*) n FROM signs WHERE baseline = 0 GROUP BY kind').all(),
    db.prepare(`${SIGN_SELECT} WHERE s.baseline = 0 ORDER BY s.at DESC LIMIT 1`).first(),
    db.prepare("SELECT v FROM meta WHERE k = 'last_poll'").first(),
  ]);
  const gaps = await gapData(db);
  const by = (rows, k) => Object.fromEntries(rows.results.map((r) => [r[k], r.n]));
  return {
    registry: by(kinds, 'kind'),
    feeds: by(feeds, 'asset_class'),
    signs: by(signs, 'kind'),
    last_sign: last,
    gaps: { stock_without_feed: gaps.stock_without_feed.length, feed_without_registry: gaps.feed_without_registry.length },
    last_poll: poll?.v ?? null,
  };
}

async function gapData(db) {
  const [stocks, feeds] = await Promise.all([
    db.prepare("SELECT symbol, name, address FROM tokens WHERE kind = 'stock' ORDER BY symbol").all(),
    db.prepare("SELECT ticker, name, proxy FROM feeds WHERE asset_class = 'stock' ORDER BY ticker").all(),
  ]);
  const fed = new Set(feeds.results.map((f) => f.ticker));
  const reg = new Set(stocks.results.map((s) => s.symbol));
  return {
    stock_without_feed: stocks.results.filter((s) => !fed.has(s.symbol)),
    feed_without_registry: feeds.results.filter((f) => !reg.has(f.ticker)),
    covered: stocks.results.filter((s) => fed.has(s.symbol)).map((s) => s.symbol),
  };
}

async function api(url, env) {
  const db = env.DB;
  const p = url.pathname;

  if (p === '/v1' || p === '/v1/') {
    return json({
      name: 'Auspex Signal API',
      note: 'Public records only. A sign is a public record, not a prediction.',
      endpoints: ['/v1/stats', '/v1/signs?kind=&limit=&before=', '/v1/tokens/{symbol}', '/v1/gaps', '/v1/gaps?view=summary', '/v1/sky', '/v1/head', 'POST /v1/seal', 'POST /v1/reveal', '/v1/seals', '/v1/seals/{commit}', '/v1/anchors', '/v1/anchors/{id}', '/v1/pq', '/v1/finders/{fingerprint}'],
    }, 200, 300);
  }
  if (p === '/v1/stats') return json(await stats(db));

  if (p === '/v1/head') {
    const r = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
    });
    const body = r.ok ? await r.json().catch(() => null) : null;
    if (!body?.result) return json({ error: 'rpc_unavailable' }, 502, 0);
    return json({ chain: 4663, block: parseInt(body.result, 16), at: new Date().toISOString() }, 200, 5);
  }

  if (p === '/v1/signs') {
    const kind = url.searchParams.get('kind');
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 30, 1), 200);
    const before = url.searchParams.get('before');
    const where = ['s.baseline = 0'];
    const args = [];
    if (kind) { where.push('s.kind = ?'); args.push(kind); }
    if (before) { where.push('s.at < ?'); args.push(before); }
    const rows = await db.prepare(`${SIGN_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.at DESC, s.id DESC LIMIT ?`)
      .bind(...args, limit).all();
    return json({ signs: rows.results });
  }

  const tm = /^\/v1\/tokens\/([A-Za-z0-9.]{1,24})$/.exec(p);
  if (tm) {
    const sym = tm[1].toUpperCase();
    const token = await db.prepare('SELECT * FROM tokens WHERE symbol = ?').bind(sym).first();
    const feed = await db.prepare('SELECT * FROM feeds WHERE ticker = ?').bind(sym).first();
    if (!token && !feed) return json({ error: 'not_found', symbol: sym }, 404);
    const signs = await db.prepare(`${SIGN_SELECT} WHERE (s.token_key = ? OR s.ticker = ?) ORDER BY s.at ASC`)
      .bind(token?.key ?? '', sym).all();
    return json({ token, feed, signs: signs.results });
  }

  if (p === '/v1/gaps') {
    const g = await gapData(db);
    if (url.searchParams.get('view') !== 'summary') return json(g, 200, 120);
    // Compact form for agents and scripts: counts and symbols only, with the time the sources were last read.
    const poll = await db.prepare("SELECT v FROM meta WHERE k = 'last_poll'").first();
    return json({
      read_at: poll?.v ?? null,
      counts: { stock_without_feed: g.stock_without_feed.length, feed_without_registry: g.feed_without_registry.length, covered: g.covered.length },
      stock_without_feed: g.stock_without_feed.map((s) => s.symbol),
      feed_without_registry: g.feed_without_registry.map((f) => f.ticker),
      covered: g.covered,
    }, 200, 120);
  }
  if (p === '/v1/seals') return seals.list(url, env, json);
  const sm = /^\/v1\/seals\/([0-9a-fA-F]{64})$/.exec(p);
  if (sm) return seals.get(sm[1], env, json, anchor);
  if (p === '/v1/anchors') return anchor.list(env, json);
  if (p === '/v1/pq' || p === '/.well-known/auspex-pq.json') return seals.keys(env, json);
  const fm = /^\/v1\/finders\/([0-9a-fA-F]{64})$/.exec(p);
  if (fm) return seals.finder(fm[1], env, json);
  const am = /^\/v1\/anchors\/(\d{1,9})$/.exec(p);
  if (am) return anchor.leaves(env, Number(am[1]), json);

  if (p === '/v1/sky') {
    const rows = await db.prepare(`
      SELECT t.symbol, t.kind,
        (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'registry') AS registry_at,
        (SELECT MIN(at) FROM signs WHERE token_key = t.key AND kind = 'listing') AS listed_at,
        EXISTS (SELECT 1 FROM feeds f WHERE f.ticker = t.symbol) AS has_feed
      FROM tokens t`).all();
    return json({ points: rows.results }, 200, 120);
  }

  return json({ error: 'not_found' }, 404);
}

// Scheduled poll: compares the live public records with what is stored and records new signs.
async function poll(env) {
  const db = env.DB;
  const now = new Date().toISOString();
  const report = { registry_new: 0, feeds_new: 0 };

  // 1. BitGo registry
  let commit = null;
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/commits?path=${PATH}&per_page=1`, { headers: UA });
    if (r.ok) {
      const [c] = await r.json();
      if (c) commit = { sha: c.sha, date: c.commit.committer.date, msg: c.commit.message.split('\n')[0] };
    }
  } catch {}
  const known = await db.prepare("SELECT v FROM meta WHERE k = 'registry_sha'").first();
  if (!commit || commit.sha !== known?.v) {
    const ref = commit?.sha ?? 'master';
    const src = await fetch(`https://raw.githubusercontent.com/${REPO}/${ref}/${PATH}`);
    if (src.ok) {
      const live = parseRegistry(await src.text());
      const have = new Set((await db.prepare('SELECT key FROM tokens').all()).results.map((r) => r.key));
      const stmts = [];
      for (const [key, t] of live) {
        stmts.push(db.prepare('INSERT OR REPLACE INTO tokens (key, symbol, name, kind, address, decimals) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(key, t.symbol, t.name, classify(t), t.address, t.decimals));
        if (!have.has(key)) {
          report.registry_new++;
          stmts.push(db.prepare("INSERT OR IGNORE INTO signs (kind, token_key, at, source_url, ref, note) VALUES ('registry', ?, ?, ?, ?, ?)")
            .bind(key, commit?.date ?? now,
              commit ? `https://github.com/${REPO}/commit/${commit.sha}` : `https://github.com/${REPO}/commits/master/${PATH}`,
              commit?.sha.slice(0, 7) ?? null, commit?.msg ?? 'Seen in BitGo hoodethTokens.ts'));
        }
      }
      if (commit) stmts.push(db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('registry_sha', ?)").bind(commit.sha));
      if (stmts.length) await db.batch(stmts);
    }
  }

  // 2. Chainlink feeds
  try {
    const r = await fetch(FEEDS);
    if (r.ok) {
      const feeds = parseFeeds(await r.json());
      const have = new Set((await db.prepare('SELECT name FROM feeds').all()).results.map((x) => x.name));
      const stmts = [];
      for (const f of feeds) {
        if (have.has(f.name)) continue;
        report.feeds_new++;
        stmts.push(db.prepare('INSERT INTO feeds (name, ticker, asset_class, proxy, first_seen, baseline) VALUES (?, ?, ?, ?, ?, 0)')
          .bind(f.name, f.ticker, f.assetClass, f.proxy, now));
        stmts.push(db.prepare("INSERT OR IGNORE INTO signs (kind, ticker, at, source_url, ref, note) VALUES ('oracle', ?, ?, ?, ?, ?)")
          .bind(f.ticker, now, `https://data.chain.link/feeds/robinhood/mainnet/${f.proxy}`, f.proxy.slice(0, 10), `Chainlink feed added: ${f.name}`));
      }
      if (stmts.length) await db.batch(stmts);
    }
  } catch {}

  await db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('last_poll', ?)").bind(now).run();
  return report;
}

const HOME = 'auspexagent.com';
const REDIRECT = true;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    // One home: www and any older address move to auspexagent.com (308 keeps POST bodies for API clients).
    // Local dev and workers.dev previews are left alone.
    const dev = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname.endsWith('.workers.dev');
    if (REDIRECT && url.hostname !== HOME && !dev) {
      return Response.redirect(`https://${HOME}${url.pathname}${url.search}`, req.method === 'GET' || req.method === 'HEAD' ? 301 : 308);
    }
    if (req.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type' } });
    if (url.pathname.startsWith('/v1') || url.pathname === '/.well-known/auspex-pq.json') {
      if (req.method === 'POST' && url.pathname === '/v1/seal') { try { return await seals.seal(req, env, json); } catch { return json({ error: 'server_error' }, 500, 0); } }
      if (req.method === 'POST' && url.pathname === '/v1/reveal') { try { return await seals.reveal(req, env, json); } catch { return json({ error: 'server_error' }, 500, 0); } }
      if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
      try { return await api(url, env); } catch (e) { return json({ error: 'server_error' }, 500, 0); }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(poll(env).then(() => seals.recheck(env)).then(() => anchor.run(env)));
  },
};
