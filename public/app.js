const $ = (s, el = document) => el.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const KIND = { proposed: 'BitGo pull request', registry: 'Custody registry', ofc: 'BitGo OFC list', oracle: 'Oracle feed', listing: 'App listing', contract: 'Contract change', trading_contract: 'Trading contract', lock: 'HoodLock', check: 'Enclaus check' };
// A registry token's proxy slot that starts from none is its first deployment, not a change (a watched contract already existed).
const kindOf = (s) => s.kind === 'contract' && s.token_kind !== 'watched' && /^Proxy (beacon|implementation) changed: none /.test(s.note ?? '') ? 'Contract deployed' : KIND[s.kind] || s.kind;
// "All" leaves out the OFC list: BitGo adds an OFC entry in the same commit as the registry entry, so it would
// repeat every registry sign. It stays in the API and in each token's history.
const FEED_ALL = 'proposed,registry,oracle,listing,contract,trading_contract,check';

const dtf = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const df = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const dm = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const when = (iso) => (iso ? dtf.format(new Date(iso)) + ' UTC' : 'unknown');
const day = (iso) => (iso ? df.format(new Date(iso)) : 'unknown');
const short = (iso) => (iso ? dm.format(new Date(iso)) : '?');
const num = (n) => Number(n).toLocaleString('en-US');
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Without the sign-in flag, account-only endpoints would answer 401 anyway; skip the request and show the lock.
const ACCOUNT_ONLY = /^\/v1\/proposals\?state=(?!open)|^\/v1\/leads$/;
const maybeIn = () => /(?:^|; )auspex_in=1/.test(document.cookie);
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

