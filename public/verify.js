// The in-browser checks behind every "verify" button on /quantum and /finder: keys, signatures, Merkle proofs and the
// anchor transaction are read from public endpoints and checked here, in the visitor's browser.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dtf = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
export const when = (iso) => (iso ? `${dtf.format(new Date(iso))} UTC` : 'unknown');
export const num = (n) => Number(n).toLocaleString('en-US');
export const TX = 'https://robinhoodchain.blockscout.com/tx/';
export const ADDR = 'https://robinhoodchain.blockscout.com/address/';

// Reads retry on a timeout, a network error or a 408/425/429/5xx, with backoff and jitter; writes never retry.
const RETRY_ON = new Set([408, 425, 429, 500, 502, 503, 504]);
async function fetchRetry(url, init = {}, { tries = 3, timeout = 10000, read = !init.method || init.method === 'GET' } = {}) {
  for (let i = 0; ; i++) {
    const last = !read || i >= tries - 1;
    try {
      const r = await fetch(url, read ? { ...init, signal: AbortSignal.timeout(timeout) } : init);
      if (last || !RETRY_ON.has(r.status)) return r;
      const wait = Number(r.headers.get('retry-after'));
      await new Promise((ok) => setTimeout(ok, wait > 0 ? Math.min(wait * 1000, 5000) : Math.min(250 * 2 ** i, 4000) + Math.random() * 200));
    } catch (err) {
      if (last) throw err;
      await new Promise((ok) => setTimeout(ok, Math.min(250 * 2 ** i, 4000) + Math.random() * 200));
    }
  }
}

