// Sign in with a wallet (EIP-4361). The server writes the message; the wallet signs it; the server checks it and
// sets a session cookie. No gas, no funds moved, no email. Loaded on every page; it fills the header button and
// tells the rest of the page who is signed in through window.auspexMe and the "auspex:me" event.

const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const btn = () => document.getElementById('acct-btn');

async function load() {
  // No flag cookie means nobody signed in from this browser: skip the request.
  if (!/(?:^|; )auspex_in=1/.test(document.cookie)) { window.auspexMe = null; paint(); document.dispatchEvent(new CustomEvent('auspex:me', { detail: null })); return null; }
  try {
    const r = await fetch('/v1/me', { cache: 'no-store' });
    window.auspexMe = r.ok ? await r.json() : null;
    if (r.status === 401) document.cookie = 'auspex_in=; Max-Age=0; Path=/';
  } catch { window.auspexMe = null; }
  paint();
  document.dispatchEvent(new CustomEvent('auspex:me', { detail: window.auspexMe }));
  return window.auspexMe;
}

function paint() {
  const b = btn();
  if (!b) return;
  const me = window.auspexMe;
  b.textContent = me ? short(me.address) : 'Sign in';
  b.classList.toggle('btn-solid', !me);
  b.classList.toggle('btn-line', !!me);
  b.title = me ? `${me.tier_label} · open your account` : 'Sign in with your wallet. Free, no gas.';
}

