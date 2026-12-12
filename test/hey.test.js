import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shape, builder } from '../worker/hey.js';

const CARD = {
  hey_project_name: 'Auspex Agent', hey_status: 'SHIPPING', hey_status_label: 'Shipping', hey_status_help: 'Shipped something meaningful in the last 7 days.',
  verified_builder: true, meaningful_ships_30d: 2, as_of: '2026-12-11T10:08:06.174Z', project_link: 'https://heyresearch.xyz/project/auspex-agent',
  latest_meaningful_ship: { title: 'v0.6.0', timestamp: '2026-12-08T14:33:04.000Z', kind: 'GITHUB_RELEASE', evidence_link: 'https://heyresearch.xyz/evidence/x' },
  market_status: { status: 'ACTIVE_MARKET' }, disclaimer: 'HEY reports what a team shipped.',
};

test('shape keeps builder facts and drops market context', () => {
  const b = shape(CARD);
  assert.equal(b.source, 'HEY Research Lab');
  assert.equal(b.status_label, 'Shipping');
  assert.equal(b.ships_30d, 2);
  assert.equal(b.latest_ship.url, 'https://heyresearch.xyz/evidence/x');
  assert.equal('market_status' in b, false);
});

test('shape returns null when HEY has no project for the contract', () => {
  assert.equal(shape({}), null);
  assert.equal(shape(null), null);
});

test('builder never throws and skips bad addresses', async () => {
  assert.equal(await builder('nope', { cache: null }), null);
  const down = async () => { throw new Error('down'); };
  assert.equal(await builder('0x' + 'a'.repeat(40), { cache: null, fetcher: down }), null);
  const ok = async () => new Response(JSON.stringify(CARD), { status: 200 });
  assert.equal((await builder('0x' + 'a'.repeat(40), { cache: null, fetcher: ok })).project, 'Auspex Agent');
});

test('builder identifies itself to HEY with the agreed integration header', async () => {
  let sent;
  const spy = async (url, init) => { sent = new Headers(init?.headers); return new Response(JSON.stringify(CARD), { status: 200 }); };
  await builder('0x' + 'a'.repeat(40), { cache: null, fetcher: spy });
  assert.equal(sent.get('x-hey-integration'), 'auspex/1');
});
