#!/usr/bin/env node
// Seal rewards, by hand. The worker only records what is owed; a person pays it from the team wallet and records it.
//   node scripts/reward.mjs list               pending and paid rewards with the wallet to pay
//   node scripts/reward.mjs paid <commit> <tx> mark a reward paid after checking the transaction on Robinhood Chain
//   node scripts/reward.mjs void <commit> <why>
//   node scripts/reward.mjs cup-paid <place> <tx>  First Find Cup: record the payment for place 1, 2 or 3 (see /v1/cup)
import { execFileSync } from 'node:child_process';

const d1 = (sql) => JSON.parse(execFileSync('npx', ['wrangler', 'd1', 'execute', 'auspex', '--remote', '--json', '--command', sql], { encoding: 'utf8' }))[0].results;
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const [cmd, a, b] = process.argv.slice(2);
// A payment is recorded only for a reward that shows "pending" and a cup place that shows "owed": claimed, 48 h over.
const live = (path) => fetch(`https://auspexagent.com${path}`).then((x) => x.json());
const must = (have, want) => { if (have !== want) { console.error(`Not recorded: the site shows "${have ?? 'nothing'}", and this needs "${want}".`); process.exit(1); } };
const rewards = async () => Object.fromEntries((await live('/v1/seals/leaders')).rewards.list.map((r) => [r.commit_hash, r.status]));

if (cmd === 'list') {
  const shown = await rewards();
  for (const r of d1("SELECT r.commit_hash, r.ref, r.amount, r.status, r.tx_hash, r.created_at, a.address FROM rewards r JOIN accounts a ON a.id = r.account_id ORDER BY r.created_at")) {
    console.log(`${(shown[r.commit_hash] ?? r.status).padEnd(9)} ${r.amount} AUSPEX → ${r.address}  ${r.ref}  seal ${r.commit_hash.slice(0, 12)}  ${r.tx_hash ?? ''}`);
  }
} else if (cmd === 'paid' && /^[0-9a-f]{64}$/.test(a ?? '') && /^0x[0-9a-fA-F]{64}$/.test(b ?? '')) {
  must((await rewards())[a], 'pending');
  const r = await fetch('https://robinhood.drpc.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [b] }) }).then((x) => x.json());
  if (r.result?.status !== '0x1') { console.error('That transaction is not mined and successful on Robinhood Chain.'); process.exit(1); }
  d1(`UPDATE rewards SET status = 'paid', paid_at = ${q(new Date().toISOString())}, tx_hash = ${q(b.toLowerCase())} WHERE commit_hash = ${q(a)} AND status = 'pending'`);
  console.log('marked paid');
} else if (cmd === 'void' && /^[0-9a-f]{64}$/.test(a ?? '')) {
  d1(`UPDATE rewards SET status = 'void', note = ${q(b || 'voided by hand')} WHERE commit_hash = ${q(a)} AND status = 'pending'`);
  console.log('voided');
} else if (cmd === 'cup-paid' && /^[1-3]$/.test(a ?? '') && /^0x[0-9a-fA-F]{64}$/.test(b ?? '')) {
  must((await live('/v1/cup')).places.find((p) => p.place === Number(a))?.status, 'owed');
  const r = await fetch('https://robinhood.drpc.org', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [b] }) }).then((x) => x.json());
  if (r.result?.status !== '0x1') { console.error('That transaction is not mined and successful on Robinhood Chain.'); process.exit(1); }
  d1(`INSERT OR REPLACE INTO meta (k, v) VALUES (${q(`cup:first-find-cup-1:${a}`)}, ${q(b.toLowerCase())})`);
  console.log(`place ${a} marked paid`);
} else {
  console.log('usage: list | paid <commit> <tx> | void <commit> <why> | cup-paid <place> <tx>');
}
