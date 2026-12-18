#!/usr/bin/env node
// auspex: the Auspex API from a terminal. Set AUSPEX_KEY for an account's full reach; without it you read the visitor window.
import { Auspex, AuspexError } from './index.js';

const HELP = `auspex: public signs on Robinhood Chain, each with its source link

  auspex signs [--kind K[,K]] [--symbol SYM] [--limit N]   newest signs
  auspex token SYM                                         one token, every sign in order
  auspex week [YYYY-Www]                                   listing watch for a week
  auspex prs [open|merged|closed|all]                      BitGo pull requests for Robinhood Chain tokens
  auspex gaps                                              coverage gaps, compact
  auspex status                                            when each source was last read
  auspex follow [--kind K] [--symbol SYM] [--every SEC]    print new signs as they are recorded

  --json        raw JSON (one object per line for follow)
  AUSPEX_KEY    API key from https://auspexagent.com/account (free)

Kinds: proposed registry ofc oracle trading_contract listing contract check lock
A sign is a public record, not a prediction.`;

const args = process.argv.slice(2);
const flags = {};
const pos = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--json' || a === '-h' || a === '--help') flags[a.replace(/^-+/, '')] = true;
  else if (a.startsWith('--')) flags[a.slice(2)] = args[++i];
  else pos.push(a);
}
const [cmd, arg] = pos;
const out = (x) => process.stdout.write(`${typeof x === 'string' ? x : JSON.stringify(x, null, 2)}\n`);
const time = (iso) => (iso ? iso.slice(0, 16).replace('T', ' ') : '—');
const line = (s) => `${time(s.at)}  ${s.kind.padEnd(16)} ${(s.symbol ?? '').padEnd(9)} ${s.note ?? ''}\n${' '.repeat(18)}${s.source_url}`;

async function main() {
  if (!cmd || flags.h || flags.help || cmd === 'help') return out(HELP);
  const api = new Auspex({ key: process.env.AUSPEX_KEY });
  const json = flags.json;
  switch (cmd) {
    case 'signs': {
      const r = await api.signs({ kind: flags.kind, symbol: flags.symbol, limit: flags.limit });
      return out(json ? r : r.map(line).join('\n') || 'No signs.');
    }
    case 'token': {
      if (!arg) throw new Error('usage: auspex token SYM');
      const r = await api.token(arg);
      if (json) return out(r);
      const t = r.token;
      out(`${t ? `${t.symbol}  ${t.name ?? ''}  ${t.kind}  ${t.address ?? ''}` : arg.toUpperCase()}${r.feed ? `\nChainlink feed: ${r.feed.name}` : ''}${r.contract_check ? `\nContract check: ${r.contract_check.headline ?? r.contract_check.status} (not an audit)` : ''}`);
      return out(r.signs.length ? r.signs.map(line).join('\n') : 'No signs yet.');
    }
    case 'week': {
      const r = await api.week(arg);
      if (json) return out(r);
      out(`${r.week}  ${time(r.from)} to ${time(r.to)} UTC${r.running ? ', running' : ''}\n${r.summary}\n`);
      if (r.path.length) out(r.path.map(line).join('\n'));
      if (r.pull_requests.length) out(`\nPull requests:\n${r.pull_requests.map((p) => `  #${p.pr} ${p.merged_at ? 'merged' : p.state}  ${p.symbols.join(' ')}  ${p.url}`).join('\n')}`);
      if (r.around.length) out(`\nAround tokens on record:\n${r.around.map(line).join('\n')}`);
      return out(`\nHoodLock records: ${r.locks.count}.  Earlier week: auspex week ${r.prev}`);
    }
    case 'prs': {
      const r = await api.proposals(arg || 'open');
      return out(json ? r : r.map((p) => `#${p.pr}  ${p.state.padEnd(6)}  ${p.symbols.join(' ').padEnd(14)} ${p.title}\n        ${p.url}`).join('\n') || 'None.');
    }
    case 'gaps': {
      const r = await api.gaps();
      return out(json ? r : `Read at ${time(r.read_at)} UTC\n${Object.entries(r.counts).map(([k, v]) => `  ${k.padEnd(26)} ${v}`).join('\n')}`);
    }
    case 'status': {
      const r = await api.status();
      return out(json ? r : `${r.ok ? 'All sources ok' : 'A source failed'}, last read ${time(r.last_poll)} UTC\n${r.sources.map((s) => `  ${s.name.padEnd(17)} ${s.ok ? 'ok' : `error: ${s.err}`}`).join('\n')}`);
    }
    case 'follow': {
      const every = Math.max(Number(flags.every) || 60, 15) * 1000;
      const ctl = new AbortController();
      process.on('SIGINT', () => ctl.abort());
      if (!json) process.stderr.write(`Waiting for new signs (checks every ${every / 1000} s, sources are read every 15 min). Ctrl+C to stop.\n`);
      for await (const s of api.follow({ kind: flags.kind, symbol: flags.symbol, interval: every, signal: ctl.signal })) {
        process.stdout.write(json ? `${JSON.stringify(s)}\n` : `${line(s)}\n`);
      }
      return;
    }
    default:
      throw new Error(`unknown command: ${cmd}. Run auspex --help`);
  }
}

main().catch((e) => {
  process.stderr.write(`${e instanceof AuspexError ? `Auspex: ${e.message}` : e.message}\n`);
  process.exit(1);
});
