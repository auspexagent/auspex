// Builder context from HEY Research Lab (heyresearch.xyz), shown next to a token's signs and credited to HEY.
// HEY reads builder activity (releases, commits, deployments) from primary sources; Auspex only passes it on.
// One read per contract, cached 6 hours at the edge. A slow or failed read leaves the field null; it never blocks a lookup.

import { fetchRetry } from './net.js';

const API = 'https://heyresearch.xyz/api/v1/builder';
const TTL = 6 * 3600;

export function shape(d) {
  if (!d || typeof d !== 'object' || !d.hey_project_name) return null;
  const ship = d.latest_meaningful_ship;
  return {
    source: 'HEY Research Lab',
    project: d.hey_project_name,
    status: d.hey_status ?? null,
    status_label: d.hey_status_label ?? null,
    status_help: d.hey_status_help ?? null,
    verified_builder: d.verified_builder === true,
    ships_30d: Number.isFinite(d.meaningful_ships_30d) ? d.meaningful_ships_30d : null,
    latest_ship: ship?.title ? { title: ship.title, at: ship.timestamp ?? null, kind: ship.kind ?? null, url: ship.evidence_link || ship.url || null } : null,
    url: d.project_link || d.hey_project_url || null,
    as_of: d.as_of ?? null,
    note: d.disclaimer ?? 'HEY reports what a team shipped and how it knows. It is not a rating.',
  };
}

export async function builder(address, { fetcher = fetch, cache = globalThis.caches?.default } = {}) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address || '')) return null;
  const url = `${API}?chain=4663&token=${address.toLowerCase()}`;
  const key = new Request(url);
  try {
    const hit = cache && await cache.match(key);
    if (hit) return shape(await hit.json());
    const r = await fetchRetry(url, { headers: { accept: 'application/json', 'x-hey-integration': 'auspex/0.7.4' } }, { tries: 1, timeout: 3500, fetcher });
    if (!r.ok) return null;
    const d = await r.json();
    if (cache) await cache.put(key, new Response(JSON.stringify(d), { headers: { 'content-type': 'application/json', 'cache-control': `max-age=${TTL}` } }));
    return shape(d);
  } catch { return null; }
}
