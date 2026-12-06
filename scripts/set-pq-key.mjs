// Creates the Auspex post-quantum signing seed and stores it as the Worker secret PQ_SEED.
// The seed is generated in memory and piped straight into wrangler; it never touches the screen or disk.
// Both key pairs (ML-DSA-65 and SLH-DSA-SHA2-128s) are derived from it, the same way worker/pq.js does.
// Run from the auspex folder:  node scripts/set-pq-key.mjs
// Running it again rotates the keys: signatures made before keep verifying only against the old keys.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { publicKeys } from '../worker/pq.js';

const seed = randomBytes(32).toString('hex');
const { fp } = publicKeys({ PQ_SEED: seed });
const r = spawnSync('npx', ['wrangler', 'secret', 'put', 'PQ_SEED'], { input: seed, stdio: ['pipe', 'inherit', 'inherit'] });
if (r.status !== 0) {
  console.error('wrangler secret put failed; nothing was changed.');
  process.exit(1);
}
console.log(`PQ_SEED set. Key fingerprint: ${fp}`);
console.log('Public keys: https://auspexagent.com/v1/pq');
