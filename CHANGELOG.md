# Changelog

Dates are UTC.

## 0.1.0 (2026-12-06)

First public release of the code running at auspexagent.com.

- Registry and Chainlink feed poll every 15 minutes; listings added from public reports.
- Sealed signs: seal a hash, reveal later; the agent checks whether the public record exists and marks the earliest true seal.
- Verdicts signed with ML-DSA-65 (FIPS 204); hourly anchors signed with ML-DSA-65 and SLH-DSA-SHA2-128s (FIPS 205) and written to Robinhood Chain.
- Optional finder keys (ML-DSA-65, made in the browser).
- Independent verifier `scripts/verify-pq.mjs` and in-browser checks on /quantum.
- `worker/merkle.js` split out of the anchor code; 23 unit tests in CI.
- JSON API, documented at /docs.
