// Ask Auspex: private inference through OffRouter.
// The browser verifies OffRouter's enclave, encrypts the question and the public records to it,
// and posts the ciphertext here. This Worker only adds the OffRouter key and enforces limits:
// it cannot read the question or the answer, and neither can OffRouter's gateway.

export const OFFROUTER = 'https://offrouter.org';
// Tried in this order: when OffRouter says a model is unavailable, the browser verifies the next
// model's enclave and asks again. gemma and gpt-oss run in Phala GPU TEEs (E2EE v2); Locksley runs
// in OffRouter's own TDX enclave (E2EE v3, X-Wing key exchange), so one outage rarely hits both.
// Reasoning models get more room because their thinking counts toward max_tokens.
export const MODELS = [
  { id: 'gemma-4-31b', version: '2', e2ee: 'google/gemma-4-31b-it', max_tokens: 700 },
  { id: 'locksley-27b', version: '3', e2ee: 'locksley-27b', max_tokens: 700 },
  { id: 'gpt-oss-120b', version: '2', e2ee: 'openai/gpt-oss-120b', max_tokens: 1500 },
];
export const MODEL = MODELS[0].id;
export const E2EE_MODEL = MODELS[0].e2ee;
export const MAX_TOKENS = Math.max(...MODELS.map((m) => m.max_tokens));
const byId = new Map(MODELS.map((m) => [m.id, m]));
const MAX_BODY = 64 * 1024;
const MAX_MESSAGES = 3;
const PER_IP_HOUR = 10;
const PER_DAY = 200;
// Without an account: a couple of questions per address a day, so anyone can try the whole path, and a small
// site-wide visitor budget on top.
const VISITOR_PER_DAY = 2;
const VISITOR_ALL_DAY = 40;
// Header -> longest hex allowed. v3 sends the X-Wing ciphertext (1120 bytes) instead of a client key.
const E2EE_HEADERS = {
  2: { 'x-e2ee-version': 1, 'x-client-pub-key': 200, 'x-model-pub-key': 200, 'x-e2ee-nonce': 100, 'x-e2ee-timestamp': 20 },
  3: { 'x-e2ee-version': 1, 'x-model-pub-key': 100, 'x-e2ee-encap': 2400, 'x-e2ee-nonce': 100, 'x-e2ee-timestamp': 20 },
};
const PASS_BACK = ['x-offrouter-receipt', 'x-offrouter-receipt-url', 'x-offrouter-attestation', 'x-e2ee-applied', 'x-e2ee-version', 'x-offrouter-forwarded'];

async function sha(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function info(env) {
  return {
    model: MODEL,
    e2ee: { version: '2', model: E2EE_MODEL },
    max_tokens: MODELS[0].max_tokens,
    models: MODELS.map((m) => ({ id: m.id, e2ee: { version: m.version, model: m.e2ee }, max_tokens: m.max_tokens })),
    limits: { per_ip_hour: PER_IP_HOUR, per_day: PER_DAY, visitor_per_day: VISITOR_PER_DAY, per_account_day: { free: 5, partner: 10, holder: 25, pro: 100 } },
    account_required: false,
    ready: Boolean(env.OFFROUTER_KEY),
    attestation: `${OFFROUTER}/v1/private/attestation?model=<model id>&nonce=<32 random bytes, hex>`,
    receipts: `${OFFROUTER}/v1/private/receipts/{id}`,
    how: "POST /v1/ask with an encrypted chat completion body and its five X-E2EE headers, in the model's E2EE version (2 or 3). Plain text is refused: Auspex only forwards ciphertext.",
  };
}

// Checks the shape only. Message content is ciphertext, so it can't be read here, only sized.
export function check(body, headers) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'json_body_required';
  const model = byId.get(body.model);
  if (!model) return 'model_not_allowed';
  if (headers.get('x-e2ee-version') !== model.version) return `e2ee_v${model.version}_required`;
  for (const [h, max] of Object.entries(E2EE_HEADERS[model.version])) {
    const v = headers.get(h) ?? '';
    if (!/^[0-9a-fx]+$/i.test(v) || v.length > max) return 'e2ee_headers_required';
  }
  const allowed = new Set(['model', 'messages', 'max_tokens', 'stream', 'temperature']);
  for (const k of Object.keys(body)) if (!allowed.has(k)) return `field_not_allowed:${k}`;
  if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > MAX_MESSAGES) return 'messages_1_to_3';
  for (const m of body.messages) {
    if (!m || (m.role !== 'system' && m.role !== 'user') || typeof m.content !== 'string' || !/^[0-9a-f]+$/i.test(m.content)) return 'messages_must_be_encrypted';
  }
  if (body.stream !== undefined && body.stream !== false) return 'stream_not_supported';
  if (body.max_tokens !== undefined && !(Number.isInteger(body.max_tokens) && body.max_tokens > 0 && body.max_tokens <= model.max_tokens)) return `max_tokens_1_to_${model.max_tokens}`;
  if (body.temperature !== undefined && !(typeof body.temperature === 'number' && body.temperature >= 0 && body.temperature <= 1)) return 'temperature_0_to_1';
  return null;
}