async function get(path) {
  if (!maybeIn() && ACCOUNT_ONLY.test(path)) throw Object.assign(new Error('account_required'), { status: 401 });
  const r = await fetchRetry(path, { headers: { accept: 'application/json' } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(body.error || `HTTP ${r.status}`); e.status = r.status; throw e; }
  return body;
}

/* Parts that need a free account show this instead of an error. data-sign-in starts the wallet flow (auth.js). */
const locked = (what) => `<div class="lock"><p><b>${what}</b></p><p>Free with an account. Sign in with your wallet: one signature, no gas, no email.</p><p class="lock-go"><button type="button" class="btn btn-solid btn-sm" data-sign-in>Sign in</button><a class="link-btn" href="/account">What an account unlocks</a></p></div>`;
const needs = (e) => e?.status === 401;

/* Old homepage anchors still work: sections that moved send the visitor to their page. */
(() => {
  const moved = { '#seal': '/seal', '#alerts': '/alerts', '#api': '/alerts#api', '#lookup': '/#tokens', '#lead': '/#tokens', '#path': '/#tokens', '#orbit': '/#coverage', '#gaps': '/#coverage', '#catalogue': '/#coverage', '#agent': '/private' };
  if (location.pathname === '/' && moved[location.hash]) location.replace(moved[location.hash]);
})();

/* ---------- Sealed signs: hash in the browser, reveal later ---------- */
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const u8 = (h) => Uint8Array.from(String(h).match(/../g) || [], (x) => parseInt(x, 16));
const shaB = async (b) => hex(await crypto.subtle.digest('SHA-256', b));
const sha = (t) => shaB(new TextEncoder().encode(t));
const SL = { sealed: 'sealed', true: 'true', false: 'false', review: 'review' };
const KEEP = 'auspex-receipts';
const FKEYS = 'auspex-finder-keys';
const TX = 'https://robinhoodchain.blockscout.com/tx/';
const ADDR = 'https://robinhoodchain.blockscout.com/address/';
const anchorChip = (st, tx) => st === 'confirmed' && tx
  ? `<a class="st st-anchor on" href="${TX}${esc(tx)}" rel="noopener" target="_blank">anchored</a>`
  : st ? '<span class="st st-anchor">anchor pending</span>' : '<span class="st st-anchor">next anchor</span>';
const qid = (fp) => `q:${fp.slice(0, 8)}`;

// Post-quantum code (noble ML-DSA-65 + SLH-DSA, 15 KB gzipped) loads only when it is needed.
let pqP;
const loadPQ = () => (pqP ||= import('/vendor/pq.js?v=17'));

// Finder keys: ML-DSA-65 key pairs made in this browser from a random 32-byte seed.
const finderKeys = () => { try { return JSON.parse(localStorage.getItem(FKEYS) || '[]'); } catch { return []; } };
async function keyPair(seed) {
  const { ml_dsa65 } = await loadPQ();
  const kp = ml_dsa65.keygen(u8(seed));
  return { ...kp, fp: await shaB(kp.publicKey) };
}
async function finderKey(create) {
  const list = finderKeys();
  if (list[0]) return list[0];
  if (!create) return null;
  const seed = hex(crypto.getRandomValues(new Uint8Array(32)));
  const k = { v: 1, app: 'auspex', type: 'finder-key', alg: 'ML-DSA-65', seed, fp: (await keyPair(seed)).fp, made: new Date().toISOString() };
  localStorage.setItem(FKEYS, JSON.stringify([k]));
  return k;
}
function saveFile(obj, name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' })), download: name });
  a.click();
}
function finderLine() {
  const k = finderKeys()[0];
  $('#finder-id').innerHTML = k
    ? `Finder key <code title="${esc(k.fp)}">${esc(qid(k.fp))}</code>, ML-DSA-65, kept in this browser.`
    : 'A post-quantum finder key (ML-DSA-65) is made in this browser on your first signed seal.';
  $('#finder-save').hidden = !k;
}

function sealUI() {
  const tabs = { seal: $('#tab-seal'), reveal: $('#tab-reveal') };
  const panes = { seal: $('#pane-seal'), reveal: $('#pane-reveal') };
  const show = (k) => {
    for (const [n, t] of Object.entries(tabs)) { t.setAttribute('aria-selected', String(n === k)); panes[n].hidden = n !== k; }
  };
  tabs.seal.addEventListener('click', () => show('seal'));
  tabs.reveal.addEventListener('click', () => { show('reveal'); kept(); });

  const holders = { merge: 'https://github.com/BitGo/BitGoJS/pull/…', registry: 'https://github.com/BitGo/BitGoJS/commit/…', wallet: '0x… transaction hash on Robinhood Chain', oracle: '0x… Chainlink feed proxy address', other: 'https://…' };
  panes.seal.addEventListener('change', (e) => { if (e.target.name === 'kind') $('#seal-url').placeholder = holders[e.target.value]; });
  // Links from the home page arrive as /seal?kind=merge&url=…&note=…
  const qs = new URLSearchParams(location.search);
  if (holders[qs.get('kind')]) {
    const radio = panes.seal.querySelector(`input[name="kind"][value="${qs.get('kind')}"]`);
    radio.checked = true;
    $('#seal-url').placeholder = holders[qs.get('kind')];
    if (/^https:\/\/github\.com\/BitGo\/BitGoJS\//.test(qs.get('url') || '')) $('#seal-url').value = qs.get('url');
    if (qs.get('note')) $('#seal-note').value = qs.get('note').slice(0, 280);
  }

  finderLine();
  $('#finder-save').addEventListener('click', () => { const k = finderKeys()[0]; if (k) saveFile(k, `auspex-finder-key-${k.fp.slice(0, 8)}.json`); });
  $('#finder-file').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const out = $('#seal-out');
    try {
      const k = JSON.parse(await file.text());
      if (k.type !== 'finder-key' || !/^[0-9a-f]{64}$/.test(k.seed || '')) throw new Error('not a finder key file');
      const fp = (await keyPair(k.seed)).fp;
      const list = finderKeys().filter((x) => x.fp !== fp);
      localStorage.setItem(FKEYS, JSON.stringify([{ ...k, fp }, ...list]));
      finderLine();
      out.innerHTML = `Finder key <b>${esc(qid(fp))}</b> is now in this browser.`;
    } catch (err) { out.innerHTML = `<span class="err">Key not loaded: ${esc(err.message)}</span>`; }
    e.target.value = '';
  });

  const out = $('#seal-out');
  panes.seal.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(panes.seal);
    const signed = $('#seal-sign').checked;
    const btn = $('#seal-go');
    btn.disabled = true;
    // A merge call is about a public pull request, so it is sealed and revealed in one request and judged later.
    if (f.get('kind') === 'merge') {
      out.innerHTML = 'Sealing your call…';
      try {
        const r = await fetch('/v1/calls', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: String(f.get('url')).trim(), note: String(f.get('note') || '').trim() }) });
        const j = await r.json().catch(() => ({}));
        if (r.status === 401) { out.innerHTML = locked('A merge call'); return; }
        if (!r.ok) throw new Error(j.hint || j.error || `HTTP ${r.status}`);
        const list = JSON.parse(localStorage.getItem(KEEP) || '[]'); list.unshift({ ...j.receipt, sealed_at: j.seal.sealed_at }); localStorage.setItem(KEEP, JSON.stringify(list.slice(0, 50)));
        out.innerHTML = `Called at <b>${esc(when(j.seal.sealed_at))}</b>. <span class="st st-${esc(j.seal.status)}">${esc(SL[j.seal.status] || j.seal.status)}</span><br>${esc(j.seal.detail || '')}<br>Nothing else to do: the verdict comes when the pull request is merged or closed, and a true call gets a card in the ledger. It counts on the leaderboard below.`;
        panes.seal.reset();
        ledger();
      } catch (err) {
        out.innerHTML = `<span class="err">Not sealed: ${esc(err.message)}</span>`;
      } finally { btn.disabled = false; }
      return;
    }
    out.innerHTML = signed ? 'Loading your finder key…' : 'Hashing in your browser…';
    try {
      const fresh = signed && !finderKeys().length;
      const k = signed ? await finderKey(true) : null;
      const body = JSON.stringify({ v: k ? 2 : 1, kind: f.get('kind'), url: String(f.get('url')).trim(), note: String(f.get('note') || '').trim(), ...(k ? { finder: k.fp } : {}) });
      const salt = hex(crypto.getRandomValues(new Uint8Array(32)));
      const commit = await sha(`${body}:${salt}`);
      const r = await fetch('/v1/seal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ commit }) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { out.innerHTML = locked('Sealing a sign'); return; }
      if (!r.ok) throw new Error(j.hint || j.error || `HTTP ${r.status}`);
      const receipt = { v: 1, app: 'auspex', commit, salt, body, sealed_at: j.sealed_at };
      const list = JSON.parse(localStorage.getItem(KEEP) || '[]'); list.unshift(receipt); localStorage.setItem(KEEP, JSON.stringify(list.slice(0, 50)));
      saveFile(receipt, `auspex-seal-${commit.slice(0, 10)}.json`);
      finderLine();
      out.innerHTML = `Sealed at <b>${esc(when(j.sealed_at))}</b>.<br>Commit <b>${esc(commit)}</b><br>Your receipt downloaded, and a copy stays in this browser. Lose both and the seal cannot be opened.`
        + (k ? `<br>Signed as finder <b>${esc(qid(k.fp))}</b>. Opening it also needs this key.${fresh ? ' <button type="button" class="link-btn" data-save-key>Save the key file now</button>' : ''}` : '');
      panes.seal.reset();
      ledger();
    } catch (err) {
      out.innerHTML = `<span class="err">Not sealed: ${esc(err.message)}</span>`;
    } finally { btn.disabled = false; }
  });
  out.addEventListener('click', (e) => { if (e.target.closest('[data-save-key]')) $('#finder-save').click(); });

  const rout = $('#reveal-out');
  $('#reveal-file').addEventListener('change', async (e) => { const file = e.target.files[0]; if (file) $('#reveal-text').value = await file.text(); });
  function kept() {
    const list = JSON.parse(localStorage.getItem(KEEP) || '[]');
    if (!list.length || rout.dataset.kept) return;
    rout.dataset.kept = '1';
    rout.innerHTML = 'Receipts in this browser: ' + list.slice(0, 6).map((r, i) => `<button type="button" class="link-btn" data-kept="${i}">${esc(r.commit.slice(0, 10))}</button>`).join(' · ');
    rout.addEventListener('click', (ev) => { const b = ev.target.closest('[data-kept]'); if (b) $('#reveal-text').value = JSON.stringify(list[Number(b.dataset.kept)], null, 2); });
  }
  panes.reveal.addEventListener('submit', async (e) => {
    e.preventDefault();
    let rc, body;
    try { rc = JSON.parse($('#reveal-text').value); body = JSON.parse(rc.body); } catch { rout.innerHTML = '<span class="err">That is not a receipt file.</span>'; return; }
    try {
      const req = { commit: rc.commit, salt: rc.salt, body: rc.body };
      if (body.finder) {
        const k = finderKeys().find((x) => x.fp === body.finder);
        if (!k) throw new Error(`this seal needs finder key ${qid(body.finder)}. Load its key file under the Seal tab first.`);
        rout.innerHTML = `Signing the reveal as ${esc(qid(k.fp))}…`;
        const { ml_dsa65 } = await loadPQ();
        const kp = await keyPair(k.seed);
        req.finder_pk = hex(kp.publicKey);
        req.finder_sig = hex(ml_dsa65.sign(new TextEncoder().encode(`AUSPEX-PQ1 reveal\ncommit=${rc.commit}`), kp.secretKey));
      }
      rout.innerHTML = 'Checking the public record…';
      const r = await fetch('/v1/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req) });
      const j = await r.json().catch(() => ({}));
      const sl = j.seal;
      if (!sl) throw new Error(j.hint || j.error || `HTTP ${r.status}`);
      if (sl.status === 'true') cards.set(sl.commit_hash, sl);
      rout.innerHTML = `Verdict <span class="st st-${esc(sl.status)}">${esc(SL[sl.status] || sl.status)}</span>${sl.first ? '<span class="st st-first">first</span>' : ''}${sl.verdict_id ? '<span class="st st-q">ML-DSA signed</span>' : ''}<br>${esc(sl.detail || '')}<br>Sealed ${esc(when(sl.sealed_at))}, revealed ${esc(when(sl.revealed_at))}.${j.error === 'already_revealed' ? '<br>This seal was already open.' : ''}${sl.status === 'true' ? `<br><button type="button" class="link-btn" data-card="${esc(sl.commit_hash)}">Download your card</button>` : ''}`;
      ledger();
    } catch (err) {
      rout.innerHTML = `<span class="err">Not revealed: ${esc(err.message)}</span>`;
    }
  });

  // Card buttons on true seals: a PNG drawn in this browser.
  $('#seal').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-card]');
    if (!b || b.disabled) return;
    b.disabled = true;
    try { await sealCard(b.dataset.card); } catch (err) { b.textContent = `Card failed: ${err.message}`; }
    b.disabled = false;
  });

  // Verify buttons in the ledger and the anchor list: every check runs in this browser.
  $('#seal').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-verify]');
    if (!b || b.disabled) return;
    const li = b.closest('li');
    let box = li.nextElementSibling?.classList.contains('vrf') ? li.nextElementSibling : null;
    if (box) { box.remove(); return; }
    box = Object.assign(document.createElement('li'), { className: 'vrf' });
    box.innerHTML = 'Checking in your browser…';
    li.after(box);
    b.disabled = true;
    try {
      const rows = b.dataset.verify === 'anchor' ? await verifyAnchor(b.dataset.id) : await verifySeal(b.dataset.id);
      box.innerHTML = `<ul>${rows.map(([t, ok]) => `<li class="${ok === null ? 'wait' : ok ? 'ok' : 'no'}"><span>${ok === null ? '·' : ok ? '✓' : '✕'}</span>${esc(t)}</li>`).join('')}</ul>`;
    } catch (err) { box.innerHTML = `<span class="err">Check stopped: ${esc(err.message)}</span>`; }
    b.disabled = false;
  });
  ledger();
}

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
const cat2 = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
let keysP;
const pqKeys = () => (keysP ||= get('/v1/pq'));
const utf8 = (t) => new TextEncoder().encode(t);

