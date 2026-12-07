# Changelog

Dates are UTC.

## 0.4.0 (2026-12-07)

- `/private`: private ask and private swap on OffRouter's stack.
- Private ask: `GET`/`POST /v1/ask`. Questions are encrypted in the browser to a model whose Intel TDX attestation was checked with the browser's own nonce; the Worker only forwards ciphertext and refuses plain text. Models tried in order: `gemma-4-31b` (E2EE v2), `locksley-27b` (E2EE v3, X-Wing), `gpt-oss-120b` (E2EE v2). Rate limits count only calls OffRouter served or refused, not its outages.
- Answers are told to use only the records, list each one with its UTC time and source link, and decline buy, sell or hold questions. Links in answers are built as DOM nodes; no HTML from a model is parsed.
- Private swap: ETH with USDG or OFFROUTER through PrivateSwap v2; `vendor/swap.js` rebuilds the EIP-712 order hash and refuses a quote that differs before the wallet signs.
- `public/vendor/offrouter/`: unchanged copies of OffRouter's `e2ee.js` and `verify.js`, hashes in `SOURCE.md`.
- Migrations `0009_asks.sql`, `0010_asks_model.sql`.

## 0.3.0 (2026-12-06)

- Paid calls over x402 v2 (`exact`, USDG on Robinhood Chain, Elsa facilitator): `/x402/brief/{symbol}` ($0.01), one token in one call signed with ML-DSA-65, and `/x402/export` ($0.05), up to 1000 signs. `/x402` lists them. The `/v1` API stays free.
- Settlement only after the answer is built; refused payments, unknown tokens and failed settlements charge nothing and free the nonce. Each nonce is locked in D1 so one signature pays for one call.
- `scripts/x402-pay.mjs` (pay from the command line) and `scripts/verify-brief.mjs` (check a brief's hash and signature against `/v1/pq`).
- Migration `0008_x402.sql`: `x402_nonces`, `payments`.

## 0.2.0 (2026-12-06)

- New signs: open BitGo pull requests (`proposed`), BitGo's OFC list (`ofc`), contract changes on registry tokens (`contract`), and the first time trading contract `0x51C7…2a7F` holds a registry token (`trading_contract`).
- Fix: registry entries whose names are written in double quotes (KSS, MCD, M, WEN, DPZ) were skipped; they are now read, dated by the commit that added them.
- History for pull requests and the OFC list built from BitGo's public history (`scripts/backfill-sources.mjs`).
- `/v1/leads`: measured time between signs. `/v1/proposals`, `/v1/status` (health per source).
- Alerts: `POST /v1/watch` webhooks (HMAC-SHA256 signed; Discord and Slack formats), `/feed.xml` Atom feed.
- MCP server at `/mcp` (Streamable HTTP) with seven read-only tools.
- `/v1/signs` takes several kinds, `symbol` and `since_id`.

## 0.1.0 (2026-12-06)

First public release of the code running at auspexagent.com.

- Registry and Chainlink feed poll every 15 minutes; listings added from public reports.
- Sealed signs: seal a hash, reveal later; the agent checks whether the public record exists and marks the earliest true seal.
- Verdicts signed with ML-DSA-65 (FIPS 204); hourly anchors signed with ML-DSA-65 and SLH-DSA-SHA2-128s (FIPS 205) and written to Robinhood Chain.
- Optional finder keys (ML-DSA-65, made in the browser).
- Independent verifier `scripts/verify-pq.mjs` and in-browser checks on /quantum.
- `worker/merkle.js` split out of the anchor code; 23 unit tests in CI.
- JSON API, documented at /docs.
