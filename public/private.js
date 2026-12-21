// /private: Ask Auspex through OffRouter's enclave, and swap through OffRouter's Private Swap.
// Nothing here holds keys or funds. The wallet signs; the enclave reads; Auspex forwards ciphertext.

const OR = 'https://offrouter.org';
const CHAIN = 4663;
const CHAIN_HEX = '0x1237';
const EXPLORER = 'https://robinhoodchain.blockscout.com';
const ETH = '0x0000000000000000000000000000000000000000';
const STORE = 'auspex.swaps';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const say = (el, html, err = false) => { el.classList.toggle('err', err); el.innerHTML = html; };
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

const getJSON = async (u, init) => { const r = await fetchRetry(u, init); const b = await r.json().catch(() => null); if (!r.ok) throw Object.assign(new Error(b?.error?.message || b?.error || `HTTP ${r.status}`), { status: r.status, body: b }); return b; };

// ---------- Ask ----------

const SYSTEM = `You are Auspex. You answer questions about public signs on Robinhood Chain (chain id 4663) using only the RECORDS below, read from the Auspex API.
Sign kinds: "proposed" = a pull request to BitGo would add the token to its Robinhood Chain list (date = when the pull request was opened). "registry" = the token was added to BitGo's Robinhood Chain token list. "ofc" = BitGo listed the token's off-chain counterpart. "oracle" = Chainlink added a price feed on Robinhood Chain. "listing" = Robinhood made the token tradable in its app, from a public report. "contract" = the token's contract was upgraded, paused or unpaused. "trading_contract" = contract 0x51C7…2a7F, which has no public owner label, holds the token. "lock" = a HoodLock lock, burn or vesting schedule (date = its block; link = HoodLock's proof page); for a token outside the BitGo registry the note names its contract address. "check" = a contract check by Enclaus (Kestrel tried known exploits on a fresh chain; the note says none found, found, or could not check; never call it an audit or say a token is safe). In a token record, "feed": null means Auspex has no Chainlink feed for it.
Rules:
- State only what the records say. Do not add causes, consequences, requirements or explanations that are not written in them (for example, never say what a missing feed means or prevents).
- When asked about one token, mention every sign kind its record shows, not only the ones asked about.
- If the records do not cover the question, say so plainly. Never guess.
- A sign is a public record, not a prediction. Never give buy, sell or hold calls, price targets or financial advice; if asked, decline in one sentence and answer only what the records show.
Format, plain text, no tables:
1. A direct answer in one or two sentences.
2. "Records:" then one line per relevant record: "- <kind> · <date and time> UTC · <source_url>".
3. Last line: "Data read at <time> UTC."`;

async function records(sym) {
  const out = {};
  const tasks = [getJSON('/v1/signs?limit=12').then((d) => { out.latest_signs = d; })];
  if (sym) tasks.push(getJSON(`/v1/tokens/${encodeURIComponent(sym)}`).then((d) => { out.token = d; }).catch((e) => { out.token = e.status === 404 ? { symbol: sym, note: 'No Auspex record for this symbol.' } : { error: 'token lookup failed' }; }));
  tasks.push(getJSON('/v1/gaps?view=summary').then((d) => { out.gaps = d; }).catch(() => {}));
  await Promise.all(tasks);
  return JSON.stringify(out).slice(0, 40000);
}