async function verifyAnchor(id) {
  const [{ ml_dsa65, slh_dsa_sha2_128s }, k, { anchor: a, leaves }] = await Promise.all([loadPQ(), pqKeys(), get(`/v1/anchors/${id}`)]);
  const pkMl = u8(k.ml_dsa_65.public_key), pkSlh = u8(k.slh_dsa_sha2_128s.public_key);
  const out = [
    [`Merkle root rebuilt from ${leaves.length} leaves`, (await rootOf(leaves.map((l) => l.hash))) === a.root],
    ['Signed statement names this root', !!a.statement?.includes(`\nroot=${a.root}\n`)],
    ['ML-DSA-65 signature (lattice)', !!a.sig_ml && ml_dsa65.verify(u8(a.sig_ml), utf8(a.statement), pkMl)],
    ['SLH-DSA-SHA2-128s signature (hash-based)', !!a.sig_slh && slh_dsa_sha2_128s.verify(u8(a.sig_slh), utf8(a.statement), pkSlh)],
    ['Signature hash matches the anchor data', !!a.sig_ml && (await shaB(cat2(u8(a.sig_ml), u8(a.sig_slh)))) === a.sigs_hash],
    ['Key fingerprint matches /v1/pq', a.key_fp === k.fingerprint && (await shaB(cat2(pkMl, pkSlh))) === k.fingerprint],
  ];
  if (a.tx_hash) {
    const r = await fetchRetry('https://robinhood.drpc.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionByHash', params: [a.tx_hash] }) }, { read: true }).then((x) => x.json()).catch(() => null);
    out.push(['Same data in the Robinhood Chain transaction', r ? r.result?.input?.toLowerCase() === a.data : null]);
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

const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const finderLink = (r, name) => (r ? `<a href="/finder/${esc(r)}"><code>${esc(name)}</code></a>` : `<code>${esc(name)}</code>`);

async function leaders(round = new Date().toISOString().slice(0, 7)) {
  const el = $('#leaders');
  if (!el) return;
  const pick = $('#lb-round');
  try {
    const { leaders: rows, rewards, rounds } = await get(`/v1/seals/leaders?round=${encodeURIComponent(round)}`);
    if (!pick.dataset.ready) {
      pick.dataset.ready = '1';
      pick.innerHTML = [...new Set([round, ...rounds])].map((m) => `<option value="${esc(m)}">${esc(monthName(m))}</option>`).join('') + '<option value="all">All time</option>';
      pick.value = round;
      pick.addEventListener('change', () => leaders(pick.value));
    }
    el.innerHTML = rows.length
      ? rows.slice(0, 10).map((r) => `<li><span>#${r.rank}</span>${finderLink(r.record, r.finder)}<span>${r.first ? `<span class="st st-first">${r.first} first</span>` : ''}<span class="st st-true">${r.true} true</span>${r.false ? `<span class="st st-false">${r.false} false</span>` : ''}${r.open ? `<span class="st">${r.open} open</span>` : ''}</span><span class="what">last reveal ${esc(when(r.last_at))}</span></li>`).join('')
      : `<li class="state">${round === 'all' ? 'No revealed seal from a signed-in account yet.' : `No verdict in ${esc(monthName(round))} yet.`} The first true call takes the top line.</li>`;
    const rw = $('#rewards');
    if (rewards.on) {
      rw.hidden = false;
      rw.innerHTML = `<b>Reward: ${num(rewards.amount)} $AUSPEX</b>, enough for the Holder tier, for the first true seal of a record from a signed-in account: a merge call sealed at least an hour before the merge, or a registry commit that adds a token Auspex had not recorded yet, in BitGo's master branch and made after 10 Dec 2026. Paid by hand from the team wallet on Robinhood Chain, at most ${rewards.weekly_cap} a UTC week. Pool: ${num(rewards.pool_left)} of ${num(rewards.pool)} $AUSPEX left; when it is spent the reward ends. Each reward is listed here with its payment transaction.`
        + (rewards.list.length ? `<ul>${rewards.list.map((p) => `<li>${finderLink(p.record, p.address)} ${num(Number(p.amount))} $AUSPEX · ${esc(p.ref)} · ${p.status === 'paid' && p.tx_hash ? `<a href="${TX}${esc(p.tx_hash)}" rel="noopener" target="_blank">paid</a>` : esc(p.status)}</li>`).join('')}</ul>` : '');
    } else rw.hidden = true;
  } catch { el.innerHTML = '<li class="state">The leaderboard did not load.</li>'; }
}

async function ledger() {
  const el = $('#ledger');
  anchors();
  leaders();
  try {
    const { seals, counts } = await get('/v1/seals?limit=12');
    $('#ledger-n').textContent = `${num(counts.total || 0)} sealed · ${num(counts.revealed || 0)} revealed · ${num(counts.proven || 0)} true`;
    if (!seals.length) { el.innerHTML = '<li class="state">No seals yet. The first one gets the first line.</li>'; return; }
    el.innerHTML = seals.map((sl) => {
      let what = '<span>Sealed. Contents unknown until the finder reveals it.</span>';
      if (sl.body) {
        let b = {}; try { b = JSON.parse(sl.body); } catch {}
        const link = /^https?:\/\//.test(b.url || '') ? `<a href="${esc(b.url)}" rel="noopener nofollow" target="_blank">${esc(b.url)}</a>` : `<code>${esc(b.url || '')}</code>`;
        what = `<span>${esc(b.kind || sl.kind)} · ${link}${b.note ? ` · ${esc(b.note)}` : ''}</span>`;
      }
      const fin = sl.finder ? `<span class="st st-q" title="${esc(sl.finder)}">${esc(qid(sl.finder))}</span>` : '';
      const vb = (sl.verdict_id || sl.anchor_id ? ` <button type="button" class="link-btn" data-verify="seal" data-id="${esc(sl.commit_hash)}">verify</button>` : '')
        + (sl.status === 'true' ? ` <button type="button" class="link-btn" data-card="${esc(sl.commit_hash)}">card</button>` : '');
      if (sl.status === 'true') cards.set(sl.commit_hash, sl);
      return `<li><span>${esc(when(sl.sealed_at))}</span><code title="${esc(sl.commit_hash)}">${esc(sl.commit_hash.slice(0, 12))}…</code><span><span class="st st-${esc(sl.status)}">${esc(SL[sl.status] || sl.status)}</span>${sl.first ? '<span class="st st-first">first</span>' : ''}${fin}</span><span class="what">${what} ${anchorChip(sl.anchor_status, sl.anchor_tx)}${vb}</span></li>`;
    }).join('');
  } catch {
    el.innerHTML = '<li class="state">The ledger did not load. Try again in a moment.</li>';
  }
}

/* ---------- Seal card ---------- */
// A 1200 × 675 PNG for a true seal, drawn on a canvas from the public record. Nothing is uploaded.
const cards = new Map();
const KLABEL = { registry: 'Registry sign', merge: 'Merge call', wallet: 'Wallet sign', oracle: 'Oracle sign', other: 'Public sign' };
const cardDay = (iso) => { const d = new Date(iso); return `${d.getUTCDate()} ${d.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })} ${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`; };

