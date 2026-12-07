// Ask Auspex: private inference through OffRouter.
// The browser verifies OffRouter's enclave, encrypts the question and the public records to it,
// and posts the ciphertext here. This Worker only adds the OffRouter key and enforces limits:
// it cannot read the question or the answer, and neither can OffRouter's gateway.

export const OFFROUTER = 'https://offrouter.org';
export const MODEL = 'gemma-4-31b';
export const E2EE_MODEL = 'google/gemma-4-31b-it';
export const MAX_TOKENS = 700;
const MAX_BODY = 64 * 1024;
const MAX_MESSAGES = 3;
const PER_IP_HOUR = 10;
const PER_DAY = 200;
const E2EE_HEADERS = ['x-e2ee-version', 'x-client-pub-key', 'x-model-pub-key', 'x-e2ee-nonce', 'x-e2ee-timestamp'];
const PASS_BACK = ['x-offrouter-receipt', 'x-offrouter-receipt-url', 'x-offrouter-attestation', 'x-e2ee-applied', 'x-e2ee-version', 'x-offrouter-forwarded'];

async function sha(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function info(env) {
  return {
    model: MODEL,
    e2ee: { version: '2', model: E2EE_MODEL },
    max_tokens: MAX_TOKENS,
    limits: { per_ip_hour: PER_IP_HOUR, per_day: PER_DAY },
    ready: Boolean(env.OFFROUTER_KEY),
    attestation: `${OFFROUTER}/v1/private/attestation?model=${MODEL}&nonce=<32 random bytes, hex>`,
    receipts: `${OFFROUTER}/v1/private/receipts/{id}`,
    how: 'POST /v1/ask with an E2EE v2 chat completion body and its five X-E2EE headers. Plain text is refused: Auspex only forwards ciphertext.',
  };
}

// Checks the shape only. Message content is ciphertext, so it can't be read here, only sized.
export function check(body, headers) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'json_body_required';
  if (body.model !== MODEL) return 'model_not_allowed';
  if (headers.get('x-e2ee-version') !== '2') return 'e2ee_required';
  for (const h of E2EE_HEADERS) if (!/^[0-9a-fx]{1,300}$/i.test(headers.get(h) ?? '')) return 'e2ee_headers_required';
  const allowed = new Set(['model', 'messages', 'max_tokens', 'stream', 'temperature']);
  for (const k of Object.keys(body)) if (!allowed.has(k)) return `field_not_allowed:${k}`;
  if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > MAX_MESSAGES) return 'messages_1_to_3';
  for (const m of body.messages) {
    if (!m || (m.role !== 'system' && m.role !== 'user') || typeof m.content !== 'string' || !/^[0-9a-f]+$/i.test(m.content)) return 'messages_must_be_encrypted';
  }
  if (body.stream !== undefined && body.stream !== false) return 'stream_not_supported';
  if (body.max_tokens !== undefined && !(Number.isInteger(body.max_tokens) && body.max_tokens > 0 && body.max_tokens <= MAX_TOKENS)) return `max_tokens_1_to_${MAX_TOKENS}`;
  if (body.temperature !== undefined && !(typeof body.temperature === 'number' && body.temperature >= 0 && body.temperature <= 1)) return 'temperature_0_to_1';
  return null;
}

export async function ask(req, env, json) {
  if (!env.OFFROUTER_KEY) return json({ error: 'ask_not_configured' }, 503, 0);
  const raw = await req.text();
  if (raw.length > MAX_BODY) return json({ error: 'body_too_large', hint: `${MAX_BODY} bytes` }, 413, 0);
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: 'json_body_required' }, 400, 0); }
  const bad = check(body, req.headers);
  if (bad) return json({ error: bad }, 400, 0);

  const db = env.DB;
  const ip = await sha(`ask:${req.headers.get('cf-connecting-ip') ?? 'unknown'}`);
  const now = Date.now();
  const [mine, all] = await Promise.all([
    db.prepare('SELECT COUNT(*) n FROM asks WHERE ip_hash = ? AND at > ?').bind(ip, new Date(now - 3600e3).toISOString()).first(),
    db.prepare('SELECT COUNT(*) n FROM asks WHERE at > ?').bind(new Date(now - 86400e3).toISOString()).first(),
  ]);
  if (mine.n >= PER_IP_HOUR) return json({ error: 'rate_limited', hint: `${PER_IP_HOUR} questions per hour` }, 429, 0);
  if (all.n >= PER_DAY) return json({ error: 'daily_limit', hint: `${PER_DAY} questions a day across all users; try again later` }, 429, 0);

  const out = { model: MODEL, messages: body.messages, max_tokens: body.max_tokens ?? MAX_TOKENS, stream: false };
  if (body.temperature !== undefined) out.temperature = body.temperature;
  const fwd = { authorization: `Bearer ${env.OFFROUTER_KEY}`, 'content-type': 'application/json' };
  for (const h of E2EE_HEADERS) fwd[h] = req.headers.get(h);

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
  await db.prepare('INSERT INTO asks (at, ip_hash, status, receipt, charge_usd, e2ee) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(at, ip, r.status, receipt, charge, r.headers.get('x-e2ee-applied') === 'true' ? 1 : 0).run().catch(() => {});

  const h = { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'access-control-expose-headers': PASS_BACK.join(', ') };
  for (const k of PASS_BACK) { const v = r.headers.get(k); if (v) h[k] = v; }
  if (!r.ok) {
    // Pass OffRouter's error code through, never its full body (it could echo request details).
    let code = 'offrouter_error';
    try { code = JSON.parse(text)?.error?.code || code; } catch {}
    return new Response(JSON.stringify({ error: code, status: r.status }), { status: r.status === 409 ? 409 : 502, headers: h });
  }
  return new Response(text, { status: 200, headers: h });
}

// Public counts only: how many answers were served and how many came back encrypted.
export async function stats(db) {
  const r = await db.prepare("SELECT COUNT(*) n, SUM(e2ee) e, MAX(at) last FROM asks WHERE status = 200").first();
  return { answered: r?.n ?? 0, encrypted: r?.e ?? 0, last_at: r?.last ?? null };
}
