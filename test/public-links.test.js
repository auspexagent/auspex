import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../public/', import.meta.url);
const pages = readdirSync(dir).filter((f) => f.endsWith('.html'));
// Paths the Worker answers itself (worker/index.js), not files in public/.
const served = (p) => p === '/mcp' || p === '/feed.xml' || p === '/x402' || p.startsWith('/x402/') || p === '/v1' || p.startsWith('/v1/') || p === '/.well-known/auspex.json' || p === '/.well-known/auspex-pq.json';

// A header or footer link to a page that does not exist is a broken promise; so is a #fragment nothing carries.
test('every internal link in public/*.html has a destination', () => {
  const ids = Object.fromEntries(pages.map((f) => [f, new Set([...readFileSync(new URL(f, dir), 'utf8').matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))]));
  for (const f of pages) {
    const html = readFileSync(new URL(f, dir), 'utf8');
    for (const [, href] of html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
      if (!href.startsWith('/') && !href.startsWith('#')) continue;
      const [path, frag] = href.split('#');
      const clean = path.split('?')[0];
      if (served(clean)) continue;
      const file = clean === '' ? f : clean === '/' ? 'index.html' : existsSync(new URL(`.${clean}.html`, dir)) ? `${clean.slice(1)}.html` : null;
      assert.ok(file || existsSync(new URL(`.${clean}`, dir)), `${f}: ${href} has no page or file`);
      // Lists filled by a script get their ids at run time; only check fragments on pages that declare them in HTML.
      if (frag && file && !ids[file].has(frag)) assert.fail(`${f}: ${href} points at an id ${file} does not have`);
    }
  }
});

test('every page links the same stylesheet version', () => {
  const versions = new Set(pages.map((f) => readFileSync(new URL(f, dir), 'utf8').match(/styles\.css\?v=(\d+)/)?.[1]));
  assert.equal(versions.size, 1, `stylesheet versions differ: ${[...versions].join(', ')}`);
});