async function sealCard(c) {
  const j = await get(`/v1/seals/${c}`);
  const sl = j.seal;
  if (sl.status !== 'true') throw new Error('only true seals get a card');
  let b = {}; try { b = JSON.parse(sl.body); } catch {}
  await Promise.all(['600 64px Newsreader', 'italic 500 64px Newsreader', '500 22px "IBM Plex Mono"', '400 26px Geist'].map((f) => document.fonts.load(f).catch(() => {})));
  const W = 1200, H = 675, cv = Object.assign(document.createElement('canvas'), { width: W, height: H });
  const x = cv.getContext('2d');
  x.fillStyle = '#08080a'; x.fillRect(0, 0, W, H);
  const g = x.createRadialGradient(1000, 80, 0, 1000, 80, 700); g.addColorStop(0, 'rgba(142,230,255,.16)'); g.addColorStop(1, 'rgba(142,230,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.strokeStyle = '#26262c'; x.lineWidth = 2; x.strokeRect(28, 28, W - 56, H - 56);
  const mono = (s, px, col, X, Y) => { x.font = `500 ${px}px "IBM Plex Mono", ui-monospace, monospace`; x.fillStyle = col; x.fillText(s, X, Y); };
  mono('AUSPEX', 22, '#ece7dc', 72, 92);
  mono(`${KLABEL[sl.kind] || 'Sign'} · seal ${c.slice(0, 10)}…`, 20, '#a09a8f', 72, 128);
  // Verdict chips
  let cx = 72;
  for (const [t, col] of [['TRUE', '#8ee6ff'], ...(sl.first ? [['FIRST', '#ece7dc']] : []), ...(j.verdict ? [['ML-DSA-65 SIGNED', '#a09a8f']] : [])]) {
    x.font = '500 20px "IBM Plex Mono", monospace';
    const w = x.measureText(t).width + 36;
    x.strokeStyle = col; x.lineWidth = 1.5; x.beginPath(); x.roundRect(cx, 168, w, 40, 20); x.stroke();
    x.fillStyle = col; x.fillText(t, cx + 18, 195); cx += w + 14;
  }
  // Headline
  const lead = sl.kind === 'merge' ? /, (.+?) after the seal/.exec(sl.detail || '')?.[1] : null;
  const head = sl.kind === 'merge' ? (lead ? `Called it ${lead} early.` : 'Called the merge.') : sl.first ? 'Sealed it first.' : 'Sealed and proven.';
  x.fillStyle = '#ece7dc'; x.font = '600 76px Newsreader, Georgia, serif'; x.fillText(head, 72, 320);
  const what = sl.kind === 'merge' || sl.kind === 'registry' ? `BitGoJS ${String(sl.ref || '').replace(/^merge:/, 'pull request #').replace(/^pull:/, 'pull request #').replace(/^commit:(.{8}).*/, 'commit $1')}` : String(sl.ref || '').slice(0, 60);
  x.font = '400 30px Geist, system-ui, sans-serif'; x.fillStyle = '#ece7dc'; x.fillText(what, 72, 380);
  if (b.note) { x.fillStyle = '#a09a8f'; x.font = 'italic 500 28px Newsreader, Georgia, serif'; x.fillText(`“${b.note.slice(0, 70)}${b.note.length > 70 ? '…' : ''}”`, 72, 426); }
  // Facts
  const rows = [["Sealed", cardDay(sl.sealed_at)], ['Verdict', (sl.detail || '').slice(0, 64)], ['Anchor', j.verdict?.anchor ? `#${j.verdict.anchor.id} on Robinhood Chain` : j.anchor ? `#${j.anchor.id} on Robinhood Chain` : 'next anchor, within the hour']];
  rows.forEach(([k, v], i) => { mono(k.toUpperCase(), 18, '#a09a8f', 72, 500 + i * 40); x.font = '400 24px Geist, system-ui, sans-serif'; x.fillStyle = '#ece7dc'; x.fillText(v, 220, 500 + i * 40); });
  mono('Verify it yourself: auspexagent.com/seal', 18, '#a09a8f', 72, 632);
  const a = Object.assign(document.createElement('a'), { href: cv.toDataURL('image/png'), download: `auspex-seal-${c.slice(0, 10)}.png` });
  a.click();
}

async function anchors() {
  const el = $('#anchors');
  try {
    const { signer, pq, anchors: rows } = await get('/v1/anchors');
    $('#anchor-who').innerHTML = (signer ? `from <a href="${ADDR}${esc(signer)}" rel="noopener" target="_blank">${esc(signer.slice(0, 8))}…${esc(signer.slice(-4))}</a>` : 'anchor wallet not set yet')
      + (pq ? ' · <a href="/v1/pq" target="_blank" rel="noopener">post-quantum keys</a>' : '');
    if (!rows.length) { el.innerHTML = '<li class="state">No anchor yet. The first one is written in the hour after the first seal.</li>'; return; }
    el.innerHTML = rows.map((a) => {
      const st = a.status === 'confirmed' ? `<a class="st st-true" href="${TX}${esc(a.tx_hash)}" rel="noopener" target="_blank">on chain</a>`
        : a.status === 'sent' ? '<span class="st">sent</span>' : a.status === 'failed' ? '<span class="st st-false">failed</span>' : '<span class="st">not sent</span>';
      const why = a.status === 'confirmed' ? `block ${num(a.block)} · ${esc(when(a.anchored_at))}` : esc(a.note || 'waiting for the next run');
      const n = a.seals_n == null ? `${num(a.count)} seal${a.count === 1 ? '' : 's'}` : `${num(a.seals_n)} seal${a.seals_n === 1 ? '' : 's'}, ${num(a.verdicts_n)} verdict${a.verdicts_n === 1 ? '' : 's'}`;
      const vb = a.sigs_hash ? ` <span class="st st-q">ML-DSA + SLH-DSA</span> <button type="button" class="link-btn" data-verify="anchor" data-id="${esc(a.id)}">verify</button>` : '';
      return `<li><span>${esc(when(a.created_at))}</span><code title="${esc(a.root)}">${esc(a.root.slice(0, 12))}…</code><span>${st}</span><span class="what">${n} · ${why}${vb}</span></li>`;
    }).join('');
  } catch {
    el.innerHTML = '<li class="state">Anchors did not load. Try again in a moment.</li>';
  }
}

/* Newest confirmed anchor, under the hero film: real block and key fingerprint, links to /quantum. */
// The small line above the hero title: how many sources were read in the last poll, and when.
async function sealLine() {
  const el = $('#seal-line');
  if (!el) return;
  try {
    const st = await get('/v1/status');
    const ok = st.sources.filter((x) => x.ok);
    const last = ok.map((x) => x.ok_at).sort().at(-1);
    el.textContent = `${ok.length} of ${st.sources.length} sources live${last ? ` · read ${ago(last)}` : ''}`;
    el.title = 'Each public source Auspex reads, and when it was last read. Opens the raw status.';
    el.hidden = false;
  } catch {}
}

/* ---------- Orbit ---------- */
async function orbit() {
  const stage = $('#orbit-stage');
  let points;
  try { ({ points } = await get('/v1/sky')); }
  catch (e) {
    if (needs(e)) { stage.classList.add('is-locked'); stage.insertAdjacentHTML('beforeend', `<div class="orbit-core">${locked('The coverage map')}</div>`); return; }
    stage.insertAdjacentHTML('beforeend', '<p class="state orbit-core">The orbit could not load.</p>'); return;
  }

  const byNew = (a, b) => (b.registry_at || '').localeCompare(a.registry_at || '');
  const tokens = points.filter((p) => p.kind !== 'stock').sort((a, b) => (b.listed_at ? 1 : 0) - (a.listed_at ? 1 : 0) || byNew(a, b));
  const fed = points.filter((p) => p.kind === 'stock' && p.has_feed).sort(byNew);
  const waiting = points.filter((p) => p.kind === 'stock' && !p.has_feed).sort(byNew);

  let cards = [];
  let paused = false;
  let rot = 0;
  let small = null;

  function build() {
    const isSmall = stage.clientWidth < 520;
    if (isSmall === small) return;
    small = isSmall;
    cards.forEach((c) => c.el.remove());
    cards = [];
    const n = small ? [5, 6, 7] : [8, 10, 12];
    const rings = [
      { list: tokens.slice(0, n[0]), r: 0.18, speed: 1.0, sub: (p) => p.listed_at ? `<span class="on">listed ${short(p.listed_at)}</span>` : `<span class="sub">reg ${short(p.registry_at)}</span>` },
      { list: fed.slice(0, n[1]), r: 0.33, speed: -0.6, sub: (p) => `<span class="sub">feed · reg ${short(p.registry_at)}</span>` },
      { list: waiting.slice(0, n[2]), r: 0.48, speed: 0.35, sub: (p) => `<span class="sub">reg ${short(p.registry_at)}</span>` },
    ];
    rings.forEach((ring, ri) => {
      ring.list.forEach((p, i) => {
        const el = document.createElement('button');
        el.type = 'button';
        el.className = `card${p.kind !== 'stock' ? ' tok' : ''}`;
        el.dataset.sym = p.symbol;
        el.setAttribute('aria-label', `${p.symbol}, read its signs`);
        el.innerHTML = `<b>${esc(p.symbol)}</b>${ring.sub(p)}`;
        stage.append(el);
        cards.push({ el, r: ring.r, speed: ring.speed, a0: (i / ring.list.length) * Math.PI * 2 + ri * 0.5 });
      });
    });
    place();
  }

  function place() {
    const w = stage.clientWidth;
    for (const c of cards) {
      const a = c.a0 + rot * c.speed;
      c.el.style.left = `${w / 2 + Math.cos(a) * c.r * w}px`;
      c.el.style.top = `${w / 2 + Math.sin(a) * c.r * w}px`;
    }
  }

  stage.addEventListener('pointerenter', () => (paused = true));
  stage.addEventListener('pointerleave', () => (paused = false));
  stage.addEventListener('focusin', () => (paused = true));
  stage.addEventListener('focusout', () => (paused = false));
  stage.addEventListener('click', (e) => { const b = e.target.closest('[data-sym]'); if (b) lookup(b.dataset.sym, true); });

  let visible = false;
  new IntersectionObserver(([e]) => (visible = e.isIntersecting)).observe(stage);
  new ResizeObserver(() => { build(); place(); }).observe(stage);
  build();

  let last = 0;
  const frame = (t) => {
    const dt = last ? Math.min(t - last, 50) : 16;
    last = t;
    if (!paused && visible && !reduced) { rot += dt * 0.00009; place(); }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/* ---------- Signs feed ---------- */
const feedState = { kind: '', before: null, busy: false };

function signNote(s) {
  if (s.kind === 'registry') return `Added to BitGo's Robinhood Chain registry${s.name ? ` as <b>${esc(s.name)}</b>` : ''}`;
  if (s.kind === 'proposed') return `Proposed for BitGo's registry: ${esc(s.note || '')}`;
  return esc(s.note || '');
}
function proof(s) {
  const label = s.kind === 'registry' || s.kind === 'ofc' ? `commit ${s.ref}` : s.kind === 'proposed' ? `PR ${s.ref}` : s.ref || 'source';
  return `<a class="f-proof" href="${esc(s.source_url)}" rel="noopener" target="_blank">${esc(label)}</a>`;
}

async function loadFeed(reset) {
  if (feedState.busy) return;
  feedState.busy = true;
  const list = $('#feed'), state = $('#feed-state'), more = $('#feed-more');
  if (reset) { list.innerHTML = ''; feedState.before = null; }
  state.className = 'state'; state.textContent = 'Loading signs…'; state.hidden = false;
  more.disabled = true;
  try {
    const q = new URLSearchParams({ limit: '25' });
    q.set('kind', feedState.kind || FEED_ALL);
    if (feedState.before) q.set('before', feedState.before);
    const res = await get(`/v1/signs?${q}`);
    const { signs } = res;
    const gate = $('#feed-gate');
    if (gate) {
      // Visitors read the last 30 days; the note shows once they page past it.
      const edge = res.limited && feedState.before && !signs.length;
      gate.hidden = !edge;
      if (edge) gate.innerHTML = `<p>Signs older than ${res.window_days} days are in your free account, with API keys and alerts.</p><button type="button" class="btn btn-solid btn-sm" data-sign-in>Sign in free</button>`;
    }
    for (const s of signs) {
      const li = document.createElement('li');
      const tok = s.token_kind === 'token' || s.kind === 'listing';
      // A HoodLock record for a token outside the registry: its symbol is the token's own claim, so it is shown
      // plain (no lookup) and the note carries the contract address.
      const loose = s.kind === 'lock' && !s.token_kind;
      const LOGO = { lock: '/assets/hoodlock-64.png', check: '/assets/enclaus-64.png' };
      const kindLabel = LOGO[s.kind] ? `<img class="f-logo" src="${LOGO[s.kind]}" alt="" width="14" height="14">${esc(KIND[s.kind])}` : esc(kindOf(s));
      li.innerHTML = `<span class="f-at">${esc(when(s.at))}</span><span class="f-kind">${kindLabel}</span>` +
        (loose ? `<span class="f-sym f-sym-plain">${esc(s.symbol || '?')}</span>` : `<button type="button" class="f-sym link-btn${tok ? ' tok' : ''}" data-sym="${esc(s.symbol)}">${esc(s.symbol)}</button>`) +
        `<span class="f-note">${signNote(s)}</span>${proof(s)}`;
      list.append(li);
    }
    if (signs.length) feedState.before = signs.at(-1).at;
    more.hidden = signs.length < 25;
    if (!list.children.length && res.limited) state.textContent = `No sign of this kind in the last ${res.window_days} days. A free account reads the full history.`;
    else if (!list.children.length) state.textContent = feedState.kind === 'oracle'
      ? 'No new oracle feed since Auspex started watching. The feeds already live are in the coverage gaps below.'
      : feedState.kind === 'contract' || feedState.kind === 'trading_contract'
        ? 'None yet. Auspex started reading this on 6 December 2026; what the chain showed then is the baseline, and only changes after it become signs.'
        : 'No signs of this kind yet.';
    else state.hidden = true;
  } catch {
    state.className = 'state err';
    state.innerHTML = 'Signs could not load. <button type="button" class="link-btn" id="feed-retry">Try again</button>';
    $('#feed-retry').addEventListener('click', () => loadFeed(true));
  } finally {
    feedState.busy = false;
    more.disabled = false;
  }
}

function feed() {
  const press = (b) => {
    document.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    feedState.kind = b.dataset.kind;
  };
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    press(b);
    // Keep the filter in the address, so /?feed=lock#signs opens the feed on it.
    const u = new URL(location.href);
    if (b.dataset.kind) u.searchParams.set('feed', b.dataset.kind); else u.searchParams.delete('feed');
    history.replaceState(null, '', u);
    loadFeed(true);
  }));
  const pick = new URLSearchParams(location.search).get('feed');
  const start = pick && [...document.querySelectorAll('.seg button')].find((b) => b.dataset.kind === pick);
  if (start) { press(start); requestAnimationFrame(() => $('#signs')?.scrollIntoView()); }
  $('#feed-more').addEventListener('click', () => loadFeed(false));
  $('#feed').addEventListener('click', (e) => { const b = e.target.closest('[data-sym]'); if (b) lookup(b.dataset.sym, true); });
  loadFeed(true);
}

