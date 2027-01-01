# Changelog

Dates are UTC.

## 0.14.2 (2027-01-01)

- Example agent `examples/deepseek-agent`: DeepSeek V4.1 Flash, hosted by [quotum](https://quotum.org), on the Auspex MCP server. It gets only the read-only tools as functions, asks for several in one turn (parallel tool calls), and the script runs them at the same time. For each token it reports the custody registry, the Chainlink feed and contract changes, then decides go or ask by rules written at the top of the file, with the source link of every record it uses. The model gets no wallet and no key to sign with. One file, no dependencies, Node 20 or newer; needs a quotum key, the Auspex reads need none. A busy answer from the model (503 or 429) is tried again up to three times.

## 0.14.1 (2026-12-27)

- Official list check by eyebrow on every stock token. Once a day Auspex sends each stock token's address to [eyebrow](https://eyebrow.cc/stock-token-check)'s public lookup (no key, agreed with eyebrow) and shows their answer on the token lookup as they give it: on Robinhood's published list or not, the name on chain, ISIN, pause state and any field that differs from the list, with a link back. `/v1/tokens/{symbol}` carries it as `list_check`. It is not a sign and sends no alerts. `EYEBROW_OFF=1` switches the source off (`worker/eyebrow.js`, migration `0026_eyebrow.sql`, tests in `test/eyebrow.test.js`).

## 0.14.0 (2026-12-26)

- Alerts from contract watch. Each watched token on `/contracts` has an "alert me" link to `/account?alert=<ticker>#alerts`, which fills the alert form with that ticker and the `contract` kind. Telegram and email alerts already matched watched tickers; now there is a way in from the token itself.
- Half price over x402 for holders. A `402` answer lists two quotes in `accepts`: the full price first, so a client that takes the first quote keeps working, then half (`extra.price: "holder"`): $0.005 for a brief, $0.025 for an export. The half quote is accepted only when the wallet that signs the transfer holds at least `TIER_HOLDER_MIN` (1,000,000) AUSPEX at that moment. The balance is read on chain before the payment goes to the facilitator, so a wallet below the line, or a balance that cannot be read, gets `402` and is not charged. Receipts carry `payment.price` (`full` or `holder`) and `GET /x402` lists `holder_price_usd`.
- `GET /v1/stream`: new signs as Server-Sent Events, for agents that would rather hold one connection than poll. Needs an account. Takes `kind` and `symbol` like `/v1/signs` and starts after `since_id`, the `Last-Event-ID` header or the newest sign. It checks every 20 seconds, sends a comment line in between, and after 10 minutes ends with `event: bye` and the last id (`worker/stream.js`, tests in `test/stream.test.js`).
- `/token`, `/docs`, `/alerts`, `/roadmap` and `llms.txt` describe all three; the roadmap moves holder prices and the stream from Later to Live.

## 0.13.0 (2026-12-25)

- Contract watch at `/contracts`. A signed-in account adds a token contract on Robinhood Chain that is not in BitGo's registry. Auspex reads it on the spot (`symbol`, `decimals`, `totalSupply`, EIP-1967 implementation and beacon slots, `paused()`, `owner()` and whether the owner is a wallet or a contract) and keeps that read as the baseline. From then on the 15-minute poll reads its owner and pause switch, and its proxy slots every few hours, and a change becomes a `contract` sign like any other, with alerts, feed, MCP and anchors. `POST /v1/contracts {"address":"0x…"}` and `GET /v1/contracts` (`worker/contracts.js`, tests in `test/contracts.test.js`), MCP tool `watched_contracts`, migration `0025_contract_watch.sql`.
- Refused: an address with no code or a delegated wallet, a contract that does not answer like an ERC-20 token, a symbol outside letters, digits and dots, an address already read, and a symbol already used by a registry token, a Chainlink feed or another watched contract. One token per symbol, so a copy cannot borrow a known name. Who asked is stored but never served.
- A day is one contract on a free account, two for partners, five for holders and ten for large holders; Auspex watches up to 500 contracts outside the registry for now. Watched is not a review and not a listing.
- Since 0.12.0: IXS watched by hand at its team's request (`0023_watched.sql`); owner changes and renounces recorded as contract signs for every token read (`0024_owner.sql`); `/v1/tokens/{0x address}` answers by contract address.
- The token lookup on the home page takes a contract address, and shows a watched contract's owner, proxy and pause switch now. A ticker with no record links to contract watch.
- `/token` lists contracts a day per tier; `/roadmap`, `/docs`, `llms.txt` and the sitemap name contract watch.

## 0.12.0 (2026-12-20)

- Sign verifier on chain: [`AuspexSigns`](https://robinhoodchain.blockscout.com/address/0x31A6d7B0ED1a9a33029b2b1509096DCc062BD171?tab=contract) on Robinhood Chain. `verify(uint256 anchorId, bytes text, bytes32[] proof)` returns true only if `text` is, byte for byte, a sign in that anchor. A contract or an agent can require a proven sign with one call and without the Auspex API. Only the anchor wallet can store a root, a stored root never changes, and the contract holds no funds. It has had no outside audit.
- The contract keeps a root over the signs of each anchor alone. The roots in `AuspexAnchors` also cover seal commits, 32 bytes chosen by any visitor, so a made-up sign text could be hashed, submitted as a seal and then proven against them. `test_madeUpSignSubmittedAsSeal` shows the case. Those roots stay right for what they are used for: every check on the site and in `verify-pq.mjs` starts from the sign Auspex serves.
- `worker/signs-onchain.js` stores the root of each confirmed anchor, the older ones included, and moves on only after reading a root back from the contract.
- `GET /v1/signs/{id}/proof` adds `onchain` (contract, anchor id, proof, `stored`); `/v1/anchors` adds `signs_contract`; `/.well-known/auspex.json` lists the contract. `verify-pq.mjs sign <id>` asks the contract too.
- `/quantum#onchain`: enter a sign number and the browser sends its real text and a changed one to the contract.
- Roadmap: the sign verifier moved from Next to Live, ahead of staked calls, because it holds no funds.
- Tests: `contracts/test/AuspexSigns.t.sol` (Foundry) and `test/signs-onchain.test.js`.

## 0.11.0 (2026-12-19)

- App listings are read automatically. New source `listings`: Robinhood's [crypto availability page](https://robinhood.com/us/en/support/articles/coin-availability/), every 15 minutes. A registry token the page marks tradable in the app for the first time becomes a `listing` sign, with alerts, feed, MCP and `/week` like any other. Ticker and name must both match, because tickers repeat across chains; stock tokens are skipped. Tickers already on the page at the first read are a baseline and make no sign. If the page changes shape the source reports an error instead of reading it as empty. Tests in `test/listings.test.js`.
- Added the missing PONS listing (10 Dec 2026, 15:13 UTC, dated by Robinhood's post). Listings were added by hand until now, and this one had been missed. Migration `0022_pons_listing.sql`; no alert was sent for it, since it was nine days old.
- Signs feed: a long proof label wraps in its own column; it used to run over the note beside it.
- Agent kit 0.1.1: the README on npm shows `npx auspexagent`.
- Agent kit on npm as [`auspexagent`](https://www.npmjs.com/package/auspexagent) 0.1.0: `npx auspexagent week`, or `npm install auspexagent` for the library. Later versions publish from a `kit-v*` tag through npm trusted publishing (`.github/workflows/kit-publish.yml`), with no npm token in the repository. The `bin` path is `cli.js`; npm drops a `./cli.js` path when publishing.

## 0.10.0 (2026-12-18)

- Listing watch at `/week`: one UTC week (ISO, Monday to Monday) of the signs on the way to an app listing (BitGo pull request, custody registry, OFC list, Chainlink feed, first transfer into the trading contract, app listing), the BitGo pull requests for Robinhood Chain tokens opened or merged that week, contract changes and Enclaus results, a count of HoodLock records, and one plain sentence with the counts. Earlier weeks at `/week?week=YYYY-Www`. JSON at `GET /v1/week` (`worker/week.js`, tests in `test/week.test.js`), MCP tool `listing_week`. Visitors read the weeks inside their 30-day window, like `/v1/signs`.
- Agent kit in `kit/`: a command-line client (`signs`, `token`, `week`, `prs`, `gaps`, `status`, `follow`) and a typed library over the API, with no dependencies. `follow` yields each new sign once, oldest first, and stops on an `AbortSignal`. Tests in `test/kit.test.js`.
- The MCP tool list in the docs named seven tools; it now names all twelve.
- Footer link to the listing watch on every page.

## 0.9.0 (2026-12-14)

- Finder records: every account with a revealed seal has a public page at `/finder/{id}` with each revealed call, its verdict, the lead time of a true merge call, and the anchors that hold it. Each row is checked in the browser with the same code as `/quantum` (moved to `public/verify.js`). The id is random (migration `0020_finder_record.sql`) and the wallet shows in short form. Closed seals are neither listed nor counted; an account that has revealed nothing answers 404, the same as an unknown id. The page says what the check does not cover: that a seal belongs to a wallet is Auspex's own record. JSON at `GET /v1/records/{id}`, MCP tool `finder_record`.
- Monthly leaderboard rounds: `/v1/seals/leaders?round=YYYY-MM` counts the verdicts made in one UTC month, `rounds` lists the months that have any. `/seal` opens on the current month, with all time one click away.
- The leaderboard counted every false or open seal without a record reference as none; each now counts once.
- The reveal form says before you press that a revealed seal, its link and its note are public and show on the finder page.

- First Find Cup: each won place's claim state, and the sign-in and Claim buttons, now sit directly under the prizes on `/token#cup`. They were only in the standings at the end of the section, and a signed-out winner saw no button.

## 0.8.0 (2026-12-14)

- First Find Cup places are claimed before they are paid: the winner signs in with the wallet that sealed (a sign-in from the last hour) and presses Claim on `/token#cup`, or calls `POST /v1/me/cup/claim`. The claim is open until the cup closes, or 7 days after the verdict if that is later; an unclaimed place is not paid and does not move. The three seal rewards owed to the first winner are paid with the same claim. `/v1/cup` shows `claim_by`, `claimed_at` and the states `unclaimed` and `lapsed`; `scripts/reward.mjs` records a payment only for a claimed place.
- Rule change, First Find Cup and seal reward, for registry seals made from 14 Dec 2026, 06:30 UTC: the commit must have been made after 10 Dec 2026, 00:00 UTC, and add at least one token Auspex held no registry sign for (the list at the commit is compared with the list at its parent, so renames and corrections do not count; `adds_token`, migration `0019_seal_adds_token.sql`). Earlier seals keep the rule they were made under. First place was won on 13 Dec with a commit from 29 Sep that adds no token; it keeps its place under the rule it was won by.
- A registry seal of a commit is true only when BitGo's master branch contains it. GitHub also serves commits that exist only in forks under BitGo's repository address, so the check now compares the commit with master.
- A registry seal judged on a later check, because GitHub did not answer at reveal, now records whether Auspex already had the commit. Before, it never counted as new. Migration `0018_seal_commit_at.sql`, tests in `test/cup-rule.test.js`.
- Telegram and email alerts are live (`worker/alerts.js`, migration `0017_alerts.sql`), set on the account page. On your own deployment each channel stays off, and hidden, until its bot (`scripts/set-telegram.mjs`) or sending domain (`send_email` binding and `ALERT_EMAIL`) is set up. A Telegram chat is linked with a one-time link (15 minutes, stored as a hash); an email address gets one confirmation message and nothing more until its button is pressed. `/stop`, blocking the bot, the unsubscribe link or Remove deletes the chat id or address. Alerts share the account's alert limit with webhooks.
- Webhook alerts can be filtered to HoodLock records (`lock`) and Enclaus checks (`check`). The form offered both, but the API dropped them, so ticking only those two followed every kind.
- The header no longer runs past the right edge on windows between 981 and 1060 px wide.
- Contract check by Enclaus: once a day, every registry token of kind `token` (not stock tokens) is checked by [Enclaus](https://enclaus.dev)'s Kestrel scanner, which deploys the verified contract on a fresh chain and tries known exploits. The token lookup shows it in its own box (result, exploits tried, check time, the partner limits Enclaus returns, and a link to rerun the same check), and `/v1/tokens/{symbol}` carries it as `contract_check`. Wording as Enclaus asks: never "safe" or "audited"; a contract Kestrel cannot read, or cannot set up (nothing tried), reads "could not check". New sign kind `check` for a token's first result and any result that differs. Enclaus filter on the signs feed (in All), alerts, `latest_signs`; source health `enclaus` in `/v1/status`. Partner key in secret `ENCLAUS_KEY`, at most 4 checks a poll and 150 a UTC day. Migration `0016_enclaus.sql`.
- The signs feed opens on a filter from the address: `/?feed=lock#signs`, and the address follows the filter you pick.
- New sign kind `lock`: every HoodLock lock, burn and vesting schedule on Robinhood Chain (1,210 at launch), with HoodLock's name and logo (permission given by HoodLock). New record ids come from `totalLocks()`/`totalBurns()`/`totalSchedules()`; the block each was created in is found by splitting the block range on archive state (shared reads, 300 a poll), and that block's `Locked`/`Burned`/`VestingCreated` event gives the transaction and amounts. Dated by the block, linked to `hoodlock.tech/proof/<type>/<id>`. A registry token's record joins its lookup; any other token keeps its own symbol with its contract address in the note and never joins a registry token's lookup (signs match a ticker only for oracle signs). HoodLock filter on the signs feed (not in All), alerts, `latest_signs`, `/v1/signs?kind=lock`; source health `hoodlock` in `/v1/status`.
- Seals: the link on an `other` seal is opened only when it is a public https host (the webhook rule), never through a redirect, with a 5 s cap.
- Partner tier: a signed-in wallet that holds a partner project's token, and no $AUSPEX tier, gets 10 private questions, 5,000 API requests and 5 webhook alerts a day. Partners come from `PARTNERS` in `wrangler.jsonc`; the first is Paparazzi (1,000,000 PAPA, 0.1% of supply). The balance is read from Robinhood Chain and kept for 10 minutes, like the $AUSPEX balance. Migration `0015_partner_tier.sql`.
- HEY Research Lab reads now send `x-hey-integration: auspex/1`, the integration header HEY asked for, so HEY can see and credit Auspex as a builder on its API.

## 0.7.4 (2026-12-11)

- Token lookup: project tokens (not stock tokens) now show builder context read from HEY Research Lab's public API: HEY's status, latest ship with its evidence link, ships in 30 days, credited as "Source: HEY Research Lab" with a link to the project on HEY, shown as HEY wrote it, cached 6 hours; `builder` in `/v1/tokens/{symbol}` is null when HEY has no project for the contract or does not answer within 3.5 s.
- `examples/sign-watcher`: an example agent on the MCP server. It reads new signs with `latest_signs`, recomputes each leaf from the sign text, folds the Merkle proof to the anchor root and reads the anchor transaction from a Robinhood Chain RPC before it reports anything. Signs not anchored yet are held for a later pass; a sign that fails a check is logged and not reported. Optional ticker and kind filters, Discord or Slack webhook. One file, no dependencies.

## 0.7.3 (2026-12-09)

- First Find Cup, round 1: prizes raised to 2,000,000, 1,000,000 and 500,000 AUSPEX (3,500,000 in all); the cup now closes 31 Dec 2026, 23:59 UTC.

## 0.7.2 (2026-12-09)

- `/token`: what $AUSPEX does on Auspex. Holder tiers with their daily limits, the seal reward, planned holder features and on-chain facts, with the signed-in wallet's tier.
- First Find Cup, round 1: AUSPEX prizes for the first three accounts whose first find is judged true, opening 10 Dec 2026 00:00 UTC (amounts and close as changed in 0.7.3). Same test as the seal reward, one place per account, each prize paid by hand after a 48-hour hold. Standings at `GET /v1/cup` and the MCP tool `first_find_cup`; `node scripts/reward.mjs cup-paid <place> <tx>` records a payment.
- Home: the coverage orbit keeps its place beside the lists, without the box around it.

## 0.7.1 (2026-12-09)

- `/roadmap`: what runs today as a dated list, each line linked to the page, endpoint, contract or transaction that shows it, and the plan in build order. Every plan is marked "Planned, not live" and states the public check that will move it to the first list. Six numbers under the title are read from the API on load.
- Linked from the header, the phone menu and the footer of every page, `sitemap.xml` and `llms.txt`.
- `llms.txt` and `/seal` no longer describe the old visitor delay or "bounties after launch"; both now match what the API does.
- `test/public-links.test.js`: every internal link and fragment in `public/*.html` has a destination.

## 0.7.0 (2026-12-09)

- Private ask without an account: 2 questions a day per address (40 a day for all visitors), the same encrypted path as signed-in users. Accounts keep their tier quota. `/v1/ask` now says `account_required: false` and `visitor_per_day: 2`.
- `GET /v1/signs/{id}/proof`: one sign's canonical text, its leaf and the Merkle path to its anchor. `node scripts/verify-pq.mjs sign <id>` checks it against the anchor root, both signatures and the Robinhood Chain transaction.
- `/v1/anchors` totals add `signs_recorded`, `signs_anchored` and `signs_waiting` (926 of 926 anchored at release). `/quantum` shows the line.

## 0.6.9 (2026-12-09)

- Browser reads retry: `app.js`, `quantum.js`, `private.js` and `account.js` retry GET requests and Robinhood Chain RPC reads on a timeout, a network error or 408/425/429/5xx, with exponential backoff, jitter and `Retry-After`, the same rule as `worker/net.js`. Writes (seal, reveal, swap orders, sign-in) never retry and keep no timeout.
- README lists every test file; CONTRIBUTING says how changes land.

## 0.6.8 (2026-12-09)

- Seal reward on: 1,000,000 $AUSPEX (the Holder tier) for the first true seal of a record from a signed-in account, from a pool of 10,000,000 (ten rewards), at most 5 a UTC week. A merge call must be sealed at least an hour before the merge (`lead_s`, migration `0014_seal_lead.sql`); a registry seal must name a commit Auspex had not recorded yet. `/v1/seals/leaders` shows `pool` and `pool_left`.
- Fix: a quote in a string broke `app.js` for about 15 minutes; a test now parses every script in `public/`.

## 0.6.7 (2026-12-09)

- `POST /v1/calls`: a merge call in one step (seal and reveal at once), for the browser form, scripts and agents with an API key. One call per account per pull request. MCP tool `call_merge`.
- `GET /v1/seals/leaders`: leaderboard of revealed seals per account (short wallet address): first, true, false, open; each record counted once. Shown on `/seal`. MCP tool `seal_leaders`.
- Seal rewards, off by default (`REWARD_FIRST` = 0): when set, the first true registry or merge seal for a record is owed that many $AUSPEX, capped per UTC week. Owed and paid rewards are public in `/v1/seals/leaders` with the payment transaction; `scripts/reward.mjs` marks a reward paid only after the transaction is mined. Migration `0013_rewards.sql`.

## 0.6.6 (2026-12-09)

- New seal kind `merge`: a call that an open BitGoJS pull request will merge. True only if the pull request changes the Robinhood Chain token list and merges after the seal; false if it closes unmerged or merged first; `review` while open, re-checked every 15 minutes by the cron.
- The home page lists open BitGo pull requests with a "Seal your call" link that opens `/seal` filled in.
- True seals get a card: a 1200 × 675 PNG drawn in the browser from `/v1/seals/{commit}` (verdict, first, sealed time, anchor). Nothing is uploaded.

## 0.6.5 (2026-12-09)

- `/private` runs step 1 of the private ask for every visitor, signed in or not: on page load it fetches each model's attestation from OffRouter with a fresh random nonce and checks the Intel TDX quote and key binding in the browser (gemma-4-31b, locksley-27b, gpt-oss-120b), with a "Check again" button and the served counter from `/v1/ask`. Nothing is sent to a model.

## 0.6.4 (2026-12-09)

- `/v1/anchors` adds `totals` over every confirmed anchor (anchors, seals, verdicts, signs, revealed and first seals, and the anchor holding the first seal), so the latest anchor, which may hold signs only, is not read as the whole record. `/quantum` shows the seal count with a link to that anchor's transaction.

## 0.6.3 (2026-12-09)

- Holder tiers are on. The signed-in wallet's $AUSPEX balance (`0x5f1637c4ad068f4ac79c20935f882f63bab9f85a`, read from Robinhood Chain, cached 10 minutes) sets the tier: 1,000,000 for Holder (25 private questions, 20,000 API requests a day, 10 webhook alerts), 10,000,000 for Large holder (100, 100,000, 25). Nothing is locked or moved. Set in `wrangler.jsonc` vars.

## 0.6.2 (2026-12-08)

- Upstream reads (GitHub, the Chainlink feed list, Robinhood Chain RPC) go through `worker/net.js`: a timeout per try, and retries with exponential backoff and jitter on network errors, timeouts, 429 and 5xx, honouring Retry-After. Webhook posts and transactions are not retried. Tests in `test/net.test.js`.
- SECURITY.md: audit status of each part and the trust model. README: a Tests section listing every suite.
- The wallet picker no longer ships the unused WalletConnect icon.

## 0.6.1 (2026-12-08)

- Sign in opens a wallet picker: wallets installed in the browser are found through EIP-6963 and marked Installed; MetaMask, Rabby, OKX and Rainbow are always listed, with a download link when missing, and on a phone MetaMask and OKX open this page in their own app browser. On phones the picker is a bottom sheet. Wallet icons in `public/assets/wallets/` come from RainbowKit (MIT).

## 0.6.0 (2026-12-08)

- Every public sign is now anchored. Each hour with new signs, seals or verdicts, they go into one sha256 Merkle root; a sign's leaf is sha256 of its `AUSPEX-SIGN1` text, served with the anchor at `/v1/anchors/{id}`. The root is signed with ML-DSA-65 and SLH-DSA-SHA2-128s as before, and the statement gains a `signs=` line (older anchors keep their statement).
- `contracts/AuspexAnchors.sol`: an on-chain log with one `Anchored(by, id, root, sigsHash, keyFp)` event per anchor. No owner, no storage, no funds. Anchors from 2 on call it; anchor 1 stays a self-transaction. Standard JSON input and ABI are in `contracts/` for explorer verification. `verify-pq.mjs` and the browser checker check sign leaves and the contract address.
- `/.well-known/auspex.json` lists the addresses Auspex controls (anchor signer, anchor log contract, x402 payee) and says it owns no token contract.
- Visitors read every summary without an account: signs from the last 30 days (25 a request, no delay), any token, open pull requests, lead-time summaries, coverage. Visitor requests are limited to 60 a minute per IP. An account adds full history, API keys, watchlist, webhooks, private questions and seals tied to the wallet.
- `GET /v1/seal` and `GET /v1/reveal` answer 405 with a hint instead of 404.
- `/quantum`, `/private`, `/docs` and the README link each claim to its source file on `main`. Migration `0012_sign_anchors.sql`.

## 0.5.3 (2026-12-08)

- `/v1/gaps?view=summary` also gives `listed` (each token with an app-listing sign, its date and whether BitGo's custody registry has it) and `listed_without_registry`, so "listed but not in the registry" takes one call. MCP `coverage_gaps` returns the same.

## 0.5.2 (2026-12-08)

- API keys also work as `?key=` on GET (`/v1/*`, `/feed.xml`) for clients that can only fetch a URL. Use a separate key for each such client, since the URL can end up in its logs.
- Hero: the line above the title shows how many sources are live and when they were last read; the subtitle names quantum-sealed seals and private questions.
- Phones: a menu button opens the full navigation as a panel; Sign in shows at every width.
- No text under 12px; feed proof links and token buttons are at least 24px tall on phones.
- The star background is a plain 2D canvas with the same camera; three.js is gone from the site.
- `sitemap.xml`, `robots.txt`, `llms.txt` and `/.well-known/security.txt`.
- `/x402` describes the account rules for `/v1`.

## 0.5.1 (2026-12-08)

- Coverage (`/v1/gaps`, `/v1/sky`, MCP `coverage_gaps`) is open to visitors again.
- Home numbers come from the records: signs on record, contracts watched, the CASHCAT registry-to-listing gap measured from its own signs, and sources live.
- Hero film blends into the star background; the star scene moved under the page so nothing isolates the blend.
- Phones get the main navigation as a scrolling row and keep the Sign in button; docs no longer scroll sideways on narrow screens.
- Official X and GitHub marks in the header and footer. MCP reports version 0.5.0 and says how to get full access.

## 0.5.0 (2026-12-08)

- Accounts: sign in with a wallet (EIP-4361 on chain 4663, EIP-1271 for contract wallets) at `/account`. One signature, no gas, no email. Nonces are single-use and expire after 10 minutes; messages for another domain or chain are refused.
- Sessions are HttpOnly cookies, 30 days; API keys `ak_…`, up to 3 per account, shown once. Both stored as SHA-256 hashes. Cookie writes from another origin count as signed out.
- Access levels for the site, `/v1`, `/feed.xml` and `/mcp` alike. Visitors: the 5 newest signs, 60 minutes late, the CASHCAT example and the trust endpoints (stats, status, seals, anchors, finders, keys). An account: every endpoint, no delay, 2,000 API requests a day. Private questions need an account (5 a day); seals and watches made while signed in are tied to the account.
- Holder levels by $AUSPEX balance are in the code and stay off until the token address is set.
- `/account`: level, usage, watchlist, API keys, your seals. Locked parts of the site show a sign-in prompt.
- Migration `0011_accounts.sql`.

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
