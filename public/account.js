// The /account page: sign-in state, watchlist, API keys and the account's seals. auth.js does the wallet flow
// and fires "auspex:me" each time it knows who is signed in.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dtf = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const when = (iso) => (iso ? `${dtf.format(new Date(iso))} UTC` : 'never');
const num = (n) => Number(n).toLocaleString('en-US');
const KIND = { proposed: 'BitGo pull request', registry: 'Custody registry', ofc: 'BitGo OFC list', oracle: 'Oracle feed', listing: 'App listing', contract: 'Contract change', trading_contract: 'Trading contract' };

async function call(path, init = {}) {
  const r = await fetch(path, { cache: 'no-store', ...init, headers: { 'content-type': 'application/json', ...(init.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.hint || j.error || `HTTP ${r.status}`), { status: r.status });
  return j;
}

function paint(me) {
  $('#acct-in').hidden = !!me;
  $('#acct-out').hidden = !me;
  $('#acct-sub').textContent = me ? 'Everything below is tied to your wallet address.' : 'Sign in with your wallet. One signature, no gas, no email, no funds moved.';
  if (!me) return;
  $('#acct-addr').textContent = me.address;
  $('#acct-tier').textContent = me.tier_label;
  $('#acct-since').textContent = `since ${when(me.created_at)}`;
  const L = me.limits, U = me.usage;
  $('#acct-use').innerHTML = [
    ['Private questions, last 24 h', `${num(U.asks_24h)} of ${num(L.ask_per_day)}`],
    ['API requests today (UTC)', `${num(U.api_today)} of ${num(L.api_per_day)}`],
    ['Webhook alerts', `${num(U.watches)} of ${num(L.watches)}`],
    ['Seals', `${num(me.seals.total)} · ${num(me.seals.true || 0)} true · ${num(me.seals.first || 0)} first`],
  ].map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
  $('#wl-in').value = me.watchlist.symbols.join(', ');
  keys(me.keys);
  watchFeed(me.watchlist.symbols);
  mySeals();
}

function keys(list) {
  $('#key-list').innerHTML = list.length
    ? list.map((k) => `<li><code>${esc(k.prefix)}…</code> <span>${esc(k.name || 'unnamed')}</span> <span class="acct-dim">made ${esc(when(k.created_at))} · last used ${esc(when(k.last_used_at))}</span> <button type="button" class="link-btn" data-revoke="${esc(k.id)}">Revoke</button></li>`).join('')
    : '<li class="acct-dim">No keys yet.</li>';
}

async function watchFeed(symbols) {
  const out = $('#wl-feed');
  if (!symbols.length) { out.innerHTML = '<li class="state">Add a few symbols to see their newest signs here.</li>'; return; }
  out.innerHTML = '<li class="state">Loading signs…</li>';
  try {
    const all = (await Promise.all(symbols.slice(0, 12).map((s) => call(`/v1/signs?symbol=${encodeURIComponent(s)}&limit=5`).then((r) => r.signs).catch(() => []))))
      .flat().sort((a, b) => b.at.localeCompare(a.at)).slice(0, 15);
    out.innerHTML = all.length
      ? all.map((s) => `<li><span class="f-at">${esc(when(s.at))}</span><span class="f-kind">${esc(KIND[s.kind] || s.kind)}</span><span class="f-sym">${esc(s.symbol)}</span><span class="f-note">${esc(s.note || s.name || '')}</span><a class="f-proof" href="${esc(s.source_url)}" rel="noopener" target="_blank">source</a></li>`).join('')
      : '<li class="state">No signs yet for these tokens.</li>';
  } catch { out.innerHTML = '<li class="state err">Signs could not load.</li>'; }
}

async function mySeals() {
  const out = $('#my-seals');
  try {
    const { seals } = await call('/v1/me/seals');
    out.innerHTML = seals.length
      ? seals.map((s) => `<li><a href="/v1/seals/${esc(s.commit_hash)}"><code>${esc(s.commit_hash.slice(0, 16))}…</code></a> <span>${esc(s.status)}${s.first ? ' · first' : ''}</span> <span class="acct-dim">sealed ${esc(when(s.sealed_at))}${s.revealed_at ? ` · revealed ${esc(when(s.revealed_at))}` : ''}</span></li>`).join('')
      : '<li class="state">No seals on this account yet.</li>';
  } catch { out.innerHTML = '<li class="state err">Seals could not load.</li>'; }
}

$('#wl-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#wl-msg');
  const symbols = $('#wl-in').value.split(/[\s,]+/).map((x) => x.replace(/^\$/, '').toUpperCase()).filter(Boolean);
  try {
    const r = await call('/v1/me/watchlist', { method: 'PUT', body: JSON.stringify({ symbols, kinds: [] }) });
    $('#wl-in').value = r.symbols.join(', ');
    msg.textContent = `Saved ${r.symbols.length} symbol${r.symbols.length === 1 ? '' : 's'}.`;
    watchFeed(r.symbols);
  } catch (err) { msg.textContent = `Not saved: ${err.message}`; }
});

$('#key-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#key-msg');
  try {
    const k = await call('/v1/me/keys', { method: 'POST', body: JSON.stringify({ name: $('#key-name').value.trim() }) });
    msg.innerHTML = `<p><b>Copy it now.</b> It is shown once.</p><pre class="watch-key" tabindex="0">${esc(k.key)}</pre><p class="acct-dim">curl ${esc(location.origin)}/v1/signs -H "Authorization: Bearer ${esc(k.key.slice(0, 9))}…"</p>`;
    $('#key-name').value = '';
    keys((await call('/v1/me')).keys);
  } catch (err) { msg.textContent = `No key made: ${err.message}`; }
});

$('#key-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-revoke]');
  if (!b) return;
  b.disabled = true;
  try { await call(`/v1/me/keys/${b.dataset.revoke}`, { method: 'DELETE' }); keys((await call('/v1/me')).keys); $('#key-msg').textContent = 'Key revoked. Requests with it now fail.'; }
  catch (err) { b.disabled = false; $('#key-msg').textContent = `Not revoked: ${err.message}`; }
});

$('#acct-signout').addEventListener('click', () => window.auspexAuth?.signOut());

document.addEventListener('auspex:me', (e) => paint(e.detail));
if (window.auspexMe !== undefined) paint(window.auspexMe);
