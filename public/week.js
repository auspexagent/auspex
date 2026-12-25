// /week: one UTC week of signs on the way to an app listing, read from /v1/week.
import { esc, get, num, when } from './verify.js?v=1';
const $ = (s) => document.querySelector(s);
const KIND = { proposed: 'BitGo pull request', registry: 'Custody registry', ofc: 'BitGo OFC list', oracle: 'Chainlink feed', trading_contract: 'Trading contract', listing: 'App listing', contract: 'Contract change', check: 'Enclaus check' };
// A registry token's proxy slot that starts from none is its first deployment, not a change (a watched contract already existed).
const kindOf = (s) => s.kind === 'contract' && s.token_kind !== 'watched' && /^Proxy (beacon|implementation) changed: none /.test(s.note ?? '') ? 'Contract deployed' : KIND[s.kind] || s.kind;
const SHORT = { proposed: 'Pull requests', registry: 'Registry', ofc: 'OFC list', oracle: 'Chainlink feeds', trading_contract: 'Trading contract', listing: 'App listings' };
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const label = (w) => w.replace(/^(\d{4})-W0?(\d+)$/, 'week $2 of $1');

const sign = (s) => {
  const src = /^https:\/\//.test(s.source_url || '') ? ` <a href="${esc(s.source_url)}" rel="noopener" target="_blank">source</a>` : '';
  const sym = s.symbol ? `<a href="/?t=${encodeURIComponent(s.symbol)}#tokens"><code>${esc(s.symbol)}</code></a> ` : '';
  return `<li><span>${esc(when(s.at))}</span><span>${esc(kindOf(s))}</span><span>${sym}</span><span class="what">${esc(s.note || s.name || '')}${src}</span></li>`;
};
const pr = (p) => `<li><span>${esc(when(p.merged_at || p.created_at))}</span><span>${p.merged_at ? 'Merged' : p.state === 'closed' ? 'Closed' : 'Opened'}</span><span>${p.symbols.map((x) => `<code>${esc(x)}</code>`).join(' ')}</span><span class="what"><a href="${esc(p.url)}" rel="noopener" target="_blank">#${esc(p.pr)}</a> ${esc(p.title)}</span></li>`;
const empty = (t) => `<li class="state">${esc(t)}</li>`;

async function load() {
  const asked = new URLSearchParams(location.search).get('week');
  let r;
  try { r = await get(`/v1/week${asked ? `?week=${encodeURIComponent(asked)}` : ''}`); } catch (e) {
    $('#w-title').textContent = e.message === 'account_required' ? 'Older weeks need an account.' : e.message === 'bad_week' || e.message === 'future_week' ? 'No such week yet.' : 'The week did not load.';
    $('#w-lead').innerHTML = e.message === 'account_required' ? 'Visitors read the last 30 days. <a href="/account">Sign in with a wallet</a>, free, to read every week.' : '<a href="/week">Open the week running now</a>';
    return;
  }
  if (!r.running) $('#w-title').textContent = `The listing path, ${label(r.week)}.`;
  document.title = `Listing watch, ${label(r.week)} · Auspex`;
  $('#w-lead').textContent = r.summary;
  const last = new Date(Date.parse(r.to) - 1);
  $('#w-range').textContent = `${day.format(new Date(r.from))} to ${day.format(last)}, UTC${r.running ? ', still running' : ''}`;
  $('#w-prev').href = `/week?week=${r.prev}`;
  if (r.next) { $('#w-next').href = `/week?week=${r.next}`; $('#w-next').hidden = false; }
  $('#w-tot').innerHTML = Object.entries(SHORT).map(([k, t]) => `<div><dt>${t}</dt><dd>${num(r.counts[k])}</dd></div>`).join('');
  $('#w-path-n').textContent = `${num(r.path.length)} signs`;
  $('#w-path').innerHTML = r.path.length ? r.path.map(sign).join('') : empty('Nothing new on the listing path this week.');
  $('#w-pr-n').textContent = `${num(r.open_pull_requests)} open now`;
  $('#w-pr').innerHTML = r.pull_requests.length ? r.pull_requests.map(pr).join('') : empty('None opened or merged this week.');
  $('#w-around-n').textContent = `${num(r.around.length)} signs`;
  $('#w-around').innerHTML = r.around.length ? r.around.map(sign).join('') : empty('No contract changes or new Enclaus results this week.');
  $('#w-locks').innerHTML = `HoodLock recorded ${num(r.locks.count)} locks, burns and vesting schedules this week. <a href="/?feed=lock#signs">Open them in the signs feed</a>`;
  $('#w-api').href = `/v1/week?week=${r.week}`;
  $('#w-api code').textContent = `/v1/week?week=${r.week}`;
  $('#w-body').hidden = false;
  $('#w-copy').onclick = async () => {
    const text = `${r.summary}\n${location.origin}/week?week=${r.week}`;
    try { await navigator.clipboard.writeText(text); $('#w-msg').textContent = 'Copied.'; } catch { $('#w-msg').textContent = text; }
  };
}

load();
