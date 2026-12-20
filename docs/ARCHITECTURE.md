# Architecture

Auspex is one Cloudflare Worker with a D1 (SQLite) database and static assets. It has no other server.

```mermaid
flowchart LR
  subgraph sources[Public sources]
    B[BitGo/BitGoJS<br/>pull requests, hoodethTokens.ts,<br/>ofcHoodethTokens.ts]
    C[Chainlink feed list]
    K[Robinhood Chain state<br/>proxy slots, paused, balances]
    R[Public listing reports]
  end
  subgraph worker[Cloudflare Worker]
    P[poll<br/>worker/sources.js<br/>every 15 min]
    W[watch / mcp / leads]
    X[x402<br/>worker/x402.js]
    S[seal / reveal<br/>worker/seals.js]
    A[anchor<br/>worker/anchor.js]
    Q[worker/pq.js<br/>ML-DSA-65 + SLH-DSA]
    M[worker/merkle.js]
  end
  D[(D1)]
  RH[Robinhood Chain<br/>chain 4663]
  V[verify-pq.mjs<br/>or the browser]

  B --> P
  C --> P
  K --> P
  R -->|added by hand| D
  P --> D
  D --> W
  D --> X
  X --> Q
  X <-->|verify, settle| F[x402 facilitator]
  F -->|USDG transfer| RH
  S --> D
  S --> Q
  A --> M
  A --> Q
  A -->|0-value tx, 103 bytes of data| RH
  D --> V
  RH --> V
```

## The cron (every 15 minutes)

`worker/index.js` `scheduled()` runs these steps in order:

1. **poll** (`worker/sources.js`): each source runs on its own and records its health in `meta` (`src:<name>`), so one failing source never stops the others; `/v1/status` reads it.
   - `registry`: the latest commit touching `hoodethTokens.ts`. If its sha changed, the file is parsed (`worker/parse.js`) and new tokens become `registry` signs.
   - `ofc`: the same for `ofcHoodethTokens.ts`, as `ofc` signs.
   - `proposals`: open pull requests to BitGoJS, picked by title and by search, whose files are read only when the head commit changed. Entries added to `hoodethTokens.ts` become `proposed` signs; tracked pull requests that close get their merged or closed time.
   - `feeds`: the Chainlink feed list; new Robinhood Chain feeds become `oracle` signs.
   - `contracts`: `paused()` of every registry token and `implementation()` of every beacon in one Multicall3 call, plus the EIP-1967 slots of 20 tokens per poll. Changes become `contract` signs. The first read is the baseline.
   - `trading_contract`: `balanceOf(0x51C7…2a7F)` for every registry token in one multicall; the first non-zero balance after the baseline becomes a `trading_contract` sign.
   Then new signs are delivered to webhook watches (`worker/watch.js`).
2. **seals.recheck**: seals whose verdict was `review` (a source did not answer) are checked again.
3. **anchor.run**: confirms sent anchors, retries unsent ones, and at most once an hour folds new seal commits, verdict hashes and signs into a new anchor.
4. **signsOnchain.run**: writes the root over the signs of each confirmed anchor to the `AuspexSigns` contract, which checks one sign per call. Seals are left out of that root, because a visitor chooses a seal's 32 bytes.

## Sealed signs

| Step | Where | What is stored |
| --- | --- | --- |
| Seal | browser, then `POST /v1/seal` | only `commit = sha256(body + ":" + salt)`; the body and salt stay in the browser |
| Reveal | `POST /v1/reveal` | the body and salt; the Worker recomputes the commit and checks the proof link (`proofOf`, then `check`) |
| Verdict | `signVerdict` in `worker/seals.js` | an `AUSPEX-PQ1 verdict` statement signed with ML-DSA-65; a changed verdict gets a new row, old rows stay |
| Anchor | `worker/anchor.js` | seal commits, then verdict hashes, as leaves of one Merkle root |

A seal is rate-limited to 20 per hour per hashed IP. The IP itself is never stored.

## Post-quantum signing

All signing code is in `worker/pq.js` and uses `@noble/post-quantum`:

- `PQ_SEED` (32 bytes, a Worker secret) derives both key pairs: `sha256("auspex-pq/ml-dsa-65/" || seed)` for ML-DSA-65 and the first 48 bytes of `sha512("auspex-pq/slh-dsa-sha2-128s/" || seed)` for SLH-DSA-SHA2-128s.
- Verdicts: ML-DSA-65 only, signed during the reveal request.
- Anchors: ML-DSA-65 and SLH-DSA. SLH-DSA signing takes about 1.4 s, so it only runs in the cron.
- Statements are plain UTF-8 lines starting with `AUSPEX-PQ1`, signed as they are. The formats are `verdictText` and `anchorText`.
- Finder keys are ML-DSA-65 key pairs made in the finder's browser. The reveal signs `AUSPEX-PQ1 reveal\ncommit=<commit>`.

## The anchor transaction

A 0-value transaction from the anchor wallet to itself on Robinhood Chain. Its data is 103 bytes:

```
0x41555350455832   "AUSPEX2" (7 bytes)
root               sha256 Merkle root (32)
sigs_hash          sha256(ML-DSA-65 signature || SLH-DSA signature) (32)
key_fp             sha256(ML-DSA-65 public key || SLH-DSA public key) (32)
```

The transaction itself is ECDSA, like every transaction on the chain. The post-quantum part is what the data commits to.

## Three independent checkers

| Checker | Runs in | Shares code with the Worker? |
| --- | --- | --- |
| `scripts/verify-pq.mjs` | Node | no: `@noble/post-quantum` and `node:crypto`, plus `public/signcall.js` to ask the `AuspexSigns` contract |
| `public/quantum.js` + `public/vendor/pq.js` | the browser | no: `crypto.subtle` and the bundled noble verifier |
| `test/merkle.test.js` | CI | checks `worker/merkle.js` against a `node:crypto` tree |

CI runs the unit tests on every push and pull request, and every six hours checks the newest live anchor against Robinhood Chain.

## Database

`migrations/` holds the schema: `tokens`, `feeds`, `signs`, `meta`, `seals`, `verdicts`, `finders`, `anchors`. `0002_seed.sql` is generated by `scripts/backfill.mjs` from BitGo's public commit history (`scripts/bitgo-commits.tsv`).

## Paid calls (x402)

`/x402/brief/{symbol}` and `/x402/export` answer `402` with a quote until the request carries `PAYMENT-SIGNATURE`: an EIP-3009 `transferWithAuthorization` of USDG on Robinhood Chain for exactly the quoted amount to the payTo address. The order of a paid call:

1. Read the header and compare it with the quote (network, asset, amount, recipient, expiry).
2. Claim the nonce in `x402_nonces`. A second request with the same signature stops here.
3. Ask the facilitator to verify. If it says no, free the nonce and answer `402`.
4. Build the answer. A brief is signed with ML-DSA-65 over `AUSPEX-PQ1 brief`, the symbol, the SHA-256 of `JSON.stringify(brief)` and the time. Anything but `200` frees the nonce and is not charged.
5. Ask the facilitator to settle; it sends the transfer and pays the gas. Only then does the answer go out, with the transaction hash in `payment` and `PAYMENT-RESPONSE`, and a row in `payments`.