// Visitors get VISITOR_PER_DAY questions per address; an account gets a daily quota by tier (free 5, holders more).
// The per-IP and site-wide limits stay as a backstop.
export async function ask(req, env, json, w = null, limits = null) {
  if (!env.OFFROUTER_KEY) return json({ error: 'ask_not_configured' }, 503, 0);
  if (w?.invalid) return json({ error: 'invalid_api_key' }, 401, 0);
  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ error: 'body_too_large', hint: `${MAX_BODY} bytes` }, 413, 0);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'json_body_required' }, 400, 0); }
  const bad = check(body, req.headers);
  if (bad) return json({ error: bad }, 400, 0);

  const db = env.DB;
  const ip = await sha(`ask:${req.headers.get('cf-connecting-ip') ?? 'unknown'}`);
  const now = Date.now();
  const quota = limits?.ask_per_day ?? 5;
  const day = new Date(now - 86400e3).toISOString();
  if (!w) {
    const [me, vis] = await Promise.all([
      db.prepare('SELECT COUNT(*) n FROM asks WHERE ip_hash = ? AND account_id IS NULL AND at > ? AND status < 500').bind(ip, day).first(),
      db.prepare('SELECT COUNT(*) n FROM asks WHERE account_id IS NULL AND at > ? AND status < 500').bind(day).first(),
    ]);
    if (me.n >= VISITOR_PER_DAY) return json({ error: 'account_required', hint: `${VISITOR_PER_DAY} questions a day without an account. Sign in with your wallet at https://auspexagent.com/account for more.` }, 401, 0);
    if (vis.n >= VISITOR_ALL_DAY) return json({ error: 'account_required', hint: 'The visitor questions for today are used up. Sign in with your wallet for your own quota.' }, 401, 0);
  }
  const [mine, all, acct] = await Promise.all([
    // Only answered or refused-by-OffRouter calls count: a 5xx cost nothing, and the browser retries on another model.
    db.prepare('SELECT COUNT(*) n FROM asks WHERE ip_hash = ? AND at > ? AND status < 500').bind(ip, new Date(now - 3600e3).toISOString()).first(),
    db.prepare('SELECT COUNT(*) n FROM asks WHERE at > ? AND status < 500').bind(new Date(now - 86400e3).toISOString()).first(),
    w ? db.prepare('SELECT COUNT(*) n FROM asks WHERE account_id = ? AND at > ? AND status < 500').bind(w.account.id, day).first() : { n: 0 },
  ]);
  if (w && acct.n >= quota) return json({ error: 'quota_reached', hint: `${quota} private questions per 24 hours on this account`, used: acct.n, quota }, 429, 0);
  if (mine.n >= PER_IP_HOUR) return json({ error: 'rate_limited', hint: `${PER_IP_HOUR} questions per hour` }, 429, 0);
  if (all.n >= PER_DAY) return json({ error: 'daily_limit', hint: `${PER_DAY} questions a day across all users; try again later` }, 429, 0);

  const out = { model: body.model, messages: body.messages, max_tokens: body.max_tokens ?? byId.get(body.model).max_tokens, stream: false };
  if (body.temperature !== undefined) out.temperature = body.temperature;
  const fwd = { authorization: `Bearer ${env.OFFROUTER_KEY}`, 'content-type': 'application/json' };
  for (const h of Object.keys(E2EE_HEADERS[byId.get(body.model).version])) fwd[h] = req.headers.get(h);

  const at = new Date().toISOString();
  let r;
  try {
    r = await fetch(`${OFFROUTER}/v1/chat/completions`, { method: 'POST', headers: fwd, body: JSON.stringify(out) });
  } catch {
    return json({ error: 'offrouter_unreachable' }, 502, 0);
  }
  const text = await r.text();
  const receipt = r.headers.get('x-offrouter-receipt');
  const charge = r.headers.get('x-offrouter-charge-usd');
  await db.prepare('INSERT INTO asks (at, ip_hash, status, receipt, charge_usd, e2ee, model, account_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(at, ip, r.status, receipt, charge, r.headers.get('x-e2ee-applied') === 'true' ? 1 : 0, body.model, w?.account.id ?? null).run().catch(() => {});

  const h = { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-expose-headers': PASS_BACK.join(', ') };
  for (const k of PASS_BACK) { const v = r.headers.get(k); if (v) h[k] = v; }
  if (!r.ok) {
    // Pass OffRouter's error code through, never its full body (it could echo request details).
    // The request body is ciphertext, so a short message can't leak the question.
    let code = 'offrouter_error';
    let message;
    try {
      const e = JSON.parse(text)?.error;
      code = e?.code || code;
      if (typeof e?.message === 'string') message = e.message.replace(/[0-9a-f]{64,}/gi, '…').slice(0, 240);
    } catch {}
    return new Response(JSON.stringify({ error: code, status: r.status, ...(message ? { message } : {}) }), { status: r.status === 409 ? 409 : 502, headers: h });
  }
  return new Response(text, { status: 200, headers: h });
}

// Public counts only: how many answers were served and how many came back encrypted.
export async function stats(db) {
  const r = await db.prepare("SELECT COUNT(*) n, SUM(e2ee) e, MAX(at) last FROM asks WHERE status = 200").first();
  const per = await db.prepare("SELECT model, COUNT(*) n FROM asks WHERE status = 200 AND model IS NOT NULL GROUP BY model").all().catch(() => ({ results: [] }));
  return { answered: r?.n ?? 0, encrypted: r?.e ?? 0, last_at: r?.last ?? null, by_model: Object.fromEntries((per.results ?? []).map((x) => [x.model, x.n])) };
}
