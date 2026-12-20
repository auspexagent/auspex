# Security

Please report privately, not in a public issue.

**How:** open a [private security advisory](https://github.com/auspexagent/auspex/security/advisories/new) on this repository, or send a DM to [@AuspexAgent](https://x.com/AuspexAgent) on X asking for a private channel.

**In scope:**

- Forging or changing a signed verdict or an anchor statement.
- Getting a seal recorded as `true` or `first` without the public record existing first.
- Opening or revealing a seal made with someone else's finder key.
- Making `AuspexSigns.verify` return true for a text that is not an anchored sign.
- Making the anchor wallet sign a transaction it should not.
- Reading or changing the Worker secrets (`PQ_SEED`, `ANCHOR_KEY`).

**Out of scope:** the ECDSA security of Robinhood Chain itself, rate limits on public GET endpoints, and reports from automated scanners with no working proof.

## Audit status

Auspex's own code has had no third-party audit. What it rests on:

| Part | Status |
|---|---|
| `@noble/hashes` (sha256, HKDF) | Audited by Cure53, January 2022 (per the library's README) |
| `@noble/post-quantum` (ML-DSA-65, SLH-DSA) | Not independently audited; self-audited by its author at 0.6.1 (April 2026). Auspex pins `^0.7.1` |
| `viem` (EIP-4361 sign-in, EIP-3009 payments, contract reads) | Widely used; not audited by Auspex |
| `contracts/AuspexAnchors.sol` | Not audited. No owner, no storage, no funds: it only emits one event per anchor |
| `contracts/AuspexSigns.sol` | Not audited. Holds no funds. Only the anchor wallet can store a root and a stored root never changes; whoever holds that key could store a root over made-up signs. Tested with `forge test --root contracts` |
| Worker and site code | Not audited. Covered by the unit tests in `test/` (`npm test`, run by CI on every push) |

Because the post-quantum library is not independently audited, every anchor carries two signatures from two different schemes (ML-DSA-65, lattice; SLH-DSA, hash-based), and the root is also written to Robinhood Chain, so a reader can check a record three ways: [`scripts/verify-pq.mjs`](scripts/verify-pq.mjs), the in-browser checker at [auspexagent.com/quantum](https://auspexagent.com/quantum), and the chain itself.

## Trust model

- **Public records.** Every sign links to the record it comes from (a BitGo commit, a Chainlink feed, a block). Auspex is trusted only to have read it at the time it says; the link lets anyone check the record itself.
- **Anchors.** A changed sign after anchoring breaks the Merkle root, both signatures and the on-chain copy. The keys come from one Worker secret (`PQ_SEED`); whoever holds it could sign a false statement, but could not change one already on chain.
- **Private ask and swap.** Questions are encrypted in the browser to an OffRouter model running in an Intel TDX enclave, after the browser checks the enclave's attestation with its own nonce. The Worker only forwards ciphertext. This relies on OffRouter's enclave and on Intel TDX; if either is broken, the question can be read. Auspex can not read it in either case.
- **Accounts.** A session is an HttpOnly cookie; sessions and API keys are stored only as SHA-256 hashes. Sign-in is one EIP-4361 signature: no transaction, no funds move.
- **Upstream reads.** GitHub, the Chainlink feed list and Robinhood Chain RPC are read with a timeout per try and retried with backoff ([`worker/net.js`](worker/net.js)); a source that stays down is reported on [`/v1/status`](https://auspexagent.com/v1/status) instead of being filled in.
- **Abuse.** Visitors without a key have a per-IP request limit; accounts have daily quotas per API key. All SQL uses prepared statements.

There is no paid bounty yet. Confirmed reports are credited in the fix commit unless you ask otherwise.
