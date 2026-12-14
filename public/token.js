// /token: the signed-in wallet's tier, the seal reward pool and the First Find Cup standings, read from the API.
const $ = (s) => document.querySelector(s);
const num = (n) => Number(n).toLocaleString('en-US');
const TX = 'https://robinhoodchain.blockscout.com/tx/';
const dtf = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const when = (iso) => `${dtf.format(new Date(iso))} UTC`;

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
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// Contract address: copy on click.
$('#ca-chip')?.addEventListener('click', async (e) => {
  const b = e.currentTarget;
  const ok = b.querySelector('.ca-ok');
  try { await navigator.clipboard.writeText(b.dataset.ca); ok.textContent = 'Copied'; b.classList.add('ok'); }
  catch { ok.textContent = 'Select and copy it'; }
  setTimeout(() => { ok.textContent = ''; b.classList.remove('ok'); }, 2000);
});

// Under the prizes: each won place with its state. While a place is unclaimed, a visitor gets a sign-in button and the
// winning wallet a Claim button. The server asks for a sign-in from the last hour.
const ORD = ['1st', '2nd', '3rd'];
let places = [];
function stateOf(p) {
  if (p.status === 'paid') { const a = el('a', null, 'Paid'); a.href = TX + p.tx_hash; a.rel = 'noopener'; a.target = '_blank'; return a; }
  return el('span', null, {
    unclaimed: `Not claimed yet. Claim by ${when(p.claim_by)}`,
    lapsed: `Not claimed by ${when(p.claim_by)}, not paid`,
    holding: `Claimed. Payable ${when(p.payable_at)}`,
    owed: `Claimed. Payment due since ${when(p.payable_at)}`,
  }[p.status] ?? p.status);
}
function claims() {
  const box = $('#t-claims'), m = window.auspexMe;
  box.textContent = '';
  box.hidden = !places.length;
  for (const p of places) {
    const row = el('div', 't-claim');
    const line = el('p', null, `${ORD[p.place - 1]} · ${p.finder} · `);
    line.append(stateOf(p));
    row.append(line);
    box.append(row);
    if (p.status !== 'unclaimed') continue;
    if (!m) { const b = el('button', 'btn btn-solid btn-sm', 'Your wallet? Sign in to claim'); b.type = 'button'; b.dataset.signIn = ''; row.append(b); continue; }
    if (p.finder === `${m.address.slice(0, 6)}…${m.address.slice(-4)}`) claimButton(row);
  }
}
function claimButton(row) {
  const go = el('button', 'btn btn-solid btn-sm', 'Claim your place'), msg = el('p', 't-claim-msg');
  go.type = 'button';
  msg.setAttribute('role', 'status');
  go.addEventListener('click', async () => {
    go.disabled = true;
    const r = await fetch('/v1/me/cup/claim', { method: 'POST' }).catch(() => null);
    const j = await r?.json().catch(() => ({}));
    if (r?.ok) {
      msg.textContent = `The prize is sent by hand to this wallet after ${when(j.place.payable_at)}, and the transaction is listed here.`;
      row.querySelector('p > span').replaceWith(stateOf(j.place));
      document.querySelector(`#t-cup [data-place="${j.place.place}"]`)?.replaceChildren(stateOf(j.place));
      go.remove();
      return;
    }
    msg.textContent = j?.hint || 'The claim did not go through. Try again.';
    go.disabled = false;
    if (j?.error === 'sign_in_again') { const again = el('button', 'btn btn-solid btn-sm', 'Sign in again'); again.type = 'button'; again.dataset.signIn = ''; go.replaceWith(again); }
  });
  row.append(go, msg);
}

// Your tier: auth.js tells every page who is signed in.
function me(m) {
  claims();
  const dd = $('#t-me');
  dd.textContent = '';
  if (!m) { const a = el('a', null, 'Sign in to see it'); a.href = '/account'; dd.append(a); return; }
  dd.textContent = `${m.tier_label} · ${m.limits.ask_per_day} questions a day`;
}
if ('auspexMe' in window) me(window.auspexMe);
document.addEventListener('auspex:me', (e) => me(e.detail));

// Seal reward pool.
get('/v1/seals/leaders').then(({ rewards: r }) => {
  $('#t-pool').textContent = r.on ? `${num(r.pool_left)} of ${num(r.pool)} AUSPEX is left in the pool.` : 'The reward is paused right now.';
}).catch(() => {});

// First Find Cup.
const STATE = { upcoming: 'Not open yet', open: 'Open', closed: 'Closed' };
get('/v1/cup').then((c) => {
  const left = c.places_left;
  const status = c.state === 'open' ? `Open, ${left} of ${c.prizes.length} places left` : c.state === 'upcoming' ? `Opens ${when(c.opens)}` : 'Closed';
  $('#t-cup-short').textContent = `${num(c.total)} AUSPEX · ${STATE[c.state]}`;
  $('#t-cup-state').textContent = status;
  $('#t-cup-n').textContent = `${c.places.length} of ${c.prizes.length} places won`;
  places = c.places;
  claims();
  for (const p of c.places) {
    const w = document.querySelector(`.t-pw[data-place="${p.place}"]`);
    if (w) { w.textContent = p.finder; w.classList.add('won'); }
  }
  const list = $('#t-cup');
  list.textContent = '';
  if (!c.places.length) {
    list.append(el('li', 'state', c.state === 'closed' ? 'The cup closed with no place won.' : 'No place won yet. The first true first find takes 2,000,000 AUSPEX.'));
    return;
  }
  for (const p of c.places) {
    const li = el('li');
    li.append(el('span', null, `${ORD[p.place - 1]} · ${num(p.prize)}`));
    const who = el(p.record ? 'a' : 'span');
    if (p.record) who.href = `/finder/${p.record}`;
    who.append(el('code', null, p.finder));
    li.append(who);
    const seal = el('a', null, `${p.kind} ${p.ref}`); seal.href = `/v1/seals/${p.commit}`;
    li.append(seal);
    const st = el('span');
    st.dataset.place = p.place;
    st.append(stateOf(p));
    li.append(st);
    list.append(li);
  }
}).catch(() => {
  $('#t-cup-short').textContent = 'Could not load';
  $('#t-cup-state').textContent = 'Could not load. Reload the page.';
  $('#t-cup-n').textContent = '';
  const list = $('#t-cup');
  list.textContent = '';
  const li = el('li', 'state', 'Standings did not load. Read them at ');
  const a = el('a', null, '/v1/cup'); a.href = '/v1/cup';
  li.append(a, '.');
  list.append(li);
});
