// Alerts in Telegram and by email, for people without a server. Managed from /account (signed-in session only).
//
// Telegram: the account page makes a one-time link (t.me/<bot>?start=<code>); pressing Start in that chat links it.
// Email: the address gets one confirmation message; nothing else is sent until its button is pressed.
// Both then get a test sign, and after each 15-minute read the new signs that match, each with its source link.
// Removing an alert, /stop in the chat, or the unsubscribe link deletes the row with the chat id or address.
import { filters, matches, used, LABEL } from './watch.js';

const SITE = 'https://auspexagent.com';
const CODE_MINUTES = { telegram: 15, email: 24 * 60 };
const SHOW = 10;          // signs written out in one message; the rest are counted
const MAX_FAILS = 5;
const MAX_SENDS = 200;    // messages per poll; what is left waits for the next one
export const DAILY = { confirm_account: 3, confirm_ip: 5, confirm_address: 2, confirm_all: 100, test: 5, email_one: 24, email_all: 1000 };

const enc = new TextEncoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const rand = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const now = () => new Date().toISOString();
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Which channels are set up on this deployment. */
export const available = (env) => ({
  telegram: !!(env.TG_TOKEN && env.TG_HOOK_SECRET && /^[A-Za-z0-9_]{5,32}$/.test(env.TG_BOT ?? '')),
  email: !!env.EMAIL && env.ALERT_EMAIL === 'on',
});

