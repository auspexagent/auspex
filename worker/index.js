import * as seals from './seals.js';
import * as anchor from './anchor.js';
import * as src from './sources.js';
import * as leads from './leads.js';
import * as watch from './watch.js';
import * as mcp from './mcp.js';
import * as x402 from './x402.js';
import * as pq from './pq.js';
import * as askAi from './ask.js';

const RPC = src.RPC;
const SOURCES = ['registry', 'ofc', 'proposals', 'feeds', 'contracts', 'trading_contract'];
const POLL_MINUTES = 15;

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
         COALESCE(t.symbol, NULLIF(s.ticker, ''), NULLIF(UPPER(SUBSTR(s.token_key, 9)), '')) AS symbol, t.name, t.kind AS token_kind, t.address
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

// Each source's last good read and last error. A source is ok when it was read within two poll intervals.
async function status(db) {
  const rows = (await db.prepare("SELECT k, v FROM meta WHERE k LIKE 'src:%' OR k = 'last_poll'").all()).results;
  const m = Object.fromEntries(rows.map((r) => [r.k, r.v]));
  const now = Date.now();
  const sources = SOURCES.map((name) => {
    const s = JSON.parse(m[`src:${name}`] ?? '{}');
    const fresh = s.ok_at && now - Date.parse(s.ok_at) < 2 * POLL_MINUTES * 60e3 + 120e3;
    const failing = s.err_at && (!s.ok_at || s.err_at > s.ok_at);
    return { name, ok: !!fresh && !failing, ok_at: s.ok_at ?? null, err_at: s.err_at ?? null, err: failing ? s.err : null, last: s.last ?? null };
  });
  const a = await db.prepare('SELECT id, status, created_at, anchored_at FROM anchors ORDER BY id DESC LIMIT 1').first().catch(() => null);
  return { ok: sources.every((s) => s.ok), poll_minutes: POLL_MINUTES, last_poll: m.last_poll ?? null, sources, last_anchor: a, checked_at: new Date(now).toISOString() };
}

const XML = (s) => String(s ?? '').replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

// Atom feed of the newest signs, filterable like /v1/signs.
async function feed(url, env) {
  const q = new URLSearchParams({ limit: '50' });
  for (const k of ['kind', 'symbol']) if (url.searchParams.get(k)) q.set(k, url.searchParams.get(k));
  const { signs } = await (await api(new URL(`/v1/signs?${q}`, url), env)).json();
  const self = `https://auspexagent.com/feed.xml${url.search}`;
  const items = signs.map((s) => `<entry><id>tag:auspexagent.com,2026:sign:${s.id}</id><title>${XML(watch.line(s).split(' · ').slice(0, 2).join(' · '))}</title><updated>${XML(s.at)}</updated><link href="${XML(s.source_url)}"/><summary>${XML(s.note ?? '')}</summary></entry>`).join('');
  const xml = `<?xml version="1.0" encoding="utf-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Auspex signs</title><subtitle>Public signs on Robinhood Chain. A sign is a public record, not a prediction.</subtitle><id>${XML(self)}</id><link rel="self" href="${XML(self)}"/><link href="https://auspexagent.com/"/><updated>${XML(signs[0]?.at ?? new Date().toISOString())}</updated>${items}</feed>`;
  return new Response(xml, { headers: { 'content-type': 'application/atom+xml; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=120' } });
}

