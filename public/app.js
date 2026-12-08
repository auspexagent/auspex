const $ = (s, el = document) => el.querySelector(s);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const KIND = { proposed: 'BitGo pull request', registry: 'Custody registry', ofc: 'BitGo OFC list', oracle: 'Oracle feed', listing: 'App listing', contract: 'Contract change', trading_contract: 'Trading contract' };
// "All" leaves out the OFC list: BitGo adds an OFC entry in the same commit as the registry entry, so it would
// repeat every registry sign. It stays in the API and in each token's history.
const FEED_ALL = 'proposed,registry,oracle,listing,contract,trading_contract';

const dtf = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const df = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const dm = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const when = (iso) => (iso ? dtf.format(new Date(iso)) + ' UTC' : 'unknown');
const day = (iso) => (iso ? df.format(new Date(iso)) : 'unknown');
const short = (iso) => (iso ? dm.format(new Date(iso)) : '?');
const num = (n) => Number(n).toLocaleString('en-US');
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function get(path) {
  const r = await fetch(path, { headers: { accept: 'application/json' } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(body.error || `HTTP ${r.status}`); e.status = r.status; throw e; }
  return body;
}

const statsP = get('/v1/stats');
const skyP = get('/v1/sky');
const headP = get('/v1/head').catch(() => null);

/* ---------- Boot: prints the real first load ---------- */
async function boot() {
  const el = $('#boot');
  if (reduced || sessionStorage.getItem('auspex-boot')) return;
  sessionStorage.setItem('auspex-boot', '1');
  el.hidden = false;
  const list = $('#boot-lines');
  let done = false;
  const close = () => { if (done) return; done = true; el.classList.add('out'); setTimeout(() => (el.hidden = true), 480); };
  $('#boot-skip').addEventListener('click', close);
  el.addEventListener('click', (e) => { if (e.target === el) close(); });
  const line = (text, ok) => {
    if (done) return;
    const li = document.createElement('li');
    if (ok === false) li.className = 'bad';
    li.innerHTML = `${esc(text)}${ok === undefined ? '' : `<b>${ok ? 'ok' : 'unavailable'}</b>`}`;
    list.append(li);
  };
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  line('auspex boot --chain 4663 --net mainnet', true); await pause(240);
  try {
    const s = await statsP;
    line(`custody registry: bitgo · ${sum(s.registry)} tokens`, true); await pause(240);
    line(`oracle: chainlink · ${sum(s.feeds)} feeds`, true); await pause(240);
  } catch { line('signal api', false); }
  const h = await headP;
  if (h?.block) { line(`head: block ${num(h.block)}`, true); $('#boot-hand').textContent = `handshake · robinhood chain 4663 · block ${num(h.block)}`; }
  else line('head: robinhood chain rpc', false);
  await pause(240);
  line('signs stay public. links stay attached.');
  await pause(700);
  close();
}

/* ---------- Interaction: ping, decode, reveal, magnets, tilt ---------- */
const fine = matchMedia('(hover: hover) and (pointer: fine)').matches;
const HOT = 'a, button, input, label, .card';

function interact() {
  const bus = (window.auspex = window.auspex || {});
  const hudXY = $('#hud-xy'), hudWarp = $('#hud-warp');
  const m = { x: innerWidth / 2, y: innerHeight / 2 };
  const fmt = (v) => v.toFixed(3);

  addEventListener('pointermove', (e) => {
    m.x = e.clientX; m.y = e.clientY;
    const nx = e.clientX / innerWidth, ny = e.clientY / innerHeight;
    hudXY.textContent = `x ${fmt(nx)}, y ${fmt(ny)}`;
  }, { passive: true });

  const loop = () => {
    hudWarp.textContent = `Warp ${(bus.warp || 0).toFixed(2)}`;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);

  // Click to ping on empty space.
  const layer = $('#pings');
  bus.ping = (x, y) => {
    for (const c of ['', ' b']) {
      const d = document.createElement('div');
      d.className = 'ping' + c; d.style.left = `${x}px`; d.style.top = `${y}px`;
      layer.append(d); setTimeout(() => d.remove(), 1500);
    }
    const l = document.createElement('div');
    l.className = 'ping-l'; l.style.left = `${x + 14}px`; l.style.top = `${y + 10}px`;
    l.textContent = `PING ${fmt(x / innerWidth)} · ${fmt(y / innerHeight)}`;
    layer.append(l); setTimeout(() => l.remove(), 1300);
    bus.onPing?.();
  };
  document.addEventListener('click', (e) => {
    if (reduced || e.target.closest(HOT) || e.target.closest('pre, code, table, .feed, .lookup-out, .chips')) return;
    bus.ping(e.clientX, e.clientY);
  });

  // Headings: split into words that rise in.
  document.querySelectorAll('[data-split]').forEach((h) => {
    let i = 0;
    const wrap = (node) => {
      [...node.childNodes].forEach((n) => {
        if (n.nodeType === 3) {
          const frag = document.createDocumentFragment();
          n.textContent.split(/(\s+)/).forEach((part) => {
            if (!part) return;
            if (/^\s+$/.test(part)) { frag.append(part); return; }
            const w = document.createElement('span'); w.className = 'w';
            const inner = document.createElement('span'); inner.textContent = part; inner.style.setProperty('--i', i++);
            w.append(inner); frag.append(w);
          });
          n.replaceWith(frag);
        } else if (n.nodeType === 1 && !n.classList.contains('w')) wrap(n);
      });
    };
    wrap(h);
  });

  // Kickers decode from random glyphs when they enter.
  const GL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/·<>#';
  const scramble = (el) => {
    const target = el.dataset.text || (el.dataset.text = el.textContent);
    if (reduced) { el.textContent = target; return; }
    let f = 0;
    const total = 22;
    const step = () => {
      f++;
      el.textContent = [...target].map((c, k) => (c === ' ' || k < (f / total) * target.length ? c : GL[(Math.random() * GL.length) | 0])).join('');
      if (f < total) requestAnimationFrame(step); else el.textContent = target;
    };
    step();
  };

  document.querySelectorAll('.lede, .hero-act, .hint, .orbit-copy .legend, .feed, .lookup, .gaps-split, .cat, .agent-body, .api-live, .intro').forEach((el) => el.classList.add('reveal'));
  const io = new IntersectionObserver((entries) => entries.forEach((e) => {
    if (!e.isIntersecting) return;
    e.target.classList.add('in');
    if (e.target.matches('[data-scramble]')) scramble(e.target);
    io.unobserve(e.target);
  }), { threshold: 0.15 });
  document.querySelectorAll('[data-split], [data-scramble], .reveal').forEach((el) => io.observe(el));

  if (!fine || reduced) return;

  // Magnetic buttons
  document.querySelectorAll('.btn, .top-x').forEach((b) => {
    b.addEventListener('pointermove', (e) => {
      const r = b.getBoundingClientRect();
      b.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.22}px, ${(e.clientY - r.top - r.height / 2) * 0.3}px)`;
    });
    b.addEventListener('pointerleave', () => { b.style.transform = ''; });
  });

  // Orbit tilts toward the cursor
  const sec = $('#orbit'), orb = $('#orbit-stage');
  sec.addEventListener('pointermove', (e) => {
    const r = orb.getBoundingClientRect();
    const dx = (e.clientX - (r.left + r.width / 2)) / r.width;
    const dy = (e.clientY - (r.top + r.height / 2)) / r.height;
    orb.style.transform = `rotateX(${(-dy * 16).toFixed(2)}deg) rotateY(${(dx * 16).toFixed(2)}deg)`;
  });
  sec.addEventListener('pointerleave', () => { orb.style.transform = ''; });
}

/* ---------- Films: hero video follows cursor + scroll; Path reuses it as a backdrop ---------- */
function films() {
  const film = $('#film'), inner = $('#film-in'), v = $('#film-v'), copy = $('#hero-copy'), hero = $('#top');
  const orbV = $('#orb-v');
  if (reduced) { v.removeAttribute('autoplay'); v.pause(); }
  const m = { x: 0, y: 0, tx: 0, ty: 0 };
  if (fine && !reduced) {
    hero.addEventListener('pointermove', (e) => {
      const r = hero.getBoundingClientRect();
      m.tx = (e.clientX - r.left) / r.width - 0.5;
      m.ty = (e.clientY - r.top) / r.height - 0.5;
      film.style.setProperty('--mx', `${((e.clientX - r.left) / r.width) * 100}%`);
      film.style.setProperty('--my', `${((e.clientY - r.top) / r.height) * 100}%`);
      film.classList.add('lit');
    });
    hero.addEventListener('pointerleave', () => { m.tx = 0; m.ty = 0; film.classList.remove('lit'); });
  }
  // the Path backdrop only plays while it is on screen
  new IntersectionObserver(([e]) => {
    if (reduced) return;
    if (e.isIntersecting) orbV.play().catch(() => {}); else orbV.pause();
  }).observe(orbV);
  new IntersectionObserver(([e]) => {
    if (reduced) return;
    if (e.isIntersecting) v.play().catch(() => {}); else v.pause();
  }).observe(hero);

  const loop = () => {
    requestAnimationFrame(loop);
    if (reduced) return;
    m.x += (m.tx - m.x) * 0.06; m.y += (m.ty - m.y) * 0.06;
    const r = hero.getBoundingClientRect();
    const p = Math.min(Math.max(-r.top / Math.max(r.height, 1), 0), 1);
    if (r.bottom > 0) {
      inner.style.transform = `translate3d(${(-m.x * 28).toFixed(1)}px, ${(-m.y * 18 + p * 90).toFixed(1)}px, 0) scale(${(1.02 + p * 0.22).toFixed(3)})`;
      inner.style.opacity = (1 - p * 0.85).toFixed(3);
      copy.style.transform = `translate3d(0, ${(-p * 80).toFixed(1)}px, 0)`;
      copy.style.opacity = (1 - p * 1.3).toFixed(3);
    }
    const warp = window.auspex?.warp || 0;
    const rate = Math.min(1 + warp * 0.5, 3);
    if (!v.paused) v.playbackRate = rate;
    if (!orbV.paused) {
      orbV.playbackRate = rate;
      const pp = window.auspex?.pathP || 0;
      orbV.style.transform = `rotate(${(-8 + pp * 16).toFixed(2)}deg) scale(${(0.92 + pp * 0.16).toFixed(3)})`;
    }
  };
  requestAnimationFrame(loop);
}

/* ---------- Path: Cash Cat's signs, driven by scroll ---------- */
function pathSection() {
  const sec = $('#path'), fill = $('#track-fill'), dot = $('#track-dot'), days = $('#track-days');
  const stops = [...document.querySelectorAll('#stops li')];
  // Dates: registry + listing from the API; market maker list as reported by The Block (5 Aug, 06:31 ET).
  const t = { reg: null, mm: Date.parse('2026-08-05T10:31:00Z'), list: null };
  get('/v1/tokens/CASHCAT').then(({ signs }) => {
    const reg = signs.find((s) => s.kind === 'registry');
    const lst = signs.find((s) => s.kind === 'listing');
    if (reg) { t.reg = Date.parse(reg.at); $('[data-from="registry"]').textContent = when(reg.at); $('#stop-reg').href = reg.source_url; $('#stop-reg').textContent = `commit ${reg.ref}`; }
    if (lst) { t.list = Date.parse(lst.at); $('[data-from="listing"]').textContent = when(lst.at); }
    update();
  }).catch(() => { $('[data-from="registry"]').textContent = 'could not load'; });

  const pin = $('.path-pin'), dateEl = $('#track-date');
  const short = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' });
  let ticking = false;
  function update() {
    ticking = false;
    const r = sec.getBoundingClientRect();
    const pinned = getComputedStyle(pin).position === 'sticky';
    // Pinned (desktop): progress over the extra scroll. Stacked (phone): progress while the section passes.
    const raw = pinned ? -r.top / Math.max(r.height - innerHeight, 1) : (innerHeight * 0.8 - r.top) / Math.max(r.height, 1);
    const p = reduced ? 1 : Math.min(Math.max(raw * 1.06, 0), 1);
    (window.auspex = window.auspex || {}).pathP = p;
    fill.style.width = `${p * 100}%`;
    dot.style.left = `${p * 100}%`;
    dateEl.style.left = `${p * 100}%`;
    dateEl.style.transform = `translateX(-${p * 100}%)`;
    let now = -1;
    stops.forEach((li, i) => { const on = p >= Number(li.dataset.at) - 0.04; li.classList.toggle('on', on); if (on) now = i; });
    stops.forEach((li, i) => li.classList.toggle('now', i === now));
    if (t.reg && t.list) {
      const at = p <= 0.5 ? t.reg + (t.mm - t.reg) * (p / 0.5) : t.mm + (t.list - t.mm) * ((p - 0.5) / 0.5);
      days.textContent = ((at - t.reg) / 86400000).toFixed(1);
      dateEl.textContent = short.format(at) + ' UTC';
    }
  }
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  addEventListener('resize', update);
  update();
}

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

  const holders = { registry: 'https://github.com/BitGo/BitGoJS/commit/…', wallet: '0x… transaction hash on Robinhood Chain', oracle: '0x… Chainlink feed proxy address', other: 'https://…' };
  panes.seal.addEventListener('change', (e) => { if (e.target.name === 'kind') $('#seal-url').placeholder = holders[e.target.value]; });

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
    out.innerHTML = signed ? 'Loading your finder key…' : 'Hashing in your browser…';
    try {
      const fresh = signed && !finderKeys().length;
      const k = signed ? await finderKey(true) : null;
      const body = JSON.stringify({ v: k ? 2 : 1, kind: f.get('kind'), url: String(f.get('url')).trim(), note: String(f.get('note') || '').trim(), ...(k ? { finder: k.fp } : {}) });
      const salt = hex(crypto.getRandomValues(new Uint8Array(32)));
      const commit = await sha(`${body}:${salt}`);
      const r = await fetch('/v1/seal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ commit }) });
      const j = await r.json().catch(() => ({}));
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
      rout.innerHTML = `Verdict <span class="st st-${esc(sl.status)}">${esc(SL[sl.status] || sl.status)}</span>${sl.first ? '<span class="st st-first">first</span>' : ''}${sl.verdict_id ? '<span class="st st-q">ML-DSA signed</span>' : ''}<br>${esc(sl.detail || '')}<br>Sealed ${esc(when(sl.sealed_at))}, revealed ${esc(when(sl.revealed_at))}.${j.error === 'already_revealed' ? '<br>This seal was already open.' : ''}`;
      ledger();
    } catch (err) {
      rout.innerHTML = `<span class="err">Not revealed: ${esc(err.message)}</span>`;
    }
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
    const r = await fetch('https://robinhood.drpc.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionByHash', params: [a.tx_hash] }) }).then((x) => x.json()).catch(() => null);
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
    out.push(v.anchor ? [`Verdict is in anchor ${v.anchor.id}`, (await fold(v.hash, v.anchor.proof)) === v.anchor.root] : ['Verdict waits for the next hourly anchor', null]);
  }
  out.push(j.anchor ? [`Seal hash is in anchor ${j.anchor.id}`, (await fold(j.seal.commit_hash, j.anchor.proof)) === j.anchor.root] : ['Seal waits for the next hourly anchor', null]);
  if (j.finder) {
    const f = await get(j.finder.key);
    out.push([`Finder ${qid(j.finder.fp)} named inside the sealed body`, JSON.parse(j.seal.body).finder === j.finder.fp && (await shaB(u8(f.finder.pk))) === j.finder.fp]);
    out.push(['Finder ML-DSA-65 signature on the reveal', ml_dsa65.verify(u8(j.finder.reveal_sig), utf8(j.finder.reveal_message), u8(f.finder.pk))]);
  }
  return out;
}

async function ledger() {
  const el = $('#ledger');
  anchors();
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
      const vb = sl.verdict_id || sl.anchor_id ? ` <button type="button" class="link-btn" data-verify="seal" data-id="${esc(sl.commit_hash)}">verify</button>` : '';
      return `<li><span>${esc(when(sl.sealed_at))}</span><code title="${esc(sl.commit_hash)}">${esc(sl.commit_hash.slice(0, 12))}…</code><span><span class="st st-${esc(sl.status)}">${esc(SL[sl.status] || sl.status)}</span>${sl.first ? '<span class="st st-first">first</span>' : ''}${fin}</span><span class="what">${what} ${anchorChip(sl.anchor_status, sl.anchor_tx)}${vb}</span></li>`;
    }).join('');
  } catch {
    el.innerHTML = '<li class="state">The ledger did not load. Try again in a moment.</li>';
  }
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

/* ---------- Strip + HUD ---------- */
/* Newest confirmed anchor, under the hero film: real block and key fingerprint, links to /quantum. */
async function sealLine() {
  const el = $('#seal-line');
  if (!el) return;
  try {
    const r = await fetch('/v1/anchors');
    const d = await r.json();
    const list = (Array.isArray(d) ? d : d.anchors ?? []).filter((x) => x.status === 'confirmed');
    if (!list.length) return;
    const a = list.reduce((m, x) => (x.id > m.id ? x : m));
    el.textContent = `anchor ${a.id} · block ${Number(a.block).toLocaleString('en-US')} · ML-DSA-65 + SLH-DSA · key ${a.key_fp.slice(0, 8)}…`;
    el.hidden = false;
  } catch {}
}
async function strip() {
  try {
    const s = await statsP;
    $('#strip [data-s="tokens"]').textContent = sum(s.registry);
    $('#strip [data-s="feeds"]').textContent = sum(s.feeds);
  } catch {
    $('#strip [data-s="tokens"]').textContent = 'n/a';
    $('#strip [data-s="feeds"]').textContent = 'n/a';
  }
}

function hud() {
  const secs = [...document.querySelectorAll('main section[data-sec]')];
  const total = String(secs.length).padStart(2, '0');
  const navLinks = [...document.querySelectorAll('.nav a')];
  const secEl = $('#hud-sec'), scrollEl = $('#hud-scroll'), blockEl = $('#hud-block');
  // The HUD is fixed to the bottom edge; step aside when the footer comes in so its links stay readable.
  const hudEl = $('.hud'), footEl = $('.foot');
  if (hudEl && footEl) new IntersectionObserver(([e]) => hudEl.classList.toggle('off', e.isIntersecting)).observe(footEl);
  let ticking = false;
  const update = () => {
    ticking = false;
    const max = document.documentElement.scrollHeight - innerHeight;
    scrollEl.textContent = `Scroll ${max > 0 ? Math.round((scrollY / max) * 100) : 0}%`;
    let cur = 0;
    secs.forEach((s, i) => { if (s.getBoundingClientRect().top < innerHeight * 0.45) cur = i; });
    secEl.textContent = `${String(cur + 1).padStart(2, '0')}/${total}, ${secs[cur].dataset.sec.charAt(0).toUpperCase()}${secs[cur].dataset.sec.slice(1)}`;
    navLinks.forEach((a) => a.setAttribute('aria-current', String(a.getAttribute('href') === `#${secs[cur].id}`)));
  };
  addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
  update();

  const setBlock = (h) => { blockEl.textContent = h?.block ? `Block ${num(h.block)}` : 'Block n/a'; };
  headP.then(setBlock);
  setInterval(() => { if (!document.hidden) get('/v1/head').then(setBlock).catch(() => setBlock(null)); }, 12000);
}

/* ---------- Orbit ---------- */
async function orbit() {
  const stage = $('#orbit-stage');
  let points;
  try { ({ points } = await skyP); }
  catch { stage.insertAdjacentHTML('beforeend', '<p class="state orbit-core">The orbit could not load.</p>'); return; }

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
    const { signs } = await get(`/v1/signs?${q}`);
    for (const s of signs) {
      const li = document.createElement('li');
      const tok = s.token_kind === 'token' || s.kind === 'listing';
      li.innerHTML = `<span class="f-at">${esc(when(s.at))}</span><span class="f-kind">${esc(KIND[s.kind] || s.kind)}</span>` +
        `<button type="button" class="f-sym link-btn${tok ? ' tok' : ''}" data-sym="${esc(s.symbol)}">${esc(s.symbol)}</button>` +
        `<span class="f-note">${signNote(s)}</span>${proof(s)}`;
      list.append(li);
    }
    if (signs.length) feedState.before = signs.at(-1).at;
    more.hidden = signs.length < 25;
    if (!list.children.length) state.textContent = feedState.kind === 'oracle'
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
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    feedState.kind = b.dataset.kind;
    loadFeed(true);
  }));
  $('#feed-more').addEventListener('click', () => loadFeed(false));
  $('#feed').addEventListener('click', (e) => { const b = e.target.closest('[data-sym]'); if (b) lookup(b.dataset.sym, true); });
  loadFeed(true);
}

