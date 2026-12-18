// Auspex API client. No dependencies: it needs only fetch (Node 18+, browsers, Workers, Deno, Bun).
// Every method reads the public API at https://auspexagent.com/v1, so answers carry the same source links as the site.

export const BASE = 'https://auspexagent.com';

export class AuspexError extends Error {
  constructor(status, body) {
    super(body?.hint ? `${body.error}: ${body.hint}` : body?.error || `HTTP ${status}`);
    this.name = 'AuspexError';
    this.status = status;
    this.code = body?.error ?? null;
    this.hint = body?.hint ?? null;
  }
}

const SYMBOL = /^\$?[A-Za-z0-9.]{1,24}$/;
const sym = (s) => {
  if (!SYMBOL.test(String(s ?? ''))) throw new TypeError(`not a ticker: ${s}`);
  return String(s).replace(/^\$/, '').toUpperCase();
};
const query = (o) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') q.set(k, Array.isArray(v) ? v.join(',') : String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
};

export class Auspex {
  /**
   * @param {{ key?: string, base?: string, fetch?: typeof fetch, retries?: number }} [opts]
   * key: an API key from https://auspexagent.com/account (free). Without one you read the visitor window.
   */
  constructor({ key, base = BASE, fetch: f = globalThis.fetch, retries = 2 } = {}) {
    if (typeof f !== 'function') throw new Error('fetch is not available; pass one in the options');
    this.key = key || null;
    this.base = base.replace(/\/$/, '');
    this.fetch = f;
    this.retries = retries;
  }

  async get(path) {
    const headers = { accept: 'application/json', 'user-agent': 'auspexagent-kit/0.1' };
    if (this.key) headers.authorization = `Bearer ${this.key}`;
    for (let i = 0; ; i++) {
      let r;
      try { r = await this.fetch(this.base + path, { headers }); } catch (e) {
        if (i >= this.retries) throw e;
        await new Promise((ok) => setTimeout(ok, 400 * 2 ** i));
        continue;
      }
      const body = await r.json().catch(() => null);
      if (r.ok) return body;
      // Retry only what may pass on a second try: rate limits and server errors.
      if (i < this.retries && (r.status === 429 || r.status >= 500)) { await new Promise((ok) => setTimeout(ok, 800 * 2 ** i)); continue; }
      throw new AuspexError(r.status, body);
    }
  }

  /** Newest signs first. kind: one kind or a list. */
  signs({ kind, symbol, limit, before, sinceId } = {}) {
    return this.get(`/v1/signs${query({ kind, symbol: symbol && sym(symbol), limit, before, since_id: sinceId })}`).then((r) => r.signs);
  }
  /** One token: registry entry, Chainlink feed, every sign in order, lead times, builder context and contract check. */
  token(symbol) { return this.get(`/v1/tokens/${encodeURIComponent(sym(symbol))}`); }
  /** Listing watch for one ISO week (YYYY-Www), or the week running now. */
  week(week) { return this.get(`/v1/week${query({ week })}`); }
  /** Coverage gaps, compact form. */
  gaps() { return this.get('/v1/gaps?view=summary'); }
  /** BitGo pull requests that would add Robinhood Chain tokens. */
  proposals(state = 'open') { return this.get(`/v1/proposals${query({ state })}`).then((r) => r.proposals); }
  /** Lead times for one token, or medians over all tokens. */
  leads(symbol) { return this.get(symbol ? `/v1/leads${query({ symbol: sym(symbol) })}` : '/v1/leads?view=summary'); }
  status() { return this.get('/v1/status'); }
  stats() { return this.get('/v1/stats'); }
  /** Seal leaderboard, all time or one UTC month (YYYY-MM). */
  leaders(round) { return this.get(`/v1/seals/leaders${query({ round })}`); }
  /** The Merkle proof that ties one sign to its on-chain anchor. */
  proof(id) { return this.get(`/v1/signs/${Number(id)}/proof`); }

  /**
   * New signs as they are recorded, oldest first, for agents that should act on each one once.
   * Auspex reads its sources every 15 minutes, so a short interval only costs requests.
   * Starts after the newest sign unless sinceId is given. Stop with an AbortSignal.
   * @returns {AsyncGenerator<object>}
   */
  async *follow({ kind, symbol, sinceId, interval = 60_000, signal } = {}) {
    let last = sinceId ?? (await this.signs({ limit: 1 }))[0]?.id ?? 0;
    while (!signal?.aborted) {
      const batch = (await this.signs({ kind, symbol, sinceId: last, limit: 200 })).sort((a, b) => a.id - b.id);
      for (const s of batch) { last = Math.max(last, s.id); yield s; }
      if (batch.length === 200) continue;
      await new Promise((ok) => {
        const t = setTimeout(ok, interval);
        signal?.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true });
      });
    }
  }
}
