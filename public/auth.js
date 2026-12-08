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

/** Runs the wallet flow. Resolves with the account, or throws with a message fit to show. */
export async function signIn() {
  const eth = window.ethereum;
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

document.addEventListener('click', async (e) => {
  const b = e.target.closest('#acct-btn, [data-sign-in]');
  if (!b) return;
  if (b.id === 'acct-btn' && window.auspexMe) return; // a plain link to /account
  e.preventDefault();
  const old = b.textContent;
  b.disabled = true; b.textContent = 'Check your wallet…';
  try { await signIn(); if (!document.body.classList.contains("acct-page")) location.reload(); }
  catch (err) {
    b.textContent = old;
    if (err?.code === 4001) return; // the user closed the wallet prompt
    const box = document.getElementById('signin-msg');
    if (box) box.textContent = err.message; else alertless(err.message);
  } finally { b.disabled = false; paint(); }
});

// A small notice under the header instead of a blocking alert().
function alertless(text) {
  let n = document.getElementById('auth-note');
  if (!n) { n = Object.assign(document.createElement('div'), { id: 'auth-note', className: 'auth-note', role: 'status' }); document.body.append(n); }
  n.textContent = text; n.hidden = false;
  clearTimeout(n.t); n.t = setTimeout(() => (n.hidden = true), 7000);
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
  matchMedia('(min-width: 981px)').addEventListener('change', (m) => { if (m.matches) set(false); });
}