/* ---------- Open pull requests: call the merge ---------- */
async function calls() {
  const el = $('#calls');
  try {
    const { proposals } = await get('/v1/proposals?state=open');
    el.hidden = false;
    if (!proposals.length) {
      el.innerHTML = '<p><b>Call the next merge.</b> No BitGo pull request for a Robinhood Chain token is open right now. When one opens it shows here within 15 minutes, and you can seal that it will merge before it does. <a href="/seal?kind=merge">How a merge call works</a> · <a href="/seal#leaders-h">Leaderboard</a></p>';
      return;
    }
    el.innerHTML = `<p><b>Open now: call the merge.</b> Seal that a pull request will merge before it does. True only if it merges after your seal.</p><ul>${proposals.slice(0, 6).map((p) => {
      const href = `/seal?${new URLSearchParams({ kind: 'merge', url: p.url, note: `${p.symbols.join(', ')} merges into BitGo's Robinhood Chain list` })}`;
      return `<li><a href="${esc(p.url)}" rel="noopener" target="_blank">#${esc(p.pr)}</a><span>${esc(p.symbols.join(', '))}</span><span class="dim">opened ${esc(when(p.created_at))}</span><a class="btn btn-line btn-sm" href="${esc(href)}">Seal your call</a></li>`;
    }).join('')}</ul>`;
  } catch { el.hidden = true; }
}

/* ---------- Lookup ---------- */
// Under two days the gap reads in hours; a pull request is often merged the same morning.
const span = (a, b) => {
  const h = (Date.parse(b) - Date.parse(a)) / 3600e3;
  if (Math.abs(h) < 48) return `${Math.round(h * 10) / 10} h`;
  return `${Math.round(h / 24)} days`;
};

// Builder context read from HEY Research Lab, credited to HEY. Auspex shows it as HEY wrote it and adds no judgement.
function heyBlock(b) {
  if (!b) return '';
  const rows = [];
  if (b.status_label) rows.push(`<div><dt>Status</dt><dd>${esc(b.status_label)}${b.status_help ? `<span>${esc(b.status_help)}</span>` : ''}</dd></div>`);
  if (b.latest_ship) rows.push(`<div><dt>Latest ship</dt><dd>${b.latest_ship.url ? `<a href="${esc(b.latest_ship.url)}" rel="noopener" target="_blank">${esc(b.latest_ship.title)}</a>` : esc(b.latest_ship.title)}${b.latest_ship.at ? `<span>${esc(day(b.latest_ship.at))}</span>` : ''}</dd></div>`);
  if (b.ships_30d != null) rows.push(`<div><dt>Ships in 30 days</dt><dd>${b.ships_30d}</dd></div>`);
  if (b.verified_builder) rows.push('<div><dt>Builder</dt><dd>Verified on HEY</dd></div>');
  return `<section class="tk-hey" aria-label="Builder context from HEY Research Lab"><p class="tk-hey-h">Builder context</p>` +
    `<dl>${rows.join('')}</dl><p class="tk-hey-src">Source: ${b.url ? `<a href="${esc(b.url)}" rel="noopener" target="_blank">HEY Research Lab</a>` : 'HEY Research Lab'}${b.as_of ? `, read ${esc(day(b.as_of))}` : ''}</p><p class="tk-hey-f">${esc(b.note)}</p></section>`;
}

// Contract check by Enclaus, in its own box: Enclaus's result as it returned it, never read as a verdict on the token.
// Wording as Enclaus asks: never "safe" or "audited".
function checkBlock(c) {
  if (!c) return '';
  const rows = [`<div><dt>Result</dt><dd>${esc(c.headline)}${c.status === 'could-not-check' && c.summary ? `<span>${esc(c.summary)}</span>` : ''}</dd></div>`];
  if (c.tried != null) rows.push(`<div><dt>Exploits tried</dt><dd>${c.tried} on a fresh chain${c.conditions ? `<span>${c.conditions} ways to break it checked</span>` : ''}</dd></div>`);
  if (c.contract) rows.push(`<div><dt>Contract</dt><dd>${esc(c.contract)}</dd></div>`);
  rows.push(`<div><dt>Checked</dt><dd>${esc(when(c.at))}<span>Rechecked once a day</span></dd></div>`);
  if (c.per_day) rows.push(`<div><dt>Limits</dt><dd>${c.left_today} of ${c.per_day} checks left today<span>Auspex's partner quota at Enclaus</span></dd></div>`);
  return `<section class="tk-hey tk-chk${c.status === 'exploit-found' ? ' tk-chk-x' : ''}" aria-label="Contract check by Enclaus"><p class="tk-hey-h"><img class="f-logo" src="/assets/enclaus-64.png" alt="" width="14" height="14">Contract check by Enclaus</p>` +
    `<dl>${rows.join('')}</dl>${c.status === 'exploit-found' && c.summary ? `<p class="tk-hey-src">${esc(c.summary)}</p>` : ''}` +
    `<p class="tk-hey-src">Source: <a href="https://enclaus.dev" rel="noopener" target="_blank">Enclaus</a> Kestrel scanner. Enclaus keeps no scan by address: <a href="${esc(c.rerun)}" rel="noopener" target="_blank">rerun it on this address</a>.</p><p class="tk-hey-f">${esc(c.note)}</p></section>`;
}

