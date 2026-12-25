// /contracts: ask Auspex to watch a token contract outside BitGo's registry, and the list of those it watches.
import { esc, get, num, when, ADDR } from './verify.js?v=1';
const $ = (s) => document.querySelector(s);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');
const addr = (a) => `<a href="${ADDR}${esc(a)}" rel="noopener" target="_blank"><code>${esc(short(a))}</code></a>`;

const ownerText = (owner, kind) => {
  if (kind === 'renounced' || owner === '0x0000000000000000000000000000000000000000') return 'Renounced';
  if (!owner) return kind === 'no_owner_function' ? 'No owner() function' : 'Not read';
  const k = { wallet: 'a wallet', contract: 'a contract', delegated_wallet: 'a wallet with a delegation' }[kind];
  return `${addr(owner)}${k ? `, ${k}` : ''}`;
};
const listOwner = (owner, kind) => {
  if (kind === 'renounced' || owner === '0x0000000000000000000000000000000000000000') return 'owner renounced';
  if (!owner) return kind === 'no_owner_function' ? 'no owner()' : 'owner not read yet';
  return `owner ${ownerText(owner, kind)}`;
};
const proxyText = (impl, beacon) => (impl ? `Yes, code at ${addr(impl)}` : beacon ? `Beacon proxy, ${addr(beacon)}` : 'No');
const pauseText = (p) => (p == null ? 'No pause switch' : p ? 'Paused' : 'Can be paused, not paused');

function card(r) {
  const f = r.first_read;
  return `<p class="tk-name">${esc(r.symbol)}</p><p class="tk-sub">${esc(r.name)} · <code>${esc(r.address)}</code></p>` +
    `<dl class="cw-read"><div><dt>Owner</dt><dd>${ownerText(f.owner, f.owner_kind)}</dd></div>` +
    `<div><dt>Upgradeable proxy</dt><dd>${proxyText(f.impl, f.beacon)}</dd></div>` +
    `<div><dt>Pause switch</dt><dd>${esc(pauseText(f.paused))}</dd></div>` +
    `<div><dt>Read at</dt><dd>block ${num(f.block)}</dd></div></dl>` +
    `<p class="fr-note">This first read is the baseline, so it makes no sign. From the next poll on, any change does. <a href="${esc(r.token)}">Open ${esc(r.symbol)}'s timeline</a> or <a href="/account?alert=${encodeURIComponent(r.symbol)}#alerts">get its changes in Telegram or email</a>.${r.left_today != null ? ` ${r.left_today ? `${r.left_today} more today on this account.` : 'That was the last one today on this account.'}` : ''}</p>`;
}

const ERR = {
  account_required: () => '<a href="/account">Sign in with a wallet</a>, free and without gas, to ask Auspex to watch a contract.',
  sign_in_required: () => '<a href="/account">Sign in with a wallet</a>, free and without gas, to ask Auspex to watch a contract.',
  already_watched: (b) => `${esc(b.hint)} <a href="/?t=${encodeURIComponent(b.symbol)}#tokens">Open its timeline</a>.`,
};

async function submit(e) {
  e.preventDefault();
  const out = $('#cw-out'), go = $('#cw-go');
  const address = $('#cw-in').value.trim();
  go.disabled = true;
  out.innerHTML = '<p class="state">Reading the contract on Robinhood Chain…</p>';
  try {
    const r = await fetch('/v1/contracts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address }) });
    const b = await r.json().catch(() => ({}));
    if (!r.ok) { out.innerHTML = `<p class="state err">${ERR[b.error] ? ERR[b.error](b) : esc(b.hint || 'That did not work. Try again in a minute.')}</p>`; return; }
    out.innerHTML = card(b);
    $('#cw-in').value = '';
    load();
  } catch { out.innerHTML = '<p class="state err">Could not reach Auspex. Try again in a minute.</p>'; } finally { go.disabled = false; }
}

async function load() {
  try {
    const r = await get('/v1/contracts');
    $('#cw-n').textContent = `${num(r.count)} contracts`;
    $('#cw-list').innerHTML = r.contracts.length ? r.contracts.map((c) => {
      const kind = c.first_read?.owner_kind;
      const owner = c.now.owner ?? c.first_read?.owner;
      return `<li><span>${esc(when(c.added_at))}</span><span><a href="/?t=${encodeURIComponent(c.symbol)}#tokens"><code>${esc(c.symbol)}</code></a></span><span>${c.changes ? `${num(c.changes)} change${c.changes > 1 ? 's' : ''}` : 'No change yet'}</span>` +
        `<span class="what">${esc(c.name)} · ${addr(c.address)} · ${listOwner(owner, owner === c.first_read?.owner ? kind : null)} · ${esc(pauseText(c.now.paused ?? c.first_read?.paused).toLowerCase())}${c.now.impl ? ' · proxy' : ''}${c.via === 'team' ? ' · added with its team' : ''} · <a href="/account?alert=${encodeURIComponent(c.symbol)}#alerts">alert me</a></span></li>`;
    }).join('') : '<li class="state">Nothing yet. Be the first to add one.</li>';
  } catch { $('#cw-list').innerHTML = '<li class="state err">The list did not load.</li>'; }
}

const quota = (me) => {
  const n = me?.limits?.contract_requests;
  if (n != null) $('#cw-quota').textContent = `${me.tier_label}: ${n} contract${n > 1 ? 's' : ''} a day. AUSPEX holders get five, large holders ten.`;
};
document.addEventListener('auspex:me', (e) => quota(e.detail));
quota(window.auspexMe);
$('#cw-form').addEventListener('submit', submit);
load();