export function checkEmail(input) {
  const e = String(input ?? '').trim().toLowerCase();
  if (e.length > 200 || !/^[a-z0-9._%+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(e) || e.includes('..')) throw new Error('email_invalid');
  return e;
}

/** An alert with no kind ticked gets every kind except HoodLock records, which are many and mostly outside tokens. */
export const wants = (a, s) => matches(a, s) && (s.kind !== 'lock' || JSON.parse(a.kinds).includes('lock'));

// Counts one use against a daily limit. False when the limit is reached.
async function take(db, k, max) {
  const r = await db.prepare('INSERT INTO alert_counts (k, day, n) VALUES (?, ?, 1) ON CONFLICT (k, day) DO UPDATE SET n = n + 1 RETURNING n').bind(k, now().slice(0, 10)).first();
  return (r?.n ?? max + 1) <= max;
}

/* ---------- Messages ---------- */
const when = (iso) => `${String(iso).slice(0, 16).replace('T', ' ')} UTC`;
const FOOT = 'A sign is a public record, not a prediction.';

export function telegramText(signs, { test = false } = {}) {
  const head = test ? 'Test sign. This is how an alert looks.' : `${signs.length} new sign${signs.length > 1 ? 's' : ''}`;
  const rows = signs.slice(0, SHOW).map((s) => `${LABEL[s.kind] ?? s.kind} · ${s.symbol ?? 'Robinhood Chain'}\n${when(s.at)}${s.note ? `\n${String(s.note).slice(0, 180)}` : ''}\n${s.source_url}`);
  const more = signs.length > SHOW ? `\n\n${signs.length - SHOW} more: ${SITE}/#signs` : '';
  return `${head}\n\n${rows.join('\n\n')}${more}\n\n${FOOT}`.slice(0, 4000);
}

const mailShell = (inner, foot) => `<!doctype html><html><body style="margin:0;background:#f5f4f0;color:#16181b;font:16px/1.55 Georgia,serif"><div style="max-width:560px;margin:0 auto;padding:28px 20px">${inner}<p style="margin:28px 0 0;padding-top:14px;border-top:1px solid #d8d5cc;font-size:13px;color:#5b5f64">${foot}</p></div></body></html>`;
const httpsOnly = (u) => (/^https:\/\//.test(u ?? '') ? u : SITE);

export function mail(signs, stopUrl, { test = false } = {}) {
  const syms = [...new Set(signs.map((s) => s.symbol).filter(Boolean))];
  const names = syms.slice(0, 3).join(', ') + (syms.length > 3 ? ` and ${syms.length - 3} more` : '');
  const subject = (test ? `Test sign: ${names || 'Robinhood Chain'}` : `${signs.length} new sign${signs.length > 1 ? 's' : ''}: ${names || 'Robinhood Chain'}`).replace(/[\r\n]+/g, ' ');
  const rows = signs.slice(0, SHOW);
  const rest = signs.length - rows.length;
  const text = `${test ? 'Test sign. This is how an alert looks.\n\n' : ''}${rows.map((s) => `${LABEL[s.kind] ?? s.kind} · ${s.symbol ?? 'Robinhood Chain'}\n${when(s.at)}\n${s.note ?? ''}\nSource: ${s.source_url}`).join('\n\n')}${rest > 0 ? `\n\n${rest} more: ${SITE}/#signs` : ''}\n\n${FOOT}\nStop these emails: ${stopUrl}`;
  const html = mailShell(
    `${test ? '<p style="margin:0 0 18px">Test sign. This is how an alert looks.</p>' : ''}${rows.map((s) => `<div style="margin:0 0 20px"><p style="margin:0;font-size:19px">${esc(LABEL[s.kind] ?? s.kind)} · ${esc(s.symbol ?? 'Robinhood Chain')}</p><p style="margin:2px 0;font-size:13px;color:#5b5f64">${esc(when(s.at))}</p>${s.note ? `<p style="margin:4px 0">${esc(s.note)}</p>` : ''}<p style="margin:4px 0"><a href="${esc(httpsOnly(s.source_url))}" style="color:#0b5c74">Open the source</a></p></div>`).join('')}${rest > 0 ? `<p><a href="${SITE}/#signs" style="color:#0b5c74">${rest} more on the board</a></p>` : ''}`,
    `${FOOT}<br>You set this alert on auspexagent.com. <a href="${esc(stopUrl)}" style="color:#5b5f64">Stop these emails</a>`);
  return { subject, text, html };
}

function confirmMail(url) {
  return {
    subject: 'Confirm your Auspex alerts',
    text: `Someone asked Auspex to send new public signs on Robinhood Chain to this address.\n\nConfirm within 24 hours: ${url}\n\nIf it was not you, do nothing. No alert is sent and the address is deleted.`,
    html: mailShell(`<p style="margin:0 0 16px">Someone asked Auspex to send new public signs on Robinhood Chain to this address.</p><p style="margin:0 0 16px"><a href="${esc(url)}" style="display:inline-block;background:#16181b;color:#fff;text-decoration:none;padding:11px 18px;border-radius:6px">Confirm this address</a></p><p style="margin:0">The link works for 24 hours.</p>`, 'If it was not you, do nothing. No alert is sent and the address is deleted.'),
  };
}

/* ---------- Senders: each returns { ok, status, gone, later } ---------- */
// gone: the chat or address refuses messages, so the alert stops. later: not the receiver's fault, try next poll.
async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.TG_TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!r) return { ok: false, status: 'unreachable', later: true };
  const j = await r.json().catch(() => ({}));
  const gone = r.status === 403 || (r.status === 400 && /chat not found/i.test(j.description ?? ''));
  return { ok: !!j.ok, status: String(r.status), gone, later: r.status === 429 || r.status >= 500 };
}

