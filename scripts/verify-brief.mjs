// Checks a paid Auspex brief without trusting the server that sent it:
//   node scripts/verify-brief.mjs brief.json
// 1. sha256 of JSON.stringify(brief) must equal body_sha256 in the signed text;
// 2. the ML-DSA-65 signature must verify against the public key published at /v1/pq.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

const file = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const { brief, signature } = file;
const hexb = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const bodySha = createHash('sha256').update(JSON.stringify(brief)).digest('hex');
const lines = Object.fromEntries(signature.text.split('\n').slice(1).map((l) => l.split('=')));
const keyUrl = process.env.AUSPEX_URL ? `${process.env.AUSPEX_URL}/v1/pq` : signature.key;
const keys = await (await fetch(keyUrl)).json();
const pk = keys.ml_dsa_65.public_key;
const checks = {
  body_sha256: bodySha === lines.body_sha256 && bodySha === signature.body_sha256,
  symbol: lines.symbol === brief.symbol,
  ml_dsa_65: ml_dsa65.verify(hexb(signature.sig), new TextEncoder().encode(signature.text), hexb(pk)),
};
console.log(JSON.stringify({ symbol: brief.symbol, signed_at: lines.signed_at, key: keyUrl, checks }, null, 2));
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
