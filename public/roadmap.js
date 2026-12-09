// /roadmap: the six numbers under the title, read from the public API when the page loads.
// The lists themselves are plain HTML, so the page reads the same with scripts off.
const $ = (s) => document.querySelector(s);
const num = (n) => Number(n).toLocaleString('en-US');

// Reads retry on a timeout, a network error or a 408/425/429/5xx, with backoff and jitter (same rule as quantum.js).
const RETRY_ON = new Set([408, 425, 429, 500, 502, 503, 504]);
async function fetchRetry(url, init = {}, { tries = 3, timeout = 10000 } = {}) {
  for (let i = 0; ; i++) {
    const last = i >= tries - 1;
    try {
      const r = await fetch(url, { ...init, signal: AbortSignal.timeout(timeout) });
      if (last || !RETRY_ON.has(r.status)) return r;
      const wait = Number(r.headers.get('retry-after'));
      await new Promise((ok) => setTimeout(ok, wait > 0 ? Math.min(wait * 1000, 5000) : Math.min(250 * 2 ** i, 4000) + Math.random() * 200));
    } catch (err) {
      if (last) throw err;
      await new Promise((ok) => setTimeout(ok, Math.min(250 * 2 ** i, 4000) + Math.random() * 200));
    }
  }
}

async function get(path) {
  const r = await fetchRetry(path, { headers: { accept: 'application/json' } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
  return body;
}

const set = (id, text) => { const el = $(id); if (el) el.textContent = text; };

// Each endpoint fills its own cells; one failing leaves the others standing.
const reads = [
  [['#r-signs', '#r-anchored', '#r-anchors'], '/v1/anchors', ({ totals: t }) => {
    set('#r-signs', num(t.signs_recorded));
    set('#r-anchored', `${num(t.signs_anchored)} of ${num(t.signs_recorded)}`);
    set('#r-anchors', num(t.anchors));
  }],
  [['#r-sources'], '/v1/status', (s) => {
    set('#r-sources', `${s.sources.filter((x) => x.ok).length} of ${s.sources.length}, every ${s.poll_minutes} min`);
  }],
  [['#r-asks'], '/v1/ask', (a) => set('#r-asks', num(a.served.answered))],
  [['#r-pool'], '/v1/seals/leaders', ({ rewards: r }) => {
    set('#r-pool', r.on ? `${num(r.pool_left)} of ${num(r.pool)} AUSPEX` : 'Reward is off');
  }],
];

const failed = [];
await Promise.all(reads.map(async ([ids, path, fill]) => {
  try { fill(await get(path)); } catch { ids.forEach((id) => set(id, 'Not loaded')); failed.push(path); }
}));

if (failed.length) {
  const note = $('#r-note');
  note.textContent = 'Some numbers did not load. Reload the page, or read them at the source: ';
  failed.forEach((path, i) => {
    const a = document.createElement('a');
    a.href = path; a.textContent = path;
    note.append(a, i < failed.length - 1 ? ', ' : '.');
  });
}