async function api(url, env) {
  const db = env.DB;
  const p = url.pathname;

  if (p === '/v1' || p === '/v1/') {
    return json({
      name: 'Auspex Signal API',
      note: 'Public records only. A sign is a public record, not a prediction.',
      endpoints: ['/v1/stats', '/v1/status', '/v1/signs?kind=&symbol=&limit=&before=&since_id=', '/v1/tokens/{symbol}', '/v1/proposals?state=open|merged|closed|all', '/v1/leads?symbol=&view=summary', '/v1/gaps', '/v1/gaps?view=summary', '/v1/sky', '/v1/head', 'POST /v1/watch', 'GET|DELETE /v1/watch/{id}', '/feed.xml?kind=&symbol=', 'POST /mcp', 'GET /x402 (paid: brief, export)', 'GET|POST /v1/ask (E2EE only)', 'POST /v1/seal', 'POST /v1/reveal', '/v1/seals', '/v1/seals/{commit}', '/v1/anchors', '/v1/anchors/{id}', '/v1/pq', '/v1/finders/{fingerprint}'],
    }, 200, 300);
  }
  if (p === '/v1/stats') return json(await stats(db));
  if (p === '/v1/status') return json(await status(db), 200, 30);

  if (p === '/v1/proposals') {
    const st = url.searchParams.get('state') ?? 'open';
    const rows = await db.prepare(`SELECT pr, title, url, state, created_at, merged_at, closed_at, keys, checked_at FROM proposals
      WHERE keys != '[]' ${st === 'all' ? '' : 'AND state = ?'} ORDER BY created_at DESC LIMIT 100`).bind(...(st === 'all' ? [] : [st])).all();
    return json({ state: st, proposals: rows.results.map((r) => ({ ...r, symbols: JSON.parse(r.keys).map((k) => k.slice(8).toUpperCase()), keys: undefined })) }, 200, 60);
  }

  if (p === '/v1/leads') {
    const sym = url.searchParams.get('symbol')?.toUpperCase();
    if (sym && !/^[A-Z0-9.]{1,24}$/.test(sym)) return json({ error: 'bad_symbol' }, 400);
    const out = leads.compute(await leads.load(db, sym));
    if (url.searchParams.get('view') === 'summary') delete out.tokens;
    return json(out, 200, 300);
  }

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
    const sinceId = Number(url.searchParams.get('since_id')) || 0;
    const sym = url.searchParams.get('symbol')?.toUpperCase();
    const where = ['s.baseline = 0'];
    const args = [];
    // kind takes one kind or a comma-separated list.
    const kinds = (kind ?? '').split(',').map((k) => k.trim()).filter((k) => /^[a-z_]{2,20}$/.test(k)).slice(0, 10);
    if (kinds.length) { where.push(`s.kind IN (${kinds.map(() => '?').join(', ')})`); args.push(...kinds); }
    if (before) { where.push('s.at < ?'); args.push(before); }
    if (sinceId) { where.push('s.id > ?'); args.push(sinceId); }
    if (sym) { where.push("(t.symbol = ? OR s.ticker = ? OR s.token_key = ?)"); args.push(sym, sym, `hoodeth:${sym.toLowerCase()}`); }
    const rows = await db.prepare(`${SIGN_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.at DESC, s.id DESC LIMIT ?`)
      .bind(...args, limit).all();
    return json({ signs: rows.results });
  }

  const tm = /^\/v1\/tokens\/([A-Za-z0-9.]{1,24})$/.exec(p);
  if (tm) {
    const sym = tm[1].toUpperCase();
    const token = await db.prepare('SELECT * FROM tokens WHERE symbol = ?').bind(sym).first();
    const feed = await db.prepare('SELECT * FROM feeds WHERE ticker = ?').bind(sym).first();
    const key = token?.key ?? `hoodeth:${sym.toLowerCase()}`;
    const signs = await db.prepare(`${SIGN_SELECT} WHERE (s.token_key = ? OR s.ticker = ?) ORDER BY s.at ASC`).bind(key, sym).all();
    if (!token && !feed && !signs.results.length) return json({ error: 'not_found', symbol: sym }, 404);
    const lead = token ? leads.compute(await leads.load(db, sym)).tokens[0] ?? null : null;
    return json({ token, feed, signs: signs.results, lead });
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

// Paid resources (x402). Both read the same public records as /v1; brief adds an ML-DSA-65 signature, export a bigger page.
async function brief(url, env, sym) {
  const get = async (path) => { const r = await api(new URL(path, url), env); return { status: r.status, body: await r.json() }; };
  const tok = await get(`/v1/tokens/${encodeURIComponent(sym)}`);
  if (tok.status !== 200) return { status: tok.status, body: { error: 'not_found', symbol: sym } };
  const [props, gaps, st] = await Promise.all([get('/v1/proposals?state=all'), get('/v1/gaps?view=summary'), get('/v1/status')]);
  const data = {
    symbol: sym,
    token: tok.body.token,
    feed: tok.body.feed,
    signs: tok.body.signs,
    lead: tok.body.lead,
    proposals: props.body.proposals.filter((p) => p.symbols.includes(sym)),
    gap: gaps.body.stock_without_feed.includes(sym) ? 'stock_without_feed' : gaps.body.feed_without_registry.includes(sym) ? 'feed_without_registry' : gaps.body.covered.includes(sym) ? 'covered' : null,
    sources: { ok: st.body.ok, last_poll: st.body.last_poll },
    note: 'A sign is a public record, not a prediction.',
  };
  const signedAt = new Date().toISOString();
  const bodySha = pq.shaText(JSON.stringify(data));
  const sig = pq.signMl(env, x402.briefText(sym, bodySha, signedAt));
  if (!sig) return { status: 503, body: { error: 'signing_unavailable' } };
  return { status: 200, body: { brief: data, signature: { alg: pq.ALG.ml, text: x402.briefText(sym, bodySha, signedAt), body_sha256: bodySha, signed_at: signedAt, sig, key: 'https://auspexagent.com/v1/pq' } } };
}

async function exportSigns(url, env) {
  const sinceId = Math.max(Number(url.searchParams.get('since_id')) || 0, 0);
  const where = ['s.baseline = 0', 's.id > ?'];
  const args = [sinceId];
  const kinds = (url.searchParams.get('kind') ?? '').split(',').map((k) => k.trim()).filter((k) => /^[a-z_]{2,20}$/.test(k)).slice(0, 10);
  if (kinds.length) { where.push(`s.kind IN (${kinds.map(() => '?').join(', ')})`); args.push(...kinds); }
  const sym = url.searchParams.get('symbol')?.toUpperCase();
  if (sym) { if (!/^[A-Z0-9.]{1,24}$/.test(sym)) return { status: 400, body: { error: 'bad_symbol' } }; where.push('(t.symbol = ? OR s.ticker = ? OR s.token_key = ?)'); args.push(sym, sym, `hoodeth:${sym.toLowerCase()}`); }
  const rows = (await env.DB.prepare(`${SIGN_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.id ASC LIMIT 1000`).bind(...args).all()).results;
  return { status: 200, body: { since_id: sinceId, count: rows.length, next_since_id: rows.length === 1000 ? rows.at(-1).id : null, signs: rows } };
}

// Scheduled poll: each source in turn (one failing source never stops the rest), then alerts, seals and anchors.
async function poll(env) {
  const db = env.DB;
  const report = {
    registry: await src.run(env, 'registry', src.registry),
    ofc: await src.run(env, 'ofc', src.ofc),
    proposals: await src.run(env, 'proposals', src.proposals),
    feeds: await src.run(env, 'feeds', src.feeds),
    contracts: await src.run(env, 'contracts', src.contracts),
    trading_contract: await src.run(env, 'trading_contract', src.tradingContract),
  };
  await db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('last_poll', ?)").bind(new Date().toISOString()).run();
  report.watch = await watch.deliver(env, async (afterId, limit) =>
    (await db.prepare(`${SIGN_SELECT} WHERE s.baseline = 0 AND s.id > ? ORDER BY s.id ASC LIMIT ?`).bind(afterId, limit).all()).results).catch((e) => ({ error: String(e.message) }));
  await seals.recheck(env).catch(() => {});
  await anchor.run(env).catch(() => {});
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
    if (req.method === 'OPTIONS') return new Response(null, { headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, DELETE', 'access-control-allow-headers': 'content-type, x-auspex-secret, x-e2ee-version, x-client-pub-key, x-model-pub-key, x-e2ee-nonce, x-e2ee-timestamp, x-e2ee-encap, mcp-protocol-version, mcp-session-id, payment-signature, x-payment', 'access-control-expose-headers': 'payment-required, payment-response' } });
    if (url.pathname === '/mcp') {
      return mcp.serve(req, async (path) => {
        const r = await api(new URL(path, url), env).catch(() => json({ error: 'server_error' }, 500, 0));
        return { status: r.status, body: await r.json() };
      });
    }
    if (url.pathname === '/x402' || url.pathname.startsWith('/x402/')) {
      if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, 0);
      if (url.pathname === '/x402') return json(x402.index(env), 200, 300);
      const bm = /^\/x402\/brief\/([A-Za-z0-9.]{1,24})$/.exec(url.pathname);
      if (bm) return x402.paid(req, env, url, 'brief', () => brief(url, env, bm[1].toUpperCase()));
      if (url.pathname === '/x402/export') return x402.paid(req, env, url, 'export', () => exportSigns(url, env));
      return json({ error: 'not_found' }, 404, 0);
    }
    if (url.pathname === '/feed.xml') { try { return await feed(url, env); } catch { return new Response('feed unavailable', { status: 500 }); } }
    const wm = /^\/v1\/watch(?:\/([0-9a-f]{16}))?$/.exec(url.pathname);
    if (wm) {
      try {
        if (!wm[1] && req.method === 'POST') return await watch.create(req, env, json);
        if (wm[1] && req.method === 'GET') return await watch.get(req, env, wm[1], json);
        if (wm[1] && req.method === 'DELETE') return await watch.remove(req, env, wm[1], json);
        return json({ error: 'method_not_allowed' }, 405, 0);
      } catch { return json({ error: 'server_error' }, 500, 0); }
    }
    if (url.pathname === '/v1/ask') {
      try {
        if (req.method === 'POST') return await askAi.ask(req, env, json);
        if (req.method === 'GET') return json({ ...askAi.info(env), served: await askAi.stats(env.DB) }, 200, 60);
        return json({ error: 'method_not_allowed' }, 405, 0);
      } catch { return json({ error: 'server_error' }, 500, 0); }
    }
    if (url.pathname.startsWith('/v1') || url.pathname === '/.well-known/auspex-pq.json') {
      if (req.method === 'POST' && url.pathname === '/v1/seal') { try { return await seals.seal(req, env, json); } catch { return json({ error: 'server_error' }, 500, 0); } }
      if (req.method === 'POST' && url.pathname === '/v1/reveal') { try { return await seals.reveal(req, env, json); } catch { return json({ error: 'server_error' }, 500, 0); } }
      if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
      try { return await api(url, env); } catch (e) { return json({ error: 'server_error' }, 500, 0); }
    }
    return env.ASSETS.fetch(req);
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(poll(env));
  },
};
