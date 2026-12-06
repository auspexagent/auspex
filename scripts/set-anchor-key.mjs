// Creates the anchor wallet for Sealed Signs v1 and stores its key as the Worker secret ANCHOR_KEY.
// The key never touches the screen or disk: it is generated in memory and piped straight into wrangler.
// Run it yourself from the auspex folder:  node scripts/set-anchor-key.mjs
// Then send a little ETH on Robinhood Chain (chain 4663) to the printed address for gas.
// https://auspexagent.com/v1/anchors shows the address once the secret is live.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { privateKeyToAccount } from 'viem/accounts';

const key = `0x${randomBytes(32).toString('hex')}`;
const address = privateKeyToAccount(key).address;
const r = spawnSync('npx', ['wrangler', 'secret', 'put', 'ANCHOR_KEY'], { input: key, stdio: ['pipe', 'inherit', 'inherit'] });
if (r.status !== 0) {
  console.error('wrangler secret put failed; nothing was changed.');
  process.exit(1);
}
console.log(`ANCHOR_KEY set. Anchor wallet: ${address}`);
console.log('Fund it with a small amount of ETH on Robinhood Chain for gas. Each anchor is one 0-value transaction an hour at most, only when there are new seals.');
