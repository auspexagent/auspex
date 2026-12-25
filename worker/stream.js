// GET /v1/stream: new signs as Server-Sent Events, for agents that would rather hold one connection than poll.
// Each sign is one event (id = sign id, event = sign, data = the same JSON as /v1/signs). The connection starts
// after since_id, the Last-Event-ID header (EventSource sends it on reconnect), or the newest sign. It checks for
// new signs every CHECK_MS, sends a comment line between checks so proxies keep it open, and ends after OPEN_MS
// with event: bye, so a client reconnects with its last id and misses nothing.

export const CHECK_MS = 20_000;
export const OPEN_MS = 10 * 60_000;
export const BACKLOG = 200;
const enc = new TextEncoder();

export function frame(s) {
  return `id: ${s.id}\nevent: sign\ndata: ${JSON.stringify(s)}\n\n`;
}

/** The filters /v1/signs takes (kind as one kind or a list, symbol), plus where to start. */
export function options(url, req) {
  const kinds = (url.searchParams.get('kind') ?? '').split(',').map((k) => k.trim()).filter((k) => /^[a-z_]{2,20}$/.test(k)).slice(0, 10);
  const sym = url.searchParams.get('symbol')?.toUpperCase().trim() || null;
  if (sym && !/^[A-Z0-9.]{1,24}$/.test(sym)) throw new Error('bad_symbol');
  const raw = url.searchParams.get('since_id') ?? req.headers.get('last-event-id');
  const since = raw == null || raw === '' ? null : Number(raw);
  if (since != null && (!Number.isSafeInteger(since) || since < 0)) throw new Error('bad_since_id');
  return { kinds, sym, since };
}

/**
 * select(where, args, limit) returns signs oldest first. Returns a Response whose body keeps reading until the
 * client leaves or OPEN_MS passes. wait(ms) is injectable for tests.
 */
export function open({ kinds, sym, since }, select, last, { wait = (ms) => new Promise((r) => setTimeout(r, ms)), check = CHECK_MS, openFor = OPEN_MS } = {}) {
  const { readable, writable } = new TransformStream();
  const w = writable.getWriter();
  const where = ['s.baseline = 0', 's.id > ?'];
  const extra = [];
  if (kinds.length) { where.push(`s.kind IN (${kinds.map(() => '?').join(', ')})`); extra.push(...kinds); }
  if (sym) { where.push("(t.symbol = ? OR (s.ticker = ? AND s.kind = 'oracle') OR s.token_key IN (?, ?))"); extra.push(sym, sym, `hoodeth:${sym.toLowerCase()}`, `watch:${sym.toLowerCase()}`); }
  (async () => {
    const end = Date.now() + openFor;
    try {
      let cursor = since ?? (await last());
      await w.write(enc.encode(`retry: 15000\n: auspex signs after ${cursor}. A sign is a public record, not a prediction.\n\n`));
      while (Date.now() < end) {
        const rows = await select(where.join(' AND '), [cursor, ...extra], BACKLOG);
        for (const s of rows) await w.write(enc.encode(frame(s)));
        if (rows.length) cursor = rows.at(-1).id;
        // A full page means more are waiting: read again at once.
        if (rows.length === BACKLOG) continue;
        await wait(Math.min(check, end - Date.now()));
        await w.write(enc.encode(`: ${cursor}\n\n`));
      }
      await w.write(enc.encode(`event: bye\ndata: {"reconnect_after_id":${cursor}}\n\n`));
    } catch { /* the client left */ }
    await w.close().catch(() => {});
  })();
  return new Response(readable, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', 'x-accel-buffering': 'no' },
  });
}