/* ---------- Lookup ---------- */
// Under two days the gap reads in hours; a pull request is often merged the same morning.
const span = (a, b) => {
  const h = (Date.parse(b) - Date.parse(a)) / 3600e3;
  if (Math.abs(h) < 48) return `${Math.round(h * 10) / 10} h`;
  return `${Math.round(h / 24)} days`;
};

async function lookup(sym, scroll) {
  const out = $('#lookup-out');
  const input = $('#lookup-in');
  sym = String(sym || '').trim().toUpperCase().replace(/^\$/, '');
  if (!sym) return;
  input.value = sym;
  if (scroll) $('#lookup').scrollIntoView({ behavior: reduced ? 'auto' : 'smooth' });
  out.innerHTML = `<p class="state">Reading ${esc(sym)}…</p>`;
  try {
    const { token, feed, signs, lead } = await get(`/v1/tokens/${encodeURIComponent(sym)}`);
    const steps = signs.map((s) => ({ k: KIND[s.kind] || s.kind, at: s.at, note: s.kind === 'registry' || s.kind === 'ofc' ? `Commit ${s.ref}: ${s.note}` : s.kind === 'proposed' ? `Pull request ${s.ref} opened: ${s.note}` : s.note, url: s.source_url }));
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
    const kindLabel = token ? { stock: 'Stock token', token: 'Token', stable: 'Stablecoin' }[token.kind] : 'Chainlink feed only';
    out.innerHTML = `<p class="tk-name">${esc(sym)}</p>` +
      `<p class="tk-sub">${esc(token?.name || feed?.name || '')} · ${esc(kindLabel)}${token ? ` · <code>${esc(token.address)}</code>` : ''}</p>` +
      `<ol class="path">${items}</ol>`;
  } catch (e) {
    out.innerHTML = e.status === 404
      ? `<p class="state">No public record for ${esc(sym)} yet. It is not in BitGo's Robinhood Chain registry or Chainlink's feed list.</p>`
      : `<p class="state err">Could not read ${esc(sym)} right now. Try again in a moment.</p>`;
  }
}

function lookupUI() {
  $('#lookup-form').addEventListener('submit', (e) => { e.preventDefault(); lookup($('#lookup-in').value); });
  document.querySelectorAll('[data-try]').forEach((b) => b.addEventListener('click', () => lookup(b.dataset.try, !b.closest('#lookup'))));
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
  } catch {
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
    $('#lead-at').textContent = `Computed ${when(l.computed_at)}. Merged dates come from BitGo's pull requests; listing dates from public reports.`;
  } catch { $('#lead-pairs').innerHTML = '<tr><td colspan="4">Lead times could not load.</td></tr>'; }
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

boot();
interact();
films();
pathSection();
strip();
sealLine();
hud();
orbit();
feed();
lookupUI();
leadUI();
gaps();
sourceStatus();
watchUI();
sealUI();
apiSample();
