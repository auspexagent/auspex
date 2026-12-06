// /docs: "Run" buttons call the live API and show a trimmed response.
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

// Long hex (keys, signatures) and long lists are cut so a response stays readable.
function trim(v, depth = 0) {
  if (typeof v === 'string') return v.length > 120 ? `${v.slice(0, 64)}… (${v.length} chars)` : v;
  if (Array.isArray(v)) {
    const head = v.slice(0, 3).map((x) => trim(x, depth + 1));
    return v.length > 3 ? [...head, `… ${v.length - 3} more`] : head;
  }
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x, depth + 1)]));
  return v;
}

document.getElementById('d-base').textContent = location.origin;

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-run]');
  if (!b) return;
  const out = b.parentElement.querySelector('.d-out');
  if (!out.hidden && out.dataset.done) { out.hidden = true; delete out.dataset.done; return; }
  out.hidden = false;
  out.textContent = `GET ${b.dataset.run} …`;
  b.disabled = true;
  try {
    const r = await fetch(b.dataset.run, { headers: { accept: 'application/json' } });
    let j = await r.json();
    if (b.dataset.keys) j = Object.fromEntries(b.dataset.keys.split(',').map((k) => [k, j[k]]));
    out.innerHTML = `<span class="d-st">${r.status} ${esc(r.statusText || (r.ok ? 'OK' : ''))}</span>\n${esc(JSON.stringify(trim(j), null, 2))}`;
    out.dataset.done = '1';
  } catch (err) {
    out.textContent = `Request stopped: ${err.message}`;
  }
  b.disabled = false;
});
