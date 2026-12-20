// /quantum: live key and anchor status. The checks behind the verify buttons are in verify.js.
import { ADDR, TX, esc, get, num, pqKeys, qid, when } from './verify.js?v=1';
import { callVerify, changed } from './signcall.js?v=1';
const $ = (s) => document.querySelector(s);

async function status() {
  try {
    const k = await pqKeys();
    $('#q-fp').innerHTML = `<code title="${esc(k.fingerprint)}">${esc(k.fingerprint.slice(0, 16))}…</code>`;
  } catch { $('#q-fp').textContent = 'keys not published yet'; }
  try {
    const { signer, anchors, totals, signs_contract: sc } = await get('/v1/anchors');
    if (sc) { $('#oc-contract').href = ADDR + sc; $('#onchain').hidden = false; }
    const on = anchors.filter((a) => a.status === 'confirmed');
    $('#q-n').textContent = num(on.length);
    if (totals) {
      const fa = totals.first_seal_anchor ? anchors.find((a) => a.id === totals.first_seal_anchor) : null;
      $('#q-signs').innerHTML = `${num(totals.signs_anchored)} of ${num(totals.signs_recorded)}${totals.signs_waiting ? `, ${num(totals.signs_waiting)} waiting for the next anchor` : ''} · each has a proof at <a href="/v1/signs/1229/proof">/v1/signs/{id}/proof</a>`;
      $('#q-sealed').innerHTML = `${num(totals.seals)} seal${totals.seals === 1 ? '' : 's'}, ${num(totals.verdicts)} signed verdict${totals.verdicts === 1 ? '' : 's'}${fa?.tx_hash ? ` · first in <a href="${TX}${esc(fa.tx_hash)}" rel="noopener" target="_blank">anchor ${num(fa.id)}</a>` : ''}`;
    }
    $('#q-last').innerHTML = on[0] ? `block <a href="${TX}${esc(on[0].tx_hash)}" rel="noopener" target="_blank">${num(on[0].block)}</a> · ${esc(when(on[0].anchored_at))}` : 'none yet';
    $('#q-who').innerHTML = signer ? `from <a href="${ADDR}${esc(signer)}" rel="noopener" target="_blank">${esc(signer.slice(0, 8))}…${esc(signer.slice(-4))}</a>` : 'anchor wallet not set yet';
    const el = $('#q-anchors');
    el.innerHTML = anchors.length ? anchors.map((a) => {
      const st = a.status === 'confirmed' ? `<a class="st st-true" href="${TX}${esc(a.tx_hash)}" rel="noopener" target="_blank">on chain</a>` : `<span class="st">${esc(a.status === 'sent' ? 'sent' : 'not sent')}</span>`;
      const why = a.status === 'confirmed' ? `block ${num(a.block)}` : esc(a.note || 'waiting for the next run');
      const pl = (k, w) => `${num(k)} ${w}${k === 1 ? '' : 's'}`;
      const n = [a.signs_n ? pl(a.signs_n, 'sign') : '', (a.seals_n ?? a.count) ? pl(a.seals_n ?? a.count, 'seal') : '', a.verdicts_n ? pl(a.verdicts_n, 'verdict') : ''].filter(Boolean).join(', ') || pl(a.count, 'leaf');
      const vb = a.sigs_hash ? ` <span class="st st-q">ML-DSA + SLH-DSA</span> <button type="button" class="link-btn" data-verify="anchor" data-id="${esc(a.id)}">verify</button>` : '';
      return `<li><span>${esc(when(a.created_at))}</span><code title="${esc(a.root)}">${esc(a.root.slice(0, 12))}…</code><span>${st}</span><span class="what">${n} · ${why}${vb}</span></li>`;
    }).join('') : '<li class="state">No anchor yet.</li>';
  } catch { $('#q-anchors').innerHTML = '<li class="state">Anchors did not load. Try again in a moment.</li>'; }
  try {
    const { seals } = await get('/v1/seals?limit=50');
    const open = seals.filter((s) => s.verdict_id);
    $('#q-seals-n').textContent = `${num(open.length)} with a signed verdict`;
    $('#q-seals').innerHTML = open.length ? open.slice(0, 12).map((sl) => `<li><span>${esc(when(sl.revealed_at))}</span><code title="${esc(sl.commit_hash)}">${esc(sl.commit_hash.slice(0, 12))}…</code><span><span class="st st-${esc(sl.status)}">${esc(sl.status)}</span>${sl.finder ? `<span class="st st-q">${esc(qid(sl.finder))}</span>` : ''}</span><span class="what">${esc(sl.kind)} · ${esc(sl.detail || '')} <button type="button" class="link-btn" data-verify="seal" data-id="${esc(sl.commit_hash)}">verify</button></span></li>`).join('')
      : '<li class="state">No revealed seal yet.</li>';
  } catch { $('#q-seals').innerHTML = '<li class="state">Seals did not load. Try again in a moment.</li>'; }
}

$('#oc-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const out = $('#oc-out'), btn = e.target.querySelector('button');
  out.textContent = 'Asking the contract…';
  btn.disabled = true;
  try {
    const { text, onchain: o } = await get(`/v1/signs/${Number($('#oc-id').value)}/proof`);
    if (!o) throw new Error('this sign is not in an anchor, so it has no proof.');
    if (!o.stored) throw new Error('the root of this anchor is not in the contract yet. Try again in 15 minutes.');
    const ask = (t) => callVerify('https://robinhood.drpc.org', o.contract, o.anchor_id, t, o.proof);
    const [real, fake] = await Promise.all([ask(text), ask(changed(text))]);
    out.innerHTML = `<ul><li class="${real ? 'ok' : 'no'}"><span>${real ? '✓' : '✕'}</span>Real text: the contract returned ${real}</li><li class="${fake ? 'no' : 'ok'}"><span>${fake ? '✕' : '✓'}</span>Last character changed: the contract returned ${fake}</li></ul><pre class="q-pre">${esc(text)}</pre>`;
  } catch (err) { out.innerHTML = `<span class="err">Not checked: ${esc(err.message)}</span>`; }
  btn.disabled = false;
});

// The newest anchor is checked on load, so a reader sees the result without pressing anything.
status().then(() => document.querySelector('#q-anchors [data-verify="anchor"]')?.click());