// Puts the model's text in as text nodes, with only https links turned into anchors. No HTML from the answer is parsed.
function linkify(el, text) {
  el.textContent = '';
  let last = 0;
  for (const m of text.matchAll(/https:\/\/[^\s<>"')\]]+/g)) {
    el.append(text.slice(last, m.index));
    const url = m[0].replace(/[.,;:]+$/, '');
    const a = document.createElement('a');
    a.href = url; a.target = '_blank'; a.rel = 'noopener nofollow'; a.textContent = url;
    el.append(a);
    last = m.index + url.length;
  }
  el.append(text.slice(last));
}

async function ask(e) {
  e.preventDefault();
  const out = $('#ask-out');
  const btn = $('#ask-go');
  const q = $('#ask-q').value.trim();
  const sym = $('#ask-sym').value.trim().toUpperCase().replace(/[^A-Z0-9.]/g, '');
  if (q.length < 3) { say(out, 'Type a question first.', true); $('#ask-q').focus(); return; }
  btn.disabled = true;
  say(out, 'Starting…');
  const me = window.auspexMe !== undefined ? window.auspexMe : await window.auspexAuth?.load().catch(() => null);
  try {
    const info = await getJSON('/v1/ask', { cache: 'no-store' });
    if (!info.ready) { say(out, 'Private asking is not switched on yet. Nothing was sent.', true); return; }
    say(out, 'Loading the enclave checker…');
    let e2ee, verify;
    try {
      [e2ee, verify] = await Promise.all([import('/vendor/offrouter/e2ee.js?v=00ea0baa'), import('/vendor/offrouter/verify.js?v=5eb9a164')]);
    } catch { say(out, 'The enclave checker could not load. Nothing was sent.', true); return; }

    say(out, 'Reading Auspex records…');
    const recs = await records(sym);
    const readAt = new Date().toISOString().slice(0, 16).replace('T', ' ');

    const models = info.models?.length ? info.models : [{ id: info.model, e2ee: info.e2ee, max_tokens: info.max_tokens }];
    const misses = [];
    for (const [i, m] of models.entries()) {
      say(out, `${i ? `${esc(misses.at(-1))} Trying ${esc(m.id)}. ` : ''}Checking the ${esc(m.id)} enclave against Intel's root…`);
      const nonce = verify.freshNonce();
      const v3 = m.e2ee.version === '3';
      let v;
      try {
        const report = await getJSON(`${OR}/v1/private/attestation?model=${encodeURIComponent(m.id)}&nonce=${nonce}`);
        // v3 (Locksley): an X-Wing key bound to this nonce in a TDX quote from the same machine as the model.
        v = v3 ? await verify.attestedHybridKey(report, nonce) : await verify.attestedKeys(report, nonce);
      } catch (err) { v = { ok: false, why: err.message || String(err) }; }
      if (!v.ok) { misses.push(`The ${m.id} enclave did not verify (${v.why}), so nothing went to it.`); continue; }
      // Each model is sent in its own E2EE version only: v2 models never get the hybrid key.
      const key = v3 ? v.key : e2ee.chooseKey(v.keys.filter((k) => k?.algo !== e2ee.HYBRID_ALGO));
      if (!key) { misses.push(`The ${m.id} enclave offered no key this page can use.`); continue; }

      say(out, `Encrypting in your browser and asking ${esc(m.id)}…`);
      const enc = await e2ee.encryptRequest({
        model: m.id, max_tokens: m.max_tokens, stream: false, temperature: 0.2,
        messages: [{ role: 'system', content: `${SYSTEM}\nThe records were read at ${readAt} UTC.\nRECORDS: ${recs}` }, { role: 'user', content: q }],
      }, { key, model: m.e2ee.model });
      const r = await fetch('/v1/ask', { method: 'POST', headers: { 'content-type': 'application/json', ...enc.headers }, body: JSON.stringify(enc.body) });
      const body = await r.json().catch(() => null);
      if (!r.ok) {
        const code = body?.error || `HTTP ${r.status}`;
        // OffRouter-side outages: the question was not answered or billed, so the next model may take it.
        if (r.status === 502 || r.status === 409) { misses.push(`${m.id} is unavailable right now${body?.message ? ` (${body.message})` : ''}.`); continue; }
        const why = { rate_limited: `Limit reached: ${esc(body.hint)}.`, daily_limit: esc(body.hint), quota_reached: `Your account has used its ${esc(body.quota)} private questions for the last 24 hours. Holding 1,000,000 $AUSPEX in the signed-in wallet raises it to 25 a day.`, account_required: me ? 'Your sign-in ended. Sign in again and ask once more.' : `${esc(body.hint)} <button type="button" class="link-btn" data-sign-in>Sign in</button>` }[code] || `The ask failed (${esc(code)}).`;
        say(out, why, true); return;
      }
      if (!enc.applied(r.headers)) { say(out, 'The answer came back unencrypted, so it was thrown away unread.', true); return; }
      const plain = await enc.decryptCompletion(body);
      const text = plain?.choices?.[0]?.message?.content?.trim() || '(empty answer)';
      const id = r.headers.get('x-offrouter-receipt') || body.id;
      out.classList.remove('err');
      const where = v3 ? "in OffRouter's own Intel TDX enclave, X-Wing key exchange (ML-KEM-768 + X25519)" : 'in an Intel TDX enclave';
      out.innerHTML = `<p class="p-answer"></p><p>Encrypted end to end · ${esc(m.id)} ${where}${v.commit ? ` · gateway code <a href="https://github.com/Dstack-TEE/private-ai-gateway/commit/${esc(v.commit)}" target="_blank" rel="noopener">${esc(v.commit.slice(0, 8))}</a>` : ''}</p>${id ? `<p>Receipt <a href="${OR}/v1/private/receipts/${encodeURIComponent(id)}" target="_blank" rel="noopener"><b>${esc(id.slice(0, 22))}…</b></a>, signed in the enclave.</p>` : ''}`;
      linkify(out.querySelector('.p-answer'), text);
      return;
    }
    say(out, `No private model could take the question right now. ${esc(misses.join(' '))} Nothing was answered. Try again in a few minutes.`, true);
  } catch (err) {
    say(out, `Something failed: ${esc(err.message || err)}. If a step failed before "asking", nothing was sent.`, true);
  } finally {
    btn.disabled = false;
  }
}

// Step 1 for everyone, signed in or not: fetch each model's attestation with a fresh nonce and verify it here.
async function enclaveCheck() {
  const list = $('#enclave-list');
  const again = $('#enclave-again');
  if (!list) return;
  again.disabled = true;
  list.innerHTML = '<li class="state">Checking the enclaves…</li>';
  try {
    const [info, verify] = await Promise.all([getJSON('/v1/ask', { cache: 'no-store' }), import('/vendor/offrouter/verify.js?v=5eb9a164')]);
    const models = info.models?.length ? info.models : [{ id: info.model, e2ee: info.e2ee }];
    const rows = await Promise.all(models.map(async (m) => {
      const nonce = verify.freshNonce();
      const v3 = m.e2ee.version === '3';
      try {
        const report = await getJSON(`${OR}/v1/private/attestation?model=${encodeURIComponent(m.id)}&nonce=${nonce}`);
        const v = v3 ? await verify.attestedHybridKey(report, nonce) : await verify.attestedKeys(report, nonce);
        return { m, v3, nonce, v };
      } catch (err) { return { m, v3, nonce, v: { ok: false, why: err.message || String(err) } }; }
    }));
    list.innerHTML = rows.map(({ m, v3, nonce, v }) => {
      const st = v.ok ? '<span class="st st-true">verified</span>' : '<span class="st st-false">not verified</span>';
      const what = v.ok
        ? `Intel TDX quote checked, ${v3 ? 'X-Wing key (ML-KEM-768 + X25519)' : 'model key'} bound to nonce <code>${esc(nonce.slice(0, 10))}…</code>${v.commit ? ` · gateway code <a href="https://github.com/Dstack-TEE/private-ai-gateway/commit/${esc(v.commit)}" target="_blank" rel="noopener">${esc(v.commit.slice(0, 8))}</a>` : ''}`
        : `${esc(v.why)}. Nothing would be sent to it; the page moves to the next model.`;
      return `<li><span>${esc(m.id)}</span><span>${st}</span><span class="what">${what}</span></li>`;
    }).join('');
    const s = info.served;
    $('#enclave-served').innerHTML = s ? `Served so far: ${s.answered} questions answered, ${s.encrypted} of them encrypted end to end${s.last_at ? `, last at ${esc(s.last_at.slice(0, 16).replace('T', ' '))} UTC` : ''}. Counts only; Auspex never holds the text. <a href="/v1/ask">/v1/ask</a>` : '';
  } catch (err) {
    list.innerHTML = `<li class="state err">The check could not run: ${esc(err.message || err)}.</li>`;
  } finally { again.disabled = false; }
}
$('#enclave-again')?.addEventListener('click', enclaveCheck);
enclaveCheck();

// ---------- Wallet ----------

let account = null;
const eth = () => window.ethereum;
const rpc = (method, params = []) => eth().request({ method, params });

async function connect() {
  const out = $('#sw-out');
  if (!eth()) { say(out, 'No browser wallet found. Install one that supports Robinhood Chain, then reload.', true); return null; }
  try {
    [account] = await rpc('eth_requestAccounts');
    if ((await rpc('eth_chainId')) !== CHAIN_HEX) {
      try { await rpc('wallet_switchEthereumChain', [{ chainId: CHAIN_HEX }]); } catch (e) {
        if (e.code !== 4902) throw e;
        await rpc('wallet_addEthereumChain', [{ chainId: CHAIN_HEX, chainName: 'Robinhood Chain', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: ['https://robinhood.drpc.org'], blockExplorerUrls: [EXPLORER] }]);
      }
    }
    $('#sw-who').textContent = `Connected ${short(account)}`;
    $('#sw-connect').textContent = 'Switch';
    say(out, '');
    return account;
  } catch (e) { say(out, `Wallet: ${esc(e.message || e)}`, true); return null; }
}

async function waitTx(hash, out) {
  for (let i = 0; i < 60; i++) {
    const r = await rpc('eth_getTransactionReceipt', [hash]).catch(() => null);
    if (r) { if (r.status !== '0x1') throw new Error('the transaction failed on chain'); return r; }
    say(out, `Waiting for <a href="${EXPLORER}/tx/${hash}" target="_blank" rel="noopener">${short(hash)}</a> to confirm…`);
    await new Promise((s) => setTimeout(s, 2000));
  }
  throw new Error('the transaction did not confirm in two minutes');
}

const pad = (hex) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
async function ensureAllowance(token, spender, amount, out) {
  const data = `0xdd62ed3e${pad(account)}${pad(spender)}`;
  const have = BigInt(await rpc('eth_call', [{ to: token, data }, 'latest']));
  if (have >= amount) return;
  say(out, 'Approve the desk for exactly this amount in your wallet…');
  const tx = await rpc('eth_sendTransaction', [{ from: account, to: token, data: `0x095ea7b3${pad(spender)}${pad(amount.toString(16))}` }]);
  await waitTx(tx, out);
}

const typedForWallet = (t) => JSON.stringify({
  domain: t.domain, primaryType: t.primaryType, message: t.message,
  types: { EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }, { name: 'verifyingContract', type: 'address' }], ...t.types },
}, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));

