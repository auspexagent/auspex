# Sign watcher

A small agent built on the Auspex MCP server. It watches the public signs on Robinhood Chain and tells you about a new one only after it has checked that sign itself.

One file, no dependencies, Node 20 or newer.

```bash
node watch.mjs            # checks every 15 minutes
node watch.mjs --once     # one pass, then exit (cron, CI)
```

The first run marks the signs already on the board as seen. From then on, only new ones are reported.

## What it checks before it reports a sign

For every new sign it reads `/v1/signs/<id>/proof` and recomputes, with its own code:

1. **Leaf.** The leaf is sha256 of the sign's `AUSPEX-SIGN1` text, and that text names the same source link.
2. **Proof.** The Merkle proof folds the leaf up to the anchor root. Pairs are sorted before hashing, the same rule as `worker/merkle.js`.
3. **Chain.** The anchor transaction on Robinhood Chain was sent to the AuspexAnchors contract and carries that root. It reads the transaction from a public RPC, not from Auspex.

Anchors are written within the hour. A sign that is not anchored yet is held, then checked again on a later pass. A sign that fails a check is logged and never reported.

## Settings

All of these are optional environment variables.

| Variable | What it does |
|---|---|
| `WATCH=CASHCAT,AAPL` | Only these tickers |
| `KINDS=registry,proposed` | Only these kinds: `registry`, `ofc`, `proposed`, `oracle`, `listing`, `contract`, `trading_contract` |
| `WEBHOOK_URL=...` | Also post each verified sign there. Discord and Slack incoming webhooks both work. |
| `AUSPEX_KEY=...` | Free API key from your Auspex account page, for full history and higher limits |
| `STATE=./seen.json` | Where seen and held sign ids are kept between runs |
| `RPC_URL=...` | Robinhood Chain RPC used for the transaction check |

## Example output

```
connected to Auspex MCP 0.6.0
2026-12-10T19:15:55.528Z UTC · DPZ · trading_contract · Trading contract 0x51c7…2a7f holds this token for the first time
  source: https://robinhoodchain.blockscout.com/token/0x999129f011665f03516186bbf1a61476bc531323?a=0x51c72848c68a965f66fa7a88855f9f7784502a7f
  verified: leaf, proof, anchor 4, tx 0x42441650…
```

## Make it yours

The MCP server has ten tools; this agent uses one, `latest_signs`. Some places to take it from here:

- Call `token` for the full timeline of a ticker when a new sign lands for it.
- Call `open_proposals` to watch BitGo pull requests before they merge.
- Call `call_merge` with your API key to seal your own merge call. This writes a record, so do it on purpose, not on every pass.

A sign is a public record with its source, not a prediction. Nothing here trades, signs a transaction or moves funds.