// Official list check by eyebrow, for stock tokens: their answer, shown as they give it, read once a day.
function listBlock(c) {
  if (!c) return '';
  const on = c.official ? 'Yes' : c.state === 'other' ? 'No' : esc(c.state);
  const rows = [`<div><dt>On Robinhood's official list</dt><dd>${on}</dd></div>`];
  if (c.chain_name) rows.push(`<div><dt>Name on chain</dt><dd>${esc(c.chain_name)}</dd></div>`);
  if (c.isin) rows.push(`<div><dt>ISIN</dt><dd>${esc(c.isin)}</dd></div>`);
  rows.push(`<div><dt>Paused</dt><dd>${c.paused === 'yes' ? 'Yes' : c.paused === 'no' ? 'No' : 'Not read'}</dd></div>`);
  if (c.drift?.length) rows.push(`<div><dt>Differs from the list</dt><dd>${c.drift.map(esc).join(', ')}</dd></div>`);
  rows.push(`<div><dt>Checked</dt><dd>${esc(when(c.at))}<span>${c.list_source === 'live' ? 'Against the live list' : `Against the list as of ${esc(c.snapshot_date ?? 'its last copy')}`}, read once a day</span></dd></div>`);
  return `<section class="tk-hey tk-list" aria-label="Official list check by eyebrow"><p class="tk-hey-h"><img class="f-logo" src="/assets/eyebrow-64.png" alt="" width="14" height="14">Official list check by <a href="${esc(c.page)}" rel="noopener" target="_blank">eyebrow</a></p>` +
    `<dl>${rows.join('')}</dl><p class="tk-hey-f">Source: <a href="${esc(c.page)}" rel="noopener" target="_blank">eyebrow's stock token check</a>, which compares the contract with Robinhood's published list.</p></section>`;
}