// ---------- Swap ----------

let desk = null;
let pending = null;
const asset = (a) => desk.assets.find((x) => x.address.toLowerCase() === a.toLowerCase());
const limits = (a) => desk.tokens.find((x) => x.address.toLowerCase() === a.toLowerCase());

function toAtomic(s, dec) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(s).trim());
  if (!m || (m[2] && m[2].length > dec)) return null;
  return BigInt(m[1] + (m[2] || '').padEnd(dec, '0'));
}
function fromAtomic(v, dec, keep = 6) {
  const s = BigInt(v).toString().padStart(dec + 1, '0');
  const w = s.slice(0, -dec) || '0';
  const f = s.slice(-dec).slice(0, keep).replace(/0+$/, '');
  return f ? `${w}.${f}` : w;
}

function pairs() {
  const list = [];
  for (const p of desk.pools) { list.push([p.currency0, p.currency1], [p.currency1, p.currency0]); }
  return list;
}

function paintRange() {
  const [tin] = $('#sw-pair').value.split('>');
  const a = asset(tin); const l = limits(tin);
  $('#sw-range').textContent = l ? `(${fromAtomic(l.min, a.decimals)} to ${fromAtomic(l.max, a.decimals)} ${a.symbol})` : '';
  pending = null; $('#sw-go').textContent = 'Get a quote';
}

