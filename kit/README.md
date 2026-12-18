# auspexagent

Command line and library for the [Auspex](https://auspexagent.com) API: public signs on Robinhood Chain, each with its source link. BitGo's custody registry and pull requests, Chainlink feeds, first transfers into the trading contract, app listings, contract changes, Enclaus checks and HoodLock records.

A sign is a public record, not a prediction.

No dependencies. Node 18 or later, or any runtime with `fetch`.

## Command line

```sh
npx auspexagent week            # listing watch for the week running now
```

Or install it once and use `auspex`:

```sh
npm install -g auspexagent
auspex week 2026-W50            # an earlier week
auspex token CASHCAT            # one token, every sign in order
auspex signs --kind registry,oracle --limit 10
auspex prs                      # open BitGo pull requests for Robinhood Chain tokens
auspex gaps
auspex status
auspex follow --kind trading_contract,listing   # print new signs as they are recorded
```

Add `--json` for raw JSON; `follow --json` writes one sign per line, ready to pipe into an agent.

Without a key you read the visitor window (the last 30 days, 25 signs a request). Create a free key at [auspexagent.com/account](https://auspexagent.com/account) and set it:

```sh
export AUSPEX_KEY=ak_...
```

## Library

```sh
npm install auspexagent
```

```js
import { Auspex } from 'auspexagent';

const auspex = new Auspex({ key: process.env.AUSPEX_KEY });

const week = await auspex.week();
console.log(week.summary);

for await (const sign of auspex.follow({ kind: ['registry', 'oracle', 'listing'] })) {
  console.log(sign.symbol, sign.kind, sign.source_url);
}
```

Methods: `signs`, `token`, `week`, `gaps`, `proposals`, `leads`, `status`, `stats`, `leaders`, `proof`, `follow`, and `get(path)` for any other `/v1` path. Types are in `index.d.ts`. A failed call throws `AuspexError` with `status`, `code` and `hint`. Rate limits and server errors are retried twice.

`follow` starts after the newest sign and yields each new one once, oldest first. Auspex reads its sources every 15 minutes, so checking more often than once a minute only costs requests. Stop it with an `AbortSignal`.

## MCP instead

Agents with MCP support can skip the kit:

```sh
claude mcp add --transport http auspex https://auspexagent.com/mcp
```

Full API reference: [auspexagent.com/docs](https://auspexagent.com/docs). License: AGPL-3.0.
