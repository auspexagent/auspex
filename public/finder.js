// /finder/{id}: one finder's revealed calls, read from /v1/records/{id}. The verify buttons are wired in verify.js.
import { TX, esc, get, num, when } from './verify.js?v=1';
const $ = (s) => document.querySelector(s);
const KIND = { registry: 'Registry sign', merge: 'Merge call', wallet: 'Wallet sign', oracle: 'Oracle sign', other: 'Public link' };
const STATUS = { true: 'true', false: 'false', review: 'in review' };
const span = (s) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : s < 48 * 3600 ? `${Math.round(s / 360) / 10} h` : `${Math.round(s / 86400)} days`);

function row(c) {
  let b = {}; try { b = JSON.parse(c.body) || {}; } catch {}
  const url = String(b.url || '');
  const link = /^https?:\/\//.test(url) ? `<a href="${esc(url)}" rel="noopener nofollow ugc" target="_blank">${esc(url.replace(/^https?:\/\/(www\.)?/, ''))}</a>` : `<code>${esc(url)}</code>`;
  const lead = c.kind === 'merge' && c.status === 'true' && c.lead_s ? `<b class="f-ahead">Sealed ${esc(span(c.lead_s))} before the merge.</b> ` : '';
  const id = c.verdict_anchor_id ?? c.anchor_id, tx = c.verdict_anchor_id ? c.verdict_anchor_tx : c.anchor_tx;
  const anchor = id ? (tx ? `<a href="${TX}${esc(tx)}" rel="noopener" target="_blank">anchor ${num(id)}</a>` : `anchor ${num(id)}, not on chain yet`) : 'waits for the next anchor';
  return `<li><span>${esc(when(c.sealed_at))}</span><span>${esc(KIND[c.kind] || c.kind)}</span><span><span class="st st-${esc(c.status)}">${esc(STATUS[c.status] || c.status)}</span>${c.first ? '<span class="st st-first">first</span>' : ''}</span>`
    + `<span class="what"><span class="f-what">${link}${b.note ? ` · ${esc(b.note)}` : ''}</span><span class="f-why">${lead}${esc(c.detail || '')}</span><span class="f-proof-line">${anchor} · <a href="/v1/seals/${esc(c.commit_hash)}">record</a><button type="button" class="link-btn" data-verify="seal" data-id="${esc(c.commit_hash)}" aria-label="Verify seal ${esc(c.commit_hash.slice(0, 8))}">verify</button></span></span></li>`;
}

function none(title, html) { $('#f-title').textContent = title; $('#f-lead').innerHTML = html; }

async function load() {
  const id = /^\/finder\/([0-9a-f]{16})\/?$/.exec(location.pathname)?.[1];
  const board = '<a href="/seal#leaders-h">Open the leaderboard</a>';
  if (!id) return none('Pick a finder.', `Each finder on the leaderboard links to their own record. ${board}`);
  let r;
  try { r = await get(`/v1/records/${id}`); } catch (e) {
    return e.message === 'not_found'
      ? none('No record at this address.', `A finder page opens once its account has revealed a seal. ${board}`)
      : none('The record did not load.', 'Reload the page to try again.');
  }
  const t = r.totals;
  document.title = `Finder ${r.finder} · Auspex`;
  $('#f-title').innerHTML = `<code>${esc(r.finder)}</code>`;
  $('#f-lead').textContent = `Sealing since ${when(r.since)}. Every seal this finder has revealed, with its verdict and the proof behind it.`;
  $('#f-tot').innerHTML = [['True', t.true], ['First', t.first], ['False', t.false], ['In review', t.open]].map(([k, n]) => `<div><dt>${k}</dt><dd>${num(n)}</dd></div>`).join('');
  $('#f-n').textContent = r.calls.length < t.calls ? `newest ${num(r.calls.length)} of ${num(t.calls)}` : `${num(t.calls)} revealed · totals count each record once`;
  $('#f-list').innerHTML = r.calls.map(row).join('');
  $('#f-body').hidden = false;
}

$('#f-copy').addEventListener('click', async () => {
  const link = location.origin + location.pathname;
  try { await navigator.clipboard.writeText(link); $('#f-msg').textContent = 'Link copied.'; } catch { $('#f-msg').textContent = link; }
});

load();