async function loadDesk() {
  const sel = $('#sw-pair');
  try {
    desk = await getJSON(`${OR}/v1/swap`);
    if (desk.chain_id !== CHAIN || !desk.ready) throw new Error('the desk is not open right now');
    sel.innerHTML = pairs().map(([a, b]) => `<option value="${a}>${b}">${esc(asset(a).symbol)} → ${esc(asset(b).symbol)}</option>`).join('');
    sel.disabled = false; $('#sw-go').disabled = false;
    paintRange();
  } catch (e) {
    sel.innerHTML = '<option>Desk unavailable</option>';
    say($('#sw-out'), `OffRouter's swap desk could not be reached: ${esc(e.message)}. Try again later.`, true);
  }
}

async function swap(e) {
  e.preventDefault();
  const out = $('#sw-out'); const btn = $('#sw-go');
  btn.disabled = true;
  try {
    if (!account && !(await connect())) return;
    const { checkQuote } = await import('/vendor/swap.js?v=1');
    if (!pending) {
      const [tin, tout] = $('#sw-pair').value.split('>');
      const a = asset(tin); const l = limits(tin);
      const amt = toAtomic($('#sw-amt').value, a.decimals);
      if (!amt) { say(out, `Enter an amount of ${esc(a.symbol)}, up to ${a.decimals} decimals.`, true); $('#sw-amt').focus(); return; }
      if (amt < BigInt(l.min) || amt > BigInt(l.max)) { say(out, `During the beta an order is ${fromAtomic(l.min, a.decimals)} to ${fromAtomic(l.max, a.decimals)} ${esc(a.symbol)}.`, true); return; }
      const to = $('#sw-to').value.trim() || account;
      if (!/^0x[0-9a-fA-F]{40}$/.test(to)) { say(out, 'The recipient must be a 0x address.', true); $('#sw-to').focus(); return; }
      const slip = Number(document.querySelector('input[name="slip"]:checked').value);
      const asked = { tokenIn: tin, tokenOut: tout, amountIn: amt.toString(), payer: account, recipient: to };
      say(out, 'Pricing your order…');
      const q = await getJSON(`${OR}/v1/swap/quote`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token_in: tin, token_out: tout, amount_in: asked.amountIn, payer: account, recipient: to, slippage_bps: slip }) });
      const checked = checkQuote(desk, asked, q);
      const b = asset(tout);
      pending = { q, asked, checked };
      out.classList.remove('err');
      out.innerHTML = `<p>You pay <b>${fromAtomic(amt, a.decimals)} ${esc(a.symbol)}</b>, fee ${fromAtomic(q.quote.fee, a.decimals)} ${esc(a.symbol)}.</p><p>You get about <b>${fromAtomic(q.quote.amount_out, b.decimals)} ${esc(b.symbol)}</b>, at least ${fromAtomic(q.quote.min_amount_out, b.decimals)}, sent to ${short(to)}.</p><p>Order hash rebuilt here and matched: <b>${short(checked.nonce)}</b>.</p><p>${checked.method === 'native' ? 'One transaction sends the ETH into escrow under that hash.' : checked.method === 'approval' ? `${esc(a.symbol)} first needs an approval for exactly this amount, then one signature.` : 'One signature, no gas.'} Quote valid for 10 minutes.</p>`;
      btn.textContent = checked.method === 'native' ? 'Send and swap' : 'Sign and swap';
      return;
    }
    const { q, asked, checked } = pending;
    if (asked.payer.toLowerCase() !== account.toLowerCase()) { pending = null; btn.textContent = 'Get a quote'; say(out, 'The wallet changed. Get a new quote.', true); return; }
    let order;
    if (checked.method === 'native') {
      say(out, 'Confirm the transaction in your wallet. It sends the ETH into escrow under your order hash.');
      const tx = await rpc('eth_sendTransaction', [{ from: account, to: checked.tx.to, value: `0x${checked.tx.value.toString(16)}`, data: checked.tx.data }]);
      await waitTx(tx, out);
      say(out, 'Handing the order to the enclave…');
      order = await getJSON(`${OR}/v1/swap/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ intent: q.intent, open_tx: tx }) });
    } else {
      if (checked.method === 'approval') await ensureAllowance(asked.tokenIn, desk.swap, BigInt(asked.amountIn), out);
      say(out, 'Sign the order in your wallet. It covers this order and no other.');
      const signature = await rpc('eth_signTypedData_v4', [account, typedForWallet(checked.typed)]);
      say(out, 'Opening the order…');
      order = await getJSON(`${OR}/v1/swap/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ intent: q.intent, signature }) });
    }
    const a = asset(asked.tokenIn); const b = asset(asked.tokenOut);
    saveOrder({ id: order.id, salt: q.intent.salt, label: `${fromAtomic(asked.amountIn, a.decimals)} ${a.symbol} → ${b.symbol}`, at: new Date().toISOString() });
    pending = null; btn.textContent = 'Get a quote'; $('#sw-amt').value = '';
    say(out, 'Order open. Its progress is below.');
    paintOrders();
  } catch (err) {
    say(out, esc(err.message || err), true);
  } finally {
    btn.disabled = !desk;
  }
}

