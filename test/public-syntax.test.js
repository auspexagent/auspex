import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

// A syntax error in a page script breaks the whole page; catch it before deploy.
test('every script in public/ parses', () => {
  for (const f of readdirSync(new URL('../public/', import.meta.url)).filter((x) => x.endsWith('.js'))) {
    assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', `public/${f}`], { stdio: 'pipe' }), f);
  }
});