// A contract Auspex watches outside BitGo's registry: what the contract is now, read every poll.
function watchBlock(w) {
  if (!w) return '';
  const own = w.owner === '0x0000000000000000000000000000000000000000' ? 'Renounced' : w.owner ? `<code>${esc(w.owner)}</code>` : 'No owner() function';
  const rows = [
    `<div><dt>Owner</dt><dd>${own}</dd></div>`,
    `<div><dt>Upgradeable proxy</dt><dd>${w.impl ? `Yes, code at <code>${esc(w.impl)}</code>` : w.beacon ? `Beacon proxy <code>${esc(w.beacon)}</code>` : 'No'}</dd></div>`,
    `<div><dt>Pause switch</dt><dd>${w.paused == null ? 'None' : w.paused ? 'Paused' : 'Can be paused, not paused'}</dd></div>`,
    `<div><dt>Checked</dt><dd>${esc(when(w.checked_at))}<span>Every 15 minutes since ${esc(when(w.added_at))}</span></dd></div>`,
  ];
  return `<section class="tk-hey" aria-label="Contract now"><p class="tk-hey-h">Contract now</p><dl>${rows.join('')}</dl>` +
    `<p class="tk-hey-f">${w.via === 'team' ? 'Added after its team pointed to this address.' : 'Added on request through <a href="/contracts">contract watch</a>.'} Watched is not a review and not a listing. A change in owner, pause or code shows above as a sign.</p></section>`;
}

async function lookup(sym, scroll) {
  const out = $('#lookup-out');
  const input = $('#lookup-in');
  sym = String(sym || '').trim().replace(/^\$/, '');
  // A contract address is looked up as itself; anything else is a ticker.
  sym = /^0x[0-9a-fA-F]{40}$/.test(sym) ? sym.toLowerCase() : sym.toUpperCase();
  if (!sym) return;
  input.value = sym;
  if (scroll) $('#lookup').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
  out.innerHTML = `<p class="state">Reading ${esc(sym)}…</p>`;
  try {
    const { token, feed, signs, lead, builder, contract_check, list_check, watched } = await get(`/v1/tokens/${encodeURIComponent(sym)}`);
    if (watched) sym = watched.symbol;
    const steps = signs.map((s) => ({ k: kindOf(s), at: s.at, note: s.kind === 'registry' || s.kind === 'ofc' ? `Commit ${s.ref}: ${s.note}` : s.kind === 'proposed' ? `Pull request ${s.ref} opened: ${s.note}` : s.note, url: s.source_url }));
    const merged = lead?.milestones?.merged;
    if (merged) steps.push({ k: 'Merged', at: merged, note: 'The pull request was merged into BitGo\'s master branch.', url: signs.find((s) => s.kind === 'proposed')?.source_url ?? '#' });
    if (feed && !signs.some((s) => s.kind === 'oracle')) {
      steps.push({ k: 'Oracle feed', at: null, note: `${feed.name} was already live when Auspex started watching, so its first date is not known.`, url: `https://data.chain.link/feeds/robinhood/mainnet/${feed.proxy}` });
    }
    const dated = steps.filter((s) => s.at).sort((a, b) => a.at.localeCompare(b.at));
    const undated = steps.filter((s) => !s.at);
    const tok = token && token.kind !== 'stock';
    let prev = null;
    const items = [...dated, ...undated].map((s) => {
      const gap = prev && s.at ? `<span class="p-gap">${span(prev, s.at)} after the previous sign</span>` : '';
      if (s.at) prev = s.at;
      return `<li class="${tok ? 'tok' : ''}"><span class="p-k">${esc(s.k)}</span><span class="p-at">${s.at ? esc(when(s.at)) : 'date unknown'}</span>${gap}` +
        `<span class="p-note">${esc(s.note)} <a href="${esc(s.url)}" rel="noopener" target="_blank">proof</a></span></li>`;
    }).join('');
    const kindLabel = token ? { stock: 'Stock token', token: 'Token', stable: 'Stablecoin' }[token.kind] : watched ? 'Contract watch, not in BitGo\'s registry' : 'Chainlink feed only';
    const address = token?.address ?? watched?.address;
    out.innerHTML = `<p class="tk-name">${esc(sym)}</p>` +
      `<p class="tk-sub">${esc(token?.name || watched?.name || feed?.name || '')} · ${esc(kindLabel)}${address ? ` · <code>${esc(address)}</code>` : ''}</p>` +
      listBlock(list_check) + (items ? `<ol class="path">${items}</ol>` : '') + watchBlock(watched) + heyBlock(builder) + checkBlock(contract_check);
  } catch (e) {
    out.innerHTML = needs(e) ? `<p class="tk-name">${esc(sym)}</p>${locked('Every token\'s history')}<p class="state">Without an account, try the <button type="button" class="link-btn" data-try="CASHCAT">CASHCAT</button> example.</p>`
      : e.status === 404
      ? `<p class="state">No public record for ${esc(sym)} yet. It is not in BitGo's Robinhood Chain registry, Chainlink's feed list or contract watch. <a href="/contracts">Ask Auspex to watch its contract</a>.</p>`
      : `<p class="state err">Could not read ${esc(sym)} right now. Try again in a moment.</p>`;
  }
}

function lookupUI() {
  $('#lookup-form').addEventListener('submit', (e) => { e.preventDefault(); lookup($('#lookup-in').value); });
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-try]'); if (b) lookup(b.dataset.try, !b.closest('#lookup')); });
}

/* ---------- Gaps ---------- */
async function gaps() {
  const fill = (id, list, key) => {
    $(id).innerHTML = list.length ? list.map((x) => `<li><button type="button" data-sym="${esc(x[key])}">${esc(x[key])}</button></li>`).join('') : '<li>None right now.</li>';
  };
  try {
    const g = await get('/v1/gaps');
    $('#gap-a-n').textContent = g.stock_without_feed.length;
    $('#gap-b-n').textContent = g.feed_without_registry.length;
    fill('#gap-a', g.stock_without_feed, 'symbol');
    fill('#gap-b', g.feed_without_registry, 'ticker');
  } catch (e) {
    if (needs(e)) { $('#gaps').innerHTML = `<div class="panel">${locked('Which stock tokens have no oracle feed, and which feeds have no token')}</div>`; return; }
    $('#gap-a').innerHTML = '<li>Could not load the gaps.</li>';
  }
  $('#gaps').addEventListener('click', (e) => { const b = e.target.closest('[data-sym]'); if (b) lookup(b.dataset.sym, true); });
}

/* ---------- Lead times and open pull requests ---------- */
const STEP = { proposed: 'PR opened', merged: 'Merged', oracle: 'Chainlink feed', listing: 'App listing', trading_contract: 'Trading contract' };
const hrs = (h) => (Math.abs(h) < 48 ? `${h} h` : `${Math.round(h / 2.4) / 10} days`);

async function leadUI() {
  try {
    const l = await get('/v1/leads?view=summary');
    $('#lead-pairs').innerHTML = l.pairs.map((p) => `<tr><td>${esc(STEP[p.from])} → ${esc(STEP[p.to])}</td><td>${p.n}</td>` +
      (p.n ? `<td>${esc(hrs(p.median_hours))}</td><td>${p.n > 1 ? `${esc(hrs(p.min_hours))} to ${esc(hrs(p.max_hours))}` : 'one token'}</td>` : '<td colspan="2">no token has both yet</td>') + '</tr>').join('');
    $('#lead-at').textContent = `Computed ${when(l.computed_at)}. Merged dates come from BitGo's pull requests; listing dates from Robinhood's posts and help page, or a news report where the note says so.`;
  } catch (e) {
    if (needs(e)) { $('#lead').classList.add('is-locked'); $('#lead').innerHTML = `<div class="panel">${locked('Time between signs, and BitGo pull requests still open')}</div>`; return; }
    $('#lead-pairs').innerHTML = '<tr><td colspan="4">Lead times could not load.</td></tr>';
  }
  try {
    const [{ proposals }, st] = await Promise.all([get('/v1/proposals?state=open'), get('/v1/status').catch(() => null)]);
    const read = st?.sources.find((s) => s.name === 'proposals')?.ok_at;
    $('#pr-list').innerHTML = proposals.length
      ? proposals.map((p) => `<li><a href="${esc(p.url)}" rel="noopener" target="_blank">#${p.pr}</a> <span class="pr-t">${esc(p.title)}</span>` +
        `<span class="pr-m">opened ${esc(when(p.created_at))} · ${p.symbols.map((x) => `<button type="button" class="link-btn" data-sym="${esc(x)}">${esc(x)}</button>`).join(' ')}</span></li>`).join('')
      : `<li class="state">None open right now${read ? `. Last read ${esc(when(read))}` : ''}.</li>`;
  } catch { $('#pr-list').innerHTML = '<li class="state err">Pull requests could not load.</li>'; }
  $('#lead').addEventListener('click', (e) => { const b = e.target.closest('[data-sym]'); if (b) lookup(b.dataset.sym, true); });
}

