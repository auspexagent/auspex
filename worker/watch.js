// Watchlist alerts. A watch is a webhook URL plus optional symbols and kinds. After each poll, new signs that
// match are POSTed to it. Discord and Slack webhook URLs get their own message shape; any other URL gets JSON
// signed with HMAC-SHA256 over the raw body (header X-Auspex-Signature: sha256=<hex>), keyed by the secret that
// was returned once, when the watch was made. The same secret deletes the watch.

export const KINDS = ['registry', 'ofc', 'proposed', 'oracle', 'listing', 'contract', 'trading_contract', 'lock', 'check'];
const MAX_PER_IP_HOUR = 5;
const MAX_ACTIVE_PER_IP = 10;
const MAX_FAILS = 5;
const BATCH = 20;

const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

export async function hmac(secret, body) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
}

/** Only public https hosts. Returns the normalised URL or throws with a reason. */
export function checkUrl(input) {
  let u;
  try { u = new URL(String(input)); } catch { throw new Error('url_invalid'); }
  if (u.protocol !== 'https:') throw new Error('url_https_only');
  if (u.username || u.password) throw new Error('url_no_credentials');
  if (u.port && u.port !== '443') throw new Error('url_port_443_only');
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || /^[\d.]+$/.test(h) || h.startsWith('[') || /(^|\.)(localhost|local|internal|test|invalid|example)$/.test(h)) throw new Error('url_public_host_only');
  if (h === 'auspexagent.com' || h.endsWith('.auspexagent.com')) throw new Error('url_not_self');
  if (u.href.length > 500) throw new Error('url_too_long');
  return u.href;
}

export function filters(body) {
  const symbols = [...new Set((Array.isArray(body.symbols) ? body.symbols : []).map((s) => String(s).toUpperCase().trim()))]
    .filter((s) => /^[A-Z0-9.]{1,24}$/.test(s));
  const kinds = [...new Set(Array.isArray(body.kinds) ? body.kinds.map(String) : [])].filter((k) => KINDS.includes(k));
  if (symbols.length > 50) throw new Error('too_many_symbols');
  return { symbols, kinds };
}

export function matches(w, s) {
  const symbols = JSON.parse(w.symbols), kinds = JSON.parse(w.kinds);
  if (kinds.length && !kinds.includes(s.kind)) return false;
  if (symbols.length && !symbols.includes(String(s.symbol ?? '').toUpperCase())) return false;
  return true;
}

export const LABEL = { registry: 'Custody registry', ofc: 'BitGo OFC list', proposed: 'BitGo pull request', oracle: 'Oracle feed', listing: 'App listing', contract: 'Contract change', trading_contract: 'Trading contract', lock: 'HoodLock', check: 'Enclaus check' };
// A registry token's proxy slot that starts from none is its first deployment, not a change (a watched contract already existed).
export const labelOf = (s) => s.kind === 'contract' && s.token_kind !== 'watched' && /^Proxy (beacon|implementation) changed: none /.test(s.note ?? '') ? 'Contract deployed' : LABEL[s.kind] ?? s.kind;
export const line = (s) => `${labelOf(s)} · ${s.symbol ?? 'Robinhood Chain'} · ${s.at.slice(0, 16).replace('T', ' ')} UTC · ${s.note ?? ''} · ${s.source_url}`;

/** Body for one delivery, shaped for the receiving host. */
export function payload(url, signs) {
  const h = new URL(url).hostname;
  const text = `Auspex: ${signs.length} new sign${signs.length > 1 ? 's' : ''}. A sign is a public record, not a prediction.\n${signs.map(line).join('\n')}`.slice(0, 1900);
  if (h === 'discord.com' || h === 'discordapp.com') return { content: text };
  if (h === 'hooks.slack.com') return { text };
  return { type: 'auspex.signs', sent_at: new Date().toISOString(), signs };
}

/** Alerts in use on an account: live webhooks plus Telegram and email alerts that have not been stopped. */
export async function used(db, accountId) {
  const r = await db.prepare("SELECT (SELECT COUNT(*) FROM watches WHERE account_id = ?1 AND disabled = 0) + (SELECT COUNT(*) FROM alerts WHERE account_id = ?1 AND status != 'stopped') AS n").bind(accountId).first();
  return r?.n ?? 0;
}