/** Runs the wallet flow with one wallet's provider. Resolves with the account, or throws with a message fit to show. */
export async function signIn(eth = window.ethereum) {
  if (!eth) throw new Error('No wallet found in this browser. Install a wallet extension such as Rabby or MetaMask, or open this page in your wallet app\'s browser.');
  const [address] = await eth.request({ method: 'eth_requestAccounts' });
  if (!address) throw new Error('The wallet shared no address.');
  const n = await fetch(`/v1/auth/nonce?address=${encodeURIComponent(address)}`, { cache: 'no-store' }).then((r) => r.json());
  if (!n.message) throw new Error('Could not start sign-in. Try again.');
  const signature = await eth.request({ method: 'personal_sign', params: [n.message, address] });
  const r = await fetch('/v1/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: n.message, signature }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error({ bad_signature: 'The signature did not match the address.', nonce_used_or_expired: 'That sign-in request expired. Try again.', message_expired: 'That sign-in request expired. Try again.' }[j.error] || `Sign-in failed (${j.error || r.status}).`);
  return load();
}

export async function signOut() {
  await fetch('/v1/auth/logout', { method: 'POST' });
  if (!document.body.classList.contains('acct-page')) location.reload();
  return load();
}

window.auspexAuth = { signIn, signOut, load };

document.addEventListener('click', (e) => {
  const b = e.target.closest('#acct-btn, [data-sign-in]');
  if (!b) return;
  if (b.id === 'acct-btn' && window.auspexMe) return; // a plain link to /account
  e.preventDefault();
  openPicker();
});

// Wallet picker. Installed wallets announce themselves (EIP-6963); the four common ones are always listed, and one
// that is not installed links to its download page, or on a phone opens this page inside the wallet's own browser.
const found = new Map(); // rdns → { info, provider }
addEventListener('eip6963:announceProvider', (e) => {
  const d = e.detail;
  if (d?.info?.rdns && d.provider) { found.set(d.info.rdns, d); if (picker?.open) list(); }
});
dispatchEvent(new Event('eip6963:requestProvider'));

const phone = matchMedia('(pointer: coarse)').matches && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
const here = () => location.href.replace(/^https?:\/\//, '');
const WALLETS = [
  { rdns: 'io.metamask', name: 'MetaMask', icon: '/assets/wallets/metaMask.svg', get: 'https://metamask.io/download/', app: () => `https://metamask.app.link/dapp/${here()}` },
  { rdns: 'io.rabby', name: 'Rabby Wallet', icon: '/assets/wallets/rabby.svg', get: 'https://rabby.io/' },
  { rdns: 'com.okex.wallet', name: 'OKX Wallet', icon: '/assets/wallets/okx.svg', get: 'https://www.okx.com/web3', app: () => `okx://wallet/dapp/url?dappUrl=${encodeURIComponent(location.href)}` },
  { rdns: 'me.rainbow', name: 'Rainbow', icon: '/assets/wallets/rainbow.svg', get: 'https://rainbow.me/download' },
];
// Only image data URIs; some wallets send theirs with leading whitespace.
const safeIcon = (s) => { const t = typeof s === 'string' ? s.trim() : ''; return /^data:image\/(svg\+xml|png|webp|jpeg|gif)[;,]/.test(t) ? t : ''; };
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let picker = null;
function build() {
  picker = document.createElement('dialog');
  picker.className = 'wp';
  picker.setAttribute('aria-labelledby', 'wp-title');
  picker.innerHTML = `
    <div class="wp-head"><h2 id="wp-title">Connect a wallet</h2><button type="button" class="wp-x" aria-label="Close">×</button></div>
    <div class="wp-body"></div>
    <p class="wp-msg" role="status" aria-live="polite"></p>
    <div class="wp-foot"><span>One signature to sign in. No gas, no funds moved.</span><a href="https://ethereum.org/en/wallets/" target="_blank" rel="noopener">New to wallets?</a></div>`;
  document.body.append(picker);
  picker.querySelector('.wp-x').addEventListener('click', () => picker.close());
  picker.addEventListener('click', (e) => { if (e.target === picker) picker.close(); }); // click on the backdrop
  picker.querySelector('.wp-body').addEventListener('click', pick);
}

function row(w, state) {
  const tag = state === 'installed' ? '<span class="wp-tag">Installed</span>' : state === 'app' ? '<span class="wp-tag wp-tag-dim">Open app</span>' : state === 'get' ? '<span class="wp-tag wp-tag-dim">Get</span>' : '';
  const img = w.icon ? `<img src="${escHtml(w.icon)}" alt="" width="32" height="32">` : '<span class="wp-blank" aria-hidden="true"></span>';
  return `<li><button type="button" class="wp-w" data-w="${escHtml(w.key)}">${img}<span class="wp-name">${escHtml(w.name)}</span>${tag}</button></li>`;
}

let choices = new Map();
function list() {
  choices = new Map();
  const known = new Set(WALLETS.map((w) => w.rdns));
  const others = [...found.values()].filter((d) => !known.has(d.info.rdns));
  const html = [];
  if (others.length) {
    html.push('<p class="wp-sec">Installed</p><ul>');
    for (const d of others) { const w = { key: d.info.rdns, name: d.info.name, icon: safeIcon(d.info.icon) }; choices.set(w.key, { provider: d.provider, name: w.name }); html.push(row(w, 'installed')); }
    html.push('</ul>');
  }
  html.push('<p class="wp-sec">Popular</p><ul>');
  for (const w of WALLETS) {
    const d = found.get(w.rdns);
    const state = d ? 'installed' : phone && w.app ? 'app' : 'get';
    choices.set(w.rdns, d ? { provider: d.provider, name: w.name } : { href: state === 'app' ? w.app() : w.get, name: w.name, ext: state === 'get' });
    html.push(row({ ...w, key: w.rdns }, state));
  }
  html.push('</ul>');
  // An older wallet that does not announce itself still shows up as window.ethereum.
  if (!found.size && window.ethereum) {
    choices.set('injected', { provider: window.ethereum, name: 'your wallet' });
    html.push('<p class="wp-sec">In this browser</p><ul>' + row({ key: 'injected', name: 'Browser wallet', icon: '' }, 'installed') + '</ul>');
  }
  picker.querySelector('.wp-body').innerHTML = html.join('');
}

function openPicker() {
  if (!picker) build();
  dispatchEvent(new Event('eip6963:requestProvider'));
  picker.querySelector('.wp-msg').textContent = '';
  list();
  picker.showModal();
}

let busy = false;
async function pick(e) {
  const b = e.target.closest('[data-w]');
  if (!b || busy) return;
  const c = choices.get(b.dataset.w);
  const msg = picker.querySelector('.wp-msg');
  if (!c) return;
  if (c.href) { if (c.ext) window.open(c.href, '_blank', 'noopener'); else location.href = c.href; return; }
  busy = true;
  picker.classList.add('wp-busy');
  b.setAttribute('aria-busy', 'true');
  msg.textContent = `Check ${c.name} and sign the message.`;
  try {
    await signIn(c.provider);
    picker.close();
    if (!document.body.classList.contains('acct-page')) location.reload();
  } catch (err) {
    msg.textContent = err?.code === 4001 ? 'Sign-in cancelled in the wallet.' : err.message;
  } finally { busy = false; picker.classList.remove('wp-busy'); b.removeAttribute('aria-busy'); paint(); }
}

load();

// Phone menu: the button opens the main navigation as a panel under the header.
const menuBtn = document.getElementById('menu-btn');
if (menuBtn) {
  const top = menuBtn.closest('.top');
  const set = (open) => {
    top.classList.toggle('menu-open', open);
    menuBtn.setAttribute('aria-expanded', String(open));
    menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Menu');
    document.body.classList.toggle('menu-lock', open);
    if (open) top.style.setProperty('--top-h', `${top.getBoundingClientRect().bottom}px`);
  };
  menuBtn.addEventListener('click', () => set(!top.classList.contains('menu-open')));
  document.getElementById('main-nav')?.addEventListener('click', (e) => { if (e.target.closest('a')) set(false); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && top.classList.contains('menu-open')) { set(false); menuBtn.focus(); } });
  matchMedia('(min-width: 1061px)').addEventListener('change', (m) => { if (m.matches) set(false); });
}