// ---------- Orders (id + read key only, in this browser) ----------

const saved = () => { try { const a = JSON.parse(localStorage.getItem(STORE) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const saveOrder = (o) => { try { localStorage.setItem(STORE, JSON.stringify([o, ...saved().filter((x) => x.id !== o.id)].slice(0, 20))); } catch {} };
const dropOrder = (id) => { try { localStorage.setItem(STORE, JSON.stringify(saved().filter((x) => x.id !== id))); } catch {} };
const timers = [];

function paintOrders() {
  timers.splice(0).forEach(clearInterval);
  const list = $('#sw-orders');
  const all = saved();
  if (!all.length) { list.innerHTML = '<li class="state">No orders from this browser yet.</li>'; return; }
  list.innerHTML = '';
  for (const o of all) {
    const li = document.createElement('li');
    li.className = 'p-order';
    list.append(li);
    const tx = (h, label) => (h ? ` <a href="${EXPLORER}/tx/${esc(h)}" target="_blank" rel="noopener">${label}</a>` : '');
    const paint = (s, note) => {
      li.innerHTML = `<span>${esc(o.at.slice(0, 16).replace('T', ' '))} UTC</span><span>${esc(o.label)}</span><span class="st ${s?.status === 'paid' ? 'st-true' : s?.status === 'refunded' ? 'st-false' : ''}">${esc(s?.status || 'checking')}</span><span class="what">${note ? esc(note) : ''}${tx(s?.open_tx, 'escrow')}${tx(s?.fill_tx, 'fill')}${tx(s?.pay_tx, 'payout')}${tx(s?.refund_tx, 'refund')} <button type="button" class="link-btn">Remove</button></span>`;
      li.querySelector('button').onclick = () => { dropOrder(o.id); paintOrders(); };
    };
    const refresh = async () => {
      try {
        const r = await fetch(`${OR}/v1/swap/orders/${encodeURIComponent(o.id)}`, { headers: { 'x-order-key': o.salt } });
        if (r.status === 404) { paint(null, 'The desk no longer knows this order. If it expired unfilled, anyone can call refund on the contract to return it to the payer.'); return true; }
        const s = await r.json();
        paint(s);
        return s.status === 'paid' || s.status === 'refunded';
      } catch { paint(null, 'Status check failed; retrying.'); return false; }
    };
    paint(null);
    refresh().then((done) => { if (!done) { const t = setInterval(async () => { if (await refresh()) clearInterval(t); }, 4000); timers.push(t); } });
  }
}

// ---------- Boot ----------

$('#ask-form').addEventListener('submit', ask);
$('#ask-go').disabled = false;
// The box starts with an example question. The first focus selects it, and editing it drops the example's symbol.
const example = $('#ask-q').defaultValue;
$('#ask-q').addEventListener('focus', (e) => { if (e.target.value === example) e.target.select(); });
$('#ask-q').addEventListener('input', () => { if ($('#ask-sym').value === $('#ask-sym').defaultValue) $('#ask-sym').value = ''; }, { once: true });
$('#swap-form').addEventListener('submit', swap);
$('#sw-connect').addEventListener('click', connect);
$('#sw-pair').addEventListener('change', paintRange);
$('#sw-amt').addEventListener('input', () => { if (pending) { pending = null; $('#sw-go').textContent = 'Get a quote'; say($('#sw-out'), ''); } });
$('#sw-to').addEventListener('input', () => { if (pending) { pending = null; $('#sw-go').textContent = 'Get a quote'; } });
document.querySelectorAll('input[name="slip"]').forEach((r) => r.addEventListener('change', () => { pending = null; $('#sw-go').textContent = 'Get a quote'; }));
if (eth()) eth().on?.('accountsChanged', (a) => { account = a[0] || null; $('#sw-who').textContent = account ? `Connected ${short(account)}` : 'No wallet connected'; pending = null; $('#sw-go').textContent = 'Get a quote'; });
loadDesk();
paintOrders();
fetch('/v1/ask').then((r) => r.json()).then((i) => { if (!i.ready) say($('#ask-out'), 'Private asking opens once Auspex\'s OffRouter key is set. The swap below works now.'); }).catch(() => {});

// The 8 Dec swap shown on the page: each transaction's status is read from Robinhood Chain, not written into the page.
(async () => {
  const rows = [...document.querySelectorAll('#sw-proof [data-tx]')];
  const read = (h) => fetch('https://robinhood.drpc.org', { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [h] }) }).then((r) => r.json()).then((j) => j.result).catch(() => null);
  const got = await Promise.all(rows.map((el) => read(el.dataset.tx)));
  got.forEach((r, i) => {
    const el = rows[i];
    if (!r) { el.textContent = 'not read'; return; }
    el.textContent = r.status === '0x1' ? `success · block ${Number(r.blockNumber).toLocaleString('en-US')}` : 'failed';
    el.classList.add(r.status === '0x1' ? 'st-true' : 'st-false');
  });
  const ok = got.filter((r) => r?.status === '0x1').length;
  document.getElementById('sw-proof-n').textContent = `${ok} of ${rows.length} transactions confirmed, read from Robinhood Chain just now`;
})();