export async function create(req, env, json, w = null, limits = null) {
  if (!w || w.invalid) return json({ error: 'account_required', hint: 'Sign in with your wallet at https://auspexagent.com/account to set up alerts.' }, 401, 0);
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return json({ error: 'json_body_required' }, 400, 0);
  let url, f;
  try { url = checkUrl(body.url); f = filters(body); } catch (e) { return json({ error: e.message }, 400, 0); }
  const db = env.DB;
  const ip = await sha(`watch:${req.headers.get('cf-connecting-ip') ?? 'unknown'}`);
  const hourAgo = new Date(Date.now() - 3600e3).toISOString();
  const [recent, active] = await Promise.all([
    db.prepare('SELECT COUNT(*) n FROM watches WHERE ip_hash = ? AND created_at > ?').bind(ip, hourAgo).first(),
    db.prepare('SELECT COUNT(*) n FROM watches WHERE ip_hash = ? AND disabled = 0').bind(ip).first(),
  ]);
  if (recent.n >= MAX_PER_IP_HOUR) return json({ error: 'rate_limited', hint: `${MAX_PER_IP_HOUR} watches per hour` }, 429, 0);
  if (active.n >= MAX_ACTIVE_PER_IP) return json({ error: 'too_many_watches', hint: `${MAX_ACTIVE_PER_IP} active per address` }, 429, 0);
  const cap = limits?.watches ?? 3;
  if ((await used(db, w.account.id)) >= cap) return json({ error: 'too_many_watches', hint: `${cap} alerts on this account, Telegram and email included` }, 429, 0);
  const id = rand(8), secret = rand(24);
  const last = (await db.prepare('SELECT COALESCE(MAX(id), 0) m FROM signs').first()).m;
  await db.prepare('INSERT INTO watches (id, url, secret, symbols, kinds, created_at, ip_hash, last_sign_id, account_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, url, secret, JSON.stringify(f.symbols), JSON.stringify(f.kinds), new Date().toISOString(), ip, last, w.account.id).run();
  return json({ id, secret, url, symbols: f.symbols, kinds: f.kinds, note: 'Keep the secret: it is shown once. It verifies X-Auspex-Signature and deletes the watch (DELETE /v1/watch/{id} with header X-Auspex-Secret).' }, 201, 0);
}

async function owned(req, env, id) {
  const w = await env.DB.prepare('SELECT * FROM watches WHERE id = ?').bind(id).first();
  const given = req.headers.get('x-auspex-secret') ?? '';
  if (!w || given.length !== w.secret.length) return null;
  // Compare digests so the check takes the same time whatever the input.
  return (await sha(given)) === (await sha(w.secret)) ? w : null;
}

export async function get(req, env, id, json) {
  const w = await owned(req, env, id);
  if (!w) return json({ error: 'not_found' }, 404, 0);
  return json({ id: w.id, url: w.url, symbols: JSON.parse(w.symbols), kinds: JSON.parse(w.kinds), created_at: w.created_at, disabled: !!w.disabled, fails: w.fails, last_status: w.last_status, last_at: w.last_at }, 200, 0);
}

export async function remove(req, env, id, json) {
  const w = await owned(req, env, id);
  if (!w) return json({ error: 'not_found' }, 404, 0);
  await env.DB.prepare('DELETE FROM watches WHERE id = ?').bind(id).run();
  return json({ deleted: id }, 200, 0);
}

/** Cron: deliver new signs to every active watch. selectSigns(afterId, limit) returns signs with symbol. */
export async function deliver(env, selectSigns) {
  const db = env.DB;
  const watches = (await db.prepare('SELECT * FROM watches WHERE disabled = 0').all()).results;
  if (!watches.length) return { watches: 0, sent: 0 };
  const from = Math.min(...watches.map((w) => w.last_sign_id));
  const fresh = await selectSigns(from, 200);
  let sent = 0;
  for (const w of watches) {
    const mine = fresh.filter((s) => s.id > w.last_sign_id && matches(w, s)).slice(0, BATCH);
    const top = fresh.filter((s) => s.id > w.last_sign_id).reduce((m, s) => Math.max(m, s.id), w.last_sign_id);
    if (!mine.length) {
      if (top > w.last_sign_id) await db.prepare('UPDATE watches SET last_sign_id = ? WHERE id = ?').bind(top, w.id).run();
      continue;
    }
    const body = JSON.stringify(payload(w.url, mine));
    let status;
    try {
      const r = await fetch(w.url, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/json', 'user-agent': 'auspex-watch', 'x-auspex-watch': w.id, 'x-auspex-signature': `sha256=${await hmac(w.secret, body)}` },
        body,
        signal: AbortSignal.timeout(8000),
      });
      status = r.status;
    } catch (e) { status = 0; }
    const ok = status >= 200 && status < 300;
    // A delivered batch moves the cursor past the newest sign it covered; a failed one is retried next poll.
    const cursor = ok ? (mine.length === BATCH ? mine.at(-1).id : top) : w.last_sign_id;
    const fails = ok ? 0 : w.fails + 1;
    await db.prepare('UPDATE watches SET last_sign_id = ?, fails = ?, disabled = ?, last_status = ?, last_at = ? WHERE id = ?')
      .bind(cursor, fails, fails >= MAX_FAILS ? 1 : 0, String(status), new Date().toISOString(), w.id).run();
    if (ok) sent++;
  }
  return { watches: watches.length, sent };
}