export async function get(path) {
  const r = await fetchRetry(path, { headers: { accept: 'application/json' } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`);
  return body;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const u8 = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));
const utf8 = (t) => new TextEncoder().encode(t);
const shaB = async (b) => hex(await crypto.subtle.digest('SHA-256', b));
const sha = (t) => shaB(utf8(t));
const cat2 = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
async function pair(a, b) {
  const [x, y] = a < b ? [a, b] : [b, a];
  const buf = new Uint8Array(64); buf.set(u8(x)); buf.set(u8(y), 32);
  return shaB(buf);
}
async function rootOf(leaves) {
  let cur = leaves;
  while (cur.length > 1) { const n = []; for (let i = 0; i < cur.length; i += 2) n.push(i + 1 < cur.length ? await pair(cur[i], cur[i + 1]) : cur[i]); cur = n; }
  return cur[0];
}
async function fold(leaf, proof) { let h = leaf; for (const s of proof) h = await pair(h, s); return h; }

let pqP, keysP;
const loadPQ = () => (pqP ||= import('/vendor/pq.js?v=17'));
export const pqKeys = () => (keysP ||= get('/v1/pq'));
export const qid = (fp) => `q:${fp.slice(0, 8)}`;

async function verifyAnchor(id) {
  const [{ ml_dsa65, slh_dsa_sha2_128s }, k, { anchor: a, leaves }] = await Promise.all([loadPQ(), pqKeys(), get(`/v1/anchors/${id}`)]);
  const pkMl = u8(k.ml_dsa_65.public_key), pkSlh = u8(k.slh_dsa_sha2_128s.public_key);
  const out = [
    [`Merkle root rebuilt from ${leaves.length} leaves`, (await rootOf(leaves.map((l) => l.hash))) === a.root],
    ...(leaves.some((l) => l.type === 'sign') ? [[`${leaves.filter((l) => l.type === 'sign').length} signs: each leaf is sha256 of its text`, (await Promise.all(leaves.filter((l) => l.type === 'sign').map(async (l) => (await sha(l.text)) === l.hash))).every(Boolean)]] : []),
    ['Signed statement names this root', !!a.statement?.includes(`\nroot=${a.root}\n`)],
    ['ML-DSA-65 signature (lattice)', !!a.sig_ml && ml_dsa65.verify(u8(a.sig_ml), utf8(a.statement), pkMl)],
    ['SLH-DSA-SHA2-128s signature (hash-based)', !!a.sig_slh && slh_dsa_sha2_128s.verify(u8(a.sig_slh), utf8(a.statement), pkSlh)],
    ['Signature hash matches the anchor data', !!a.sig_ml && (await shaB(cat2(u8(a.sig_ml), u8(a.sig_slh)))) === a.sigs_hash],
    ['Key fingerprint matches /v1/pq', a.key_fp === k.fingerprint && (await shaB(cat2(pkMl, pkSlh))) === k.fingerprint],
  ];
  if (a.tx_hash) {
    const r = await fetchRetry('https://robinhood.drpc.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionByHash', params: [a.tx_hash] }) }, { read: true }).then((x) => x.json()).catch(() => null);
    out.push(['Same data in the Robinhood Chain transaction', r ? r.result?.input?.toLowerCase() === a.data : null]);
    if (a.contract) out.push(['Sent to the AuspexAnchors contract', r ? r.result?.to?.toLowerCase() === a.contract : null]);
  } else out.push(['Not on Robinhood Chain yet', null]);
  return out;
}

async function verifySeal(c) {
  const [{ ml_dsa65 }, k, j] = await Promise.all([loadPQ(), pqKeys(), get(`/v1/seals/${c}`)]);
  const out = [];
  const v = j.verdict;
  if (v) {
    out.push(['Verdict hash = sha256(signed statement)', (await sha(v.statement)) === v.hash]);
    out.push(['Statement matches this seal (commit, status, body)', v.statement.includes(`commit=${j.seal.commit_hash}\n`) && v.statement.includes(`\nstatus=${j.seal.status}\n`) && v.statement.includes(`body_sha256=${await sha(j.seal.body)}\n`)]);
    out.push(['Auspex ML-DSA-65 signature on the verdict', ml_dsa65.verify(u8(v.sig_ml), utf8(v.statement), u8(k.ml_dsa_65.public_key))]);
    out.push(v.anchor ? [`Verdict is in anchor ${v.anchor.id}`, (await fold(v.hash, v.anchor.proof)) === v.anchor.root] : ['Verdict waits for the next anchor, within the hour', null]);
  }
  out.push(j.anchor ? [`Seal hash is in anchor ${j.anchor.id}`, (await fold(j.seal.commit_hash, j.anchor.proof)) === j.anchor.root] : ['Seal waits for the next anchor, within the hour', null]);
  if (j.finder) {
    const f = await get(j.finder.key);
    out.push([`Finder ${qid(j.finder.fp)} named inside the sealed body`, JSON.parse(j.seal.body).finder === j.finder.fp && (await shaB(u8(f.finder.pk))) === j.finder.fp]);
    out.push(['Finder ML-DSA-65 signature on the reveal', ml_dsa65.verify(u8(j.finder.reveal_sig), utf8(j.finder.reveal_message), u8(f.finder.pk))]);
  }
  return out;
}

// A verify button opens its result under its own list row; pressing it again closes it.
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-verify]');
  if (!b || b.disabled) return;
  const li = b.closest('li');
  let box = li.nextElementSibling?.classList.contains('vrf') ? li.nextElementSibling : null;
  if (box) { box.remove(); return; }
  box = Object.assign(document.createElement('li'), { className: 'vrf' });
  box.textContent = 'Checking in your browser…';
  li.after(box);
  b.disabled = true;
  try {
    const rows = b.dataset.verify === 'anchor' ? await verifyAnchor(b.dataset.id) : await verifySeal(b.dataset.id);
    box.innerHTML = `<ul>${rows.map(([t, ok]) => `<li class="${ok === null ? 'wait' : ok ? 'ok' : 'no'}"><span>${ok === null ? '·' : ok ? '✓' : '✕'}</span>${esc(t)}</li>`).join('')}</ul>`;
  } catch (err) { box.innerHTML = `<span class="err">Check stopped: ${esc(err.message)}</span>`; }
  b.disabled = false;
});
