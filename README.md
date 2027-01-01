<p align="center">
  <img src=".github/banner.png?v=3" alt="Auspex: read in public, ask in private. Signs on Robinhood Chain, each linked to its source." width="100%">
</p>

<p align="center">
  <a href="https://auspexagent.com"><b>Website</b></a> ·
  <a href="https://auspexagent.com/docs">Docs</a> ·
  <a href="https://auspexagent.com/quantum">Quantum</a> ·
  <a href="https://auspexagent.com/private">Private</a> ·
  <a href="https://auspexagent.com/roadmap">Roadmap</a> ·
  <a href="https://auspexagent.com/token">$AUSPEX</a> ·
  <a href="https://x.com/AuspexAgent">X</a>
</p>

<p align="center">
  <a href="https://github.com/auspexagent/auspex/actions/workflows/verify.yml"><img src="https://github.com/auspexagent/auspex/actions/workflows/verify.yml/badge.svg" alt="verify"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/auspexagent/auspex" alt="license"></a>
  <a href="https://robinhoodchain.blockscout.com"><img src="https://img.shields.io/badge/chain-Robinhood%20Chain%204663-8ee6ff" alt="chain"></a>
  <a href="https://auspexagent.com/quantum"><img src="https://img.shields.io/badge/signed-ML--DSA--65%20%2B%20SLH--DSA-8ee6ff" alt="post-quantum signatures"></a>
</p>

# Auspex

Auspex reads public signs on Robinhood Chain and keeps each one with the link that proves it:

- **Pull request:** an open pull request to BitGo that would add a Robinhood Chain token to `hoodethTokens.ts`.
- **Registry:** a token added to BitGo's custody registry for Robinhood Chain (`BitGo/BitGoJS`, `hoodethTokens.ts`), and its off-chain counterpart in `ofcHoodethTokens.ts`.
- **Oracle:** a price feed Chainlink added on Robinhood Chain.
- **Listing:** a registry token that Robinhood's [crypto availability page](https://robinhood.com/us/en/support/articles/coin-availability/) marks tradable in the app for the first time. Name and ticker must both match. Dated by the first read; the two listings from before this reader (CASHCAT, PONS) are dated by the announcement.
- **Contract change:** a registry token's proxy implementation or beacon changes, the token is paused or unpaused, or its owner changes or is renounced. The same reads cover token contracts outside the registry that an account added through [contract watch](https://auspexagent.com/contracts).
- **Trading contract:** contract `0x51C7…2a7F`, which held CASHCAT before its listing, holds a registry token for the first time.
- **HoodLock:** every lock, burn and vesting schedule made on [HoodLock](https://hoodlock.tech), read from HoodLock's contracts on Robinhood Chain, dated by the block it was created in and linked to HoodLock's proof page. Tokens outside the registry are named by contract address.
- **Contract check (Enclaus):** once a day, every registry token that is not a stock token goes through [Enclaus](https://enclaus.dev)'s Kestrel scanner, which deploys the verified contract on a fresh chain and tries known exploits. The result is shown on the token lookup as Enclaus returns it (no exploit found, exploit found, or could not check); a first result, or one that changes, is a sign. Not an audit.
- **Official list check (eyebrow):** once a day, every stock token's address goes to [eyebrow](https://eyebrow.cc/stock-token-check)'s stock token check, which compares the contract with Robinhood's published list. The answer is shown on the token lookup as eyebrow gives it, with a link back. Not a sign.

Every source is read every 15 minutes. `/v1/leads` measures the time between signs from the stored records. A sign is a public record, not a prediction.

**Sealed signs.** Anyone can seal a find: the browser hashes it with a random salt and only the hash reaches Auspex. On reveal the agent checks one thing, whether the public record exists, and the earliest true seal for a record is marked first.

**Post-quantum records.** Each verdict is signed with ML-DSA-65 (FIPS 204). Each hour with new signs, seals or verdicts, they go into one Merkle root (every sign is a leaf: sha256 of its `AUSPEX-SIGN1` text), signed with ML-DSA-65 and SLH-DSA-SHA2-128s (FIPS 205), and logged on Robinhood Chain through the [`AuspexAnchors`](contracts/AuspexAnchors.sol) contract. Every signature can be checked without trusting this server.

## Addresses Auspex controls

All on Robinhood Chain (4663). The same list, live, is at [`/.well-known/auspex.json`](https://auspexagent.com/.well-known/auspex.json).

| Role | Kind | Address |
| --- | --- | --- |
| Anchor signer | EOA, gas only | [`0x5CC4ad3b1DDF411313Ee59d9fDd87F570a6F531C`](https://robinhoodchain.blockscout.com/address/0x5CC4ad3b1DDF411313Ee59d9fDd87F570a6F531C) |
| Anchor log `AuspexAnchors` | contract, no owner, no funds ([source](contracts/AuspexAnchors.sol)); verified on Blockscout and [Sourcify](https://repo.sourcify.dev/4663/0x6c9B3B7922Bb79E974152c8Bb6317E7877Aaf9e1) (exact match) | [`0x6c9B3B7922Bb79E974152c8Bb6317E7877Aaf9e1`](https://robinhoodchain.blockscout.com/address/0x6c9B3B7922Bb79E974152c8Bb6317E7877Aaf9e1?tab=contract) |
| Sign verifier `AuspexSigns` | contract, only the anchor signer stores roots, no funds ([source](contracts/AuspexSigns.sol)); verified on Blockscout and [Sourcify](https://repo.sourcify.dev/4663/0x31A6d7B0ED1a9a33029b2b1509096DCc062BD171) (exact match) | [`0x31A6d7B0ED1a9a33029b2b1509096DCc062BD171`](https://robinhoodchain.blockscout.com/address/0x31A6d7B0ED1a9a33029b2b1509096DCc062BD171?tab=contract) |
| x402 payee | EOA, receives USDG for paid calls. Its code is an EIP-7702 pointer to MetaMask's `EIP7702StatelessDeleGator` ([verified](https://repo.sourcify.dev/4663/0x63c0c19a282a1b52b07dd5a65b58948a07dae32b)), not a contract Auspex deployed | [`0x9242641911A5a9c79BE5427d78258eDbfd4c9658`](https://robinhoodchain.blockscout.com/address/0x9242641911A5a9c79BE5427d78258eDbfd4c9658) |

Auspex owns no token contract. The tokens, Chainlink proxies and trading contracts in its records belong to their issuers; Auspex only reads them.

## Where the post-quantum code is

| File | What it does |
| --- | --- |
| [`worker/pq.js`](worker/pq.js) | Derives the ML-DSA-65 and SLH-DSA-SHA2-128s key pairs from `PQ_SEED`; `signMl` for verdicts, `signBoth` for anchors, `verifyFinder`; the `AUSPEX-PQ1` statement formats |
| [`worker/seals.js`](worker/seals.js) | `signVerdict`: signs each reveal's verdict and stores the statement next to the signature |
| [`worker/anchor.js`](worker/anchor.js) | Builds each hourly root from signs, seals and verdicts, signs it with both schemes and calls `anchor(id, root, sigs_hash, key_fp)` on Robinhood Chain |
| [`contracts/AuspexAnchors.sol`](contracts/AuspexAnchors.sol) | The on-chain log: one `Anchored` event per anchor; no owner, no storage, no funds |
| [`contracts/AuspexSigns.sol`](contracts/AuspexSigns.sol) | The on-chain sign check: one root over the signs of each anchor, `verify(anchorId, text, proof)` |
| [`scripts/verify-pq.mjs`](scripts/verify-pq.mjs) | Checks all of it from the public API and the chain, sharing no code with the Worker |
| [`test/pq.test.js`](test/pq.test.js) | Signs and verifies with a test seed, including tampered statements and wrong keys |

How the parts fit: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Check it yourself

```sh
npm ci
node scripts/verify-pq.mjs anchor 2      # 926 signs in one root, on Robinhood Chain
node scripts/verify-pq.mjs sign 1229      # one sign: its text, leaf and path to anchor 2
node scripts/verify-pq.mjs seal 7a6516cbe8dd9755e22952f4a6dc77181ac7f6c201db6700fe77ae0bd148874c
```

`verify-pq.mjs` uses only `@noble/post-quantum` and `node:crypto`, none of the Worker code. It rebuilds the Merkle root, checks both signatures against the published keys and compares the anchor data with the Robinhood Chain transaction. The same checks run in the browser under the verify buttons on [/quantum](https://auspexagent.com/quantum).

## API

JSON at `https://auspexagent.com/v1`, free. Two extras are paid per call over x402 (below). Full reference: [auspexagent.com/docs](https://auspexagent.com/docs).

**Access.** The site, the API, the Atom feed and MCP follow the same rules:

| Level | Reads | Per day |
| --- | --- | --- |
| Visitor (no key) | Signs from the last 30 days, any token, open pull requests, lead-time medians, coverage, stats, status, seals, anchors, keys | 60 requests a minute per IP; no private questions, no watches |
| Free account | Full history, every proposal state, per-token lead times | 5 private questions, 2,000 API requests, 3 watches |
| Holder: 1,000,000 $AUSPEX (large holder: 10,000,000) in the signed-in wallet | The same; balance of [`0x5f16…f85a`](https://robinhoodchain.blockscout.com/token/0x5f1637c4ad068f4ac79c20935f882f63bab9f85a) read from Robinhood Chain every 10 minutes, nothing locked | 25 / 20,000 / 10 (large holders 100 / 100,000 / 25) |

An account is a wallet address. Sign in at [auspexagent.com/account](https://auspexagent.com/account) with one EIP-4361 signature (chain 4663; EIP-1271 wallets too): no gas, no email. The session is an HttpOnly cookie; API keys (`ak_…`, up to 3) are made there and sent as `Authorization: Bearer <key>` or `X-API-Key` (or `?key=` on GET, for clients that can only fetch a URL). Sessions and keys are stored as SHA-256 hashes only. Code: [`worker/account.js`](worker/account.js), tests in [`test/account.test.js`](test/account.test.js).

| Endpoint | What |
| --- | --- |
| `GET /v1/signs?kind=&limit=&before=` | Signs, newest first |
| `GET /v1/tokens/{symbol}` | One token, its feed and every sign in order |
| `GET /v1/proposals` | BitGo pull requests that add Robinhood Chain tokens |
| `GET /v1/leads` | Measured time between signs, per token and as medians |
| `GET /v1/gaps` | Registry stock tokens without a Chainlink feed, and the reverse |
| `GET /v1/week?week=YYYY-Www` | Listing watch: one UTC week of signs on the path to an app listing, with a one-sentence summary. Page at [/week](https://auspexagent.com/week) |
| `GET /v1/contracts`, `POST /v1/contracts` | Contract watch: token contracts outside BitGo's registry that Auspex reads every 15 minutes; an account adds one by address. Page at [/contracts](https://auspexagent.com/contracts) |
| `GET /v1/status` | When each source was last read, and the last error |
| `GET · POST /v1/me/alerts`, `DELETE /v1/me/alerts/{id}`, `POST /v1/me/alerts/{id}/test` | Telegram and email alerts of the signed-in account (session only). A channel answers `channel_off` until it is configured on the deployment |
| `POST /v1/watch` · `/feed.xml` | Webhook alerts (HMAC-signed, or Discord/Slack) and an Atom feed |
| `GET /v1/stream?kind=&symbol=&since_id=` | New signs as Server-Sent Events over one connection (account needed); resumes from `Last-Event-ID` |
| `POST /mcp` | MCP server over Streamable HTTP: `claude mcp add --transport http auspex https://auspexagent.com/mcp`. Example agents: [`examples/sign-watcher`](examples/sign-watcher), [`examples/deepseek-agent`](examples/deepseek-agent) |
| `GET /v1/stats` · `/v1/sky` · `/v1/head` | Counts, one point per token, the latest block |
| `POST /v1/seal` · `POST /v1/reveal` | Seal a find, then open it |
| `GET /v1/seals` · `/v1/seals/{commit}` · `/v1/finders/{fp}` | Seals with their signed verdicts and Merkle proofs |
| `GET /v1/anchors` · `/v1/anchors/{id}` | Hourly anchors, leaves and both signatures |
| `GET /v1/pq` · `/.well-known/auspex-pq.json` | The post-quantum public keys |
| `GET /v1/auth/nonce` · `POST /v1/auth/verify` · `GET /v1/me` | Sign in with a wallet; your level, limits, watchlist and API keys |
| `GET` · `POST /v1/ask` | Private ask: forwards an end-to-end encrypted question to an OffRouter enclave model (below) |

### Private ask and swap (OffRouter)

`/private` asks about the records through [OffRouter](https://offrouter.org)'s private models and swaps through OffRouter's Private Swap on Robinhood Chain.

- **Ask.** The browser fetches the model's attestation with its own nonce, checks the Intel TDX quote, encrypts the question and the records it needs, and posts ciphertext to `POST /v1/ask`. The Worker refuses plain text, adds the OffRouter key and forwards. Models in order: `gemma-4-31b` (E2EE v2), `locksley-27b` (E2EE v3, X-Wing key exchange, OffRouter's own enclave), `gpt-oss-120b` (E2EE v2); the page moves to the next one when OffRouter answers `502`. The answer is decrypted in the browser only if it came back encrypted, and carries an enclave-signed receipt.
- **Swap.** The page rebuilds the EIP-712 order hash from what you typed and refuses OffRouter's quote if it differs, before your wallet is asked to sign. Auspex never holds funds or keys.
- `public/vendor/offrouter/` holds unchanged copies of OffRouter's `e2ee.js` and `verify.js` (its assets send no CORS headers); `SOURCE.md` lists their sources and SHA-256.

### Paid calls (x402)

x402 v2, scheme `exact`, USDG on Robinhood Chain (`eip155:4663`), paid to `0x9242641911A5a9c79BE5427d78258eDbfd4c9658`. No key, no account. A call without payment returns `402` with the quote (body and `PAYMENT-REQUIRED` header). The facilitator is the public one at `facilitator.heyelsa.build`. Settlement happens only after the answer is built, so a refused payment or an unknown token costs nothing.

Holders pay half. The `402` lists the full price first and a half-price quote second (`extra.price: "holder"`), accepted only when the paying wallet holds at least 1,000,000 AUSPEX. The balance is read on chain before anything is verified or settled, so a wallet below the line is refused and not charged.

| Endpoint | Price | What |
| --- | --- | --- |
| `GET /x402/brief/{symbol}` | $0.01, holders $0.005 | One token in one call (entry, feed, signs, lead times, pull requests, gap, source state), signed with ML-DSA-65 |
| `GET /x402/export?since_id=&kind=&symbol=` | $0.05, holders $0.025 | Up to 1000 signs, oldest first |
| `GET /x402` | free | The paid resources and their quotes |

```sh
PAYER_KEY=0x… node scripts/x402-pay.mjs /x402/brief/CASHCAT brief.json   # pays, saves the answer
node scripts/verify-brief.mjs brief.json                                  # checks the hash and the ML-DSA-65 signature
```

## Repository

| Path | What |
| --- | --- |
| `worker/index.js` | The Cloudflare Worker: API, the 15-minute poll, Atom feed, redirects |
| `worker/sources.js` | Each source read: registry, OFC list, pull requests, Chainlink feeds, app listings, contract state, trading contract; health per source |
| `worker/hoodlock.js` | HoodLock locks, burns and vesting schedules, read from HoodLock's contracts |
| `worker/enclaus.js` | Contract checks by Enclaus (Kestrel) for project tokens, once a day, with a partner key |
| `worker/eyebrow.js` | Official list check by eyebrow for stock tokens, once a day, no key |
| `worker/parse.js` | Reads `hoodethTokens.ts`, `ofcHoodethTokens.ts`, pull request diffs and the Chainlink feed list |
| `worker/leads.js` | Time between signs from stored records |
| `worker/alerts.js` | Telegram and email alerts: one-time link or confirmation, test sign, daily limits, deliveries, /stop and unsubscribe (both delete the chat id or address) |
| `worker/watch.js` | Webhook watches: URL checks, filters, signed deliveries |
| `worker/mcp.js` | The MCP server and its tools |
| `worker/week.js` | Listing watch: ISO weeks, the signs and pull requests of one week, its summary sentence |
| `worker/contracts.js` | Contract watch: the checks a contract must pass, the first read kept as baseline, the public list |
| `worker/x402.js` | Paid calls: quotes (full and holder price), the holder balance check, payment checks, facilitator verify and settle, replay lock |
| `worker/stream.js` | `/v1/stream`: Server-Sent Events of new signs, filters, resume from the last event id |
| `worker/ask.js` | Private ask: E2EE shape checks, rate limits, forwarding ciphertext to OffRouter |
| `worker/seals.js` | Seal, reveal, the checks behind each kind, signed verdicts, finder keys |
| `worker/anchor.js` | Hourly Merkle roots and the anchor transaction on Robinhood Chain |
| `worker/signs-onchain.js` | Stores each confirmed anchor's signs root in `AuspexSigns` and builds the proofs for it |
| `worker/pq.js` | ML-DSA-65 and SLH-DSA keys from one seed, statement formats |
| `worker/merkle.js` | The sha256 Merkle tree behind each anchor: roots, inclusion proofs, folding |
| `public/` | The site: home, `/quantum`, `/private`, `/docs`; `vendor/pq.js` is the in-browser verifier, `vendor/swap.js` checks swap quotes, `vendor/offrouter/` is OffRouter's client |
| `contracts/` | `AuspexAnchors.sol` and `AuspexSigns.sol`, their standard JSON input and ABI for explorer verification, and the Foundry tests (`forge test --root contracts`) |
| `migrations/` | D1 schema and the seed built from public history |
| `scripts/` | `verify-pq.mjs`, `verify-brief.mjs`, `x402-pay.mjs`, the two seed builders, and the two key scripts |
| `kit/` | Agent kit: `cli.js` (command line), `index.js` and `index.d.ts` (library), no dependencies. See [kit/README.md](kit/README.md) |
| `examples/deepseek-agent/` | DeepSeek V4.1 Flash (hosted by quotum) on the MCP server: asks for several read-only tools in one turn, runs them together and decides go or ask per token, citing each source. One file, no dependencies |
| `examples/sign-watcher/` | A small agent on the MCP server: reports each new sign only after checking its leaf, Merkle proof and anchor transaction itself. One file, no dependencies |
| `test/` | `node --test` suites (see [Tests](#tests)): the Merkle tree, signing and verifying with a test seed, the parsers, proof links, lead times, watches, MCP, x402 payments with real EIP-3009 signatures |

## Tests

`npm test` runs 152 tests in 28 files in [`test/`](test/) with `node --test`: no network, no secrets. CI ([`verify.yml`](.github/workflows/verify.yml)) runs them on every push and every six hours, then checks the newest live anchor against Robinhood Chain with [`scripts/verify-pq.mjs`](scripts/verify-pq.mjs).

| Suite | What it checks |
|---|---|
| [`pq.test.js`](test/pq.test.js) | ML-DSA-65 and SLH-DSA signing and verifying with a test seed; tampered statements and wrong keys fail |
| [`merkle.test.js`](test/merkle.test.js) | Merkle roots and inclusion proofs; a proof does not fold a different leaf; bad input is refused |
| [`signs-onchain.test.js`](test/signs-onchain.test.js) | The sign verifier: off until it is set up, stores roots in order and only once, stops at a root that differs, leaves seals out, and the browser encodes the call as viem does |
| [`anchor-signs.test.js`](test/anchor-signs.test.js) | Sign leaves, anchor statements, and the anchor transaction data before and after the contract |
| [`seals.test.js`](test/seals.test.js) | Which proof link each kind of seal needs (BitGo commit or PR, transaction hash, feed address, http link) |
| [`cup-rule.test.js`](test/cup-rule.test.js) | Registry seals: commit in BitGo's master branch, made after the cup opened, adding a new token; later checks; claiming a cup place |
| [`finder.test.js`](test/finder.test.js) | Finder records: revealed seals only, no wallet address or private field, same 404 for closed-only and unknown ids; monthly leaderboard rounds |
| [`merge.test.js`](test/merge.test.js) | Merge calls: true only when the pull request changes the token list and merges after the seal; reward rule (pool, one-hour lead, new finds only); First Find Cup places; the `call_merge` MCP tool |
| [`public-syntax.test.js`](test/public-syntax.test.js) | Every browser script in `public/` parses, so a typo cannot reach the site |
| [`public-links.test.js`](test/public-links.test.js) | Every internal link and `#fragment` in `public/*.html` has a page, file or id behind it; every page loads the same stylesheet version |
| [`account.test.js`](test/account.test.js) | EIP-4361 sign-in: nonce reuse, wrong domain, wrong chain, expired message, forged signature; API keys |
| [`x402.test.js`](test/x402.test.js) | Paid calls with real EIP-3009 signatures; failed payments charge nothing |
| [`net.test.js`](test/net.test.js) | Upstream reads: retry on 5xx and network errors, no retry on 404, timeouts, backoff |
| [`sources.test.js`](test/sources.test.js), [`parse.test.js`](test/parse.test.js) | BitGo registry and feed parsers against fixtures |
| [`gaps.test.js`](test/gaps.test.js), [`leads.test.js`](test/leads.test.js) | Listing against registry, lead times |
| [`alerts.test.js`](test/alerts.test.js) | Telegram linking and /stop, email double opt-in and unsubscribe, sending limits, delivery cursor |
| [`watch.test.js`](test/watch.test.js), [`mcp.test.js`](test/mcp.test.js), [`ask.test.js`](test/ask.test.js), [`swap.test.js`](test/swap.test.js) | Webhook payloads and HMAC, MCP tools, the encrypted-only ask path, swap quote checks |

## Run it locally

```sh
npm ci
npm run db:local       # D1 schema and seed, local
npm run dev            # wrangler dev with the cron trigger
npm test               # unit tests, no network and no secrets needed
```

Secrets, set with `wrangler secret put` (the scripts generate them in memory and never print them):

- `PQ_SEED`: `node scripts/set-pq-key.mjs`. Both post-quantum key pairs come from it.
- `ANCHOR_KEY`: `node scripts/set-anchor-key.mjs`. The anchor wallet; it needs a little ETH on Robinhood Chain for gas.
- `OFFROUTER_KEY` (optional): a prepaid OffRouter key. Without it `/v1/ask` reports `ready: false` and refuses questions.
- `GITHUB_TOKEN` (optional, read-only): raises the GitHub API rate limit for the BitGo reads and for registry checks on reveal.

## Limits

- Wallets, the anchor transaction and every token on Robinhood Chain use ECDSA, set by the chain. The post-quantum signatures cover Auspex's own records: signs (as anchor leaves), seal commits, verdicts and anchor roots.
- No quantum computer can break ECDSA today. This is preparation, not a response to an attack.
- Contract and trading-contract signs come from chain state compared poll to poll (the free RPC serves no log ranges), so they give the block where a change was first seen, not the transaction.
- Signs are public records only. Nothing here is financial advice.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Security

Found a way to forge a verdict, change an anchored record or open someone else's seal? Report it privately: see [SECURITY.md](SECURITY.md).

## License

[AGPL-3.0](LICENSE). `public/vendor/pq.js` bundles [noble-post-quantum](https://github.com/paulmillr/noble-post-quantum) (MIT); `public/vendor/three.module.min.js` and `RoomEnvironment.js` are [three.js](https://github.com/mrdoob/three.js) (MIT).