async function sendMail(env, to, m, stopUrl) {
  try {
    await env.EMAIL.send({
      to, from: { email: 'alerts@auspexagent.com', name: 'Auspex' }, subject: m.subject, text: m.text, html: m.html,
      ...(stopUrl ? { headers: { 'List-Unsubscribe': `<${stopUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
    });
    return { ok: true, status: 'sent' };
  } catch (e) {
    const code = String(e?.code ?? 'failed');
    return { ok: false, status: code, gone: code === 'E_RECIPIENT_SUPPRESSED', later: /LIMIT|THROTTL|INTERNAL|DELIVERY/.test(code) };
  }
}

const stopUrl = (a) => `${SITE}/v1/alerts/stop?id=${a.id}&t=${a.stop}`;

async function sendTo(env, a, signs, opts) {
  if (a.channel === 'telegram') return tg(env, 'sendMessage', { chat_id: a.target, text: telegramText(signs, opts), link_preview_options: { is_disabled: true } });
  return sendMail(env, a.target, mail(signs, stopUrl(a), opts), stopUrl(a));
}

// The newest sign this alert would have matched, or the newest of all, so a test always has something real to show.
async function sample(a, selectRecent) {
  const recent = await selectRecent(200);
  return recent.find((s) => wants(a, s)) ?? recent.find((s) => s.kind !== 'lock') ?? recent[0] ?? null;
}

async function activate(env, a, target, selectRecent, hello = null) {
  const db = env.DB;
  const last = (await db.prepare('SELECT COALESCE(MAX(id), 0) m FROM signs').first()).m;
  // The code is spent in the same statement that activates, so a link works once.
  const r = await db.prepare("UPDATE alerts SET status = 'active', target = ?, code_hash = NULL, code_expires_at = NULL, confirmed_at = ?, last_sign_id = ? WHERE id = ? AND status = 'pending' AND code_hash = ?")
    .bind(target, now(), last, a.id, a.code_hash).run();
  if (!r.meta.changes) return false;
  // Linking the same chat or address again replaces this account's older alert for it.
  await db.prepare('DELETE FROM alerts WHERE account_id = ? AND channel = ? AND target = ? AND id != ?').bind(a.account_id, a.channel, target, a.id).run();
  if (hello) await hello();
  const s = await sample(a, selectRecent);
  if (s) await sendTo(env, { ...a, target }, [s], { test: true });
  return true;
}

const byCode = async (db, channel, code) => (/^[0-9a-f]{48}$/.test(code ?? '')
  ? db.prepare("SELECT * FROM alerts WHERE channel = ? AND code_hash = ? AND status = 'pending' AND code_expires_at > ?").bind(channel, await sha(code), now()).first()
  : null);

/* ---------- /v1/me/alerts ---------- */
const mask = (a) => {
  if (!a.target) return null;
  if (a.channel === 'telegram') return `chat …${a.target.slice(-4)}`;
  const [u, d] = a.target.split('@');
  return `${u.slice(0, 2)}…@${d}`;
};

export async function list(env, accountId) {
  const rows = (await env.DB.prepare("SELECT * FROM alerts WHERE account_id = ? AND (status != 'pending' OR code_expires_at > ?) ORDER BY created_at").bind(accountId, now()).all()).results;
  return {
    available: available(env),
    channels: rows.map((a) => ({ id: a.id, channel: a.channel, to: mask(a), status: a.status, symbols: JSON.parse(a.symbols), kinds: JSON.parse(a.kinds), created_at: a.created_at, last_at: a.last_at, last_status: a.last_status })),
  };
}

async function create(req, env, w, limits, json) {
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== 'object') return json({ error: 'json_body_required' }, 400);
  const channel = b.channel;
  if (channel !== 'telegram' && channel !== 'email') return json({ error: 'bad_channel', hint: 'telegram or email' }, 400);
  if (!available(env)[channel]) return json({ error: 'channel_off', hint: 'This channel is not set up yet.' }, 503);
  let f, email = null;
  try { f = filters(b); if (channel === 'email') email = checkEmail(b.email); } catch (e) { return json({ error: e.message, hint: { email_invalid: 'That does not look like an email address.', too_many_symbols: '50 tokens at most.' }[e.message] }, 400); }
  const db = env.DB;
  const id = w.account.id;
  // A new link replaces an unfinished one, so a closed tab never uses up a slot.
  await db.prepare("DELETE FROM alerts WHERE account_id = ? AND channel = ? AND status = 'pending'").bind(id, channel).run();
  if ((await used(db, id)) >= limits.watches) return json({ error: 'too_many_alerts', hint: `${limits.watches} alerts on this account, webhooks included. Remove one first.` }, 429);
  if (email) {
    // A confirmation goes to an address nobody has proved yet, so it is limited four ways.
    const ip = await sha(`alert:${req.headers.get('cf-connecting-ip') ?? 'unknown'}`);
    const ok = (await take(db, `confirm:a:${id}`, DAILY.confirm_account)) && (await take(db, `confirm:i:${ip}`, DAILY.confirm_ip))
      && (await take(db, `confirm:t:${await sha(`alert:${email}`)}`, DAILY.confirm_address)) && (await take(db, 'confirm:all', DAILY.confirm_all));
    if (!ok) return json({ error: 'rate_limited', hint: 'Too many confirmation emails today. Try again tomorrow (UTC).' }, 429);
  }
  const code = rand(24), stop = rand(24), aid = rand(8);
  const expires = new Date(Date.now() + CODE_MINUTES[channel] * 60e3).toISOString();
  await db.prepare("INSERT INTO alerts (id, account_id, channel, target, status, code_hash, code_expires_at, stop, symbols, kinds, created_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)")
    .bind(aid, id, channel, email, await sha(code), expires, stop, JSON.stringify(f.symbols), JSON.stringify(f.kinds), now()).run();
  if (channel === 'telegram') return json({ id: aid, channel, link: `https://t.me/${env.TG_BOT}?start=${code}`, expires_at: expires }, 201);
  const sent = await sendMail(env, email, confirmMail(`${SITE}/v1/alerts/confirm?t=${code}`));
  if (!sent.ok) {
    await db.prepare('DELETE FROM alerts WHERE id = ?').bind(aid).run();
    return json({ error: 'email_not_sent', hint: sent.gone ? 'This address refuses mail from Auspex.' : 'The confirmation could not be sent. Try again later.' }, 502);
  }
  return json({ id: aid, channel, sent: true, expires_at: expires }, 201);
}

/** /v1/me/alerts and below. The caller has checked the session. Returns null when the path is not one of these. */
export async function manage(req, env, url, w, limits, json, selectRecent) {
  const p = url.pathname, db = env.DB, acct = w.account.id;
  if (p === '/v1/me/alerts' && req.method === 'GET') return json(await list(env, acct));
  if (p === '/v1/me/alerts' && req.method === 'POST') return create(req, env, w, limits, json);
  const m = /^\/v1\/me\/alerts\/([0-9a-f]{16})(\/test)?$/.exec(p);
  if (!m) return null;
  const a = await db.prepare('SELECT * FROM alerts WHERE id = ? AND account_id = ?').bind(m[1], acct).first();
  if (!a) return json({ error: 'not_found' }, 404);
  if (!m[2] && req.method === 'DELETE') {
    await db.prepare('DELETE FROM alerts WHERE id = ?').bind(a.id).run();
    return json({ deleted: a.id });
  }
  if (m[2] && req.method === 'POST') {
    if (a.status === 'pending') return json({ error: 'not_linked', hint: 'Finish linking it first.' }, 409);
    if (!available(env)[a.channel]) return json({ error: 'channel_off' }, 503);
    if (!(await take(db, `test:${acct}`, DAILY.test))) return json({ error: 'rate_limited', hint: `${DAILY.test} tests a day.` }, 429);
    const s = await sample(a, selectRecent);
    const r = s ? await sendTo(env, a, [s], { test: true }) : { ok: false, status: 'no_signs' };
    // A test that arrives brings a stopped alert back, from now on.
    if (r.ok && a.status === 'stopped') await db.prepare("UPDATE alerts SET status = 'active', fails = 0, last_sign_id = (SELECT COALESCE(MAX(id), 0) FROM signs) WHERE id = ?").bind(a.id).run();
    return r.ok ? json({ sent: true }) : json({ error: 'not_delivered', hint: `The test did not arrive (${r.status}).` }, 502);
  }
  return json({ error: 'method_not_allowed' }, 405);
}

/* ---------- Public ends: Telegram's webhook, email confirm and stop ---------- */
function page(title, body, status = 200) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title} · Auspex</title><link rel="icon" href="/favicon.svg?v=4" type="image/svg+xml"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500&family=Newsreader:opsz,wght@6..72,400&display=swap"><link rel="stylesheet" href="/styles.css"></head><body class="inner"><main id="main"><div class="page-pad"></div><section class="acct wrap"><div class="panel acct-card acct-signin"><h1>${title}</h1>${body}</div></section></main></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' } });
}
const EXPIRED = () => page('This link has expired', '<p>It was used already, or more than 24 hours have passed.</p><p><a href="/account#alerts">Set the alert again</a></p>', 410);

async function hook(req, env, selectRecent) {
  const given = req.headers.get('x-telegram-bot-api-secret-token') ?? '';
  if (!available(env).telegram || (await sha(given)) !== (await sha(env.TG_HOOK_SECRET))) return new Response('not found', { status: 404 });
  const ok = new Response('ok');
  const u = await req.json().catch(() => null);
  const db = env.DB;
  // Blocking the bot deletes what Auspex holds about the chat.
  if (u?.my_chat_member?.new_chat_member?.status === 'kicked') {
    await db.prepare("DELETE FROM alerts WHERE channel = 'telegram' AND target = ?").bind(String(u.my_chat_member.chat.id)).run();
    return ok;
  }
  const msg = u?.message;
  if (!msg || msg.chat?.type !== 'private' || typeof msg.text !== 'string') return ok;
  const chat = String(msg.chat.id);
  const say = (text) => tg(env, 'sendMessage', { chat_id: chat, text, link_preview_options: { is_disabled: true } });
  const start = /^\/start(?:@\w+)?(?:\s+(\S+))?/.exec(msg.text);
  if (start?.[1]) {
    const a = await byCode(db, 'telegram', start[1]);
    if (!a) { await say(`That link was used already or is older than ${CODE_MINUTES.telegram} minutes. Make a new one: ${SITE}/account#alerts`); return ok; }
    await activate(env, a, chat, selectRecent, () => say(`Linked. ${scope(a)} New signs arrive here after each 15-minute read.\n\nSend /stop to end it.`));
    return ok;
  }
  if (/^\/stop\b/.test(msg.text)) {
    const r = await db.prepare("DELETE FROM alerts WHERE channel = 'telegram' AND target = ?").bind(chat).run();
    await say(r.meta.changes ? 'Stopped. Auspex has deleted this chat from its list.' : 'No alerts are linked to this chat.');
    return ok;
  }
  await say(`Auspex sends new public signs on Robinhood Chain, each with its source link.\n\nTo start, sign in and choose what to follow: ${SITE}/account#alerts\n\n/stop ends alerts in this chat.`);
  return ok;
}

export function scope(a) {
  const symbols = JSON.parse(a.symbols), kinds = JSON.parse(a.kinds);
  return `Following ${symbols.length ? symbols.join(', ') : 'every token'}, ${kinds.length ? kinds.map((k) => LABEL[k] ?? k).join(', ') : 'every kind of sign except HoodLock records'}.`;
}

/** /v1/telegram, /v1/alerts/confirm, /v1/alerts/stop. Returns null when the path is not one of these. */
export async function open(req, env, url, selectRecent) {
  const p = url.pathname, db = env.DB;
  if (p === '/v1/telegram') return req.method === 'POST' ? hook(req, env, selectRecent) : new Response('not found', { status: 404 });
  // Mail scanners open links by themselves, so a GET only shows a button and the POST does the work.
  if (p === '/v1/alerts/confirm') {
    const code = url.searchParams.get('t') ?? '';
    const a = await byCode(db, 'email', code);
    if (!a) return EXPIRED();
    if (req.method !== 'POST') return page('Confirm your alerts', `<p>${esc(scope(a))}</p><form method="post" action="/v1/alerts/confirm?t=${code}"><button class="btn btn-solid">Confirm this address</button></form>`);
    if (!(await activate(env, a, a.target, selectRecent))) return EXPIRED();
    return page('Alerts are on', '<p>A test sign is on its way. If it lands in spam, mark it as not spam so the next ones reach you.</p><p><a href="/account#alerts">Your alerts</a></p>');
  }
  if (p === '/v1/alerts/stop') {
    const id = url.searchParams.get('id') ?? '', t = url.searchParams.get('t') ?? '';
    const a = /^[0-9a-f]{16}$/.test(id) ? await db.prepare('SELECT id, stop FROM alerts WHERE id = ?').bind(id).first() : null;
    const mine = a && (await sha(t)) === (await sha(a.stop));
    if (req.method === 'POST') {
      if (mine) await db.prepare('DELETE FROM alerts WHERE id = ?').bind(a.id).run();
      return page('Alerts stopped', '<p>Auspex has deleted this address. You can set a new alert at any time from your account.</p>');
    }
    if (!mine) return page('Alerts already stopped', '<p>No alert uses this link any more.</p>');
    return page('Stop these emails?', `<p>Auspex deletes this address and sends nothing more to it.</p><form method="post" action="/v1/alerts/stop?id=${a.id}&amp;t=${a.stop}"><button class="btn btn-solid">Stop and delete</button></form>`);
  }
  return null;
}

/** Cron: new signs to every active alert. selectSigns(afterId, limit) returns signs oldest first. */
export async function deliver(env, selectSigns, send = sendTo) {
  const db = env.DB;
  await db.prepare("DELETE FROM alerts WHERE status = 'pending' AND code_expires_at < ?").bind(now()).run();
  await db.prepare('DELETE FROM alert_counts WHERE day < ?').bind(new Date(Date.now() - 2 * 86400e3).toISOString().slice(0, 10)).run();
  const on = available(env);
  const rows = (await db.prepare("SELECT * FROM alerts WHERE status = 'active' ORDER BY last_sign_id LIMIT 300").all()).results.filter((a) => on[a.channel]);
  if (!rows.length) return { alerts: 0, sent: 0 };
  // Read once per cursor, so one alert that is far behind never hides new signs from the others.
  const reads = new Map();
  const after = async (id) => { if (!reads.has(id)) reads.set(id, await selectSigns(id, 200)); return reads.get(id); };
  let sent = 0, tries = 0;
  for (const a of rows) {
    const next = await after(a.last_sign_id);
    if (!next.length) continue;
    const top = next.at(-1).id;
    const mine = next.filter((s) => wants(a, s));
    if (!mine.length) { await db.prepare('UPDATE alerts SET last_sign_id = ? WHERE id = ?').bind(top, a.id).run(); continue; }
    if (tries >= MAX_SENDS) break;
    // Over a daily email limit the cursor stays, and the signs go out together the next day.
    if (a.channel === 'email' && !((await take(db, `email:${a.id}`, DAILY.email_one)) && (await take(db, 'email:all', DAILY.email_all)))) continue;
    tries++;
    const r = await send(env, a, mine);
    if (r.ok) sent++;
    const fails = r.ok ? 0 : a.fails + (r.later ? 0 : 1);
    const status = r.gone || fails >= MAX_FAILS ? 'stopped' : 'active';
    await db.prepare('UPDATE alerts SET last_sign_id = ?, fails = ?, status = ?, last_status = ?, last_at = ? WHERE id = ?')
      .bind(r.ok ? top : a.last_sign_id, fails, status, r.status, now(), a.id).run();
  }
  return { alerts: rows.length, sent };
}
