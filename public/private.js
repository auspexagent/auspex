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
const getJSON = async (u, init) => { const r = await fetch(u, init); const b = await r.json().catch(() => null); if (!r.ok) throw Object.assign(new Error(b?.error?.message || b?.error || `HTTP ${r.status}`), { status: r.status, body: b }); return b; };

// ---------- Ask ----------

const SYSTEM = `You are Auspex. You answer questions about public signs on Robinhood Chain (chain id 4663) using only the RECORDS given below, read from the Auspex API.
A registry sign is a token added to BitGo's custody registry. An oracle sign is a Chainlink feed added on Robinhood Chain. A listing sign is a token Robinhood made tradable in the app, from a public report.
Rules: answer from the records only; give each record's UTC date and its source link; if the records do not cover the question, say so plainly and do not guess. A sign is a public record, not a prediction. Never give buy, sell or hold calls, price targets or financial advice: if asked, decline in one sentence, then say what the records mean and do not mean. Times in UTC. Keep it short: a direct answer, then the records as a list. End with: "Data read at <time> UTC."`;

async function records(sym) {
  const out = {};
  const tasks = [getJSON('/v1/signs?limit=12').then((d) => { out.latest_signs = d; })];
  if (sym) tasks.push(getJSON(`/v1/tokens/${encodeURIComponent(sym)}`).then((d) => { out.token = d; }).catch((e) => { out.token = e.status === 404 ? { symbol: sym, note: 'No Auspex record for this symbol.' } : { error: 'token lookup failed' }; }));
  tasks.push(getJSON('/v1/gaps?view=summary').then((d) => { out.gaps = d; }).catch(() => {}));
  await Promise.all(tasks);
  return JSON.stringify(out).slice(0, 40000);
}

async function ask(e) {
  e.preventDefault();
  const out = $('#ask-out');
  const btn = $('#ask-go');
  const q = $('#ask-q').value.trim();
  const sym = $('#ask-sym').value.trim().toUpperCase().replace(/[^A-Z0-9.]/g, '');
  if (q.length < 3) { say(out, 'Type a question first.', true); $('#ask-q').focus(); return; }
  btn.disabled = true;
  try {
    const info = await getJSON('/v1/ask');
    if (!info.ready) { say(out, 'Private asking is not switched on yet. Nothing was sent.', true); return; }
    say(out, 'Loading the enclave checker…');
    let e2ee, verify;
    try {
      [e2ee, verify] = await Promise.all([import('/vendor/offrouter/e2ee.js'), import('/vendor/offrouter/verify.js')]);
    } catch { say(out, 'The enclave checker could not load. Nothing was sent.', true); return; }

    say(out, 'Reading Auspex records…');
    const recs = await records(sym);
    const readAt = new Date().toISOString().slice(0, 16).replace('T', ' ');

    say(out, 'Checking OffRouter\'s enclave against Intel\'s root…');
    const nonce = verify.freshNonce();
    const report = await getJSON(`${OR}/v1/private/attestation?model=${encodeURIComponent(info.model)}&nonce=${nonce}`);
    const v = await verify.attestedKeys(report, nonce);
    if (!v.ok) { say(out, `The enclave did not verify: ${esc(v.why)}. Nothing was sent.`, true); return; }
    const key = e2ee.chooseKey(v.keys);
    if (!key) { say(out, 'The enclave offered no key this page can use. Nothing was sent.', true); return; }

    say(out, 'Encrypting in your browser and asking…');
    const enc = await e2ee.encryptRequest({
      model: info.model, max_tokens: info.max_tokens, stream: false, temperature: 0.2,
      messages: [{ role: 'system', content: `${SYSTEM}\nThe records were read at ${readAt} UTC.\nRECORDS: ${recs}` }, { role: 'user', content: q }],
    }, { key, model: info.e2ee.model });
    const r = await fetch('/v1/ask', { method: 'POST', headers: { 'content-type': 'application/json', ...enc.headers }, body: JSON.stringify(enc.body) });
    const body = await r.json().catch(() => null);
    if (!r.ok) {
      const code = body?.error || `HTTP ${r.status}`;
      const why = { rate_limited: `Limit reached: ${esc(body.hint)}.`, daily_limit: esc(body.hint), e2ee_stale_key: 'The enclave was just redeployed. Ask again.' }[code] || `The ask failed (${esc(code)}).`;
      say(out, why, true); return;
    }
    if (!enc.applied(r.headers)) { say(out, 'The answer came back unencrypted, so it was thrown away unread.', true); return; }
    const plain = await enc.decryptCompletion(body);
    const text = plain?.choices?.[0]?.message?.content?.trim() || '(empty answer)';
    const id = r.headers.get('x-offrouter-receipt') || body.id;
    out.classList.remove('err');
    out.innerHTML = `<p class="p-answer"></p><p>Encrypted end to end · ${esc(info.model)} in an Intel TDX enclave${v.commit ? ` · gateway code <a href="https://github.com/Dstack-TEE/private-ai-gateway/commit/${esc(v.commit)}" target="_blank" rel="noopener">${esc(v.commit.slice(0, 8))}</a>` : ''}</p>${id ? `<p>Receipt <a href="${OR}/v1/private/receipts/${encodeURIComponent(id)}" target="_blank" rel="noopener"><b>${esc(id.slice(0, 22))}…</b></a>, signed in the enclave.</p>` : ''}`;
    out.querySelector('.p-answer').textContent = text;
  } catch (err) {
    say(out, `Something failed: ${esc(err.message || err)}. If a step failed before "asking", nothing was sent.`, true);
  } finally {
    btn.disabled = false;
  }
}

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
