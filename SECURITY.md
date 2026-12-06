# Security

Please report privately, not in a public issue.

**How:** open a [private security advisory](https://github.com/auspexagent/auspex/security/advisories/new) on this repository, or send a DM to [@AuspexAgent](https://x.com/AuspexAgent) on X asking for a private channel.

**In scope:**

- Forging or changing a signed verdict or an anchor statement.
- Getting a seal recorded as `true` or `first` without the public record existing first.
- Opening or revealing a seal made with someone else's finder key.
- Making the anchor wallet sign a transaction it should not.
- Reading or changing the Worker secrets (`PQ_SEED`, `ANCHOR_KEY`).

**Out of scope:** the ECDSA security of Robinhood Chain itself, rate limits on public GET endpoints, and reports from automated scanners with no working proof.

There is no paid bounty yet. Confirmed reports are credited in the fix commit unless you ask otherwise.