/* ---------- Source status (catalogue column and footer) ---------- */
const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60e3); return m < 1 ? 'just now' : m < 120 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
async function sourceStatus() {
  try {
    const st = await get('/v1/status');
    for (const s of st.sources) {
      const td = document.querySelector(`[data-src="${s.name}"]`);
      if (!td) continue;
      td.className = s.ok ? 'st-live' : 'st-part';
      td.textContent = s.ok ? `read ${ago(s.ok_at)}` : s.ok_at ? `last read ${ago(s.ok_at)}` : 'not read yet';
      if (s.err) td.title = s.err;
    }
    const down = st.sources.filter((s) => !s.ok).length;
    $('#foot-status').textContent = down ? `Source status: ${down} of ${st.sources.length} behind` : `All ${st.sources.length} sources read in the last 30 minutes`;
  } catch { /* the static labels stay */ }
}

/* ---------- Webhook watch ---------- */
function watchUI() {
  const form = $('#watch-form'), out = $('#watch-out'), go = $('#watch-go');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const body = {
      url: String(f.get('url')).trim(),
      symbols: String(f.get('symbols') || '').split(/[\s,]+/).map((x) => x.replace(/^\$/, '')).filter(Boolean),
      kinds: f.getAll('kinds'),
    };
    go.disabled = true; out.className = 'seal-out'; out.textContent = 'Saving the watch…';
    try {
      const r = await fetch('/v1/watch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (r.status === 401) { out.className = 'seal-out'; out.innerHTML = locked('Webhook alerts'); return; }
      if (!r.ok) throw new Error(j.hint || j.error || `HTTP ${r.status}`);
      out.innerHTML = `<p><b>Watching.</b> ${j.symbols.length ? esc(j.symbols.join(', ')) : 'Every token'} · ${j.kinds.length ? esc(j.kinds.map((k) => KIND[k] || k).join(', ')) : 'every kind'}.</p>` +
        `<p>Save this now; it is shown once. The secret checks <code>X-Auspex-Signature</code> and deletes the watch.</p>` +
        `<pre class="watch-key" tabindex="0">id     ${esc(j.id)}\nsecret ${esc(j.secret)}</pre>` +
        `<p class="seal-note">Stop it: <code>curl -X DELETE ${esc(location.origin)}/v1/watch/${esc(j.id)} -H "X-Auspex-Secret: &lt;secret&gt;"</code></p>`;
      form.reset();
    } catch (err) {
      const why = { url_https_only: 'The URL has to start with https://.', url_public_host_only: 'The URL has to point to a public host.', rate_limited: 'Too many watches from this address in the last hour.' }[err.message] || err.message;
      out.className = 'seal-out err'; out.textContent = `Not saved: ${why}`;
    } finally { go.disabled = false; }
  });
}

/* ---------- API sample ---------- */
async function apiSample() {
  $('#api-origin').textContent = location.origin;
  try { $('#api-out').textContent = JSON.stringify(await get('/v1/signs?limit=1'), null, 2); }
  catch { $('#api-out').textContent = 'The API did not answer. Try again in a moment.'; }
}

/* ---------- Live numbers under the hero ---------- */
async function stats() {
  const el = $('#stats');
  const set = (k, v) => el.querySelectorAll(`[data-k="${k}"]`).forEach((d) => { d.textContent = v; });
  get('/v1/stats').then((s) => {
    const tokens = sum(s.registry), feeds = sum(s.feeds);
    set('signs', num(sum(s.signs))); set('watched', num(tokens + feeds)); set('tokens', num(tokens)); set('feeds', num(feeds));
  }).catch(() => ['signs', 'watched'].forEach((k) => set(k, 'n/a')));
  // The CASHCAT case, measured from its own signs: BitGo registry commit to the app listing.
  get('/v1/tokens/CASHCAT').then(({ signs }) => {
    const reg = signs.find((x) => x.kind === 'registry'), lst = signs.find((x) => x.kind === 'listing');
    set('lead', reg && lst ? `${Math.round((Date.parse(lst.at) - Date.parse(reg.at)) / 864e5)} days` : 'n/a');
  }).catch(() => set('lead', 'n/a'));
  get('/v1/status').then((st) => {
    const ok = st.sources.filter((x) => x.ok);
    set('live', `${ok.length} of ${st.sources.length}`);
    const last = ok.map((x) => x.ok_at).sort().at(-1);
    if (last) set('read', `Read every 15 minutes, last ${ago(last)}`);
  }).catch(() => set('live', 'n/a'));
}

/* ---------- Hero search jumps to the token section ---------- */
function heroFind() {
  $('#hero-find').addEventListener('submit', (e) => { e.preventDefault(); lookup($('#hero-in').value, true); });
}

/* ---------- Hero film plays only while it is on screen ---------- */
function film() {
  const v = $('#film-v');
  if (reduced) { v.removeAttribute('autoplay'); v.pause(); return; }
  new IntersectionObserver(([e]) => { if (e.isIntersecting) v.play().catch(() => {}); else v.pause(); }).observe(v);
}

/* Each part runs only on the pages that have it. */
const has = (s) => !!document.querySelector(s);
if (has('#stats')) stats();
if (has('#seal-line')) sealLine();
if (has('#film-v')) film();
if (has('#hero-find')) heroFind();
if (has('#orbit-stage')) orbit();
if (has('#feed')) feed();
if (has('#calls')) calls();
// /?t=SYMBOL opens that token's lookup (links from posts); otherwise the CASHCAT example, which needs no account.
if (has('#lookup-form')) {
  lookupUI();
  const t = new URLSearchParams(location.search).get('t');
  if (t && (/^\$?[A-Za-z0-9.]{1,24}$/.test(t) || /^0x[0-9a-fA-F]{40}$/.test(t))) lookup(t, true); else lookup('CASHCAT', false);
}
if (has('#lead-pairs')) leadUI();
if (has('#gap-a')) gaps();
if (has('#foot-status')) sourceStatus();
if (has('#watch-form')) watchUI();
if (has('#pane-seal')) sealUI();
if (has('#api-out')) apiSample();

// $AUSPEX contract address chip: click copies the full address.
document.getElementById('ca-chip')?.addEventListener('click', async (e) => {
  const b = e.currentTarget, ok = b.querySelector('.ca-ok');
  try { await navigator.clipboard.writeText(b.dataset.ca); }
  catch { const t = Object.assign(document.createElement('textarea'), { value: b.dataset.ca }); document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
  b.classList.add('ok'); ok.textContent = 'Copied';
  clearTimeout(b._t); b._t = setTimeout(() => { b.classList.remove('ok'); ok.textContent = ''; }, 1600);
});
